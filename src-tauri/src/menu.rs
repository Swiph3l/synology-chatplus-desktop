use crate::{
    project::{self, Link, PROJECT},
    providers::ServiceConfig,
    shell,
    state::{self, Theme},
    updates, window,
};
use std::sync::Mutex;
use tauri::{
    menu::{CheckMenuItem, ContextMenu, Menu, MenuItem, PredefinedMenuItem, Submenu},
    AppHandle, Emitter, Manager,
};
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    Open,
    QuickSwitch,
    Settings,
    Reload,
    Quit,
    System,
    Light,
    Dark,
    Retro,
    ZoomIn,
    ZoomOut,
    ZoomReset,
    Fullscreen,
    Minimize,
    Hide,
    About,
    Github,
    Issues,
    Star,
    Support,
    Updates,
    #[cfg(debug_assertions)]
    Fixture,
    #[cfg(debug_assertions)]
    DevReload,
    #[cfg(debug_assertions)]
    DevTools,
}
impl Action {
    pub fn id(self) -> &'static str {
        match self {
            Self::Open => "file.open",
            Self::QuickSwitch => "file.quick-switch",
            Self::Settings => "file.settings",
            Self::Reload => "file.reload",
            Self::Quit => "file.quit",
            Self::System => "theme.system",
            Self::Light => "theme.light",
            Self::Dark => "theme.dark",
            Self::Retro => "theme.retro",
            Self::ZoomIn => "view.zoom-in",
            Self::ZoomOut => "view.zoom-out",
            Self::ZoomReset => "view.zoom-reset",
            Self::Fullscreen => "view.fullscreen",
            Self::Minimize => "window.minimize",
            Self::Hide => "window.hide",
            Self::About => "help.about",
            Self::Github => "help.github",
            Self::Issues => "help.issues",
            Self::Star => "help.star",
            Self::Support => "help.support",
            Self::Updates => "help.updates",
            #[cfg(debug_assertions)]
            Self::Fixture => "developer.fixture",
            #[cfg(debug_assertions)]
            Self::DevReload => "developer.reload",
            #[cfg(debug_assertions)]
            Self::DevTools => "developer.devtools",
        }
    }
    pub fn all() -> Vec<Self> {
        vec![
            Self::Open,
            Self::QuickSwitch,
            Self::Settings,
            Self::Reload,
            Self::Quit,
            Self::System,
            Self::Light,
            Self::Dark,
            Self::Retro,
            Self::ZoomIn,
            Self::ZoomOut,
            Self::ZoomReset,
            Self::Fullscreen,
            Self::Minimize,
            Self::Hide,
            Self::About,
            Self::Github,
            Self::Issues,
            Self::Star,
            Self::Support,
            Self::Updates,
            #[cfg(debug_assertions)]
            Self::Fixture,
            #[cfg(debug_assertions)]
            Self::DevReload,
            #[cfg(debug_assertions)]
            Self::DevTools,
        ]
    }
    pub fn parse(id: &str) -> Option<Self> {
        Self::all().into_iter().find(|action| action.id() == id)
    }
}
#[derive(Default)]
pub struct MenuState {
    quick_switch: Mutex<Option<(MenuItem<tauri::Wry>, crate::sidebar::Shortcut)>>,
    themes: Mutex<Vec<(Theme, CheckMenuItem<tauri::Wry>)>>,
    labels: Mutex<Vec<(String, MenuItem<tauri::Wry>)>>,
    submenus: Mutex<Vec<(String, Submenu<tauri::Wry>)>>,
    service_menu: Mutex<Option<Menu<tauri::Wry>>>,
    notice_selection: Mutex<Option<(String, Vec<u64>)>>,
    settings_target: Mutex<Option<ServiceSettingsTarget>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServiceAction {
    Open,
    TrackPreview,
    OpenInBrowser,
    ClearIndicator,
    ClearNotices,
    ReloadService,
    AddInstance,
    MarkCurrentRead,
    MarkAllRead,
    AllowProviderNotifications,
    Mute,
    Unmute,
    Notifications,
    Rename,
    Settings,
    Remove,
}
impl ServiceAction {
    fn key(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::TrackPreview => "track-preview",
            Self::OpenInBrowser => "open-in-browser",
            Self::ClearIndicator => "clear-indicator",
            Self::ClearNotices => "clear-notices",
            Self::ReloadService => "reload-service",
            Self::AddInstance => "add-instance",
            Self::MarkCurrentRead => "mark-read",
            Self::MarkAllRead => "mark-all-read",
            Self::AllowProviderNotifications => "allow-notifications",
            Self::Mute => "mute",
            Self::Unmute => "unmute",
            Self::Notifications => "notifications",
            Self::Rename => "rename",
            Self::Settings => "settings",
            Self::Remove => "remove",
        }
    }
    fn title(self) -> &'static str {
        match self {
            Self::Open => "Open",
            Self::TrackPreview => "Track preview",
            Self::OpenInBrowser => "Open in browser",
            Self::ClearIndicator => "Clear local activity indicator",
            Self::ClearNotices => "Clear local notifications",
            Self::ReloadService => "Reload service",
            Self::AddInstance => "Add another instance",
            Self::MarkCurrentRead => "Mark as read (local)",
            Self::MarkAllRead => "Mark all as read (local)",
            Self::AllowProviderNotifications => "Allow provider notifications",
            Self::Mute => "Mute desktop notifications",
            Self::Unmute => "Unmute desktop notifications",
            Self::Notifications => "Desktop notification settings…",
            Self::Rename => "Rename service…",
            Self::Settings => "Service settings…",
            Self::Remove => "Remove service…",
        }
    }
    fn id(self, service_id: &str) -> String {
        format!("service-context.{}.{service_id}", self.key())
    }
    fn parse(id: &str) -> Option<(Self, &str)> {
        let (action, service_id) = id.strip_prefix("service-context.")?.split_once('.')?;
        if service_id.is_empty()
            || !service_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return None;
        }
        let action = match action {
            "open" => Self::Open,
            "track-preview" => Self::TrackPreview,
            "open-in-browser" => Self::OpenInBrowser,
            "clear-indicator" => Self::ClearIndicator,
            "clear-notices" => Self::ClearNotices,
            "reload-service" => Self::ReloadService,
            "add-instance" => Self::AddInstance,
            "mark-read" => Self::MarkCurrentRead,
            "mark-all-read" => Self::MarkAllRead,
            "allow-notifications" => Self::AllowProviderNotifications,
            "mute" => Self::Mute,
            "unmute" => Self::Unmute,
            "notifications" => Self::Notifications,
            "rename" => Self::Rename,
            "settings" => Self::Settings,
            "remove" => Self::Remove,
            _ => return None,
        };
        Some((action, service_id))
    }
    fn allowed(self, service: &ServiceConfig) -> bool {
        service.enabled
            && match self {
                Self::TrackPreview => service.provider == crate::providers::ProviderId::Spotify,
                Self::OpenInBrowser => matches!(
                    service.provider,
                    crate::providers::ProviderId::Slack | crate::providers::ProviderId::Spotify
                ),
                Self::Mute | Self::Unmute | Self::Notifications | Self::ClearNotices => {
                    service.supports_notifications()
                }
                Self::AllowProviderNotifications => {
                    cfg!(windows) && service.supports_notifications()
                }
                Self::ClearIndicator | Self::AddInstance => {
                    service.provider == crate::providers::ProviderId::Discord
                }
                Self::MarkCurrentRead => {
                    let read = crate::provider_read::capabilities(service);
                    read.current_local || read.current_provider
                }
                Self::MarkAllRead => {
                    let read = crate::provider_read::capabilities(service);
                    read.all_local || read.all_provider
                }
                _ => true,
            }
    }
    fn menu_enabled(self, service: &ServiceConfig, active_service: Option<&str>) -> bool {
        self.allowed(service)
            && (self != Self::MarkCurrentRead || active_service == Some(service.id.as_str()))
    }
    fn settings_field(self) -> Option<&'static str> {
        match self {
            Self::AddInstance => Some("add-instance"),
            Self::Notifications => Some("notifications"),
            Self::Rename => Some("name"),
            Self::Settings => Some("settings"),
            Self::Remove => Some("remove"),
            _ => None,
        }
    }
}
#[derive(Debug, PartialEq, Eq)]
enum ServiceMenuEntry {
    Action(ServiceAction),
    More(Vec<ServiceAction>),
}
fn service_actions(service: &ServiceConfig) -> Vec<ServiceMenuEntry> {
    use ServiceMenuEntry::{Action, More};
    if !service.enabled {
        return Vec::new();
    }
    let mut actions = vec![Action(ServiceAction::Open)];
    if ServiceAction::MarkAllRead.allowed(service) {
        actions.push(Action(ServiceAction::MarkAllRead));
    }
    if service.supports_notifications() {
        actions.push(Action(if service.notifications {
            ServiceAction::Mute
        } else {
            ServiceAction::Unmute
        }));
    }
    actions.push(Action(ServiceAction::Settings));
    // Swiph3l: Keep one daily all-read action directly accessible, with its provider
    // or local label; scoped current-read and permission repair stay in More.
    let more = [
        ServiceAction::TrackPreview,
        ServiceAction::OpenInBrowser,
        ServiceAction::ClearIndicator,
        ServiceAction::ReloadService,
        ServiceAction::AddInstance,
        ServiceAction::MarkCurrentRead,
        ServiceAction::AllowProviderNotifications,
        ServiceAction::ClearNotices,
        ServiceAction::Notifications,
    ]
    .into_iter()
    .filter(|action| action.allowed(service))
    .collect::<Vec<_>>();
    if !more.is_empty() {
        actions.push(More(more));
    }
    actions.push(Action(ServiceAction::Remove));
    actions
}

#[derive(serde::Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ServiceSettingsTarget {
    pub id: String,
    pub field: &'static str,
}
pub fn take_service_settings_target(app: &AppHandle) -> Option<ServiceSettingsTarget> {
    app.state::<MenuState>()
        .settings_target
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
}
fn configured_service(settings: &state::Settings, id: &str) -> Result<ServiceConfig, String> {
    settings
        .services
        .iter()
        .find(|service| service.id == id && service.enabled)
        .cloned()
        .ok_or_else(|| "Choose an enabled configured service.".into())
}
pub fn dispatch_service(app: &AppHandle, action: ServiceAction, id: &str) -> Result<(), String> {
    let settings = state::current(app);
    let service = configured_service(&settings, id)?;
    if !action.allowed(&service) {
        return Err("This service action is unavailable.".into());
    }
    match action {
        ServiceAction::Open => crate::services::activate(app, id),
        ServiceAction::TrackPreview => app
            .emit_to("main", "spotify-track-preview", id)
            .map_err(|_| "Could not open track preview.".into()),
        ServiceAction::OpenInBrowser => {
            use tauri_plugin_opener::OpenerExt;
            if service.provider == crate::providers::ProviderId::Spotify {
                return crate::commands::launch_spotify_web_player(app, id);
            }
            let target =
                crate::slack::browser_url(&service.url).ok_or("Invalid Slack workspace.")?;
            app.opener()
                .open_url(target.as_str(), None::<&str>)
                .map_err(|_| crate::i18n::t(app, "about.browserError"))
        }
        ServiceAction::ClearIndicator => crate::unread::acknowledge_all_local_for(app, &service),
        ServiceAction::ClearNotices => {
            let menu = app.state::<MenuState>();
            let selection = menu
                .notice_selection
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .take();
            if let Some((_, ids)) = selection.filter(|(owner, _)| owner == id) {
                crate::notification_center::dismiss_visible(app, &ids)?;
            }
            Ok(())
        }
        ServiceAction::ReloadService => {
            if let Some(view) = app.get_webview(&crate::services::label(id)) {
                view.reload().map_err(|_| "Could not reload Chat+.".into())
            } else {
                crate::services::activate(app, id)
            }
        }
        ServiceAction::MarkCurrentRead => crate::provider_read::mark_current(app, id),
        ServiceAction::MarkAllRead => crate::provider_read::mark_all(app, id),
        ServiceAction::AllowProviderNotifications => {
            let permission_app = app.clone();
            let permission_id = id.to_owned();
            tauri::async_runtime::spawn(async move {
                let result = crate::notification_bridge::enable_permission_for(
                    &permission_app,
                    &permission_id,
                )
                .await;
                let key = if result.is_ok() {
                    "rail.providerNotificationsEnabled"
                } else {
                    "rail.providerNotificationsError"
                };
                crate::shell::report(&permission_app, crate::i18n::t(&permission_app, key));
            });
            Ok(())
        }
        ServiceAction::Mute | ServiceAction::Unmute => {
            // Desired state, not a toggle: a delayed selection must not undo a newer mute.
            crate::services::set_notifications(app, id, action == ServiceAction::Unmute)
        }
        ServiceAction::AddInstance
        | ServiceAction::Notifications
        | ServiceAction::Rename
        | ServiceAction::Settings
        | ServiceAction::Remove => {
            let field = action.settings_field().unwrap();
            *app.state::<MenuState>()
                .settings_target
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = Some(ServiceSettingsTarget {
                id: id.into(),
                field,
            });
            shell::settings(app).map_err(|_| "Could not open service settings.")?;
            // The pending target is read after listener registration, also covering new-window load races.
            let _ = app.emit_to("settings", "service-settings-requested", ());
            Ok(())
        }
    }
}
fn popup_position(
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<tauri::LogicalPosition<f64>, String> {
    if !x.is_finite() || !y.is_finite() {
        return Err("Invalid menu position.".into());
    }
    // Reserve room inside the host client viewport, not the 56px rail child.
    // Native menus additionally constrain the popup to the monitor work area.
    Ok(tauri::LogicalPosition::new(
        x.clamp(8., (width - 400.).max(8.)),
        y.clamp(8., (height - 256.).max(8.)),
    ))
}
pub fn service_popup(app: &AppHandle, id: &str, x: f64, y: f64) -> Result<(), String> {
    let settings = state::current(app);
    let service = configured_service(&settings, id)?;
    let window = app.get_window("main").ok_or("Open a service first.")?;
    let size = window
        .inner_size()
        .map_err(|_| "Could not read window size.")?
        .to_logical::<f64>(
            window
                .scale_factor()
                .map_err(|_| "Could not read window scale.")?,
        );
    let position = popup_position(x, y, size.width, size.height)?;
    let notice_ids = crate::notification_center::account_notice_ids(app, &service);
    let menu = Menu::new(app).map_err(|_| "Could not create service menu.")?;
    let mut title: String = service.name.chars().take(24).collect();
    if service.name.chars().count() > 24 {
        title.push('…');
    }
    menu.append(
        &MenuItem::with_id(
            app,
            format!("service-heading.{id}"),
            title,
            false,
            None::<&str>,
        )
        .map_err(|_| "Could not create service menu heading.")?,
    )
    .map_err(|_| "Could not create service menu.")?;
    menu.append(&PredefinedMenuItem::separator(app).map_err(|_| "Could not create service menu.")?)
        .map_err(|_| "Could not create service menu.")?;
    let item = |action: ServiceAction| {
        MenuItem::with_id(
            app,
            action.id(id),
            match action {
                ServiceAction::TrackPreview => crate::i18n::t(app, "media.trackPreview"),
                ServiceAction::OpenInBrowser => crate::i18n::t(app, "media.openBrowser"),
                ServiceAction::ClearIndicator => crate::i18n::t(app, "rail.clearActivity"),
                ServiceAction::ClearNotices => crate::i18n::t(app, "center.clearAccount"),
                ServiceAction::ReloadService => crate::i18n::t(app, "rail.reloadService"),
                ServiceAction::AddInstance => crate::i18n::t(app, "rail.addInstance"),
                ServiceAction::MarkCurrentRead => crate::i18n::t(
                    app,
                    if crate::provider_read::capabilities(&service).current_provider {
                        "rail.markCurrentChannelRead"
                    } else {
                        "rail.markCurrentReadLocal"
                    },
                ),
                ServiceAction::MarkAllRead => {
                    crate::i18n::t(app, crate::provider_read::all_label(&service))
                }
                ServiceAction::AllowProviderNotifications => {
                    crate::i18n::t(app, "rail.allowProviderNotifications")
                }
                _ => crate::i18n::localize(&settings.language, action.title()),
            },
            action.menu_enabled(&service, settings.active_service.as_deref())
                && (action != ServiceAction::ClearNotices || !notice_ids.is_empty()),
            None::<&str>,
        )
        .map_err(|_| "Could not create service menu item.")
    };
    for entry in service_actions(&service) {
        match entry {
            ServiceMenuEntry::Action(action) => {
                if action == ServiceAction::Remove {
                    menu.append(
                        &PredefinedMenuItem::separator(app)
                            .map_err(|_| "Could not create service menu.")?,
                    )
                    .map_err(|_| "Could not create service menu.")?;
                }
                menu.append(&item(action)?)
                    .map_err(|_| "Could not create service menu.")?;
            }
            ServiceMenuEntry::More(actions) => {
                let more = Submenu::new(app, crate::i18n::t(app, "rail.moreActions"), true)
                    .map_err(|_| "Could not create service submenu.")?;
                for action in actions {
                    more.append(&item(action)?)
                        .map_err(|_| "Could not create service submenu.")?;
                }
                menu.append(&more)
                    .map_err(|_| "Could not create service menu.")?;
            }
        }
    }
    // Retain the native menu until replaced, including platforms where popup returns before dismissal.
    *app.state::<MenuState>()
        .notice_selection
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some((id.into(), notice_ids));
    *app.state::<MenuState>()
        .service_menu
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some(menu.clone());
    menu.popup_at(window, position)
        .map_err(|_| "Could not show service menu.".into())
}
pub fn item(
    app: &AppHandle,
    action: Action,
    title: &str,
    key: Option<&str>,
) -> tauri::Result<MenuItem<tauri::Wry>> {
    let localized = crate::i18n::localize(&state::current(app).language, title);
    let item = MenuItem::with_id(app, action.id(), localized, true, key)?;
    app.state::<MenuState>()
        .labels
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .push((title.into(), item.clone()));
    Ok(item)
}
pub fn themes(app: &AppHandle) -> tauri::Result<Submenu<tauri::Wry>> {
    let menu = Submenu::new(app, crate::i18n::t(app, "settings.theme"), true)?;
    app.state::<MenuState>()
        .submenus
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .push(("Theme".into(), menu.clone()));
    let selected = state::current(app).theme;
    for (action, key, theme) in [
        (Action::System, "settings.system", Theme::System),
        (Action::Light, "settings.light", Theme::Light),
        (Action::Dark, "settings.dark", Theme::Dark),
        (Action::Retro, "settings.retro", Theme::Retro),
    ] {
        let item = CheckMenuItem::with_id(
            app,
            action.id(),
            crate::i18n::text(&state::current(app).language, key),
            true,
            selected == theme,
            None::<&str>,
        )?;
        menu.append(&item)?;
        app.state::<MenuState>()
            .themes
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push((theme, item));
    }
    Ok(menu)
}
pub fn refresh(app: &AppHandle) {
    if let Some(menu) = app.try_state::<MenuState>() {
        let settings = state::current(app);
        let selected = settings.theme;
        if let Some((item, applied)) = menu
            .quick_switch
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_mut()
        {
            let shortcut = settings.sidebar.shortcut;
            if *applied != shortcut && item.set_accelerator(shortcut.accelerator()).is_ok() {
                *applied = shortcut;
            }
        }
        for (theme, item) in menu.themes.lock().unwrap_or_else(|e| e.into_inner()).iter() {
            let _ = item.set_checked(*theme == selected);
            let key = match theme {
                Theme::System => "settings.system",
                Theme::Light => "settings.light",
                Theme::Dark => "settings.dark",
                Theme::Retro => "settings.retro",
            };
            let _ = item.set_text(crate::i18n::text(&settings.language, key));
        }
        // Swiph3l: Keep native menu instances alive when language changes; rebuilding them can invalidate active Windows menus.
        for (label, item) in menu.labels.lock().unwrap_or_else(|e| e.into_inner()).iter() {
            let _ = item.set_text(crate::i18n::localize(&settings.language, label));
        }
        for (label, item) in menu
            .submenus
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
        {
            let _ = item.set_text(crate::i18n::localize(&settings.language, label));
        }
    }
}
pub fn create(app: &AppHandle) -> tauri::Result<()> {
    app.manage(MenuState::default());
    let shortcut = state::current(app).sidebar.shortcut;
    let quick_switch = item(
        app,
        Action::QuickSwitch,
        "Quick Switch",
        shortcut.accelerator(),
    )?;
    *app.state::<MenuState>()
        .quick_switch
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some((quick_switch.clone(), shortcut));
    let file = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &item(app, Action::Open, "Open Chat+", Some("CmdOrCtrl+O"))?,
            &quick_switch,
            &item(app, Action::Settings, "Settings", Some("CmdOrCtrl+,"))?,
            &item(app, Action::Reload, "Reload Chat+", Some("CmdOrCtrl+R"))?,
            &PredefinedMenuItem::separator(app)?,
            &item(app, Action::Quit, "Quit", Some("CmdOrCtrl+Q"))?,
        ],
    )?;
    let view = Submenu::with_items(
        app,
        "View",
        true,
        &[
            &themes(app)?,
            &PredefinedMenuItem::separator(app)?,
            &item(app, Action::ZoomIn, "Zoom In", Some("CmdOrCtrl+="))?,
            &item(app, Action::ZoomOut, "Zoom Out", Some("CmdOrCtrl+-"))?,
            &item(app, Action::ZoomReset, "Reset Zoom", Some("CmdOrCtrl+0"))?,
            &item(app, Action::Fullscreen, "Fullscreen", Some("F11"))?,
        ],
    )?;
    let windows = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &item(app, Action::Minimize, "Minimize", None)?,
            &item(app, Action::Hide, "Hide to Tray", None)?,
        ],
    )?;
    let help = Submenu::with_items(
        app,
        "Help",
        true,
        &[
            &item(app, Action::About, "About Chat+ Desktop", None)?,
            &item(app, Action::Github, "GitHub Repository", None)?,
            &item(app, Action::Issues, "Report an Issue", None)?,
            &item(app, Action::Star, "Star on GitHub", None)?,
        ],
    )?;
    if PROJECT.link(Link::Support).is_some() {
        help.append(&item(app, Action::Support, "Support the Project", None)?)?;
    }
    help.append(&item(app, Action::Updates, "Check for Updates", None)?)?;
    let menu = Menu::with_items(app, &[&file, &view, &windows, &help])?;
    for (label, submenu) in [
        ("File", file),
        ("View", view),
        ("Window", windows),
        ("Help", help),
    ] {
        app.state::<MenuState>()
            .submenus
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push((label.into(), submenu));
    }
    #[cfg(target_os = "macos")]
    menu.prepend(&Submenu::with_items(
        app,
        PROJECT.project_name,
        true,
        &[
            &item(app, Action::About, "About Chat+ Desktop", None)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
        ],
    )?)?;
    #[cfg(target_os = "macos")]
    {
        // Adapted from turbogizzmo's macOS fork, b53e860: WebKit editing
        // shortcuts follow the native responder chain through these items.
        let edit = Submenu::with_items(
            app,
            "Edit",
            true,
            &[
                &PredefinedMenuItem::undo(app, None)?,
                &PredefinedMenuItem::redo(app, None)?,
                &PredefinedMenuItem::separator(app)?,
                &PredefinedMenuItem::cut(app, None)?,
                &PredefinedMenuItem::copy(app, None)?,
                &PredefinedMenuItem::paste(app, None)?,
                &PredefinedMenuItem::select_all(app, None)?,
            ],
        )?;
        menu.insert(&edit, 2)?;
        app.state::<MenuState>()
            .submenus
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .push(("Edit".into(), edit));
    }
    #[cfg(debug_assertions)]
    {
        let developer = Submenu::with_items(
            app,
            "Developer",
            true,
            &[
                &item(app, Action::Fixture, "Open Local Fixture", None)?,
                &item(app, Action::DevReload, "Reload WebView", None)?,
                &item(app, Action::DevTools, "Open DevTools", None)?,
            ],
        )?;
        menu.append(&developer)?;
        app.state::<MenuState>()
            .submenus
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push(("Developer".into(), developer));
    }
    app.set_menu(menu)?;
    refresh(app);
    app.on_menu_event(|app, event| {
        if let Some(action) = Action::parse(event.id().as_ref()) {
            enqueue(app, action);
        } else if let Some((action, id)) = ServiceAction::parse(event.id().as_ref()) {
            let app = app.clone();
            let id = id.to_owned();
            std::thread::spawn(move || {
                if let Err(message) = dispatch_service(&app, action, &id) {
                    shell::report(&app, message);
                }
            });
        }
    });
    Ok(())
}
pub fn enqueue(app: &AppHandle, action: Action) {
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(message) = dispatch(&app, action) {
            shell::report(&app, message);
        }
    });
}
fn content(app: &AppHandle) -> Result<tauri::Window, String> {
    app.get_window("main")
        .ok_or_else(|| "Open Chat+ first.".into())
}
pub fn dispatch(app: &AppHandle, action: Action) -> Result<(), String> {
    match action {
        Action::Open => window::open(app),
        Action::QuickSwitch => {
            let shell = app.get_webview("main").ok_or("Open Chat+ first.")?;
            window::focus(&shell.window()).map_err(|_| "Could not focus Chat+.")?;
            shell.set_focus().map_err(|_| "Could not focus Chat+.")?;
            shell
                .emit_to("main", "quick-switch", ())
                .map_err(|_| "Could not open Quick Switch.".into())
        }
        Action::Settings => shell::settings(app).map_err(|_| "Could not open Settings.".into()),
        Action::About => {
            shell::settings_section(app, "about").map_err(|_| "Could not open About.".into())
        }
        Action::Reload => crate::services::reload_active(app),
        Action::Quit => {
            let _ = app.save_window_state(StateFlags::all());
            app.exit(0);
            Ok(())
        }
        Action::System | Action::Light | Action::Dark | Action::Retro => {
            let theme = match action {
                Action::Light => Theme::Light,
                Action::Dark => Theme::Dark,
                Action::Retro => Theme::Retro,
                _ => Theme::System,
            };
            crate::services::set_theme(app, theme)?;
            // Swiph3l: Apply theme live here; reopening the main window can destabilize the Windows menu bar.
            window::apply_theme(app)
        }
        Action::ZoomIn => crate::services::change_zoom(app, 10),
        Action::ZoomOut => crate::services::change_zoom(app, -10),
        Action::ZoomReset => crate::services::change_zoom(app, 0),
        Action::Fullscreen => {
            let w = content(app)?;
            w.set_fullscreen(
                !w.is_fullscreen()
                    .map_err(|_| "Could not read fullscreen state.")?,
            )
            .map_err(|_| "Could not change fullscreen.".into())
        }
        Action::Minimize | Action::Hide => {
            let window = content(app)?;
            match action {
                Action::Minimize => window.minimize().map_err(|_| "Could not minimize Chat+."),
                _ => window.hide().map_err(|_| "Could not hide Chat+."),
            }?;
            // Swiph3l: Native events can coalesce during a rapid hide/restore;
            // revoke read gestures immediately rather than relying on a later focus event.
            crate::unread::sync_presentation(app);
            crate::performance::request(app);
            Ok(())
        }
        Action::Github => project::open(app, Link::Github),
        Action::Issues => project::open(app, Link::Issues),
        Action::Star => project::open(app, Link::Star),
        Action::Support => project::open(app, Link::Support),
        Action::Updates => {
            shell::settings_section(app, "updates").map_err(|_| "Could not open update status.")?;
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let _ = updates::check(&app, true).await;
            });
            Ok(())
        }
        #[cfg(debug_assertions)]
        Action::Fixture => {
            shell::fixture(app).map_err(|_| "Could not open development fixture.".into())
        }
        #[cfg(debug_assertions)]
        Action::DevReload => app
            .get_webview("fixture")
            .or_else(|| crate::services::active(app))
            .ok_or("Open a webview first.")?
            .reload()
            .map_err(|_| "Could not reload webview.".into()),
        #[cfg(debug_assertions)]
        Action::DevTools => {
            let w = app
                .get_webview("fixture")
                .or_else(|| crate::services::active(app))
                .ok_or("Open a webview first.")?;
            w.open_devtools();
            Ok(())
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::update_notification_config as set_service_notifications;
    #[test]
    fn menu_ids_are_unique_and_routable() {
        let actions = Action::all();
        let mut ids = std::collections::HashSet::new();
        for action in actions {
            assert!(ids.insert(action.id()));
            assert_eq!(Action::parse(action.id()), Some(action));
        }
        assert!(Action::parse("arbitrary-command").is_none());
    }
    #[test]
    fn developer_actions_follow_compilation_mode() {
        assert_eq!(
            Action::all()
                .iter()
                .any(|a| a.id().starts_with("developer.")),
            cfg!(debug_assertions)
        );
    }

    fn configured(id: &str, provider: crate::providers::ProviderId) -> ServiceConfig {
        ServiceConfig {
            id: id.into(),
            provider,
            name: "Test service".into(),
            url: "https://example.com/chat/".into(),
            enabled: true,
            notifications: true,
            notification_color: crate::providers::NotificationColor::Auto,
            discord_indicator: Default::default(),
            web: Default::default(),
        }
    }
    fn visible_actions(service: &ServiceConfig) -> Vec<ServiceAction> {
        service_actions(service)
            .into_iter()
            .flat_map(|entry| match entry {
                ServiceMenuEntry::Action(action) => vec![action],
                ServiceMenuEntry::More(actions) => actions,
            })
            .collect()
    }
    #[test]
    fn service_menu_actions_follow_real_capabilities_and_mute_state() {
        use crate::providers::ProviderId;
        use ServiceMenuEntry::{Action, More};
        let mut service = configured("first", ProviderId::SynologyChatplus);
        let mut advanced = vec![ServiceAction::ReloadService];
        if cfg!(windows) {
            advanced.push(ServiceAction::AllowProviderNotifications);
        }
        advanced.extend([ServiceAction::ClearNotices, ServiceAction::Notifications]);
        assert_eq!(
            service_actions(&service),
            vec![
                Action(ServiceAction::Open),
                Action(ServiceAction::MarkAllRead),
                Action(ServiceAction::Mute),
                Action(ServiceAction::Settings),
                More(advanced),
                Action(ServiceAction::Remove),
            ]
        );
        assert!(!visible_actions(&service).contains(&ServiceAction::Rename));
        service.notifications = false;
        assert!(visible_actions(&service).contains(&ServiceAction::Unmute));
        assert!(!visible_actions(&service).contains(&ServiceAction::Mute));
        for provider in [
            ProviderId::SynologyChat,
            ProviderId::Discord,
            ProviderId::Mattermost,
        ] {
            service.provider = provider;
            assert!(visible_actions(&service).contains(&ServiceAction::Unmute));
            assert!(ServiceAction::Notifications.allowed(&service));
            service.notifications = true;
            assert!(visible_actions(&service).contains(&ServiceAction::Mute));
            service.notifications = false;
        }
        service.provider = ProviderId::Spotify;
        assert_eq!(
            visible_actions(&service),
            vec![
                ServiceAction::Open,
                ServiceAction::Settings,
                ServiceAction::TrackPreview,
                ServiceAction::OpenInBrowser,
                ServiceAction::ReloadService,
                ServiceAction::Remove
            ]
        );
        service.provider = ProviderId::Slack;
        assert!(visible_actions(&service).contains(&ServiceAction::OpenInBrowser));
        assert!(ServiceAction::Notifications.allowed(&service));
        {
            service.provider = ProviderId::Tiktok;
            assert!(!ServiceAction::OpenInBrowser.allowed(&service));
            assert_eq!(
                service_actions(&service),
                vec![
                    Action(ServiceAction::Open),
                    Action(ServiceAction::Settings),
                    More(vec![ServiceAction::ReloadService]),
                    Action(ServiceAction::Remove)
                ]
            );
            for action in [
                ServiceAction::Mute,
                ServiceAction::Unmute,
                ServiceAction::Notifications,
            ] {
                assert!(!action.allowed(&service));
            }
        }
        service.enabled = false;
        assert!(service_actions(&service).is_empty());
        assert!(!ServiceAction::Open.allowed(&service));
    }
    #[test]
    fn service_menu_ids_route_the_clicked_instance_without_server_admin_actions() {
        let service = configured("second-123", crate::providers::ProviderId::SynologyChatplus);
        let mut ids = std::collections::HashSet::new();
        for action in visible_actions(&service) {
            let id = action.id(&service.id);
            assert!(ids.insert(id.clone()));
            assert_eq!(ServiceAction::parse(&id), Some((action, "second-123")));
            assert!(Action::parse(&id).is_none());
        }
        for id in [
            "service-context.leave.second-123",
            "service-context.delete.second-123",
            "service-context.members.second-123",
            "service-context.open.",
            "service-context.open.a.b",
            "service-context.open.../profile",
        ] {
            assert!(ServiceAction::parse(id).is_none());
        }
        assert_eq!(ServiceAction::Rename.settings_field(), Some("name"));
        assert_eq!(ServiceAction::Settings.settings_field(), Some("settings"));
        assert_eq!(ServiceAction::Remove.settings_field(), Some("remove"));
        assert_eq!(
            ServiceAction::Notifications.settings_field(),
            Some("notifications")
        );
    }
    #[test]
    fn experimental_provider_menus_offer_local_all_without_unverified_current_reads() {
        for provider in [
            crate::providers::ProviderId::Whatsapp,
            crate::providers::ProviderId::Messenger,
        ] {
            let first = configured("account-a", provider);
            let second = configured("account-b", provider);
            for service in [&first, &second] {
                let actions = visible_actions(service);
                assert_eq!(service_actions(service).len(), 6);
                assert!(!actions.contains(&ServiceAction::MarkCurrentRead));
                assert!(service_actions(service)
                    .contains(&ServiceMenuEntry::Action(ServiceAction::MarkAllRead)));
                assert!(!ServiceAction::MarkCurrentRead.allowed(service));
                assert!(ServiceAction::MarkAllRead.allowed(service));
                assert_eq!(
                    crate::provider_read::all_label(service),
                    "rail.markAllReadLocal"
                );
                assert_eq!(
                    actions.contains(&ServiceAction::AllowProviderNotifications),
                    cfg!(windows)
                );
                assert_eq!(
                    ServiceAction::parse(
                        &ServiceAction::AllowProviderNotifications.id(&service.id)
                    ),
                    Some((
                        ServiceAction::AllowProviderNotifications,
                        service.id.as_str()
                    ))
                );
            }
            assert_ne!(
                ServiceAction::AllowProviderNotifications.id(&first.id),
                ServiceAction::AllowProviderNotifications.id(&second.id)
            );
        }
    }
    #[test]
    fn supported_current_read_stays_in_more_and_requires_the_active_enabled_instance() {
        let mut service = configured("discord-work", crate::providers::ProviderId::Discord);
        assert!(service_actions(&service).iter().any(|entry| matches!(
            entry,
            ServiceMenuEntry::More(actions) if actions.contains(&ServiceAction::MarkCurrentRead)
        )));
        assert!(!service_actions(&service)
            .contains(&ServiceMenuEntry::Action(ServiceAction::MarkCurrentRead)));
        assert!(ServiceAction::MarkCurrentRead.menu_enabled(&service, Some("discord-work")));
        assert!(!ServiceAction::MarkCurrentRead.menu_enabled(&service, Some("discord-personal")));
        assert!(!ServiceAction::MarkCurrentRead.menu_enabled(&service, None));
        assert!(ServiceAction::MarkAllRead.menu_enabled(&service, Some("discord-personal")));
        service.enabled = false;
        assert!(service_actions(&service).is_empty());
        for action in [
            ServiceAction::Open,
            ServiceAction::MarkCurrentRead,
            ServiceAction::MarkAllRead,
            ServiceAction::AllowProviderNotifications,
            ServiceAction::Settings,
            ServiceAction::Remove,
        ] {
            assert!(!action.menu_enabled(&service, Some("discord-work")));
        }
    }
    #[test]
    fn read_all_is_one_top_level_action_with_provider_or_local_semantics() {
        use crate::providers::ProviderId;
        for (provider, label) in [
            (ProviderId::SynologyChatplus, "rail.markAllReadLocal"),
            (ProviderId::SynologyChat, "rail.markAllReadLocal"),
            (ProviderId::Discord, "rail.markDiscordInboxRead"),
            (ProviderId::Whatsapp, "rail.markAllReadLocal"),
            (ProviderId::Messenger, "rail.markAllReadLocal"),
            (ProviderId::Mattermost, "rail.markAllReadLocal"),
        ] {
            let mut service = configured("work-second", provider);
            for notifications in [true, false] {
                service.notifications = notifications;
                let entries = service_actions(&service);
                assert_eq!(
                    entries.get(1),
                    Some(&ServiceMenuEntry::Action(ServiceAction::MarkAllRead)),
                    "the daily read-all action follows Open"
                );
                assert_eq!(
                    visible_actions(&service)
                        .iter()
                        .filter(|action| **action == ServiceAction::MarkAllRead)
                        .count(),
                    1,
                    "More must not duplicate the top-level action"
                );
                assert_eq!(crate::provider_read::all_label(&service), label);
                assert!(ServiceAction::MarkAllRead.menu_enabled(&service, Some("personal-first")));
                assert_eq!(
                    ServiceAction::parse(&ServiceAction::MarkAllRead.id(&service.id)),
                    Some((ServiceAction::MarkAllRead, "work-second"))
                );
            }
        }
        let service = configured("unsupported", ProviderId::Tiktok);
        assert!(!visible_actions(&service).contains(&ServiceAction::MarkAllRead));
    }
    #[test]
    fn mute_updates_only_target_preference_and_revalidates_stale_actions() {
        use crate::providers::ProviderId;
        let mut settings = state::Settings {
            services: vec![
                configured("first", ProviderId::SynologyChatplus),
                configured("second", ProviderId::SynologyChatplus),
                configured("discord", ProviderId::Discord),
            ],
            active_service: Some("first".into()),
            ..Default::default()
        };
        set_service_notifications(&mut settings, "second", false).unwrap();
        assert!(settings.services[0].notifications);
        assert!(!settings.services[1].notifications);
        assert_eq!(settings.active_service.as_deref(), Some("first"));
        assert!(!settings.desktop_notifications);
        assert!(settings.unread_title);
        set_service_notifications(&mut settings, "second", false).unwrap();
        assert!(
            !settings.services[1].notifications,
            "mute is idempotent, not a toggle"
        );
        set_service_notifications(&mut settings, "second", true).unwrap();
        assert!(settings.services[1].notifications);
        set_service_notifications(&mut settings, "discord", false).unwrap();
        assert!(!settings.services[2].notifications);
        assert!(settings.services[0].notifications);
        settings.services[1].enabled = false;
        assert!(set_service_notifications(&mut settings, "second", false).is_err());
        assert!(set_service_notifications(&mut settings, "missing", false).is_err());
        assert!(configured_service(&settings, "missing").is_err());
    }
    #[test]
    fn menu_position_uses_host_viewport_and_rejects_invalid_coordinates() {
        let top = popup_position(-10., -20., 900., 600.).unwrap();
        assert_eq!((top.x, top.y), (8., 8.));
        let bottom = popup_position(899., 599., 900., 600.).unwrap();
        assert_eq!((bottom.x, bottom.y), (500., 344.));
        let cursor = popup_position(35., 220., 900., 600.).unwrap();
        assert_eq!((cursor.x, cursor.y), (35., 220.));
        assert!(popup_position(f64::NAN, 20., 900., 600.).is_err());
        assert!(popup_position(20., f64::INFINITY, 900., 600.).is_err());
    }

    #[test]
    fn mattermost_menu_routes_instances_by_service_id() {
        let settings = state::Settings {
            services: vec![
                configured(
                    "mattermost-company",
                    crate::providers::ProviderId::Mattermost,
                ),
                configured(
                    "mattermost-private",
                    crate::providers::ProviderId::Mattermost,
                ),
            ],
            active_service: Some("mattermost-company".into()),
            ..Default::default()
        };
        let clicked = configured_service(&settings, "mattermost-private").unwrap();
        assert_eq!(clicked.id, "mattermost-private");
        assert!(configured_service(&settings, "mattermost").is_err());
        for action in visible_actions(&clicked) {
            assert_eq!(
                ServiceAction::parse(&action.id(&clicked.id)),
                Some((action, "mattermost-private"))
            );
        }
        let mut advanced = vec![ServiceAction::ReloadService, ServiceAction::MarkCurrentRead];
        if cfg!(windows) {
            advanced.push(ServiceAction::AllowProviderNotifications);
        }
        advanced.extend([ServiceAction::ClearNotices, ServiceAction::Notifications]);
        assert_eq!(
            service_actions(&clicked),
            vec![
                ServiceMenuEntry::Action(ServiceAction::Open),
                ServiceMenuEntry::Action(ServiceAction::MarkAllRead),
                ServiceMenuEntry::Action(ServiceAction::Mute),
                ServiceMenuEntry::Action(ServiceAction::Settings),
                ServiceMenuEntry::More(advanced),
                ServiceMenuEntry::Action(ServiceAction::Remove)
            ]
        );
        assert!(visible_actions(&clicked).contains(&ServiceAction::MarkCurrentRead));
        assert!(visible_actions(&clicked).contains(&ServiceAction::MarkAllRead));
        assert_eq!(
            crate::provider_read::all_label(&clicked),
            "rail.markAllReadLocal"
        );
    }
}
