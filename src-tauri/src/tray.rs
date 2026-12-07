use crate::{
    connection,
    menu::{self, Action},
    spotify_controls::{self, PlaybackAction},
};
use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager,
};
struct TrayState {
    status: MenuItem<tauri::Wry>,
    unread: MenuItem<tauri::Wry>,
    actions: Vec<(MenuItem<tauri::Wry>, &'static str)>,
    applied: Mutex<Presentation>,
    menu: Menu<tauri::Wry>,
    spotify: Mutex<SpotifyMenu>,
}
#[derive(Clone, PartialEq, Eq)]
struct SpotifyItems {
    open_id: String,
    controls: Option<(String, String, Vec<PlaybackAction>)>,
    language: crate::state::Language,
}
#[derive(Default)]
struct SpotifyMenu {
    revision: u64,
    installed: Option<(SpotifyItems, Submenu<tauri::Wry>)>,
}
fn action_key(action: PlaybackAction) -> &'static str {
    match action {
        PlaybackAction::Play => "media.play",
        PlaybackAction::Pause => "media.pause",
        PlaybackAction::Next => "media.next",
        PlaybackAction::Previous => "media.previous",
    }
}
fn spotify_items(app: &AppHandle, settings: &crate::state::Settings) -> Option<SpotifyItems> {
    let enabled = |s: &&crate::providers::ServiceConfig| {
        s.enabled && s.provider == crate::providers::ProviderId::Spotify
    };
    let service = settings
        .active()
        .filter(enabled)
        .or_else(|| settings.services.iter().find(enabled))?;
    Some(SpotifyItems {
        open_id: service.id.clone(),
        controls: spotify_controls::tray_actions(app, &settings.services)
            .or_else(|| spotify_controls::web_tray_actions(app, &service.id)),
        language: settings.language.clone(),
    })
}
impl SpotifyMenu {
    fn refresh(
        &mut self,
        app: &AppHandle,
        menu: &Menu<tauri::Wry>,
        next: Option<SpotifyItems>,
    ) -> tauri::Result<()> {
        if self.installed.as_ref().map(|(items, _)| items) == next.as_ref() {
            return Ok(());
        }
        if let Some((_, previous)) = &self.installed {
            menu.remove(previous)?;
            self.installed = None;
        }
        let Some(items) = next else { return Ok(()) };
        self.revision = self.revision.wrapping_add(1);
        let text = |key| crate::i18n::text(&items.language, key);
        let submenu = Submenu::new(app, text("media.spotify"), true)?;
        let add = |key: &'static str| {
            let item = MenuItem::with_id(
                app,
                format!("spotify-tray/{}/{key}", self.revision),
                text(key),
                true,
                None::<&str>,
            )?;
            submenu.append(&item)
        };
        add("media.openWebPlayer")?;
        if let Some((_, _, actions)) = &items.controls {
            for action in actions {
                add(action_key(*action))?;
            }
        }
        menu.insert(&submenu, 6)?;
        self.installed = Some((items, submenu));
        Ok(())
    }
    fn target(&self, id: &str) -> Option<SpotifyCommand> {
        self.installed.as_ref()?.0.target(self.revision, id)
    }
}
#[derive(Debug, PartialEq, Eq)]
enum SpotifyCommand {
    Open(String),
    Control {
        service: String,
        session: String,
        action: PlaybackAction,
    },
}
impl SpotifyItems {
    fn target(&self, installed_revision: u64, id: &str) -> Option<SpotifyCommand> {
        let (revision, key) = id.strip_prefix("spotify-tray/")?.split_once('/')?;
        if revision.parse::<u64>().ok() != Some(installed_revision) {
            return None;
        }
        if key == "media.openWebPlayer" {
            return Some(SpotifyCommand::Open(self.open_id.clone()));
        }
        let (service, session, actions) = self.controls.as_ref()?;
        let action = actions.iter().find(|action| action_key(**action) == key)?;
        Some(SpotifyCommand::Control {
            service: service.clone(),
            session: session.clone(),
            action: *action,
        })
    }
}
#[derive(Default)]
struct Presentation {
    status: Option<String>,
    unread: Option<String>,
    actions: Vec<Option<String>>,
    tooltip: Option<String>,
    unread_icon: Option<bool>,
}
fn apply_changed<T: PartialEq, E>(
    previous: &mut Option<T>,
    value: T,
    apply: impl FnOnce(&T) -> Result<(), E>,
) {
    // Swiph3l: Unread evidence can change without changing any tray pixels.
    // Cache only successful native writes so a failed update is retried.
    if previous.as_ref() != Some(&value) && apply(&value).is_ok() {
        *previous = Some(value);
    }
}
pub fn refresh(app: &AppHandle) {
    let handle = app.clone();
    let _ =
        app.run_on_main_thread(move || refresh_unread(&handle, &crate::unread::current(&handle)));
}
pub fn refresh_unread(app: &AppHandle, unread: &crate::unread::Unread) {
    if let Some(state) = app.try_state::<TrayState>() {
        let settings = crate::state::current(app);
        let next = spotify_items(app, &settings);
        let _ = state
            .spotify
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .refresh(app, &state.menu, next);
        let text = |key| crate::i18n::text(&settings.language, key);
        let connection_key = match connection::for_service(app, settings.active_service.as_deref())
        {
            connection::Connection::Unknown => "common.unknown",
            connection::Connection::Connecting => "common.connecting",
            connection::Connection::Connected => "common.connected",
            connection::Connection::Offline => "common.offline",
            connection::Connection::Error => "common.error",
        };
        let label = text("tray.connection").replace("{state}", &text(connection_key));
        let enabled = settings.unread_tray;
        let unread_label = if enabled {
            text(if unread.has_unread {
                "tray.unread"
            } else if unread.last_update.is_some() {
                "tray.noUnread"
            } else {
                "tray.unreadUnavailable"
            })
        } else {
            text("tray.unreadDisabled")
        };
        let tooltip = format!("Chat+ Desktop\n{unread_label}\n{label}");
        let mut applied = state.applied.lock().unwrap_or_else(|e| e.into_inner());
        apply_changed(&mut applied.status, label, |value| {
            state.status.set_text(value)
        });
        apply_changed(&mut applied.unread, unread_label, |value| {
            state.unread.set_text(value)
        });
        // Swiph3l: Keep native menu objects alive during language changes; rebuilding
        // the Windows tray menu can disrupt an open popup and its action routing.
        for ((item, key), cached) in state.actions.iter().zip(&mut applied.actions) {
            apply_changed(cached, text(key), |value| item.set_text(value));
        }
        if let Some(tray) = app.tray_by_id("chatplus") {
            apply_changed(&mut applied.tooltip, tooltip, |value| {
                tray.set_tooltip(Some(value))
            });
            let icons = app.state::<crate::desktop_notifications::Icons>();
            apply_changed(
                &mut applied.unread_icon,
                enabled && unread.has_unread,
                |value| {
                    tray.set_icon(Some(if *value {
                        icons.unread.clone()
                    } else {
                        icons.normal.clone()
                    }))
                },
            );
        }
    }
}
pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let title = MenuItem::new(app, "Chat+ Desktop", false, None::<&str>)?;
    let status = MenuItem::new(app, "", false, None::<&str>)?;
    let unread = MenuItem::new(app, "", false, None::<&str>)?;
    let actions = [
        (Action::Open, "Open Chat+", "menu.openChatPlus"),
        (Action::Settings, "Settings", "common.settings"),
        (Action::About, "About Chat+ Desktop", "menu.about"),
        (Action::Quit, "Quit", "menu.quit"),
    ]
    .into_iter()
    .map(|(action, title, key)| {
        // Swiph3l: Menu tracking retains English source labels for later language
        // changes; caching an already translated title would freeze it in that language.
        menu::item(app, action, title, None).map(|item| (item, key))
    })
    .collect::<tauri::Result<Vec<_>>>()?;
    let menu = Menu::with_items(
        app,
        &[
            &title,
            &status,
            &unread,
            &PredefinedMenuItem::separator(app)?,
            &actions[0].0,
            &actions[1].0,
            &menu::themes(app)?,
            &actions[2].0,
            &PredefinedMenuItem::separator(app)?,
            &actions[3].0,
        ],
    )?;
    app.manage(TrayState {
        menu: menu.clone(),
        spotify: Mutex::default(),
        status,
        unread,
        applied: Mutex::new(Presentation {
            actions: vec![None; actions.len()],
            ..Presentation::default()
        }),
        actions,
    });
    TrayIconBuilder::with_id("chatplus")
        .icon(
            app.state::<crate::desktop_notifications::Icons>()
                .normal
                .clone(),
        )
        .tooltip("Chat+ Desktop")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            let Some(state) = app.try_state::<TrayState>() else {
                return;
            };
            let target = state
                .spotify
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .target(event.id().as_ref());
            let Some(command) = target else {
                return;
            };
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let result = match command {
                    SpotifyCommand::Control {
                        service,
                        session,
                        action,
                    } => spotify_controls::control(
                        &app,
                        &service,
                        &session,
                        spotify_controls::ControlAction::Transport(action),
                        spotify_controls::PlaybackDetail::Transport,
                    )
                    .await
                    .map(|_| ())
                    .map_err(|_| "common.unavailable"),
                    SpotifyCommand::Open(service) => crate::window::show_main_window(&app)
                        .and_then(|_| crate::services::activate(&app, &service))
                        .map_err(|_| "rail.openError"),
                };
                if let Err(key) = result {
                    let message = crate::i18n::text(&crate::state::current(&app).language, key);
                    crate::shell::report(&app, message);
                }
            });
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                menu::enqueue(tray.app_handle(), Action::Open);
            }
        })
        .build(app)?;
    refresh(app);
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn spotify_menu_rejects_stale_and_unsupported_actions() {
        let items = SpotifyItems {
            open_id: "web".into(),
            controls: Some((
                "external".into(),
                "17/owner".into(),
                vec![PlaybackAction::Pause],
            )),
            language: Default::default(),
        };
        assert_eq!(
            items.target(3, "spotify-tray/3/media.pause"),
            Some(SpotifyCommand::Control {
                service: "external".into(),
                session: "17/owner".into(),
                action: PlaybackAction::Pause
            })
        );
        assert_eq!(
            items.target(3, "spotify-tray/3/media.openWebPlayer"),
            Some(SpotifyCommand::Open("web".into()))
        );
        for id in [
            "spotify-tray/2/media.pause",
            "spotify-tray/3/media.next",
            "main/3/media.pause",
        ] {
            assert_eq!(items.target(3, id), None);
        }
    }
    #[test]
    fn native_writes_follow_presentation_changes_and_retry_failures() {
        let mut previous = None;
        let mut writes = 0;
        for value in ["unread", "unread", "unread", "read", "read", "unread"] {
            apply_changed(&mut previous, value, |_| {
                writes += 1;
                Ok::<_, ()>(())
            });
        }
        assert_eq!(writes, 3);
        apply_changed(&mut previous, "offline", |_| Err(()));
        assert_eq!(previous, Some("unread"));
        apply_changed(&mut previous, "offline", |_| Ok::<_, ()>(()));
        assert_eq!(previous, Some("offline"));
    }
    #[test]
    fn labels_and_icon_are_cached_independently() {
        let mut label = None;
        let mut icon = None;
        let mut label_writes = 0;
        let mut icon_writes = 0;
        for (text, unread) in [("Unread", true), ("Nieprzeczytane", true), ("Read", false)] {
            apply_changed(&mut label, text, |_| {
                label_writes += 1;
                Ok::<_, ()>(())
            });
            apply_changed(&mut icon, unread, |_| {
                icon_writes += 1;
                Ok::<_, ()>(())
            });
        }
        assert_eq!(label_writes, 3);
        assert_eq!(icon_writes, 2);
    }
}
