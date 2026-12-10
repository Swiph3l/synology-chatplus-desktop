use super::{attachment_popup, event, safe_filename, AppHandle, ServiceConfig};
use std::ffi::{c_char, CStr, CString};
use std::path::Path;

pub(crate) struct Session {
    app: AppHandle,
    service: ServiceConfig,
    ticket: Option<crate::services::LoadTicket>,
}

impl Session {
    pub(crate) fn new(app: &AppHandle, service: &ServiceConfig) -> Box<Self> {
        Box::new(Self {
            app: app.clone(),
            service: service.clone(),
            ticket: crate::services::session_ticket(app, service),
        })
    }

    fn current(&self) -> bool {
        self.ticket
            .as_ref()
            .is_some_and(|ticket| ticket.current(&self.app))
            && crate::services::configured(&self.app, &self.service)
    }
}

// These callbacks are private to the native WKNavigationDelegate. The delegate
// owns the boxed session and passes only NSURL or NSSavePanel-derived strings.
#[no_mangle]
unsafe extern "C" fn chatplus_wk_drop_session(session: *mut Session) {
    drop(Box::from_raw(session));
}

#[no_mangle]
unsafe extern "C" fn chatplus_wk_download_allowed(
    session: &Session,
    target: *const c_char,
) -> bool {
    if !session.current() || target.is_null() {
        return false;
    }
    let Ok(target) = CStr::from_ptr(target).to_str() else {
        return false;
    };
    target.len() <= 16_384
        && url::Url::parse(target).is_ok_and(|url| {
            session.service.provider.allows(&session.service.url, &url)
                || attachment_popup(&session.service, &url)
        })
}

#[no_mangle]
unsafe extern "C" fn chatplus_wk_attachment_error(session: &Session, target: *const c_char) {
    if !target.is_null() && session.current() {
        let is_attachment = CStr::from_ptr(target)
            .to_str()
            .ok()
            .filter(|value| value.len() <= 16_384)
            .and_then(|value| url::Url::parse(value).ok())
            .is_some_and(|url| url.scheme() == "https" && attachment_popup(&session.service, &url));
        if is_attachment {
            event(&session.app, &session.service.id, "failed", None);
        }
    }
}

#[no_mangle]
unsafe extern "C" fn chatplus_wk_download_name(name: *const c_char) -> *mut c_char {
    if name.is_null() {
        return std::ptr::null_mut();
    }
    CStr::from_ptr(name)
        .to_str()
        .ok()
        .and_then(|name| safe_filename(name).ok())
        .and_then(|name| CString::new(name.trim_start_matches('.')).ok())
        .map_or(std::ptr::null_mut(), CString::into_raw)
}

#[no_mangle]
extern "C" fn chatplus_wk_download_title(session: &Session) -> *mut c_char {
    CString::new(crate::i18n::t(&session.app, "downloads.saveAsTitle"))
        .map_or(std::ptr::null_mut(), CString::into_raw)
}

#[no_mangle]
unsafe extern "C" fn chatplus_wk_free_name(name: *mut c_char) {
    drop(CString::from_raw(name));
}

#[no_mangle]
unsafe extern "C" fn chatplus_wk_download_status(
    session: &Session,
    code: u8,
    path: *const c_char,
) -> bool {
    if !session.current() {
        return false;
    }
    let state = match code {
        0 => return true,
        1 => "requested",
        2 => "completed",
        3 => "cancelled",
        4 => "failed",
        _ => return false,
    };
    let path = if path.is_null() {
        None
    } else {
        CStr::from_ptr(path).to_str().ok().map(Path::new)
    };
    event(&session.app, &session.service.id, state, path);
    true
}
