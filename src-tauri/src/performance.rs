//! Memory hints affect only live native children. Service identity, notification
//! policy, provider scripts, and cookie stores remain owned by their existing components.
use crate::{providers::ServiceConfig, state::Settings};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    sync::atomic::{AtomicBool, Ordering},
};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Profile {
    Performance,
    #[default]
    Balanced,
    Eco,
    Custom,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum BackgroundPolicy {
    #[default]
    Inherit,
    AlwaysActive,
    Optimized,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Preferences {
    pub profile: Profile,
    pub smart_startup: bool,
    pub battery_aware: bool,
    pub reduced_motion: bool,
    pub optimize_background: bool,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            profile: Profile::Balanced,
            smart_startup: true,
            battery_aware: false,
            reduced_motion: false,
            optimize_background: true,
        }
    }
}

impl Preferences {
    fn effective(&self, battery: Option<bool>) -> Profile {
        if self.profile == Profile::Balanced && self.battery_aware && battery == Some(true) {
            Profile::Eco
        } else {
            self.profile
        }
    }

    fn low(
        &self,
        profile: Profile,
        policy: BackgroundPolicy,
        priority: bool,
        selected: bool,
        visible_host: bool,
    ) -> bool {
        if selected && (visible_host || profile != Profile::Eco) {
            return false;
        }
        match policy {
            BackgroundPolicy::AlwaysActive => false,
            BackgroundPolicy::Optimized => true,
            BackgroundPolicy::Inherit if priority => false,
            BackgroundPolicy::Inherit => match profile {
                Profile::Performance => false,
                Profile::Balanced | Profile::Eco => true,
                Profile::Custom => self.optimize_background,
            },
        }
    }

    #[cfg(any(windows, test))]
    fn shell_low(&self, profile: Profile, visible: bool) -> bool {
        !visible && self.low(profile, BackgroundPolicy::Inherit, false, false, false)
    }

    #[cfg(any(windows, test))]
    fn selected_visible_when_hidden(
        &self,
        profile: Profile,
        policy: BackgroundPolicy,
        priority: bool,
        quiet_and_idle: bool,
    ) -> bool {
        !quiet_and_idle || !self.low(profile, policy, priority, false, false)
    }
}

fn on_battery() -> Option<bool> {
    #[cfg(windows)]
    {
        use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
        let mut power = SYSTEM_POWER_STATUS::default();
        unsafe { GetSystemPowerStatus(&mut power) }.ok()?;
        if power.BatteryFlag == 255 || power.BatteryFlag & 128 != 0 {
            return None;
        }
        match power.ACLineStatus {
            0 => Some(true),
            1 => Some(false),
            _ => None,
        }
    }
    #[cfg(not(windows))]
    {
        None
    }
}

fn visible_host(app: &AppHandle) -> bool {
    // Unknown visibility keeps the selected child on its normal target.
    app.get_window("main")
        .is_none_or(|w| w.is_visible().unwrap_or(true) && !w.is_minimized().unwrap_or(false))
}

#[derive(Default)]
pub struct Engine {
    queued: AtomicBool,
    motion: std::sync::Mutex<Option<bool>>,
    #[cfg(windows)]
    revision: std::sync::atomic::AtomicU64,
    #[cfg(windows)]
    hidden_generation: std::sync::atomic::AtomicU64,
}
pub fn reduced_motion(app: &AppHandle) -> bool {
    let prefs = crate::state::current(app).performance;
    prefs.reduced_motion || prefs.effective(on_battery()) == Profile::Eco
}

pub fn request(app: &AppHandle) {
    let Some(engine) = app.try_state::<Engine>() else {
        return;
    };
    if engine.queued.swap(true, Ordering::AcqRel) {
        return;
    }
    // Audio observers can run inside with_webview while Wry holds its window
    // ID mutex. Dispatch from a worker so the UI handles this after the callback.
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let handle = app.clone();
        if app.run_on_main_thread(move || refresh(&handle)).is_err() {
            app.state::<Engine>().queued.store(false, Ordering::Release);
        }
    });
}

fn refresh(app: &AppHandle) {
    let engine = app.state::<Engine>();
    engine.queued.store(false, Ordering::Release);
    #[cfg(windows)]
    apply(app, visible_host(app));
    let reduced = reduced_motion(app);
    let changed_motion = engine
        .motion
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .replace(reduced)
        != Some(reduced);
    if changed_motion {
        for label in [
            "main",
            "settings",
            "about",
            "license",
            "update",
            "external-link",
            "fixture",
        ] {
            if app.get_webview(label).is_some() {
                let _ = app.emit_to(label, "shell-motion", reduced);
            }
        }
    }
    changed(app);
}

pub(crate) fn changed(app: &AppHandle) {
    if app.get_webview("settings").is_some() {
        let _ = app.emit_to("settings", "performance-changed", ());
    }
}

#[cfg(windows)]
fn memory_target(
    controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    low: bool,
) -> windows::core::Result<bool> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW as LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL as NORMAL,
    };
    use windows::core::Interface;

    unsafe {
        let core = controller.CoreWebView2()?.cast::<ICoreWebView2_19>()?;
        let target = if low { LOW } else { NORMAL };
        let mut observed = Default::default();
        core.MemoryUsageTargetLevel(&mut observed)?;
        if observed != target {
            core.SetMemoryUsageTargetLevel(target)?;
            core.MemoryUsageTargetLevel(&mut observed)?;
        }
        Ok(observed == LOW)
    }
}

#[cfg(windows)]
fn controller_visibility(
    controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    visible: bool,
) -> windows::core::Result<bool> {
    let mut actual = windows::core::BOOL::default();
    unsafe {
        controller.IsVisible(&mut actual)?;
        if actual.as_bool() == visible {
            return Ok(false);
        }
        controller.SetIsVisible(visible)?;
    }
    Ok(true)
}

#[cfg(windows)]
pub(crate) fn apply(app: &AppHandle, visible: bool) {
    let settings = crate::state::current(app);
    let revision = app
        .state::<Engine>()
        .revision
        .fetch_add(1, Ordering::AcqRel)
        + 1;
    let profile = settings.performance.effective(on_battery());
    // Hiding the host HWND does not hide the WebView2 controller. The local
    // shell has no media or service connection to keep painting in the tray.
    if let Some(shell) = app.get_webview("main") {
        let handle = app.clone();
        let low = settings.performance.shell_low(profile, visible);
        let _ = shell.with_webview(move |platform| {
            if handle.state::<Engine>().revision.load(Ordering::Acquire) == revision {
                let controller = platform.controller();
                let _ = controller_visibility(&controller, visible);
                let _ = memory_target(&controller, low);
            }
        });
    }
    for service in settings.services.iter().filter(|s| s.enabled) {
        let selected = settings.active_service.as_deref() == Some(service.id.as_str());
        let priority = settings.notification_policy.priority(&service.id);
        let low = settings.performance.low(
            profile,
            service.web.background_policy,
            priority,
            selected,
            visible,
        );
        let Some((ticket, actual, eligible)) = crate::services::memory_state(app, service) else {
            continue;
        };
        let low = low && eligible;
        // Service switches already hide other children. Keep protected
        // sessions on their existing visibility and memory policy when the
        // host is minimized, and restore the selected child on presentation.
        let show = visible
            || settings.performance.selected_visible_when_hidden(
                profile,
                service.web.background_policy,
                priority,
                eligible,
            );
        if !selected && actual == Some(low) {
            continue;
        }
        let Some(view) = app.get_webview(&crate::services::label(&service.id)) else {
            continue;
        };
        let handle = app.clone();
        let id = service.id.clone();
        let _ = view.with_webview(move |platform| {
            if handle.state::<Engine>().revision.load(Ordering::Acquire) != revision
                || !ticket.current(&handle)
            {
                return;
            }
            let controller = platform.controller();
            if selected
                && crate::state::current(&handle).active_service.as_deref() == Some(id.as_str())
            {
                let engine = handle.state::<Engine>();
                let hidden_here =
                    engine.hidden_generation.load(Ordering::Acquire) == ticket.generation;
                if !show || hidden_here {
                    match controller_visibility(&controller, show) {
                        Ok(_) if show => engine.hidden_generation.store(0, Ordering::Release),
                        Ok(true) => engine
                            .hidden_generation
                            .store(ticket.generation, Ordering::Release),
                        _ => {}
                    }
                }
            }
            if actual == Some(low) {
                return;
            }
            let actual = memory_target(&controller, low).ok();
            if crate::services::record_memory(&handle, &ticket, actual) {
                changed(&handle);
            }
        });
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    memory_targets: bool,
    suspension: bool,
    battery_aware: bool,
    on_battery: Option<bool>,
    effective_profile: Profile,
    reduced_motion: bool,
    services: BTreeMap<String, &'static str>,
    memory_levels: BTreeMap<String, &'static str>,
}

fn memory_level(app: &AppHandle, service: &ServiceConfig) -> &'static str {
    #[cfg(windows)]
    if let Some((_, Some(low), _)) = crate::services::memory_state(app, service) {
        return if low { "low" } else { "normal" };
    }
    #[cfg(not(windows))]
    let _ = (app, service);
    "unknown"
}

pub fn diagnostic(app: &AppHandle) -> String {
    let settings = crate::state::current(app);
    let visible = visible_host(app);
    let mut states = BTreeMap::<&'static str, usize>::new();
    let mut targets = BTreeMap::<&'static str, usize>::new();
    for service in &settings.services {
        *states
            .entry(service_state(app, &settings, service, visible))
            .or_default() += 1;
        *targets.entry(memory_level(app, service)).or_default() += 1;
    }
    serde_json::json!({
        "profile": settings.performance.profile,
        "effectiveProfile": settings.performance.effective(on_battery()),
        "serviceStates": states,
        "verifiedMemoryLevels": targets,
        "suspensionAvailable": false
    })
    .to_string()
}

pub async fn snapshot(view: &tauri::Webview) -> Snapshot {
    #[cfg(windows)]
    let memory_targets = {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_19;
        use windows::core::Interface;
        let (send, receive) = tokio::sync::oneshot::channel();
        let dispatched = view
            .with_webview(move |p| {
                let supported = unsafe { p.controller().CoreWebView2() }
                    .and_then(|core| core.cast::<ICoreWebView2_19>())
                    .is_ok();
                let _ = send.send(supported);
            })
            .is_ok();
        dispatched
            && matches!(
                tokio::time::timeout(std::time::Duration::from_secs(2), receive).await,
                Ok(Ok(true))
            )
    };
    #[cfg(not(windows))]
    let memory_targets = false;
    let app = view.app_handle();
    let settings = crate::state::current(app);
    let battery = on_battery();
    let effective = settings.performance.effective(battery);
    let visible = visible_host(app);
    let services = settings
        .services
        .iter()
        .map(|s| (s.id.clone(), service_state(app, &settings, s, visible)))
        .collect();
    Snapshot {
        memory_targets,
        suspension: false,
        battery_aware: battery.is_some(),
        on_battery: battery,
        effective_profile: effective,
        reduced_motion: settings.performance.reduced_motion || effective == Profile::Eco,
        services,
        memory_levels: settings
            .services
            .iter()
            .map(|s| (s.id.clone(), memory_level(app, s)))
            .collect(),
    }
}

fn service_state(
    app: &AppHandle,
    settings: &Settings,
    service: &ServiceConfig,
    visible: bool,
) -> &'static str {
    use crate::connection::{self, Connection};
    if !service.enabled {
        return "unavailable";
    }
    #[cfg(windows)]
    if crate::platform::recovering(app, &service.id) {
        return "recovering";
    }
    if connection::for_service(app, Some(&service.id)) == Connection::Error {
        return "unavailable";
    }
    if crate::services::reserved(app, &service.id) {
        return "unknown";
    }
    if app
        .get_webview(&crate::services::label(&service.id))
        .is_none()
    {
        return "not-initialized";
    }
    if visible && settings.active_service.as_deref() == Some(service.id.as_str()) {
        return "foreground";
    }
    #[cfg(windows)]
    if crate::services::memory_state(app, service).is_some_and(|(_, low, _)| low == Some(true)) {
        return "optimized";
    }
    "background"
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_hidden_shell_and_selected_controller_follow_each_profile_and_activity_guard() {
        let mut prefs = Preferences::default();
        for (profile, optimize, expected_low) in [
            (Profile::Performance, true, false),
            (Profile::Balanced, true, true),
            (Profile::Eco, true, true),
            (Profile::Custom, true, true),
            (Profile::Custom, false, false),
        ] {
            prefs.optimize_background = optimize;
            assert!(!prefs.shell_low(profile, true));
            assert_eq!(prefs.shell_low(profile, false), expected_low);
            assert_eq!(
                prefs.selected_visible_when_hidden(profile, BackgroundPolicy::Inherit, false, true),
                !expected_low
            );
            assert!(prefs.selected_visible_when_hidden(
                profile,
                BackgroundPolicy::Inherit,
                true,
                true
            ));
            assert!(prefs.selected_visible_when_hidden(
                profile,
                BackgroundPolicy::AlwaysActive,
                false,
                true
            ));
            assert!(prefs.selected_visible_when_hidden(
                profile,
                BackgroundPolicy::Optimized,
                false,
                false
            ));
            assert!(!prefs.selected_visible_when_hidden(
                profile,
                BackgroundPolicy::Optimized,
                false,
                true
            ));
        }
    }

    #[test]
    fn migration_presets_overrides_and_battery_preserve_selected_and_priority_services() {
        let mut p: Preferences = serde_json::from_str("{}").unwrap();
        assert_eq!(p, Preferences::default());
        assert_eq!(p.effective(Some(true)), Profile::Balanced);
        p.battery_aware = true;
        assert_eq!(p.effective(Some(true)), Profile::Eco);
        assert_eq!(p.effective(None), Profile::Balanced);
        for profile in [
            Profile::Balanced,
            Profile::Eco,
            Profile::Performance,
            Profile::Custom,
        ] {
            assert!(!p.low(profile, BackgroundPolicy::Optimized, false, true, true));
            assert!(!p.low(profile, BackgroundPolicy::AlwaysActive, false, false, false));
            assert!(!p.low(profile, BackgroundPolicy::Inherit, true, false, true));
        }
        assert!(p.low(
            Profile::Balanced,
            BackgroundPolicy::Inherit,
            false,
            false,
            true
        ));
        assert!(!p.low(
            Profile::Performance,
            BackgroundPolicy::Inherit,
            false,
            false,
            true
        ));
        assert!(p.low(Profile::Eco, BackgroundPolicy::Inherit, false, true, false));
        p.optimize_background = false;
        assert!(!p.low(
            Profile::Custom,
            BackgroundPolicy::Inherit,
            false,
            false,
            true
        ));
        assert!(p.low(
            Profile::Custom,
            BackgroundPolicy::Optimized,
            false,
            false,
            true
        ));
    }
}
