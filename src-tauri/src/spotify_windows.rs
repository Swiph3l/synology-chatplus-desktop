use super::{bounded_text, PlaybackAction, PlaybackDetail, PlaybackState, SpotifyPlayback};
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc, Mutex, Weak,
};
use windows::{
    core::Result as WinResult,
    Foundation::TypedEventHandler,
    Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session,
        GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    },
};

const SPOTIFY_APP: &str = "SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify";
static CURRENT: Mutex<(u64, Option<Weak<Observer>>)> = Mutex::new((0, None));
static GENERATION: AtomicU64 = AtomicU64::new(1);

struct Binding {
    session: Session,
    key: String,
    playback: i64,
    metadata: i64,
    timeline: i64,
}

impl Drop for Binding {
    fn drop(&mut self) {
        let _ = self.session.RemovePlaybackInfoChanged(self.playback);
        let _ = self.session.RemoveMediaPropertiesChanged(self.metadata);
        let _ = self.session.RemoveTimelinePropertiesChanged(self.timeline);
    }
}

struct Observer {
    manager: Manager,
    changed: Arc<dyn Fn() + Send + Sync>,
    active: Mutex<Option<Binding>>,
    sessions_token: i64,
}

impl Drop for Observer {
    fn drop(&mut self) {
        let _ = self.manager.RemoveSessionsChanged(self.sessions_token);
    }
}

fn unique_spotify(manager: &Manager) -> WinResult<Option<Session>> {
    let sessions = manager.GetSessions()?;
    let candidates = (0..sessions.Size()?).map(|index| {
        let session = sessions.GetAt(index)?;
        Ok((session.SourceAppUserModelId()?.to_string_lossy(), session))
    });
    unique_packaged_session(candidates)
}

fn unique_packaged_session<T>(
    candidates: impl IntoIterator<Item = WinResult<(String, T)>>,
) -> WinResult<Option<T>> {
    let mut matched = None;
    for candidate in candidates {
        let (source, session) = candidate?;
        if source == SPOTIFY_APP {
            if matched.is_some() {
                return Ok(None);
            }
            matched = Some(session);
        }
    }
    Ok(matched)
}

fn bind(session: Session, changed: &Arc<dyn Fn() + Send + Sync>) -> WinResult<Binding> {
    let notify = changed.clone();
    let playback = session.PlaybackInfoChanged(&TypedEventHandler::new(move |_, _| {
        notify();
        Ok(())
    }))?;
    let notify = changed.clone();
    let metadata = session.MediaPropertiesChanged(&TypedEventHandler::new(move |_, _| {
        notify();
        Ok(())
    }));
    match metadata {
        Ok(metadata) => {
            let notify = changed.clone();
            let timeline =
                session.TimelinePropertiesChanged(&TypedEventHandler::new(move |_, _| {
                    notify();
                    Ok(())
                }));
            let timeline = match timeline {
                Ok(token) => token,
                Err(error) => {
                    let _ = session.RemoveMediaPropertiesChanged(metadata);
                    let _ = session.RemovePlaybackInfoChanged(playback);
                    return Err(error);
                }
            };
            Ok(Binding {
                session,
                key: format!("win-{}", GENERATION.fetch_add(1, Ordering::Relaxed)),
                playback,
                metadata,
                timeline,
            })
        }
        Err(error) => {
            let _ = session.RemovePlaybackInfoChanged(playback);
            Err(error)
        }
    }
}

// Keep subscriptions only while the configured desktop binding exists. A changed
// COM identity or ambiguous source invalidates every action from the old UI.
fn resolve() -> Option<(Session, String)> {
    let observer = CURRENT.lock().ok()?.1.as_ref()?.upgrade()?;
    let mut binding = observer.active.lock().ok()?;
    let session = unique_spotify(&observer.manager).ok().flatten();
    if binding.as_ref().map(|b| &b.session) != session.as_ref() {
        *binding = session.and_then(|s| bind(s, &observer.changed).ok());
    }
    binding.as_ref().map(|b| (b.session.clone(), b.key.clone()))
}

pub(crate) fn watch(
    generation: u64,
    changed: Arc<dyn Fn() + Send + Sync>,
) -> Result<Box<dyn Send>, String> {
    let manager = Manager::RequestAsync()
        .and_then(|op| op.join())
        .map_err(|_| "media_unavailable")?;
    let notify = changed.clone();
    let sessions_token = manager
        .SessionsChanged(&TypedEventHandler::new(move |_, _| {
            notify();
            Ok(())
        }))
        .map_err(|_| "media_unavailable")?;
    let observer = Arc::new(Observer {
        manager,
        changed,
        active: Mutex::new(None),
        sessions_token,
    });
    let mut current = CURRENT.lock().map_err(|_| "media_unavailable")?;
    if generation < current.0 {
        return Err("media_binding_replaced".into());
    }
    *current = (generation, Some(Arc::downgrade(&observer)));
    Ok(Box::new(observer))
}

fn actions(session: &Session) -> Vec<PlaybackAction> {
    let Ok(controls) = session.GetPlaybackInfo().and_then(|info| info.Controls()) else {
        return vec![];
    };
    [
        (PlaybackAction::Play, controls.IsPlayEnabled()),
        (PlaybackAction::Pause, controls.IsPauseEnabled()),
        (PlaybackAction::Next, controls.IsNextEnabled()),
        (PlaybackAction::Previous, controls.IsPreviousEnabled()),
    ]
    .into_iter()
    .filter_map(|(action, enabled)| enabled.unwrap_or(false).then_some(action))
    .collect()
}

fn milliseconds(start: i64, point: i64) -> Option<u64> {
    u64::try_from(point.checked_sub(start)?)
        .ok()
        .map(|ticks| ticks / 10_000)
}

pub(crate) fn snapshot(id: &str, detail: PlaybackDetail) -> SpotifyPlayback {
    let mut result = SpotifyPlayback::unavailable(id);
    let Some((session, key)) = resolve() else {
        return result;
    };
    result.state = match session
        .GetPlaybackInfo()
        .and_then(|info| info.PlaybackStatus())
    {
        Ok(Status::Playing) => PlaybackState::Playing,
        Ok(Status::Paused) => PlaybackState::Paused,
        Ok(Status::Stopped) => PlaybackState::Stopped,
        Ok(Status::Closed) | Err(_) => return result,
        _ => PlaybackState::Unknown,
    };
    result.available = true;
    result.session_id = Some(key);
    result.actions = actions(&session);
    if detail == PlaybackDetail::Track {
        track_details(&session, &mut result);
    }
    // The player can close, be replaced or become ambiguous during WinRT reads.
    if resolve().as_ref().map(|(_, key)| key) != result.session_id.as_ref() {
        return SpotifyPlayback::unavailable(id);
    }
    result
}

fn track_details(session: &Session, result: &mut SpotifyPlayback) {
    if let Ok(media) = session
        .TryGetMediaPropertiesAsync()
        .and_then(|op| op.join())
    {
        result.title = media
            .Title()
            .ok()
            .and_then(|v| bounded_text(&v.to_string_lossy()));
        if let Some(artist) = media
            .Artist()
            .ok()
            .and_then(|v| bounded_text(&v.to_string_lossy()))
        {
            result.artists.push(artist);
        }
    }
    if let Ok(timeline) = session.GetTimelineProperties() {
        if let (Ok(start), Ok(end)) = (timeline.StartTime(), timeline.EndTime()) {
            result.duration_ms = milliseconds(start.Duration, end.Duration).filter(|v| *v > 0);
            result.position_ms = timeline
                .Position()
                .ok()
                .and_then(|p| milliseconds(start.Duration, p.Duration))
                .filter(|p| result.duration_ms.is_some_and(|d| *p <= d));
        }
    }
}

pub(crate) fn control(
    id: &str,
    session_id: &str,
    action: PlaybackAction,
    detail: PlaybackDetail,
    authorized: &dyn Fn() -> bool,
) -> Result<SpotifyPlayback, String> {
    let (session, key) = resolve().ok_or("media_unavailable")?;
    if key != session_id || !actions(&session).contains(&action) || !authorized() {
        return Err("media_action_unavailable".into());
    }
    // Send to the validated COM object, never to the system's current session.
    let operation = match action {
        PlaybackAction::Play => session.TryPlayAsync(),
        PlaybackAction::Pause => session.TryPauseAsync(),
        PlaybackAction::Next => session.TrySkipNextAsync(),
        PlaybackAction::Previous => session.TrySkipPreviousAsync(),
    };
    if !operation.and_then(|op| op.join()).unwrap_or(false) {
        return Err("media_action_unavailable".into());
    }
    let updated = snapshot(id, detail);
    if updated.session_id.as_deref() == Some(session_id) {
        Ok(updated)
    } else {
        Ok(SpotifyPlayback::unavailable(id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handles_real_timeline_ranges_and_invalid_offsets() {
        assert_eq!(milliseconds(5_000_000, 6_000_000), Some(100));
        assert_eq!(milliseconds(1, 0), None);
        assert_eq!(milliseconds(i64::MIN, i64::MAX), None);
    }

    #[test]
    fn packaged_identity_is_exact_and_unbound_commands_fail_closed() {
        let choose = |ids: &[&str]| {
            unique_packaged_session(
                ids.iter()
                    .enumerate()
                    .map(|(index, id)| Ok((id.to_string(), index))),
            )
            .unwrap()
        };
        assert_eq!(
            choose(&[
                "Spotify.exe",
                "browser",
                "SpotifyAB.SpotifyMusic_fake!Spotify"
            ]),
            None
        );
        assert_eq!(choose(&["browser", SPOTIFY_APP]), Some(1));
        assert_eq!(choose(&[SPOTIFY_APP, SPOTIFY_APP]), None);
        assert!(unique_packaged_session([
            Ok((SPOTIFY_APP.to_owned(), 1)),
            Err(windows::core::Error::from_hresult(
                windows::Win32::Foundation::E_ACCESSDENIED
            ))
        ])
        .is_err());
        assert!(!snapshot("unconfigured", PlaybackDetail::Track).available);
        assert!(control(
            "unconfigured",
            "old-session",
            PlaybackAction::Next,
            PlaybackDetail::Transport,
            &|| { false }
        )
        .is_err());
    }
}
