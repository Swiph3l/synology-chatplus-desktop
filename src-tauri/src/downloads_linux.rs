use super::{attachment_popup, event, names, AppHandle, Path, Reservation, ServiceConfig, Webview};
use gtk::{
    glib::translate::ToGlibPtr, prelude::*, FileChooserAction, FileChooserNative, ResponseType,
};
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
};
use tauri::Manager;
use webkit2gtk::{Download, DownloadExt, URIResponseExt, WebContextExt, WebViewExt};

extern "C" {
    fn chatplus_claim_gtk_download(download: *mut webkit2gtk::ffi::WebKitDownload);
}

thread_local! { static PICKERS: Cell<usize> = const { Cell::new(0) }; }
struct PickerSlot;
impl PickerSlot {
    fn acquire() -> Option<Self> {
        PICKERS.with(|count| {
            if count.get() >= 8 {
                return None;
            }
            count.set(count.get() + 1);
            Some(Self)
        })
    }
}
impl Drop for PickerSlot {
    fn drop(&mut self) {
        PICKERS.with(|count| count.set(count.get() - 1));
    }
}

struct Transfer {
    app: AppHandle,
    session: ServiceConfig,
    ticket: crate::services::LoadTicket,
    dialog: RefCell<Option<FileChooserNative>>,
    destination: RefCell<Option<Reservation>>,
    finished: Cell<bool>,
}

impl Transfer {
    fn current(&self) -> bool {
        self.ticket.current(&self.app) && crate::services::configured(&self.app, &self.session)
    }

    fn end(&self, state: &'static str) {
        if self.finished.replace(true) {
            return;
        }
        let destination = self.destination.borrow_mut().take();
        if self.current() {
            event(
                &self.app,
                &self.session.id,
                state,
                destination.as_ref().map(|reserved| reserved.0.as_path()),
            );
        }
        if let Some(dialog) = self.dialog.borrow_mut().take() {
            dialog.hide();
        }
    }

    fn choose(self: &Rc<Self>, download: &Download, suggested: &str) -> Option<()> {
        let response = download.response()?;
        let url = response.uri()?;
        let view = download.web_view()?;
        let local_data = url.starts_with("data:")
            && view
                .uri()
                .and_then(|source| url::Url::parse(&source).ok())
                .is_some_and(|source| self.session.provider.allows(&self.session.url, &source));
        if !self.current()
            || response.status_code() >= 400
            || !(local_data
                || (url.len() <= 16_384
                    && url::Url::parse(&url).is_ok_and(|url| {
                        self.session.provider.allows(&self.session.url, &url)
                            || attachment_popup(&self.session, &url)
                    })))
        {
            return None;
        }
        let parent = view.toplevel()?.downcast::<gtk::Window>().ok()?;
        let directory = self
            .app
            .path()
            .download_dir()
            .ok()
            .filter(|dir| dir.is_dir())
            .or_else(|| self.app.path().home_dir().ok())?;
        let proposed = Reservation(
            names()
                .lock()
                .ok()?
                .reserve_in(&directory, suggested, Path::try_exists)
                .ok()?,
        );
        let dialog = FileChooserNative::new(
            Some(&crate::i18n::t(&self.app, "downloads.saveAsTitle")),
            Some(&parent),
            FileChooserAction::Save,
            None,
            None,
        );
        dialog.set_modal(true);
        dialog.set_local_only(true);
        dialog.set_current_folder(&directory);
        dialog.set_current_name(proposed.0.file_name()?.to_str()?);
        let proposal = RefCell::new(Some((proposed, PickerSlot::acquire()?)));
        let state = Rc::downgrade(self);
        let weak_download = download.downgrade();
        dialog.connect_response(move |dialog, response| {
            let (Some(download), Some(state)) = (weak_download.upgrade(), state.upgrade()) else {
                return;
            };
            if response != ResponseType::Accept || !state.current() {
                state.end("cancelled");
                download.cancel();
                return;
            }
            let selected = dialog
                .filename()
                .filter(|path| path.try_exists().is_ok_and(|exists| !exists));
            let reserved = selected.and_then(|path| {
                let (proposal, _slot) = proposal.take()?;
                if proposal.0 == path {
                    Some(proposal)
                } else {
                    names()
                        .lock()
                        .ok()?
                        .reserve_selected(&path)
                        .ok()
                        .map(Reservation)
                }
            });
            let Some(chosen) = reserved else {
                state.end("failed");
                download.cancel();
                return;
            };
            let uri = gtk::gio::File::for_path(&chosen.0).uri();
            event(&state.app, &state.session.id, "requested", Some(&chosen.0));
            *state.destination.borrow_mut() = Some(chosen);
            state.dialog.borrow_mut().take();
            download.set_destination(&uri);
        });
        *self.dialog.borrow_mut() = Some(dialog.clone());
        dialog.show();
        Some(())
    }
}

pub fn attach(app: &AppHandle, view: &Webview, service: &ServiceConfig) -> tauri::Result<()> {
    let ticket = crate::services::session_ticket(app, service)
        .ok_or_else(|| std::io::Error::other("Attachment session changed."))?;
    let session = service.clone();
    let app = app.clone();
    view.with_webview(move |platform| {
        let web = platform.inner();
        let Some(context) = web.context() else { return };
        let weak = web.downgrade();
        let handler = context.connect_download_started(move |_, download| {
            // A related window shares this context. Only the matching native view
            // attaches handlers, so accounts cannot choose each other's paths.
            if !weak
                .upgrade()
                .zip(download.web_view())
                .is_some_and(|(own, source)| own == source)
            {
                return;
            }
            // This signal is emitted before WebKit requests any destination.
            unsafe { chatplus_claim_gtk_download(download.to_glib_none().0) };
            let state = Rc::new(Transfer {
                app: app.clone(),
                session: session.clone(),
                ticket: ticket.clone(),
                dialog: Default::default(),
                destination: Default::default(),
                finished: Cell::new(false),
            });
            download.set_allow_overwrite(false);
            let failed = state.clone();
            download.connect_failed(move |_, _| failed.end("failed"));
            let finished = state.clone();
            download.connect_finished(move |_| {
                let accepted = finished.destination.borrow().is_some();
                finished.end(if accepted { "completed" } else { "failed" });
            });
            download.connect_decide_destination(move |download, suggested| {
                let modern = unsafe {
                    (
                        webkit2gtk::ffi::webkit_get_major_version(),
                        webkit2gtk::ffi::webkit_get_minor_version(),
                    ) >= (2, 40)
                };
                if modern && state.choose(download, suggested).is_some() {
                    return true;
                }
                state.end("failed");
                download.cancel();
                true
            });
        });
        let handler = RefCell::new(Some(handler));
        web.connect_destroy(move |_| {
            if let Some(id) = handler.take() {
                context.disconnect(id);
            }
        });
    })
}
