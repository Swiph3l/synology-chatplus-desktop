//! Browser notification events through WebView2; no remote Tauri IPC capability.
use tauri::{Emitter, Manager};
const EVENT_HISTORY_LIMIT: usize = 256;

struct EventHistory<T> {
    events: std::collections::VecDeque<(T, u64)>,
    read_generations: std::collections::HashMap<u64, u64>,
    next: u64,
}
impl<T> Default for EventHistory<T> {
    fn default() -> Self {
        Self {
            events: Default::default(),
            read_generations: Default::default(),
            next: 0,
        }
    }
}
impl<T: PartialEq> EventHistory<T> {
    fn observe(&mut self, event: T) -> (u64, bool) {
        if let Some((_, token)) = self.events.iter().find(|(seen, _)| *seen == event) {
            return (*token, false);
        }
        self.next += 1;
        self.events.push_back((event, self.next));
        if self.events.len() > EVENT_HISTORY_LIMIT {
            if let Some((_, token)) = self.events.pop_front() {
                self.read_generations.remove(&token);
            }
        }
        (self.next, true)
    }

    fn read_generation(&self, token: u64) -> Option<u64> {
        self.read_generations.get(&token).copied()
    }

    fn remember_read_generation(&mut self, token: u64, generation: u64) {
        self.read_generations.entry(token).or_insert(generation);
    }
}

pub async fn permission_state_for(app: &tauri::AppHandle, id: &str) -> String {
    #[cfg(not(windows))]
    {
        let Ok(service) = permission_service(&crate::state::current(app), id) else {
            return "unavailable".into();
        };
        let Some(view) = app.get_webview(&crate::services::label(id)) else {
            return "unavailable".into();
        };
        let bridge = app
            .state::<crate::desktop_notifications::Service>()
            .0
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .bridges
            .get(id)
            .copied();
        let Some((bridge_id, true)) = bridge else {
            return "unavailable".into();
        };
        if !view.url().is_ok_and(|source| {
            permission_scope_valid(
                &crate::state::current(app),
                &service,
                bridge_id,
                bridge,
                source.as_str(),
            )
        }) {
            return "unavailable".into();
        }
        let result = webkit::evaluate(
            &view,
            "typeof Notification==='undefined'?'unavailable':Notification.permission",
        )
        .await;
        if !current_bridge(app, id, bridge_id) || !crate::services::configured(app, &service) {
            return "unavailable".into();
        }
        if let Ok(value) = result {
            if let Ok(permission) = serde_json::from_str::<String>(&value) {
                if ["granted", "denied", "default", "unavailable"].contains(&permission.as_str()) {
                    return permission;
                }
            }
        }
    }
    #[cfg(windows)]
    {
        use webview2_com::CoTaskMemPWSTR;
        use windows::core::{w, PWSTR};
        let Ok(service) = permission_service(&crate::state::current(app), id) else {
            return "unavailable".into();
        };
        let Some(window) = app.get_webview(&crate::services::label(id)) else {
            return "unavailable".into();
        };
        let bridge = app
            .state::<crate::desktop_notifications::Service>()
            .0
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .bridges
            .get(id)
            .copied();
        let Some((bridge_id, true)) = bridge else {
            return "unavailable".into();
        };
        let query_app = app.clone();
        let (tx, rx) = tokio::sync::oneshot::channel();
        if window.with_webview(move |view| unsafe {
            if let Ok(core) = view.controller().CoreWebView2() {
                let mut source = PWSTR::null();
                if core.Source(&mut source).is_err() { return; }
                let source = CoTaskMemPWSTR::from(source).to_string();
                let current = query_app.state::<crate::desktop_notifications::Service>().0.lock()
                    .unwrap_or_else(|error| error.into_inner()).bridges.get(&service.id).copied();
                if !permission_scope_valid(&crate::state::current(&query_app), &service, bridge_id, current, &source) { return; }
                let _ = core.ExecuteScript(w!("typeof Notification === 'undefined' ? 'unavailable' : Notification.permission"),
                    &webview2_com::ExecuteScriptCompletedHandler::create(Box::new(move |status, value| {
                        let value = if status.is_ok() { serde_json::from_str::<String>(&value).unwrap_or_default() } else { "unknown".into() };
                        let _ = tx.send(value);
                        Ok(())
                    })));
            }
        }).is_ok() {
            if let Ok(Ok(value)) = tokio::time::timeout(std::time::Duration::from_secs(2), rx).await { return value; }
        }
    }
    let _ = (app, id);
    "unknown".into()
}

fn permission_service(
    settings: &crate::state::Settings,
    id: &str,
) -> Result<crate::providers::ServiceConfig, String> {
    settings
        .services
        .iter()
        .find(|service| service.id == id && service.enabled && service.supports_notifications())
        .cloned()
        .ok_or_else(|| "Desktop notifications are unavailable for this service.".into())
}

fn permission_scope_valid(
    settings: &crate::state::Settings,
    service: &crate::providers::ServiceConfig,
    bridge_id: u64,
    current: Option<(u64, bool)>,
    source: &str,
) -> bool {
    permission_grant_scope_valid(settings, service, Some((bridge_id, true)), current)
        && trusted_origin(service.activity_url(), source)
        && url::Url::parse(source)
            .is_ok_and(|source| service.provider.allows(&service.url, &source))
}

fn permission_grant_scope_valid(
    settings: &crate::state::Settings,
    service: &crate::providers::ServiceConfig,
    expected: Option<(u64, bool)>,
    current: Option<(u64, bool)>,
) -> bool {
    expected == current
        && permission_service(settings, &service.id).is_ok_and(|configured| {
            configured.provider == service.provider && configured.url == service.url
        })
}

// Swiph3l: An explicit grant is scoped to this profile and its configured origin;
// granting browser permission must not overwrite delivery preferences or OS policy.
pub async fn enable_permission_for(app: &tauri::AppHandle, id: &str) -> Result<(), String> {
    use tauri::Manager;
    let service = permission_service(&crate::state::current(app), id)?;
    let bridge = app
        .state::<crate::desktop_notifications::Service>()
        .0
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .bridges
        .get(id)
        .copied();
    enable_permission_captured(app, service, bridge).await
}

pub async fn enable_permission_captured(
    app: &tauri::AppHandle,
    service: crate::providers::ServiceConfig,
    bridge: Option<(u64, bool)>,
) -> Result<(), String> {
    use tauri::Manager;
    let record = |reason| {
        let settings = crate::state::current(app);
        let current = app
            .state::<crate::desktop_notifications::Service>()
            .0
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .bridges
            .get(&service.id)
            .copied();
        // Swiph3l: A failed old grant must not be attributed to a replacement
        // account/profile using the same stored service ID.
        if permission_grant_scope_valid(&settings, &service, bridge, current) {
            crate::diagnostics::notification_with_settings(
                app,
                &settings,
                &service.id,
                crate::diagnostics::NotificationEvent::ProviderPermissionChecked,
                reason,
                bridge.map_or(0, |(generation, _)| generation),
            );
        }
    };
    record(crate::diagnostics::NotificationReason::ProviderPermissionGrantRequested);
    let result = grant_permission_captured(app, &service, bridge).await;
    if result.is_err() {
        record(crate::diagnostics::NotificationReason::ProviderPermissionGrantFailed);
    }
    result
}

async fn grant_permission_captured(
    app: &tauri::AppHandle,
    service: &crate::providers::ServiceConfig,
    bridge: Option<(u64, bool)>,
) -> Result<(), String> {
    let id = service.id.as_str();
    let permission = crate::desktop_notifications::permission(app);
    if !permission.granted {
        return Err(permission.message);
    }
    #[cfg(windows)]
    {
        use tauri::Manager;
        use webview2_com::CoTaskMemPWSTR;
        use webview2_com::Microsoft::Web::WebView2::Win32::*;
        use windows::core::{Interface, HSTRING, PWSTR};
        let window = app
            .get_webview(&crate::services::label(id))
            .ok_or("Open this service first.")?;
        // Swiph3l: Preserve the caller's profile generation through the grant;
        // resolving its ID again could target a replacement session.
        let bridge_id = bridge
            .filter(|(_, available)| *available)
            .map(|(id, _)| id)
            .ok_or("Provider notification bridge unavailable. Reload the service and retry.")?;
        let origin = url::Url::parse(service.activity_url())
            .map_err(|_| "Configure a valid service URL first.")?
            .origin()
            .ascii_serialization();
        let validate_with_settings = |settings: &crate::state::Settings, source: &str| {
            let bridge = app
                .state::<crate::desktop_notifications::Service>()
                .0
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .bridges
                .get(id)
                .copied();
            permission_scope_valid(settings, &service, bridge_id, bridge, source)
        };
        let validate = |source: &str| validate_with_settings(&crate::state::current(app), source);
        if !validate(
            window
                .url()
                .map_err(|_| "Could not inspect the provider session.")?
                .as_str(),
        ) {
            return Err("Provider session changed. Open the configured service and retry.".into());
        }
        let (tx, rx) = tokio::sync::oneshot::channel();
        let response = std::sync::Arc::new(std::sync::Mutex::new(Some(tx)));
        let request_app = app.clone();
        let request_service = (*service).clone();
        window
            .with_webview(move |view| unsafe {
                let result = (|| -> windows::core::Result<()> {
                    let core = view.controller().CoreWebView2()?;
                    let mut source = PWSTR::null();
                    core.Source(&mut source)?;
                    let source = CoTaskMemPWSTR::from(source).to_string();
                    let current = request_app
                        .state::<crate::desktop_notifications::Service>()
                        .0
                        .lock()
                        .unwrap_or_else(|error| error.into_inner())
                        .bridges
                        .get(&request_service.id)
                        .copied();
                    if !permission_scope_valid(
                        &crate::state::current(&request_app),
                        &request_service,
                        bridge_id,
                        current,
                        &source,
                    ) {
                        return Err(windows::core::Error::from_hresult(windows::core::HRESULT(
                            0x80070005_u32 as i32,
                        )));
                    }
                    let profile = core
                        .cast::<ICoreWebView2_13>()?
                        .Profile()?
                        .cast::<ICoreWebView2Profile4>()?;
                    let callback_response = response.clone();
                    profile.SetPermissionState(
                        COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS,
                        &HSTRING::from(origin),
                        COREWEBVIEW2_PERMISSION_STATE_ALLOW,
                        &webview2_com::SetPermissionStateCompletedHandler::create(Box::new(
                            move |result| {
                                complete_permission_grant(&callback_response, result.is_ok());
                                Ok(())
                            },
                        )),
                    )
                })();
                if result.is_err() {
                    complete_permission_grant(&response, false);
                }
            })
            .map_err(|_| "Could not access WebView notification permission.")?;
        return match tokio::time::timeout(std::time::Duration::from_secs(2), rx).await {
            Ok(Ok(true))
                if validate(
                    window
                        .url()
                        .map_err(|_| "Provider session changed.")?
                        .as_str(),
                ) =>
            {
                let state = permission_state_for(app, id).await;
                let settings = crate::state::current(app);
                if !validate_with_settings(
                    &settings,
                    window
                        .url()
                        .map_err(|_| "Provider session changed.")?
                        .as_str(),
                ) {
                    return Err(
                        "Provider session changed. Open the configured service and retry.".into(),
                    );
                }
                crate::diagnostics::notification_with_settings(
                    app,
                    &settings,
                    id,
                    crate::diagnostics::NotificationEvent::PermissionChecked,
                    if state == "granted" {
                        crate::diagnostics::NotificationReason::ProviderOriginGranted
                    } else {
                        crate::diagnostics::NotificationReason::ProviderPermissionRefreshRequired
                    },
                    bridge_id,
                );
                Ok(())
            }
            Ok(Ok(true)) => {
                Err("Provider session changed. Open the configured service and retry.".into())
            }
            _ => Err(
                "Could not enable provider notifications. Reload this service and retry.".into(),
            ),
        };
    }
    #[cfg(not(windows))]
    {
        let current = app
            .state::<crate::desktop_notifications::Service>()
            .0
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .bridges
            .get(id)
            .copied();
        let Some((bridge_id, true)) = bridge else {
            return Err(
                "Provider notification bridge unavailable. Reload the service and retry.".into(),
            );
        };
        let view = app
            .get_webview(&crate::services::label(id))
            .ok_or("Open this service first.")?;
        if !permission_grant_scope_valid(&crate::state::current(app), service, bridge, current)
            || !view.url().is_ok_and(|source| {
                permission_scope_valid(
                    &crate::state::current(app),
                    service,
                    bridge_id,
                    current,
                    source.as_str(),
                )
            })
        {
            return Err(
                "Provider notification session changed. Reload the service and retry.".into(),
            );
        }
        // The WebKit shim already exposes browser permission; native OS and
        // saved global/per-service preferences remain authoritative.
        Ok(())
    }
}

#[cfg(any(windows, test))]
fn complete_permission_grant(
    response: &std::sync::Mutex<Option<tokio::sync::oneshot::Sender<bool>>>,
    succeeded: bool,
) {
    if let Some(sender) = response
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .take()
    {
        let _ = sender.send(succeeded);
    }
}
pub fn trusted_origin(server: &str, sender: &str) -> bool {
    let (Ok(server), Ok(sender)) = (url::Url::parse(server), url::Url::parse(sender)) else {
        return false;
    };
    matches!(sender.scheme(), "http" | "https")
        && sender.username().is_empty()
        && sender.password().is_none()
        && server.origin() == sender.origin()
}

fn viewing_query(tag: &str, title: &str, arrival: u64) -> String {
    let payload = serde_json::json!({
        "tag": bounded_notification_tag(tag),
        "title": title.chars().take(160).collect::<String>(),
        "arrival": arrival,
    });
    // Swiph3l: The arrival counter prevents an older query from releasing a newer
    // renderer barrier; missing hooks/unknown tags stay conservative, without exposing bodies.
    format!("(()=>{{try{{return window.__chatplusIsViewingNotification?.({payload})===true}}catch{{return false}}}})()")
}

fn observation_script(
    service: &crate::providers::ServiceConfig,
    tag: &str,
    title: &str,
    arrival: u64,
) -> String {
    let Ok(url) = url::Url::parse(service.activity_url()) else {
        return "false".into();
    };
    if !matches!(url.scheme(), "http" | "https") {
        return "false".into();
    }
    let origin = serde_json::json!(url.origin().ascii_serialization());
    let viewed = viewing_query(tag, title, arrival);
    let result = if service.provider == crate::providers::ProviderId::Discord {
        let tag = serde_json::json!(bounded_notification_tag(tag));
        format!("{{viewed,conversation:window.__chatplusNotificationConversation?.({tag})??null}}")
    } else {
        "viewed".into()
    };
    // The top-level page can navigate after the native event's sender was validated.
    format!("(()=>{{if(location.origin!=={origin})return false; const viewed={viewed}; return {result};}})()")
}

fn observation(value: &str) -> (bool, Option<u64>) {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Evidence {
        viewed: bool,
        conversation: Option<String>,
    }
    if value.len() > 128 {
        return (false, None);
    }
    if let Ok(evidence) = serde_json::from_str::<Evidence>(value) {
        let channel = evidence
            .conversation
            .filter(|s| {
                (17..=20).contains(&s.len())
                    && !s.starts_with('0')
                    && s.bytes().all(|b| b.is_ascii_digit())
            })
            .and_then(|s| s.parse().ok());
        (evidence.viewed, channel)
    } else {
        (serde_json::from_str::<bool>(value).unwrap_or(false), None)
    }
}

fn bounded_notification_tag(tag: &str) -> &str {
    // Swiph3l: Opaque correlation evidence must stay exact. A clipped prefix
    // could match a different event, so oversized tags remain unknown.
    if tag.chars().take(513).count() > 512 {
        ""
    } else {
        tag
    }
}

#[cfg(any(windows, test))]
fn parse_viewing_result(value: &str) -> bool {
    value.len() <= 16 && serde_json::from_str::<bool>(value).unwrap_or(false)
}

#[cfg(any(windows, test))]
fn viewing_outcome(succeeded: bool, value: &str) -> (bool, crate::diagnostics::NotificationReason) {
    use crate::diagnostics::NotificationReason as Reason;
    let viewed = succeeded && parse_viewing_result(value);
    (
        viewed,
        if !succeeded {
            Reason::ViewingQueryFailed
        } else if viewed {
            Reason::ConversationViewed
        } else {
            Reason::ViewingQueryUnproven
        },
    )
}

#[cfg(any(windows, test))]
#[derive(Clone, Copy)]
enum NotificationField {
    Title,
    Body,
    Tag,
}

#[cfg(any(windows, test))]
struct NotificationContent {
    title: String,
    body: String,
    tag: String,
}

#[cfg(any(windows, test))]
fn read_notification_content<E>(
    mut read: impl FnMut(NotificationField) -> Result<String, E>,
    fallback_title: &str,
    fallback_body: &str,
) -> NotificationContent {
    // Swiph3l: Preview/property failures cannot erase an already trusted arrival;
    // an unavailable tag means unknown conversation evidence, never a guessed ID.
    let text = |value: Result<String, E>, fallback: &str, limit| {
        let value = value.unwrap_or_default();
        let value = if value.trim().is_empty() {
            fallback
        } else {
            &value
        };
        value.chars().take(limit).collect()
    };
    NotificationContent {
        title: text(read(NotificationField::Title), fallback_title, 160),
        body: text(read(NotificationField::Body), fallback_body, 500),
        tag: bounded_notification_tag(&read(NotificationField::Tag).unwrap_or_default()).into(),
    }
}

#[cfg(any(windows, test))]
enum NotificationDispatch<T, D> {
    Query(T, D),
    Conservative(T),
}

#[cfg(any(windows, test))]
fn notification_dispatch<T, D, E>(
    incoming: T,
    deferral: Result<D, E>,
) -> NotificationDispatch<T, D> {
    // Swiph3l: A failed native deferral disables the asynchronous query, not the
    // verified message; retaining its payload allows immediate conservative delivery.
    match deferral {
        Ok(deferral) => NotificationDispatch::Query(incoming, deferral),
        Err(_) => NotificationDispatch::Conservative(incoming),
    }
}

#[cfg(any(windows, test))]
struct PendingQueries<T> {
    next: u64,
    values: std::collections::HashMap<u64, T>,
}

#[cfg(any(windows, test))]
impl<T> Default for PendingQueries<T> {
    fn default() -> Self {
        Self {
            next: 0,
            values: Default::default(),
        }
    }
}

#[cfg(any(windows, test))]
impl<T> PendingQueries<T> {
    fn insert(&mut self, value: T) -> u64 {
        self.next += 1;
        self.values.insert(self.next, value);
        self.next
    }

    fn take(&mut self, token: u64) -> Option<T> {
        self.values.remove(&token)
    }
    fn replace(&mut self, value: T) -> u64 {
        self.values.clear();
        self.insert(value)
    }
}

#[cfg(windows)]
#[derive(Clone)]
struct PendingNotification {
    center_id: Option<u64>,
    service: crate::providers::ServiceConfig,
    title: String,
    body: String,
    tag: String,
    identity: String,
    first_observation: bool,
    generation: u64,
    visibility_generation: u64,
    bridge_id: u64,
    provider_silent: bool,
    lifetime: std::rc::Rc<BrowserNotification>,
}

#[cfg(any(windows, test))]
#[derive(Default)]
struct NotificationLifetime {
    closed: bool,
    activation_started: bool,
}

#[cfg(any(windows, test))]
impl NotificationLifetime {
    fn close(&mut self) -> bool {
        let first = !self.closed;
        self.closed = true;
        first
    }
    fn begin_activation(&mut self) -> bool {
        if self.closed || self.activation_started {
            return false;
        }
        self.activation_started = true;
        true
    }
    fn can_show(&self) -> bool {
        !self.closed && !self.activation_started
    }
}

#[cfg(windows)]
struct BrowserNotification {
    notification: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Notification,
    close_token: std::cell::Cell<Option<i64>>,
    state: std::cell::RefCell<NotificationLifetime>,
    focus_token: std::cell::Cell<Option<u64>>,
    fence_started: std::cell::Cell<bool>,
}

#[cfg(windows)]
impl Drop for BrowserNotification {
    fn drop(&mut self) {
        if let Some(token) = self.close_token.take() {
            unsafe {
                let _ = self.notification.remove_CloseRequested(token);
            }
        }
    }
}

#[cfg(windows)]
fn retain_browser_notification(
    app: &tauri::AppHandle,
    notification: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Notification,
    service: &crate::providers::ServiceConfig,
    identity: &str,
    generation: u64,
    bridge_id: u64,
) -> windows::core::Result<std::rc::Rc<BrowserNotification>> {
    let lifetime = std::rc::Rc::new(BrowserNotification {
        notification: notification.clone(),
        close_token: std::cell::Cell::new(None),
        state: Default::default(),
        focus_token: std::cell::Cell::new(None),
        fence_started: std::cell::Cell::new(false),
    });
    let weak = std::rc::Rc::downgrade(&lifetime);
    let close_app = app.clone();
    let close_service = service.clone();
    let close_identity = identity.to_owned();
    let mut token = 0;
    unsafe {
        notification.add_CloseRequested(
            &webview2_com::NotificationCloseRequestedEventHandler::create(Box::new(move |_, _| {
                let Some(lifetime) = weak.upgrade() else {
                    return Ok(());
                };
                if !lifetime.state.borrow_mut().close() {
                    return Ok(());
                }
                // Swiph3l: Discord replaces older browser notifications in a channel.
                // Honor the public close lifecycle without interpreting it as read.
                NOTIFICATION_ACTIVATIONS.with(|contexts| {
                    contexts.borrow_mut().retain(|context| {
                        !(context.service.id == close_service.id
                            && context.identity == close_identity
                            && context.generation == generation)
                    })
                });
                crate::desktop_notifications::withdraw_for(
                    &close_service.id,
                    &close_identity,
                    generation,
                );
                let activating = lifetime.state.borrow().activation_started;
                if activating {
                    if let Some(token) = lifetime.focus_token.get() {
                        queue_activation_fence(&close_app, token);
                    }
                }
                if crate::services::configured(&close_app, &close_service)
                    && current_bridge(&close_app, &close_service.id, bridge_id)
                {
                    crate::diagnostics::notification(
                        &close_app,
                        &close_service.id,
                        crate::diagnostics::NotificationEvent::ToastDismissed,
                        crate::diagnostics::NotificationReason::ProviderClosed,
                        generation,
                    );
                }
                Ok(())
            })),
            &mut token,
        )?;
    }
    lifetime.close_token.set(Some(token));
    Ok(lifetime)
}

#[cfg(windows)]
impl PendingNotification {
    fn finish(&self, app: &tauri::AppHandle, provider_viewed: bool) -> bool {
        // Swiph3l: Removed/disabled services and acknowledged events are terminal
        // too; none may leave an arrival pending after its native query ends.
        crate::unread::complete_incoming_for(
            app,
            &self.service.id,
            self.generation,
            self.first_observation,
        );
        if !crate::services::configured(app, &self.service)
            || !current_bridge(app, &self.service.id, self.bridge_id)
        {
            crate::diagnostics::notification(
                app,
                &self.service.id,
                crate::diagnostics::NotificationEvent::ToastSuppressed,
                crate::diagnostics::NotificationReason::StaleOrBackground,
                self.generation,
            );
            return false;
        }
        // Swiph3l: Discord's DM-only read scope cannot suppress an unclassified
        // server/channel notification merely because its generation was observed.
        let owns_unread = crate::unread::provider_tracks_browser_arrivals(self.service.provider);
        if owns_unread && crate::unread::acknowledged_after(app, &self.service.id, self.generation)
        {
            crate::unread::accept_read_for(app, &self.service.id, &[self.generation]);
            crate::diagnostics::notification(
                app,
                &self.service.id,
                crate::diagnostics::NotificationEvent::ToastSuppressed,
                crate::diagnostics::NotificationReason::ExactArrival,
                self.generation,
            );
            return false;
        }
        let viewed = if self.service.supports_unread() {
            crate::unread::incoming_for(
                app,
                &self.service.id,
                self.first_observation,
                self.generation,
                self.visibility_generation,
                provider_viewed,
            )
        } else {
            crate::unread::actively_viewed(
                app,
                &self.service.id,
                self.visibility_generation,
                provider_viewed,
            )
        };
        // Swiph3l: A trusted read can precede completion of this native query.
        // Retry its current proof on completion instead of waiting for another gesture.
        if let Some(view) = app.get_webview(&crate::services::label(&self.service.id)) {
            let _ = view.eval(&format!(
                "window.__chatplusCompleteArrival?.({})",
                self.generation
            ));
        }
        // Swiph3l: A readonly query may retire its tag only after native visibility
        // revalidation and only when this arrival owns no cached unread.
        if owns_unread
            && viewed
            && !crate::unread::arrival_requires_read(app, &self.service.id, self.generation)
        {
            crate::unread::accept_read_for(app, &self.service.id, &[self.generation]);
        }
        if !self.lifetime.state.borrow().can_show() {
            crate::diagnostics::notification(
                app,
                &self.service.id,
                crate::diagnostics::NotificationEvent::ToastSuppressed,
                crate::diagnostics::NotificationReason::ProviderClosed,
                self.generation,
            );
            return false;
        }
        crate::desktop_notifications::deliver_for(
            app,
            crate::desktop_notifications::NotificationDelivery {
                service: &self.service,
                bridge_id: self.bridge_id,
                title: &self.title,
                body: &self.body,
                identity: &self.identity,
                first_observation: self.first_observation,
                visibility_generation: self.visibility_generation,
                provider_viewed,
                arrival_generation: self.generation,
                provider_silent: self.provider_silent,
            },
        )
    }
}

#[cfg(windows)]
struct NotificationQuery {
    notification: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Notification,
    deferral: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Deferral,
    pending: PendingNotification,
    completed: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

#[cfg(windows)]
thread_local! {
    // Swiph3l: Notification and deferral interfaces belong to the WebView UI apartment;
    // async timers carry only a token, never an unsafe cross-thread COM reference.
    static NOTIFICATION_QUERIES: std::cell::RefCell<PendingQueries<NotificationQuery>> = std::cell::RefCell::new(PendingQueries::default());
    // Only bounded originating browser notification handles stay on this COM
    // apartment. Toast callbacks carry a native identity, never a provider URL.
    static NOTIFICATION_ACTIVATIONS: std::cell::RefCell<std::collections::VecDeque<NotificationActivation>> = std::cell::RefCell::new(std::collections::VecDeque::new());
    static ACTIVATION_FOCUS: std::cell::RefCell<PendingQueries<ActivationFocus>> = std::cell::RefCell::new(PendingQueries::default());
    static ATTENTION_QUERIES: std::cell::RefCell<PendingQueries<AttentionQueryContext>> = std::cell::RefCell::new(PendingQueries::default());
}

#[cfg(windows)]
struct AttentionQueryContext {
    core: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    service: crate::providers::ServiceConfig,
    bridge: u64,
    query: crate::unread::AttentionQuery,
    observation: UnreadObservation,
    completed: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

#[cfg(windows)]
struct NotificationActivation {
    center_id: Option<u64>,
    lifetime: std::rc::Rc<BrowserNotification>,
    service: crate::providers::ServiceConfig,
    identity: String,
    bridge_id: u64,
    generation: u64,
    tag: String,
}

#[cfg(windows)]
struct ActivationFocus {
    context: NotificationActivation,
    click: crate::services::NotificationClick,
    provider_click_reported: bool,
}

pub(crate) fn current_bridge(app: &tauri::AppHandle, id: &str, bridge_id: u64) -> bool {
    app.state::<crate::desktop_notifications::Service>()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .bridges
        .get(id)
        .is_some_and(|(current, _)| *current == bridge_id)
}

#[cfg(windows)]
fn query_attention_epoch(
    app: &tauri::AppHandle,
    service: &crate::providers::ServiceConfig,
    bridge: u64,
    core: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    observation: UnreadObservation,
) {
    let Some(query) = observation.begin_epoch_query(app, service) else {
        return;
    };
    start_attention_query(
        app,
        AttentionQueryContext {
            core: core.clone(),
            service: service.clone(),
            bridge,
            query,
            observation,
            completed: Default::default(),
        },
    );
}

#[cfg(windows)]
fn retain_attention_query(
    mut pending: AttentionQueryContext,
) -> Option<(u64, std::sync::Arc<std::sync::atomic::AtomicBool>)> {
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    };
    pending.completed = Arc::new(AtomicBool::new(false));
    let completed = pending.completed.clone();
    let token = ATTENTION_QUERIES.with(|queries| {
        let mut queries = queries.borrow_mut();
        queries.values.retain(|_, previous| {
            if previous.service.id == pending.service.id {
                previous.completed.store(true, Ordering::Release);
                false
            } else {
                true
            }
        });
        if queries.values.len() >= EVENT_HISTORY_LIMIT {
            return None;
        }
        Some(queries.insert(pending))
    });
    token.map(|token| (token, completed))
}

#[cfg(windows)]
fn start_attention_query(app: &tauri::AppHandle, pending: AttentionQueryContext) {
    use std::sync::atomic::Ordering;
    use windows::core::w;
    let Some(remaining) =
        crate::unread::attention_query_remaining_for(app, &pending.service.id, &pending.query)
    else {
        return;
    };
    if !crate::services::configured(app, &pending.service)
        || !current_bridge(app, &pending.service.id, pending.bridge)
    {
        return;
    }
    let core = pending.core.clone();
    let Some((token, completed)) = retain_attention_query(pending) else {
        return;
    };
    let timer_app = app.clone();
    let timer_completed = completed.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(remaining.min(std::time::Duration::from_secs(2))).await;
        if timer_completed.load(Ordering::Acquire) {
            return;
        }
        let dispatcher = timer_app.clone();
        let _ = dispatcher
            .run_on_main_thread(move || finish_attention_query(&timer_app, token, false, "null"));
    });
    let callback_app = app.clone();
    // Swiph3l: Bridge IDs last for a WebView, while renderer revisions restart on
    // reload. Query only the current document's opaque nonce before accepting its
    // attention projection; no provider stores, title or page data are inspected.
    let result = unsafe {
        core.ExecuteScript(
        w!("typeof window.__chatplusUnreadObservationEpoch === 'string' ? window.__chatplusUnreadObservationEpoch : null"),
        &webview2_com::ExecuteScriptCompletedHandler::create(Box::new(move |status, value| {
            finish_attention_query(&callback_app, token, status.is_ok(), &value);
            Ok(())
        })),
    )
    };
    if result.is_err() {
        finish_attention_query(app, token, false, "null");
    }
}

#[cfg(windows)]
fn retry_attention_query(app: &tauri::AppHandle, pending: AttentionQueryContext) {
    let Some(remaining) =
        crate::unread::attention_query_remaining_for(app, &pending.service.id, &pending.query)
    else {
        return;
    };
    let Some((token, completed)) = retain_attention_query(pending) else {
        return;
    };
    let handle = app.clone();
    // Swiph3l: Worker-origin dispatch is a real delay; run_on_main_thread alone
    // may execute inline. Retained COM stays on its original UI apartment.
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(remaining.min(std::time::Duration::from_millis(50))).await;
        if completed.load(std::sync::atomic::Ordering::Acquire) {
            return;
        }
        let dispatcher = handle.clone();
        let _ = dispatcher.run_on_main_thread(move || {
            if let Some(pending) =
                ATTENTION_QUERIES.with(|queries| queries.borrow_mut().take(token))
            {
                pending
                    .completed
                    .store(true, std::sync::atomic::Ordering::Release);
                // Reuses the original native ticket and checks the current epoch
                // again; a newer observation/navigation cannot be overwritten.
                start_attention_query(&handle, pending);
            }
        });
    });
}

#[cfg(windows)]
fn finish_attention_query(app: &tauri::AppHandle, token: u64, succeeded: bool, value: &str) {
    use webview2_com::CoTaskMemPWSTR;
    use windows::core::PWSTR;
    let Some(pending) = ATTENTION_QUERIES.with(|queries| queries.borrow_mut().take(token)) else {
        return;
    };
    pending
        .completed
        .store(true, std::sync::atomic::Ordering::Release);
    if !succeeded {
        return;
    }
    let Some(epoch) =
        verified_observation_epoch(pending.observation.attention_epoch.as_deref(), value)
    else {
        return;
    };
    if !current_bridge(app, &pending.service.id, pending.bridge) {
        return;
    }
    let mut source = PWSTR::null();
    if unsafe { pending.core.Source(&mut source) }.is_err() {
        return;
    }
    let source = CoTaskMemPWSTR::from(source).to_string();
    if !trusted_origin(pending.service.activity_url(), &source)
        || (pending.observation.server_read_through.is_some()
            && !url::Url::parse(&source)
                .is_ok_and(|url| mattermost_activity_route(&pending.service.url, &url)))
    {
        return;
    }
    let result = pending.observation.publish_epoch_query(
        app,
        &pending.service,
        pending.bridge,
        &pending.query,
        &epoch,
    );
    if result == crate::unread::AttentionPublication::Retry {
        retry_attention_query(app, pending);
    }
}

#[cfg(windows)]
pub fn report_user_dismissal(app: &tauri::AppHandle, id: &str, identity: &str, generation: u64) {
    let context = NOTIFICATION_ACTIVATIONS.with(|contexts| {
        let mut contexts = contexts.borrow_mut();
        let i = contexts.iter().position(|c| {
            c.service.id == id && c.identity == identity && c.generation == generation
        })?;
        contexts.remove(i)
    });
    if let Some(context) = context {
        if crate::services::configured(app, &context.service)
            && current_bridge(app, id, context.bridge_id)
            && context.lifetime.state.borrow_mut().close()
        {
            unsafe {
                let _ = context.lifetime.notification.ReportClosed();
            }
        }
    }
}

#[cfg(windows)]
pub fn activate_center_notice(
    app: &tauri::AppHandle,
    service: &crate::providers::ServiceConfig,
    notice: u64,
    click: crate::services::NotificationClick,
) -> bool {
    let target = NOTIFICATION_ACTIVATIONS.with(|contexts| {
        let contexts = contexts.borrow();
        let context = contexts.iter().find(|context| {
            context.center_id == Some(notice)
                && context.service.id == service.id
                && context.service.provider == service.provider
                && context.service.url == service.url
                && current_bridge(app, &service.id, context.bridge_id)
        })?;
        Some((context.identity.clone(), context.generation))
    });
    target.is_some_and(|(identity, generation)| {
        report_activation(app, &service.id, &identity, generation, click)
    })
}

#[cfg(windows)]
pub fn report_activation(
    app: &tauri::AppHandle,
    id: &str,
    identity: &str,
    generation: u64,
    click: crate::services::NotificationClick,
) -> bool {
    if !click.current(app) {
        return false;
    }
    let context = NOTIFICATION_ACTIVATIONS.with(|contexts| {
        let mut contexts = contexts.borrow_mut();
        let position = contexts.iter().position(|context| {
            context.service.id == id
                && context.identity == identity
                && context.generation == generation
        })?;
        contexts.remove(position)
    });
    use crate::diagnostics::{
        notification, NotificationEvent as Event, NotificationReason as Reason,
    };
    let Some(context) = context else {
        notification(
            app,
            id,
            Event::ToastSuppressed,
            Reason::ActivationUnavailable,
            generation,
        );
        return false;
    };
    if !crate::services::configured(app, &context.service)
        || !current_bridge(app, id, context.bridge_id)
        || !click.current(app)
        || !context.lifetime.state.borrow_mut().begin_activation()
    {
        notification(
            app,
            id,
            Event::ToastSuppressed,
            Reason::ActivationUnavailable,
            context.generation,
        );
        return false;
    }
    // Swiph3l: Report the public click before host focus. Discord closes current
    // notifications on focus, which can invalidate a queued click before routing.
    let reported = unsafe { context.lifetime.notification.ReportClicked() }.is_ok();
    if !click.current(app) {
        return true;
    }
    let deadline = click.renderer_deadline();
    let wait_for_close = context.service.provider == crate::providers::ProviderId::Discord
        && !context.lifetime.state.borrow().closed;
    let lifetime = context.lifetime.clone();
    let token = ACTIVATION_FOCUS.with(|values| {
        let mut values = values.borrow_mut();
        // A later explicit toast click cancels an older queued restoration.
        values.replace(ActivationFocus {
            context,
            click,
            provider_click_reported: reported,
        })
    });
    lifetime.focus_token.set(Some(token));
    if !reported {
        // The retained service is still a valid fallback when the browser can
        // no longer route the notification to a specific conversation.
        finish_activation_focus(app, token);
        return true;
    }
    // Discord closes its browser notification inside onclick before routing.
    // Queue the fence after that checkpoint, while its JS stack must complete.
    // Other providers may not close; their callback still receives a renderer turn.
    if !wait_for_close {
        queue_activation_fence(app, token);
    }
    let timer_app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep_until(deadline.into()).await;
        let dispatcher = timer_app.clone();
        let _ = dispatcher.run_on_main_thread(move || finish_activation_focus(&timer_app, token));
    });
    true
}

#[cfg(windows)]
fn queue_activation_fence(app: &tauri::AppHandle, token: u64) {
    let id = ACTIVATION_FOCUS.with(|values| {
        let values = values.borrow();
        let pending = values.values.get(&token)?;
        if !pending.click.current(app) {
            return None;
        }
        let context = &pending.context;
        (!context.lifetime.fence_started.replace(true)).then(|| context.service.id.clone())
    });
    let Some(id) = id else {
        return;
    };
    let callback_app = app.clone();
    if !app
        .get_webview(&crate::services::label(&id))
        .is_some_and(|view| {
            view.eval_with_callback("true", move |_| {
                finish_activation_focus(&callback_app, token)
            })
            .is_ok()
        })
    {
        finish_activation_focus(app, token);
    }
}

#[cfg(any(windows, target_os = "linux", test))]
pub(crate) fn activation_selection_current(
    at_click: Option<&str>,
    current: Option<&str>,
    target: &str,
) -> bool {
    current == at_click || current == Some(target)
}

#[cfg(any(windows, test))]
fn activation_read_intent(
    provider: crate::providers::ProviderId,
    provider_click_reported: bool,
) -> bool {
    provider_click_reported && provider == crate::providers::ProviderId::Discord
}

#[cfg(windows)]
fn finish_activation_focus(app: &tauri::AppHandle, token: u64) {
    use crate::services::Activation;
    let pending = ACTIVATION_FOCUS.with(|values| values.borrow_mut().take(token));
    let Some(pending) = pending else {
        return;
    };
    let context = &pending.context;
    use crate::diagnostics::{
        notification, NotificationEvent as Event, NotificationReason as Reason,
    };
    // Retry just the restore, never ReportClicked. A fresh token invalidates
    // the original renderer fence and timeout. COM objects stay on this thread.
    let succeeded = match crate::window::activate_notification_for(
        app,
        &context.service,
        context.bridge_id,
        &pending.click,
    ) {
        Ok(Activation::Busy) => {
            let next = ACTIVATION_FOCUS.with(|values| values.borrow_mut().replace(pending));
            crate::window::retry_notification_focus(app, move |app| {
                finish_activation_focus(app, next)
            });
            return;
        }
        Ok(Activation::Stale) => {
            notification(
                app,
                &context.service.id,
                Event::ToastSuppressed,
                Reason::ActivationUnavailable,
                context.generation,
            );
            return;
        }
        Ok(Activation::Activated) => true,
        Err(_) => false,
    };
    if !succeeded {
        let _ = app.emit_to("main", "notification-issue", ());
    }
    if succeeded
        && activation_read_intent(context.service.provider, pending.provider_click_reported)
        && crate::services::configured(app, &context.service)
        && current_bridge(app, &context.service.id, context.bridge_id)
        && pending.click.current(app)
    {
        // Arm only a bounded view intent; the renderer still needs exact latest
        // DM evidence and native validation. The click itself acknowledges nothing.
        crate::unread::prepare_toast_read_for(app, &context.service.id, &context.tag);
    }
    notification(
        app,
        &context.service.id,
        if succeeded {
            Event::ProviderActivated
        } else {
            Event::ToastSuppressed
        },
        match (succeeded, pending.provider_click_reported) {
            (true, true) => Reason::ProviderActivation,
            (true, false) => Reason::ProviderActivationFallback,
            (false, _) => Reason::ActivationFailed,
        },
        context.generation,
    );
}

#[cfg(windows)]
fn finish_native_notification(
    app: &tauri::AppHandle,
    notification: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Notification,
    pending: &PendingNotification,
    provider_viewed: bool,
) {
    if !pending.finish(app, provider_viewed) {
        return;
    }
    let open = pending.lifetime.state.borrow().can_show();
    if open && unsafe { notification.ReportShown() }.is_ok() {
        if pending.lifetime.state.borrow().closed {
            crate::desktop_notifications::withdraw_for(
                &pending.service.id,
                &pending.identity,
                pending.generation,
            );
            return;
        }
        NOTIFICATION_ACTIVATIONS.with(|contexts| {
            let mut contexts = contexts.borrow_mut();
            if contexts.len() >= EVENT_HISTORY_LIMIT {
                if let Some(expired) = contexts.pop_front() {
                    crate::desktop_notifications::withdraw_for(
                        &expired.service.id,
                        &expired.identity,
                        expired.generation,
                    );
                }
            }
            contexts.push_back(NotificationActivation {
                center_id: pending.center_id,
                lifetime: pending.lifetime.clone(),
                service: pending.service.clone(),
                identity: pending.identity.clone(),
                bridge_id: pending.bridge_id,
                generation: pending.generation,
                tag: pending.tag.clone(),
            });
        });
    } else {
        crate::desktop_notifications::withdraw_for(
            &pending.service.id,
            &pending.identity,
            pending.generation,
        );
    }
}

#[cfg(windows)]
fn finish_query(
    app: &tauri::AppHandle,
    token: u64,
    provider_viewed: bool,
    conversation: Option<u64>,
    reason: crate::diagnostics::NotificationReason,
) {
    let query = NOTIFICATION_QUERIES.with(|queries| queries.borrow_mut().take(token));
    let Some(query) = query else {
        return;
    };
    if current_bridge(app, &query.pending.service.id, query.pending.bridge_id)
        && crate::services::configured(app, &query.pending.service)
    {
        crate::notification_center::group(
            app,
            &query.pending.service,
            query.pending.center_id,
            conversation,
        );
    }
    // Swiph3l: Callback, synchronous failure and timeout compete for one record;
    // only the winner may deliver, report shown and complete the native deferral.
    query
        .completed
        .store(true, std::sync::atomic::Ordering::Release);
    crate::diagnostics::notification(
        app,
        &query.pending.service.id,
        crate::diagnostics::NotificationEvent::ViewingChecked,
        reason,
        query.pending.generation,
    );
    finish_native_notification(app, &query.notification, &query.pending, provider_viewed);
    unsafe {
        let _ = query.deferral.Complete();
    }
}

#[cfg(windows)]
fn query_notification_view(
    app: &tauri::AppHandle,
    core: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    notification: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Notification,
    deferral: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Deferral,
    pending: PendingNotification,
) {
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    };
    use windows::core::HSTRING;
    if NOTIFICATION_QUERIES.with(|queries| queries.borrow().values.len() >= EVENT_HISTORY_LIMIT) {
        // Bound unresponsive-renderer work without delaying trusted arrivals.
        crate::diagnostics::notification(
            app,
            &pending.service.id,
            crate::diagnostics::NotificationEvent::ViewingChecked,
            crate::diagnostics::NotificationReason::ViewingQueryUnavailable,
            pending.generation,
        );
        finish_native_notification(app, &notification, &pending, false);
        let _ = unsafe { deferral.Complete() };
        return;
    }
    let completed = Arc::new(AtomicBool::new(false));
    let script = HSTRING::from(observation_script(
        &pending.service,
        &pending.tag,
        &pending.title,
        pending.generation,
    ));
    let token = NOTIFICATION_QUERIES.with(|queries| {
        queries.borrow_mut().insert(NotificationQuery {
            notification,
            deferral,
            pending,
            completed: completed.clone(),
        })
    });
    let timer_app = app.clone();
    let timer_completed = completed.clone();
    // Swiph3l: A crashed or unresponsive renderer cannot hold native delivery
    // indefinitely; the timeout is an IPC bound, never a delay for clearing unread.
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        if timer_completed.load(Ordering::Acquire) {
            return;
        }
        let dispatcher = timer_app.clone();
        let _ = dispatcher.run_on_main_thread(move || {
            finish_query(
                &timer_app,
                token,
                false,
                None,
                crate::diagnostics::NotificationReason::ViewingQueryTimeout,
            );
        });
    });
    let callback_app = app.clone();
    let handler =
        webview2_com::ExecuteScriptCompletedHandler::create(Box::new(move |status, value| {
            let (viewed, conversation) = observation(&value);
            let (_, reason) =
                viewing_outcome(status.is_ok(), if viewed { "true" } else { "false" });
            finish_query(
                &callback_app,
                token,
                status.is_ok() && viewed,
                status.is_ok().then_some(conversation).flatten(),
                reason,
            );
            Ok(())
        }));
    if unsafe { core.ExecuteScript(&script, &handler) }.is_err() {
        finish_query(
            app,
            token,
            false,
            None,
            crate::diagnostics::NotificationReason::ViewingQueryFailed,
        );
    }
}

#[cfg(windows)]
fn bridge_status(app: &tauri::AppHandle, id: &str, reason: crate::diagnostics::NotificationReason) {
    crate::diagnostics::notification(
        app,
        id,
        crate::diagnostics::NotificationEvent::BridgeStatus,
        reason,
        0,
    );
}

#[cfg(windows)]
pub fn attach(
    app: &tauri::AppHandle,
    window: &tauri::Webview,
    service: &crate::providers::ServiceConfig,
) -> tauri::Result<()> {
    use crate::desktop_notifications as notifications;
    use tauri::Manager;
    use webview2_com::{
        CoTaskMemPWSTR,
        Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_24, COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS,
            COREWEBVIEW2_PERMISSION_STATE_ALLOW, COREWEBVIEW2_PERMISSION_STATE_DENY,
        },
        NotificationReceivedEventHandler, PermissionRequestedEventHandler,
    };
    use windows::core::{Interface, PWSTR};
    let app = app.clone();
    let service = service.clone();
    let scheduling_app = app.clone();
    let scheduling_id = service.id.clone();
    let result = window.with_webview(move |webview| unsafe {
        app.state::<notifications::Service>()
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .bridges
            .remove(&service.id);
        let Ok(core) = webview.controller().CoreWebView2() else {
            bridge_status(&app, &service.id, crate::diagnostics::NotificationReason::BridgeUnavailable);
            return;
        };
        static NEXT_BRIDGE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let bridge_id = NEXT_BRIDGE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        {
            let settings = crate::state::current(&app);
            let state = app.state::<notifications::Service>();
            let mut tracking = state.0.lock().unwrap_or_else(|e| e.into_inner());
            tracking
                .bridges
                .retain(|id, _| settings.services.iter().any(|s| s.id == *id && s.enabled));
            tracking
                .bridges
                .insert(service.id.clone(), (bridge_id, false));
        }
        let unread_app = app.clone();
        let unread_service = service.clone();
        let unread_registration = core.add_WebMessageReceived(
            &webview2_com::WebMessageReceivedEventHandler::create(Box::new(move |sender, args| {
                let Some(args) = args else { return Ok(()) };
                let mut source = PWSTR::null();
                args.Source(&mut source)?;
                let source = CoTaskMemPWSTR::from(source).to_string();
                if !crate::services::configured(&unread_app, &unread_service)
                    || !current_bridge(&unread_app, &unread_service.id, bridge_id)
                    || !trusted_origin(unread_service.activity_url(), &source)
                {
                    return Ok(());
                }
                let mut json = PWSTR::null();
                args.TryGetWebMessageAsString(&mut json)?;
                let json = CoTaskMemPWSTR::from(json).to_string();
                if json == crate::spotify_track::PREVIEW_UPDATE {
                    if let (Ok(source_url), Some(sender)) = (url::Url::parse(&source), sender.as_ref()) {
                        let mut current = PWSTR::null();
                        sender.Source(&mut current)?;
                        if url::Url::parse(&CoTaskMemPWSTR::from(current).to_string()).ok().as_ref() == Some(&source_url)
                            && crate::spotify_track::preview_update(unread_service.provider, &source_url, &json)
                        {
                            crate::spotify_controls::web_changed(&unread_app, &unread_service.id);
                        }
                    }
                    return Ok(());
                }
                if unread_service.supports_unread() {
                    if let Some(diagnostic) = parse_diagnostic(&json) {
                        if diagnostic
                            .source
                            .accepts(unread_service.unread_source_provider())
                        {
                            crate::diagnostics::notification(
                                &unread_app,
                                &unread_service.id,
                                diagnostic.event,
                                diagnostic.reason,
                                diagnostic.generation,
                            );
                        }
                        return Ok(());
                    }
                    if let Some(unread) = parse_unread(&json) {
                        if matches!(unread.source, crate::unread::Source::DiscordDom | crate::unread::Source::MessengerDom | crate::unread::Source::SlackDom) {
                            let Some(core) = sender.as_ref() else { return Ok(()); };
                            let mut current = PWSTR::null();
                            core.Source(&mut current)?;
                            let current = CoTaskMemPWSTR::from(current).to_string();
                            if current != source { return Ok(()); }
                            let Ok(current) = url::Url::parse(&current) else { return Ok(()); };
                            if !unread.accepts_document(&current) { return Ok(()); }
                            if unread.source == crate::unread::Source::DiscordDom && unread_service.provider == crate::providers::ProviderId::Discord && crate::providers::discord_login(&current) {
                                crate::unread::forget_discord_login(&unread_app, &unread_service.id);
                                return Ok(());
                            }
                        }
                        if unread.attention_epoch.is_some() {
                            if let Some(core) = sender {
                                query_attention_epoch(&unread_app, &unread_service, bridge_id, &core, unread);
                            }
                            return Ok(());
                        }
                        crate::unread::publish_for(
                            &unread_app,
                            &unread_service.id,
                            unread.count,
                            unread.known.then_some(unread.has_unread),
                            unread.source,
                            &unread.reason,
                            unread.acknowledgement,
                            &unread.read_arrivals,
                            unread.proof_only,
                            unread.provider_zero,
                            unread.conversation_read,
                            &unread.evidence,
                        );
                    }
                }
                Ok(())
            })),
            &mut 0,
        );
        if unread_registration.is_err() {
            bridge_status(&app, &service.id, crate::diagnostics::NotificationReason::UnreadBridgeRegistrationFailed);
        }
        let Ok(extended) = core.cast::<ICoreWebView2_24>() else {
            bridge_status(&app, &service.id, crate::diagnostics::NotificationReason::BridgeUnsupported);
            return;
        };
        let notify_app = app.clone();
        let notify_service = service.clone();
        // Swiph3l: Keep bounded canonical COM references on their WebView apartment so recycled pointers cannot merge distinct message events.
        let mut seen = EventHistory::<windows::core::IUnknown>::default();
        let registered = extended
            .add_NotificationReceived(
                &NotificationReceivedEventHandler::create(Box::new(move |sender, args| {
                    let Some(args) = args else {
                        return Ok(());
                    };
                    let mut origin = PWSTR::null();
                    args.SenderOrigin(&mut origin).map_err(|error| {
                        bridge_status(&notify_app, &notify_service.id, crate::diagnostics::NotificationReason::BridgeEventFailed);
                        error
                    })?;
                    let origin = CoTaskMemPWSTR::from(origin).to_string();
                    if !crate::services::configured(&notify_app, &notify_service)
                        || !current_bridge(&notify_app, &notify_service.id, bridge_id)
                        || !notify_service.supports_notifications()
                        || !trusted_origin(notify_service.activity_url(), &origin)
                    {
                        bridge_status(&notify_app, &notify_service.id, crate::diagnostics::NotificationReason::SourceRejected);
                        return Ok(());
                    }
                    crate::diagnostics::notification(&notify_app, &notify_service.id,
                        crate::diagnostics::NotificationEvent::Detected,
                        crate::diagnostics::NotificationReason::BrowserEvent, 0);
                    let notification = args.Notification().map_err(|error| {
                        bridge_status(&notify_app, &notify_service.id, crate::diagnostics::NotificationReason::BridgeEventFailed);
                        error
                    })?;
                    let (token, first_observation) =
                        seen.observe(notification.cast::<windows::core::IUnknown>()?);
                    let center_id = crate::notification_center::record(&notify_app, &notify_service, first_observation);
                    let identity = format!("{bridge_id}:{token}");
                    // Swiph3l: Duplicate callbacks must not resurrect acknowledged unread; native retry reservations remain a separate lifecycle.
                    let generation = crate::unread::begin_incoming_for(
                        &notify_app,
                        &notify_service.id,
                        first_observation,
                        seen.read_generation(token),
                    );
                    seen.remember_read_generation(token, generation.read);
                    let lifetime = match retain_browser_notification(&notify_app, &notification, &notify_service, &identity, generation.read, bridge_id) {
                        Ok(lifetime) => lifetime,
                        Err(_) => {
                            crate::unread::complete_incoming_for(&notify_app, &notify_service.id, generation.read, first_observation);
                            bridge_status(&notify_app, &notify_service.id, crate::diagnostics::NotificationReason::BridgeEventFailed);
                            return Ok(());
                        }
                    };
                    // Handled is irreversible. Leave browser ownership intact on a
                    // setup failure, and begin native delivery only after cancellation
                    // is observable on this exact source and browser object.
                    if let Err(error) = args.SetHandled(true) {
                        crate::unread::complete_incoming_for(&notify_app, &notify_service.id, generation.read, first_observation);
                        bridge_status(&notify_app, &notify_service.id, crate::diagnostics::NotificationReason::BridgeEventFailed);
                        return Err(error);
                    }
                    if !first_observation {
                        crate::diagnostics::notification(
                            &notify_app,
                            &notify_service.id,
                            crate::diagnostics::NotificationEvent::DuplicateSuppressed,
                            crate::diagnostics::NotificationReason::DuplicateEvent,
                            generation.read,
                        );
                    }
                    let content = read_notification_content(
                        |field| {
                            let mut value = PWSTR::null();
                            let result = match field {
                                NotificationField::Title => notification.Title(&mut value),
                                NotificationField::Body => notification.Body(&mut value),
                                NotificationField::Tag => notification.Tag(&mut value),
                            };
                            let value = CoTaskMemPWSTR::from(value);
                            result.map(|_| value.to_string())
                        },
                        &notify_service.name,
                        &crate::i18n::t(&notify_app, "notification.newMessage"),
                    );
                    let pending = PendingNotification {
                        center_id,
                        service: notify_service.clone(),
                        title: content.title,
                        body: content.body,
                        tag: content.tag,
                        identity,
                        first_observation,
                        generation: generation.read,
                        visibility_generation: generation.visibility,
                        bridge_id,
                        provider_silent: {
                            let mut silent = Default::default();
                            notification
                                .IsSilent(&mut silent)
                                .map(|_| silent.as_bool())
                                .unwrap_or(true)
                        },
                        lifetime,
                    };
                    crate::diagnostics::notification(
                        &notify_app,
                        &notify_service.id,
                        crate::diagnostics::NotificationEvent::Normalized,
                        if pending.provider_silent {
                            crate::diagnostics::NotificationReason::ProviderSilent
                        } else {
                            crate::diagnostics::NotificationReason::BrowserEvent
                        },
                        generation.read,
                    );
                    // Swiph3l: Background events need their tag retained by the
                    // renderer for later exact read proof; current visibility still gates suppression.
                    if let Some(core) = sender {
                        match notification_dispatch(pending, args.GetDeferral()) {
                            NotificationDispatch::Query(pending, deferral) => {
                                query_notification_view(
                                    &notify_app,
                                    &core,
                                    notification,
                                    deferral,
                                    pending,
                                );
                            }
                            NotificationDispatch::Conservative(pending) => {
                                crate::diagnostics::notification(&notify_app, &pending.service.id,
                                    crate::diagnostics::NotificationEvent::ViewingChecked,
                                    crate::diagnostics::NotificationReason::ViewingQueryUnavailable, pending.generation);
                                finish_native_notification(
                                    &notify_app,
                                    &notification,
                                    &pending,
                                    false,
                                );
                            }
                        }
                    } else {
                        crate::diagnostics::notification(&notify_app, &pending.service.id,
                            crate::diagnostics::NotificationEvent::ViewingChecked,
                            crate::diagnostics::NotificationReason::ViewingQueryUnavailable, pending.generation);
                        finish_native_notification(&notify_app, &notification, &pending, false);
                    }
                    Ok(())
                })),
                &mut 0,
            )
            .is_ok();
        if registered {
            let state = app.state::<notifications::Service>();
            let mut tracking = state.0.lock().unwrap_or_else(|e| e.into_inner());
            if let Some((current, available)) = tracking.bridges.get_mut(&service.id) {
                if *current == bridge_id {
                    *available = service.supports_notifications();
                }
            }
        }
        bridge_status(&app, &service.id, if registered {
            crate::diagnostics::NotificationReason::BridgeAttached
        } else {
            crate::diagnostics::NotificationReason::BridgeRegistrationFailed
        });
        if !registered {
            return;
        }
        let permission_app = app.clone();
        let permission_service = service.clone();
        let _ = core.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let mut kind = Default::default();
                args.PermissionKind(&mut kind)?;
                if kind != COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS {
                    return Ok(());
                }
                let mut uri = PWSTR::null();
                args.Uri(&mut uri)?;
                let uri = CoTaskMemPWSTR::from(uri).to_string();
                let settings = crate::state::current(&permission_app);
                use crate::diagnostics::NotificationReason as Reason;
                // Preserve the existing short-circuit policy while recording the
                // first decision reason. No URI or platform error enters diagnostics.
                let (allow, reason) = if !settings.desktop_notifications {
                    (false, Reason::GlobalDisabled)
                } else if !crate::services::configured(&permission_app, &permission_service)
                    || !current_bridge(&permission_app, &permission_service.id, bridge_id) {
                    (false, Reason::SourceRejected)
                } else if !settings.services.iter().any(|s| s.id == permission_service.id && s.notifications) {
                    (false, Reason::ServiceMuted)
                } else if !permission_service.supports_notifications() || !trusted_origin(permission_service.activity_url(), &uri) {
                    (false, Reason::SourceRejected)
                } else if !notifications::permission(&permission_app).granted {
                    (false, Reason::PermissionDenied)
                } else {
                    (true, Reason::ProviderOriginGranted)
                };
                // Swiph3l: The saved notification preference authorizes only this configured origin; other permission kinds retain WebView policy.
                // Temporary delivery settings must not become a persistent
                // browser-origin denial requiring the missing address-bar UI.
                if !allow {
                    if let Ok(transient) = args.cast::<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2PermissionRequestedEventArgs3>() {
                        let _ = transient.SetSavesInProfile(false);
                    }
                }
                args.SetState(if allow {
                    COREWEBVIEW2_PERMISSION_STATE_ALLOW
                } else {
                    COREWEBVIEW2_PERMISSION_STATE_DENY
                })?;
                crate::diagnostics::notification(&permission_app, &permission_service.id,
                    crate::diagnostics::NotificationEvent::ProviderPermissionChecked, reason, 0);
                Ok(())
            })),
            &mut 0,
        );
    });
    if result.is_err() {
        bridge_status(
            &scheduling_app,
            &scheduling_id,
            crate::diagnostics::NotificationReason::BridgeUnavailable,
        );
    }
    result
}

struct UnreadObservation {
    has_unread: bool,
    known: bool,
    count: Option<u32>,
    source: crate::unread::Source,
    reason: String,
    acknowledgement: Option<u64>,
    read_arrivals: Vec<u64>,
    proof_only: bool,
    provider_zero: bool,
    conversation_read: bool,
    attention_epoch: Option<String>,
    server_read_through: Option<u64>,
    evidence: crate::unread::ProviderEvidence,
}

fn mattermost_activity_route(configured: &str, current: &url::Url) -> bool {
    let Ok(base) = url::Url::parse(configured) else {
        return false;
    };
    if !crate::navigation::same_server(current, &base.origin()) {
        return false;
    }
    let Some(relative) = current
        .path()
        .strip_prefix(&format!("{}/", base.path().trim_end_matches('/')))
    else {
        return false;
    };
    let parts: Vec<_> = relative.trim_end_matches('/').split('/').collect();
    let Some(team) = parts.first() else {
        return false;
    };
    if team.is_empty()
        || !team
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    {
        return false;
    }
    matches!(parts.as_slice(), [_, "channels" | "messages", name] if !name.is_empty())
        || matches!(parts.as_slice(), [_, "threads"])
        || matches!(parts.as_slice(), [_, "threads", post] if post.len() == 26 && post.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit()))
}

impl UnreadObservation {
    fn begin_epoch_query(
        &self,
        app: &tauri::AppHandle,
        service: &crate::providers::ServiceConfig,
    ) -> Option<crate::unread::AttentionQuery> {
        if !self.source.accepts(service.unread_source_provider()) {
            return None;
        }
        if let Some(through) = self.server_read_through {
            return (service.provider == crate::providers::ProviderId::Mattermost)
                .then(|| crate::unread::begin_mattermost_zero_query(app, &service.id, through))
                .flatten();
        }
        crate::unread::begin_attention_query(
            app,
            service,
            self.known.then_some(self.has_unread),
            self.attention_epoch.as_deref()?,
            self.evidence.revision?,
        )
    }

    fn publish_epoch_query(
        &self,
        app: &tauri::AppHandle,
        service: &crate::providers::ServiceConfig,
        bridge: u64,
        query: &crate::unread::AttentionQuery,
        epoch: &str,
    ) -> crate::unread::AttentionPublication {
        let revision = self.evidence.revision.unwrap();
        if let Some(through) = self.server_read_through {
            return crate::unread::publish_mattermost_zero(
                app, service, bridge, query, epoch, revision, through,
            );
        }
        crate::unread::publish_attention_for(
            app,
            service,
            bridge,
            query,
            epoch,
            revision,
            self.known.then_some(self.has_unread),
            self.count,
        )
    }
    // The Facebook notification origin includes the news feed, checkpoints and
    // login. Only the Messages document can report a visible unread decoration.
    fn accepts_document(&self, current: &url::Url) -> bool {
        if self.source == crate::unread::Source::SlackDom {
            return trusted_origin(crate::slack::APP, current.as_str())
                && current.path().starts_with("/client/");
        }
        if self.source != crate::unread::Source::MessengerDom || !self.has_unread {
            return true;
        }
        let path = current.path();
        let short_thread = path.strip_prefix("/t/").is_some_and(|id| {
            let id = id.strip_suffix('/').unwrap_or(id);
            (1..=32).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_digit())
        });
        crate::providers::ProviderId::Messenger.allows("", current)
            && (path == "/messages" || path.starts_with("/messages/") || short_thread)
    }
}

struct RendererDiagnostic {
    source: crate::unread::Source,
    event: crate::diagnostics::NotificationEvent,
    reason: crate::diagnostics::NotificationReason,
    generation: u64,
}

const WHATSAPP_READ_STRUCTURE_REASONS: &[(&str, crate::diagnostics::NotificationReason)] = &[
    (
        "whatsapp-main-data-id-absent",
        crate::diagnostics::NotificationReason::WhatsappMainDataIdAbsent,
    ),
    (
        "whatsapp-main-data-id-bounded",
        crate::diagnostics::NotificationReason::WhatsappMainDataIdBounded,
    ),
    (
        "whatsapp-main-data-id-over-limit",
        crate::diagnostics::NotificationReason::WhatsappMainDataIdOverLimit,
    ),
    (
        "whatsapp-raw-strict-key-present",
        crate::diagnostics::NotificationReason::WhatsappRawStrictKeyPresent,
    ),
    (
        "whatsapp-raw-strict-key-missing",
        crate::diagnostics::NotificationReason::WhatsappRawStrictKeyMissing,
    ),
    (
        "whatsapp-raw-chat-prefix-match",
        crate::diagnostics::NotificationReason::WhatsappRawChatPrefixMatch,
    ),
    (
        "whatsapp-raw-chat-prefix-missing",
        crate::diagnostics::NotificationReason::WhatsappRawChatPrefixMissing,
    ),
    (
        "whatsapp-strict-key-visible",
        crate::diagnostics::NotificationReason::WhatsappStrictKeyVisible,
    ),
    (
        "whatsapp-strict-key-hidden",
        crate::diagnostics::NotificationReason::WhatsappStrictKeyHidden,
    ),
    (
        "whatsapp-strict-key-zero-sized",
        crate::diagnostics::NotificationReason::WhatsappStrictKeyZeroSized,
    ),
    (
        "whatsapp-list-aria-selected-present",
        crate::diagnostics::NotificationReason::WhatsappListAriaSelectedPresent,
    ),
    (
        "whatsapp-list-aria-selected-missing",
        crate::diagnostics::NotificationReason::WhatsappListAriaSelectedMissing,
    ),
    (
        "whatsapp-list-aria-current-present",
        crate::diagnostics::NotificationReason::WhatsappListAriaCurrentPresent,
    ),
    (
        "whatsapp-list-aria-current-missing",
        crate::diagnostics::NotificationReason::WhatsappListAriaCurrentMissing,
    ),
    (
        "whatsapp-independent-scroll-present",
        crate::diagnostics::NotificationReason::WhatsappIndependentScrollPresent,
    ),
    (
        "whatsapp-independent-scroll-missing",
        crate::diagnostics::NotificationReason::WhatsappIndependentScrollMissing,
    ),
    (
        "whatsapp-independent-scroll-over-limit",
        crate::diagnostics::NotificationReason::WhatsappIndependentScrollOverLimit,
    ),
    (
        "whatsapp-chat-tag-recognized",
        crate::diagnostics::NotificationReason::WhatsappChatTagRecognized,
    ),
    (
        "whatsapp-message-key-tag-recognized",
        crate::diagnostics::NotificationReason::WhatsappMessageKeyTagRecognized,
    ),
    (
        "whatsapp-tag-unrecognized",
        crate::diagnostics::NotificationReason::WhatsappTagUnrecognized,
    ),
    (
        "whatsapp-main-recognized",
        crate::diagnostics::NotificationReason::WhatsappMainRecognized,
    ),
    (
        "whatsapp-main-missing",
        crate::diagnostics::NotificationReason::WhatsappMainMissing,
    ),
    (
        "whatsapp-main-ambiguous",
        crate::diagnostics::NotificationReason::WhatsappMainAmbiguous,
    ),
    (
        "whatsapp-chat-list-recognized",
        crate::diagnostics::NotificationReason::WhatsappChatListRecognized,
    ),
    (
        "whatsapp-chat-list-missing",
        crate::diagnostics::NotificationReason::WhatsappChatListMissing,
    ),
    (
        "whatsapp-chat-list-ambiguous",
        crate::diagnostics::NotificationReason::WhatsappChatListAmbiguous,
    ),
    (
        "whatsapp-selected-row-recognized",
        crate::diagnostics::NotificationReason::WhatsappSelectedRowRecognized,
    ),
    (
        "whatsapp-selected-row-missing",
        crate::diagnostics::NotificationReason::WhatsappSelectedRowMissing,
    ),
    (
        "whatsapp-selected-row-ambiguous",
        crate::diagnostics::NotificationReason::WhatsappSelectedRowAmbiguous,
    ),
    (
        "whatsapp-unread-badge-present",
        crate::diagnostics::NotificationReason::WhatsappUnreadBadgePresent,
    ),
    (
        "whatsapp-unread-badge-missing",
        crate::diagnostics::NotificationReason::WhatsappUnreadBadgeMissing,
    ),
    (
        "whatsapp-selected-unread-badge-present",
        crate::diagnostics::NotificationReason::WhatsappSelectedUnreadBadgePresent,
    ),
    (
        "whatsapp-selected-unread-badge-missing",
        crate::diagnostics::NotificationReason::WhatsappSelectedUnreadBadgeMissing,
    ),
    (
        "whatsapp-main-message-key-recognized",
        crate::diagnostics::NotificationReason::WhatsappMainMessageKeyRecognized,
    ),
    (
        "whatsapp-main-message-key-missing",
        crate::diagnostics::NotificationReason::WhatsappMainMessageKeyMissing,
    ),
    (
        "whatsapp-tag-matches-main-message",
        crate::diagnostics::NotificationReason::WhatsappTagMatchesMainMessage,
    ),
    (
        "whatsapp-tag-unmatched-main-message",
        crate::diagnostics::NotificationReason::WhatsappTagUnmatchedMainMessage,
    ),
    (
        "whatsapp-scroll-node-recognized",
        crate::diagnostics::NotificationReason::WhatsappScrollNodeRecognized,
    ),
    (
        "whatsapp-scroll-node-missing",
        crate::diagnostics::NotificationReason::WhatsappScrollNodeMissing,
    ),
    (
        "whatsapp-scroll-node-ambiguous",
        crate::diagnostics::NotificationReason::WhatsappScrollNodeAmbiguous,
    ),
    (
        "whatsapp-latest-candidate-visible",
        crate::diagnostics::NotificationReason::WhatsappLatestCandidateVisible,
    ),
    (
        "whatsapp-latest-candidate-unavailable",
        crate::diagnostics::NotificationReason::WhatsappLatestCandidateUnavailable,
    ),
];

fn parse_diagnostic(json: &str) -> Option<RendererDiagnostic> {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Message {
        chatplus_unread_diagnostic: u8,
        source: String,
        event: String,
        reason: String,
        generation: u64,
    }
    if json.len() > 512 {
        return None;
    }
    let value: Message = serde_json::from_str(json).ok()?;
    if value.chatplus_unread_diagnostic != 1 || value.generation > 9_007_199_254_740_991 {
        return None;
    }
    let source = match value.source.as_str() {
        "chatplus-dom" => crate::unread::Source::ChatPlusDom,
        "synology-chat-dom" => crate::unread::Source::SynologyChatDom,
        "discord-dom" => crate::unread::Source::DiscordDom,
        "whatsapp-dom" => crate::unread::Source::WhatsappDom,
        "messenger-dom" => crate::unread::Source::MessengerDom,
        "mattermost-dom" => crate::unread::Source::MattermostDom,
        _ => return None,
    };
    use crate::diagnostics::{NotificationEvent as Event, NotificationReason as Reason};
    let (event, reason) = match (value.event.as_str(), value.reason.as_str()) {
        ("detected", "provider-observation") => (Event::Detected, Reason::ProviderObservation),
        ("normalized", "provider-observation") => (Event::Normalized, Reason::ProviderObservation),
        ("duplicate-suppressed", "unchanged-state") => {
            (Event::DuplicateSuppressed, Reason::UnchangedState)
        }
        ("read-state-checked", "verified-zero")
            if source == crate::unread::Source::MattermostDom =>
        {
            (Event::ReadStateChecked, Reason::ProviderReadZero)
        }
        ("read-state-checked", "unverified-zero")
            if source == crate::unread::Source::MattermostDom =>
        {
            (Event::ReadStateChecked, Reason::ProviderReadUnknown)
        }
        ("read-context-checked", "conversation-unmapped")
            if source == crate::unread::Source::DiscordDom =>
        {
            (Event::ReadContextChecked, Reason::ConversationUnmapped)
        }
        ("read-context-checked", "latest-unavailable")
            if source == crate::unread::Source::DiscordDom =>
        {
            (Event::ReadContextChecked, Reason::LatestUnavailable)
        }
        ("read-context-checked", "conversation-ready")
            if source == crate::unread::Source::DiscordDom =>
        {
            (Event::ReadContextChecked, Reason::ConversationReady)
        }
        ("read-structure-checked", reason) if source == crate::unread::Source::WhatsappDom => {
            let (_, reason) = WHATSAPP_READ_STRUCTURE_REASONS
                .iter()
                .find(|(code, _)| *code == reason)?;
            (Event::ReadStructureChecked, *reason)
        }
        _ => return None,
    };
    Some(RendererDiagnostic {
        source,
        event,
        reason,
        generation: value.generation,
    })
}

fn parse_unread(json: &str) -> Option<UnreadObservation> {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Message {
        #[serde(default)]
        chatplus_unread: u8,
        unread: Option<bool>,
        has_unread: Option<bool>,
        count: Option<u32>,
        certainty: Option<crate::unread::Certainty>,
        provider_revision: Option<u64>,
        current_conversation: Option<String>,
        #[serde(default)]
        conversations: Vec<crate::unread::ConversationObservation>,
        source: Option<String>,
        reason: Option<String>,
        acknowledgement: Option<u64>,
        #[serde(default)]
        read_arrivals: Vec<u64>,
        #[serde(default)]
        proof_only: bool,
        read_scope: Option<String>,
        unread_scope: Option<String>,
        unattributed_unread: Option<bool>,
        discord_activity: Option<crate::unread::DiscordActivity>,
        observation_epoch: Option<String>,
        read_through: Option<u64>,
    }

    // Swiph3l: Up to 256 u64 read proofs can exceed the old tiny badge payload;
    // the overall bound still limits untrusted data before deserialization.
    if json.len() > 8192 {
        return None;
    }
    let value: Message = serde_json::from_str(json).ok()?;
    if value.chatplus_unread != 1 {
        return None;
    }
    if value.read_scope.as_deref() == Some("server-zero") {
        let keys = [
            "chatplusUnread",
            "source",
            "hasUnread",
            "readScope",
            "certainty",
            "readThrough",
            "providerRevision",
            "observationEpoch",
        ];
        let raw = serde_json::from_str::<serde_json::Value>(json).ok()?;
        if raw
            .as_object()?
            .keys()
            .any(|key| !keys.contains(&key.as_str()))
            || value.source.as_deref() != Some("mattermost-dom")
            || value.has_unread != Some(false)
            || value.certainty != Some(crate::unread::Certainty::KnownRead)
            || !value
                .read_through
                .is_some_and(|through| through <= 9_007_199_254_740_991)
            || !value
                .provider_revision
                .is_some_and(|revision| (1..=9_007_199_254_740_991).contains(&revision))
            || !value
                .observation_epoch
                .as_deref()
                .is_some_and(valid_observation_epoch)
        {
            return None;
        }
        return Some(UnreadObservation {
            has_unread: false,
            known: true,
            count: None,
            source: crate::unread::Source::MattermostDom,
            reason: "server-zero".into(),
            acknowledgement: None,
            read_arrivals: vec![],
            proof_only: false,
            provider_zero: false,
            conversation_read: false,
            attention_epoch: value.observation_epoch,
            server_read_through: value.read_through,
            evidence: crate::unread::ProviderEvidence {
                revision: value.provider_revision,
                certainty: crate::unread::Certainty::KnownRead,
                ..Default::default()
            },
        });
    }
    if value.read_through.is_some() {
        return None;
    }
    if value.unread_scope.as_deref() == Some("notification-attention") {
        let raw = serde_json::from_str::<serde_json::Value>(json).ok()?;
        let allowed = [
            "chatplusUnread",
            "source",
            "unreadScope",
            "hasUnread",
            "count",
            "certainty",
            "providerRevision",
            "observationEpoch",
            "reason",
        ];
        if value.source.as_deref() != Some("whatsapp-dom")
            || raw
                .as_object()?
                .keys()
                .any(|key| !allowed.contains(&key.as_str()))
            || !raw.as_object()?.contains_key("hasUnread")
            || value.certainty != Some(crate::unread::Certainty::Unknown)
            || !value
                .provider_revision
                .is_some_and(|revision| revision > 0 && revision <= 9_007_199_254_740_991)
            || !value
                .observation_epoch
                .as_deref()
                .is_some_and(valid_observation_epoch)
            || value
                .count
                .is_some_and(|count| count == 0 || value.has_unread != Some(true))
        {
            return None;
        }
        return Some(UnreadObservation {
            has_unread: value.has_unread.unwrap_or(false),
            known: value.has_unread.is_some(),
            count: value.count,
            source: crate::unread::Source::WhatsappDom,
            reason: "notification-attention".into(),
            acknowledgement: None,
            read_arrivals: Vec::new(),
            proof_only: false,
            provider_zero: false,
            conversation_read: false,
            attention_epoch: value.observation_epoch,
            server_read_through: None,
            evidence: crate::unread::ProviderEvidence {
                revision: value.provider_revision,
                certainty: crate::unread::Certainty::Unknown,
                ..Default::default()
            },
        });
    }
    if value.source.as_deref() == Some("whatsapp-dom") || value.observation_epoch.is_some() {
        return None;
    }
    let mut proofs = std::collections::HashSet::new();
    if value.read_arrivals.len() > crate::unread::READ_ARRIVAL_LIMIT
        || !value.read_arrivals.iter().all(|arrival| {
            *arrival > 0 && *arrival <= 9_007_199_254_740_991 && proofs.insert(*arrival)
        })
    {
        return None;
    }
    if value.proof_only && (value.acknowledgement.is_none() || value.read_arrivals.is_empty()) {
        return None;
    }
    let observed = value.has_unread.or(value.unread);
    if observed.is_none() && value.certainty != Some(crate::unread::Certainty::Unknown) {
        return None;
    }
    let has_unread = observed.unwrap_or(false);
    let certainty = value.certainty.unwrap_or(if has_unread {
        crate::unread::Certainty::KnownUnread
    } else {
        crate::unread::Certainty::KnownRead
    });
    // Swiph3l: Unknown aggregate state may carry a false placeholder alongside exact
    // proofOnly arrivals. The placeholder must never become provider-wide zero.
    let known = observed.is_some() && certainty != crate::unread::Certainty::Unknown;
    if matches!(
        (certainty, observed),
        (crate::unread::Certainty::KnownUnread, Some(false) | None)
            | (crate::unread::Certainty::KnownRead, Some(true) | None)
    ) {
        return None;
    }
    let valid_id =
        |id: &str| !id.is_empty() && id.len() <= 256 && !id.chars().any(char::is_control);
    let mut conversations = std::collections::HashSet::new();
    if value
        .provider_revision
        .is_some_and(|revision| revision > 9_007_199_254_740_991)
        || value
            .acknowledgement
            .is_some_and(|revision| revision > 9_007_199_254_740_991)
        || value
            .current_conversation
            .as_deref()
            .is_some_and(|id| !valid_id(id))
        || value.conversations.len() > 64
        || value.conversations.iter().any(|conversation| {
            !valid_id(&conversation.id)
                || !conversations.insert(&conversation.id)
                || conversation
                    .count
                    .is_some_and(|count| count == 0 || conversation.has_unread != Some(true))
        })
    {
        return None;
    }
    // Swiph3l: Provider-wide zero is a distinct read scope, never inferred from
    // an ordinary empty DOM observation or allowed to override partial unread.
    let (provider_zero, conversation_read) = match value.read_scope.as_deref() {
        None => (false, false),
        Some("provider-zero")
            if observed == Some(false)
                && certainty == crate::unread::Certainty::KnownRead
                && !value.proof_only
                && value.acknowledgement.is_some() =>
        {
            (true, false)
        }
        Some("conversation-read")
            if value.source.as_deref() == Some("discord-dom")
                && value.acknowledgement.is_some()
                && !value.proof_only
                && value.read_arrivals.is_empty()
                && value
                    .current_conversation
                    .as_deref()
                    .is_some_and(|current| {
                        value.conversations.iter().any(|row| {
                            row.id == current
                                && row.has_unread == Some(false)
                                && row.count.is_none()
                        })
                    }) =>
        {
            (false, true)
        }
        _ => return None,
    };
    let source = match value.source.as_deref() {
        Some("chatplus-dom") | None => crate::unread::Source::ChatPlusDom,
        Some("synology-chat-dom") => crate::unread::Source::SynologyChatDom,
        Some("discord-dom") => crate::unread::Source::DiscordDom,
        Some("whatsapp-dom") => crate::unread::Source::WhatsappDom,
        Some("slack-dom") => crate::unread::Source::SlackDom,
        Some("messenger-dom") => crate::unread::Source::MessengerDom,
        Some("mattermost-dom") => crate::unread::Source::MattermostDom,
        Some("title-fallback") => return None,
        _ => return None,
    };
    if matches!(
        source,
        crate::unread::Source::MessengerDom | crate::unread::Source::SlackDom
    ) && (!matches!(
        (value.has_unread, value.certainty),
        (Some(true), Some(crate::unread::Certainty::KnownUnread))
            | (None, Some(crate::unread::Certainty::Unknown))
    ) || value.unread.is_some()
        || value.count.is_some()
        || value.current_conversation.is_some()
        || !value.conversations.is_empty()
        || value.acknowledgement.is_some()
        || !value.read_arrivals.is_empty()
        || value.proof_only
        || value.read_scope.is_some())
    {
        return None;
    }
    // Swiph3l: Discord dots represent DMs only. Reject legacy/global badge
    // observations; a DM zero is never a claim that guild channels are read.
    if match source {
        crate::unread::Source::DiscordDom => {
            value.unread_scope.as_deref() != Some("direct-messages")
        }
        _ => value.unread_scope.is_some() || value.unattributed_unread.is_some(),
    } {
        return None;
    }
    // Swiph3l: Scoped Discord read evidence contains only public DM snowflakes,
    // never chat names/routes. A positive with no mapped owner stays unattributed.
    if let Some(activity) = value.discord_activity {
        if source != crate::unread::Source::DiscordDom
            || activity
                .mention_count
                .is_some_and(|count| count == 0 || !activity.has_mentions)
        {
            return None;
        }
    }
    if source == crate::unread::Source::DiscordDom {
        let dm_id = |id: &str| {
            (17..=20).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_digit())
        };
        if value
            .current_conversation
            .as_deref()
            .is_some_and(|id| !dm_id(id))
            || value.conversations.iter().any(|row| !dm_id(&row.id))
            || (observed == Some(true)
                && value.unattributed_unread == Some(false)
                && !value
                    .conversations
                    .iter()
                    .any(|row| row.has_unread == Some(true)))
            || (observed == Some(false)
                && (value.unattributed_unread == Some(true)
                    || value
                        .conversations
                        .iter()
                        .any(|row| row.has_unread == Some(true))))
        {
            return None;
        }
    }
    let reason = value.reason.unwrap_or_else(|| "event".into());
    if reason.len() > 120 {
        return None;
    }
    Some(UnreadObservation {
        has_unread,
        known,
        // Legacy dot-only observations must not acquire invented totals.
        count: value.count.filter(|count| {
            *count > 0
                && observed == Some(true)
                && value.certainty == Some(crate::unread::Certainty::KnownUnread)
        }),
        source,
        reason,
        acknowledgement: value.acknowledgement,
        read_arrivals: value.read_arrivals,
        proof_only: value.proof_only,
        provider_zero,
        conversation_read,
        attention_epoch: None,
        server_read_through: None,
        evidence: crate::unread::ProviderEvidence {
            revision: value.provider_revision,
            certainty,
            current_conversation: value.current_conversation,
            conversations: value.conversations,
            unattributed_unread: value.unattributed_unread,
            discord_activity: value.discord_activity,
        },
    })
}

fn valid_observation_epoch(epoch: &str) -> bool {
    epoch.len() == 36
        && epoch.bytes().enumerate().all(|(index, byte)| {
            if [8, 13, 18, 23].contains(&index) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

fn verified_observation_epoch(expected: Option<&str>, json: &str) -> Option<String> {
    if json.len() > 128 {
        return None;
    }
    let epoch = serde_json::from_str::<String>(json).ok()?;
    (valid_observation_epoch(&epoch) && expected == Some(epoch.as_str())).then_some(epoch)
}
#[cfg(not(windows))]
pub fn attach(
    app: &tauri::AppHandle,
    view: &tauri::Webview,
    service: &crate::providers::ServiceConfig,
) -> tauri::Result<()> {
    webkit::attach(app, view, service)
}

#[cfg(any(not(windows), test))]
#[path = "webkit_bridge.rs"]
pub(crate) mod webkit;

#[cfg(test)]
mod tests {
    #[test]
    fn only_a_reported_discord_click_can_prepare_conversation_read_intent() {
        use crate::providers::ProviderId::{Discord, Mattermost};
        assert!(super::activation_read_intent(Discord, true));
        assert!(!super::activation_read_intent(Discord, false));
        assert!(!super::activation_read_intent(Mattermost, true));
    }

    use super::*;

    fn whatsapp_attention_packet() -> serde_json::Value {
        serde_json::json!({
            "chatplusUnread": 1, "source": "whatsapp-dom",
            "unreadScope": "notification-attention", "hasUnread": true,
            "count": 3, "certainty": "unknown", "providerRevision": 1,
            "observationEpoch": "12345678-1234-4234-8234-123456789abc"
        })
    }

    #[test]
    fn mattermost_server_proof_accepts_only_the_bounded_receipt_schema() {
        let configured = "https://work.example.test:8443/mm/";
        for (path, accepted) in [
            ("/mm/team/channels/general", true),
            ("/mm/team/messages/@dm", true),
            ("/mm/team/threads", true),
            ("/mm/login", false),
            ("/mm/team/settings", false),
            ("/other/team/channels/general", false),
            ("/mm/team/channels/general/other", false),
        ] {
            let current = url::Url::parse(configured).unwrap().join(path).unwrap();
            assert_eq!(mattermost_activity_route(configured, &current), accepted);
        }
        let packet = serde_json::json!({"chatplusUnread":1,"source":"mattermost-dom","hasUnread":false,
            "readScope":"server-zero","certainty":"known-read","readThrough":0,
            "observationEpoch":"12345678-1234-4234-8234-123456789abc","providerRevision":1});
        assert_eq!(
            parse_unread(&packet.to_string())
                .unwrap()
                .server_read_through,
            Some(0)
        );
        for (key, value) in [
            ("source", serde_json::json!("discord-dom")),
            ("readThrough", serde_json::json!(-1)),
            ("providerRevision", serde_json::json!(0)),
            ("certainty", serde_json::json!("unknown")),
            ("observationEpoch", serde_json::json!("old")),
            ("hasUnread", serde_json::json!(true)),
            ("readArrivals", serde_json::json!([1])),
            ("acknowledgement", serde_json::json!(1)),
        ] {
            let mut altered = packet.clone();
            altered[key] = value;
            assert!(parse_unread(&altered.to_string()).is_none(), "{key}");
        }
    }

    #[test]
    fn whatsapp_attention_is_known_scoped_counter_state_without_global_read_certainty() {
        for observed in [Some(true), Some(false), None] {
            let mut value = whatsapp_attention_packet();
            value["hasUnread"] = serde_json::to_value(observed).unwrap();
            value["count"] = if observed == Some(true) {
                3.into()
            } else {
                serde_json::Value::Null
            };
            let parsed = parse_unread(&value.to_string()).unwrap();
            assert_eq!(parsed.source, crate::unread::Source::WhatsappDom);
            assert_eq!(parsed.known, observed.is_some());
            assert_eq!(parsed.has_unread, observed.unwrap_or(false));
            assert_eq!(parsed.evidence.certainty, crate::unread::Certainty::Unknown);
            assert!(parsed.attention_epoch.is_some());
            assert!(!parsed.provider_zero);
            assert!(!parsed.conversation_read);
            assert!(parsed.acknowledgement.is_none());
            assert!(parsed.read_arrivals.is_empty());
        }
    }

    #[test]
    fn whatsapp_attention_rejects_other_sources_legacy_unscoped_state_and_read_metadata() {
        for source in [
            "discord-dom",
            "chatplus-dom",
            "synology-chat-dom",
            "messenger-dom",
            "mattermost-dom",
            "unknown",
        ] {
            let mut value = whatsapp_attention_packet();
            value["source"] = source.into();
            assert!(parse_unread(&value.to_string()).is_none(), "{source}");
        }
        for (field, forbidden) in [
            ("acknowledgement", serde_json::json!(null)),
            ("readArrivals", serde_json::json!([])),
            ("proofOnly", serde_json::json!(false)),
            ("readScope", serde_json::json!("provider-zero")),
            ("currentConversation", serde_json::json!(null)),
            ("conversations", serde_json::json!([])),
            ("unattributedUnread", serde_json::json!(false)),
            ("unread", serde_json::json!(true)),
            ("privateUnexpectedField", serde_json::json!("private")),
        ] {
            let mut value = whatsapp_attention_packet();
            value[field] = forbidden;
            assert!(parse_unread(&value.to_string()).is_none(), "{field}");
        }
        let mut value = whatsapp_attention_packet();
        value.as_object_mut().unwrap().remove("unreadScope");
        assert!(parse_unread(&value.to_string()).is_none());
    }

    #[test]
    fn whatsapp_attention_requires_bounded_revision_epoch_and_consistent_counter() {
        for revision in [
            serde_json::json!(0),
            serde_json::json!(9_007_199_254_740_992_u64),
            serde_json::json!(null),
        ] {
            let mut value = whatsapp_attention_packet();
            value["providerRevision"] = revision;
            assert!(parse_unread(&value.to_string()).is_none());
        }
        for epoch in [
            serde_json::json!(null),
            serde_json::json!("contact-name"),
            serde_json::json!("12345678-1234-4234-8234-123456789abc-private"),
        ] {
            let mut value = whatsapp_attention_packet();
            value["observationEpoch"] = epoch;
            assert!(parse_unread(&value.to_string()).is_none());
        }
        for certainty in ["known-read", "known-unread"] {
            let mut value = whatsapp_attention_packet();
            value["certainty"] = certainty.into();
            assert!(parse_unread(&value.to_string()).is_none());
        }
        for observed in [Some(false), None] {
            let mut value = whatsapp_attention_packet();
            value["hasUnread"] = serde_json::to_value(observed).unwrap();
            assert!(
                parse_unread(&value.to_string()).is_none(),
                "positive count cannot accompany false/unknown"
            );
        }
        let mut value = whatsapp_attention_packet();
        value["count"] = 0.into();
        assert!(parse_unread(&value.to_string()).is_none());
    }

    #[test]
    fn attention_document_epoch_results_must_match_the_current_document_exactly() {
        let expected = "12345678-1234-4234-8234-123456789abc";
        assert_eq!(
            verified_observation_epoch(Some(expected), &serde_json::to_string(expected).unwrap())
                .as_deref(),
            Some(expected)
        );
        for result in [
            "null",
            "false",
            "{}",
            "\"different document\"",
            "\"22345678-1234-4234-8234-123456789abc\"",
        ] {
            assert!(verified_observation_epoch(Some(expected), result).is_none());
        }
        assert!(
            verified_observation_epoch(None, &serde_json::to_string(expected).unwrap()).is_none()
        );
    }

    #[test]
    fn whatsapp_structure_probe_accepts_only_fixed_metadata_for_its_own_source() {
        for (reason, expected) in WHATSAPP_READ_STRUCTURE_REASONS {
            let mut value = serde_json::json!({
                "chatplusUnreadDiagnostic": 1, "source": "whatsapp-dom",
                "event": "read-structure-checked", "reason": reason, "generation": 11
            });
            let parsed = parse_diagnostic(&value.to_string()).unwrap();
            assert_eq!(
                serde_json::to_value(parsed.event).unwrap(),
                "read_structure_checked"
            );
            assert_eq!(
                serde_json::to_value(parsed.reason).unwrap(),
                serde_json::to_value(expected).unwrap()
            );
            assert_eq!(parsed.generation, 11);
            value["source"] = "discord-dom".into();
            assert!(parse_diagnostic(&value.to_string()).is_none());
            value["source"] = "whatsapp-dom".into();
            value["reason"] = "private unrecognized payload".into();
            assert!(parse_diagnostic(&value.to_string()).is_none());
        }
    }
    #[test]
    fn provider_closed_notifications_cannot_be_shown_or_activated_again() {
        let mut lifecycle = NotificationLifetime::default();
        assert!(lifecycle.can_show());
        assert!(lifecycle.close());
        assert!(!lifecycle.close(), "duplicate provider closes are terminal");
        assert!(!lifecycle.can_show());
        assert!(!lifecycle.begin_activation());
    }

    #[test]
    fn provider_close_during_an_accepted_click_keeps_only_that_restore_intent() {
        let mut lifecycle = NotificationLifetime::default();
        assert!(lifecycle.begin_activation());
        assert!(!lifecycle.begin_activation(), "a browser event routes once");
        assert!(lifecycle.close());
        assert!(
            lifecycle.activation_started,
            "onclick commonly closes its own notification"
        );
        assert!(!lifecycle.can_show());
    }

    #[test]
    fn busy_focus_retry_supersedes_the_renderer_timeout_but_not_a_later_click() {
        let mut pending = PendingQueries::default();
        let fence = pending.replace("work");
        let route = pending.take(fence).unwrap();
        let retry = pending.replace(route);
        assert_eq!(pending.take(fence), None);
        let later = pending.replace("personal");
        assert_eq!(pending.take(retry), None);
        assert_eq!(pending.take(later), Some("personal"));
        assert_eq!(pending.take(later), None);
    }

    #[test]
    fn later_toast_click_cancels_an_older_delayed_restore() {
        let mut pending = PendingQueries::default();
        let old = pending.replace("work");
        let new = pending.replace("personal");
        assert_eq!(pending.values.len(), 1);
        assert_eq!(pending.take(new), Some("personal"));
        assert_eq!(
            pending.take(old),
            None,
            "old callback and timeout cannot undo a newer click"
        );
        assert_eq!(pending.take(new), None);
    }

    #[test]
    fn toast_route_keeps_the_originating_account_but_a_later_manual_selection_wins() {
        let mut restores = PendingQueries::default();
        let target = "discord-work";
        let at_click = Some("discord-personal");
        for (current, allowed) in [
            (at_click, true),
            (Some(target), true),
            (Some("messenger-work"), false),
            (None, false),
        ] {
            let token = restores.replace((at_click, target));
            let (original, destination) = restores.take(token).unwrap();
            assert_eq!(
                activation_selection_current(original, current, destination),
                allowed
            );
            assert!(
                restores.take(token).is_none(),
                "a late timeout cannot reroute the click"
            );
        }
    }

    #[test]
    fn supplementary_activity_accepts_only_discord_summary_fields() {
        let mut packet = serde_json::json!({"chatplusUnread":1,"unreadScope":"direct-messages","source":"discord-dom","hasUnread":null,"certainty":"unknown",
            "discordActivity":{"hasMentions":true,"mentionCount":2,"serverUnread":true,"channelUnread":false,"mutedUnread":false}});
        let observation = parse_unread(&packet.to_string()).unwrap();
        assert!(!observation.known);
        assert_eq!(
            observation.evidence.discord_activity.unwrap().mention_count,
            Some(2)
        );
        packet["discordActivity"]["hasMentions"] = false.into();
        assert!(parse_unread(&packet.to_string()).is_none());
        packet["discordActivity"]["mentionCount"] = serde_json::Value::Null;
        packet["discordActivity"]["channelName"] = "private".into();
        assert!(parse_unread(&packet.to_string()).is_none());
        packet["discordActivity"]
            .as_object_mut()
            .unwrap()
            .remove("channelName");
        packet["source"] = "mattermost-dom".into();
        packet.as_object_mut().unwrap().remove("unreadScope");
        assert!(parse_unread(&packet.to_string()).is_none());
    }

    #[test]
    fn discord_conversation_read_is_exact_scoped_and_can_coexist_with_unknown_or_other_unread() {
        for aggregate in [None, Some(false), Some(true)] {
            let value = serde_json::json!({
                "chatplusUnread": 1, "source": "discord-dom",
                "unreadScope": "direct-messages", "readScope": "conversation-read",
                "hasUnread": aggregate, "certainty": if aggregate.is_none() { "unknown" } else if aggregate == Some(true) { "known-unread" } else { "known-read" },
                "acknowledgement": 7, "currentConversation": "111111111111111111",
                "unattributedUnread": false,
                "conversations": [
                    {"id": "111111111111111111", "hasUnread": false},
                    {"id": "222222222222222222", "hasUnread": aggregate == Some(true)}
                ]
            });
            let parsed = parse_unread(&value.to_string()).unwrap();
            assert!(parsed.conversation_read);
            assert!(!parsed.provider_zero);
            assert_eq!(parsed.known, aggregate.is_some());
            assert_eq!(parsed.evidence.unattributed_unread, Some(false));
        }
    }

    #[test]
    fn discord_conversation_read_rejects_missing_or_cross_scope_evidence() {
        let baseline = serde_json::json!({
            "chatplusUnread": 1, "source": "discord-dom", "unreadScope": "direct-messages",
            "readScope": "conversation-read", "hasUnread": null, "certainty": "unknown",
            "acknowledgement": 7, "currentConversation": "111111111111111111",
            "conversations": [{"id":"111111111111111111", "hasUnread": false}]
        });
        assert!(
            parse_unread(&baseline.to_string())
                .unwrap()
                .conversation_read
        );
        for (key, replacement) in [
            ("source", serde_json::json!("mattermost-dom")),
            ("unreadScope", serde_json::Value::Null),
            ("acknowledgement", serde_json::Value::Null),
            (
                "currentConversation",
                serde_json::json!("222222222222222222"),
            ),
            (
                "currentConversation",
                serde_json::json!("conversation title"),
            ),
            ("conversations", serde_json::json!([])),
            (
                "conversations",
                serde_json::json!([{"id":"111111111111111111", "hasUnread": true}]),
            ),
            ("proofOnly", serde_json::json!(true)),
            ("readArrivals", serde_json::json!([1])),
        ] {
            let mut value = baseline.clone();
            value[key] = replacement;
            assert!(parse_unread(&value.to_string()).is_none(), "{key}");
        }
        let mut foreign = baseline.clone();
        foreign["source"] = "mattermost-dom".into();
        foreign.as_object_mut().unwrap().remove("readScope");
        foreign.as_object_mut().unwrap().remove("unreadScope");
        foreign["unattributedUnread"] = false.into();
        assert!(parse_unread(&foreign.to_string()).is_none());
    }

    #[test]
    fn discord_read_context_diagnostics_accept_only_fixed_source_and_reason_pairs() {
        for (reason, native) in [
            ("conversation-unmapped", "conversation_unmapped"),
            ("latest-unavailable", "latest_unavailable"),
            ("conversation-ready", "conversation_ready"),
        ] {
            let mut value = serde_json::json!({
                "chatplusUnreadDiagnostic": 1, "source": "discord-dom",
                "event": "read-context-checked", "reason": reason, "generation": 7
            });
            let parsed = parse_diagnostic(&value.to_string()).unwrap();
            assert_eq!(
                serde_json::to_value(parsed.event).unwrap(),
                "read_context_checked"
            );
            assert_eq!(serde_json::to_value(parsed.reason).unwrap(), native);
            value["source"] = "mattermost-dom".into();
            assert!(parse_diagnostic(&value.to_string()).is_none());
            value["source"] = "discord-dom".into();
            value["reason"] = "private arbitrary message".into();
            assert!(parse_diagnostic(&value.to_string()).is_none());
        }
    }

    #[test]
    fn mattermost_read_state_diagnostics_preserve_fixed_result_pairs_and_generation() {
        for (reason, expected) in [
            ("verified-zero", "provider_read_zero"),
            ("unverified-zero", "provider_read_unknown"),
        ] {
            let value = serde_json::json!({
                "chatplusUnreadDiagnostic": 1,
                "source": "mattermost-dom",
                "event": "read-state-checked",
                "reason": reason,
                "generation": 41,
            });
            let parsed = parse_diagnostic(&value.to_string()).unwrap();
            assert_eq!(parsed.source, crate::unread::Source::MattermostDom);
            assert_eq!(
                serde_json::to_value(parsed.event).unwrap(),
                "read_state_checked"
            );
            assert_eq!(serde_json::to_value(parsed.reason).unwrap(), expected);
            assert_eq!(parsed.generation, 41);
        }
    }

    #[test]
    fn read_state_diagnostic_results_cannot_be_claimed_by_other_provider_sources() {
        for source in [
            "chatplus-dom",
            "synology-chat-dom",
            "discord-dom",
            "whatsapp-dom",
            "messenger-dom",
            "unknown",
        ] {
            for reason in ["verified-zero", "unverified-zero"] {
                let value = serde_json::json!({
                    "chatplusUnreadDiagnostic": 1,
                    "source": source,
                    "event": "read-state-checked",
                    "reason": reason,
                    "generation": 41,
                });
                assert!(
                    parse_diagnostic(&value.to_string()).is_none(),
                    "{source}/{reason}"
                );
            }
        }
    }

    #[test]
    fn mattermost_read_state_diagnostics_reject_unapproved_event_reason_combinations() {
        for (event, reason) in [
            ("read-state-checked", "provider-observation"),
            ("read-state-checked", "unchanged-state"),
            ("read-state-checked", "provider_read_zero"),
            ("read-state-checked", "verified-zero "),
            ("read-state-checked", ""),
            ("detected", "verified-zero"),
            ("normalized", "unverified-zero"),
            ("read_state_checked", "verified-zero"),
        ] {
            let value = serde_json::json!({
                "chatplusUnreadDiagnostic": 1,
                "source": "mattermost-dom",
                "event": event,
                "reason": reason,
                "generation": 41,
            });
            assert!(
                parse_diagnostic(&value.to_string()).is_none(),
                "{event}/{reason}"
            );
        }
    }

    #[test]
    fn viewing_diagnostics_distinguish_native_failure_from_unproven_and_proven_results() {
        // Swiph3l: Failed or malformed renderer queries must remain conservative;
        // metadata may explain delivery, never turn an error into viewing proof.
        for (succeeded, payload, expected_viewed, expected_reason) in [
            (false, "true", false, "viewing_query_failed"),
            (true, "false", false, "viewing_query_unproven"),
            (true, "null", false, "viewing_query_unproven"),
            (
                true,
                "{\"private\":\"ignored\"}",
                false,
                "viewing_query_unproven",
            ),
            (true, "true", true, "conversation_viewed"),
        ] {
            let (viewed, reason) = viewing_outcome(succeeded, payload);
            assert_eq!(viewed, expected_viewed);
            assert_eq!(serde_json::to_value(reason).unwrap(), expected_reason);
        }
    }

    #[test]
    fn toast_lifecycle_routes_without_dispatching_unread_acknowledgements() {
        // Swiph3l: Keep this boundary check beside the reducer race tests. Native
        // callbacks need Windows UI/COM to execute, but must never gain a read path.
        let bridge = include_str!("notification_bridge.rs");
        let activation = bridge
            .split_once("pub fn report_activation(")
            .unwrap()
            .1
            .split_once("fn finish_native_notification(")
            .unwrap()
            .0;
        assert!(activation.contains("activate_notification_for"));
        assert!(activation.contains("ReportClicked"));
        let desktop = include_str!("desktop_notifications.rs");
        let native_show = desktop
            .split_once("fn show(")
            .unwrap()
            .1
            .split_once("#[cfg(not(windows))]")
            .unwrap()
            .0;
        assert!(native_show.contains("native_toast::show"));
        assert!(native_show.contains("report_activation"));
        for lifecycle in [activation, native_show] {
            assert!(!lifecycle.contains("unread::acknowledge"));
            assert!(!lifecycle.contains("unread::accept_read"));
            assert!(!lifecycle.contains("__chatplusAcceptRead"));
            assert!(!lifecycle.contains("__chatplusAcknowledgeAllLocal"));
        }
    }

    #[test]
    fn mattermost_browser_permission_is_bound_to_clicked_server_profile_and_origin() {
        use crate::providers::ProviderId;
        let mut settings = whatsapp_permission_settings();
        for service in &mut settings.services {
            service.provider = ProviderId::Mattermost;
            service.url = "https://mattermost.example.com:8443/team/".into();
        }
        let saved = serde_json::to_value(&settings).unwrap();
        let target = permission_service(&settings, "whatsapp-work").unwrap();
        assert_eq!(target.provider, ProviderId::Mattermost);
        assert_ne!(Some(target.id.as_str()), settings.active_service.as_deref());
        assert!(permission_scope_valid(
            &settings,
            &target,
            22,
            Some((22, true)),
            "https://mattermost.example.com:8443/team/channels/town-square"
        ));
        for source in [
            "https://mattermost.example.com/team/",
            "http://mattermost.example.com:8443/team/",
            "https://mattermost.example.com.evil.invalid:8443/team/",
            "https://other.example.com:8443/team/",
            "https://user@mattermost.example.com:8443/team/",
            "about:blank",
        ] {
            assert!(
                !permission_scope_valid(&settings, &target, 22, Some((22, true)), source),
                "{source}"
            );
        }
        assert!(!permission_scope_valid(
            &settings,
            &target,
            22,
            Some((23, true)),
            &target.url
        ));
        assert_eq!(
            serde_json::to_value(&settings).unwrap(),
            saved,
            "permission inspection cannot unmute services or enable global delivery"
        );
        settings.services[1].url = "https://replacement.example.com/".into();
        assert!(!permission_scope_valid(
            &settings,
            &target,
            22,
            Some((22, true)),
            &target.url
        ));
        settings.services[1] = target.clone();
        settings.services[1].enabled = false;
        assert!(permission_service(&settings, &target.id).is_err());
    }

    #[test]
    fn permission_grant_setup_and_callback_complete_once_without_waiting_for_timeout() {
        for first in [false, true] {
            let (sender, mut receiver) = tokio::sync::oneshot::channel();
            let response = std::sync::Mutex::new(Some(sender));
            complete_permission_grant(&response, first);
            complete_permission_grant(&response, !first);
            assert_eq!(receiver.try_recv(), Ok(first));
            assert!(response.lock().unwrap().is_none());
        }
    }

    #[test]
    fn grant_diagnostics_require_the_same_configured_profile_and_bridge() {
        let mut settings = whatsapp_permission_settings();
        let target = permission_service(&settings, "whatsapp-work").unwrap();
        assert!(permission_grant_scope_valid(
            &settings,
            &target,
            Some((22, true)),
            Some((22, true))
        ));
        for current in [None, Some((23, true)), Some((22, false))] {
            assert!(!permission_grant_scope_valid(
                &settings,
                &target,
                Some((22, true)),
                current
            ));
        }
        settings.services[1].provider = crate::providers::ProviderId::Mattermost;
        assert!(!permission_grant_scope_valid(
            &settings,
            &target,
            Some((22, true)),
            Some((22, true))
        ));
        for (reason, code) in [
            (
                crate::diagnostics::NotificationReason::ProviderPermissionGrantRequested,
                "provider_permission_grant_requested",
            ),
            (
                crate::diagnostics::NotificationReason::ProviderPermissionGrantFailed,
                "provider_permission_grant_failed",
            ),
        ] {
            assert_eq!(serde_json::to_value(reason).unwrap(), code);
        }
    }

    fn whatsapp_permission_settings() -> crate::state::Settings {
        use crate::providers::{NotificationColor, ProviderId, ServiceConfig};
        crate::state::Settings {
            desktop_notifications: false,
            active_service: Some("whatsapp-personal".into()),
            services: ["whatsapp-personal", "whatsapp-work"]
                .into_iter()
                .map(|id| ServiceConfig {
                    id: id.into(),
                    provider: ProviderId::Whatsapp,
                    name: id.into(),
                    url: "https://web.whatsapp.com/".into(),
                    enabled: true,
                    notifications: false,
                    notification_color: NotificationColor::Auto,
                    discord_indicator: Default::default(),
                    web: Default::default(),
                })
                .collect(),
            ..Default::default()
        }
    }
    #[test]
    fn notification_observation_checks_the_live_origin_before_invoking_either_provider_hook() {
        use crate::providers::ProviderId;
        let mut service = whatsapp_permission_settings().services.remove(0);
        service.url = "https://chat.example:8443/work/".into();
        for provider in [ProviderId::Whatsapp, ProviderId::Discord] {
            service.provider = provider;
            let query = observation_script(&service, "tag", "sender", 7);
            assert!(query.starts_with(r#"(()=>{if(location.origin!=="https://chat.example:8443")return false; const viewed="#));
            assert!(query.contains("__chatplusIsViewingNotification"));
            assert_eq!(
                query.contains("__chatplusNotificationConversation"),
                provider == ProviderId::Discord
            );
        }
        for invalid in ["", "about:blank"] {
            service.url = invalid.into();
            assert_eq!(observation_script(&service, "tag", "sender", 7), "false");
        }
    }

    #[test]
    fn explicit_provider_permission_scope_uses_clicked_instance_without_changing_preferences() {
        let settings = whatsapp_permission_settings();
        let saved = serde_json::to_value(&settings).unwrap();
        let target = permission_service(&settings, "whatsapp-work").unwrap();
        assert_eq!(target.id, "whatsapp-work");
        assert_ne!(Some(target.id.as_str()), settings.active_service.as_deref());
        assert!(permission_scope_valid(
            &settings,
            &target,
            22,
            Some((22, true)),
            "https://web.whatsapp.com/"
        ));
        assert!(
            !permission_scope_valid(
                &settings,
                &target,
                22,
                Some((11, true)),
                "https://web.whatsapp.com/"
            ),
            "another same-origin instance's bridge cannot authorize this profile"
        );
        assert!(
            !permission_scope_valid(
                &settings,
                &target,
                22,
                Some((23, true)),
                "https://web.whatsapp.com/"
            ),
            "replaced sessions must be retried"
        );
        assert!(!permission_scope_valid(
            &settings,
            &target,
            22,
            Some((22, false)),
            "https://web.whatsapp.com/"
        ));
        assert!(!permission_scope_valid(
            &settings,
            &target,
            22,
            None,
            "https://web.whatsapp.com/"
        ));
        assert!(permission_service(&settings, "missing").is_err());
        assert_eq!(
            serde_json::to_value(&settings).unwrap(),
            saved,
            "permission operations do not enable saved global delivery or unmute either instance"
        );
        assert!(
            !settings.desktop_notifications
                && settings
                    .services
                    .iter()
                    .all(|service| !service.notifications)
        );
    }
    #[test]
    fn provider_permission_requires_exact_origin_and_current_configured_session() {
        let mut settings = whatsapp_permission_settings();
        let target = permission_service(&settings, "whatsapp-work").unwrap();
        for source in [
            "http://web.whatsapp.com/",
            "https://web.whatsapp.com:8443/",
            "https://web.whatsapp.com.evil.example/",
            "https://user@web.whatsapp.com/",
            "https://whatsapp.com/",
            "about:blank",
        ] {
            assert!(
                !permission_scope_valid(&settings, &target, 22, Some((22, true)), source),
                "{source}"
            );
        }
        settings.services[1].enabled = false;
        assert!(!permission_scope_valid(
            &settings,
            &target,
            22,
            Some((22, true)),
            "https://web.whatsapp.com/"
        ));
        settings.services[1].enabled = true;
        settings.services[1].url = "https://other.example/".into();
        assert!(!permission_scope_valid(
            &settings,
            &target,
            22,
            Some((22, true)),
            "https://web.whatsapp.com/"
        ));
        settings.services[1].url = target.url.clone();
        settings.services[1].provider = crate::providers::ProviderId::Messenger;
        assert!(!permission_scope_valid(
            &settings,
            &target,
            22,
            Some((22, true)),
            "https://web.whatsapp.com/"
        ));
    }
    #[test]
    fn scoped_provider_evidence_preserves_unknown_and_explicit_reliable_counts() {
        let unknown = parse_unread(r#"{"chatplusUnread":1,"hasUnread":null,"certainty":"unknown","source":"chatplus-dom","providerRevision":4,"currentConversation":"runtime-chat-1"}"#).unwrap();
        assert!(!unknown.known);
        assert_eq!(
            unknown.evidence.certainty,
            crate::unread::Certainty::Unknown
        );
        assert_eq!(unknown.evidence.revision, Some(4));
        let unknown_proof = parse_unread(r#"{"chatplusUnread":1,"hasUnread":false,"certainty":"unknown","proofOnly":true,"acknowledgement":7,"readArrivals":[1]}"#).unwrap();
        assert!(!unknown_proof.known);
        assert!(unknown_proof.proof_only);
        let known = parse_unread(r#"{"chatplusUnread":1,"hasUnread":true,"certainty":"known-unread","source":"chatplus-dom","count":3,"conversations":[{"id":"runtime-chat-1","hasUnread":true,"count":3}]}"#).unwrap();
        assert!(known.known);
        assert_eq!(known.count, Some(3));
        assert_eq!(known.source, crate::unread::Source::ChatPlusDom);
        assert_eq!(known.evidence.conversations.len(), 1);
        for invalid in [
            r#"{"chatplusUnread":1,"hasUnread":null}"#,
            r#"{"chatplusUnread":1,"hasUnread":null,"certainty":"known-read"}"#,
            r#"{"chatplusUnread":1,"hasUnread":false,"certainty":"known-unread"}"#,
            r#"{"chatplusUnread":1,"hasUnread":true,"certainty":"known-read"}"#,
            r#"{"chatplusUnread":1,"hasUnread":true,"conversations":[{"id":"same"},{"id":"same"}]}"#,
            r#"{"chatplusUnread":1,"hasUnread":true,"conversations":[{"id":"chat","hasUnread":false,"count":2}]}"#,
            r#"{"chatplusUnread":1,"hasUnread":true,"providerRevision":9007199254740992}"#,
            r#"{"chatplusUnread":1,"hasUnread":false,"certainty":"unknown","acknowledgement":7,"readScope":"provider-zero"}"#,
        ] {
            assert!(parse_unread(invalid).is_none(), "{invalid}");
        }
    }
    #[test]
    fn provider_zero_scope_requires_current_acknowledged_boolean_zero() {
        assert!(parse_unread(r#"{"chatplusUnread":1,"hasUnread":false,"acknowledgement":7,"readScope":"provider-zero"}"#).unwrap().provider_zero);
        for value in [
            r#"{"chatplusUnread":1,"hasUnread":true,"acknowledgement":7,"readScope":"provider-zero"}"#,
            r#"{"chatplusUnread":1,"hasUnread":false,"readScope":"provider-zero"}"#,
            r#"{"chatplusUnread":1,"hasUnread":false,"acknowledgement":7,"readScope":"unknown"}"#,
            r#"{"chatplusUnread":1,"hasUnread":false,"acknowledgement":7,"readScope":"provider-zero","proofOnly":true,"readArrivals":[1]}"#,
        ] {
            assert!(parse_unread(value).is_none());
        }
    }
    #[test]
    fn browser_event_identity_is_retained_and_history_is_bounded() {
        #[derive(PartialEq)]
        struct Identity(u64);
        let mut history = EventHistory::default();
        let first = std::rc::Rc::new(Identity(1));
        let weak = std::rc::Rc::downgrade(&first);
        assert_eq!(history.observe(first.clone()), (1, true));
        history.remember_read_generation(1, 7);
        assert_eq!(history.observe(first.clone()), (1, false));
        history.remember_read_generation(1, 9);
        assert_eq!(history.read_generation(1), Some(7));
        drop(first);
        assert!(
            weak.upgrade().is_some(),
            "retaining identity prevents allocator reuse while an event remains deduplicated"
        );
        for id in 2..=EVENT_HISTORY_LIMIT as u64 {
            assert_eq!(history.observe(std::rc::Rc::new(Identity(id))), (id, true));
        }
        assert!(weak.upgrade().is_some());
        let next = EVENT_HISTORY_LIMIT as u64 + 1;
        assert_eq!(
            history.observe(std::rc::Rc::new(Identity(next))),
            (next, true)
        );
        assert!(weak.upgrade().is_none());
        assert_eq!(history.events.len(), EVENT_HISTORY_LIMIT);
        assert_eq!(history.read_generation(1), None);
    }
    #[test]
    fn unread_messages_are_boolean_only() {
        assert_eq!(
            parse_unread(r#"{"chatplusUnread":1,"unread":true}"#).map(|value| value.has_unread),
            Some(true)
        );
        assert_eq!(
            parse_unread(r#"{"chatplusUnread":1,"unread":false}"#).map(|value| value.has_unread),
            Some(false)
        );
        assert_eq!(
            parse_unread(
                r#"{"chatplusUnread":1,"hasUnread":true,"count":3,"source":"chatplus-dom","reason":"badge-created"}"#
            )
            .map(|value| (value.has_unread, value.count)),
            Some((true, None))
        );
        for value in [
            r#"{"chatplusUnread":1,"unread":"true"}"#,
            r#"{"chatplusUnread":1,"source":"unknown","unread":true}"#,
            "null",
            "{}",
        ] {
            assert!(parse_unread(value).is_none());
        }
    }
    #[test]
    fn provider_read_acknowledgements_require_a_numeric_presentation_generation() {
        assert_eq!(
            parse_unread(r#"{"chatplusUnread":1,"hasUnread":false,"acknowledgement":7}"#)
                .map(|value| value.acknowledgement),
            Some(Some(7))
        );
        assert_eq!(
            parse_unread(r#"{"chatplusUnread":1,"hasUnread":false}"#)
                .map(|value| value.acknowledgement),
            Some(None)
        );
        assert!(
            parse_unread(r#"{"chatplusUnread":1,"hasUnread":false,"acknowledgement":"7"}"#)
                .is_none()
        );
    }
    #[test]
    fn exact_read_arrival_proofs_are_optional_bounded_unique_positive_integers() {
        let json = |proofs: serde_json::Value| {
            serde_json::json!({"chatplusUnread":1,"hasUnread":false,"readArrivals":proofs})
                .to_string()
        };
        assert_eq!(
            parse_unread(r#"{"chatplusUnread":1,"hasUnread":false}"#)
                .map(|value| value.read_arrivals),
            Some(vec![])
        );
        assert_eq!(
            parse_unread(&json(serde_json::json!([1, 7]))).map(|value| value.read_arrivals),
            Some(vec![1, 7])
        );
        let bounded = (1..=crate::unread::READ_ARRIVAL_LIMIT as u64).collect::<Vec<_>>();
        assert_eq!(
            parse_unread(&json(serde_json::json!(bounded))).map(|value| value.read_arrivals.len()),
            Some(crate::unread::READ_ARRIVAL_LIMIT)
        );
        for proofs in [
            serde_json::json!(null),
            serde_json::json!(0),
            serde_json::json!("1"),
            serde_json::json!([0]),
            serde_json::json!([-1]),
            serde_json::json!([1.5]),
            serde_json::json!(["1"]),
            serde_json::json!([1, 1]),
            serde_json::json!(
                (1..=crate::unread::READ_ARRIVAL_LIMIT as u64 + 1).collect::<Vec<_>>()
            ),
        ] {
            assert!(parse_unread(&json(proofs)).is_none());
        }
        assert!(parse_unread(&format!(
            "{}{}",
            json(serde_json::json!([])),
            " ".repeat(8192)
        ))
        .is_none());
    }
    #[test]
    fn proof_only_requires_a_strict_boolean_and_nonempty_acknowledged_read_proofs() {
        assert_eq!(
            parse_unread(r#"{"chatplusUnread":1,"hasUnread":false}"#).map(|value| value.proof_only),
            Some(false)
        );
        assert_eq!(parse_unread(r#"{"chatplusUnread":1,"hasUnread":false,"proofOnly":true,"acknowledgement":7,"readArrivals":[1]}"#).map(|value| value.proof_only), Some(true));
        for value in [
            r#"{"chatplusUnread":1,"hasUnread":false,"proofOnly":true,"readArrivals":[1]}"#,
            r#"{"chatplusUnread":1,"hasUnread":false,"proofOnly":true,"acknowledgement":7}"#,
            r#"{"chatplusUnread":1,"hasUnread":false,"proofOnly":true,"acknowledgement":7,"readArrivals":[]}"#,
            r#"{"chatplusUnread":1,"hasUnread":false,"proofOnly":null}"#,
            r#"{"chatplusUnread":1,"hasUnread":false,"proofOnly":"true"}"#,
            r#"{"chatplusUnread":1,"hasUnread":false,"proofOnly":1}"#,
        ] {
            assert!(parse_unread(value).is_none());
        }
    }
    #[test]
    fn slack_accepts_only_binary_evidence_from_the_client_document() {
        let packet = serde_json::json!({"chatplusUnread": 1, "source": "slack-dom", "hasUnread": true, "certainty": "known-unread"});
        let observation = parse_unread(&packet.to_string()).unwrap();
        assert!(observation
            .accepts_document(&url::Url::parse("https://app.slack.com/client/example").unwrap()));
        for value in [
            "https://team.slack.com/client/example",
            "https://app.slack.com/signin",
            "https://app.slack.com.example/client/example",
            "https://user@app.slack.com/client/example",
        ] {
            assert!(!observation.accepts_document(&url::Url::parse(value).unwrap()));
        }
        for (key, value) in [
            ("count", serde_json::json!(4)),
            ("hasUnread", serde_json::json!(false)),
            ("acknowledgement", serde_json::json!(1)),
        ] {
            let mut invalid = packet.clone();
            invalid[key] = value;
            assert!(parse_unread(&invalid.to_string()).is_none());
        }
    }

    #[test]
    fn messenger_accepts_only_binary_positive_or_unknown_and_scopes_positives_to_messages() {
        let positive = serde_json::json!({"chatplusUnread": 1, "source": "messenger-dom", "hasUnread": true, "certainty": "known-unread"});
        let observation = parse_unread(&positive.to_string()).unwrap();
        for value in [
            "https://www.facebook.com/messages",
            "https://www.facebook.com/messages/e2ee/t/42/",
            "https://www.facebook.com/t/42",
        ] {
            assert!(observation.accepts_document(&url::Url::parse(value).unwrap()));
        }
        for value in [
            "https://www.facebook.com/messages-other",
            "https://www.facebook.com/t/42/extra",
            "https://www.facebook.com/t/not-a-thread",
            "https://www.facebook.com/login.php",
            "https://www.facebook.com/",
            "https://accounts.google.com/messages",
            "https://www.facebook.com:8443/messages/",
        ] {
            assert!(!observation.accepts_document(&url::Url::parse(value).unwrap()));
        }
        for patch in [
            serde_json::json!({"hasUnread": false, "certainty": "known-read"}),
            serde_json::json!({"count": 12}),
            serde_json::json!({"conversations": [{"id": "test", "hasUnread": true}]}),
            serde_json::json!({"currentConversation": "test"}),
            serde_json::json!({"acknowledgement": 1}),
            serde_json::json!({"readArrivals": [1]}),
            serde_json::json!({"unread": true}),
        ] {
            let mut packet = positive.clone();
            packet
                .as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            assert!(parse_unread(&packet.to_string()).is_none(), "{packet}");
        }
    }
    #[test]
    fn independent_provider_sources_are_preserved() {
        for (source, expected) in [
            ("chatplus-dom", crate::unread::Source::ChatPlusDom),
            ("synology-chat-dom", crate::unread::Source::SynologyChatDom),
            ("discord-dom", crate::unread::Source::DiscordDom),
            ("whatsapp-dom", crate::unread::Source::WhatsappDom),
            ("messenger-dom", crate::unread::Source::MessengerDom),
            ("mattermost-dom", crate::unread::Source::MattermostDom),
        ] {
            let mut value =
                serde_json::json!({"chatplusUnread":1,"hasUnread":false,"source":source});
            if source == "discord-dom" {
                value["unreadScope"] = "direct-messages".into();
            }
            if source == "messenger-dom" {
                value["hasUnread"] = serde_json::Value::Null;
                value["certainty"] = "unknown".into();
            }
            if source == "whatsapp-dom" {
                value["unreadScope"] = "notification-attention".into();
                value["certainty"] = "unknown".into();
                value["providerRevision"] = 1.into();
                value["observationEpoch"] = "12345678-1234-4234-8234-123456789abc".into();
            }
            let json = value.to_string();
            assert_eq!(
                parse_unread(&json).map(|value| value.source),
                Some(expected)
            );
        }
    }
    #[test]
    fn mattermost_unknown_observation_and_explicit_zero_keep_distinct_read_evidence() {
        let unknown = parse_unread(
            r#"{"chatplusUnread":1,"source":"mattermost-dom","hasUnread":null,"certainty":"unknown","providerRevision":1}"#,
        )
        .unwrap();
        assert_eq!(unknown.source, crate::unread::Source::MattermostDom);
        assert!(!unknown.known);
        assert!(!unknown.provider_zero);
        assert!(unknown.acknowledgement.is_none());

        let zero = parse_unread(
            r#"{"chatplusUnread":1,"source":"mattermost-dom","hasUnread":false,"certainty":"known-read","acknowledgement":7,"readScope":"provider-zero"}"#,
        )
        .unwrap();
        assert_eq!(zero.source, crate::unread::Source::MattermostDom);
        assert!(zero.known);
        assert!(zero.provider_zero);
        assert_eq!(zero.acknowledgement, Some(7));
    }
    #[test]
    fn discord_unread_requires_direct_message_scope_and_other_sources_cannot_claim_it() {
        let scoped = serde_json::json!({
            "chatplusUnread": 1,
            "hasUnread": false,
            "source": "discord-dom",
            "unreadScope": "direct-messages",
            "acknowledgement": 7,
            "readScope": "provider-zero",
        });
        assert!(parse_unread(&scoped.to_string()).unwrap().provider_zero);
        for source in [
            "discord-dom",
            "chatplus-dom",
            "whatsapp-dom",
            "mattermost-dom",
        ] {
            for scope in [None, Some("direct-messages"), Some("all"), Some("")] {
                let mut value = scoped.clone();
                value["source"] = source.into();
                if let Some(scope) = scope {
                    value["unreadScope"] = scope.into();
                } else {
                    value.as_object_mut().unwrap().remove("unreadScope");
                }
                let valid = if source == "discord-dom" {
                    scope == Some("direct-messages")
                } else if source == "whatsapp-dom" {
                    false
                } else {
                    scope.is_none()
                };
                assert_eq!(parse_unread(&value.to_string()).is_some(), valid);
            }
        }
    }
    #[test]
    fn preview_getter_failures_keep_the_trusted_arrival_and_leave_unknown_tag_unmatched() {
        let partial = read_notification_content(
            |field| match field {
                NotificationField::Title | NotificationField::Tag => Err(()),
                NotificationField::Body => Ok("actual body".into()),
            },
            "Configured provider",
            "Localized new message",
        );
        assert_eq!(partial.title, "Configured provider");
        assert_eq!(partial.body, "actual body");
        assert!(partial.tag.is_empty());
        let all_failed = read_notification_content(|_| Err(()), "Provider", "New message");
        assert_eq!(all_failed.title, "Provider");
        assert_eq!(all_failed.body, "New message");
        assert!(all_failed.tag.is_empty());
        assert!(viewing_query(&all_failed.tag, &all_failed.title, 1).contains(r#""tag":"""#));
    }
    #[test]
    fn browser_notification_previews_preserve_sender_and_body_with_bounded_empty_fallbacks() {
        let direct = read_notification_content(
            |field| {
                Ok::<_, ()>(match field {
                    NotificationField::Title => "Alice (@alice)".into(),
                    NotificationField::Body => "A direct message with <literal> & emoji 🙂".into(),
                    NotificationField::Tag => "123456789012345678".into(),
                })
            },
            "Discord work",
            "New message",
        );
        assert_eq!(direct.title, "Alice (@alice)");
        assert_eq!(direct.body, "A direct message with <literal> & emoji 🙂");
        assert_eq!(direct.tag, "123456789012345678");
        let empty = read_notification_content(
            |_| Ok::<_, ()>(" \n\t".into()),
            "WhatsApp",
            "Nowa wiadomość",
        );
        assert_eq!(empty.title, "WhatsApp");
        assert_eq!(empty.body, "Nowa wiadomość");
        let large = read_notification_content(
            |_| Ok::<_, ()>("🙂".repeat(1024)),
            "Messenger",
            "New message",
        );
        assert_eq!(large.title.chars().count(), 160);
        assert_eq!(large.body.chars().count(), 500);
        assert!(large.tag.is_empty());
        let exact = "x".repeat(512);
        assert_eq!(bounded_notification_tag(&exact), exact);
        assert!(viewing_query(&"x".repeat(513), "Alice", 2).contains(r#""tag":"""#));
    }
    #[test]
    fn failed_deferral_retains_identity_and_arrival_for_immediate_conservative_delivery() {
        let arrival = ("service-origin", "stable-event-identity", 42, true);
        let result = notification_dispatch(arrival, Err::<(), _>("GetDeferral failed"));
        let NotificationDispatch::Conservative(preserved) = result else {
            panic!("a failed deferral cannot queue the renderer query");
        };
        assert_eq!(preserved, arrival);
        assert!(crate::desktop_notifications::should_notify(
            true, true, false
        ));
        let result = notification_dispatch(arrival, Ok::<_, ()>("native deferral"));
        let NotificationDispatch::Query(preserved, deferral) = result else {
            panic!("a valid deferral must retain the asynchronous viewing path");
        };
        assert_eq!(preserved, arrival);
        assert_eq!(deferral, "native deferral");
    }
    #[test]
    fn timeout_and_renderer_callback_complete_each_notification_only_once() {
        let mut queries = PendingQueries::default();
        let callback_first = queries.insert("callback-first");
        let timeout_first = queries.insert("timeout-first");
        let synchronous_failure = queries.insert("synchronous-failure");
        assert_eq!(queries.take(callback_first), Some("callback-first"));
        assert_eq!(
            queries.take(callback_first),
            None,
            "the late timer must do nothing"
        );
        assert_eq!(queries.take(timeout_first), Some("timeout-first"));
        assert_eq!(
            queries.take(timeout_first),
            None,
            "the late renderer must do nothing"
        );
        assert_eq!(
            queries.take(synchronous_failure),
            Some("synchronous-failure")
        );
        assert_eq!(queries.take(synchronous_failure), None);
        assert!(queries.values.is_empty());
    }
    #[test]
    fn conversation_queries_require_a_strict_boolean_and_escape_bounded_public_identity() {
        assert!(parse_viewing_result("true"));
        for value in [
            "false",
            "null",
            "\"true\"",
            "1",
            "{}",
            "",
            "true                ",
        ] {
            assert!(!parse_viewing_result(value));
        }
        let query = viewing_query("quoted\"tag\n", "sender\\name", 7);
        assert!(query.contains(r#""arrival":7"#));
        assert!(query.contains("quoted\\\"tag\\n"));
        assert!(query.contains("sender\\\\name"));
        assert!(query.contains("===true"));
        assert!(query.contains("catch{return false}"));
        let query = viewing_query(&"x".repeat(600), &"y".repeat(200), 8);
        assert!(query.contains(r#""arrival":8"#));
        assert!(query.contains(r#""tag":"""#));
        assert!(!query.contains(&"x".repeat(512)));
        assert!(!query.contains(&"y".repeat(161)));
        assert!(!query.contains("body"));
    }
    #[test]
    fn events_require_exact_configured_origin() {
        assert!(trusted_origin(
            "https://nas.example.com/chat/",
            "https://nas.example.com/"
        ));
        for sender in [
            "https://nas.example.com.evil.example/",
            "http://nas.example.com/",
            "https://nas.example.com:8443/",
            "https://user:password@nas.example.com/",
            "file:///tmp/test",
            "null",
        ] {
            assert!(!trusted_origin("https://nas.example.com/chat/", sender));
        }
    }
}
