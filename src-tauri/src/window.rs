use crate::state::{self, Theme};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_window_state::{AppHandleExt, StateFlags, WindowExt};

pub(crate) fn geometry_flags() -> StateFlags {
    StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED
}

// Tao defers SW_MAXIMIZE until a hidden window is shown. Let Windows lay out
// the restored frame before creating its child without presenting an empty
// maximized workspace. Drop also reveals the frame on an early error.
#[cfg(windows)]
struct StartupCloak(tauri::Window);

#[cfg(windows)]
impl StartupCloak {
    fn set(hwnd: windows::Win32::Foundation::HWND, enabled: bool) -> windows::core::Result<()> {
        use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_CLOAK};
        let value = windows::core::BOOL::from(enabled);
        unsafe {
            DwmSetWindowAttribute(
                hwnd,
                DWMWA_CLOAK,
                std::ptr::from_ref(&value).cast(),
                size_of_val(&value) as u32,
            )
        }
    }

    fn for_maximized(window: &tauri::Window) -> Option<Self> {
        if !window.is_maximized().ok()? {
            return None;
        }
        let hwnd = window.hwnd().ok()?;
        Self::set(hwnd, true).ok()?;
        Some(Self(window.clone()))
    }
    fn present(self) {
        let handle = self.0.app_handle().clone();
        let _ = self.0.clone().run_on_main_thread(move || {
            crate::service_layout::synchronize(&handle, "presentation", true);
            drop(self);
        });
    }
}

#[cfg(windows)]
impl Drop for StartupCloak {
    fn drop(&mut self) {
        if let Ok(hwnd) = self.0.hwnd() {
            let _ = Self::set(hwnd, false);
        }
    }
}

pub fn is_foreground(app: &AppHandle) -> bool {
    app.get_window("main").is_some_and(|window| {
        foreground_state(
            frame_has_focus(&window),
            window.is_visible().unwrap_or(false),
            window.is_minimized().unwrap_or(true),
        )
    })
}

pub(crate) fn foreground_state(focused: bool, visible: bool, minimized: bool) -> bool {
    // Swiph3l: WebView focus may survive while ChatPlus is minimized, so an active
    // conversation cannot be treated as read without top-level window visibility.
    focused && visible && !minimized
}

fn frame_has_focus(window: &tauri::Window) -> bool {
    #[cfg(windows)]
    {
        // A child WebView owns keyboard focus, so Tao's frame focus flag can be
        // false even while this native top-level window is in the foreground.
        window.hwnd().is_ok_and(|hwnd| unsafe {
            windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow() == hwnd
        })
    }
    #[cfg(not(windows))]
    {
        window.is_focused().unwrap_or(false)
    }
}

pub fn focus(window: &tauri::Window) -> tauri::Result<()> {
    let hidden = !window.is_visible()?;
    let minimized = window.is_minimized()?;
    #[cfg(windows)]
    let cloak = (hidden && window.label() == "main")
        .then(|| StartupCloak::for_maximized(window))
        .flatten();
    if hidden {
        window.show()?;
    }
    if minimized {
        window.unminimize()?;
    }
    #[cfg(windows)]
    if (hidden || minimized) && window.label() == "main" {
        // Restore controllers hidden by the memory policy before MoveFocus.
        crate::performance::apply(window.app_handle(), true);
    }
    if !frame_has_focus(window) {
        window.set_focus()?;
    }
    if window.label() == "main" {
        crate::service_layout::request(window.app_handle(), "focus-or-restore");
        crate::performance::request(window.app_handle());
        if let Some(view) = crate::services::active(window.app_handle()) {
            view.set_focus()?;
        }
        crate::unread::sync_presentation(window.app_handle());
    }
    #[cfg(windows)]
    if let Some(cloak) = cloak {
        cloak.present();
    }
    Ok(())
}

pub fn activate_notification(app: &AppHandle, service_id: Option<&str>) -> Result<(), String> {
    // Swiph3l: Restoring/focusing and toast clicks never acknowledge a message;
    // only provider/view proof or an explicit supported read action can do so.
    open(app)?;
    let settings = state::current(app);
    if let Some(id) = notification_destination(&settings, service_id) {
        // The restored active service needs no preference write. Its provider
        // click remains usable even when an unchanged settings file is read-only.
        if settings.active_service.as_deref() != Some(id) {
            crate::services::activate(app, id)?;
        }
    }
    Ok(())
}

#[cfg(any(windows, target_os = "linux", test))]
pub(crate) fn activate_notification_for(
    app: &AppHandle,
    service: &crate::providers::ServiceConfig,
    bridge_id: u64,
    selected_at_click: Option<&str>,
    started: std::time::Instant,
) -> Result<crate::services::Activation, String> {
    // A delayed timer after sleep must not bring a stale account to the front.
    if started.elapsed() >= std::time::Duration::from_millis(750) {
        return Err("Notification activation timed out.".into());
    }
    crate::services::try_activate_configured(app, service, |settings| {
        crate::notification_bridge::activation_selection_current(
            selected_at_click,
            settings.active_service.as_deref(),
            &service.id,
        ) && crate::notification_bridge::current_bridge(app, &service.id, bridge_id)
    })
}

#[cfg(any(windows, target_os = "linux", test))]
pub(crate) fn retry_notification_focus(
    app: &AppHandle,
    retry: impl FnOnce(&AppHandle) + Send + 'static,
) {
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        let dispatcher = handle.clone();
        let _ = dispatcher.run_on_main_thread(move || retry(&handle));
    });
}

fn notification_destination<'a>(
    settings: &state::Settings,
    service_id: Option<&'a str>,
) -> Option<&'a str> {
    service_id.filter(|id| settings.services.iter().any(|s| s.id == *id && s.enabled))
}

pub fn show_main_window(app: &AppHandle) -> Result<bool, String> {
    let Some(window) = app.get_window("main") else {
        // First run has only the provider picker. A secondary launch restores
        // that existing window without creating a second onboarding session.
        if !state::current(app).onboarding_completed {
            if let Some(settings) = app.get_webview_window("settings") {
                focus(&settings.as_ref().window())
                    .map_err(|_| "Could not focus Chat+.".to_string())?;
                return Ok(true);
            }
        }
        return Ok(false);
    };
    focus(&window).map_err(|_| "Could not focus Chat+.".to_string())?;
    if !frame_has_focus(&window) {
        // Windows can refuse foreground activation after later user input.
        let _ = window.request_user_attention(Some(tauri::UserAttentionType::Informational));
    }
    #[cfg(debug_assertions)]
    eprintln!(
        "[single-instance] main window restored: visible={} minimized={} focused={}",
        window.is_visible().unwrap_or(false),
        window.is_minimized().unwrap_or(true),
        frame_has_focus(&window),
    );
    Ok(true)
}

pub fn open(app: &AppHandle) -> Result<(), String> {
    open_initial(app, false)
}

pub(crate) fn open_initial(app: &AppHandle, start_in_tray: bool) -> Result<(), String> {
    if show_main_window(app)? {
        return Ok(());
    }
    let settings = state::current(app);
    if !settings.onboarding_completed {
        return crate::shell::onboarding(app).map_err(|_| "Could not open setup.".into());
    }
    let builder = WebviewWindowBuilder::new(
        app,
        "main",
        WebviewUrl::App("index.html?page=services".into()),
    )
    .visible(false)
    .title(if cfg!(feature = "notification-diagnostics") {
        "Chat+ Desktop — Notification QA"
    } else {
        "Chat+ Desktop"
    })
    // Swiph3l: Leave room for the native title/menu frame on 1366x768 laptops; saved window geometry still restores normally.
    .inner_size(1280., 680.)
    .min_inner_size(900., 600.)
    .theme(settings.theme.native())
    .on_navigation(crate::navigation::local_settings);
    #[cfg(target_os = "linux")]
    let builder = builder.on_download(crate::downloads::deny_implicit);
    let window = builder
        .build()
        .map_err(|_| "Could not create desktop window.")?;
    #[cfg(target_os = "linux")]
    crate::service_layout::observe_gtk_room(window.as_ref())
        .map_err(|_| "Could not observe the GTK workspace allocation.")?;
    #[cfg(windows)]
    crate::windows_resume::observe(&window.as_ref().window());
    // In the unstable multi-WebView runtime the initial shell is given a
    // proportional resize handler. Its queued normal-size event can run after
    // the restored maximized layout. Give the same owner both rectangles.
    #[cfg(not(target_os = "linux"))]
    window
        .as_ref()
        .set_auto_resize(false)
        .map_err(|_| "Could not configure workspace layout.")?;
    crate::native_shortcuts::attach(app, window.as_ref())
        .map_err(|_| "Could not register desktop shortcuts.")?;
    let handle = app.clone();
    let event_window = window.clone();
    let was_minimized = std::sync::atomic::AtomicBool::new(false);
    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            let _ = handle.save_window_state(StateFlags::all());
            if state::current(&handle).close_to_tray {
                if event_window.hide().is_ok() {
                    api.prevent_close();
                    crate::unread::sync_presentation(&handle);
                    crate::performance::request(&handle);
                }
            } else {
                handle.exit(0);
            }
        }
        WindowEvent::Resized(_) => {
            // Avoid cloning settings just to inspect the tray preference on
            // every resize of a visible window.
            let minimized = event_window.is_minimized();
            if matches!(minimized, Ok(true)) && state::current(&handle).minimize_to_tray {
                was_minimized.store(true, std::sync::atomic::Ordering::Relaxed);
                let _ = event_window.hide();
                crate::unread::sync_presentation(&handle);
                crate::performance::request(&handle);
                return;
            }
            crate::service_layout::request(&handle, "resize");
            let Ok(minimized) = minimized else {
                crate::unread::sync_presentation(&handle);
                return;
            };
            if was_minimized.swap(minimized, std::sync::atomic::Ordering::Relaxed) != minimized {
                crate::unread::sync_presentation(&handle);
                crate::performance::request(&handle);
            } else {
                crate::unread::sync_resize(&handle);
            }
        }
        WindowEvent::ScaleFactorChanged { .. } => crate::service_layout::request(&handle, "dpi"),
        WindowEvent::Focused(_) => {
            crate::unread::sync_presentation(&handle);
            crate::performance::request(&handle);
        }
        WindowEvent::ThemeChanged(theme)
            if matches!(state::current(&handle).theme, Theme::System) =>
        {
            let color = crate::services::provider_background_color(&Theme::System, *theme);
            // Swiph3l: Shell chrome follows its local stylesheet; remote views retain provider colors.
            let _ = event_window.set_background_color(Some(crate::shell::background_color(
                *theme == tauri::Theme::Dark,
            )));
            for service in state::current(&handle)
                .services
                .iter()
                .filter(|s| s.provider.definition().theme)
            {
                if let Some(view) = handle.get_webview(&crate::services::label(&service.id)) {
                    let _ = view.set_background_color(Some(color));
                }
            }
        }
        _ => {}
    });
    // Register the resize/DPI listener before restoring or creating a child.
    // The state plugin still tracks and saves this window, with a single
    // explicit restore here so its on_window_ready hook cannot race creation.
    if window.restore_state(geometry_flags()).is_err() {
        eprintln!("[window] Could not restore saved geometry; using current client size.");
    }
    #[cfg(windows)]
    let cloak = (!start_in_tray)
        .then(|| StartupCloak::for_maximized(&window.as_ref().window()))
        .flatten();
    #[cfg(windows)]
    if cloak.is_some() {
        window
            .show()
            .map_err(|_| "Could not present restored window.")?;
    }
    crate::services::present_selected(app, !start_in_tray)?;
    apply_theme(app)?;
    if !start_in_tray {
        show_main_window(app)?
            .then_some(())
            .ok_or("Could not show Chat+.")?;
    }
    #[cfg(windows)]
    if let Some(cloak) = cloak {
        cloak.present();
    }
    crate::services::start_configured(app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_visibility_distinguishes_foreground_from_minimized_hidden_and_background() {
        assert!(foreground_state(true, true, false));
        assert!(!foreground_state(true, true, true));
        assert!(!foreground_state(true, false, false));
        assert!(!foreground_state(false, true, false));
    }

    #[test]
    fn notification_activation_targets_its_origin_and_ignores_removed_services() {
        for provider in [
            crate::providers::ProviderId::SynologyChatplus,
            crate::providers::ProviderId::SynologyChat,
            crate::providers::ProviderId::Discord,
            crate::providers::ProviderId::Whatsapp,
        ] {
            let mut settings = state::Settings::default();
            settings.services = ["selected", "origin"]
                .into_iter()
                .map(|id| crate::providers::ServiceConfig {
                    id: id.into(),
                    provider,
                    name: id.into(),
                    url: "https://example.com/chat/".into(),
                    enabled: true,
                    notifications: true,
                    notification_color: crate::providers::NotificationColor::Auto,
                    discord_indicator: Default::default(),
                    web: Default::default(),
                })
                .collect();
            for active in ["origin", "selected"] {
                settings.active_service = Some(active.into());
                assert_eq!(
                    notification_destination(&settings, Some("origin")),
                    Some("origin")
                );
                assert_eq!(
                    settings.active_service.as_deref(),
                    Some(active),
                    "routing alone must not acknowledge or mutate selection"
                );
            }
            assert_eq!(notification_destination(&settings, Some("missing")), None);
            assert_eq!(notification_destination(&settings, None), None);
            settings.services[1].enabled = false;
            assert_eq!(notification_destination(&settings, Some("origin")), None);
        }
    }
}
pub fn apply_theme(app: &AppHandle) -> Result<(), String> {
    let settings = state::current(app);
    for window in app.webview_windows().values() {
        if window.label() == "main" {
            continue;
        }
        if crate::popups::is_popup_label(window.label()) {
            // Swiph3l: Attachment/PDF pages own their document colors; only the
            // native loading surface follows ChatPlus, never remote page CSS.
            crate::popups::apply_popup_appearance(window, &settings.theme)
                .map_err(|_| "Could not update attachment window theme.")?;
            continue;
        }
        crate::shell::theme_window(window, &settings.theme)
            .map_err(|_| "Could not update window theme.")?;
        window
            .eval(&format!(
                "document.documentElement.dataset.theme = {}",
                serde_json::to_string(&settings.theme).unwrap()
            ))
            .map_err(|_| "Could not update page theme.")?;
    }
    if let Some(w) = app.get_window("main") {
        #[cfg(not(windows))]
        let theme = settings.theme.native();
        #[cfg(not(windows))]
        w.set_theme(theme)
            .map_err(|_| "Could not apply window theme.")?;
        // Swiph3l: Live set_theme on Windows can destabilize the native menu bar.
        // Keep the frame stable and apply theme through page/background updates.
        let system = w.theme().unwrap_or(tauri::Theme::Light);
        let shell_background = crate::shell::themed_background_color(&settings.theme, system);
        w.set_background_color(Some(shell_background))
            .map_err(|_| "Could not apply background.")?;
        for service in &settings.services {
            if !service.provider.definition().theme {
                continue;
            }
            let Some(view) = app.get_webview(&crate::services::label(&service.id)) else {
                continue;
            };
            view.set_background_color(Some(crate::services::provider_background_color(
                &settings.theme,
                system,
            )))
            .map_err(|_| "Could not apply provider background.")?;
            view.eval(&format!(
                "window.__chatplusSetTheme?.({})",
                serde_json::to_string(&settings.theme).unwrap()
            ))
            .map_err(|_| "Could not apply page theme.")?;
        }
        if let Some(rail) = app.get_webview("main") {
            let _ = rail.set_background_color(Some(shell_background));
            let _ = rail.eval(&format!(
                "document.documentElement.dataset.theme = {}",
                serde_json::to_string(&settings.theme).unwrap()
            ));
        }
    }
    Ok(())
}
