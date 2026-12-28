//! Native service sessions live behind a local rail; provider pages have no Tauri capability.
use crate::{providers::ServiceConfig, state};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        Condvar, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, Webview, WebviewBuilder, WebviewUrl};

#[derive(Default)]
pub struct Lifecycle(Mutex<()>, Mutex<Startup>, Condvar, AtomicU64);

/// Issue before dispatching to the UI or waiting for the transition lock.
/// A selection can return to the same ID without reviving an older toast.
#[derive(Clone)]
pub(crate) struct NotificationClick {
    order: u64,
    started: Instant,
    selected: Option<String>,
}

impl NotificationClick {
    pub(crate) fn begin(app: &AppHandle) -> Self {
        let mut click = app.state::<Lifecycle>().begin_click(Instant::now());
        click.selected = state::current(app).active_service;
        click
    }

    fn valid_at(&self, lifecycle: &Lifecycle, now: Instant) -> bool {
        self.order == lifecycle.3.load(Ordering::Relaxed)
            && now.duration_since(self.started) < Duration::from_millis(750)
    }

    pub(crate) fn current(&self, app: &AppHandle) -> bool {
        self.valid_at(&app.state::<Lifecycle>(), Instant::now())
    }

    #[cfg(any(windows, target_os = "linux", test))]
    pub(crate) fn permits_selection(
        &self,
        lifecycle: &Lifecycle,
        now: Instant,
        selected: Option<&str>,
        target: &str,
    ) -> bool {
        self.valid_at(lifecycle, now)
            && crate::notification_bridge::activation_selection_current(
                self.selected.as_deref(),
                selected,
                target,
            )
    }

    #[cfg(any(windows, test))]
    pub(crate) fn renderer_deadline(&self) -> Instant {
        self.started + Duration::from_millis(500)
    }
}

pub(crate) fn supersede_notifications(app: &AppHandle) {
    app.state::<Lifecycle>().next_selection();
}

impl Lifecycle {
    fn next_selection(&self) -> u64 {
        self.3.fetch_add(1, Ordering::Relaxed).wrapping_add(1)
    }

    fn begin_click(&self, started: Instant) -> NotificationClick {
        NotificationClick {
            order: self.next_selection(),
            started,
            selected: None,
        }
    }

    fn stop(&self) {
        self.1
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .stopping = true;
        self.2.notify_all();
    }
}

const STARTUP_GAP: Duration = Duration::from_millis(750);
const STARTUP_LOAD_LIMIT: Duration = Duration::from_secs(8);
const CRITICAL_STARTUP_LOAD_LIMIT: Duration = Duration::from_secs(2);

fn startup_priority(settings: &state::Settings, service: &ServiceConfig) -> u8 {
    if !settings.performance.smart_startup {
        return 2;
    }
    if settings.notification_policy.priority(&service.id)
        || service.web.background_policy == crate::performance::BackgroundPolicy::AlwaysActive
    {
        0
    } else if settings.desktop_notifications
        && service.notifications
        && service.supports_notifications()
    {
        1
    } else {
        2
    }
}

pub(crate) fn provider_background_color(
    theme: &state::Theme,
    system: tauri::Theme,
) -> tauri::window::Color {
    if *theme == state::Theme::Retro {
        tauri::window::Color(192, 192, 192, 255)
    } else if theme.is_dark(system) {
        tauri::window::Color(15, 17, 21, 255)
    } else {
        tauri::window::Color(255, 255, 255, 255)
    }
}

#[derive(Clone, PartialEq, Eq)]
struct SessionIdentity {
    id: String,
    provider: crate::providers::ProviderId,
    url: String,
}

impl From<&ServiceConfig> for SessionIdentity {
    fn from(service: &ServiceConfig) -> Self {
        Self {
            id: service.id.clone(),
            provider: service.provider,
            url: service.url.clone(),
        }
    }
}

#[derive(Clone)]
pub(crate) struct LoadTicket {
    identity: SessionIdentity,
    pub(crate) generation: u64,
    started: Instant,
}

impl LoadTicket {
    pub(crate) fn current(&self, app: &AppHandle) -> bool {
        app.state::<Lifecycle>()
            .1
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .current(self)
    }
    #[cfg(windows)]
    fn activity(&self, app: &AppHandle, change: impl FnOnce(&mut Activity)) {
        let lifecycle = app.state::<Lifecycle>();
        let mut startup = lifecycle.1.lock().unwrap_or_else(|e| e.into_inner());
        if !startup.current(self) {
            return;
        }
        let Some(load) = startup.loads.get_mut(&self.identity.id) else {
            return;
        };
        let old = load.activity;
        change(&mut load.activity);
        let changed = old != load.activity;
        drop(startup);
        if changed {
            crate::performance::request(app);
        }
    }

    #[cfg(windows)]
    pub(crate) fn audio_quiet(&self, app: &AppHandle, quiet: bool) {
        self.activity(app, |a| a.audio_quiet = quiet);
    }
}

#[cfg(windows)]
#[derive(Clone, Copy, Default, PartialEq, Eq)]
struct Activity {
    audio_quiet: bool,
    transfers: usize,
}

#[cfg(windows)]
impl Activity {
    fn allows_low_memory(self, provider: crate::providers::ProviderId) -> bool {
        // WebView2 also reports silence during buffering and track transitions.
        // Keep the music controller at the normal target through these gaps.
        provider != crate::providers::ProviderId::Spotify && self.audio_quiet && self.transfers == 0
    }
}

#[cfg(windows)]
pub(crate) struct ActiveTransfer(AppHandle, LoadTicket);

#[cfg(windows)]
pub(crate) fn protect_transfer(app: &AppHandle, service: &ServiceConfig) -> Option<ActiveTransfer> {
    let (ticket, _, _) = memory_state(app, service)?;
    ticket.activity(app, |a| a.transfers += 1);
    Some(ActiveTransfer(app.clone(), ticket))
}

#[cfg(windows)]
impl Drop for ActiveTransfer {
    fn drop(&mut self) {
        self.1
            .activity(&self.0, |a| a.transfers = a.transfers.saturating_sub(1));
    }
}

struct StartupLoad {
    ticket: LoadTicket,
    document: Document,
    #[cfg(windows)]
    low_memory: Option<bool>,
    #[cfg(windows)]
    activity: Activity,
}

#[derive(PartialEq, Eq)]
enum Document {
    Loading,
    Finished,
    CreationFailed,
}

#[derive(Default)]
struct Startup {
    running: bool,
    stopping: bool,
    generation: u64,
    attempted: Vec<SessionIdentity>,
    loads: HashMap<String, StartupLoad>,
    creating: Option<LoadTicket>,
    presentation: Option<SessionIdentity>,
}

impl Startup {
    fn begin(&mut self) -> bool {
        if self.running || self.stopping {
            return false;
        }
        self.running = true;
        self.attempted.clear();
        true
    }

    fn register(&mut self, service: &ServiceConfig, now: Instant) -> LoadTicket {
        self.generation += 1;
        let ticket = LoadTicket {
            identity: service.into(),
            generation: self.generation,
            started: now,
        };
        self.loads.insert(
            service.id.clone(),
            StartupLoad {
                ticket: ticket.clone(),
                document: Document::Loading,
                #[cfg(windows)]
                low_memory: None,
                #[cfg(windows)]
                activity: Activity::default(),
            },
        );
        ticket
    }

    fn loaded(&mut self, ticket: &LoadTicket, finished: bool) -> bool {
        if let Some(load) = self.loads.get_mut(&ticket.identity.id) {
            // Swiph3l: A closed/reconfigured view may still deliver its old load callback.
            if load.document != Document::CreationFailed
                && load.ticket.generation == ticket.generation
            {
                load.document = if finished {
                    Document::Finished
                } else {
                    Document::Loading
                };
                return true;
            }
        }
        false
    }

    fn creation_failed(&mut self, ticket: &LoadTicket) {
        if let Some(load) = self.loads.get_mut(&ticket.identity.id) {
            if load.ticket.generation == ticket.generation {
                load.document = Document::CreationFailed;
            }
        }
    }

    fn retire(&mut self, id: &str) {
        self.loads.remove(id);
        if self
            .presentation
            .as_ref()
            .is_some_and(|identity| identity.id == id)
        {
            self.presentation = None;
        }
        // Swiph3l: Creation may still be returning from the UI. Its owner must release
        // the reservation before a replacement can reuse the same native label.
    }

    fn defer_presentation(&mut self, service: &ServiceConfig) -> bool {
        if self.reserved(&service.id) {
            self.presentation = Some(service.into());
            true
        } else {
            false
        }
    }

    fn reserved(&self, id: &str) -> bool {
        self.creating
            .as_ref()
            .is_some_and(|ticket| ticket.identity.id == id)
    }

    fn release(&mut self, ticket: &LoadTicket) {
        if self
            .creating
            .as_ref()
            .is_some_and(|current| current.generation == ticket.generation)
        {
            self.creating = None;
        }
    }

    fn current(&self, ticket: &LoadTicket) -> bool {
        !self.stopping
            && self.loads.get(&ticket.identity.id).is_some_and(|load| {
                load.document != Document::CreationFailed
                    && load.ticket.generation == ticket.generation
            })
    }

    fn owns(&self, ticket: &LoadTicket) -> bool {
        self.loads
            .get(&ticket.identity.id)
            .is_some_and(|load| load.ticket.generation == ticket.generation)
    }

    fn remaining(&self, ticket: &LoadTicket, settings: &state::Settings, now: Instant) -> Duration {
        if self.stopping
            || !settings
                .services
                .iter()
                .any(|service| service.enabled && SessionIdentity::from(service) == ticket.identity)
        {
            return Duration::ZERO;
        }
        let Some(load) = self
            .loads
            .get(&ticket.identity.id)
            .filter(|load| load.ticket.generation == ticket.generation)
        else {
            return Duration::ZERO;
        };
        let elapsed = now.saturating_duration_since(ticket.started);
        let limit = match load.document {
            Document::Finished | Document::CreationFailed => STARTUP_GAP,
            Document::Loading
                if settings.services.iter().any(|s| {
                    s.enabled
                        && automatic_view(s)
                        && !self.loads.contains_key(&s.id)
                        && startup_priority(settings, s) < 2
                }) =>
            {
                CRITICAL_STARTUP_LOAD_LIMIT
            }
            Document::Loading => STARTUP_LOAD_LIMIT,
        };
        limit.saturating_sub(elapsed)
    }

    fn next(
        &mut self,
        settings: &state::Settings,
        exists: impl Fn(&str) -> bool,
    ) -> Option<ServiceConfig> {
        if self.stopping {
            return None;
        }
        let next = settings
            .services
            .iter()
            .filter(|service| {
                service.enabled
                    && automatic_view(service)
                    && !exists(&service.id)
                    && !self.attempted.contains(&SessionIdentity::from(*service))
            })
            .min_by_key(|s| startup_priority(settings, s))?;
        self.attempted.push(next.into());
        Some(next.clone())
    }
}

/// Start configured sessions after the selected service has opened normally.
pub fn start_configured(app: &AppHandle) {
    let lifecycle = app.state::<Lifecycle>();
    let mut startup = lifecycle
        .1
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    if !startup.begin() {
        lifecycle.2.notify_all();
        return;
    }
    let previous = state::current(app)
        .active_service
        .as_ref()
        .and_then(|id| startup.loads.get(id))
        .map(|load| load.ticket.clone());
    if let Some(ticket) = &previous {
        // The foreground already attempted its own creation. A failure there
        // must not immediately be repeated by the background queue.
        startup.attempted.push(ticket.identity.clone());
    }
    drop(startup);
    let handle = app.clone();
    if std::thread::Builder::new()
        .name("chatplus-service-startup".into())
        .spawn(move || run_startup(&handle, previous))
        .is_err()
    {
        lifecycle
            .1
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .running = false;
        eprintln!("[services] Could not queue background service startup.");
    }
}

fn wait_for_startup(app: &AppHandle, ticket: &LoadTicket) {
    let lifecycle = app.state::<Lifecycle>();
    let mut startup = lifecycle
        .1
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    loop {
        let remaining = startup.remaining(ticket, &state::current(app), Instant::now());
        if remaining.is_zero() {
            return;
        }
        startup = lifecycle
            .2
            .wait_timeout(startup, remaining)
            .unwrap_or_else(|error| error.into_inner())
            .0;
    }
}

fn run_startup(app: &AppHandle, mut previous: Option<LoadTicket>) {
    let lifecycle = app.state::<Lifecycle>();
    loop {
        if let Some(ticket) = previous.take() {
            wait_for_startup(app, &ticket);
        }
        let (service, ticket) = {
            let _transition = lifecycle
                .0
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            let settings = state::current(app);
            let mut startup = lifecycle
                .1
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            let next = app
                .get_window("main")
                .and_then(|_| startup.next(&settings, |id| app.get_webview(&label(id)).is_some()));
            let Some(service) = next else {
                startup.running = false;
                return;
            };
            let ticket = startup.register(&service, Instant::now());
            startup.creating = Some(ticket.clone());
            (service, ticket)
        };
        // Swiph3l: add_child waits for the UI. Never retain the lifecycle lock
        // across it: a toast/menu callback on that UI may need the same lock.
        // The reservation defers competing activation, and completion rechecks
        // identity so removal/reconfiguration cannot resurrect a stale session.
        let created = create_registered(app, &service, &ticket, true);
        let valid = configured(app, &service)
            && lifecycle
                .1
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .current(&ticket);
        if !valid {
            if let Ok(view) = &created {
                let _ = view.close();
            }
        }
        let requested = {
            let _transition = lifecycle
                .0
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            let mut startup = lifecycle
                .1
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            startup.release(&ticket);
            if created.is_err() {
                startup.creation_failed(&ticket);
            }
            let requested = startup.presentation.as_ref() == Some(&ticket.identity);
            if requested {
                startup.presentation = None;
            }
            requested
        };
        lifecycle.2.notify_all();
        if valid {
            if let Ok(view) = created {
                let handle = app.clone();
                let completed = ticket.clone();
                let _ = app.run_on_main_thread(move || {
                    let state = handle.state::<Lifecycle>();
                    let startup = state.1.lock().unwrap_or_else(|error| error.into_inner());
                    // Swiph3l: Webview::close unregisters by label. An old
                    // completion must never close/unregister a newer view that
                    // already reused that stable service label.
                    if !startup.owns(&completed) {
                        return;
                    }
                    let current = startup.current(&completed);
                    drop(startup);
                    if !current || !configured(&handle, &service) {
                        let _ = view.close();
                        return;
                    }
                    let selected = state::current(&handle).active_service.as_deref()
                        == Some(service.id.as_str());
                    crate::service_layout::request(&handle, "creation");
                    if selected {
                        let _ = view.show();
                    } else {
                        let _ = view.hide();
                    }
                    if selected && requested && crate::window::is_foreground(&handle) {
                        let _ = view.set_focus();
                    }
                    crate::unread::sync_presentation(&handle);
                    crate::performance::request(&handle);
                });
            } else {
                // Do not open Settings, focus a window or include account URLs in logs.
                crate::connection::set_for(app, &service.id, crate::connection::Connection::Error);
                eprintln!(
                    "[services] Background service startup failed; open the service to retry."
                );
            }
        }
        previous = Some(ticket);
    }
}

pub fn shutdown(app: &AppHandle) {
    if let Some(bridge) = app.try_state::<crate::desktop_notifications::Service>() {
        bridge
            .0
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .bridges
            .clear();
    }
    if let Some(lifecycle) = app.try_state::<Lifecycle>() {
        // Swiph3l: Exit must wake a waiting worker without blocking the native UI
        // on a WebView creation that may itself be dispatched to that UI thread.
        lifecycle.stop();
    }
}

pub struct ServiceSession {
    pub config: ServiceConfig,
    pub webview_label: String,
}
impl ServiceSession {
    fn new(config: &ServiceConfig) -> Self {
        Self {
            config: config.clone(),
            webview_label: label(&config.id),
        }
    }
}

pub fn label(id: &str) -> String {
    format!("service-{id}")
}
pub fn active(app: &AppHandle) -> Option<Webview> {
    state::current(app).active().and_then(|s| {
        let creating = app
            .state::<Lifecycle>()
            .1
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .creating
            .as_ref()
            .is_some_and(|ticket| ticket.identity.id == s.id);
        (!creating)
            .then(|| app.get_webview(&label(&s.id)))
            .flatten()
    })
}
pub fn configured(app: &AppHandle, service: &ServiceConfig) -> bool {
    configured_identity(&state::current(app), service)
}
pub(crate) fn session_ticket(app: &AppHandle, service: &ServiceConfig) -> Option<LoadTicket> {
    let lifecycle = app.state::<Lifecycle>();
    let startup = lifecycle.1.lock().unwrap_or_else(|e| e.into_inner());
    let ticket = &startup.loads.get(&service.id)?.ticket;
    (ticket.identity == SessionIdentity::from(service) && startup.current(ticket))
        .then(|| ticket.clone())
}
pub(crate) fn configured_identity(settings: &state::Settings, service: &ServiceConfig) -> bool {
    requested_session(settings, &service.id, service.provider, &service.url).is_ok()
}

fn requested_session<'a>(
    settings: &state::Settings,
    id: &'a str,
    provider: crate::providers::ProviderId,
    url: &str,
) -> Result<&'a str, &'static str> {
    settings
        .services
        .iter()
        .any(|current| {
            current.enabled
                && current.id == id
                && current.provider == provider
                && current.url == url
        })
        .then_some(id)
        .ok_or("Service changed. Choose it again.")
}

/// Validate and mutate a captured session without allowing a settings replacement between them.
pub fn with_configured<T>(
    app: &AppHandle,
    service: &ServiceConfig,
    action: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let lifecycle = app.state::<Lifecycle>();
    // Swiph3l: UI callbacks must fail a concurrent transition instead of waiting
    // for a worker that may itself need the UI. The action cannot reenter services
    // transitions or wait for native UI work while this nonreentrant guard lives.
    let _transition = lifecycle
        .0
        .try_lock()
        .map_err(|_| "Service is changing. Try again.")?;
    if !configured_identity(&state::current(app), service) {
        return Err("Service is no longer configured.".into());
    }
    action()
}

pub(crate) fn reserved(app: &AppHandle, service_id: &str) -> bool {
    app.state::<Lifecycle>()
        .1
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .reserved(service_id)
}
pub(crate) fn load_status(app: &AppHandle, service: &ServiceConfig) -> &'static str {
    let live = app.get_webview(&label(&service.id)).is_some();
    let lifecycle = app.state::<Lifecycle>();
    let startup = lifecycle.1.lock().unwrap_or_else(|e| e.into_inner());
    let identity = SessionIdentity::from(service);
    if startup
        .creating
        .as_ref()
        .is_some_and(|ticket| ticket.identity == identity)
    {
        return "creating";
    }
    let document = startup
        .loads
        .get(&service.id)
        .filter(|load| load.ticket.identity == identity)
        .map(|load| &load.document);
    document_status(live, document)
}

fn document_status(live: bool, document: Option<&Document>) -> &'static str {
    match (live, document) {
        (_, Some(Document::CreationFailed)) => "creation failed",
        (false, _) => "no live view",
        (true, Some(Document::Loading)) => "document loading",
        (true, Some(Document::Finished)) => "document load finished",
        (true, None) => "unknown",
    }
}
#[cfg(windows)]
pub(crate) fn memory_state(
    app: &AppHandle,
    service: &ServiceConfig,
) -> Option<(LoadTicket, Option<bool>, bool)> {
    let lifecycle = app.state::<Lifecycle>();
    let startup = lifecycle.1.lock().unwrap_or_else(|e| e.into_inner());
    let load = startup.loads.get(&service.id)?;
    (startup.current(&load.ticket)
        && !startup.reserved(&service.id)
        && load.ticket.identity == SessionIdentity::from(service))
    .then(|| {
        (
            load.ticket.clone(),
            load.low_memory,
            load.activity.allows_low_memory(service.provider),
        )
    })
}

#[cfg(windows)]
pub(crate) fn record_memory(app: &AppHandle, ticket: &LoadTicket, actual: Option<bool>) -> bool {
    let lifecycle = app.state::<Lifecycle>();
    let mut startup = lifecycle.1.lock().unwrap_or_else(|e| e.into_inner());
    if !startup.current(ticket) {
        return false;
    }
    let Some(load) = startup.loads.get_mut(&ticket.identity.id) else {
        return false;
    };
    std::mem::replace(&mut load.low_memory, actual) != actual
}

pub fn show(app: &AppHandle) -> Result<(), String> {
    present_selected(app, true)
}
fn automatic_view(service: &ServiceConfig) -> bool {
    !service.web.load_on_demand
        && !matches!(
            service.provider,
            crate::providers::ProviderId::Spotify | crate::providers::ProviderId::Tiktok
        )
}
fn opens_selected_view(service: &ServiceConfig, explicit: bool) -> bool {
    use crate::providers::ProviderId;
    match service.provider {
        ProviderId::Spotify => explicit,
        ProviderId::Tiktok => service.web.tiktok_experimental && explicit,
        _ => true,
    }
}
pub(crate) fn reload_active(app: &AppHandle) -> Result<(), String> {
    // Native menu commands take their target from the current selection.
    let settings = state::current(app);
    let service = settings
        .active()
        .ok_or_else(|| crate::i18n::t(app, "errors.openService"))?;
    reload_session(app, &service.id, service.provider, &service.url)
}

fn active_reload_target(
    settings: &state::Settings,
    id: &str,
    provider: crate::providers::ProviderId,
    url: &str,
) -> bool {
    settings.active_service.as_deref() == Some(id)
        && requested_session(settings, id, provider, url).is_ok()
}

pub(crate) fn reload_session(
    app: &AppHandle,
    id: &str,
    provider: crate::providers::ProviderId,
    url: &str,
) -> Result<(), String> {
    let lifecycle = app.state::<Lifecycle>();
    let _transition = lifecycle.0.lock().unwrap_or_else(|e| e.into_inner());
    let settings = state::current(app);
    if !active_reload_target(&settings, id, provider, url) {
        return Ok(());
    }
    let Some(view) = app.get_webview(&label(id)) else {
        // Keep the validated selection through recovery. Calling activate
        // here would acquire the same non-reentrant transition lock again.
        supersede_notifications(app);
        return show_selection(app, settings, id);
    };
    if reserved(app, id) {
        return Ok(());
    }
    view.reload()
        .map_err(|_| crate::i18n::t(app, "errors.reload"))
}
pub(crate) fn present_selected(app: &AppHandle, focus: bool) -> Result<(), String> {
    present(app, focus, false)
}
fn present(app: &AppHandle, focus: bool, explicit: bool) -> Result<(), String> {
    let settings = state::current(app);
    let Some(service) = settings.active().cloned() else {
        // A skipped setup or an empty existing profile owns a normal workspace.
        crate::service_layout::request(app, "empty-workspace");
        let _ = app.emit_to("main", "services-changed", &settings);
        crate::unread::refresh(app);
        crate::connection::refresh(app);
        return Ok(());
    };
    let deferred = app
        .state::<Lifecycle>()
        .1
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .defer_presentation(&service);
    let session_label = label(&service.id);
    let local_landing =
        app.get_webview(&session_label).is_none() && !opens_selected_view(&service, explicit);
    let failed = !local_landing
        && !deferred
        && app.get_webview(&session_label).is_none()
        && create(app, &service).is_err();
    if failed {
        // Keep the shell usable, including on the very first selected view.
        // Hide the previous account before showing this account's failure.
        crate::connection::set_for(app, &service.id, crate::connection::Connection::Error);
    }
    for configured in &settings.services {
        if let Some(view) = app.get_webview(&label(&configured.id)) {
            if configured.id == service.id {
                if deferred {
                    continue;
                }
                view.show()
            } else {
                view.hide()
            }
            .map_err(|_| {
                // The selection was already committed. Keep the rail and tray
                // in sync even if a controller disappeared before presentation.
                let _ = app.emit_to("main", "services-changed", &settings);
                crate::unread::refresh(app);
                crate::connection::refresh(app);
                "Could not switch service."
            })?;
        }
    }
    crate::service_layout::request(app, "activation");
    crate::performance::request(app);
    crate::unread::sync_presentation(app);
    let _ = app.emit_to("main", "services-changed", &settings);
    crate::unread::refresh(app);
    crate::connection::refresh(app);
    // Keep an unavailable profile recoverable on startup. A user request must
    // reject after publication so the rail can retry a waiting second click.
    if failed && explicit {
        return Err("Could not switch service.".into());
    }
    // A cold WebView may finish after the user opened Settings or switched apps.
    if failed || deferred || !focus || (explicit && !crate::window::is_foreground(app)) {
        return Ok(());
    }
    if local_landing {
        if let Some(view) = app.get_webview("main") {
            view.set_focus()
                .map_err(|_| "Could not focus the workspace.")?;
        }
        return Ok(());
    }
    // Swiph3l: Switching services preserves provider unread; focus alone is never a read acknowledgement.
    active(app)
        .ok_or("Service unavailable.")?
        .set_focus()
        .map_err(|_| "Could not focus service.".into())
}
fn select_service(settings: &mut state::Settings, id: &str) -> Result<bool, String> {
    let service = settings
        .services
        .iter()
        .find(|s| s.id == id && s.enabled)
        .ok_or("Choose an enabled configured service.")?;
    let workspace_changed = settings.sidebar.reveal_workspace(id);
    if settings.active_service.as_deref() == Some(id) {
        return Ok(workspace_changed);
    }
    settings.active_service = Some(id.into());
    settings.server_url.clone_from(&service.url);
    Ok(true)
}

pub fn activate(app: &AppHandle, id: &str) -> Result<(), String> {
    supersede_notifications(app);
    let lifecycle = app.state::<Lifecycle>();
    let _transition = lifecycle.0.lock().unwrap_or_else(|e| e.into_inner());
    show_selection(app, state::current(app), id)
}

/// The test toast has no provider callback and can recreate Main on a worker.
/// Never turn its delayed restore into a fresh user selection.
#[cfg(windows)]
pub(crate) fn restore_test_service(
    app: &AppHandle,
    service: &ServiceConfig,
    click: &NotificationClick,
) -> Result<(), String> {
    let lifecycle = app.state::<Lifecycle>();
    let _transition = lifecycle.0.lock().unwrap_or_else(|e| e.into_inner());
    let settings = state::current(app);
    let active = settings.active_service.as_deref();
    if active == Some(service.id.as_str())
        || !configured_identity(&settings, service)
        || !click.permits_selection(&lifecycle, Instant::now(), active, &service.id)
    {
        return Ok(());
    }
    show_selection(app, settings, &service.id)
}

pub(crate) fn activate_from_shell(
    app: &AppHandle,
    id: &str,
    provider: crate::providers::ProviderId,
    url: &str,
) -> Result<(), String> {
    let lifecycle = app.state::<Lifecycle>();
    let _transition = lifecycle.0.lock().unwrap_or_else(|e| e.into_inner());
    let settings = state::current(app);
    // The blocking worker may start after a Settings save reused this ID.
    // Check the clicked session under the same lock as the selection write.
    let id = requested_session(&settings, id, provider, url)?;
    show_selection(app, settings, id)
}

pub(crate) fn open_spotify_track(
    app: &AppHandle,
    id: &str,
    track_url: Option<&str>,
    destination: crate::spotify_track::Destination,
) -> Result<(), String> {
    supersede_notifications(app);
    let lifecycle = app.state::<Lifecycle>();
    let _transition = lifecycle.0.lock().unwrap_or_else(|e| e.into_inner());
    let settings = state::current(app);
    if !crate::spotify_handoff::configured(&settings, id) || reserved(app, id) {
        return Err("unavailable".into());
    }
    let session = label(id);
    let source = match track_url {
        Some(raw) if raw.len() <= 4096 => url::Url::parse(raw.trim()).ok(),
        Some(_) => None,
        None => app.get_webview(&session).and_then(|view| view.url().ok()),
    };
    let target = source
        .and_then(|url| crate::spotify_track::target(&url, destination))
        .ok_or("invalidTrack")?;
    show_selection(app, settings, id)?;
    app.get_webview(&session)
        .ok_or("unavailable")?
        .navigate(target)
        .map_err(|_| "unavailable".into())
}

fn show_selection(app: &AppHandle, mut settings: state::Settings, id: &str) -> Result<(), String> {
    // Swiph3l: A second click still restores focus and can recreate a missing view.
    // The atomic settings file and autostart entry need no write for that click.
    let switched = settings.active_service.as_deref() != Some(id);
    let changed = select_service(&mut settings, id)?;
    let hide_badge = switched && settings.active().is_some_and(|s| s.web.hide_badge_on_open);
    if changed {
        state::persist_selection(app, settings)?;
    }
    present(app, true, true)?;
    if hide_badge && active(app).is_some() {
        crate::unread::hide_selected_badge(app, id);
    }
    Ok(())
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Activation {
    Busy,
    Stale,
    Activated,
}

impl Lifecycle {
    fn try_activation(
        &self,
        restore: impl FnOnce() -> Result<Activation, String>,
    ) -> Result<Activation, String> {
        let _transition = match self.0.try_lock() {
            Ok(guard) => guard,
            Err(std::sync::TryLockError::WouldBlock) => return Ok(Activation::Busy),
            Err(std::sync::TryLockError::Poisoned(_)) => return Err("Service unavailable.".into()),
        };
        restore()
    }
}

pub fn activate_configured(app: &AppHandle, service: &ServiceConfig) -> Result<(), String> {
    supersede_notifications(app);
    activate_existing(app, service, |_| true)
}

pub(crate) fn activate_existing(
    app: &AppHandle,
    service: &ServiceConfig,
    current: impl Fn(&state::Settings) -> bool,
) -> Result<(), String> {
    match try_activate_configured(app, service, current)? {
        Activation::Activated => Ok(()),
        Activation::Busy => Err("Service is changing. Try again.".into()),
        Activation::Stale => Err("Notification service is no longer configured.".into()),
    }
}

/// Never wait for a worker which may itself be waiting for this UI thread.
/// Only contention is retryable. Once focus or persistence begins, never replay it.
pub(crate) fn try_activate_configured(
    app: &AppHandle,
    service: &ServiceConfig,
    current: impl Fn(&state::Settings) -> bool,
) -> Result<Activation, String> {
    let lifecycle = app.state::<Lifecycle>();
    lifecycle.try_activation(|| {
        let settings = state::current(app);
        if !configured_identity(&settings, service) || !current(&settings) {
            return Ok(Activation::Stale);
        }
        let startup = lifecycle
            .1
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if startup.stopping
            || startup
                .creating
                .as_ref()
                .is_some_and(|ticket| ticket.identity.id == service.id)
        {
            return Err("Notification service is not ready.".into());
        }
        drop(startup);
        if app.get_webview(&label(&service.id)).is_none() {
            return Err("Notification session is no longer available.".into());
        }
        let window = app
            .get_window("main")
            .ok_or("Desktop window unavailable.")?;
        if !current(&settings) {
            return Ok(Activation::Stale);
        }
        crate::window::focus(&window).map_err(|_| "Could not restore Chat+.")?;
        if !current(&settings) {
            return Ok(Activation::Stale);
        }
        // The authoritative identity and existing view stay protected by the
        // transition lock. This path cannot create a WebView on the COM/UI thread.
        show_selection(app, settings, &service.id)?;
        Ok(Activation::Activated)
    })
}

fn reorder_configuration(settings: &mut state::Settings, ids: &[String]) -> Result<bool, String> {
    let enabled: Vec<_> = settings
        .services
        .iter()
        .filter(|service| service.enabled)
        .collect();
    let unique: std::collections::HashSet<_> = ids.iter().map(String::as_str).collect();
    if ids.len() != enabled.len()
        || unique.len() != ids.len()
        || enabled
            .iter()
            .any(|service| !unique.contains(service.id.as_str()))
    {
        return Err("Services changed. Try ordering them again.".into());
    }
    if enabled
        .iter()
        .zip(ids)
        .all(|(service, id)| service.id == *id)
    {
        return Ok(false);
    }
    let reordered: Vec<ServiceConfig> = ids
        .iter()
        .map(|id| (**enabled.iter().find(|service| service.id == *id).unwrap()).clone())
        .collect();
    // Disabled services retain their full-list slots; the rail orders enabled entries only.
    let mut reordered = reordered.into_iter();
    for service in settings
        .services
        .iter_mut()
        .filter(|service| service.enabled)
    {
        *service = reordered.next().unwrap();
    }
    Ok(true)
}

pub fn reorder(app: &AppHandle, ids: &[String]) -> Result<state::Settings, String> {
    let lifecycle = app.state::<Lifecycle>();
    let _transition = lifecycle
        .0
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    // Apply only order to the authoritative state, preserving current preferences and session IDs.
    let mut settings = state::current(app);
    if reorder_configuration(&mut settings, ids)? {
        state::persist(app, settings)?;
    }
    // Persistence broadcasts Settings and rail snapshots without recreating/focusing provider views.
    Ok(state::current(app))
}
pub fn save_sidebar(
    app: &AppHandle,
    expected: crate::sidebar::Sidebar,
    sidebar: crate::sidebar::Sidebar,
) -> Result<state::Settings, String> {
    let lifecycle = app.state::<Lifecycle>();
    let _transition = lifecycle.0.lock().unwrap_or_else(|e| e.into_inner());
    let mut settings = state::current(app);
    if settings.sidebar != expected {
        return Err("Sidebar preferences changed.".into());
    }
    sidebar.validate(&settings.services)?;
    settings.sidebar = sidebar;
    state::persist(app, settings)?;
    Ok(state::current(app))
}

fn retain_live_preferences(settings: &mut state::Settings, old: &state::Settings) {
    // A delayed Settings save cannot undo a more recent switch. Normalization
    // will choose a fallback if the draft removes or disables that service.
    if old.active_service.is_some() {
        settings.active_service.clone_from(&old.active_service);
    }
    settings.sidebar.clone_from(&old.sidebar);
    settings
        .notification_policy
        .clone_from(&old.notification_policy);
}

pub fn save_preferences(app: &AppHandle, mut settings: state::Settings) -> Result<(), String> {
    let lifecycle = app.state::<Lifecycle>();
    let _transition = lifecycle.0.lock().unwrap_or_else(|e| e.into_inner());
    // Swiph3l: Persist and reconcile under one lock so removal cannot race service activation or mute.
    let old = state::current(app);
    retain_live_preferences(&mut settings, &old);
    state::persist(app, settings)?;
    reconcile_current(app, &old).map_err(|error| {
        if error.starts_with("Settings saved.") {
            error
        } else {
            format!("Settings saved. Restart to apply service changes. {error}")
        }
    })
}

pub fn restore_configuration(
    app: &AppHandle,
    text: &str,
    expected: &serde_json::Value,
) -> Result<(), String> {
    let lifecycle = app.state::<Lifecycle>();
    let _guard = lifecycle.0.lock().unwrap_or_else(|e| e.into_inner());
    let old = state::current(app);
    let restored = crate::config_backup::restore(text, expected, &old)?;
    state::persist(app, restored)?;
    reconcile_current(app, &old)
        .map_err(|_| "Settings saved. Restart to apply service changes.".into())
}

pub fn complete_onboarding(app: &AppHandle) -> Result<state::Settings, String> {
    let lifecycle = app.state::<Lifecycle>();
    let _transition = lifecycle.0.lock().unwrap_or_else(|e| e.into_inner());
    let mut settings = state::current(app);
    if !settings.onboarding_completed {
        settings.onboarding_completed = true;
        state::persist(app, settings)?;
    }
    Ok(state::current(app))
}

pub fn change_notification_policy(
    app: &AppHandle,
    change: crate::notification_center::PolicyChange,
) -> Result<crate::notification_center::Policy, String> {
    let lifecycle = app.state::<Lifecycle>();
    let _transition = lifecycle.0.lock().unwrap_or_else(|e| e.into_inner());
    let mut settings = state::current(app);
    crate::notification_center::apply_change(
        &mut settings,
        change,
        crate::notification_center::now_ms(),
    )?;
    let policy = settings.notification_policy.clone();
    state::persist(app, settings)?;
    Ok(policy)
}

pub(crate) fn update_notification_config(
    settings: &mut state::Settings,
    id: &str,
    enabled: bool,
) -> Result<(), String> {
    let service = settings
        .services
        .iter_mut()
        .find(|service| service.id == id && service.enabled)
        .ok_or("Choose an enabled configured service.")?;
    if !service.supports_notifications() {
        return Err("Desktop notifications are not supported for this provider.".into());
    }
    service.notifications = enabled;
    Ok(())
}
pub fn set_theme(app: &AppHandle, theme: state::Theme) -> Result<(), String> {
    let lifecycle = app.state::<Lifecycle>();
    let _guard = lifecycle
        .0
        .try_lock()
        .map_err(|_| "Service is changing. Try again.")?;
    let mut settings = state::current(app);
    settings.theme = theme;
    state::persist(app, settings)
}

pub fn change_zoom(app: &AppHandle, step: i16) -> Result<(), String> {
    let lifecycle = app.state::<Lifecycle>();
    // Accelerators can run on the native UI thread during a service transition.
    let _guard = lifecycle
        .0
        .try_lock()
        .map_err(|_| "Service is changing. Try again.")?;
    let mut settings = state::current(app);
    let id = settings
        .active_service
        .clone()
        .ok_or("Open a service first.")?;
    let service = settings
        .services
        .iter_mut()
        .find(|s| s.id == id && s.enabled)
        .ok_or("Open a service first.")?;
    let view = app.get_webview(&label(&id)).ok_or("Service unavailable.")?;
    let old = service.web.zoom_percent;
    let next = if step == 0 {
        100
    } else {
        (old as i16 + step).clamp(50, 300) as u16
    };
    if old == next {
        return Ok(());
    }
    service.web.zoom_percent = next;
    view.set_zoom(f64::from(next) / 100.)
        .map_err(|_| "Could not change zoom.")?;
    if let Err(error) = state::persist(app, settings) {
        let _ = view.set_zoom(f64::from(old) / 100.);
        return Err(error);
    }
    Ok(())
}

pub fn set_notifications(app: &AppHandle, id: &str, enabled: bool) -> Result<(), String> {
    let lifecycle = app.state::<Lifecycle>();
    let _transition = lifecycle.0.lock().unwrap_or_else(|e| e.into_inner());
    // Swiph3l: Read under the transition lock so a stale menu cannot resurrect a removed service.
    let mut settings = state::current(app);
    update_notification_config(&mut settings, id, enabled)?;
    state::persist(app, settings)
}

fn remove_configuration(settings: &mut state::Settings, id: &str) -> Result<(), String> {
    let index = settings
        .services
        .iter()
        .position(|service| service.id == id)
        .ok_or("Service is no longer configured.")?;
    settings.services.remove(index);
    // Swiph3l: Mark the schema migrated before removing the last service or legacy settings recreate it.
    settings.service_schema = 1;
    settings.migrate_services()?;
    Ok(())
}

#[cfg(test)]
mod removal_tests {
    #[test]
    fn a_failed_current_creation_is_distinct_from_an_unopened_profile() {
        assert_eq!(
            super::document_status(false, Some(&super::Document::CreationFailed)),
            "creation failed"
        );
        assert_eq!(super::document_status(false, None), "no live view");
        assert_eq!(
            super::document_status(false, Some(&super::Document::Finished)),
            "no live view"
        );
    }

    use super::*;
    use crate::providers::ProviderId;

    #[test]
    fn spotify_preserves_valid_webkit_languages() {
        for locale in ["C.UTF-8", "C.utf8", "POSIX.UTF-8"] {
            assert!(webkit_exposes_posix_tag(locale));
        }
        for locale in ["C", "POSIX", "pl_PL.UTF-8", "en_US", "zh_TW.Big5"] {
            assert!(!webkit_exposes_posix_tag(locale));
        }
    }

    #[test]
    fn busy_toast_cannot_override_a_manual_round_trip_or_reselection() {
        let lifecycle = Lifecycle::default();
        let now = Instant::now();
        for choices in [&["B", "A"][..], &["A"][..]] {
            let mut click = lifecycle.begin_click(now);
            click.selected = Some("A".into());
            let selected = std::cell::Cell::new("A");
            let attempt = || {
                lifecycle.try_activation(|| {
                    if !click.permits_selection(&lifecycle, now, Some(selected.get()), "C") {
                        return Ok(Activation::Stale);
                    }
                    selected.set("C");
                    Ok(Activation::Activated)
                })
            };
            let transition = lifecycle.0.lock().unwrap();
            assert_eq!(attempt(), Ok(Activation::Busy));
            for &choice in choices {
                lifecycle.next_selection();
                assert!(
                    !click.valid_at(&lifecycle, now),
                    "cancel before the worker gets the lock"
                );
                selected.set(choice);
            }
            drop(transition);
            assert_eq!(attempt(), Ok(Activation::Stale));
            assert_eq!(selected.get(), "A");
        }
    }

    #[test]
    fn test_toast_opening_main_does_not_acquire_a_fresh_selection() {
        let lifecycle = Lifecycle::default();
        let now = Instant::now();
        let mut click = lifecycle.begin_click(now);
        click.selected = Some("first".into());
        let settings = settings();
        let target = &settings.services[1];
        let can_select = |at| {
            click.permits_selection(
                &lifecycle,
                at,
                settings.active_service.as_deref(),
                &target.id,
            )
        };
        assert!(can_select(now));
        assert!(!can_select(now + Duration::from_secs(1)));
        let busy = lifecycle.0.lock().unwrap();
        lifecycle.next_selection();
        drop(busy);
        let _worker = lifecycle.0.lock().unwrap();
        assert!(!can_select(now + Duration::from_millis(50)));
    }

    #[test]
    fn newer_click_cancels_pending_focus_even_when_no_route_is_retained() {
        let lifecycle = Lifecycle::default();
        let now = Instant::now();
        let pending = lifecycle.begin_click(now);
        let no_context = lifecycle.begin_click(now);
        // The new tap cannot obtain a COM token or a WebKit route. No replacement
        // focus is scheduled, yet the previous callback must already be inert.
        assert!(no_context.valid_at(&lifecycle, now));
        assert!(!pending.valid_at(&lifecycle, now));
        let later = lifecycle.begin_click(now);
        assert!(later.valid_at(&lifecycle, now));
        assert!(!no_context.valid_at(&lifecycle, now));
    }

    #[test]
    fn dispatch_renderer_and_busy_retries_share_the_original_click_deadline() {
        let lifecycle = Lifecycle::default();
        let now = Instant::now();
        let click = lifecycle.begin_click(now);
        let fence = click.renderer_deadline();
        assert_eq!(fence.duration_since(now), Duration::from_millis(500));
        assert!(click.valid_at(&lifecycle, fence));
        let retry = click.clone();
        assert!(retry.valid_at(&lifecycle, fence + Duration::from_millis(249)));
        assert!(!retry.valid_at(&lifecycle, fence + Duration::from_millis(250)));
        assert!(!click.valid_at(&lifecycle, now + Duration::from_millis(1600)));
        assert!(lifecycle
            .begin_click(now + Duration::from_secs(2))
            .valid_at(&lifecycle, now + Duration::from_secs(2)));
    }

    #[test]
    fn notification_contention_can_retry_only_before_the_first_side_effect() {
        let lifecycle = Lifecycle::default();
        let mut calls = 0;
        let mut restore = || {
            assert!(
                lifecycle.0.try_lock().is_err(),
                "identity check and focus share one lock"
            );
            calls += 1;
            Ok(Activation::Activated)
        };
        let busy = lifecycle.0.lock().unwrap();
        assert_eq!(lifecycle.try_activation(&mut restore), Ok(Activation::Busy));
        drop(busy);
        assert_eq!(
            lifecycle.try_activation(&mut restore),
            Ok(Activation::Activated)
        );
        assert_eq!(calls, 1);
        assert_eq!(
            lifecycle.try_activation(|| Ok(Activation::Stale)),
            Ok(Activation::Stale)
        );
        assert!(lifecycle
            .try_activation(|| Err("focus failed".into()))
            .is_err());
    }

    #[test]
    fn optional_media_only_loads_its_explicitly_enabled_embedded_surface() {
        let mut settings = settings();
        let spotify = &mut settings.services[0];
        spotify.provider = ProviderId::Spotify;
        assert!(opens_selected_view(spotify, true));
        assert!(!automatic_view(spotify));
        assert!(!opens_selected_view(spotify, false));
        let tiktok = &mut settings.services[1];
        tiktok.provider = ProviderId::Tiktok;
        assert!(!opens_selected_view(tiktok, true));
        tiktok.web.tiktok_experimental = true;
        assert!(!opens_selected_view(tiktok, false));
        assert!(opens_selected_view(tiktok, true));
        assert!(Startup::default().next(&settings, |_| false).is_none());
    }

    #[test]
    fn provider_observers_are_limited_to_the_enabled_capability_and_configured_origin() {
        let mut service = settings().services.remove(0);
        service.provider = ProviderId::Mattermost;
        service.url = "https://team.example:8443/work/".into();
        let script = provider_observations(&service).unwrap();
        assert!(script.starts_with(
            "if (window.top === window && location.origin === \"https://team.example:8443\") {"
        ));
        assert!(script.contains("window.__chatplusProvider = \"mattermost\";"));
        service.provider = ProviderId::Slack;
        service.url = "https://team.slack.com/".into();
        let script = provider_observations(&service).unwrap();
        assert!(script.starts_with(
            "if (window.top === window && location.origin === \"https://app.slack.com\") {"
        ));
        service.provider = ProviderId::Tiktok;
        assert!(provider_observations(&service).is_none());
    }

    #[test]
    fn only_a_changed_enabled_selection_needs_persistence() {
        let mut settings = settings();
        assert!(!select_service(&mut settings, "first").unwrap());
        assert!(select_service(&mut settings, "second").unwrap());
        assert!(!select_service(&mut settings, "second").unwrap());
        settings.services[0].enabled = false;
        assert!(select_service(&mut settings, "first").is_err());
        assert!(select_service(&mut settings, "unknown").is_err());
        assert_eq!(settings.active_service.as_deref(), Some("second"));
    }

    #[test]
    fn selection_preserves_the_normalized_profile_and_reveals_the_target_workspace() {
        let mut settings = settings();
        settings.services[1].url = "https://other.example/chat/".into();
        settings.sidebar = serde_json::from_value(serde_json::json!({
            "expanded":true,"width":240,"unreadOnly":false,"workspace":"Office",
            "collapsed":[],"shortcut":"primary-shift-k",
            "entries":{
                "first":{"workspace":"Office","group":"","icon":"","pinned":true},
                "second":{"workspace":"Home","group":"","icon":"","pinned":false}
            }
        }))
        .unwrap();
        settings.autostart = true;
        settings.migrate_services().unwrap();
        let original = serde_json::to_value(&settings).unwrap();
        let mut expected = original.clone();
        expected["activeService"] = "second".into();
        expected["serverUrl"] = "https://other.example/chat/".into();
        expected["sidebar"]["workspace"] = "Home".into();
        for _ in 0..25 {
            assert!(select_service(&mut settings, "second").unwrap());
            assert_eq!(serde_json::to_value(&settings).unwrap(), expected);
            assert!(!select_service(&mut settings, "second").unwrap());
            assert!(select_service(&mut settings, "first").unwrap());
            assert_eq!(serde_json::to_value(&settings).unwrap(), original);
        }
    }
    #[test]
    fn a_delayed_preference_save_keeps_a_newer_selection_unless_disabled() {
        let mut live = settings();
        let mut draft = live.clone();
        draft.services[1].url = "https://new.example/chat/".into();
        draft.theme = state::Theme::Dark;
        select_service(&mut live, "second").unwrap();
        retain_live_preferences(&mut draft, &live);
        draft.migrate_services().unwrap();
        assert_eq!(draft.active_service.as_deref(), Some("second"));
        assert_eq!(draft.server_url, "https://new.example/chat/");
        assert!(matches!(draft.theme, state::Theme::Dark));
        draft.services[1].enabled = false;
        retain_live_preferences(&mut draft, &live);
        draft.migrate_services().unwrap();
        assert_eq!(draft.active_service.as_deref(), Some("first"));
    }

    #[test]
    fn disabling_a_workspace_reveals_the_fallback_and_preserves_organization() {
        let mut live = settings();
        live.sidebar = serde_json::from_value(serde_json::json!({
            "expanded":true,"width":240,"unreadOnly":false,"workspace":"Work",
            "collapsed":[],"shortcut":"primary-k",
            "entries":{
                "first":{"workspace":"Work","group":"","icon":"","pinned":false},
                "second":{"workspace":"Home","group":"","icon":"","pinned":false}
            }
        }))
        .unwrap();
        let mut draft = live.clone();
        select_service(&mut live, "second").unwrap();
        draft.services[1].enabled = false;
        retain_live_preferences(&mut draft, &live);
        draft.migrate_services().unwrap();
        assert_eq!(draft.active_service.as_deref(), Some("first"));
        let sidebar = serde_json::to_value(&draft.sidebar).unwrap();
        assert_eq!(sidebar["workspace"], "Work");
        assert_eq!(sidebar["entries"]["second"]["workspace"], "Home");
        let mut restarted: state::Settings =
            serde_json::from_value(serde_json::to_value(&draft).unwrap()).unwrap();
        restarted.migrate_services().unwrap();
        assert_eq!(restarted.sidebar, draft.sidebar);

        // A user can also filter the rail without changing their active account.
        let mut filtered = settings();
        filtered.sidebar = live.sidebar;
        filtered.migrate_services().unwrap();
        assert_eq!(
            serde_json::to_value(&filtered.sidebar).unwrap()["workspace"],
            "Home"
        );
        filtered.services[1].enabled = false;
        filtered.migrate_services().unwrap();
        assert_eq!(
            serde_json::to_value(&filtered.sidebar).unwrap()["workspace"],
            ""
        );
    }

    #[test]
    fn shell_activation_rejects_replaced_or_disabled_sessions_but_accepts_renames() {
        let mut live = settings();
        let captured = live.services[1].clone();
        let requested = |settings: &state::Settings| {
            requested_session(settings, &captured.id, captured.provider, &captured.url)
        };
        live.services[1].url = "https://replacement.example/chat/".into();
        live.migrate_services().unwrap();
        assert!(requested(&live).is_err());
        live.services[1].url.clone_from(&captured.url);
        live.services[1].provider = ProviderId::SynologyChat;
        assert!(requested(&live).is_err());
        live.services[1].provider = captured.provider;
        live.services[1].enabled = false;
        assert!(requested(&live).is_err());
        live.services[1].enabled = true;
        live.services[1].name = "Renamed account".into();
        live.services.swap(0, 1);
        let id = requested(&live).unwrap();
        assert!(select_service(&mut live, id).unwrap());
        assert_eq!(live.active_service.as_deref(), Some("second"));
        live.services.remove(0);
        assert!(requested(&live).is_err());
    }

    #[test]
    fn a_delayed_reload_cannot_reopen_a_service_after_switching_away() {
        let mut live = settings();
        let captured = live.active().unwrap().clone();
        assert!(select_service(&mut live, "second").unwrap());
        assert!(configured_identity(&live, &captured));
        assert!(!active_reload_target(
            &live,
            &captured.id,
            captured.provider,
            &captured.url
        ));
    }

    #[test]
    fn reload_accepts_renames_and_reordering_but_rejects_replaced_or_disabled_accounts() {
        let mut live = settings();
        let captured = live.active().unwrap().clone();
        let allowed = |live: &state::Settings| {
            active_reload_target(live, &captured.id, captured.provider, &captured.url)
        };
        live.services[0].name = "Renamed account".into();
        live.services.swap(0, 1);
        assert!(allowed(&live));
        live.services[1].url = "https://replacement.example/chat/".into();
        assert!(!allowed(&live));
        live.services[1].url.clone_from(&captured.url);
        live.services[1].provider = ProviderId::SynologyChat;
        assert!(!allowed(&live));
        live.services[1].provider = captured.provider;
        live.services[1].enabled = false;
        assert!(!allowed(&live));
        live.services.remove(1);
        assert!(!allowed(&live));
    }

    fn settings() -> state::Settings {
        let mut settings = state::Settings {
            service_schema: 1,
            active_service: Some("first".into()),
            services: ["first", "second"]
                .into_iter()
                .map(|id| ServiceConfig {
                    id: id.into(),
                    provider: ProviderId::SynologyChatplus,
                    name: id.into(),
                    url: "https://example.com/chat/".into(),
                    enabled: true,
                    notifications: true,
                    notification_color: crate::providers::NotificationColor::Auto,
                    discord_indicator: Default::default(),
                    web: Default::default(),
                })
                .collect(),
            ..Default::default()
        };
        settings.migrate_services().unwrap();
        settings
    }

    #[test]
    fn captured_session_rejects_replacement_but_accepts_presentation_changes() {
        let original = settings();
        let captured = original.services[0].clone();
        assert!(configured_identity(&original, &captured));

        let mut presentation = original.clone();
        presentation.services[0].name = "Renamed account".into();
        presentation.services[0].notifications = false;
        presentation.active_service = Some(original.services[1].id.clone());
        assert!(configured_identity(&presentation, &captured));

        let mut replacement = original.clone();
        replacement.services[0].url = "https://replacement.example/".into();
        assert!(!configured_identity(&replacement, &captured));
        replacement = original.clone();
        replacement.services[0].provider = ProviderId::Discord;
        assert!(!configured_identity(&replacement, &captured));
        replacement = original.clone();
        replacement.services[0].enabled = false;
        assert!(!configured_identity(&replacement, &captured));
        replacement.services.remove(0);
        assert!(!configured_identity(&replacement, &captured));
    }

    #[cfg(windows)]
    #[test]
    fn lowering_memory_requires_quiet_audio_and_completion_of_every_download() {
        use crate::providers::ProviderId::{Discord, Spotify};
        let mut activity = Activity::default();
        assert!(!activity.allows_low_memory(Spotify));
        assert!(!activity.allows_low_memory(Discord));
        activity.audio_quiet = true;
        assert!(activity.allows_low_memory(Discord));
        assert!(!activity.allows_low_memory(Spotify));
        activity.transfers = 2;
        assert!(!activity.allows_low_memory(Discord));
        activity.transfers -= 1;
        assert!(!activity.allows_low_memory(Discord));
        activity.audio_quiet = false;
        activity.transfers -= 1;
        assert!(!activity.allows_low_memory(Discord));
        activity.audio_quiet = true;
        assert!(activity.allows_low_memory(Discord));
    }

    #[test]
    fn smart_startup_promotes_critical_entries_stably_and_leaves_explicit_on_demand_dormant() {
        let mut settings = settings();
        let first = settings.services[0].id.clone();
        settings.desktop_notifications = true;
        settings.services[0].notifications = false;
        let mut must_start = settings.services[0].clone();
        must_start.id = "always".into();
        must_start.web.background_policy = crate::performance::BackgroundPolicy::AlwaysActive;
        settings.services.push(must_start.clone());
        let mut startup = Startup::default();
        let selected = startup.register(&settings.services[1], Instant::now());
        assert_eq!(
            startup.remaining(&selected, &settings, selected.started),
            CRITICAL_STARTUP_LOAD_LIMIT
        );
        assert_eq!(startup.next(&settings, |_| false).unwrap().id, "always");
        settings.services.last_mut().unwrap().web.load_on_demand = true;
        settings.performance.smart_startup = false;
        let mut startup = Startup::default();
        assert_eq!(startup.next(&settings, |_| false).unwrap().id, first);
        assert_eq!(startup.next(&settings, |_| false).unwrap().id, "second");
        assert!(startup.next(&settings, |_| false).is_none());
    }

    #[test]
    fn startup_keeps_selected_session_and_starts_remaining_enabled_accounts_in_rail_order() {
        let mut settings = settings();
        let mut disabled = settings.services[0].clone();
        disabled.id = "disabled".into();
        disabled.enabled = false;
        let mut last = settings.services[0].clone();
        last.id = "same-provider-other-account".into();
        settings.services.insert(1, disabled);
        settings.services.push(last);
        settings.active_service = Some("second".into());
        let unchanged = serde_json::to_value(&settings).unwrap();
        let mut startup = Startup::default();
        assert!(startup.begin());
        assert!(
            !startup.begin(),
            "reconciliation must not spawn another worker"
        );
        let mut existing = std::collections::HashSet::from(["second".to_string()]);
        let first = startup.next(&settings, |id| existing.contains(id)).unwrap();
        assert_eq!(first.id, "first");
        existing.insert(first.id.clone());
        let last = startup.next(&settings, |id| existing.contains(id)).unwrap();
        assert_eq!(last.id, "same-provider-other-account");
        assert_ne!(
            first.profile_directory(std::path::Path::new("profiles")),
            last.profile_directory(std::path::Path::new("profiles"))
        );
        existing.insert(last.id);
        assert!(startup
            .next(&settings, |id| existing.contains(id))
            .is_none());
        assert_eq!(serde_json::to_value(&settings).unwrap(), unchanged);
    }

    #[test]
    fn startup_waits_for_document_completion_with_a_minimum_gap_and_offline_deadline() {
        let settings = settings();
        let now = Instant::now();
        let mut startup = Startup::default();
        let ticket = startup.register(&settings.services[0], now);
        assert_eq!(
            startup.remaining(&ticket, &settings, now),
            STARTUP_LOAD_LIMIT
        );
        assert_eq!(
            startup.remaining(&ticket, &settings, now + STARTUP_GAP),
            STARTUP_LOAD_LIMIT - STARTUP_GAP
        );
        assert!(startup.loaded(&ticket, true));
        assert_eq!(startup.remaining(&ticket, &settings, now), STARTUP_GAP);
        assert_eq!(
            startup.remaining(&ticket, &settings, now + STARTUP_GAP),
            Duration::ZERO
        );
        assert!(startup.loaded(&ticket, false));
        assert_eq!(
            startup.remaining(&ticket, &settings, now + STARTUP_LOAD_LIMIT),
            Duration::ZERO
        );
    }

    #[test]
    fn on_demand_startup_keeps_the_account_selectable_and_legacy_defaults_eager() {
        let mut settings = settings();
        settings.services[1].web.load_on_demand = true;
        let mut startup = Startup::default();
        assert_eq!(startup.next(&settings, |_| false).unwrap().id, "first");
        assert!(startup.next(&settings, |_| false).is_none());
        assert!(select_service(&mut settings, "second").unwrap());
    }

    #[test]
    fn startup_rechecks_removed_disabled_reconfigured_and_manually_opened_services() {
        let mut settings = settings();
        let now = Instant::now();
        let mut startup = Startup::default();
        assert!(startup.begin());
        let first = startup.next(&settings, |_| false).unwrap();
        let ticket = startup.register(&first, now);
        settings.services[0].enabled = false;
        assert_eq!(startup.remaining(&ticket, &settings, now), Duration::ZERO);
        settings.services[0].enabled = true;
        settings.services[0].url = "https://changed.example/chat/".into();
        assert_eq!(startup.remaining(&ticket, &settings, now), Duration::ZERO);
        let replacement = startup.next(&settings, |_| false).unwrap();
        assert_eq!(replacement.url, "https://changed.example/chat/");
        let replacement_ticket = startup.register(&replacement, now);
        assert!(
            !startup.loaded(&ticket, true),
            "old view completion cannot release a replacement"
        );
        assert_eq!(
            startup.remaining(&replacement_ticket, &settings, now),
            STARTUP_LOAD_LIMIT
        );
        settings.services.remove(0);
        assert!(
            startup.next(&settings, |id| id == "second").is_none(),
            "a manually opened account must not be recreated"
        );
        assert_eq!(
            settings.active_service.as_deref(),
            Some("first"),
            "queue policy must not change selection"
        );
    }

    #[test]
    fn late_callbacks_from_failed_creation_cannot_revive_it_or_fail_its_replacement() {
        let settings = settings();
        let now = Instant::now();
        let service = &settings.services[0];
        let mut startup = Startup::default();
        let failed = startup.register(service, now);
        startup.creation_failed(&failed);
        assert!(!startup.current(&failed));
        assert!(!startup.loaded(&failed, true));
        assert_eq!(startup.remaining(&failed, &settings, now), STARTUP_GAP);
        let replacement = startup.register(service, now);
        startup.creation_failed(&failed);
        assert!(startup.current(&replacement));
        assert!(startup.loaded(&replacement, true));
    }

    #[test]
    fn a_failed_start_is_not_retried_in_a_hot_loop_but_a_later_reconciliation_can_retry() {
        let settings = settings();
        let mut startup = Startup::default();
        assert!(startup.begin());
        assert_eq!(startup.next(&settings, |_| false).unwrap().id, "first");
        assert_eq!(startup.next(&settings, |_| false).unwrap().id, "second");
        assert!(startup.next(&settings, |_| false).is_none());
        startup.running = false;
        assert!(startup.begin());
        assert_eq!(startup.next(&settings, |_| false).unwrap().id, "first");
    }

    #[test]
    fn retired_sessions_release_load_records_and_reject_late_callbacks() {
        let settings = settings();
        let mut startup = Startup::default();
        let retained = startup.register(&settings.services[1], Instant::now());
        for serial in 0..1_000 {
            let mut service = settings.services[0].clone();
            service.id = format!("temporary-{serial}");
            let ticket = startup.register(&service, Instant::now());
            startup.retire(&service.id);
            assert!(!startup.loaded(&ticket, true));
            assert!(!startup.owns(&ticket));
            assert_eq!(startup.loads.len(), 1);
        }
        assert!(startup.current(&retained));
        assert!(startup.loaded(&retained, true));
    }

    #[test]
    fn retiring_an_inflight_session_preserves_its_reservation_until_release() {
        let settings = settings();
        let mut startup = Startup::default();
        let service = &settings.services[0];
        let old = startup.register(service, Instant::now());
        startup.creating = Some(old.clone());
        assert!(startup.defer_presentation(service));

        startup.retire(&service.id);
        assert!(startup.presentation.is_none());
        assert!(!startup.current(&old));
        assert!(startup.reserved(&service.id));
        assert_eq!(
            startup.remaining(&old, &settings, Instant::now()),
            Duration::ZERO
        );
        startup.release(&old);
        assert!(!startup.reserved(&service.id));

        let replacement = startup.register(service, Instant::now());
        startup.creating = Some(replacement.clone());
        startup.release(&old);
        assert!(startup.reserved(&service.id));
        assert!(!startup.loaded(&old, true));
        assert!(startup.current(&replacement));
        assert!(replacement.generation > old.generation);
    }

    #[test]
    fn activation_during_creation_is_deferred_and_old_completion_cannot_release_or_close_replacement(
    ) {
        let mut settings = settings();
        let now = Instant::now();
        let mut startup = Startup::default();
        let old = startup.register(&settings.services[0], now);
        startup.creating = Some(old.clone());
        assert!(
            startup.reserved("first"),
            "layout must leave the in-progress view offscreen"
        );
        assert!(!startup.reserved("second"));
        assert!(startup.defer_presentation(&settings.services[0]));
        settings.services[0].url = "https://replacement.example/chat/".into();
        assert!(
            startup.defer_presentation(&settings.services[0]),
            "same-label replacement waits until old creation is disposed"
        );
        assert!(
            startup.presentation.as_ref() == Some(&SessionIdentity::from(&settings.services[0]))
        );
        assert!(
            startup.reserved("first"),
            "deferred selection/reconfiguration must not expose the view before hide"
        );
        let replacement = startup.register(&settings.services[0], now);
        startup.creating = Some(replacement.clone());
        startup.release(&old);
        assert!(startup
            .creating
            .as_ref()
            .is_some_and(|ticket| ticket.generation == replacement.generation));
        assert!(!startup.owns(&old));
        assert!(startup.current(&replacement));
        assert!(!startup.defer_presentation(&settings.services[1]));
        startup.release(&replacement);
        assert!(
            !startup.reserved("first"),
            "only current completion may rejoin layout"
        );
    }

    #[test]
    fn shutdown_wakes_the_worker_without_waiting_on_the_ui_transition_and_is_terminal() {
        use std::sync::{mpsc, Arc};
        let lifecycle = Arc::new(Lifecycle::default());
        let _transition = lifecycle.0.lock().unwrap();
        let (ready_tx, ready_rx) = mpsc::channel();
        let (done_tx, done_rx) = mpsc::channel();
        let worker_lifecycle = lifecycle.clone();
        let worker = std::thread::spawn(move || {
            let mut startup = worker_lifecycle.1.lock().unwrap();
            ready_tx.send(()).unwrap();
            while !startup.stopping {
                startup = worker_lifecycle.2.wait(startup).unwrap();
            }
            assert!(!startup.begin());
            assert!(startup.next(&settings(), |_| false).is_none());
            done_tx.send(()).unwrap();
        });
        ready_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        lifecycle.stop();
        done_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        worker.join().unwrap();
    }

    #[test]
    fn first_service_and_add_another_wait_for_continue_while_skip_opens_an_empty_workspace() {
        use std::cell::RefCell;
        let events = RefCell::new(Vec::new());
        let reconcile = |settings: &state::Settings, main_exists| {
            reconcile_workspace(
                settings,
                main_exists,
                || {
                    events.borrow_mut().push("open-main");
                    Ok(())
                },
                || {
                    events.borrow_mut().push("show-services");
                    Ok(())
                },
            )
            .unwrap();
        };
        let mut onboarding = state::Settings::default();
        for service in settings().services {
            onboarding.services.push(service);
            onboarding.migrate_services().unwrap();
            reconcile(&onboarding, false);
            assert!(
                events.borrow().is_empty(),
                "saving a service must leave Add another/Continue visible"
            );
        }
        onboarding.onboarding_completed = true;
        reconcile(&onboarding, false);
        assert_eq!(*events.borrow(), ["open-main", "show-services"]);
        events.borrow_mut().clear();
        onboarding.services.clear();
        onboarding.migrate_services().unwrap();
        reconcile(&onboarding, false);
        assert_eq!(
            *events.borrow(),
            ["open-main", "show-services"],
            "Skip must open the workspace without a provider"
        );
        events.borrow_mut().clear();
        reconcile(&onboarding, true);
        assert_eq!(
            *events.borrow(),
            ["show-services"],
            "existing Main is never recreated by settings saves"
        );
    }
    #[test]
    fn removal_reselects_active_preserves_other_profile_and_survives_restart() {
        let mut settings = settings();
        let profile = settings.services[1].profile_directory(std::path::Path::new("profiles"));
        remove_configuration(&mut settings, "first").unwrap();
        assert_eq!(settings.active_service.as_deref(), Some("second"));
        assert_eq!(settings.services.len(), 1);
        assert_eq!(
            settings.services[0].profile_directory(std::path::Path::new("profiles")),
            profile
        );
        let mut restarted: state::Settings =
            serde_json::from_slice(&serde_json::to_vec(&settings).unwrap()).unwrap();
        restarted.migrate_services().unwrap();
        assert_eq!(restarted.services.len(), 1);
        assert_eq!(restarted.services[0].id, "second");
        assert!(remove_configuration(&mut restarted, "first").is_err());
    }
    #[test]
    fn last_service_removal_never_recreates_legacy_configuration() {
        let mut settings = settings();
        remove_configuration(&mut settings, "second").unwrap();
        assert_eq!(settings.active_service.as_deref(), Some("first"));
        settings.service_schema = 0;
        remove_configuration(&mut settings, "first").unwrap();
        assert!(settings.services.is_empty());
        assert!(settings.active_service.is_none());
        assert!(settings.server_url.is_empty());
        assert_eq!(settings.service_schema, 1);
        settings.migrate_services().unwrap();
        assert!(settings.services.is_empty());
    }

    #[test]
    fn mattermost_removal_keeps_the_other_account_and_unrelated_preferences() {
        let mut settings = settings();
        for service in &mut settings.services {
            service.provider = ProviderId::Mattermost;
        }
        settings.theme = state::Theme::Dark;
        settings.unread_title = false;
        settings.migrate_services().unwrap();
        let retained = settings.services[1].clone();
        let profile = retained.profile_directory(std::path::Path::new("profiles"));
        remove_configuration(&mut settings, "first").unwrap();
        assert_eq!(settings.services, vec![retained]);
        assert_eq!(settings.active_service.as_deref(), Some("second"));
        assert!(matches!(settings.theme, state::Theme::Dark));
        assert!(!settings.unread_title);
        assert_eq!(
            settings.services[0].profile_directory(std::path::Path::new("profiles")),
            profile
        );
        let mut restarted: state::Settings =
            serde_json::from_slice(&serde_json::to_vec(&settings).unwrap()).unwrap();
        restarted.migrate_services().unwrap();
        assert_eq!(restarted.services, settings.services);
    }

    #[test]
    fn rail_reordering_preserves_disabled_slots_profiles_active_and_preferences() {
        let mut settings = settings();
        let mut hidden = settings.services[0].clone();
        hidden.id = "hidden".into();
        hidden.enabled = false;
        hidden.notifications = false;
        settings.services.insert(1, hidden.clone());
        settings.theme = state::Theme::Dark;
        settings.unread_title = false;
        let profiles: Vec<_> = settings
            .services
            .iter()
            .map(|service| {
                (
                    service.id.clone(),
                    service.profile_directory(std::path::Path::new("profiles")),
                )
            })
            .collect();
        assert!(reorder_configuration(&mut settings, &["second".into(), "first".into()]).unwrap());
        assert_eq!(
            settings
                .services
                .iter()
                .map(|service| service.id.as_str())
                .collect::<Vec<_>>(),
            vec!["second", "hidden", "first"]
        );
        assert_eq!(settings.services[1], hidden);
        assert_eq!(settings.active_service.as_deref(), Some("first"));
        assert!(matches!(settings.theme, state::Theme::Dark));
        assert!(!settings.unread_title);
        for service in &settings.services {
            assert_eq!(
                service.profile_directory(std::path::Path::new("profiles")),
                profiles.iter().find(|(id, _)| id == &service.id).unwrap().1
            );
        }
        let restarted: state::Settings =
            serde_json::from_slice(&serde_json::to_vec(&settings).unwrap()).unwrap();
        assert_eq!(restarted.services, settings.services);
        assert!(!reorder_configuration(&mut settings, &["second".into(), "first".into()]).unwrap());
    }

    #[test]
    fn rail_reordering_rejects_stale_missing_duplicate_disabled_and_unknown_ids_atomically() {
        let original = settings();
        for ids in [
            vec!["first"],
            vec!["first", "first"],
            vec!["first", "unknown"],
            vec!["first", "second", "extra"],
            vec![],
        ] {
            let mut current = original.clone();
            let before = serde_json::to_value(&current).unwrap();
            assert!(reorder_configuration(
                &mut current,
                &ids.into_iter().map(String::from).collect::<Vec<_>>()
            )
            .is_err());
            assert_eq!(serde_json::to_value(&current).unwrap(), before);
        }
        let mut current = original;
        current.services[1].enabled = false;
        assert!(reorder_configuration(&mut current, &["second".into(), "first".into()]).is_err());
    }
}

pub fn remove(app: &AppHandle, id: &str) -> Result<(), String> {
    let lifecycle = app.state::<Lifecycle>();
    let _transition = lifecycle.0.lock().unwrap_or_else(|e| e.into_inner());
    let old = state::current(app);
    let mut settings = old.clone();
    remove_configuration(&mut settings, id)?;
    state::persist(app, settings)?;
    reconcile_current(app, &old)
}

fn reconcile_current(app: &AppHandle, old: &state::Settings) -> Result<(), String> {
    let settings = state::current(app);
    crate::spotify_controls::settings_changed(app);
    crate::popups::reconcile(app)?;
    for service in &old.services {
        if !settings.services.iter().any(|s| {
            s.id == service.id
                && s.enabled
                && s.provider == service.provider
                && s.url == service.url
        }) {
            if let Some(view) = app.get_webview(&label(&service.id)) {
                view.close()
                    .map_err(|_| "Settings saved. Restart to apply service changes.")?;
            }
            app.state::<Lifecycle>()
                .1
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .retire(&service.id);
            crate::unread::remove(app, &service.id);
            crate::connection::forget(app, &service.id);
        }
    }
    for service in settings.services.iter().filter(|s| s.enabled) {
        if let Some(previous) = old
            .services
            .iter()
            .find(|s| s.id == service.id && s.web != service.web)
        {
            if let Some(view) = app.get_webview(&label(&service.id)) {
                if previous.web.zoom_percent != service.web.zoom_percent {
                    view.set_zoom(f64::from(service.web.zoom_percent) / 100.)
                        .map_err(|_| "Settings saved. Could not apply service zoom.")?;
                }
                #[cfg(target_os = "linux")]
                if service.id != "chatplus" && previous.web.spell_check != service.web.spell_check {
                    crate::platform::spell_check(&view, service.web.spell_check)?;
                }
                if previous.web.mute_audio != service.web.mute_audio {
                    crate::platform::mute_audio(app, &view, service.web.mute_audio)?;
                }
            }
        }
    }
    reconcile_workspace(
        &settings,
        app.get_window("main").is_some(),
        || crate::window::open(app),
        || show(app),
    )?;
    if app.get_window("main").is_some() {
        start_configured(app);
    }
    Ok(())
}

fn reconcile_workspace(
    settings: &state::Settings,
    main_exists: bool,
    open: impl FnOnce() -> Result<(), String>,
    show: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    if !main_exists {
        // Reuse normal service validation/persistence during first run, but let
        // the user add another service before opening any provider WebViews.
        if !settings.onboarding_completed {
            return Ok(());
        }
        open()?;
    }
    show()
}
fn create(app: &AppHandle, service: &ServiceConfig) -> Result<LoadTicket, String> {
    let lifecycle = app.state::<Lifecycle>();
    let ticket = {
        let mut startup = lifecycle
            .1
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if startup.stopping {
            return Err("Application is shutting down.".into());
        }
        startup.register(service, Instant::now())
    };
    if let Err(error) = create_registered(app, service, &ticket, false) {
        lifecycle
            .1
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .creation_failed(&ticket);
        lifecycle.2.notify_all();
        return Err(error);
    }
    Ok(ticket)
}

fn provider_observations(service: &ServiceConfig) -> Option<String> {
    let origin = url::Url::parse(service.activity_url()).ok()?.origin();
    let mut script = String::new();
    if service.provider == crate::providers::ProviderId::Spotify {
        script.push_str(crate::spotify_controls::WEB_SCRIPT);
    }
    if service.provider == crate::providers::ProviderId::Tiktok && service.web.tiktok_experimental {
        script.push_str(crate::tiktok::MEDIA_SCRIPT);
    }
    #[cfg(not(windows))]
    if service.supports_notifications() {
        script.push_str(include_str!("../webkit-notifications.js"));
        script.push('\n');
    }
    if service.supports_unread() {
        script.push_str(&format!(
            "window.__chatplusProvider = {};\nwindow.__chatplusServiceBase = {};\nwindow.__chatplusNotificationDiagnostics = {};\n{}",
            serde_json::json!(service.unread_source_provider()),
            serde_json::json!(service.url),
            cfg!(feature = "notification-diagnostics"),
            include_str!("../unread-bootstrap.js")
        ));
    }
    // Login handoffs may navigate the same child to an identity provider. Only
    // the configured top document should receive observers and notification hooks.
    (!script.is_empty()).then(|| {
        format!(
            "if (window.top === window && location.origin === {}) {{\n{script}\n}}",
            serde_json::json!(origin.ascii_serialization())
        )
    })
}

#[cfg(any(target_os = "linux", test))]
fn webkit_exposes_posix_tag(locale: &str) -> bool {
    locale.split_once('.').is_some_and(|(name, _)| {
        name.eq_ignore_ascii_case("C") || name.eq_ignore_ascii_case("POSIX")
    })
}

#[cfg(target_os = "linux")]
fn spotify_posix_locale_fallback(web: &webkit2gtk::WebView, language: &state::Language) {
    use std::ffi::CStr;
    use webkit2gtk::{WebContextExt, WebViewExt};

    // WebKitGTK reads LC_CTYPE itself. It maps plain C/POSIX to en-US, but
    // strips the encoding from C.UTF-8 afterwards and exposes the invalid "C".
    // A null locale argument only reads the current locale on GTK's UI thread.
    let locale = unsafe { libc::setlocale(libc::LC_CTYPE, std::ptr::null()) };
    if locale.is_null() {
        return;
    }
    let locale = unsafe { CStr::from_ptr(locale) }.to_str().ok();
    if locale.is_some_and(webkit_exposes_posix_tag) {
        let tag = serde_json::json!(language);
        if let (Some(context), Some(tag)) = (web.context(), tag.as_str()) {
            context.set_preferred_languages(&[tag]);
        }
    }
}

fn create_registered(
    app: &AppHandle,
    service: &ServiceConfig,
    ticket: &LoadTicket,
    background: bool,
) -> Result<Webview, String> {
    let session = ServiceSession::new(service);
    let service = &session.config;
    let window = app
        .get_window("main")
        .ok_or("Desktop window unavailable.")?;
    let settings = state::current(app);
    let nav_service = service.clone();
    let frames = crate::navigation::FramePolicy::default();
    let nav_frames = frames.clone();
    #[cfg(not(windows))]
    let popup_service = service.clone();
    let nav_app = app.clone();
    #[cfg(not(windows))]
    let popup_app = app.clone();
    let load_app = app.clone();
    let load_id = service.id.clone();
    let spotify = service.provider == crate::providers::ProviderId::Spotify;
    let load_ticket = ticket.clone();
    let url = service
        .provider
        .validate_url(&service.url)?
        .parse::<url::Url>()
        .map(|url| service.provider.entry_url(url))
        .map_err(|_| "Invalid service URL.")?;
    let entry = url.clone();
    // WebKitGTK enforces the frame policy in its content process. Start the
    // provider after that policy is ready, including on the very first visit.
    #[cfg(target_os = "linux")]
    let url = url::Url::parse("about:blank").unwrap();
    let builder =
        WebviewBuilder::new(&session.webview_label, WebviewUrl::External(url)).focused(false);
    #[cfg(target_os = "linux")]
    let builder = builder.on_download(crate::downloads::deny_implicit);
    #[cfg(not(windows))]
    let builder = builder.initialization_script(include_str!("../webkit-bridge.js"));
    let mut builder = builder
        .initialization_script(crate::external_links::initialization_script(service))
        .disable_drag_drop_handler()
        .on_navigation(move |target| nav_frames.navigate(&nav_app, &nav_service, target, "main"))
        .on_page_load(move |view, payload| {
            #[cfg(target_os = "linux")]
            if payload.url().as_str() == "about:blank" {
                return;
            }
            if let Some(lifecycle) = load_app.try_state::<Lifecycle>() {
                let current = lifecycle
                    .1
                    .lock()
                    .unwrap_or_else(|error| error.into_inner())
                    .loaded(
                        &load_ticket,
                        matches!(payload.event(), tauri::webview::PageLoadEvent::Finished),
                    );
                lifecycle.2.notify_all();
                if !current {
                    return;
                }
            }
            if spotify {
                crate::spotify_controls::web_changed(&load_app, &load_id);
                if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                    crate::spotify_sign_in::loaded(&load_app, &load_id, payload.url());
                }
            }
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                crate::unread::invalidate_presentation(&load_app, &load_id);
                crate::connection::set_for(
                    &load_app,
                    &load_id,
                    crate::connection::Connection::Connecting,
                );
            } else {
                crate::platform::page_finished(&load_app, &view, &load_id);
            }
        });
    #[cfg(not(windows))]
    {
        builder = builder.on_new_window(move |target, features| {
            crate::popups::request(&popup_app, &popup_service, &target, features)
        });
    }
    // Swiph3l: The migrated primary service retains its original profile so existing logins survive migration.
    if let Some(profile) = service.profile_directory(
        &app.path()
            .app_local_data_dir()
            .map_err(|_| "Could not resolve service profile.")?,
    ) {
        #[cfg(not(target_os = "macos"))]
        {
            std::fs::create_dir_all(&profile)
                .map_err(|_| crate::i18n::t(app, "errors.serviceWebview"))?;
            builder = builder.data_directory(profile);
        }
        #[cfg(target_os = "macos")]
        {
            let _ = profile;
            builder = builder.profile_identifier(crate::platform::profile_identifier(
                &app.config().identifier,
                &service.id,
            ));
        }
    }
    #[cfg(target_os = "macos")]
    {
        if service.provider == crate::providers::ProviderId::Slack {
            if let Some(ua) = tauri::webview_version()
                .ok()
                .and_then(|version| crate::slack::macos_user_agent(&version))
            {
                builder = builder.user_agent(&ua);
            }
        }
        // Adapted from turbogizzmo's macOS fork, b53e860: hidden chat views must
        // keep receiving provider events instead of being unloaded by WebKit.
        builder = builder
            .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
        if service.provider.definition().theme {
            builder = builder.initialization_script(include_str!("../arrow-keys.js"));
        }
    }
    if service.provider.definition().theme {
        // Swiph3l: Document-start CSS cannot color the child WebView's native
        // pre-document/navigation frame. Match the opt-in provider's theme early.
        builder = builder.background_color(provider_background_color(
            &settings.theme,
            window.theme().unwrap_or(tauri::Theme::Light),
        ));
        builder = builder.initialization_script(format!(
            "window.__chatplusTheme = {};\n{}",
            serde_json::to_string(&settings.theme).unwrap(),
            include_str!("../theme-bootstrap.js")
        ));
    }
    if service.provider == crate::providers::ProviderId::Spotify {
        let id = service.id.clone();
        builder = builder.on_document_title_changed(move |view, _| {
            crate::spotify_controls::web_changed(view.app_handle(), &id);
        });
    }
    if let Some(script) = provider_observations(service) {
        builder = builder.initialization_script(script);
    }
    // A minimized host can have no viewport. Stage its new controller until
    // restore supplies the first usable client rectangle.
    let bounds = crate::service_layout::initial(&window).unwrap_or(crate::service_layout::Bounds {
        position: tauri::PhysicalPosition::new(-2, 0),
        size: tauri::PhysicalSize::new(1, 1),
    });
    let selected = !background && settings.active_service.as_deref() == Some(service.id.as_str());
    let view = window
        .add_child(
            builder,
            // Swiph3l: Tauri has no hidden child-builder flag. Stage background
            // controllers fully outside the client area before hiding them, so
            // initial provider paint cannot cover the selected conversation.
            bounds.initial_position(selected),
            bounds.size,
        )
        .map_err(|_| crate::i18n::t(app, "errors.serviceWebview"))?;
    let attach = || -> Result<(), String> {
        if !configured(app, service)
            || !app
                .state::<Lifecycle>()
                .1
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .current(ticket)
        {
            return Err("Service changed during startup.".into());
        }
        if !selected {
            view.hide()
                .map_err(|_| "Could not hide background service.")?;
        }
        #[cfg(target_os = "linux")]
        if service.provider == crate::providers::ProviderId::Spotify {
            let id = service.id.clone();
            let handle = app.clone();
            let language = settings.language.clone();
            view.with_webview(move |platform| {
                use webkit2gtk::{SettingsExt, WebViewExt};
                let web = platform.inner();
                if id != "chatplus" {
                    spotify_posix_locale_fallback(&web, &language);
                }
                if let Some(settings) = WebViewExt::settings(&web) {
                    settings.set_enable_encrypted_media(true);
                }
                web.connect_is_playing_audio_notify(move |_| {
                    crate::spotify_controls::web_changed(&handle, &id);
                });
            })
            .map_err(|_| "Could not configure the Spotify WebView.")?;
        }
        #[cfg(target_os = "linux")]
        frames
            .install(app, &view, service, "main", Some(&entry))
            .map_err(|_| "Could not attach service navigation.")?;
        #[cfg(not(target_os = "linux"))]
        frames
            .attach(app, &view, service, "main")
            .map_err(|_| "Could not attach service navigation.")?;
        crate::native_shortcuts::attach(app, &view)
            .map_err(|_| "Could not register service shortcuts.")?;
        crate::platform::observe_connection(app, &view, service, ticket, &entry)
            .map_err(|_| "Could not observe service connection.")?;
        crate::authentication_diagnostics::attach(app, &view, service);
        crate::downloads::attach(app, &view, service)
            .map_err(|_| "Could not observe attachment downloads.")?;
        crate::external_links::attach(app, &view, service)
            .map_err(|_| "Could not attach external-link handling.")?;
        crate::notification_bridge::attach(app, &view, service)
            .map_err(|_| "Could not attach service bridge.")?;
        let current = state::current(app);
        let prefs = &current
            .services
            .iter()
            .find(|s| s.id == service.id)
            .ok_or("Service changed during startup.")?
            .web;
        if prefs.zoom_percent != 100 {
            view.set_zoom(f64::from(prefs.zoom_percent) / 100.)
                .map_err(|_| "Could not restore zoom.")?;
        }
        // The migrated account shares the default context with bundled shell views.
        #[cfg(target_os = "linux")]
        if service.id != "chatplus" && prefs.spell_check {
            crate::platform::spell_check(&view, true)?;
        }
        if prefs.mute_audio {
            crate::platform::mute_audio(app, &view, true)?;
        }
        Ok(())
    };
    if let Err(error) = attach() {
        let _ = view.close();
        return Err(error);
    }
    Ok(view)
}
