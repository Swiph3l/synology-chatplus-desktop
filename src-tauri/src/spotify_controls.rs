use crate::providers::{ProviderId, ServiceConfig};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager};

#[path = "spotify_web.rs"]
mod web;
pub(crate) const WEB_SCRIPT: &str = web::SCRIPT;

#[cfg(target_os = "linux")]
#[path = "spotify_linux.rs"]
mod platform;
#[cfg(windows)]
#[path = "spotify_windows.rs"]
mod platform;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum PlaybackAction {
    Play,
    Pause,
    Next,
    Previous,
}
#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub(crate) enum ControlAction {
    Transport(PlaybackAction),
    Volume {
        #[serde(rename = "volumePercent")]
        percent: u8,
    },
}
#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum PlaybackDetail {
    Transport,
    Track,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum PlaybackState {
    Playing,
    Paused,
    #[allow(
        dead_code,
        reason = "GSMTC and MPRIS do not distinguish buffering from other transitions"
    )]
    Buffering,
    Stopped,
    Unknown,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SpotifyPlayback {
    pub service_id: String,
    pub source: &'static str,
    pub session_id: Option<String>,
    pub state: PlaybackState,
    pub title: Option<String>,
    pub artists: Vec<String>,
    pub duration_ms: Option<u64>,
    pub position_ms: Option<u64>,
    pub volume_percent: Option<u8>,
    pub actions: Vec<PlaybackAction>,
    pub available: bool,
    pub issue: Option<web::MediaIssue>,
    pub protection: Option<web::Protection>,
}
impl SpotifyPlayback {
    pub(crate) fn unavailable(id: &str) -> Self {
        Self {
            service_id: id.to_owned(),
            source: "external",
            session_id: None,
            state: PlaybackState::Unknown,
            title: None,
            artists: Vec::new(),
            duration_ms: None,
            position_ms: None,
            volume_percent: None,
            actions: Vec::new(),
            available: false,
            issue: None,
            protection: None,
        }
    }
}
pub(crate) fn bounded_text(value: &str) -> Option<String> {
    let printable = |c: &char| {
        let directional = matches!(*c, '\u{61c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}');
        !c.is_control() && !directional
    };
    let value: String = value.chars().filter(printable).take(256).collect();
    let value = value.trim();
    (!value.is_empty()).then(|| value.to_owned())
}

fn selected(services: &[ServiceConfig]) -> Option<&str> {
    let mut ids = services
        .iter()
        .filter(|s| s.enabled && s.provider == ProviderId::Spotify && s.web.control_spotify_app);
    let id = ids.next()?.id.as_str();
    ids.next().is_none().then_some(id)
}

#[derive(Default)]
pub(crate) struct Monitor(Mutex<MonitorState>);
#[derive(Default)]
struct MonitorState {
    generation: u64,
    binding: Option<Binding>,
    web: std::collections::HashMap<String, WebBinding>,
}

#[derive(Default)]
struct WebBinding {
    identity: Arc<()>,
    target: Option<TransportTarget>,
    running: bool,
    dirty: bool,
}
#[derive(Clone, PartialEq, Eq)]
struct TransportTarget {
    session: String,
    state: PlaybackState,
    actions: Vec<PlaybackAction>,
}

impl TransportTarget {
    fn from_playback(playback: &SpotifyPlayback) -> Option<Self> {
        if !playback.available
            || (playback.actions.is_empty() && playback.state != PlaybackState::Playing)
        {
            return None;
        }
        Some(Self {
            session: playback.session_id.clone()?,
            state: playback.state,
            actions: playback.actions.clone(),
        })
    }

    fn tray(self, id: &str) -> (String, String, Vec<PlaybackAction>) {
        (id.to_owned(), self.session, self.actions)
    }
}
#[cfg(target_os = "linux")]
type PlatformWatch = platform::Watch;
#[cfg(not(target_os = "linux"))]
type PlatformWatch = Box<dyn Send>;
struct Binding {
    id: String,
    generation: u64,
    watch_started: bool,
    watch: Option<PlatformWatch>,
    refresh_running: bool,
    refresh_pending: bool,
    sample: u64,
    // Tray actions retain only the last verified session and capabilities.
    target: Option<TransportTarget>,
}
impl Monitor {
    fn with<T>(&self, f: impl FnOnce(&mut MonitorState) -> T) -> T {
        f(&mut self.0.lock().unwrap_or_else(|e| e.into_inner()))
    }
}
impl MonitorState {
    fn current(&mut self, id: &str, generation: u64) -> Option<&mut Binding> {
        self.binding
            .as_mut()
            .filter(|b| b.id == id && b.generation == generation)
    }
}
fn generation(app: &AppHandle, id: &str) -> Option<u64> {
    let settings = crate::state::current(app);
    if selected(&settings.services) != Some(id) {
        return None;
    }
    app.state::<Monitor>().with(|m| {
        m.binding
            .as_ref()
            .filter(|b| b.id == id)
            .map(|b| b.generation)
    })
}
const UNAVAILABLE: &str = "The Spotify playback session is unavailable.";

pub(crate) fn settings_changed(app: &AppHandle) {
    let Some(monitor) = app.try_state::<Monitor>() else {
        return;
    };
    // Read settings while holding the monitor so concurrent reconciliations
    // cannot reinstall an earlier binding after a newer settings write.
    let change = monitor.with(|m| {
        let settings = crate::state::current(app);
        m.web.retain(|id, _| {
            settings.services.iter().any(|s| {
                s.id == *id
                    && s.enabled
                    && s.provider == ProviderId::Spotify
                    && !s.web.control_spotify_app
            })
        });
        let id = selected(&settings.services);
        if m.binding.as_ref().map(|b| b.id.as_str()) == id {
            return None;
        }
        let old = m.binding.take();
        m.generation = m.generation.wrapping_add(1);
        m.binding = id.map(|id| Binding {
            id: id.to_owned(),
            generation: m.generation,
            watch_started: false,
            watch: None,
            refresh_running: false,
            refresh_pending: false,
            sample: 0,
            target: None,
        });
        Some((old, id.map(str::to_owned), m.generation))
    });
    let Some((old, new, generation)) = change else {
        return;
    };
    if let Some(binding) = old {
        let _ = app.emit_to("main", "spotify-playback-changed", &binding.id);
        drop(binding);
    }
    crate::tray::refresh(app);
    if let Some(id) = new {
        request_refresh(app, &id, generation);
    }
}

fn request_refresh(app: &AppHandle, id: &str, generation: u64) {
    let start = app.state::<Monitor>().with(|m| {
        let Some(b) = m.current(id, generation) else {
            return false;
        };
        if b.refresh_running {
            b.refresh_pending = true;
            return false;
        }
        b.refresh_running = true;
        true
    });
    if !start {
        return;
    }
    let app = app.clone();
    let id = id.to_owned();
    tauri::async_runtime::spawn(async move {
        loop {
            let _ = sample(&app, &id, generation, PlaybackDetail::Transport, None).await;
            let again = app.state::<Monitor>().with(|m| {
                let b = m.current(&id, generation)?;
                if std::mem::take(&mut b.refresh_pending) {
                    return Some(true);
                }
                b.refresh_running = false;
                Some(false)
            });
            if again == Some(true) {
                continue;
            }
            if again.is_some() {
                let _ = app.emit_to("main", "spotify-playback-changed", &id);
            }
            break;
        }
    });
}

fn ensure_watch(app: &AppHandle, id: &str, generation: u64) {
    let start = app.state::<Monitor>().with(|m| {
        let Some(b) = m.current(id, generation) else {
            return false;
        };
        #[cfg(target_os = "linux")]
        if b.watch.as_ref().is_some_and(|watch| !watch.alive()) {
            b.watch.take();
            b.watch_started = false;
        }
        !std::mem::replace(&mut b.watch_started, true)
    });
    if !start {
        return;
    }
    let handle = app.clone();
    let player = id.to_owned();
    let watch = platform::watch(
        generation,
        Arc::new(move || request_refresh(&handle, &player, generation)),
    )
    .ok();
    app.state::<Monitor>().with(|m| {
        if let Some(b) = m.current(id, generation) {
            b.watch_started = watch.is_some();
            b.watch = watch;
        }
    });
}

async fn sample(
    app: &AppHandle,
    id: &str,
    version: u64,
    detail: PlaybackDetail,
    action: Option<(String, PlaybackAction)>,
) -> Result<SpotifyPlayback, String> {
    let app = app.clone();
    let id = id.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let authorized = || generation(&app, &id) == Some(version);
        if !authorized() {
            return Err(UNAVAILABLE.into());
        }
        let serial = app
            .state::<Monitor>()
            .with(|m| {
                let b = m.current(&id, version)?;
                b.sample = b.sample.wrapping_add(1);
                Some(b.sample)
            })
            .ok_or(UNAVAILABLE)?;
        ensure_watch(&app, &id, version);
        if !authorized() {
            return Err(UNAVAILABLE.into());
        }
        let mut state = match action {
            Some((session, action)) => {
                let prefix = format!("{version}/");
                let owner = session
                    .strip_prefix(&prefix)
                    .filter(|s| !s.is_empty() && s.len() <= 256)
                    .ok_or(UNAVAILABLE)?;
                platform::control(&id, owner, action, detail, &authorized)?
            }
            None => platform::snapshot(&id, detail),
        };
        if !authorized() {
            return Err(UNAVAILABLE.into());
        }
        state.session_id = state.session_id.map(|s| format!("{version}/{s}"));
        let target = TransportTarget::from_playback(&state);
        let update = app
            .state::<Monitor>()
            .with(|m| {
                let b = m.current(&id, version)?;
                if b.sample != serial || b.target == target {
                    return Some(false);
                }
                b.target = target;
                Some(true)
            })
            .ok_or(UNAVAILABLE)?;
        if update {
            crate::tray::refresh(&app);
        }
        Ok(state)
    })
    .await
    .map_err(|_| UNAVAILABLE.to_owned())?
}

// Native title, navigation and audio events invalidate the transport snapshot.
// Coalesce overlapping reads and retain only actions for the tray. The shell
// requests track metadata separately, while its panel is visible.
pub(crate) fn web_changed(app: &AppHandle, id: &str) {
    if !web::selected(app, id) {
        return;
    }
    let Some(monitor) = app.try_state::<Monitor>() else {
        return;
    };
    let Some(identity) = monitor.with(|m| {
        let binding = m.web.entry(id.to_owned()).or_default();
        if binding.running {
            binding.dirty = true;
            return None;
        }
        binding.running = true;
        Some(Arc::clone(&binding.identity))
    }) else {
        return;
    };
    let app = app.clone();
    let id = id.to_owned();
    tauri::async_runtime::spawn(async move {
        loop {
            let state = web::sample(&app, &id, None, false, false).await.ok();
            let target = state.as_ref().and_then(TransportTarget::from_playback);
            let outcome = app.state::<Monitor>().with(|m| {
                let b = m
                    .web
                    .get_mut(&id)
                    .filter(|b| Arc::ptr_eq(&b.identity, &identity))?;
                if std::mem::take(&mut b.dirty) {
                    return Some((true, false));
                }
                b.running = false;
                let changed = b.target != target;
                b.target = target;
                Some((false, changed))
            });
            match outcome {
                Some((true, _)) => continue,
                Some((false, changed)) => {
                    if changed {
                        crate::tray::refresh(&app);
                    }
                    let _ = app.emit_to("main", "spotify-playback-changed", &id);
                }
                None => {}
            }
            break;
        }
    });
}

pub(crate) fn web_tray_actions(
    app: &AppHandle,
    id: &str,
) -> Option<(String, String, Vec<PlaybackAction>)> {
    if !web::selected(app, id) {
        return None;
    }
    app.try_state::<Monitor>()?
        .with(|m| Some(m.web.get(id)?.target.clone()?.tray(id)))
}

pub(crate) async fn get(
    app: &AppHandle,
    id: &str,
    check_media: bool,
    detail: PlaybackDetail,
) -> Result<SpotifyPlayback, String> {
    let embedded = web::selected(app, id);
    if detail == PlaybackDetail::Transport {
        // Native events have already sampled the session. A collapsed footer
        // never wakes a provider or requests media properties from the OS.
        let mut result = SpotifyPlayback::unavailable(id);
        let target = app.state::<Monitor>().with(|m| {
            if embedded {
                m.web.get(id)?.target.clone()
            } else {
                let settings = crate::state::current(app);
                (selected(&settings.services) == Some(id)).then_some(())?;
                m.binding.as_ref().filter(|b| b.id == id)?.target.clone()
            }
        });
        if let Some(target) = target {
            result.source = if embedded { "web" } else { "external" };
            result.session_id = Some(target.session);
            result.state = target.state;
            result.actions = target.actions;
            result.available = true;
        }
        return Ok(result);
    }
    if embedded {
        return web::sample(app, id, None, check_media, true).await;
    }
    settings_changed(app);
    let version = generation(app, id).ok_or(UNAVAILABLE)?;
    sample(app, id, version, PlaybackDetail::Track, None).await
}
pub(crate) async fn control(
    app: &AppHandle,
    id: &str,
    session: &str,
    action: ControlAction,
    detail: PlaybackDetail,
) -> Result<SpotifyPlayback, String> {
    if matches!(action, ControlAction::Volume { percent } if percent > 100) {
        return Err(UNAVAILABLE.into());
    }
    if session.starts_with("web/") {
        return web::sample(
            app,
            id,
            Some((session, action)),
            false,
            detail == PlaybackDetail::Track,
        )
        .await;
    }
    let ControlAction::Transport(action) = action else {
        return Err(UNAVAILABLE.into());
    };
    let version = generation(app, id).ok_or(UNAVAILABLE)?;
    let result = sample(app, id, version, detail, Some((session.to_owned(), action))).await;
    if result.is_ok() {
        let _ = app.emit_to("main", "spotify-playback-changed", id);
    }
    result
}
pub(crate) fn tray_actions(
    app: &AppHandle,
    services: &[ServiceConfig],
) -> Option<(String, String, Vec<PlaybackAction>)> {
    let id = selected(services)?;
    app.try_state::<Monitor>()?.with(|m| {
        let b = m.binding.as_ref().filter(|b| b.id == id)?;
        Some(b.target.clone()?.tray(id))
    })
}

#[cfg(not(any(windows, target_os = "linux")))]
mod platform {
    use super::*;
    pub(super) fn watch(_: u64, _: Arc<dyn Fn() + Send + Sync>) -> Result<Box<dyn Send>, String> {
        Err(UNAVAILABLE.into())
    }
    pub(super) fn snapshot(id: &str, _: PlaybackDetail) -> SpotifyPlayback {
        SpotifyPlayback::unavailable(id)
    }
    pub(super) fn control(
        _: &str,
        _: &str,
        _: PlaybackAction,
        _: PlaybackDetail,
        _: &dyn Fn() -> bool,
    ) -> Result<SpotifyPlayback, String> {
        Err(UNAVAILABLE.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_single_enabled_opted_in_spotify_service_can_bind() {
        let service = |id: &str| {
            serde_json::from_value::<ServiceConfig>(serde_json::json!({"id":id,"provider":"spotify","name":"Spotify","url":"https://open.spotify.com/","enabled":true,"controlSpotifyApp":true})).unwrap()
        };
        let a = service("first");
        let mut b = service("second");
        assert_eq!(selected(&[a.clone(), b.clone()]), None);
        b.enabled = false;
        assert_eq!(selected(&[a.clone(), b]), Some("first"));
        let mut other = a.clone();
        other.provider = ProviderId::Discord;
        assert_eq!(selected(&[other]), None);
        let mut off = a;
        off.web.control_spotify_app = false;
        assert_eq!(selected(&[off]), None);
    }
    #[test]
    fn metadata_is_bounded_and_excludes_controls() {
        assert_eq!(bounded_text(" \u{202e}\n"), None);
        assert_eq!(bounded_text("  Artist\r\n ").as_deref(), Some("Artist"));
        assert_eq!(
            bounded_text(&"🎵".repeat(300)).unwrap().chars().count(),
            256
        );
    }
}
