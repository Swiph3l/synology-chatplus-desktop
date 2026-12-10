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

fn literal_prefix(value: &str) -> String {
    let mut pattern = String::from("^");
    for c in value.chars() {
        if r".^$()*+?[]{}|\".contains(c) {
            pattern.push('\\');
        }
        pattern.push(c);
    }
    pattern
}

fn content_rules(service: &ServiceConfig, popup: bool) -> Option<String> {
    let mut rules = vec![json!({
        "trigger": {"url-filter":"^https?://", "resource-type":["top-document"]},
        "action":{"type":"block"}
    })];
    let mut allow = |pattern: String| {
        rules.push(json!({
            "trigger": {"url-filter":pattern, "url-filter-is-case-sensitive":true, "resource-type":["top-document"]},
            "action":{"type":"ignore-previous-rules"}
        }))
    };
    let configured = Url::parse(&service.url).ok()?;
    allow(format!(
        "{}/",
        literal_prefix(&configured.origin().ascii_serialization())
    ));
    if service.provider == ProviderId::Slack {
        allow("^https://([a-z0-9-]+[.])*slack[.]com/".into());
    }
    for origin in super::super::authentication_origins(service.provider) {
        allow(format!("{}/", literal_prefix(origin)));
    }
    for document in super::super::authentication_documents(service.provider) {
        allow(format!("{}([?#].*)?$", literal_prefix(document)));
    }
    if popup && service.provider == ProviderId::Discord {
        for host in ["cdn[.]discordapp[.]com", "media[.]discordapp[.]net"] {
            allow(format!(
                "^https://{host}/attachments/[^/?#]+/[^/?#]+/[^/?#]+([?#].*)?$"
            ));
        }
    }
    rules.push(json!({"trigger":{"url-filter":".*", "resource-type":["popup"], "load-context":["child-frame"]},
        "action":{"type":"block"}}));
    Some(Value::Array(rules).to_string())
}

#[cfg(test)]
#[test]
fn spotify_content_rules_preserve_facebook_login_paths_and_case_before_dispatch() {
    let spotify: ServiceConfig = serde_json::from_value(json!({
        "id":"spotify", "provider":"spotify", "name":"Spotify", "enabled":true, "url":"https://open.spotify.com/"
    })).unwrap();
    for popup in [false, true] {
        let rules: Vec<Value> =
            serde_json::from_str(&content_rules(&spotify, popup).unwrap()).unwrap();
        let patterns: Vec<_> = rules
            .iter()
            .filter_map(|rule| {
                let trigger = &rule["trigger"];
                let pattern = trigger["url-filter"].as_str()?;
                if !pattern.contains("facebook") {
                    return None;
                }
                assert_eq!(trigger["url-filter-is-case-sensitive"], true);
                assert_eq!(trigger["resource-type"], json!(["top-document"]));
                Some(pattern)
            })
            .collect();
        assert_eq!(
            patterns,
            [
                r"^https://www\.facebook\.com/v23\.0/dialog/oauth([?#].*)?$",
                r"^https://www\.facebook\.com/login\.php([?#].*)?$",
            ]
        );
    }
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
        let handle = app.clone();
        let ticket = crate::services::session_ticket(app, service);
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
                if response.is_main_frame_main_resource() {
                    let Some(resource) = response.response() else {
                        decision.ignore();
                        return true;
                    };
                    let target = resource.uri().and_then(|u| Url::parse(&u).ok());
                    if !target
                        .as_ref()
                        .is_some_and(|url| super::super::main_document(&service, url, popup))
                    {
                        decision.ignore();
                        return true;
                    }
                    if resource.status_code() >= 400
                        && ticket
                            .as_ref()
                            .is_some_and(|ticket| ticket.current(&handle))
                        && target.as_ref().is_some_and(|url| {
                            url.scheme() == "https"
                                && crate::downloads::attachment_popup(&service, url)
                        })
                    {
                        crate::downloads::event(&handle, &service.id, "failed", None);
                    }
                    let attachment = resource
                        .http_headers()
                        .and_then(|headers| headers.content_disposition())
                        .is_some_and(|(disposition, _)| {
                            disposition.eq_ignore_ascii_case("attachment")
                        });
                    if resource.status_code() < 400
                        && (attachment || !response.is_mime_type_supported())
                    {
                        decision.download();
                        return true;
                    }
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
