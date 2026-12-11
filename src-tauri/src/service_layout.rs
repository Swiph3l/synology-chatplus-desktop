//! The shell reports the chrome around its service cell in logical pixels.
use serde::Deserialize;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, Rect};

#[cfg(target_os = "linux")]
pub(crate) fn observe_gtk_room(shell: &tauri::Webview) -> tauri::Result<()> {
    use gtk::prelude::*;
    use std::cell::Cell;

    let app = shell.app_handle().clone();
    shell.with_webview(move |platform| {
        let previous = Cell::new((0, 0));
        platform
            .inner()
            .connect_size_allocate(move |_, allocation| {
                let room = (allocation.width(), allocation.height());
                if room.0 > 1 && room.1 > 1 && previous.replace(room) != room {
                    // Tauri sizes its full-window shell in the GtkFixed allocation pass.
                    // Apply the provider rectangles after GTK finishes that pass.
                    let app = app.clone();
                    gtk::glib::idle_add_local_once(move || request(&app, "gtk-allocation"));
                }
            });
    })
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

fn workspace_size(window: &tauri::Window) -> Option<PhysicalSize<u32>> {
    #[cfg(target_os = "linux")]
    {
        // The shell fills Tauri's native container, below the menu and decorations.
        window.app_handle().get_webview("main")?.size().ok()
    }
    #[cfg(not(target_os = "linux"))]
    window.inner_size().ok()
}

pub(crate) fn initial(window: &tauri::Window) -> Option<Bounds> {
    Bounds::from_client(
        workspace_size(window)?,
        window.scale_factor().ok()?,
        insets(window.app_handle()),
    )
}

pub(crate) fn measured(app: &AppHandle, chrome: Insets) -> Result<(), String> {
    let window = app.get_window("main").ok_or("Window unavailable.")?;
    let size = workspace_size(&window).ok_or("Window unavailable.")?;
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

pub(crate) fn synchronize(app: &AppHandle, reason: &'static str, presenting: bool) {
    let layout = app.state::<Layout>();
    let state = layout.0.lock().unwrap_or_else(|e| e.into_inner());
    let chrome = state.insets;
    #[cfg(not(target_os = "linux"))]
    let shell_size = state.shell_size;
    drop(state);
    let Some(window) = app.get_window("main") else {
        return;
    };
    if window.is_minimized().unwrap_or(true) {
        return;
    }
    let (Some(size), Ok(scale)) = (workspace_size(&window), window.scale_factor()) else {
        return;
    };
    if size.width == 0 || size.height == 0 || !scale.is_finite() || scale <= 0. {
        return;
    }
    // Let the shell reflow even if its old insets occupy the whole new
    // window. Its observer can then send the new, usable service cell.
    #[cfg(not(target_os = "linux"))]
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
    let size = workspace_size(&window)?;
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
