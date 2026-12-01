use super::{AppHandle, FramePolicy, ServiceConfig, Url, Webview};
use crate::providers::ProviderId;
use gtk::glib::{object::Cast, translate::ToGlibPtr};
use serde_json::{json, Value};
use std::{
    ffi::{c_char, c_void, CString},
    os::unix::ffi::OsStrExt,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use tauri::Manager;
use webkit2gtk::{
    PolicyDecisionExt, PolicyDecisionType, ResponsePolicyDecision, ResponsePolicyDecisionExt,
    URIResponseExt, WebViewExt,
};

extern "C" {
    fn chatplus_install_gtk_navigation(
        view: *mut c_void,
        path: *const c_char,
        name: *const c_char,
        rules: *const c_char,
        entry: *const c_char,
        state: *const AtomicBool,
        finished: extern "C" fn(*const AtomicBool, i32),
    );
}

extern "C" fn filter_ready(state: *const AtomicBool, installed: i32) {
    // Exactly one retained reference is handed to WebKit's completion.
    let state = unsafe { Arc::from_raw(state) };
    state.store(installed != 0, Ordering::Release);
}

fn origin_pattern(origin: &str) -> String {
    let mut pattern = String::from("^");
    for c in origin.chars() {
        if r".^$()*+?[]{}|\".contains(c) {
            pattern.push('\\');
        }
        pattern.push(c);
    }
    pattern.push('/');
    pattern
}

fn content_rules(service: &ServiceConfig, popup: bool) -> Option<String> {
    let mut rules = vec![json!({
        "trigger": {"url-filter":"^https?://", "resource-type":["top-document"]},
        "action":{"type":"block"}
    })];
    let mut allow = |pattern: String| {
        rules.push(json!({
            "trigger": {"url-filter":pattern, "resource-type":["top-document"]},
            "action":{"type":"ignore-previous-rules"}
        }))
    };
    let configured = Url::parse(&service.url).ok()?;
    allow(origin_pattern(&configured.origin().ascii_serialization()));
    if service.provider == ProviderId::Slack {
        allow("^https://([a-z0-9-]+[.])*slack[.]com/".into());
    }
    for origin in super::super::authentication_origins(service.provider) {
        allow(origin_pattern(origin));
    }
    if popup && service.provider == ProviderId::Discord {
        for host in ["cdn[.]discordapp[.]com", "media[.]discordapp[.]net"] {
            allow(format!("^https://{host}/attachments/[^/]+/[^/]+/[^/?#]+"));
        }
    }
    rules.push(json!({"trigger":{"url-filter":".*", "resource-type":["popup"], "load-context":["child-frame"]},
        "action":{"type":"block"}}));
    Some(Value::Array(rules).to_string())
}

impl FramePolicy {
    pub fn attach(
        &self,
        app: &AppHandle,
        view: &Webview,
        service: &ServiceConfig,
        source: &str,
    ) -> tauri::Result<()> {
        self.install(app, view, service, source, None)
    }
    pub fn install(
        &self,
        app: &AppHandle,
        view: &Webview,
        service: &ServiceConfig,
        source: &str,
        entry: Option<&Url>,
    ) -> tauri::Result<()> {
        let popup = source != "main";
        let path = app.path().app_cache_dir()?.join("navigation-rules");
        let invalid = || std::io::Error::other("Invalid local WebKit navigation configuration.");
        let path = CString::new(path.as_os_str().as_bytes()).map_err(|_| invalid())?;
        let name = CString::new(format!(
            "{}-{}",
            service.id,
            if popup { "popup" } else { "service" }
        ))
        .map_err(|_| invalid())?;
        let rules = content_rules(service, popup)
            .and_then(|r| CString::new(r).ok())
            .ok_or_else(invalid)?;
        let entry = entry
            .map(|url| CString::new(url.as_str()))
            .transpose()
            .map_err(|_| invalid())?;
        let installed = self.installed.clone();
        let service = service.clone();
        view.with_webview(move |platform| {
            let gtk = platform.inner();
            gtk.connect_decide_policy(move |_, decision, kind| {
                if kind != PolicyDecisionType::Response {
                    return false;
                }
                let Some(response) = decision.downcast_ref::<ResponsePolicyDecision>() else {
                    decision.ignore();
                    return true;
                };
                if response.is_main_frame_main_resource()
                    && !response
                        .response()
                        .and_then(|r| r.uri())
                        .and_then(|u| Url::parse(&u).ok())
                        .is_some_and(|url| super::super::main_document(&service, &url, popup))
                {
                    decision.ignore();
                    return true;
                }
                false
            });
            unsafe {
                let ptr: *mut webkit2gtk::ffi::WebKitWebView = gtk.to_glib_none().0;
                chatplus_install_gtk_navigation(
                    ptr.cast(),
                    path.as_ptr(),
                    name.as_ptr(),
                    rules.as_ptr(),
                    entry.as_ref().map_or(std::ptr::null(), |url| url.as_ptr()),
                    Arc::into_raw(installed),
                    filter_ready,
                );
            }
        })
    }
}
