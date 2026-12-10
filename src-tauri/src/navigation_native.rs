use crate::providers::ServiceConfig;
use tauri::{AppHandle, Webview};
use url::Url;

#[derive(Clone, Default)]
pub(crate) struct FramePolicy {
    #[cfg(not(windows))]
    installed: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

impl FramePolicy {
    pub fn navigate(
        &self,
        app: &AppHandle,
        service: &ServiceConfig,
        target: &Url,
        source: &str,
    ) -> bool {
        if !crate::services::configured(app, service) {
            return false;
        }
        let popup = source != "main";
        #[cfg(target_os = "macos")]
        let action =
            unsafe { chatplus_wk_action(std::sync::Arc::as_ptr(&self.installed) as usize) };
        #[cfg(target_os = "macos")]
        match action & 3 {
            2 => {
                return super::embedded_network_target(service, target)
                    || matches!(target.as_str(), "about:blank" | "about:srcdoc")
                    || (target.scheme() == "blob"
                        && crate::downloads::attachment_popup(service, target))
            }
            3 => {
                if action & 4 != 0 && !crate::popups::allowed(service, target) {
                    crate::external_links::request(app, service, target, source);
                }
                return crate::popups::allowed(service, target);
            }
            _ => {}
        }
        if crate::spotify_sign_in::block_google(app, service, target, source) {
            return false;
        }
        if super::main_document(service, target, popup) {
            return true;
        }
        #[cfg(target_os = "linux")]
        if !popup && self.installed.load(std::sync::atomic::Ordering::Acquire) {
            // WebKit's compiled top-document rule rejects an untrusted top
            // request before dispatch. Related GTK views can inherit the
            // opener's renderer configuration. Keep their strict action gate.
            return super::embedded_network_target(service, target);
        }
        #[cfg(target_os = "macos")]
        if trusted_main_link(action) {
            if !popup && crate::downloads::attachment_popup(service, target) {
                let _ = crate::downloads::open_attachment_popup(app, service, target);
            } else {
                crate::external_links::request(app, service, target, source);
            }
        }
        false
    }

    #[cfg(windows)]
    pub fn attach(
        &self,
        app: &AppHandle,
        view: &Webview,
        service: &ServiceConfig,
        source: &str,
    ) -> tauri::Result<()> {
        use webview2_com::Microsoft::Web::WebView2::Win32::*;
        use webview2_com::{
            CoTaskMemPWSTR, LaunchingExternalUriSchemeEventHandler, NavigationStartingEventHandler,
        };
        use windows::core::{Interface, PWSTR};
        let frame_service = service.clone();
        let service = service.clone();
        let source = source.to_owned();
        let app = app.clone();
        view.with_webview(move |platform| unsafe {
            let Ok(core) = platform.controller().CoreWebView2() else {
                return;
            };
            let _ = core.add_FrameNavigationStarting(
                &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                    if let Some(args) = args {
                        let mut raw = PWSTR::null();
                        args.Uri(&mut raw)?;
                        let url = Url::parse(&CoTaskMemPWSTR::from(raw).to_string());
                        let allowed = url.is_ok_and(|url| {
                            super::embedded_network_target(&frame_service, &url)
                                || matches!(url.as_str(), "about:blank" | "about:srcdoc")
                                || (url.scheme() == "blob"
                                    && crate::downloads::attachment_popup(&frame_service, &url))
                        });
                        if !allowed {
                            args.SetCancel(true)?;
                        }
                    }
                    Ok(())
                })),
                &mut 0,
            );
            if let Ok(advanced) = core.cast::<ICoreWebView2_18>() {
                let _ = advanced.add_LaunchingExternalUriScheme(
                    &LaunchingExternalUriSchemeEventHandler::create(Box::new(|_, args| {
                        if let Some(args) = args {
                            args.SetCancel(true)?;
                        }
                        Ok(())
                    })),
                    &mut 0,
                );
            }
            crate::popups::windows_popup::attach(
                &app,
                &service,
                &source,
                &core,
                platform.environment(),
            );
        })
    }

    #[cfg(target_os = "macos")]
    pub fn attach(
        &self,
        app: &AppHandle,
        view: &Webview,
        service: &ServiceConfig,
        _: &str,
    ) -> tauri::Result<()> {
        let identity = std::sync::Arc::as_ptr(&self.installed) as usize;
        let session = crate::downloads::macos::Session::new(app, service);
        view.with_webview(move |platform| unsafe {
            chatplus_install_wk_navigation(
                platform.inner(),
                identity,
                Box::into_raw(session).cast(),
            )
        })
    }
}

// WK's target scope is separate from its source-frame/LinkActivated flag.
// WebView2's URL-only callback and WebKitGTK's unclassified action never
// manufacture a related window. Their trusted anchors use the browser path.
#[cfg(any(target_os = "macos", test))]
fn trusted_main_link(action: u32) -> bool {
    action == (1 | 4)
}

#[cfg(test)]
#[test]
fn only_a_main_source_link_to_the_main_frame_can_reroute_an_attachment() {
    for action in 0..8 {
        assert_eq!(trusted_main_link(action), action == 5);
    }
}

#[cfg(target_os = "macos")]
extern "C" {
    fn chatplus_install_wk_navigation(
        view: *mut std::ffi::c_void,
        identity: usize,
        session: *mut std::ffi::c_void,
    );
    fn chatplus_wk_action(identity: usize) -> u32;
}

#[cfg(target_os = "linux")]
#[path = "navigation_linux.rs"]
mod linux;
