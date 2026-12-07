use super::{
    bounded_text, ControlAction, PlaybackAction, PlaybackState, SpotifyPlayback, UNAVAILABLE,
};
use crate::providers::ProviderId;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

pub(super) const SCRIPT: &str = include_str!("../../src/theme/providers/spotify-media.js");

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum MediaIssue {
    Network,
    Decode,
    Source,
    EmeMissing,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Snapshot {
    token: String,
    state: PlaybackState,
    title: Option<String>,
    artist: Option<String>,
    actions: Vec<PlaybackAction>,
    #[serde(rename = "volumePercent")]
    volume_percent: Option<u8>,
    issue: Option<MediaIssue>,
    probe: Protection,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Protection {
    Idle,
    Pending,
    EmeMissing,
    AacMissing,
    Accepted,
    Indeterminate,
    NoTestedSystem,
}

async fn read(view: &tauri::Webview, script: String) -> Result<Snapshot, String> {
    let (send, mut receive) = tokio::sync::mpsc::channel(1);
    view.eval_with_callback(script, move |result| {
        let snapshot = (result.len() <= 8192)
            .then(|| serde_json::from_str::<Snapshot>(&result).ok())
            .flatten();
        let _ = send.try_send(snapshot);
    })
    .map_err(|_| UNAVAILABLE.to_owned())?;
    tokio::time::timeout(std::time::Duration::from_secs(2), receive.recv())
        .await
        .ok()
        .flatten()
        .flatten()
        .filter(|s| {
            valid_token(&s.token)
                && s.actions.len() <= 4
                && s.volume_percent.is_none_or(|v| v <= 100)
        })
        .ok_or_else(|| UNAVAILABLE.to_owned())
}

pub(super) fn selected(app: &AppHandle, id: &str) -> bool {
    crate::state::current(app).services.iter().any(|s| {
        s.id == id && s.enabled && s.provider == ProviderId::Spotify && !s.web.control_spotify_app
    })
}

pub(super) async fn sample(
    app: &AppHandle,
    id: &str,
    action: Option<(&str, ControlAction)>,
    check: bool,
    details: bool,
) -> Result<SpotifyPlayback, String> {
    let unavailable = || UNAVAILABLE.to_owned();
    if !selected(app, id) {
        return Err(unavailable());
    }
    let view = app
        .get_webview(&crate::services::label(id))
        .ok_or_else(unavailable)?;
    let authorizes = || {
        selected(app, id)
            && view.url().is_ok_and(|url| {
                url.origin().ascii_serialization() == "https://open.spotify.com"
                    && url.username().is_empty()
                    && url.password().is_none()
            })
    };
    if !authorizes() {
        return Err(unavailable());
    }
    let (token, action) = match action {
        Some((session, action)) => {
            let token = session
                .strip_prefix("web/")
                .filter(|token| valid_token(token))
                .ok_or_else(unavailable)?;
            (Some(token), Some(action))
        }
        None => (None, None),
    };
    let script = |token: Option<&str>, action: Option<ControlAction>, check: bool| {
        format!("window.top === window && location.origin === 'https://open.spotify.com' && window.__chatplusSpotifyPlayer?.({}, {}, {check}, {details})",
            serde_json::json!(token), serde_json::json!(action))
    };
    let mut result = read(&view, script(token, action, check)).await?;
    if token.is_some_and(|t| t != result.token) {
        return Err(unavailable());
    }
    // A user-requested EME probe can resolve asynchronously. Sample its
    // fixed result briefly, without prompting for a license or running a timer
    // between requests. Never replay a transport action when reading it back.
    if check {
        for delay in [100, 300, 800] {
            if result.probe != Protection::Pending {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
            if !authorizes() {
                return Err(unavailable());
            }
            result = read(&view, script(Some(&result.token), None, false)).await?;
        }
        if result.probe == Protection::Pending {
            result.probe = Protection::Indeterminate;
        }
    }
    if !authorizes() {
        return Err(unavailable());
    }
    Ok(SpotifyPlayback {
        source: "web",
        session_id: Some(format!("web/{}", result.token)),
        available: true,
        state: result.state,
        actions: result.actions,
        volume_percent: result.volume_percent,
        title: result.title.as_deref().and_then(bounded_text),
        artists: result
            .artist
            .as_deref()
            .and_then(bounded_text)
            .into_iter()
            .collect(),
        issue: result.issue,
        protection: Some(result.probe),
        ..SpotifyPlayback::unavailable(id)
    })
}

fn valid_token(token: &str) -> bool {
    token.len() == 32 && token.bytes().all(|b| b.is_ascii_hexdigit())
}
