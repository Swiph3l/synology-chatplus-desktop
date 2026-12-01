use crate::{providers::ServiceConfig, spotify_handoff, state};
use tauri::{AppHandle, Emitter, Manager};
use url::Url;

fn accounts(url: &Url) -> bool {
    url.origin().ascii_serialization() == "https://accounts.spotify.com"
        && url.username().is_empty()
        && url.password().is_none()
}

fn login_route(url: &Url) -> Option<&str> {
    if !accounts(url) {
        return None;
    }
    let path = url.path().strip_prefix('/')?;
    let (first, rest) = path.split_once('/').unwrap_or((path, ""));
    if first == "login" {
        return Some(rest.trim_end_matches('/'));
    }
    if first.len() > 5 || !first.bytes().all(|b| b.is_ascii_alphabetic() || b == b'-') {
        return None;
    }
    if rest == "login" {
        return Some("");
    }
    rest.strip_prefix("login/")
        .map(|route| route.trim_end_matches('/'))
}

pub(crate) fn page(app: &AppHandle, id: &str) -> bool {
    spotify_handoff::configured(&state::current(app), id)
        && app
            .get_webview(&crate::services::label(id))
            .and_then(|view| view.url().ok())
            .is_some_and(|url| login_route(&url).is_some())
}

pub(crate) fn changed(app: &AppHandle, id: &str, notice: &str) {
    let _ = app.emit_to("main", "spotify-sign-in", (id, notice));
}

pub(crate) fn loaded(app: &AppHandle, id: &str, url: &Url) {
    changed(
        app,
        id,
        if login_route(url).is_some() {
            "email"
        } else {
            ""
        },
    );
}

pub(crate) fn block_google(
    app: &AppHandle,
    service: &ServiceConfig,
    target: &Url,
    source: &str,
) -> bool {
    if service.provider != crate::providers::ProviderId::Spotify
        || login_route(target) != Some("google")
    {
        return false;
    }
    // Spotify's same-tab link would redirect to Google's disallowed embedded
    // OAuth endpoint. Leave the existing Spotify email form and return URL intact.
    if source == "main" && page(app, &service.id) {
        changed(app, &service.id, "google");
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identifies_only_first_party_login_routes_without_exposing_url_state() {
        for (raw, expected) in [
            (
                "https://accounts.spotify.com/pl/login?continue=private",
                Some(""),
            ),
            ("https://accounts.spotify.com/login/google", Some("google")),
            (
                "https://accounts.spotify.com/pt-BR/login/google/?state=private",
                Some("google"),
            ),
            ("https://accounts.spotify.com/en/login/apple", Some("apple")),
            (
                "https://accounts.spotify.com/en/login/facebook",
                Some("facebook"),
            ),
            ("https://accounts.spotify.com/en/account", None),
            ("https://open.spotify.com/login/google", None),
            ("https://accounts.spotify.com.example/en/login/google", None),
            ("https://user@accounts.spotify.com/en/login/google", None),
            ("https://accounts.spotify.com:444/en/login/google", None),
            ("http://accounts.spotify.com/en/login/google", None),
        ] {
            assert_eq!(login_route(&Url::parse(raw).unwrap()), expected);
        }
    }
}
