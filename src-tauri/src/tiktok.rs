use tauri::{AppHandle, Emitter, Manager};
use url::Url;

const MESSAGES: &str = "https://www.tiktok.com/messages";
const FULL: &str = "https://www.tiktok.com/";
pub(crate) const MEDIA_SCRIPT: &str = include_str!("../../src/theme/providers/tiktok-media.js");

pub(crate) fn google_sign_in(provider: crate::providers::ProviderId, target: &Url) -> bool {
    provider == crate::providers::ProviderId::Tiktok
        && &target[..url::Position::AfterPath] == "https://accounts.google.com/o/oauth2/v2/auth"
}

pub(crate) fn sign_in_notice(app: &AppHandle, service: &crate::providers::ServiceConfig) {
    if crate::state::current(app).active_service.as_deref() == Some(service.id.as_str()) {
        let _ = app.emit_to("main", "tiktok-sign-in", &service.id);
    }
}

pub(crate) fn allows(target: &Url) -> bool {
    target.scheme() == "https"
        && target.host_str() == Some("www.tiktok.com")
        && target.port_or_known_default() == Some(443)
        && target.username().is_empty()
        && target.password().is_none()
}

pub(crate) fn entry(value: &str) -> Result<String, String> {
    let value = value.trim();
    if value.is_empty() {
        return Ok(MESSAGES.into());
    }
    let url = Url::parse(value).map_err(|_| "Invalid TikTok entry URL.")?;
    if !value.chars().any(|c| c.is_whitespace() || c == '\\')
        && allows(&url)
        && url.query().is_none()
        && url.fragment().is_none()
    {
        match url.path() {
            "/messages" | "/messages/" => return Ok(MESSAGES.into()),
            "/" => return Ok(FULL.into()),
            _ => {}
        }
    }
    Err("Choose TikTok Messages or the full TikTok site.".into())
}

pub(crate) fn sync_visibility(app: &AppHandle, settings: &crate::state::Settings) {
    use crate::providers::ProviderId;
    use std::sync::atomic::{AtomicU64, Ordering};
    let enabled = |s: &crate::providers::ServiceConfig| {
        s.enabled && s.provider == ProviderId::Tiktok && s.web.tiktok_experimental
    };
    if !settings.services.iter().any(enabled) {
        return;
    }
    // Re-read the current selection on the UI thread after queued switches.
    // Losing keyboard focus while the workspace is still visible is harmless.
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        static REVISION: AtomicU64 = AtomicU64::new(1);
        let current = crate::state::current(&handle);
        let Some(window) = handle.get_window("main") else { return; };
        let mut frame_visible = None;
        for service in current.services.iter().filter(|s| enabled(s)) {
            let Some(view) = handle.get_webview(&crate::services::label(&service.id)) else { continue; };
            let visible = frame_visible.get_or_insert_with(|| window.is_visible().unwrap_or(true) && !window.is_minimized().unwrap_or(false));
            let hidden = !*visible || current.active_service.as_deref() != Some(&service.id);
            let revision = REVISION.fetch_add(1, Ordering::Relaxed);
            let _ = view.eval(format!(
                "if (window.top === window && location.origin === 'https://www.tiktok.com') window.__chatplusTikTokPlayback?.({}, {}, {})",
                service.web.pause_background_video.unwrap_or(true), hidden, revision
            ));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_video_links_keep_the_account_window_and_external_confirmation_boundaries() {
        use crate::navigation::{external_anchor_target, main_document};
        let account: crate::providers::ServiceConfig = serde_json::from_value(serde_json::json!({
            "id": "video", "provider": "tiktok", "name": "TikTok", "url": MESSAGES,
            "enabled": true, "tiktokExperimental": true, "notifications": false
        }))
        .unwrap();
        let video =
            Url::parse("https://www.tiktok.com/@demo/video/123456789?lang=pl&_t=share#comments")
                .unwrap();
        for popup in [false, true] {
            assert!(main_document(&account, &video, popup));
        }
        assert!(external_anchor_target(&account, &video).is_none());
        assert!(entry(video.as_str()).is_err());
        for raw in [
            "https://vm.tiktok.com/example/?_t=share#comments",
            "https://vt.tiktok.com/example/",
            "https://www.tiktok.com.example/@demo/video/123456789",
            "https://www.tiktok.com:8443/@demo/video/123456789",
        ] {
            let link = Url::parse(raw).unwrap();
            assert!(!main_document(&account, &link, false));
            assert!(!main_document(&account, &link, true));
            assert_eq!(external_anchor_target(&account, &link).unwrap().url, raw);
        }
        for raw in [
            "tiktok://video/123456789",
            "https://user@www.tiktok.com/@demo/video/123456789",
        ] {
            let link = Url::parse(raw).unwrap();
            assert!(!main_document(&account, &link, false));
            assert!(!main_document(&account, &link, true));
            assert!(external_anchor_target(&account, &link).is_none());
        }
    }

    #[test]
    fn tiktok_entry_defaults_to_messages_and_allows_only_the_two_official_modes() {
        assert_eq!(entry("").unwrap(), MESSAGES);
        assert_eq!(
            entry("https://www.tiktok.com:443/messages/").unwrap(),
            MESSAGES
        );
        assert_eq!(entry("https://www.tiktok.com").unwrap(), FULL);
        assert!(allows(&Url::parse("https://www.tiktok.com/login").unwrap()));
        for value in [
            "http://www.tiktok.com/",
            "https://www.tiktok.com:444/",
            "https://www.tiktok.com.invalid/",
            "https://user@www.tiktok.com/",
            "https://www.tiktok.com/@someone",
            "https://www.tiktok.com/messages?q=1",
            "https://www.tiktok.com/#feed",
            "file:///messages",
            "https://tiktok.com/",
        ] {
            assert!(entry(value).is_err(), "{value}");
        }
    }
}
