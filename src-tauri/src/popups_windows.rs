use crate::providers::ServiceConfig;
use std::{
    cell::RefCell,
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use tauri::{
    webview::{NewWindowFeatures, NewWindowResponse},
    AppHandle,
};
use tauri_runtime::webview::NewWindowOpener;
use webview2_com::{
    CoTaskMemPWSTR, Microsoft::Web::WebView2::Win32::*, NewWindowRequestedEventHandler,
};
use windows::{
    core::{Interface, BOOL, PWSTR},
    Win32::{
        Foundation::HWND,
        UI::WindowsAndMessaging::{KillTimer, SetTimer, USER_TIMER_MINIMUM},
    },
};

// Keep COM references on the WebView's UI apartment. A one-shot UI callback
// creates the related window after NewWindowRequested returns, as required by
// WebView2's reentrancy rules. Repeated requests share the existing popup cap.
type Pending = Box<dyn FnOnce()>;
thread_local! { static PENDING: RefCell<HashMap<usize, Pending>> = RefCell::new(HashMap::new()); }

thread_local! { static CONNECTING: RefCell<HashMap<usize, ICoreWebView2NewWindowRequestedEventArgs>> = RefCell::new(HashMap::new()); }

unsafe extern "system" fn dispatch(_: HWND, _: u32, id: usize, _: u32) {
    let _ = KillTimer(None, id);
    let pending = PENDING.with(|requests| requests.borrow_mut().remove(&id));
    if let Some(run) = pending {
        run();
    }
}

struct Deferral(ICoreWebView2Deferral);
impl Drop for Deferral {
    fn drop(&mut self) {
        unsafe {
            let _ = self.0.Complete();
        }
    }
}

unsafe fn window_features(
    args: &ICoreWebView2NewWindowRequestedEventArgs,
    opener: NewWindowOpener,
) -> NewWindowFeatures {
    let (mut size, mut position) = (None, None);
    if let Ok(features) = args.WindowFeatures() {
        let mut has = BOOL::default();
        if features.HasSize(&mut has).is_ok() && has.as_bool() {
            let (mut w, mut h) = (0, 0);
            if features.Width(&mut w).is_ok() && features.Height(&mut h).is_ok() {
                size = Some(tauri::LogicalSize::new(w as f64, h as f64));
            }
        }
        if features.HasPosition(&mut has).is_ok() && has.as_bool() {
            let (mut x, mut y) = (0, 0);
            if features.Left(&mut x).is_ok() && features.Top(&mut y).is_ok() {
                position = Some(tauri::LogicalPosition::new(x as f64, y as f64));
            }
        }
    }
    NewWindowFeatures::new(size, position, opener)
}

pub(crate) unsafe fn attach(
    app: &AppHandle,
    service: &ServiceConfig,
    parent: &str,
    core: &ICoreWebView2,
    environment: ICoreWebView2Environment,
) {
    let app = app.clone();
    let service = service.clone();
    let parent = parent.to_owned();
    let _ = core.add_NewWindowRequested(
        &NewWindowRequestedEventHandler::create(Box::new(move |sender, args| {
            let (Some(sender), Some(args)) = (sender, args) else {
                return Ok(());
            };
            args.SetHandled(true)?;
            let Ok(frame) = args
                .cast::<ICoreWebView2NewWindowRequestedEventArgs3>()
                .and_then(|a| a.OriginalSourceFrameInfo())
                .and_then(|frame| frame.cast::<ICoreWebView2FrameInfo2>())
            else {
                return Ok(());
            };
            let mut kind = COREWEBVIEW2_FRAME_KIND_UNKNOWN;
            frame.FrameKind(&mut kind)?;
            if kind != COREWEBVIEW2_FRAME_KIND_MAIN_FRAME {
                return Ok(());
            }
            let mut raw = PWSTR::null();
            frame.Source(&mut raw)?;
            let Ok(source) = url::Url::parse(&CoTaskMemPWSTR::from(raw).to_string()) else {
                return Ok(());
            };
            if !crate::navigation::main_document(&service, &source, parent != "main")
                || !crate::services::configured(&app, &service)
            {
                return Ok(());
            }
            args.Uri(&mut raw)?;
            let Ok(target) = url::Url::parse(&CoTaskMemPWSTR::from(raw).to_string()) else {
                return Ok(());
            };
            if !super::allowed(&service, &target) {
                let mut user = BOOL::default();
                args.IsUserInitiated(&mut user)?;
                if user.as_bool() {
                    crate::external_links::request(&app, &service, &target, &parent);
                }
                return Ok(());
            }
            if PENDING.with(|requests| requests.borrow().len() >= super::MAX_POPUPS) {
                return Ok(());
            }
            let deferral = Deferral(args.GetDeferral()?);
            let id = SetTimer(None, 0, USER_TIMER_MINIMUM, Some(dispatch));
            if id == 0 {
                return Ok(());
            }
            let features = window_features(
                &args,
                NewWindowOpener {
                    webview: sender.clone(),
                    environment: environment.clone(),
                },
            );
            let service = service.clone();
            let app = app.clone();
            PENDING.with(|requests| {
                requests.borrow_mut().insert(
                    id,
                    Box::new(move || {
                        let _deferral = deferral;
                        let mut current = PWSTR::null();
                        if sender.Source(&mut current).is_err()
                            || url::Url::parse(&CoTaskMemPWSTR::from(current).to_string())
                                .ok()
                                .as_ref()
                                != Some(&source)
                        {
                            return;
                        }
                        if let NewWindowResponse::Create { window } =
                            super::request(&app, &service, &target, features)
                        {
                            CONNECTING.with(|requests| requests.borrow_mut().insert(id, args));
                            let connected = Arc::new(AtomicBool::new(false));
                            let done = connected.clone();
                            let attached = window.with_webview(move |platform| {
                                if let Ok(popup) = platform.controller().CoreWebView2() {
                                    if let Some(args) = CONNECTING
                                        .with(|requests| requests.borrow_mut().remove(&id))
                                    {
                                        done.store(
                                            args.SetNewWindow(&popup).is_ok(),
                                            Ordering::Release,
                                        );
                                    }
                                }
                            });
                            CONNECTING.with(|requests| requests.borrow_mut().remove(&id));
                            if attached.is_err() || !connected.load(Ordering::Acquire) {
                                let _ = window.destroy();
                            }
                        }
                    }),
                )
            });
            Ok(())
        })),
        &mut 0,
    );
}
