use serde::Deserialize;
use url::Url;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Destination {
    Preview,
    FullTrack,
}

pub(crate) const PREVIEW_UPDATE: &str = "chatplus-spotify-preview-transport";

pub(crate) fn preview_update(
    provider: crate::providers::ProviderId,
    source: &Url,
    packet: &str,
) -> bool {
    packet == PREVIEW_UPDATE
        && provider == crate::providers::ProviderId::Spotify
        && source.path().starts_with("/embed/track/")
        && target(source, Destination::Preview).is_some()
}

pub(crate) fn target(source: &Url, destination: Destination) -> Option<Url> {
    if source.origin().ascii_serialization() != "https://open.spotify.com"
        || !source.username().is_empty()
        || source.password().is_some()
    {
        return None;
    }
    let segments: Vec<_> = source
        .path()
        .strip_suffix('/')
        .unwrap_or(source.path())
        .split('/')
        .collect();
    let id = match segments.as_slice() {
        ["", "track", id] | ["", "embed", "track", id] => id,
        ["", locale, "track", id]
            if locale.strip_prefix("intl-").is_some_and(|tag| {
                let mut parts = tag.split('-');
                let valid =
                    |part: &str| part.len() == 2 && part.bytes().all(|b| b.is_ascii_alphabetic());
                parts.next().is_some_and(valid)
                    && parts.next().is_none_or(valid)
                    && parts.next().is_none()
            }) =>
        {
            id
        }
        _ => return None,
    };
    if id.len() != 22 || !id.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return None;
    }
    let path = match destination {
        Destination::Preview => "embed/track",
        Destination::FullTrack => "track",
    };
    Url::parse(&format!("https://open.spotify.com/{path}/{id}")).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transport_invalidation_is_fixed_and_scoped_to_the_public_preview() {
        use crate::providers::ProviderId;
        let packet = "chatplus-spotify-preview-transport";
        let preview =
            Url::parse("https://open.spotify.com/embed/track/11dFghVXANMlKmJXsNCbNl").unwrap();
        assert!(preview_update(ProviderId::Spotify, &preview, packet));
        assert!(!preview_update(ProviderId::CustomWeb, &preview, packet));
        assert!(!preview_update(ProviderId::Spotify, &preview, "play"));
        for raw in [
            "https://accounts.spotify.com/embed/track/11dFghVXANMlKmJXsNCbNl",
            "https://open.spotify.com/track/11dFghVXANMlKmJXsNCbNl",
            "https://open.spotify.com/embed/track/short",
        ] {
            assert!(!preview_update(
                ProviderId::Spotify,
                &Url::parse(raw).unwrap(),
                packet
            ));
        }
    }

    #[test]
    fn public_track_links_and_current_preview_rebuild_only_the_requested_official_route() {
        let id = "11dFghVXANMlKmJXsNCbNl";
        for path in ["track", "intl-pl/track", "intl-pt-BR/track", "embed/track"] {
            let source = Url::parse(&format!(
                "https://open.spotify.com/{path}/{id}/?si=share#fragment"
            ))
            .unwrap();
            for (dest, expected) in [
                (Destination::Preview, "embed/track"),
                (Destination::FullTrack, "track"),
            ] {
                assert_eq!(
                    target(&source, dest).unwrap().as_str(),
                    format!("https://open.spotify.com/{expected}/{id}")
                );
            }
        }
    }

    #[test]
    fn refuses_unsupported_origins_and_content() {
        let id = "11dFghVXANMlKmJXsNCbNl";
        for raw in [
            format!("http://open.spotify.com/track/{id}"),
            format!("https://open.spotify.com:444/track/{id}"),
            format!("https://name@open.spotify.com/track/{id}"),
            format!("https://open.spotify.com.example/track/{id}"),
            format!("https://accounts.spotify.com/track/{id}"),
            format!("https://open.spotify.com/album/{id}"),
            format!("https://open.spotify.com/track/{id}/other"),
            format!("https://open.spotify.com/invalid/track/{id}"),
            format!("https://open.spotify.com/intl-/track/{id}"),
            "https://open.spotify.com/track/short".to_string(),
            "https://open.spotify.com/track/11dFghVXANMlKmJXsNCbN_".to_string(),
        ] {
            assert!(target(&Url::parse(&raw).unwrap(), Destination::Preview).is_none());
        }
    }
}
