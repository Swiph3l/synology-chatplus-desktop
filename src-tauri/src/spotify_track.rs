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
    let (kind, id) = if source.scheme() == "spotify"
        && source.cannot_be_a_base()
        && source.query().is_none()
        && source.fragment().is_none()
    {
        source.path().split_once(':')?
    } else {
        if source.origin().ascii_serialization() != "https://open.spotify.com"
            || !source.username().is_empty()
            || source.password().is_some()
        {
            return None;
        }
        let path = source.path().strip_prefix('/')?.trim_end_matches('/');
        let (first, rest) = path.split_once('/')?;
        if first == "embed" || spotify_locale(first) {
            rest.split_once('/')?
        } else {
            (first, rest)
        }
    };
    if id.len() != 22 || !id.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return None;
    }
    let path = match (destination, kind) {
        (Destination::Preview, "track") => "embed/track",
        (Destination::FullTrack, "track" | "playlist" | "album") => kind,
        _ => return None,
    };
    Url::parse(&format!("https://open.spotify.com/{path}/{id}")).ok()
}

fn spotify_locale(segment: &str) -> bool {
    let Some(tag) = segment.strip_prefix("intl-") else {
        return false;
    };
    let valid = |part: &str| part.len() == 2 && part.bytes().all(|b| b.is_ascii_alphabetic());
    let mut parts = tag.split('-');
    parts.next().is_some_and(valid) && parts.next().is_none_or(valid) && parts.next().is_none()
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
    fn public_catalog_and_uri_links_rebuild_an_https_destination_without_invoking_an_app() {
        let id = "11dFghVXANMlKmJXsNCbNl";
        for kind in ["album", "playlist", "track"] {
            let canonical = format!("https://open.spotify.com/{kind}/{id}");
            for raw in [
                format!("spotify:{kind}:{id}"),
                format!("{canonical}?si=share"),
            ] {
                let source = Url::parse(&raw).unwrap();
                assert_eq!(
                    target(&source, Destination::FullTrack).unwrap().as_str(),
                    canonical
                );
                assert_eq!(
                    target(&source, Destination::Preview).is_some(),
                    kind == "track"
                );
            }
        }
        for raw in [
            format!("spotify://track:{id}"),
            format!("spotify:track:{id}?next=https://example.com"),
            format!("spotify:track:{id}#state"),
            format!("spotify:local:{id}"),
            format!("spotify:track:{id}:extra"),
            format!("https://open.spotify.com.example/album/{id}"),
            format!("https://user@open.spotify.com/playlist/{id}"),
        ] {
            assert!(Url::parse(&raw)
                .ok()
                .and_then(|u| target(&u, Destination::FullTrack))
                .is_none());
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
