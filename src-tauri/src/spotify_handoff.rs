use crate::{providers::ProviderId, state::Settings};

pub(crate) fn configured(settings: &Settings, id: &str) -> bool {
    settings.services.iter().any(|service| {
        service.id == id && service.enabled && service.provider == ProviderId::Spotify
    })
}

// Limit the app handoff to the registered Microsoft Store package. Launching
// an arbitrary program which registered the spotify: scheme is insufficient.
#[cfg(windows)]
const PACKAGE_FAMILY: &str = "SpotifyAB.SpotifyMusic_zpdnekdrzrea0";

#[cfg(windows)]
pub(crate) async fn available() -> bool {
    use windows::{
        Foundation::Uri,
        System::{LaunchQuerySupportStatus, LaunchQuerySupportType, Launcher},
    };
    let Ok(uri) = Uri::CreateUri(&"spotify:".into()) else {
        return false;
    };
    let Ok(query) = Launcher::QueryUriSupportWithPackageFamilyNameAsync(
        &uri,
        LaunchQuerySupportType::Uri,
        &PACKAGE_FAMILY.into(),
    ) else {
        return false;
    };
    query
        .await
        .is_ok_and(|status| status == LaunchQuerySupportStatus::Available)
}

#[cfg(not(windows))]
pub(crate) async fn available() -> bool {
    false
}

#[cfg(windows)]
pub(crate) async fn launch(app: &tauri::AppHandle, id: String) -> Result<(), String> {
    use windows::{
        Foundation::Uri,
        System::{Launcher, LauncherOptions},
    };
    if !available().await {
        return Err("Spotify desktop app unavailable.".into());
    }
    let (send, receive) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let operation = configured(&crate::state::current(&handle), &id)
            .then(|| -> windows::core::Result<_> {
                let options = LauncherOptions::new()?;
                options.SetTargetApplicationPackageFamilyName(&PACKAGE_FAMILY.into())?;
                Launcher::LaunchUriWithOptionsAsync(&Uri::CreateUri(&"spotify:".into())?, &options)
            })
            .and_then(Result::ok);
        let _ = send.send(operation);
    })
    .map_err(|_| "Could not open Spotify.")?;
    let Some(operation) = receive.await.ok().flatten() else {
        return Err("Could not open Spotify.".into());
    };
    operation
        .await
        .ok()
        .filter(|opened| *opened)
        .map(|_| ())
        .ok_or_else(|| "Could not open Spotify.".into())
}

#[cfg(not(windows))]
pub(crate) async fn launch(_app: &tauri::AppHandle, _id: String) -> Result<(), String> {
    Err("Spotify desktop app unavailable.".into())
}
