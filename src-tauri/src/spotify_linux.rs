//! The Linux desktop session bus can identify one named MPRIS player. Never enumerate players.
use super::{
    bounded_text, PlaybackAction, PlaybackDetail, PlaybackState, SpotifyPlayback, UNAVAILABLE,
};
use glib::{prelude::ObjectExt, variant::ToVariant};
use gtk::{gio, glib};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

const PLAYER: &str = "org.mpris.MediaPlayer2.spotify";
const PATH: &str = "/org/mpris/MediaPlayer2";
const INTERFACE: &str = "org.mpris.MediaPlayer2.Player";
const PROPERTIES: &str = "org.freedesktop.DBus.Properties";
const DBUS: &str = "org.freedesktop.DBus";
const BUS_PATH: &str = "/org/freedesktop/DBus";
type Properties = HashMap<String, glib::Variant>;

fn bus() -> Option<gio::DBusConnection> {
    // A private connection avoids changing GTK's shared session-bus lifecycle.
    // Retaining the watcher reuses this connection across metadata and control reads.
    static BUS: Mutex<Option<glib::WeakRef<gio::DBusConnection>>> = Mutex::new(None);
    let mut slot = BUS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(connection) = slot
        .as_ref()
        .and_then(glib::WeakRef::upgrade)
        .filter(|b| !b.is_closed())
    {
        return Some(connection);
    }
    let address = match std::env::var("DBUS_SESSION_BUS_ADDRESS") {
        Ok(address) => address
            .split(';')
            .find(|a| a.starts_with("unix:"))?
            .to_owned(),
        Err(_) => {
            use std::os::unix::fs::FileTypeExt;
            let path = std::path::PathBuf::from(std::env::var_os("XDG_RUNTIME_DIR")?).join("bus");
            if !path.is_absolute() || !path.metadata().ok()?.file_type().is_socket() {
                return None;
            }
            format!(
                "unix:path={}",
                gio::dbus_address_escape_value(path.to_str()?)
            )
        }
    };
    let connection = gio::DBusConnection::for_address_sync(
        &address,
        gio::DBusConnectionFlags::AUTHENTICATION_CLIENT
            | gio::DBusConnectionFlags::MESSAGE_BUS_CONNECTION,
        None,
        None::<&gio::Cancellable>,
    )
    .ok()?;
    connection.set_exit_on_close(false);
    *slot = Some(connection.downgrade());
    Some(connection)
}
fn call(
    bus: &gio::DBusConnection,
    destination: &str,
    path: &str,
    interface: &str,
    method: &str,
    params: Option<&glib::Variant>,
) -> Option<glib::Variant> {
    bus.call_sync(
        Some(destination),
        path,
        interface,
        method,
        params,
        None,
        gio::DBusCallFlags::NO_AUTO_START,
        1000,
        None::<&gio::Cancellable>,
    )
    .ok()
}
fn owner(bus: &gio::DBusConnection) -> Option<String> {
    let reply = call(
        bus,
        DBUS,
        BUS_PATH,
        DBUS,
        "GetNameOwner",
        Some(&(PLAYER,).to_variant()),
    )?;
    let (name,) = reply.get::<(String,)>()?;
    gio::dbus_is_unique_name(&name).then_some(name)
}
fn session(bus: &gio::DBusConnection, owner: &str) -> String {
    // A replacement session bus can reuse a numeric unique name.
    format!("{}@{}", bus.guid(), owner)
}
fn milliseconds(value: Option<&glib::Variant>) -> Option<u64> {
    u64::try_from(value?.get::<i64>()?).ok().map(|us| us / 1000)
}
fn playback(id: &str, session: String, p: &Properties, detail: PlaybackDetail) -> SpotifyPlayback {
    let mut result = SpotifyPlayback::unavailable(id);
    result.state = match p.get("PlaybackStatus").and_then(glib::Variant::str) {
        Some("Playing") => PlaybackState::Playing,
        Some("Paused") => PlaybackState::Paused,
        Some("Stopped") => PlaybackState::Stopped,
        _ => return result,
    };
    result.available = true;
    result.session_id = Some(session);
    let supported = |key| p.get(key).and_then(|v| v.get::<bool>()) == Some(true);
    if supported("CanControl") {
        for (action, key, eligible) in [
            (
                PlaybackAction::Play,
                "CanPlay",
                result.state != PlaybackState::Playing,
            ),
            (
                PlaybackAction::Pause,
                "CanPause",
                result.state == PlaybackState::Playing,
            ),
            (PlaybackAction::Next, "CanGoNext", true),
            (PlaybackAction::Previous, "CanGoPrevious", true),
        ] {
            if eligible && supported(key) {
                result.actions.push(action);
            }
        }
    }
    if detail == PlaybackDetail::Transport {
        return result;
    }
    let metadata = p
        .get("Metadata")
        .and_then(|v| v.get::<Properties>())
        .unwrap_or_default();
    result.title = metadata
        .get("xesam:title")
        .and_then(glib::Variant::str)
        .and_then(bounded_text);
    if let Some(artists) = metadata
        .get("xesam:artist")
        .and_then(|v| v.get::<Vec<String>>())
    {
        result.artists = artists
            .iter()
            .take(8)
            .filter_map(|s| bounded_text(s))
            .collect();
    }
    result.duration_ms = milliseconds(metadata.get("mpris:length")).filter(|ms| *ms > 0);
    result.position_ms = milliseconds(p.get("Position"))
        .filter(|pos| result.duration_ms.is_none_or(|duration| *pos <= duration));
    result
}
fn from_owner(
    bus: &gio::DBusConnection,
    id: &str,
    name: &str,
    detail: PlaybackDetail,
) -> Option<SpotifyPlayback> {
    let reply = call(
        bus,
        name,
        PATH,
        PROPERTIES,
        "GetAll",
        Some(&(INTERFACE,).to_variant()),
    )?;
    if reply.size() > 128 * 1024 {
        return None;
    }
    let (properties,) = reply.get::<(Properties,)>()?;
    let state = playback(id, session(bus, name), &properties, detail);
    (owner(bus).as_deref() == Some(name)).then_some(state)
}
pub(super) fn snapshot(id: &str, detail: PlaybackDetail) -> SpotifyPlayback {
    let read = || {
        let bus = bus()?;
        let name = owner(&bus)?;
        from_owner(&bus, id, &name, detail)
    };
    read().unwrap_or_else(|| SpotifyPlayback::unavailable(id))
}
pub(super) fn control(
    id: &str,
    expected: &str,
    action: PlaybackAction,
    detail: PlaybackDetail,
    authorized: &dyn Fn() -> bool,
) -> Result<SpotifyPlayback, String> {
    let bus = bus().ok_or(UNAVAILABLE)?;
    let name = owner(&bus).ok_or(UNAVAILABLE)?;
    if session(&bus, &name) != expected || !authorized() {
        return Err(UNAVAILABLE.into());
    }
    let current = from_owner(&bus, id, &name, PlaybackDetail::Transport).ok_or(UNAVAILABLE)?;
    if !current.actions.contains(&action) || !authorized() {
        return Err(UNAVAILABLE.into());
    }
    let method = match action {
        PlaybackAction::Play => "Play",
        PlaybackAction::Pause => "Pause",
        PlaybackAction::Previous => "Previous",
        PlaybackAction::Next => "Next",
    };
    // Address the captured unique owner. A replacement player cannot receive a stale action.
    call(&bus, &name, PATH, INTERFACE, method, None).ok_or(UNAVAILABLE)?;
    if !authorized() {
        return Err(UNAVAILABLE.into());
    }
    Ok(from_owner(&bus, id, &name, detail).unwrap_or_else(|| SpotifyPlayback::unavailable(id)))
}

pub(super) struct Watch {
    closed: Option<glib::SignalHandlerId>,
    bus: gio::DBusConnection,
    subscriptions: Vec<gio::SignalSubscriptionId>,
}
impl Watch {
    pub(super) fn alive(&self) -> bool {
        !self.bus.is_closed()
    }
}
impl Drop for Watch {
    fn drop(&mut self) {
        if let Some(id) = self.closed.take() {
            self.bus.disconnect(id);
        }
        for id in self.subscriptions.drain(..) {
            self.bus.signal_unsubscribe(id);
        }
    }
}
fn affects_playback(data: &glib::Variant) -> bool {
    if data.size() > 128 * 1024 {
        return false;
    }
    let Some((_, changed, invalidated)) = data.get::<(String, Properties, Vec<String>)>() else {
        return false;
    };
    changed.keys().chain(&invalidated).any(|key| {
        matches!(
            key.as_str(),
            "Metadata"
                | "PlaybackStatus"
                | "CanControl"
                | "CanPlay"
                | "CanPause"
                | "CanGoNext"
                | "CanGoPrevious"
                | "Position"
        )
    })
}
pub(super) fn watch(_: u64, changed: Arc<dyn Fn() + Send + Sync>) -> Result<Watch, String> {
    let bus = bus().ok_or(UNAVAILABLE)?;
    let disconnected = changed.clone();
    let closed = bus.connect_closed(move |_, _, _| disconnected());
    let mut subscriptions = Vec::new();
    let ownership = Arc::clone(&changed);
    subscriptions.push(bus.signal_subscribe(
        Some(DBUS),
        Some(DBUS),
        Some("NameOwnerChanged"),
        Some(BUS_PATH),
        Some(PLAYER),
        gio::DBusSignalFlags::NONE,
        move |_, _, _, _, _, _| ownership(),
    ));
    let properties = Arc::clone(&changed);
    subscriptions.push(bus.signal_subscribe(
        Some(PLAYER),
        Some(PROPERTIES),
        Some("PropertiesChanged"),
        Some(PATH),
        Some(INTERFACE),
        gio::DBusSignalFlags::NONE,
        move |_, _, _, _, _, data| {
            if affects_playback(data) {
                properties()
            }
        },
    ));
    subscriptions.push(bus.signal_subscribe(
        Some(PLAYER),
        Some(INTERFACE),
        Some("Seeked"),
        Some(PATH),
        None,
        gio::DBusSignalFlags::NONE,
        move |_, _, _, _, _, _| changed(),
    ));
    Ok(Watch {
        bus,
        subscriptions,
        closed: Some(closed),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn permitted_actions_and_metadata_follow_reported_properties() {
        let mut p = Properties::from([
            ("PlaybackStatus".into(), "Playing".to_variant()),
            ("CanControl".into(), true.to_variant()),
            ("CanPlay".into(), true.to_variant()),
            ("CanPause".into(), true.to_variant()),
            ("CanGoNext".into(), false.to_variant()),
            ("CanGoPrevious".into(), true.to_variant()),
            ("Position".into(), 1_234_567i64.to_variant()),
        ]);
        p.insert(
            "Metadata".into(),
            Properties::from([
                ("mpris:length".into(), 4_500_000i64.to_variant()),
                ("xesam:title".into(), "Title".to_variant()),
                (
                    "xesam:artist".into(),
                    vec!["Artist".to_owned()].to_variant(),
                ),
                (
                    "mpris:artUrl".into(),
                    "https://example.test/cover".to_variant(),
                ),
            ])
            .to_variant(),
        );
        let transport = playback("music", "bus@:1.8".into(), &p, PlaybackDetail::Transport);
        assert!(transport.available && !transport.actions.is_empty());
        assert!(transport.title.is_none() && transport.artists.is_empty());
        assert!(transport.position_ms.is_none() && transport.duration_ms.is_none());
        let state = playback("music", "bus@:1.8".into(), &p, PlaybackDetail::Track);
        assert!(state.available);
        assert_eq!(
            state.actions,
            vec![PlaybackAction::Pause, PlaybackAction::Previous]
        );
        assert_eq!(state.title.as_deref(), Some("Title"));
        assert_eq!(state.artists, vec!["Artist"]);
        assert_eq!(
            (state.duration_ms, state.position_ms),
            (Some(4500), Some(1234))
        );
        assert!(!serde_json::to_string(&state).unwrap().contains("https:"));
        p.insert("CanControl".into(), false.to_variant());
        assert!(
            playback("music", "id".into(), &p, PlaybackDetail::Transport)
                .actions
                .is_empty()
        );
        p.remove("PlaybackStatus");
        assert!(!playback("music", "id".into(), &p, PlaybackDetail::Track).available);
    }
    #[test]
    fn volume_only_signals_are_ignored_and_invalidated_metadata_refreshes() {
        let modified = Properties::from([("Volume".into(), 0.5f64.to_variant())]);
        assert!(!affects_playback(
            &(INTERFACE, &modified, Vec::<String>::new()).to_variant()
        ));
        assert!(affects_playback(
            &(INTERFACE, &modified, vec!["Metadata"]).to_variant()
        ));
    }
}

#[cfg(test)]
#[path = "spotify_linux_bus_tests.rs"]
mod bus_tests;
