//! Desktop notification policy and platform adapters. No content is logged/persisted.
use crate::state::NotificationPreview;
use std::{
    collections::HashMap,
    hash::{Hash, Hasher},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};
#[cfg(any(windows, test))]
#[path = "native_toast.rs"]
mod native_toast;
#[cfg(not(windows))]
use tauri_plugin_notification::NotificationExt;
const DELIVERY_HISTORY_LIMIT: usize = 256;
#[derive(Default)]
pub struct Service(pub Mutex<Tracking>);
#[derive(Default)]
pub struct Tracking {
    pub bridges: HashMap<String, (u64, bool)>,
    duplicates: HashMap<u64, Instant>,
    retryable: HashMap<u64, Instant>,
    bursts: HashMap<String, std::collections::VecDeque<Instant>>,
    pub last_status: String,
    pub last_send_succeeded: Option<bool>,
    last_permission: Option<NativeState>,
    #[cfg(any(target_os = "linux", test))]
    activations: WebkitActivations,
}

impl Tracking {
    pub(crate) fn cached_sender_state(&self) -> &'static str {
        if !cfg!(windows) {
            // The plugin's grant is queried separately and is not cached.
            return "unknown";
        }
        match self.last_permission {
            Some(NativeState::Enabled) => "enabled",
            Some(NativeState::NotRegistered) => "not registered",
            Some(NativeState::Blocked) => "blocked",
            Some(NativeState::Unavailable) | None => "unknown",
        }
    }
}

#[cfg(any(target_os = "linux", test))]
#[derive(Default)]
struct WebkitActivations {
    next: i32,
    latest_tap: Option<i32>,
    routes: std::collections::VecDeque<(i32, WebkitActivation)>,
}

#[cfg(any(target_os = "linux", test))]
struct WebkitActivation {
    service: crate::providers::ServiceConfig,
    bridge_id: u64,
    arrival_generation: u64,
    target: WebkitTarget,
}

#[cfg(any(not(windows), test))]
#[derive(Clone, Debug)]
pub(crate) struct WebkitTarget {
    pub document: String,
    pub session: String,
    pub id: u64,
}

#[cfg(any(not(windows), test))]
impl WebkitTarget {
    pub fn script(
        &self,
        service: &crate::providers::ServiceConfig,
        event: &'static str,
    ) -> Option<String> {
        let origin = url::Url::parse(service.activity_url())
            .ok()?
            .origin()
            .ascii_serialization();
        Some(format!("(location.origin === {} && window.__chatplusWebkitBridge?.documentId === {} && window.__chatplusNotificationEvent?.({}, {}, {}) === true)",
            serde_json::json!(origin), serde_json::json!(self.document), serde_json::json!(self.session), self.id, serde_json::json!(event)))
    }
}

#[cfg(any(target_os = "linux", test))]
impl WebkitActivations {
    fn retain(&mut self, route: WebkitActivation) -> Option<i32> {
        self.next = self.next.checked_add(1)?;
        if self.routes.len() >= DELIVERY_HISTORY_LIMIT {
            self.routes.pop_front();
        }
        self.routes.push_back((self.next, route));
        Some(self.next)
    }

    fn tap(&mut self, id: i32) -> Option<WebkitActivation> {
        let route = self.take(id)?;
        self.latest_tap = Some(id);
        Some(route)
    }

    fn take(&mut self, id: i32) -> Option<WebkitActivation> {
        let position = self.routes.iter().position(|(key, _)| *key == id)?;
        self.routes.remove(position).map(|(_, route)| route)
    }
}

#[cfg(target_os = "linux")]
pub fn register_activation(app: &AppHandle) -> tauri_plugin_notification::Result<()> {
    let handle = app.clone();
    app.notification().on_action(move |action| {
        let Some(id) = action.notification().map(|value| value.id()) else {
            return;
        };
        if action.action_id() != "tap" || id <= 0 {
            return;
        }
        let click = crate::services::NotificationClick::begin(&handle);
        let route = {
            let service = handle.state::<Service>();
            let mut tracking = service.0.lock().unwrap_or_else(|error| error.into_inner());
            if !click.current(&handle) {
                return;
            }
            tracking.activations.tap(id)
        };
        let Some(route) = route else {
            return;
        };
        let app = handle.clone();
        let _ = handle.run_on_main_thread(move || activate_webkit_route(&app, id, route, click));
    })
}

#[cfg(any(target_os = "linux", test))]
fn activate_webkit_route(
    app: &AppHandle,
    tap: i32,
    route: WebkitActivation,
    click: crate::services::NotificationClick,
) {
    use crate::diagnostics::{
        notification, NotificationEvent as Event, NotificationReason as Reason,
    };
    use crate::services::Activation;
    if app
        .state::<Service>()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .activations
        .latest_tap
        != Some(tap)
    {
        return;
    }
    let service_id = &route.service.id;
    let succeeded = match crate::window::activate_notification_for(
        app,
        &route.service,
        route.bridge_id,
        &click,
    ) {
        Ok(Activation::Busy) => {
            crate::window::retry_notification_focus(app, move |app| {
                activate_webkit_route(app, tap, route, click)
            });
            return;
        }
        Ok(Activation::Stale) => return,
        Ok(Activation::Activated) => true,
        Err(_) => false,
    };
    if succeeded && crate::notification_bridge::current_bridge(app, service_id, route.bridge_id) {
        if let (Some(view), Some(script)) = (
            app.get_webview(&crate::services::label(service_id)),
            route.target.script(&route.service, "click"),
        ) {
            let callback_app = app.clone();
            let id = service_id.clone();
            let generation = route.arrival_generation;
            if !click.current(app) {
                return;
            }
            if view
                .eval_with_callback(script, move |result| {
                    notification(
                        &callback_app,
                        &id,
                        Event::ProviderActivated,
                        if result == "true" {
                            Reason::ProviderActivation
                        } else {
                            Reason::ProviderActivationFallback
                        },
                        generation,
                    );
                })
                .is_ok()
            {
                return;
            }
        }
    }
    if !succeeded {
        let _ = app.emit_to("main", "notification-issue", ());
    }
    let (event, reason) = if succeeded {
        (Event::ProviderActivated, Reason::ProviderActivationFallback)
    } else {
        (Event::ToastSuppressed, Reason::ActivationFailed)
    };
    notification(app, service_id, event, reason, route.arrival_generation);
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum NativeState {
    Enabled,
    NotRegistered,
    Blocked,
    Unavailable,
}

fn permission_reason(state: NativeState) -> crate::diagnostics::NotificationReason {
    use crate::diagnostics::NotificationReason as Reason;
    match state {
        NativeState::Enabled => Reason::NativePermissionEnabled,
        NativeState::Blocked => Reason::NativePermissionBlocked,
        NativeState::NotRegistered => Reason::NativePermissionNotRegistered,
        NativeState::Unavailable => Reason::NativePermissionUnavailable,
    }
}

/// Record fixed preference/sender facts when an explicit diagnostic capture starts.
pub fn capture_notification_status(app: &AppHandle) {
    use crate::diagnostics::{
        notification, NotificationEvent as Event, NotificationReason as Reason,
    };
    let settings = crate::state::current(app);
    let native = native_state(app);
    // Swiph3l: Capture decisions, never the Settings object or sender error text.
    // Querying status must not request permission, send a toast or change a preference.
    for service in &settings.services {
        for reason in [
            if settings.desktop_notifications {
                Reason::GlobalEnabled
            } else {
                Reason::GlobalDisabled
            },
            if service.enabled {
                Reason::ServiceEnabled
            } else {
                Reason::ServiceDisabled
            },
            if service.notifications {
                Reason::ServiceNotificationsEnabled
            } else {
                Reason::ServiceMuted
            },
            permission_reason(native),
        ] {
            notification(app, &service.id, Event::StatusSnapshot, reason, 0);
        }
    }
}
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Permission {
    pub webview_state: String,
    pub granted: bool,
    pub state: String,
    pub bridge_available: bool,
    pub message: String,
    pub authority: &'static str,
    pub last_send_succeeded: Option<bool>,
}
pub fn permission(app: &AppHandle) -> Permission {
    // Swiph3l: Native Windows sender state and WebView Notification.permission are separate notification paths.
    #[cfg(not(windows))]
    let plugin_state = app.notification().permission_state().ok();
    let native = native_state(app);
    let settings = crate::state::current(app);
    let (available, last_send_succeeded, changed) = {
        let service = app.state::<Service>();
        let mut tracking = service.0.lock().unwrap_or_else(|e| e.into_inner());
        let available = tracking
            .bridges
            .get(settings.active_service.as_deref().unwrap_or_default())
            .is_some_and(|(_, available)| *available);
        let changed = tracking.last_permission != Some(native);
        tracking.last_permission = Some(native);
        (available, tracking.last_send_succeeded, changed)
    };
    if changed {
        if let Some(id) = settings.active_service.as_deref() {
            use crate::diagnostics::{notification, NotificationEvent as Event};
            notification(
                app,
                id,
                Event::PermissionChecked,
                permission_reason(native),
                0,
            );
        }
    }
    let (state, native_granted, message) = match native {
        NativeState::Enabled => (
            "enabled",
            true,
            crate::i18n::t(app, "notification.permissionEnabled"),
        ),
        NativeState::NotRegistered => (
            "not-registered",
            false,
            crate::i18n::t(app, "notification.permissionNotRegistered"),
        ),
        NativeState::Blocked => (
            "blocked",
            false,
            crate::i18n::t(app, "notification.permissionBlocked"),
        ),
        NativeState::Unavailable => (
            "unavailable",
            true,
            crate::i18n::t(app, "notification.permissionUnavailable"),
        ),
    };
    #[cfg(windows)]
    let granted = native_granted;
    #[cfg(not(windows))]
    let (granted, message) = if matches!(plugin_state, Some(tauri::plugin::PermissionState::Denied))
    {
        (
            false,
            crate::i18n::t(app, "notification.permissionPolicyBlocked"),
        )
    } else {
        (native_granted, message)
    };
    Permission {
        webview_state: "unknown".into(),
        granted,
        state: state.into(),
        bridge_available: available,
        message,
        authority: if cfg!(windows) {
            "windows-native"
        } else {
            "native-plugin"
        },
        last_send_succeeded,
    }
}
pub fn request_permission(app: &AppHandle) -> Result<Permission, String> {
    #[cfg(not(windows))]
    if !matches!(
        app.notification().permission_state(),
        Ok(tauri::plugin::PermissionState::Granted)
    ) {
        app.notification()
            .request_permission()
            .map_err(|_| crate::i18n::t(app, "notification.permissionRequestFailed"))?;
    }
    Ok(permission(app))
}
pub fn send_test(app: &AppHandle, sound: bool) -> Result<(), String> {
    // Swiph3l: The user's explicit test must work independently of provider unread and focus suppression.
    let mut permission = permission(app);
    if !permission.granted {
        permission = request_permission(app).map_err(|error| {
            record_test_diagnostic(
                app,
                crate::state::current(app).active_service.as_deref(),
                false,
            );
            error
        })?;
    }
    if !permission.granted {
        record_test_diagnostic(
            app,
            crate::state::current(app).active_service.as_deref(),
            false,
        );
        return Err(permission.message);
    }
    let settings = crate::state::current(app);
    let service = settings.services.iter().find(|service| {
        service.enabled && Some(service.id.as_str()) == settings.active_service.as_deref()
    });
    let presentation = crate::notification_presentation::prepare(
        service,
        &NotificationPreview::Full,
        "Chat+ Desktop",
        &crate::i18n::t(app, "notification.testBody"),
        &settings.language,
    );
    let result = show(app, &presentation, sound, service, None);
    record_send_result(app, &result);
    record_test_diagnostic(
        app,
        service.map(|service| service.id.as_str()),
        result.is_ok(),
    );
    result
}

fn record_test_diagnostic(app: &AppHandle, id: Option<&str>, succeeded: bool) {
    use crate::diagnostics::{
        notification, NotificationEvent as Event, NotificationReason as Reason,
    };
    if let Some(id) = id {
        notification(
            app,
            id,
            if succeeded {
                Event::ToastSubmitted
            } else {
                Event::ToastSuppressed
            },
            if succeeded {
                Reason::TestSubmission
            } else {
                Reason::TestSubmissionFailed
            },
            0,
        );
    }
}

fn record_send_result(app: &AppHandle, result: &Result<(), String>) {
    let service = app.state::<Service>();
    let mut tracking = service.0.lock().unwrap_or_else(|e| e.into_inner());
    tracking.last_send_succeeded = Some(result.is_ok());
    tracking.last_status = crate::i18n::t(
        app,
        if result.is_ok() {
            "notification.submitSuccess"
        } else {
            "notification.submitFailed"
        },
    );
}
#[cfg(windows)]
fn sender_id(identifier: &str, development: bool) -> &str {
    // Swiph3l: Development executables have no installer-created AUMID shortcut. Use the
    // registered sender recommended by the WinRT backend, as Tauri's plugin does.
    if development {
        tauri_winrt_notification::Toast::POWERSHELL_APP_ID
    } else {
        identifier
    }
}
fn native_state(app: &AppHandle) -> NativeState {
    #[cfg(windows)]
    {
        use windows::{
            core::HSTRING,
            UI::Notifications::{NotificationSetting, ToastNotificationManager},
        };
        // Swiph3l: The installed shortcut AUMID and toast notifier AUMID must match exactly.
        // Swiph3l: Validate the installed .lnk property store, not only generated NSIS.
        let Ok(notifier) = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(
            sender_id(&app.config().identifier, cfg!(debug_assertions)),
        )) else {
            return NativeState::NotRegistered;
        };
        return match notifier.Setting() {
            Ok(NotificationSetting::Enabled) => NativeState::Enabled,
            Ok(NotificationSetting::DisabledForApplication)
            | Ok(NotificationSetting::DisabledForUser)
            | Ok(NotificationSetting::DisabledByGroupPolicy)
            | Ok(NotificationSetting::DisabledByManifest) => NativeState::Blocked,
            // TODO(Swiph3l): verify sender registration on a clean Windows profile.
            Err(_) => NativeState::Unavailable,
            _ => NativeState::Unavailable,
        };
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        NativeState::Enabled
    }
}
pub fn preview(
    mode: &NotificationPreview,
    title: &str,
    body: &str,
    language: &crate::state::Language,
) -> (String, String) {
    let clean = |value: &str, limit| {
        value
            .chars()
            .filter(|c| !c.is_control() || *c == '\n')
            .take(limit)
            .collect::<String>()
    };
    match mode {
        NotificationPreview::Full => (clean(title, 160), clean(body, 500)),
        NotificationPreview::Sender => (
            clean(title, 160),
            crate::i18n::text(language, "notification.newMessage"),
        ),
        NotificationPreview::Generic => (
            "Chat+ Desktop".into(),
            crate::i18n::text(language, "notification.genericBody"),
        ),
    }
}
pub fn should_notify(enabled: bool, granted: bool, focused: bool) -> bool {
    enabled && granted && !focused
}

fn suppression_reason(
    enabled: bool,
    granted: bool,
    service_notifications: bool,
    focused: bool,
) -> Option<crate::diagnostics::NotificationReason> {
    use crate::diagnostics::NotificationReason as Reason;
    if !service_notifications {
        Some(Reason::ServiceMuted)
    } else if !enabled {
        Some(Reason::GlobalDisabled)
    } else if !granted {
        Some(Reason::PermissionDenied)
    } else if !should_notify(enabled, granted, focused) {
        Some(Reason::ConversationViewed)
    } else {
        None
    }
}
pub(crate) struct NotificationDelivery<'a> {
    #[cfg(target_os = "linux")]
    pub webkit_target: &'a WebkitTarget,
    pub service: &'a crate::providers::ServiceConfig,
    pub bridge_id: u64,
    pub title: &'a str,
    pub body: &'a str,
    pub identity: &'a str,
    pub first_observation: bool,
    pub visibility_generation: u64,
    pub provider_viewed: bool,
    pub arrival_generation: u64,
    pub provider_silent: bool,
}

pub(crate) fn deliver_for(app: &AppHandle, delivery: NotificationDelivery<'_>) -> bool {
    let NotificationDelivery {
        #[cfg(target_os = "linux")]
        webkit_target,
        service,
        bridge_id,
        title,
        body,
        identity,
        first_observation,
        visibility_generation,
        provider_viewed,
        arrival_generation,
        provider_silent,
    } = delivery;
    let id = &service.id;
    let settings = crate::state::current(app);
    use crate::diagnostics::{
        notification, NotificationEvent as Event, NotificationReason as Reason,
    };
    let suppress = |reason| {
        notification(app, id, Event::ToastSuppressed, reason, arrival_generation);
        false
    };
    let Some(config) = settings.services.iter().find(|s| {
        s.id == service.id && s.enabled && s.provider == service.provider && s.url == service.url
    }) else {
        return false;
    };
    let focused = crate::unread::actively_viewed(app, id, visibility_generation, provider_viewed);
    let policy = &settings.notification_policy;
    let service_policy = policy.services.get(id);
    if let Some(reason) = policy.suppression(id, time::OffsetDateTime::now_utc()) {
        return suppress(reason);
    }
    // Swiph3l: A trusted live browser notification is already an incoming event; a post-navigation delay silently drops real messages.
    if let Some(reason) = suppression_reason(
        settings.desktop_notifications,
        permission(app).granted,
        config.notifications && config.supports_notifications(),
        focused,
    ) {
        return suppress(reason);
    }
    // Swiph3l: Distinct messages remain eligible even in the same conversation;
    // only exact native event identity deduplicates delivery, never a cooldown.
    let duplicate = event_key(&format!("{id}:{identity}"));
    let at = Instant::now();
    let decision = {
        let service = app.state::<Service>();
        let mut tracking = service.0.lock().unwrap_or_else(|e| e.into_inner());
        if !reserve_delivery(&mut tracking, duplicate, at, first_observation) {
            Some(Reason::DuplicateEvent)
        } else if first_observation
            && !admit_burst(&mut tracking.bursts, id, policy.priority(id), at)
        {
            Some(Reason::BurstLimited)
        } else {
            None
        }
    };
    // Swiph3l: Diagnostics can query the native window; release delivery tracking
    // before crossing that UI boundary so another callback cannot deadlock on it.
    if let Some(reason) = decision {
        return suppress(reason);
    }
    let presentation = crate::notification_presentation::prepare(
        Some(config),
        service_policy
            .and_then(|policy| policy.preview.as_ref())
            .unwrap_or(&settings.notification_preview),
        title,
        body,
        &settings.language,
    );
    let result = show(
        app,
        &presentation,
        settings.notification_sound
            && service_policy.is_none_or(|policy| policy.sound)
            && !provider_silent,
        Some(config),
        Some(ToastEvent {
            #[cfg(target_os = "linux")]
            webkit_target,
            identity,
            bridge_id,
            arrival_generation,
        }),
    );
    let service = app.state::<Service>();
    let mut tracking = service.0.lock().unwrap_or_else(|e| e.into_inner());
    if result.is_err() {
        // Swiph3l: Failed native delivery must release only its own reservation so a retry is possible without undoing a newer event.
        release_failed_delivery(&mut tracking, duplicate, at);
    }
    if result.is_ok() {
        tracking.retryable.remove(&duplicate);
    }
    tracking.last_status = if result.is_ok() {
        crate::i18n::t(app, "notification.submitSuccess")
    } else {
        crate::i18n::t(app, "notification.submitFailed")
    };
    tracking.last_send_succeeded = Some(result.is_ok());
    drop(tracking);
    if result.is_err() {
        let _ = app.emit_to("main", "notification-issue", ());
    }
    notification(
        app,
        id,
        if result.is_ok() {
            Event::ToastSubmitted
        } else {
            Event::ToastSuppressed
        },
        if result.is_ok() {
            Reason::NativeSubmission
        } else {
            Reason::SubmitFailed
        },
        arrival_generation,
    );
    result.is_ok()
}

// Limit OS interruptions per account while preserving every validated arrival
// in the bounded local center and the independently maintained unread state.
fn admit_burst(
    bursts: &mut HashMap<String, std::collections::VecDeque<Instant>>,
    id: &str,
    priority: bool,
    at: Instant,
) -> bool {
    let window = Duration::from_secs(10);
    bursts.retain(|_, seen| {
        while seen
            .front()
            .is_some_and(|then| at.saturating_duration_since(*then) >= window)
        {
            seen.pop_front();
        }
        !seen.is_empty()
    });
    if bursts.len() >= 12 && !bursts.contains_key(id) {
        return false;
    }
    let seen = bursts.entry(id.to_owned()).or_default();
    if seen.len() >= if priority { 10 } else { 5 } {
        return false;
    }
    seen.push_back(at);
    true
}

fn reserve_delivery(
    tracking: &mut Tracking,
    duplicate: u64,
    at: Instant,
    first_observation: bool,
) -> bool {
    tracking
        .retryable
        .retain(|_, failed| at.duration_since(*failed) < Duration::from_secs(5));
    // Swiph3l: Repeated callbacks are never new messages; only a previously failed native submission may retry delivery.
    if !first_observation && !tracking.retryable.contains_key(&duplicate) {
        return false;
    }
    !duplicate_suppressed(tracking, duplicate, at)
}

fn release_failed_delivery(tracking: &mut Tracking, duplicate: u64, at: Instant) {
    if tracking.duplicates.get(&duplicate) == Some(&at) {
        tracking.duplicates.remove(&duplicate);
    }
    tracking.retryable.insert(duplicate, at);
    if tracking.retryable.len() > DELIVERY_HISTORY_LIMIT {
        if let Some(oldest) = tracking
            .retryable
            .iter()
            .min_by_key(|(_, at)| **at)
            .map(|(key, _)| *key)
        {
            tracking.retryable.remove(&oldest);
        }
    }
}

fn event_key(identity: &str) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    identity.hash(&mut hasher);
    hasher.finish()
}

#[cfg(windows)]
fn dismissal_reason(
    reason: Option<windows::UI::Notifications::ToastDismissalReason>,
) -> crate::diagnostics::NotificationReason {
    use crate::diagnostics::NotificationReason as Reason;
    use windows::UI::Notifications::ToastDismissalReason;
    match reason {
        Some(ToastDismissalReason::UserCanceled) => Reason::DismissedByUser,
        Some(ToastDismissalReason::ApplicationHidden) => Reason::DismissedByApplication,
        Some(ToastDismissalReason::TimedOut) => Reason::DismissedTimedOut,
        _ => Reason::DismissalUnknown,
    }
}

#[cfg(any(windows, test))]
fn presentation_reason(
    state: crate::platform::NotificationPresentationState,
) -> crate::diagnostics::NotificationReason {
    use crate::{
        diagnostics::NotificationReason as Reason, platform::NotificationPresentationState as State,
    };
    match state {
        State::AcceptsNotifications => Reason::PresentationAcceptsNotifications,
        State::Busy => Reason::PresentationBusy,
        State::D3dFullscreen => Reason::PresentationD3dFullscreen,
        State::PresentationMode => Reason::PresentationMode,
        State::NotPresent => Reason::PresentationNotPresent,
        State::QuietTime => Reason::PresentationQuietTime,
        State::App => Reason::PresentationApp,
        State::Unavailable => Reason::PresentationUnavailable,
    }
}

#[cfg(windows)]
pub(crate) fn withdraw_for(id: &str, identity: &str, generation: u64) -> bool {
    native_toast::withdraw(&native_toast::Key {
        service: id.into(),
        identity: identity.into(),
        generation,
    })
}

#[derive(Clone, Copy)]
struct ToastEvent<'a> {
    #[cfg(target_os = "linux")]
    webkit_target: &'a WebkitTarget,
    #[cfg_attr(not(windows), allow(dead_code))]
    identity: &'a str,
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    bridge_id: u64,
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    arrival_generation: u64,
}

#[cfg(windows)]
fn show(
    app: &AppHandle,
    presentation: &crate::notification_presentation::Presentation,
    sound: bool,
    service: Option<&crate::providers::ServiceConfig>,
    event: Option<ToastEvent<'_>>,
) -> Result<(), String> {
    // Swiph3l: Retain this exact WinRT toast so provider Notification.close()
    // cannot leave an unclickable duplicate in Windows Action Center.
    let handle = app.clone();
    let dismissal_app = app.clone();
    let service_id = service.map(|service| service.id.clone());
    let test_service = service.filter(|_| event.is_none()).cloned();
    let event_identity = event.map(|event| event.identity.to_owned());
    let arrival_generation = event.map_or(0, |event| event.arrival_generation);
    let dismissal_service = service_id.clone();
    let dismissal_identity = event_identity.clone();
    let presentation_service = service_id.clone();
    let icon = crate::notification_presentation::icon_path(app, service).ok();
    let key = service_id
        .as_ref()
        .zip(event_identity.as_ref())
        .map(|(id, identity)| native_toast::Key {
            service: id.clone(),
            identity: identity.clone(),
            generation: arrival_generation,
        });
    let dismissed = move |reason| {
        // Swiph3l: OS dismissal is diagnostic only, never read evidence. The
        // Record only fixed lifecycle outcomes; dismissal never acknowledges read.
        if let Some(id) = dismissal_service.clone() {
            let app = dismissal_app.clone();
            let identity = dismissal_identity.clone();
            let user_dismissed =
                reason == Some(windows::UI::Notifications::ToastDismissalReason::UserCanceled);
            let reason = dismissal_reason(reason);
            let dispatcher = app.clone();
            let _ = dispatcher.run_on_main_thread(move || {
                if user_dismissed {
                    if let Some(identity) = identity {
                        crate::notification_bridge::report_user_dismissal(
                            &app,
                            &id,
                            &identity,
                            arrival_generation,
                        );
                    }
                }
                crate::diagnostics::notification(
                    &app,
                    &id,
                    crate::diagnostics::NotificationEvent::ToastDismissed,
                    reason,
                    arrival_generation,
                );
            });
        }
    };
    let activated = move || {
        let click = crate::services::NotificationClick::begin(&handle);
        let service = test_service.clone();
        let app = handle.clone();
        let id = service_id.clone();
        let identity = event_identity.clone();
        let dispatcher = app.clone();
        let _ = dispatcher.run_on_main_thread(move || {
            // Swiph3l: WinRT activation is off-thread; restore and WebView activation must run on the existing UI thread.
            if !click.current(&app) {
                return;
            }
            if let Some(id) = id.as_deref() {
                crate::diagnostics::notification(
                    &app,
                    id,
                    crate::diagnostics::NotificationEvent::ToastActivated,
                    crate::diagnostics::NotificationReason::ExistingWindow,
                    arrival_generation,
                );
            }
            if let (Some(id), Some(identity)) = (id.as_deref(), identity.as_deref()) {
                // Swiph3l: Retained event/config validation must precede selection;
                // an old toast must not activate a reused or removed service ID.
                crate::notification_bridge::report_activation(
                    &app,
                    id,
                    identity,
                    arrival_generation,
                    click,
                );
            } else {
                // Swiph3l: A test toast may recreate a closed Main window.
                // Keep that native creation off the COM/UI callback thread.
                std::thread::spawn(move || {
                    if click.current(&app)
                        && crate::window::activate_notification(&app, service.as_ref(), &click)
                            .is_err()
                    {
                        let _ = app.emit_to("main", "notification-issue", ());
                        if let Some(id) = id.as_deref() {
                            crate::diagnostics::notification(
                                &app,
                                id,
                                crate::diagnostics::NotificationEvent::ToastSuppressed,
                                crate::diagnostics::NotificationReason::ActivationFailed,
                                arrival_generation,
                            );
                        }
                    }
                });
            }
        });
    };
    // Swiph3l: Real and fixed test toasts share this final submission path.
    // Record current OS presentation state without changing notification policy
    // or treating an accepting state as evidence that a banner became visible.
    let presentation_state = crate::platform::notification_presentation_state();
    if let Some(id) = presentation_service.as_deref() {
        crate::diagnostics::notification(
            app,
            id,
            crate::diagnostics::NotificationEvent::PresentationChecked,
            presentation_reason(presentation_state),
            arrival_generation,
        );
    }
    native_toast::show(
        sender_id(&app.config().identifier, cfg!(debug_assertions)),
        &presentation.title,
        &presentation.body,
        &presentation.attribution,
        icon.as_deref(),
        sound,
        key,
        activated,
        dismissed,
    )
    .map_err(|_| crate::i18n::t(app, "notification.showWindowsFailed"))
}
#[cfg(not(windows))]
fn show(
    app: &AppHandle,
    presentation: &crate::notification_presentation::Presentation,
    sound: bool,
    service: Option<&crate::providers::ServiceConfig>,
    event: Option<ToastEvent<'_>>,
) -> Result<(), String> {
    #[cfg(not(target_os = "linux"))]
    let _ = (service, event);
    #[cfg(target_os = "linux")]
    let tracking = app.state::<Service>();
    #[cfg(target_os = "linux")]
    let id = service.zip(event).and_then(|(service, event)| {
        tracking
            .0
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .activations
            .retain(WebkitActivation {
                target: event.webkit_target.clone(),
                service: service.clone(),
                bridge_id: event.bridge_id,
                arrival_generation: event.arrival_generation,
            })
    });
    let mut builder = app
        .notification()
        .builder()
        .title(&presentation.title)
        .body(&presentation.body);
    #[cfg(target_os = "linux")]
    {
        builder = builder.id(id.unwrap_or(0));
        if let Some(id) = id {
            let handle = app.clone();
            builder = builder.on_close(move || {
                let route = handle
                    .state::<Service>()
                    .0
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .activations
                    .take(id);
                if let Some(route) = route {
                    if crate::services::configured(&handle, &route.service)
                        && crate::notification_bridge::current_bridge(
                            &handle,
                            &route.service.id,
                            route.bridge_id,
                        )
                    {
                        if let (Some(view), Some(script)) = (
                            handle.get_webview(&crate::services::label(&route.service.id)),
                            route.target.script(&route.service, "close"),
                        ) {
                            let _ = view.eval(script);
                        }
                    }
                }
            });
        }
    }
    if sound {
        #[cfg(target_os = "linux")]
        let name = crate::notification_sound::playback(app);
        #[cfg(not(target_os = "linux"))]
        let name = "message-new-instant";
        builder = builder.sound(name);
    }
    builder.show().map_err(|_| {
        #[cfg(target_os = "linux")]
        if let Some(id) = id {
            tracking
                .0
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .activations
                .take(id);
        }
        crate::i18n::t(app, "notification.showFailed")
    })
}
pub struct Icons {
    pub normal: tauri::image::Image<'static>,
    pub unread: tauri::image::Image<'static>,
    pub overlay: tauri::image::Image<'static>,
}
fn paint_unread_dot(rgba: &mut [u8], width: u32, center: (f32, f32), radius: f32, rim: f32) {
    const RED: [u8; 3] = [230, 53, 68];
    const KEYLINE: [u8; 3] = [255, 248, 248];
    let (pixels, _) = rgba.as_chunks_mut::<4>();
    for (i, pixel) in pixels.iter_mut().enumerate() {
        let x = (i as u32 % width) as f32 + 0.5 - center.0;
        let y = (i as u32 / width) as f32 + 0.5 - center.1;
        let distance = x.hypot(y);
        let outer = (radius + 0.5 - distance).clamp(0.0, 1.0);
        if outer == 0.0 {
            continue;
        }
        let fill = (radius - rim + 0.5 - distance).clamp(0.0, 1.0);
        // Swiph3l: Tauri takes straight RGBA. Weight the original artwork by
        // its alpha so Explorer can resize the thin edge over either theme.
        let background = (1.0 - outer) * f32::from(pixel[3]) / 255.0;
        let alpha = outer + background;
        for channel in 0..3 {
            let color = fill * f32::from(RED[channel])
                + (outer - fill) * f32::from(KEYLINE[channel])
                + background * f32::from(pixel[channel]);
            pixel[channel] = (color / alpha).round() as u8;
        }
        pixel[3] = (alpha * 255.0).round() as u8;
    }
}

fn native_icons() -> Icons {
    let normal = tauri::image::Image::from_bytes(include_bytes!("../icons/64x64.png"))
        .expect("bundled tray icon");
    let (width, height) = (normal.width(), normal.height());
    let mut bytes = normal.rgba().to_vec();
    // The tray mark has a 5.25 px diameter on a 16 px icon, clear of the ellipsis.
    paint_unread_dot(&mut bytes, width, (50.0, 50.0), 10.5, 2.25);
    let mut overlay = vec![0; 32 * 32 * 4];
    // Explorer positions the entire overlay canvas; preserve transparent margins.
    paint_unread_dot(&mut overlay, 32, (16.0, 16.0), 8.5, 1.5);
    Icons {
        normal,
        unread: tauri::image::Image::new_owned(bytes, width, height),
        overlay: tauri::image::Image::new_owned(overlay, 32, 32),
    }
}
pub fn icons(app: &AppHandle) {
    app.manage(native_icons());
}
pub fn taskbar(window: &tauri::Window, unread: &crate::unread::Unread) {
    #[cfg(windows)]
    {
        let icon = unread
            .has_unread
            .then(|| window.app_handle().state::<Icons>().overlay.clone());
        let _ = window.set_overlay_icon(icon);
    }
    #[cfg(target_os = "macos")]
    {
        let _ = window.set_badge_count(
            unread
                .has_unread
                .then_some(unread.total_unread_count.unwrap_or(1) as i64),
        );
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = (window, unread);
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn storm_budgets_are_scoped_bounded_and_expire_at_ten_seconds() {
        let start = Instant::now();
        let mut bursts = HashMap::new();
        for _ in 0..5 {
            assert!(admit_burst(&mut bursts, "work", false, start));
        }
        assert!(!admit_burst(&mut bursts, "work", false, start));
        for _ in 0..10 {
            assert!(admit_burst(&mut bursts, "home", true, start));
        }
        assert!(!admit_burst(&mut bursts, "home", true, start));
        assert!(!admit_burst(
            &mut bursts,
            "work",
            false,
            start + Duration::from_secs(9)
        ));
        assert!(admit_burst(
            &mut bursts,
            "work",
            false,
            start + Duration::from_secs(10)
        ));
        assert_eq!(bursts.len(), 1);
    }

    #[test]
    fn webkit_click_ids_consume_their_own_bridge_and_service_once() {
        let mut activations = WebkitActivations::default();
        let route = |id: &str, bridge_id| WebkitActivation {
            target: WebkitTarget {
                document: "document".into(),
                session: "session".into(),
                id: 1,
            },
            service: crate::providers::ServiceConfig {
                id: id.into(),
                provider: crate::providers::ProviderId::Discord,
                name: "Discord".into(),
                url: "https://discord.com/app/".into(),
                enabled: true,
                notifications: true,
                notification_color: Default::default(),
                discord_indicator: Default::default(),
                web: Default::default(),
            },
            bridge_id,
            arrival_generation: 19,
        };
        let personal = activations.retain(route("personal", 6)).unwrap();
        let work = activations.retain(route("work", 7)).unwrap();
        assert!(activations.take(0).is_none());
        let clicked = activations.tap(work).unwrap();
        assert_eq!(clicked.service.id, "work");
        assert_eq!(clicked.bridge_id, 7);
        assert_eq!(clicked.arrival_generation, 19);
        assert!(activations.tap(work).is_none());
        assert_eq!(activations.latest_tap, Some(work));
        let next = activations.retain(route("personal", 8)).unwrap();
        assert!(activations.tap(next).is_some());
        // A second click supersedes a busy restoration. Closing a different
        // notification does not supersede it.
        assert!(activations.take(personal).is_some());
        assert_eq!(activations.latest_tap, Some(next));
        let oldest = activations.retain(route("personal", 9)).unwrap();
        for _ in 0..DELIVERY_HISTORY_LIMIT {
            activations.retain(route("work", 7)).unwrap();
        }
        assert_eq!(activations.routes.len(), DELIVERY_HISTORY_LIMIT);
        assert!(activations.take(oldest).is_none());
    }

    #[test]
    fn unread_tray_keeps_the_approved_mark_and_padding() {
        let icons = native_icons();
        let base = icons.normal.rgba();
        let marked = icons.unread.rgba();
        assert_eq!((icons.normal.width(), icons.normal.height()), (64, 64));
        let mut colored_pixels = 0;
        for (i, (original, unread)) in base.chunks_exact(4).zip(marked.chunks_exact(4)).enumerate()
        {
            let (x, y) = (i % 64, i / 64);
            if !(39..61).contains(&x)
                || !(39..61).contains(&y)
                || original[..3].iter().all(|v| *v > 230)
            {
                assert_eq!(original, unread, "changed artwork at {x},{y}");
            }
            if unread == [230, 53, 68, 255] {
                colored_pixels += 1;
            }
        }
        assert!((160..230).contains(&colored_pixels));
    }

    #[test]
    fn taskbar_unread_dot_is_centered_with_a_soft_edge_and_clear_margin() {
        let icons = native_icons();
        let pixels = icons.overlay.rgba();
        assert_eq!((icons.overlay.width(), icons.overlay.height()), (32, 32));
        let mut antialiased = false;
        for (i, pixel) in pixels.chunks_exact(4).enumerate() {
            let (x, y) = (i % 32, i / 32);
            let opposite = ((31 - y) * 32 + (31 - x)) * 4;
            assert_eq!(pixel, &pixels[opposite..opposite + 4]);
            if !(7..25).contains(&x) || !(7..25).contains(&y) {
                assert_eq!(pixel[3], 0);
            }
            antialiased |= (1..255).contains(&pixel[3]);
        }
        assert!(antialiased);
        let middle = (16 * 32 + 16) * 4;
        assert_eq!(&pixels[middle..middle + 4], [230, 53, 68, 255]);
    }

    #[test]
    fn presentation_observations_have_distinct_fixed_diagnostic_codes() {
        use crate::platform::NotificationPresentationState as State;
        for (state, expected) in [
            (
                State::AcceptsNotifications,
                "presentation_accepts_notifications",
            ),
            (State::Busy, "presentation_busy"),
            (State::D3dFullscreen, "presentation_d3d_fullscreen"),
            (State::PresentationMode, "presentation_mode"),
            (State::NotPresent, "presentation_not_present"),
            (State::QuietTime, "presentation_quiet_time"),
            (State::App, "presentation_app"),
            (State::Unavailable, "presentation_unavailable"),
        ] {
            assert_eq!(
                serde_json::to_value(presentation_reason(state)).unwrap(),
                expected
            );
        }
    }
    #[test]
    fn capture_keeps_sender_not_registered_distinct_from_blocked_and_unknown() {
        for (state, expected) in [
            (NativeState::Enabled, "native_permission_enabled"),
            (NativeState::Blocked, "native_permission_blocked"),
            (
                NativeState::NotRegistered,
                "native_permission_not_registered",
            ),
            (NativeState::Unavailable, "native_permission_unavailable"),
        ] {
            assert_eq!(
                serde_json::to_value(permission_reason(state)).unwrap(),
                expected
            );
        }
    }
    #[cfg(windows)]
    #[test]
    fn os_dismissal_diagnostics_preserve_reason_without_read_or_payload_fields() {
        use windows::UI::Notifications::ToastDismissalReason;
        for (native, expected) in [
            (
                Some(ToastDismissalReason::UserCanceled),
                "dismissed_by_user",
            ),
            (
                Some(ToastDismissalReason::ApplicationHidden),
                "dismissed_by_application",
            ),
            (Some(ToastDismissalReason::TimedOut), "dismissed_timed_out"),
            (None, "dismissal_unknown"),
        ] {
            assert_eq!(
                serde_json::to_value(dismissal_reason(native)).unwrap(),
                expected
            );
        }
    }
    #[cfg(windows)]
    #[test]
    fn development_toast_sender_uses_registered_fallback_and_release_keeps_its_identifier() {
        let identifier = "io.github.swiph3l.chatplus-desktop.services-validation";
        assert_eq!(
            sender_id(identifier, true),
            tauri_winrt_notification::Toast::POWERSHELL_APP_ID
        );
        assert_eq!(sender_id(identifier, false), identifier);
        assert_eq!(
            sender_id("io.github.swiph3l.chatplus-desktop", false),
            "io.github.swiph3l.chatplus-desktop"
        );
    }
    #[test]
    fn consecutive_distinct_messages_in_one_conversation_both_deliver_and_duplicates_do_not() {
        let mut tracking = Tracking::default();
        let at = Instant::now();
        let first = event_key("service:room:message-1");
        let second = event_key("service:room:message-2");
        assert!(reserve_delivery(&mut tracking, first, at, true));
        assert!(reserve_delivery(
            &mut tracking,
            second,
            at + Duration::from_millis(1),
            true
        ));
        assert!(!reserve_delivery(
            &mut tracking,
            first,
            at + Duration::from_millis(2),
            false
        ));
        assert!(!reserve_delivery(
            &mut tracking,
            second,
            at + Duration::from_secs(6),
            false
        ));
    }
    #[test]
    fn selected_user_a_or_other_service_minimized_native_event_is_toast_eligible_for_all_notification_providers(
    ) {
        for provider in [
            crate::providers::ProviderId::SynologyChatplus,
            crate::providers::ProviderId::SynologyChat,
            crate::providers::ProviderId::Discord,
            crate::providers::ProviderId::Whatsapp,
        ] {
            for selected in ["origin", "other"] {
                let focused =
                    selected == "origin" && crate::window::foreground_state(true, true, true);
                assert!(provider.definition().notifications && should_notify(true, true, focused), "{provider:?}/{selected}: retained WebView focus cannot suppress a minimized notification");
                let mut tracking = Tracking::default();
                let at = Instant::now();
                assert!(suppression_reason(
                    true,
                    true,
                    provider.definition().notifications,
                    focused
                )
                .is_none());
                assert!(
                    reserve_delivery(&mut tracking, 1, at, true),
                    "a first User A event must reach native submission policy"
                );
                assert!(!reserve_delivery(&mut tracking, 1, at, false));
            }
        }
    }
    #[test]
    fn whatsapp_notification_deduplication_keeps_same_provider_instances_isolated() {
        let mut tracking = Tracking::default();
        let at = Instant::now();
        let alpha = event_key("whatsapp-personal:browser-event:1");
        let beta = event_key("whatsapp-work:browser-event:1");
        assert!(reserve_delivery(&mut tracking, alpha, at, true));
        assert!(!reserve_delivery(
            &mut tracking,
            alpha,
            at + Duration::from_secs(1),
            false
        ));
        assert!(reserve_delivery(&mut tracking, beta, at, true));
        assert!(!reserve_delivery(
            &mut tracking,
            alpha,
            at + Duration::from_secs(7),
            false
        ));
    }
    #[test]
    fn privacy_modes_never_leak_body_when_hidden() {
        assert_eq!(
            preview(
                &NotificationPreview::Full,
                "Sender - chat",
                "private text",
                &crate::state::Language::En
            ),
            ("Sender - chat".into(), "private text".into())
        );
        assert_eq!(
            preview(
                &NotificationPreview::Sender,
                "Sender - chat",
                "private text",
                &crate::state::Language::En,
            ),
            ("Sender - chat".into(), "New message".into())
        );
        assert_eq!(
            preview(
                &NotificationPreview::Generic,
                "Sender - chat",
                "private text",
                &crate::state::Language::En,
            ),
            ("Chat+ Desktop".into(), "You have a new message.".into())
        );
    }
    #[test]
    fn permission_and_real_foreground_gate_notifications_without_a_startup_delay() {
        use crate::diagnostics::NotificationReason as Reason;
        assert!(suppression_reason(true, true, true, false).is_none());
        assert!(matches!(
            suppression_reason(false, true, true, false),
            Some(Reason::GlobalDisabled)
        ));
        assert!(matches!(
            suppression_reason(true, false, true, false),
            Some(Reason::PermissionDenied)
        ));
        assert!(matches!(
            suppression_reason(true, true, false, false),
            Some(Reason::ServiceMuted)
        ));
        assert!(matches!(
            suppression_reason(true, true, true, true),
            Some(Reason::ConversationViewed)
        ));
        assert!(should_notify(true, true, false));
        assert!(!should_notify(true, true, true));
        for values in [(false, true, false), (true, false, false)] {
            assert!(!should_notify(values.0, values.1, values.2));
        }
    }

    #[test]
    fn distinct_message_events_with_identical_content_are_not_deduplicated() {
        let mut tracking = Tracking::default();
        let at = Instant::now();
        let first = event_key("service:browser-event:timestamp-1");
        let next = event_key("service:browser-event:timestamp-2");
        assert!(reserve_delivery(&mut tracking, first, at, true));
        assert!(!reserve_delivery(
            &mut tracking,
            first,
            at + Duration::from_secs(1),
            false
        ));
        assert!(reserve_delivery(
            &mut tracking,
            next,
            at + Duration::from_secs(1),
            true
        ));
        assert!(
            !reserve_delivery(&mut tracking, first, at + Duration::from_secs(5), false),
            "a duplicate callback never becomes a new message when history expires"
        );
    }

    #[test]
    fn failed_delivery_can_retry_without_releasing_a_newer_event_reservation() {
        let mut tracking = Tracking::default();
        let at = Instant::now();
        assert!(reserve_delivery(&mut tracking, 1, at, true));
        release_failed_delivery(&mut tracking, 1, at);
        assert!(reserve_delivery(&mut tracking, 1, at, false));
        let newer = at + Duration::from_secs(1);
        tracking.duplicates.insert(1, newer);
        assert!(reserve_delivery(&mut tracking, 2, newer, true));
        release_failed_delivery(&mut tracking, 1, at);
        assert_eq!(tracking.duplicates.get(&1), Some(&newer));
        assert_eq!(tracking.duplicates.get(&2), Some(&newer));
        assert!(!reserve_delivery(&mut tracking, 1, newer, false));
    }
    #[test]
    fn duplicate_event_delivery_requires_a_failed_reservation_even_after_delivery_history_expires()
    {
        let mut tracking = Tracking::default();
        let at = Instant::now();
        assert!(reserve_delivery(&mut tracking, 1, at, true));
        assert!(!reserve_delivery(
            &mut tracking,
            1,
            at + Duration::from_secs(6),
            false
        ));
        assert!(
            !reserve_delivery(&mut tracking, 3, at + Duration::from_secs(6), false),
            "a muted or focus-suppressed original event cannot become a new notification later"
        );
        assert!(reserve_delivery(
            &mut tracking,
            3,
            at + Duration::from_secs(6),
            true
        ));
        let failed = at + Duration::from_secs(6);
        release_failed_delivery(&mut tracking, 3, failed);
        assert!(reserve_delivery(
            &mut tracking,
            3,
            failed + Duration::from_secs(1),
            false
        ));
        tracking.retryable.remove(&3);
        assert!(!reserve_delivery(
            &mut tracking,
            3,
            failed + Duration::from_secs(7),
            false
        ));
    }
}

fn duplicate_suppressed(tracking: &mut Tracking, key: u64, at: Instant) -> bool {
    // Swiph3l: Keep a bounded event-identity history independent of user cooldown; duplicate callbacks do not extend their lifetime.
    tracking
        .duplicates
        .retain(|_, seen| at.duration_since(*seen) < Duration::from_secs(5));
    if tracking.duplicates.contains_key(&key) {
        return true;
    }
    tracking.duplicates.insert(key, at);
    if tracking.duplicates.len() > DELIVERY_HISTORY_LIMIT {
        if let Some(oldest) = tracking
            .duplicates
            .iter()
            .min_by_key(|(_, at)| **at)
            .map(|(key, _)| *key)
        {
            tracking.duplicates.remove(&oldest);
        }
    }
    false
}
