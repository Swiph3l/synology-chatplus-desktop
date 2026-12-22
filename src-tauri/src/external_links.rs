//! Provider links leave ChatPlus only after a fresh, bundled local confirmation.
use crate::{navigation, providers::ServiceConfig, state};
use serde::Serialize;
use std::{
    sync::{mpsc, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, WindowEvent};
use tauri_plugin_opener::OpenerExt;

const LABEL: &str = "external-link";
const PROMPT_LIFETIME: Duration = Duration::from_secs(5 * 60);
const TEARDOWN_LIFETIME: Duration = Duration::from_secs(3);

#[derive(Default)]
pub struct Service(
    Mutex<PromptLifecycle<Pending>>,
    Mutex<std::collections::HashMap<String, u64>>,
);

struct PromptLifecycle<T> {
    pending: Option<T>,
    retiring: Option<String>,
}

impl<T> Default for PromptLifecycle<T> {
    fn default() -> Self {
        Self {
            pending: None,
            retiring: None,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum CreationGate {
    Ready,
    Waiting,
    Cancelled,
}

impl<T> PromptLifecycle<T> {
    fn reserve(&mut self, pending: T) -> bool {
        if self.pending.is_some() {
            return false;
        }
        self.pending = Some(pending);
        true
    }

    fn creation_gate(&self, matches: impl FnOnce(&T) -> bool, label_present: bool) -> CreationGate {
        if !self.pending.as_ref().is_some_and(matches) {
            CreationGate::Cancelled
        } else if self.retiring.is_some() || label_present {
            CreationGate::Waiting
        } else {
            CreationGate::Ready
        }
    }

    fn frontend_request(
        &self,
        matches: impl FnOnce(&T) -> bool,
        creating: impl FnOnce(&T) -> bool,
    ) -> Option<&T> {
        self.pending
            .as_ref()
            .filter(|pending| self.retiring.is_none() && matches(pending) && creating(pending))
    }

    fn retire(
        &mut self,
        request_id: &str,
        matches: impl FnOnce(&T) -> bool,
        owns_window: impl FnOnce(&T) -> bool,
    ) -> Option<T> {
        let pending = take_matching(&mut self.pending, matches)?;
        if owns_window(&pending) {
            self.retiring = Some(request_id.to_owned());
        }
        Some(pending)
    }

    fn destroyed(&mut self, request_id: &str) {
        if self.retiring.as_deref() == Some(request_id) {
            self.retiring = None;
        }
    }
}

#[derive(Clone)]
struct Context {
    service: ServiceConfig,
    target: url::Url,
    display: navigation::ExternalTarget,
    parent: tauri::Window,
    source: tauri::Webview,
    source_url: url::Url,
    source_bridge: Option<u64>,
}

struct Pending {
    request_id: String,
    context: Context,
    created: Instant,
    built: bool,
    creating: bool,
    window: Option<tauri::WebviewWindow>,
    mounted: bool,
    shown: bool,
    parent_disabled: bool,
    finished: mpsc::Sender<()>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptPayload {
    request_id: String,
    url: String,
    origin: String,
    insecure_http: bool,
    theme: state::Theme,
    language: state::Language,
}

fn permitted(settings: &state::Settings, service: &ServiceConfig, target: &url::Url) -> bool {
    settings.external_links
        && settings.services.iter().any(|current| {
            current.enabled
                && !current.web.block_external_links
                && current.id == service.id
                && current.provider == service.provider
                && current.url == service.url
        })
        // Swiph3l: Recheck routing at the final opener boundary. Provider login
        // and authenticated attachments must retain their originating profile.
        && navigation::external_anchor_target(service, target).is_some()
}

fn open_confirmed(
    accepted: bool,
    settings: &state::Settings,
    service: &ServiceConfig,
    target: &url::Url,
    open: impl FnOnce(&str) -> Result<(), ()>,
) -> Result<(), ()> {
    if accepted && permitted(settings, service, target) {
        open(target.as_str())?;
    }
    Ok(())
}

pub fn request(app: &AppHandle, service: &ServiceConfig, target: &url::Url, source_window: &str) {
    if crate::tiktok::google_sign_in(service.provider, target) {
        crate::tiktok::sign_in_notice(app, service);
        return;
    }
    if !permitted(&state::current(app), service, target) {
        return;
    }
    let Some(display) = navigation::external_target(target) else {
        return;
    };
    let Some(parent) = app.get_window(source_window) else {
        return;
    };
    let source_label = if source_window == "main" {
        crate::services::label(&service.id)
    } else {
        source_window.into()
    };
    let Some(source) = app.get_webview(&source_label) else {
        return;
    };
    let source_bridge = app
        .state::<Service>()
        .1
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .get(&source_label)
        .copied();
    request_from_source(app, service, target, display, parent, source, source_bridge);
}

fn request_from_source(
    app: &AppHandle,
    service: &ServiceConfig,
    target: &url::Url,
    display: navigation::ExternalTarget,
    parent: tauri::Window,
    source: tauri::Webview,
    source_bridge: Option<u64>,
) {
    if !permitted(&state::current(app), service, target) {
        return;
    }
    let Ok(source_url) = source.url() else {
        return;
    };
    let Ok(target) = url::Url::parse(&display.url) else {
        return;
    };
    let Ok(request_id) = request_id() else {
        failed(app);
        return;
    };
    let context = Context {
        service: service.clone(),
        target,
        display,
        parent,
        source,
        source_url,
        source_bridge,
    };
    if !context_live(app, &context) {
        return;
    }
    let (finished, receiver) = mpsc::channel();
    let pending = Pending {
        request_id: request_id.clone(),
        context,
        created: Instant::now(),
        built: false,
        creating: false,
        window: None,
        mounted: false,
        shown: false,
        parent_disabled: false,
        finished,
    };
    {
        let service = app.state::<Service>();
        let mut slot = service.0.lock().unwrap_or_else(|error| error.into_inner());
        // Swiph3l: Duplicate navigation/popup callbacks cannot stack dialogs, and
        // a later click cannot reuse an earlier request's destination or approval.
        if !slot.reserve(pending) {
            return;
        }
    }
    let handle = app.clone();
    let worker_id = request_id.clone();
    // Swiph3l: Build on a worker after NavigationStarting returns. Waiting for a
    // local WebView on the originating UI callback can deadlock WebView2 startup.
    if std::thread::Builder::new()
        .name("external-link-confirmation".into())
        .spawn(move || {
            if create_window(&handle, &worker_id).is_err() {
                let requested = pending_context(&handle, Some(&worker_id)).is_some();
                cancel(&handle, &worker_id);
                release_unbuilt(&handle, &worker_id);
                if requested {
                    failed(&handle);
                }
                return;
            }
            loop {
                match receiver.recv_timeout(Duration::from_secs(1)) {
                    Ok(()) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        // Swiph3l: Main can close to tray without being destroyed.
                        // Cancel a hidden/changed source instead of leaving its owner disabled.
                        if !pending_context(&handle, Some(&worker_id))
                            .is_some_and(|context| context_live(&handle, &context))
                        {
                            cancel(&handle, &worker_id);
                            break;
                        }
                    }
                }
            }
        })
        .is_err()
    {
        cancel(app, &request_id);
        failed(app);
    }
}

fn failed(app: &AppHandle) {
    crate::shell::report(app, crate::i18n::t(app, "externalLink.failed"));
}

fn context_live(app: &AppHandle, context: &Context) -> bool {
    let settings = state::current(app);
    let main = context.parent.label() == "main";
    (!main || settings.active_service.as_deref() == Some(&context.service.id))
        && permitted(&settings, &context.service, &context.target)
        && context
            .source_bridge
            .is_none_or(|bridge| current_source_bridge(app, context.source.label(), bridge))
        && context.parent.is_visible().unwrap_or(false)
        && !context.parent.is_minimized().unwrap_or(true)
        && context.source.url().is_ok_and(|source| {
            source_matches(&context.service, main, &context.source_url, &source)
        })
}

fn current_source_bridge(app: &AppHandle, label: &str, bridge: u64) -> bool {
    app.state::<Service>()
        .1
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .get(label)
        .is_some_and(|current| *current == bridge)
}

#[cfg(any(not(windows), test))]
pub(crate) fn track_source(app: &AppHandle, label: &str, bridge: u64) {
    let settings = state::current(app);
    let host = app.state::<Service>();
    let mut bridges = host.1.lock().unwrap_or_else(|error| error.into_inner());
    bridges.retain(|label, _| {
        settings
            .services
            .iter()
            .any(|service| service.enabled && crate::services::label(&service.id) == *label)
    });
    bridges.insert(label.to_string(), bridge);
}

pub fn initialization_script(service: &ServiceConfig) -> String {
    let origin = url::Url::parse(&service.url)
        .map(|url| url.origin().ascii_serialization())
        .unwrap_or_default();
    format!(
        "window.__chatplusExternalLinkPolicy = {};\n{}",
        serde_json::json!({"provider": service.provider, "origin": origin,
            "authenticationOrigins": navigation::authentication_origins(service.provider),
            "authenticationDocuments": navigation::authentication_documents(service.provider)}),
        include_str!("../external-links-bootstrap.js"),
    )
}

/// Auth documents may request the same explicit external-link confirmation as
/// the provider. This grants no provider notifications, read-state or commands.
pub(crate) fn external_link_document(service: &ServiceConfig, source: &url::Url) -> bool {
    navigation::provider_document(service, source)
        || navigation::authentication_document(service, source)
}

#[derive(Debug, PartialEq, Eq)]
enum AnchorAction {
    Confirm(url::Url),
    TikTokSignInNotice,
}

fn anchor_message_target(
    service: &ServiceConfig,
    source: &url::Url,
    current: &url::Url,
    json: &str,
) -> Option<AnchorAction> {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Intent {
        chatplus_external_link: u8,
        href: String,
    }
    if json.len() > 64 * 1024 || source != current || !external_link_document(service, source) {
        return None;
    }
    let intent: Intent = serde_json::from_str(json).ok()?;
    if intent.chatplus_external_link != 1 || intent.href.len() > 16_384 {
        return None;
    }
    let target = url::Url::parse(&intent.href).ok()?;
    // The capture listener already consumed this click. Match the native
    // popup path's guidance without retaining the OAuth URL for confirmation.
    if crate::tiktok::google_sign_in(service.provider, &target) {
        return Some(AnchorAction::TikTokSignInNotice);
    }
    navigation::external_anchor_target(service, &target)?;
    Some(AnchorAction::Confirm(target))
}

fn handle_anchor_message(
    app: &AppHandle,
    service: &ServiceConfig,
    source: &url::Url,
    current: &url::Url,
    json: &str,
) -> Option<url::Url> {
    match anchor_message_target(service, source, current, json)? {
        AnchorAction::Confirm(target) => Some(target),
        AnchorAction::TikTokSignInNotice => {
            if crate::services::configured(app, service) {
                crate::tiktok::sign_in_notice(app, service);
            }
            None
        }
    }
}

#[cfg(any(not(windows), test))]
pub(crate) fn receive_packet(
    app: &AppHandle,
    view: &tauri::Webview,
    service: &ServiceConfig,
    source: &url::Url,
    packet: &str,
) {
    if state::current(app).active_service.as_deref() != Some(service.id.as_str())
        || !crate::services::configured(app, service)
    {
        return;
    }
    let Ok(current) = view.url() else {
        return;
    };
    if let Some(target) = handle_anchor_message(app, service, source, &current, packet) {
        request(app, service, &target, "main");
    }
}

#[cfg(windows)]
pub fn attach(
    app: &AppHandle,
    view: &tauri::Webview,
    service: &ServiceConfig,
) -> tauri::Result<()> {
    use std::sync::atomic::{AtomicU64, Ordering};
    use webview2_com::{CoTaskMemPWSTR, WebMessageReceivedEventHandler};
    use windows::core::PWSTR;
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let bridge = NEXT.fetch_add(1, Ordering::Relaxed);
    let label = view.label().to_owned();
    let main = !crate::popups::is_popup_label(&label);
    if main {
        let settings = state::current(app);
        let host = app.state::<Service>();
        let mut bridges = host.1.lock().unwrap_or_else(|error| error.into_inner());
        bridges.retain(|label, _| {
            settings
                .services
                .iter()
                .any(|service| service.enabled && crate::services::label(&service.id) == *label)
        });
        bridges.insert(label.clone(), bridge);
    }
    let app = app.clone();
    let source_view = view.clone();
    let service = service.clone();
    view.with_webview(move |view| unsafe {
        let Ok(core) = view.controller().CoreWebView2() else {
            return;
        };
        let _ = core.add_WebMessageReceived(
            &WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let settings = state::current(&app);
                if (main && settings.active_service.as_deref() != Some(service.id.as_str()))
                    || !crate::services::configured(&app, &service)
                    || (main && !current_source_bridge(&app, &label, bridge))
                {
                    return Ok(());
                }
                let mut source = PWSTR::null();
                args.Source(&mut source)?;
                let source = CoTaskMemPWSTR::from(source).to_string();
                let Ok(source) = url::Url::parse(&source) else {
                    return Ok(());
                };
                let Ok(current) = source_view.url() else {
                    return Ok(());
                };
                let mut json = PWSTR::null();
                if args.TryGetWebMessageAsString(&mut json).is_err() {
                    return Ok(());
                }
                let json = CoTaskMemPWSTR::from(json).to_string();
                let Some(target) = handle_anchor_message(&app, &service, &source, &current, &json)
                else {
                    return Ok(());
                };
                let Some(display) = navigation::external_anchor_target(&service, &target) else {
                    return Ok(());
                };
                let Some(parent) = app.get_window(if main { "main" } else { &label }) else {
                    return Ok(());
                };
                // Swiph3l: Keep this exact session's view and registration. A queued
                // click from a removed/replaced account cannot borrow its successor.
                request_from_source(
                    &app,
                    &service,
                    &target,
                    display,
                    parent,
                    source_view.clone(),
                    main.then_some(bridge),
                );
                Ok(())
            })),
            &mut 0,
        );
    })
}

#[cfg(target_os = "linux")]
pub fn attach(
    app: &AppHandle,
    view: &tauri::Webview,
    service: &ServiceConfig,
) -> tauri::Result<()> {
    use gtk::{gio::Cancellable, prelude::*};
    use webkit2gtk::{LoadEvent, WebViewExt};

    if !crate::popups::is_popup_label(view.label()) {
        return Ok(());
    }
    // Related GTK views can inherit the opener's content manager. Subscribe
    // directly in this view's isolated main-frame world after every commit.
    // The WebKit promise sleeps until a trusted click; there is no polling.
    let script = format!(
        "return new Promise(resolve => {{window.__chatplusWebkitBridge = {{postMessage: message => resolve(JSON.stringify([location.href,message]))}};\n{}\n}})",
        initialization_script(service)
    );
    let app = app.clone();
    let label = view.label().to_string();
    let service = service.clone();
    view.with_webview(move |platform| {
        let gtk = platform.inner();
        let pending = std::rc::Rc::new(std::cell::RefCell::new(None::<Cancellable>));
        let on_destroy = pending.clone();
        gtk.connect_destroy(move |_| {
            if let Some(request) = on_destroy.take() {
                request.cancel();
            }
        });
        gtk.connect_load_changed(move |gtk, stage| {
            if stage != LoadEvent::Committed {
                return;
            }
            if let Some(request) = pending.take() {
                request.cancel();
            }
            let Some(url) = gtk.uri().and_then(|uri| url::Url::parse(&uri).ok()) else {
                return;
            };
            if !external_link_document(&service, &url) {
                return;
            }
            // A related renderer may have inherited the main service's click
            // listener. That listener delivers into the opener's drain path.
            // Retire it before the popup subscribes in its own script world.
            gtk.evaluate_javascript(
                "window.__chatplusExternalLinkBridge?.()",
                None,
                None,
                None::<&Cancellable>,
                |_| {},
            );
            let request = Cancellable::new();
            pending.replace(Some(request.clone()));
            wait_for_popup_anchor(gtk, &app, &service, &label, &script, &request);
        });
    })
}

#[cfg(target_os = "linux")]
fn wait_for_popup_anchor(
    gtk: &webkit2gtk::WebView,
    app: &AppHandle,
    service: &ServiceConfig,
    label: &str,
    script: &str,
    cancel: &gtk::gio::Cancellable,
) {
    use gtk::prelude::*;
    use webkit2gtk::WebViewExt;
    let weak = gtk.downgrade();
    let next = cancel.clone();
    let app = app.clone();
    let service = service.clone();
    let label = label.to_owned();
    let again = script.to_owned();
    gtk.call_async_javascript_function(
        script,
        None,
        Some("chatplus-popup-links"),
        None,
        Some(cancel),
        move |result| {
            let (Ok(value), Some(gtk)) = (result, weak.upgrade()) else {
                return;
            };
            if next.is_cancelled() {
                return;
            }
            let text = value.to_string();
            if text.len() <= 96 * 1024 {
                if let (Ok((source, message)), Some(current)) = (
                    serde_json::from_str::<(String, String)>(&text),
                    gtk.uri().and_then(|uri| url::Url::parse(&uri).ok()),
                ) {
                    if let Some(target) = url::Url::parse(&source).ok().and_then(|source| {
                        handle_anchor_message(&app, &service, &source, &current, &message)
                    }) {
                        request(&app, &service, &target, &label);
                    }
                }
            }
            wait_for_popup_anchor(&gtk, &app, &service, &label, &again, &next);
        },
    );
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn attach(_: &AppHandle, _: &tauri::Webview, _: &ServiceConfig) -> tauri::Result<()> {
    Ok(())
}

fn source_matches(
    service: &ServiceConfig,
    main: bool,
    expected: &url::Url,
    current: &url::Url,
) -> bool {
    current == expected
        && if main {
            external_link_document(service, current)
        } else {
            crate::popups::allowed(service, current)
        }
}

fn pending_context(app: &AppHandle, request_id: Option<&str>) -> Option<Context> {
    let service = app.state::<Service>();
    let pending = service.0.lock().unwrap_or_else(|error| error.into_inner());
    pending
        .pending
        .as_ref()
        .filter(|pending| {
            request_id.is_none_or(|id| id == pending.request_id)
                && pending.created.elapsed() < PROMPT_LIFETIME
        })
        .map(|pending| pending.context.clone())
}

pub fn prompt(app: &AppHandle) -> Result<PromptPayload, String> {
    let service = app.state::<Service>();
    let (request_id, context) = {
        let pending = service.0.lock().unwrap_or_else(|error| error.into_inner());
        let pending = pending
            .frontend_request(
                |pending| pending.created.elapsed() < PROMPT_LIFETIME,
                |pending| pending.creating,
            )
            .ok_or("External-link request is no longer available.")?;
        (pending.request_id.clone(), pending.context.clone())
    };
    if !context_live(app, &context) {
        cancel(app, &request_id);
        return Err("External-link request is no longer available.".into());
    }
    let settings = state::current(app);
    Ok(PromptPayload {
        request_id,
        url: context.display.url,
        origin: context.display.origin,
        insecure_http: context.display.insecure_http,
        theme: settings.theme,
        language: settings.language,
    })
}

pub fn ready(app: &AppHandle, request_id: &str) -> Result<(), String> {
    if !frontend_request(app, request_id) {
        return Err("External-link request is no longer available.".into());
    }
    let handle = app.clone();
    let request_id = request_id.to_owned();
    app.run_on_main_thread(move || {
        {
            let service = handle.state::<Service>();
            let mut slot = service.0.lock().unwrap_or_else(|error| error.into_inner());
            if let Some(pending) = slot
                .pending
                .as_mut()
                .filter(|pending| pending.request_id == request_id)
            {
                pending.mounted = true;
            }
        }
        show_if_ready(&handle, &request_id);
    })
    .map_err(|_| "Could not display the external-link confirmation.".into())
}

fn show_if_ready(app: &AppHandle, request_id: &str) {
    let context = {
        let service = app.state::<Service>();
        let mut slot = service.0.lock().unwrap_or_else(|error| error.into_inner());
        let Some(pending) = slot
            .pending
            .as_mut()
            .filter(|pending| pending.request_id == request_id)
        else {
            return;
        };
        if !mark_shown(pending.built, pending.mounted, &mut pending.shown) {
            return;
        }
        (pending.context.clone(), pending.window.clone())
    };
    let (context, window) = context;
    let Some(window) = window else {
        complete(app, request_id, false);
        return;
    };
    if !context_live(app, &context) || !context.parent.is_enabled().unwrap_or(false) {
        complete(app, request_id, false);
        return;
    }
    if begin_prompt_modal(&context.parent, &window).is_err() {
        complete(app, request_id, false);
        failed(app);
        return;
    }
    {
        let service = app.state::<Service>();
        let mut slot = service.0.lock().unwrap_or_else(|error| error.into_inner());
        if let Some(pending) = slot
            .pending
            .as_mut()
            .filter(|pending| pending.request_id == request_id)
        {
            pending.parent_disabled = true;
        }
    }
    #[cfg(not(target_os = "macos"))]
    if crate::window::focus(&window.as_ref().window()).is_err() {
        complete(app, request_id, false);
        failed(app);
        return;
    }
    let settings = state::current(app);
    if settings.notification_sound {
        crate::platform::prompt_sound(&settings.theme);
    }
}

#[cfg(not(target_os = "macos"))]
fn begin_prompt_modal(parent: &tauri::Window, _: &tauri::WebviewWindow) -> Result<(), ()> {
    parent.set_enabled(false).map_err(|_| ())
}

#[cfg(target_os = "macos")]
fn begin_prompt_modal(parent: &tauri::Window, window: &tauri::WebviewWindow) -> Result<(), ()> {
    use objc2_app_kit::NSWindow;
    // Called on the AppKit thread with live Tauri windows. set_enabled(false)
    // would present Tauri's translucent placeholder sheet over this prompt.
    let parent = parent.ns_window().map_err(|_| ())?.cast::<NSWindow>();
    let sheet = window.ns_window().map_err(|_| ())?.cast::<NSWindow>();
    let (parent, sheet) = unsafe { (parent.as_ref(), sheet.as_ref()) };
    let (Some(parent), Some(sheet)) = (parent, sheet) else {
        return Err(());
    };
    if parent.attachedSheet().is_some() {
        return Err(());
    }
    parent.beginSheet_completionHandler(sheet, None);
    Ok(())
}

pub fn respond(app: &AppHandle, request_id: &str, accepted: bool) -> Result<(), String> {
    if !frontend_request(app, request_id) {
        return Err("External-link request is no longer available.".into());
    }
    let handle = app.clone();
    let request_id = request_id.to_owned();
    app.run_on_main_thread(move || complete(&handle, &request_id, accepted))
        .map_err(|_| "Could not close the external-link confirmation.".into())
}

fn frontend_request(app: &AppHandle, request_id: &str) -> bool {
    app.state::<Service>()
        .0
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .frontend_request(
            |pending| {
                pending.request_id == request_id && pending.created.elapsed() < PROMPT_LIFETIME
            },
            |pending| pending.creating,
        )
        .is_some()
}

fn cancel(app: &AppHandle, request_id: &str) {
    let handle = app.clone();
    let request_id = request_id.to_owned();
    let _ = app.run_on_main_thread(move || complete(&handle, &request_id, false));
}

fn cancel_from_close_event(app: &AppHandle, request_id: &str) {
    let handle = app.clone();
    let request_id = request_id.to_owned();
    // Swiph3l: Main-thread dispatch can execute inline. Leave the native close
    // event before consuming/restoring and posting the one explicit destruction.
    let fallback = app.clone();
    let fallback_id = request_id.clone();
    if std::thread::Builder::new()
        .name("external-link-close".into())
        .spawn(move || cancel(&handle, &request_id))
        .is_err()
    {
        cancel(&fallback, &fallback_id);
    }
}

fn release_unbuilt(app: &AppHandle, request_id: &str) {
    let handle = app.clone();
    let request_id = request_id.to_owned();
    let _ = app.run_on_main_thread(move || {
        if handle.get_webview_window(LABEL).is_none() {
            handle
                .state::<Service>()
                .0
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .destroyed(&request_id);
        }
    });
}

fn destroyed(app: &AppHandle, request_id: &str) {
    finish(app, request_id, false, true);
    app.state::<Service>()
        .0
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .destroyed(request_id);
}

fn take_pending(slot: &mut PromptLifecycle<Pending>, request_id: &str) -> Option<Pending> {
    slot.retire(
        request_id,
        |pending| pending.request_id == request_id,
        |pending| pending.creating || pending.window.is_some(),
    )
}

fn take_matching<T>(slot: &mut Option<T>, matches: impl FnOnce(&T) -> bool) -> Option<T> {
    if slot.as_ref().is_some_and(matches) {
        slot.take()
    } else {
        None
    }
}

fn mark_shown(built: bool, mounted: bool, shown: &mut bool) -> bool {
    if !built || !mounted || *shown {
        return false;
    }
    *shown = true;
    true
}

fn complete(app: &AppHandle, request_id: &str, accepted: bool) {
    finish(app, request_id, accepted, false);
}

fn finish(app: &AppHandle, request_id: &str, accepted: bool, already_destroyed: bool) {
    let pending = {
        let service = app.state::<Service>();
        let mut slot = service.0.lock().unwrap_or_else(|error| error.into_inner());
        take_pending(&mut slot, request_id)
    };
    let Some(pending) = pending else {
        return;
    };
    let focused = pending.shown && pending.window.as_ref().is_some_and(prompt_active);
    let valid = accepted
        && pending.shown
        && pending.created.elapsed() < PROMPT_LIFETIME
        && focused
        && context_live(app, &pending.context);
    if pending.parent_disabled {
        #[cfg(not(target_os = "macos"))]
        let _ = pending.context.parent.set_enabled(true);
        #[cfg(target_os = "macos")]
        if let (Ok(parent), Some(sheet)) = (
            pending.context.parent.ns_window(),
            pending
                .window
                .as_ref()
                .and_then(|window| window.ns_window().ok()),
        ) {
            // End only this request's sheet. The parent may have acquired a
            // different sheet during native teardown.
            if let Some(parent) = unsafe { parent.cast::<objc2_app_kit::NSWindow>().as_ref() } {
                if let Some(attached) = parent.attachedSheet() {
                    if std::ptr::eq(&*attached, sheet.cast()) {
                        parent.endSheet(&attached);
                    }
                }
            }
        }
    }
    if let Some(window) = pending.window.as_ref().filter(|_| !already_destroyed) {
        // Swiph3l: Closing is asynchronous. Destroy this request's exact window
        // once, without generating a second CloseRequested or touching a successor.
        let _ = window.destroy();
    }
    if !accepted && focused && context_live(app, &pending.context) {
        let _ = pending.context.source.set_focus();
    }
    let _ = pending.finished.send(());
    // Swiph3l: Consume the one-shot request before any browser launch. Frontend
    // responses carry only a nonce and decision, never a replacement URL.
    if open_confirmed(
        valid,
        &state::current(app),
        &pending.context.service,
        &pending.context.target,
        |url| app.opener().open_url(url, None::<&str>).map_err(|_| ()),
    )
    .is_err()
    {
        failed(app);
    }
}

fn claim_creation(app: &AppHandle, request_id: &str) -> Result<(), ()> {
    let started = Instant::now();
    loop {
        let label_present = app.get_webview_window(LABEL).is_some();
        let gate = {
            let service = app.state::<Service>();
            let mut lifecycle = service.0.lock().unwrap_or_else(|error| error.into_inner());
            let gate = lifecycle.creation_gate(
                |pending| {
                    pending.request_id == request_id && pending.created.elapsed() < PROMPT_LIFETIME
                },
                label_present,
            );
            if gate == CreationGate::Ready {
                if let Some(pending) = lifecycle.pending.as_mut() {
                    pending.creating = true;
                }
            }
            gate
        };
        match gate {
            CreationGate::Ready => return Ok(()),
            CreationGate::Cancelled => return Err(()),
            CreationGate::Waiting if started.elapsed() >= TEARDOWN_LIFETIME => return Err(()),
            CreationGate::Waiting => std::thread::sleep(Duration::from_millis(20)),
        }
    }
}

fn prompt_active(window: &tauri::WebviewWindow) -> bool {
    if !window.is_visible().unwrap_or(false)
        || !window.is_enabled().unwrap_or(false)
        || window.is_minimized().unwrap_or(true)
    {
        return false;
    }
    #[cfg(windows)]
    return window.hwnd().is_ok_and(|handle| unsafe {
        windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow() == handle
    });
    #[cfg(not(windows))]
    window.is_focused().unwrap_or(false)
}

#[cfg(windows)]
fn request_id() -> Result<String, ()> {
    windows::core::GUID::new()
        .map(|id| format!("{id:?}"))
        .map_err(|_| ())
}

#[cfg(not(windows))]
fn request_id() -> Result<String, ()> {
    portable_request_id()
}

#[cfg(any(not(windows), test))]
fn portable_request_id() -> Result<String, ()> {
    let mut nonce = [0u8; 32];
    getrandom::fill(&mut nonce).map_err(|_| ())?;
    Ok(nonce.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn create_window(app: &AppHandle, request_id: &str) -> Result<(), ()> {
    // A new click may arrive before Destroyed unregisters the previous fixed
    // label. Retain that click once and wait off-thread instead of discarding it.
    claim_creation(app, request_id)?;
    #[cfg(windows)]
    {
        build_window(app, request_id)
    }
    #[cfg(not(windows))]
    {
        // Swiph3l: GTK handles and AppKit parent windows must stay on the UI
        // thread. Waiting for the old prompt's teardown remains on this worker.
        let (sender, receiver) = mpsc::sync_channel(1);
        let handle = app.clone();
        let request_id = request_id.to_owned();
        app.run_on_main_thread(move || {
            let _ = sender.send(build_window(&handle, &request_id));
        })
        .map_err(|_| ())?;
        receiver
            .recv_timeout(Duration::from_secs(30))
            .map_err(|_| ())?
    }
}

fn build_window(app: &AppHandle, request_id: &str) -> Result<(), ()> {
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    let context = pending_context(app, Some(request_id)).ok_or(())?;
    if !context_live(app, &context) {
        return Err(());
    }
    let theme = state::current(app).theme;
    let bootstrap = format!("document.addEventListener('DOMContentLoaded',()=>{{document.documentElement.dataset.theme={}}},{{once:true}})", serde_json::to_string(&theme).map_err(|_| ())?);
    let builder = WebviewWindowBuilder::new(
        app,
        LABEL,
        WebviewUrl::App("index.html?page=external-link".into()),
    )
    .title(crate::i18n::t(app, "externalLink.title"))
    .inner_size(620., 360.)
    .min_inner_size(420., 300.)
    .center()
    .resizable(true)
    .minimizable(false)
    .maximizable(false)
    .skip_taskbar(true)
    .visible(false)
    .focused(false)
    .theme(theme.native())
    .initialization_script(bootstrap)
    .on_navigation(navigation::local_settings)
    .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);
    // Swiph3l: Main contains child provider views and is therefore a Window,
    // not a WebviewWindow. Resolve its native parent without that conversion.
    #[cfg(windows)]
    let builder = builder.owner_raw(context.parent.hwnd().map_err(|_| ())?);
    // AppKit attaches the ready window with beginSheet:completionHandler:.
    #[cfg(target_os = "linux")]
    let builder = builder
        .on_download(crate::downloads::deny_implicit)
        .transient_for_raw(&context.parent.gtk_window().map_err(|_| ())?);
    let window = builder.build().map_err(|_| ())?;
    let handle = app.clone();
    let close_id = request_id.to_owned();
    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            cancel_from_close_event(&handle, &close_id);
        }
        WindowEvent::Destroyed => destroyed(&handle, &close_id),
        _ => {}
    });
    let attached = {
        let service = app.state::<Service>();
        let mut lifecycle = service.0.lock().unwrap_or_else(|error| error.into_inner());
        if let Some(pending) = lifecycle
            .pending
            .as_mut()
            .filter(|pending| pending.request_id == request_id)
        {
            pending.window = Some(window.clone());
            true
        } else {
            false
        }
    };
    if !attached {
        let _ = window.destroy();
        return Err(());
    }
    // macOS has one application menu shared by its windows.
    #[cfg(not(target_os = "macos"))]
    window.remove_menu().map_err(|_| ())?;
    crate::shell::theme_window(&window, &theme).map_err(|_| ())?;
    let handle = app.clone();
    let request_id = request_id.to_owned();
    app.run_on_main_thread(move || {
        {
            let service = handle.state::<Service>();
            let mut slot = service.0.lock().unwrap_or_else(|error| error.into_inner());
            if let Some(pending) = slot
                .pending
                .as_mut()
                .filter(|pending| pending.request_id == request_id)
            {
                pending.built = true;
            }
        }
        show_if_ready(&handle, &request_id);
    })
    .map_err(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn portable_confirmation_ids_are_fresh_os_random_nonces() {
        let first = portable_request_id().unwrap();
        let second = portable_request_id().unwrap();
        assert_eq!(first.len(), 64);
        assert!(first.bytes().all(|byte| byte.is_ascii_hexdigit()));
        assert_ne!(first, second);
    }

    struct ModelPrompt {
        id: &'static str,
        url: url::Url,
        creating: bool,
        window: Option<&'static str>,
        parent_disabled: bool,
    }

    fn model_prompt(id: &'static str, url: &url::Url, active: bool) -> ModelPrompt {
        ModelPrompt {
            id,
            url: url.clone(),
            creating: active,
            window: active.then_some(id),
            parent_disabled: active,
        }
    }

    fn fixture() -> (state::Settings, ServiceConfig, url::Url) {
        let mut settings = state::Settings::default();
        let service = ServiceConfig {
            id: "account-a".into(),
            provider: crate::providers::ProviderId::Whatsapp,
            name: "Account A".into(),
            url: "https://web.whatsapp.com/".into(),
            enabled: true,
            notifications: true,
            notification_color: crate::providers::NotificationColor::Auto,
            discord_indicator: Default::default(),
            web: Default::default(),
        };
        settings.external_links = true;
        settings.services = vec![service.clone()];
        (
            settings,
            service,
            "https://example.com/path?value=1".parse().unwrap(),
        )
    }

    #[test]
    fn anchor_bridge_accepts_only_the_exact_live_provider_document_and_external_url() {
        let (_, service, target) = fixture();
        let source: url::Url = "https://web.whatsapp.com/app/#conversation"
            .parse()
            .unwrap();
        let json = serde_json::json!({"chatplusExternalLink":1,"href":target.as_str()}).to_string();
        assert_eq!(
            anchor_message_target(&service, &source, &source, &json),
            Some(AnchorAction::Confirm(target))
        );
        let changed: url::Url = "https://web.whatsapp.com/app/#other".parse().unwrap();
        assert!(anchor_message_target(&service, &source, &changed, &json).is_none());
        for rejected in [
            "https://web.whatsapp.com.evil.test/app/#conversation",
            "http://web.whatsapp.com/app/#conversation",
            "https://user:secret@web.whatsapp.com/app/#conversation",
        ] {
            let current = rejected.parse().unwrap();
            assert!(anchor_message_target(&service, &source, &current, &json).is_none());
            assert!(anchor_message_target(&service, &current, &current, &json).is_none());
        }
    }

    #[test]
    fn tiktok_google_anchor_uses_local_guidance_only_for_a_live_validated_click() {
        let (mut settings, mut service, _) = fixture();
        service.provider = crate::providers::ProviderId::Tiktok;
        service.url = "https://www.tiktok.com/messages".into();
        service.web.tiktok_experimental = true;
        settings.services = vec![service.clone()];
        let source = "https://www.tiktok.com/login".parse().unwrap();
        let changed = "https://www.tiktok.com/messages".parse().unwrap();
        let foreign = "https://www.tiktok.com.example/login".parse().unwrap();
        let packet =
            |href: &str| serde_json::json!({"chatplusExternalLink":1,"href":href}).to_string();
        let href = "https://accounts.google.com/o/oauth2/v2/auth?state=sample";
        let json = packet(href);
        assert_eq!(
            anchor_message_target(&service, &source, &source, &json),
            Some(AnchorAction::TikTokSignInNotice)
        );
        assert!(!permitted(&settings, &service, &href.parse().unwrap()));
        assert!(anchor_message_target(&service, &source, &changed, &json).is_none());
        assert!(anchor_message_target(&service, &foreign, &foreign, &json).is_none());
        for href in [
            "https://user@accounts.google.com/o/oauth2/v2/auth",
            "https://www.facebook.com/v18.0/dialog/oauth?state=sample",
            "https://appleid.apple.com/auth/authorize?state=sample",
        ] {
            assert!(anchor_message_target(&service, &source, &source, &packet(href)).is_none());
        }
        let help = "https://accounts.google.com/help";
        assert_eq!(
            anchor_message_target(&service, &source, &source, &packet(help)),
            Some(AnchorAction::Confirm(help.parse().unwrap()))
        );
    }

    #[test]
    fn messenger_auth_document_help_links_require_the_exact_live_auth_source() {
        let (_, mut service, _) = fixture();
        service.provider = crate::providers::ProviderId::Messenger;
        service.url = "https://www.facebook.com/messages/".into();
        let source: url::Url = "https://accounts.google.com/v3/signin/identifier"
            .parse()
            .unwrap();
        let help: url::Url = "https://support.google.com/accounts/answer/synthetic"
            .parse()
            .unwrap();
        let json = serde_json::json!({"chatplusExternalLink":1,"href":help.as_str()}).to_string();
        assert_eq!(
            anchor_message_target(&service, &source, &source, &json),
            Some(AnchorAction::Confirm(help))
        );
        assert!(source_matches(&service, true, &source, &source));
        assert!(!navigation::provider_document(&service, &source));
        assert!(!service.provider.allows(&service.url, &source));

        let changed = "https://accounts.google.com/v3/signin/challenge/pwd"
            .parse()
            .unwrap();
        assert!(anchor_message_target(&service, &source, &changed, &json).is_none());
        assert!(!source_matches(&service, true, &source, &changed));
        for value in [
            "http://accounts.google.com/",
            "https://accounts.google.com:8443/",
            "https://accounts.google.com.evil.example/",
            "https://user:secret@accounts.google.com/",
            "https://support.google.com/",
        ] {
            let rejected = value.parse().unwrap();
            assert!(
                anchor_message_target(&service, &rejected, &rejected, &json).is_none(),
                "{value}"
            );
            assert!(
                !source_matches(&service, true, &rejected, &rejected),
                "{value}"
            );
        }
        service.provider = crate::providers::ProviderId::Whatsapp;
        assert!(anchor_message_target(&service, &source, &source, &json).is_none());
        assert!(!source_matches(&service, true, &source, &source));
    }

    #[test]
    fn anchor_bridge_cannot_open_provider_routes_attachments_or_non_web_targets() {
        let (_, mut service, _) = fixture();
        let source: url::Url = service.url.parse().unwrap();
        for href in [
            "https://web.whatsapp.com/app/?state=opaque",
            "blob:https://web.whatsapp.com/attachment-id",
            "about:blank",
            "javascript:alert(1)",
            "file:///C:/fixture.pdf",
            "https://user:secret@example.test/",
        ] {
            let json = serde_json::json!({"chatplusExternalLink":1,"href":href}).to_string();
            assert!(
                anchor_message_target(&service, &source, &source, &json).is_none(),
                "{href}"
            );
        }
        service.provider = crate::providers::ProviderId::Discord;
        service.url = "https://discord.com/app/".into();
        let source: url::Url = service.url.parse().unwrap();
        let json = serde_json::json!({"chatplusExternalLink":1,"href":"https://cdn.discordapp.com/attachments/1/2/report.pdf?signature=opaque"}).to_string();
        assert!(anchor_message_target(&service, &source, &source, &json).is_none());
        service.provider = crate::providers::ProviderId::Slack;
        service.url = "https://work.slack.com/".into();
        let source: url::Url = service.url.parse().unwrap();
        let json =
            serde_json::json!({"chatplusExternalLink":1,"href":"https://other.slack.com/client/"})
                .to_string();
        assert!(anchor_message_target(&service, &source, &source, &json).is_none());
    }

    #[test]
    fn anchor_bridge_payload_is_closed_bounded_and_does_not_accept_relative_or_replacement_fields()
    {
        let (_, service, _) = fixture();
        let source: url::Url = service.url.parse().unwrap();
        for value in [
            serde_json::json!({"chatplusExternalLink":0,"href":"https://example.test/"}),
            serde_json::json!({"chatplusExternalLink":"1","href":"https://example.test/"}),
            serde_json::json!({"chatplusExternalLink":1,"href":"/internal"}),
            serde_json::json!({"chatplusExternalLink":1,"href":null}),
            serde_json::json!({"chatplusExternalLink":1,"href":"https://example.test/","accepted":true}),
            serde_json::json!({"chatplusExternalLink":1,"href":"https://example.test/","source":"https://web.whatsapp.com/"}),
            serde_json::json!({"chatplusExternalLink":1,"href":format!("https://example.test/{}", "x".repeat(16_384))}),
        ] {
            assert!(
                anchor_message_target(&service, &source, &source, &value.to_string()).is_none()
            );
        }
        assert!(anchor_message_target(&service, &source, &source, &" ".repeat(65_537)).is_none());
        assert!(anchor_message_target(&service, &source, &source, "not JSON").is_none());
    }

    #[test]
    fn retained_url_is_rechecked_against_current_preference_and_service() {
        let (mut settings, service, url) = fixture();
        assert!(permitted(&settings, &service, &url));
        settings.services[0].web.block_external_links = true;
        assert!(!permitted(&settings, &service, &url));
        settings.services[0].web.block_external_links = false;
        settings.external_links = false;
        assert!(!permitted(&settings, &service, &url));
        settings.external_links = true;
        settings.services[0].enabled = false;
        assert!(!permitted(&settings, &service, &url));
        settings.services[0].enabled = true;
        settings.services[0].url = "https://discord.com/app/".into();
        assert!(!permitted(&settings, &service, &url));
        settings.services = vec![service.clone()];
        settings.services[0].id = "account-b".into();
        assert!(!permitted(&settings, &service, &url));
        settings.services.clear();
        assert!(!permitted(&settings, &service, &url));
    }

    #[test]
    fn credentials_and_non_web_schemes_cannot_enter_the_opener_path() {
        let (settings, service, _) = fixture();
        for input in [
            "https://user:secret@example.com/",
            "file:///C:/Windows/system32/cmd.exe",
            "javascript:alert(1)",
            "data:text/html,test",
            "blob:https://web.whatsapp.com/private",
            "ms-settings:notifications",
        ] {
            assert!(!permitted(&settings, &service, &input.parse().unwrap()));
        }
    }

    #[test]
    fn confirmed_provider_auth_routes_never_leave_their_session_through_the_opener() {
        let (mut settings, mut service, external) = fixture();
        service.provider = crate::providers::ProviderId::Messenger;
        service.url = "https://www.facebook.com/messages/".into();
        settings.services = vec![service.clone()];
        for input in [
            "https://www.facebook.com/messages/",
            "https://www.facebook.com/login.php?next=https%3A%2F%2Fwww.facebook.com%2Fmessages%2F",
            "https://www.facebook.com/dialog/oauth?client_id=example&state=opaque",
            "https://www.facebook.com/connect/login_success.html#access_token=example",
            "https://www.facebook.com/checkpoint/?next=%2Fmessages%2F",
            "https://accounts.google.com/o/oauth2/v2/auth?state=synthetic",
            "https://accounts.google.com/v3/signin/challenge/pwd",
        ] {
            let target = input.parse().unwrap();
            assert!(!permitted(&settings, &service, &target), "{input}");
            open_confirmed(true, &settings, &service, &target, |_| {
                panic!("provider authentication must stay in its WebView profile")
            })
            .unwrap();
        }
        let mut opened = Vec::new();
        open_confirmed(true, &settings, &service, &external, |target| {
            opened.push(target.to_owned());
            Ok(())
        })
        .unwrap();
        assert_eq!(opened, vec![external.as_str()]);
    }

    #[test]
    fn confirmed_authenticated_attachment_popups_never_use_the_system_opener() {
        let (mut settings, mut service, _) = fixture();
        service.provider = crate::providers::ProviderId::Discord;
        service.url = "https://discord.com/app/".into();
        settings.services = vec![service.clone()];
        for input in [
            "https://cdn.discordapp.com/attachments/1/2/report.pdf?ex=example",
            "https://media.discordapp.net/attachments/1/2/photo.png",
            "blob:https://discord.com/attachment-id",
        ] {
            let target = input.parse().unwrap();
            assert!(crate::downloads::attachment_popup(&service, &target));
            assert!(!permitted(&settings, &service, &target), "{input}");
            open_confirmed(true, &settings, &service, &target, |_| {
                panic!("authenticated attachments must keep their originating profile")
            })
            .unwrap();
        }
    }

    #[test]
    fn cancelled_or_failed_prompt_releases_only_its_own_pending_slot() {
        let mut slot = Some((
            "request-b",
            "https://example.com/retained?token=exact%2Fvalue",
        ));
        assert!(take_matching(&mut slot, |pending| pending.0 == "request-a").is_none());
        assert!(slot.is_some());
        let accepted = take_matching(&mut slot, |pending| pending.0 == "request-b").unwrap();
        assert_eq!(
            accepted.1,
            "https://example.com/retained?token=exact%2Fvalue"
        );
        assert!(slot.is_none());
        assert!(take_matching(&mut slot, |pending| pending.0 == "request-b").is_none());
        slot = Some(("request-c", "https://example.com/new"));
        assert!(take_matching(&mut slot, |pending| pending.0 == "request-b").is_none());
        assert_eq!(slot.unwrap().0, "request-c");
    }

    #[test]
    fn x_cancel_and_accept_allow_an_immediate_new_click_after_async_window_destruction() {
        let (settings, service, first_url) = fixture();
        for decision in ["x", "cancel", "accept"] {
            for next_url in [
                first_url.clone(),
                "https://example.com/second?value=%2F".parse().unwrap(),
            ] {
                let mut lifecycle = PromptLifecycle::default();
                assert!(lifecycle.reserve(model_prompt("first", &first_url, true)));
                let first = lifecycle
                    .retire(
                        "first",
                        |pending| pending.id == "first",
                        |pending| pending.creating || pending.window.is_some(),
                    )
                    .unwrap();
                assert_eq!(first.window, Some("first"));
                assert!(first.parent_disabled);
                let opened = std::cell::RefCell::new(Vec::new());
                let opener = |target: &str| {
                    opened.borrow_mut().push(target.to_owned());
                    Ok(())
                };
                open_confirmed(
                    decision == "accept",
                    &settings,
                    &service,
                    &first.url,
                    opener,
                )
                .unwrap();

                // The parent's next click is accepted while the old label still exists.
                assert!(lifecycle.reserve(model_prompt("second", &next_url, false)));
                assert!(!lifecycle.reserve(model_prompt("duplicate", &next_url, false)));
                assert_eq!(
                    lifecycle.creation_gate(|pending| pending.id == "second", true),
                    CreationGate::Waiting
                );
                assert!(lifecycle
                    .frontend_request(|pending| pending.id == "second", |pending| pending.creating)
                    .is_none());
                assert!(lifecycle
                    .retire("first", |pending| pending.id == "first", |_| true)
                    .is_none());

                // Destroyed can precede removal from Tauri's manager; both gates matter.
                lifecycle.destroyed("first");
                assert_eq!(
                    lifecycle.creation_gate(|pending| pending.id == "second", true),
                    CreationGate::Waiting
                );
                assert_eq!(
                    lifecycle.creation_gate(|pending| pending.id == "second", false),
                    CreationGate::Ready
                );
                let second = lifecycle.pending.as_mut().unwrap();
                second.creating = true;
                second.window = Some("second");
                second.parent_disabled = true;
                assert_eq!(
                    lifecycle
                        .frontend_request(
                            |pending| pending.id == "second",
                            |pending| pending.creating
                        )
                        .unwrap()
                        .url,
                    next_url
                );

                let second = lifecycle
                    .retire(
                        "second",
                        |pending| pending.id == "second",
                        |pending| pending.window.is_some(),
                    )
                    .unwrap();
                assert_eq!(second.window, Some("second"));
                assert!(second.parent_disabled);
                open_confirmed(true, &settings, &service, &second.url, opener).unwrap();
                assert_eq!(opened.borrow().last(), Some(&next_url.as_str().to_owned()));
                assert_eq!(
                    opened.borrow().len(),
                    if decision == "accept" { 2 } else { 1 }
                );
                lifecycle.destroyed("first");
                assert_eq!(lifecycle.retiring.as_deref(), Some("second"));
                lifecycle.destroyed("second");
                assert!(lifecycle.retiring.is_none());
            }
        }
    }

    #[test]
    fn cancelling_a_queued_successor_cannot_retire_or_restore_the_old_window() {
        let (_, _, url) = fixture();
        let mut lifecycle = PromptLifecycle::default();
        assert!(lifecycle.reserve(model_prompt("old", &url, true)));
        lifecycle
            .retire(
                "old",
                |pending| pending.id == "old",
                |pending| pending.window.is_some(),
            )
            .unwrap();
        assert!(lifecycle.reserve(model_prompt("queued", &url, false)));
        let queued = lifecycle
            .retire(
                "queued",
                |pending| pending.id == "queued",
                |pending| pending.creating || pending.window.is_some(),
            )
            .unwrap();
        assert_eq!(queued.window, None);
        assert!(!queued.parent_disabled);
        assert_eq!(lifecycle.retiring.as_deref(), Some("old"));
        lifecycle.destroyed("queued");
        assert_eq!(lifecycle.retiring.as_deref(), Some("old"));
        assert!(lifecycle.reserve(model_prompt("latest", &url, false)));
        lifecycle.destroyed("old");
        assert_eq!(
            lifecycle.creation_gate(|pending| pending.id == "latest", false),
            CreationGate::Ready
        );
    }

    #[test]
    fn a_prompt_shows_once_only_after_native_build_and_frontend_mount() {
        let mut shown = false;
        assert!(!mark_shown(false, true, &mut shown));
        assert!(!shown);
        assert!(!mark_shown(true, false, &mut shown));
        assert!(!shown);
        assert!(mark_shown(true, true, &mut shown));
        assert!(shown);
        assert!(!mark_shown(true, true, &mut shown));
    }

    #[test]
    fn prompt_payload_is_a_display_allowlist_not_a_settings_or_source_dump() {
        let payload = PromptPayload {
            request_id: "one-shot-request".into(),
            url: "https://example.com/exact?value=%2F".into(),
            origin: "https://example.com".into(),
            insecure_http: false,
            theme: state::Theme::Dark,
            language: state::Language::Pl,
        };
        let json = serde_json::to_value(payload).unwrap();
        assert_eq!(json.as_object().unwrap().len(), 6);
        assert_eq!(json["url"], "https://example.com/exact?value=%2F");
        assert_eq!(json["theme"], "dark");
        assert_eq!(json["language"], "pl");
        for forbidden in [
            "settings",
            "service",
            "sourceUrl",
            "credentials",
            "profile",
            "command",
        ] {
            assert!(json.get(forbidden).is_none());
        }
    }

    #[test]
    fn approval_requires_the_original_allowed_source_document() {
        let (_, service, _) = fixture();
        let original: url::Url = "https://web.whatsapp.com/".parse().unwrap();
        assert!(source_matches(&service, true, &original, &original));
        assert!(!source_matches(
            &service,
            true,
            &original,
            &"https://web.whatsapp.com/other".parse().unwrap()
        ));
        assert!(!source_matches(
            &service,
            true,
            &original,
            &"https://example.com/".parse().unwrap()
        ));
        let foreign: url::Url = "https://example.com/".parse().unwrap();
        assert!(!source_matches(&service, true, &foreign, &foreign));
        let blank: url::Url = "about:blank".parse().unwrap();
        assert!(!source_matches(&service, true, &blank, &blank));
        assert!(source_matches(&service, false, &blank, &blank));
        let foreign_blob: url::Url = "blob:https://example.com/attachment".parse().unwrap();
        assert!(!source_matches(
            &service,
            false,
            &foreign_blob,
            &foreign_blob
        ));
    }

    #[test]
    fn cancel_never_opens_and_accept_opens_the_exact_retained_url_once() {
        let (settings, service, url) = fixture();
        let opened = std::cell::RefCell::new(Vec::new());
        let opener = |target: &str| {
            opened.borrow_mut().push(target.to_owned());
            Ok(())
        };
        open_confirmed(false, &settings, &service, &url, opener).unwrap();
        assert!(opened.borrow().is_empty());
        open_confirmed(true, &settings, &service, &url, opener).unwrap();
        assert_eq!(*opened.borrow(), vec![url.as_str().to_owned()]);
    }

    #[test]
    fn accepting_a_stale_prompt_never_reopens_removed_or_changed_service() {
        let (mut settings, service, url) = fixture();
        settings.services.clear();
        open_confirmed(true, &settings, &service, &url, |_| panic!("must not open")).unwrap();
        settings.services.push(service.clone());
        settings.external_links = false;
        open_confirmed(true, &settings, &service, &url, |_| panic!("must not open")).unwrap();
        settings.external_links = true;
        assert!(open_confirmed(true, &settings, &service, &url, |_| Err(())).is_err());
    }
}
