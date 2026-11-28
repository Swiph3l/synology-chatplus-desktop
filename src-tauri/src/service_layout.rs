//! The shell reports the chrome around its service cell. GTK uses these insets
//! as overlay margins; other platforms convert them into a physical rectangle.
use serde::Deserialize;
use std::sync::Mutex;
#[cfg(not(target_os = "linux"))]
use tauri::Rect;
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize};

#[cfg(target_os = "linux")]
pub(crate) mod gtk_workspace {
    use super::{insets, Insets};
    use gtk::prelude::*;
    use tauri::Manager;

    fn overlay(parent: &gtk::Box) -> Option<gtk::Overlay> {
        parent
            .children()
            .into_iter()
            .find_map(|widget| widget.downcast::<gtk::Overlay>().ok())
    }

    fn margins(widget: &gtk::Widget, chrome: Insets) {
        let (start, end) = if widget.direction() == gtk::TextDirection::Rtl {
            (chrome.right, chrome.left)
        } else {
            (chrome.left, chrome.right)
        };
        widget.set_margin_start(start.round() as i32);
        widget.set_margin_end(end.round() as i32);
        widget.set_margin_top(chrome.top.round() as i32);
        widget.set_margin_bottom(chrome.bottom.round() as i32);
    }

    pub(crate) fn attach(view: &tauri::Webview) -> Result<(), String> {
        let shell = view.label() == "main";
        let chrome = insets(view.app_handle());
        let (tx, rx) = std::sync::mpsc::channel();
        view.with_webview(move |platform| {
            let widget: gtk::Widget = platform.inner().upcast();
            let ok = widget
                .parent()
                .and_then(|p| p.downcast::<gtk::Box>().ok())
                .is_some_and(|parent| {
                    // Tauri packs Linux children into its menu VBox. Let GTK allocate
                    // the shell once and position each provider over its content area.
                    if shell {
                        let stack = gtk::Overlay::new();
                        parent.pack_start(&stack, true, true, 0);
                        parent.remove(&widget);
                        stack.add(&widget);
                        stack.show();
                    } else if let Some(stack) = overlay(&parent) {
                        parent.remove(&widget);
                        widget.set_halign(gtk::Align::Fill);
                        widget.set_valign(gtk::Align::Fill);
                        margins(&widget, chrome);
                        stack.add_overlay(&widget);
                    } else {
                        return false;
                    }
                    true
                });
            let _ = tx.send(ok);
        })
        .map_err(|_| "Could not attach the workspace WebView.")?;
        if rx.recv() == Ok(true) {
            Ok(())
        } else {
            Err("Could not attach the workspace WebView to its GTK container.".into())
        }
    }

    pub(super) fn synchronize(window: &tauri::Window, chrome: Insets) {
        let Some(stack) = window.default_vbox().ok().and_then(|vbox| overlay(&vbox)) else {
            return;
        };
        let shell = stack.child();
        for widget in stack.children() {
            if shell.as_ref() != Some(&widget) {
                margins(&widget, chrome);
            }
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Insets {
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
}

impl Default for Insets {
    fn default() -> Self {
        // First paint, before the bundled services page has reported its grid.
        Self {
            left: 56.,
            top: 0.,
            right: 0.,
            bottom: 30.,
        }
    }
}

#[derive(Default)]
pub(crate) struct Layout(Mutex<State>);

impl Layout {
    pub(crate) fn with_rail(width: u16) -> Self {
        Self(Mutex::new(State {
            insets: Insets {
                left: f64::from(width),
                ..Insets::default()
            },
            ..State::default()
        }))
    }
}

#[derive(Default)]
struct State {
    insets: Insets,
    pending: Option<&'static str>,
    last: Option<&'static str>,
    #[cfg(not(target_os = "linux"))]
    shell_size: Option<PhysicalSize<u32>>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Bounds {
    pub(crate) position: PhysicalPosition<i32>,
    pub(crate) size: PhysicalSize<u32>,
}

impl Bounds {
    fn from_client(size: PhysicalSize<u32>, scale: f64, insets: Insets) -> Option<Self> {
        if !scale.is_finite() || scale <= 0. || !insets.valid() {
            return None;
        }
        let edge = |value: f64| (value * scale).round() as u32;
        let left = edge(insets.left);
        let top = edge(insets.top);
        let width = size
            .width
            .checked_sub(left)?
            .checked_sub(edge(insets.right))?;
        let height = size
            .height
            .checked_sub(top)?
            .checked_sub(edge(insets.bottom))?;
        if width == 0 || height == 0 {
            return None;
        }
        Some(Self {
            position: PhysicalPosition::new(i32::try_from(left).ok()?, i32::try_from(top).ok()?),
            size: PhysicalSize::new(width, height),
        })
    }

    pub(crate) fn initial_position(self, selected: bool) -> PhysicalPosition<i32> {
        if selected {
            self.position
        } else {
            PhysicalPosition::new(-1 - i32::try_from(self.size.width).unwrap_or(i32::MAX), 0)
        }
    }

    #[cfg(not(target_os = "linux"))]
    fn apply(self, view: &tauri::Webview, scale: f64, force: bool) -> bool {
        if !force
            && view.bounds().is_ok_and(|bounds| {
                bounds.position.to_physical::<i32>(scale) == self.position
                    && bounds.size.to_physical::<u32>(scale) == self.size
            })
        {
            return true;
        }
        view.set_bounds(Rect {
            position: self.position.into(),
            size: self.size.into(),
        })
        .is_ok()
    }
}

impl Insets {
    fn valid(self) -> bool {
        [self.left, self.top, self.right, self.bottom]
            .iter()
            .all(|n| n.is_finite() && *n >= 0.)
    }
}

fn insets(app: &AppHandle) -> Insets {
    app.state::<Layout>()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insets
}

pub(crate) fn initial(window: &tauri::Window) -> Option<Bounds> {
    Bounds::from_client(
        window.inner_size().ok()?,
        window.scale_factor().ok()?,
        insets(window.app_handle()),
    )
}

pub(crate) fn measured(app: &AppHandle, chrome: Insets) -> Result<(), String> {
    let window = app.get_window("main").ok_or("Window unavailable.")?;
    let size = window.inner_size().map_err(|_| "Window unavailable.")?;
    let scale = window.scale_factor().map_err(|_| "Window unavailable.")?;
    if Bounds::from_client(size, scale, chrome).is_none() {
        return Err("Invalid workspace viewport.".into());
    }
    app.state::<Layout>()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insets = chrome;
    request(app, "shell");
    Ok(())
}

pub(crate) fn request(app: &AppHandle, reason: &'static str) {
    let layout = app.state::<Layout>();
    if layout
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .pending
        .replace(reason)
        .is_some()
    {
        return;
    }
    let handle = app.clone();
    if app
        .run_on_main_thread(move || {
            let reason = handle
                .state::<Layout>()
                .0
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .pending
                .take();
            if let Some(reason) = reason {
                synchronize(&handle, reason, false);
            }
        })
        .is_err()
    {
        layout.0.lock().unwrap_or_else(|e| e.into_inner()).pending = None;
    }
}

#[cfg(target_os = "linux")]
fn synchronize(app: &AppHandle, reason: &'static str, _: bool) {
    if let Some(window) = app.get_window("main") {
        gtk_workspace::synchronize(&window, insets(app));
        app.state::<Layout>()
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .last = Some(reason);
    }
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn synchronize(app: &AppHandle, reason: &'static str, presenting: bool) {
    let layout = app.state::<Layout>();
    let (chrome, shell_size) = {
        let state = layout.0.lock().unwrap_or_else(|e| e.into_inner());
        (state.insets, state.shell_size)
    };
    let Some(window) = app.get_window("main") else {
        return;
    };
    if window.is_minimized().unwrap_or(true) {
        return;
    }
    let (Ok(size), Ok(scale)) = (window.inner_size(), window.scale_factor()) else {
        return;
    };
    if size.width == 0 || size.height == 0 || !scale.is_finite() || scale <= 0. {
        return;
    }
    // Let the shell reflow even if its old insets occupy the whole new
    // window. Its observer can then send the new, usable service cell.
    if presenting || shell_size != Some(size) {
        if let Some(shell) = app.get_webview("main") {
            let client = Bounds {
                position: PhysicalPosition::new(0, 0),
                size,
            };
            if client.apply(&shell, scale, true) {
                layout
                    .0
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .shell_size = Some(size);
            }
        }
    }
    let Some(viewport) = Bounds::from_client(size, scale, chrome) else {
        return;
    };
    for service in crate::state::current(app).services {
        if crate::services::reserved(app, &service.id) {
            continue;
        }
        if let Some(view) = app.get_webview(&crate::services::label(&service.id)) {
            viewport.apply(&view, scale, presenting);
        }
    }
    layout.0.lock().unwrap_or_else(|e| e.into_inner()).last = Some(reason);
}

pub(crate) fn diagnostic(app: &AppHandle) -> Option<String> {
    let window = app.get_window("main")?;
    let size = window.inner_size().ok()?;
    let scale = window.scale_factor().ok()?;
    let viewport = Bounds::from_client(size, scale, insets(app))?;
    let actual = crate::services::active(app).and_then(|view| view.bounds().ok());
    let last = app
        .state::<Layout>()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .last;
    Some(format!("Service layout: client {size:?} physical / {:?} logical, scale {scale}, viewport {viewport:?}, active controller {actual:?}, trigger {}", size.to_logical::<f64>(scale), last.unwrap_or("pending")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn client_edges_meet_the_shell_grid_at_each_scale() {
        for scale in [1., 1.25, 1.5, 2.] {
            for size in [PhysicalSize::new(1280, 680), PhysicalSize::new(1919, 1079)] {
                let rect = Bounds::from_client(size, scale, Insets::default()).unwrap();
                assert_eq!(rect.position.x, (56. * scale).round() as i32);
                assert_eq!(rect.position.x as u32 + rect.size.width, size.width);
                assert_eq!(rect.size.height, size.height - (30. * scale).round() as u32);
                assert_eq!(rect.initial_position(true), rect.position);
                assert!(rect.initial_position(false).x + (rect.size.width as i32) < 0);
            }
        }
    }

    #[test]
    fn measured_chrome_and_empty_or_invalid_viewports() {
        let chrome = Insets {
            left: 0.,
            top: 24.,
            right: 200.,
            bottom: 0.,
        };
        let rect = Bounds::from_client(PhysicalSize::new(900, 600), 1., chrome).unwrap();
        assert_eq!(rect.position, PhysicalPosition::new(0, 24));
        assert_eq!(rect.size, PhysicalSize::new(700, 576));
        for size in [PhysicalSize::new(0, 0), PhysicalSize::new(200, 600)] {
            assert!(Bounds::from_client(size, 1., chrome).is_none());
        }
        for scale in [0., f64::NAN, f64::INFINITY] {
            assert!(Bounds::from_client(PhysicalSize::new(900, 600), scale, chrome).is_none());
        }
    }
}
