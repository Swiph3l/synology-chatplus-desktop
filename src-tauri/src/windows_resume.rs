use tauri::{Manager, Window};
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    UI::{
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{
            PBT_APMPOWERSTATUSCHANGE, PBT_APMRESUMEAUTOMATIC, WM_NCDESTROY, WM_POWERBROADCAST,
        },
    },
};

pub(crate) fn observe(window: &Window) {
    let host = window.clone();
    // Install once on this HWND's owner thread, including after onboarding.
    let _ = window.run_on_main_thread(move || {
        let Ok(hwnd) = host.hwnd() else { return };
        let app = Box::into_raw(Box::new(host.app_handle().clone()));
        unsafe {
            if !SetWindowSubclass(hwnd, Some(on_message), 1, app as usize).as_bool() {
                drop(Box::from_raw(app));
            }
        }
    });
}

unsafe extern "system" fn on_message(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    id: usize,
    reference: usize,
) -> LRESULT {
    let app = reference as *mut tauri::AppHandle;
    if message == WM_POWERBROADCAST && wparam.0 == PBT_APMRESUMEAUTOMATIC as usize {
        // A system wake does not establish user presence or connectivity.
        // Keep focus, selection and live provider documents intact.
        let handle = (*app).clone();
        tauri::async_runtime::spawn(async move {
            crate::service_layout::request(&handle, "system-resume");
            crate::performance::request(&handle);
            crate::platform::connectivity_returned(&handle);
        });
    } else if message == WM_POWERBROADCAST && wparam.0 == PBT_APMPOWERSTATUSCHANGE as usize {
        let handle = (*app).clone();
        tauri::async_runtime::spawn(async move { crate::performance::request(&handle) });
    } else if message == WM_NCDESTROY {
        // Installation transfers one Box to the subclass until final teardown.
        let _ = RemoveWindowSubclass(hwnd, Some(on_message), id);
        drop(Box::from_raw(app));
    }
    DefSubclassProc(hwnd, message, wparam, lparam)
}
