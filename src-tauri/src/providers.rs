//! Closed provider registry. Remote services never receive native IPC permissions.
use serde::{Deserialize, Serialize};
use url::Url;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ProviderId {
    SynologyChatplus,
    SynologyChat,
    Slack,
    Discord,
    Whatsapp,
    Messenger,
    Mattermost,
    CustomWeb,
    Spotify,
    Tiktok,
}
pub const SPOTIFY_WEB_PLAYER: &str = "https://open.spotify.com/";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderDefinition {
    pub id: ProviderId,
    pub display_name: &'static str,
    pub icon: &'static str,
    pub experimental: bool,
    pub unread: bool,
    pub notifications: bool,
    pub theme: bool,
    pub integration: IntegrationCapabilities,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationCapabilities {
    mode: IntegrationMode,
    attachment_download: &'static str,
    automatic_hibernation: bool,
    binary_unread_source: Option<&'static str>,
    exact_count_scope: Option<&'static str>,
    confirmed_remote_read: Option<&'static str>,
    pub read_actions: crate::provider_read::Capabilities,
    notification_click: Option<&'static str>,
    provider_toast_withdrawal: bool,
    notification_center_dismissal: Option<&'static str>,
    background_updates: Option<&'static str>,
    media: MediaCapabilities,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "kebab-case")]
enum IntegrationMode {
    Webview,
    Hybrid,
    Native,
    ExternalFallback,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MediaCapabilities {
    playback: &'static str,
    desktop_controls: Option<&'static str>,
    file_and_clipboard_input: &'static str,
    capture_permission: &'static str,
    voice_video_calls: &'static str,
    desktop_control_transport: Option<IntegrationMode>,
    explicit_browser_handoff: Option<IntegrationMode>,
    background_playback: &'static str,
}

impl ProviderId {
    pub fn definition(self) -> ProviderDefinition {
        use ProviderId::*;
        let (display_name, icon, binary_unread_source) = match self {
            SynologyChatplus => ("ChatPlus", "CP", Some("navigation-and-browser-arrivals")),
            SynologyChat => (
                "Synology Chat",
                "SC",
                Some("navigation-and-browser-arrivals"),
            ),
            Discord => (
                "Discord",
                "D",
                Some("direct-messages-and-optional-guild-activity"),
            ),
            Whatsapp => ("WhatsApp", "WA", Some("notification-attention")),
            Messenger => (
                "Messenger",
                "ME",
                Some("inbox-markers-and-browser-arrivals"),
            ),
            Mattermost => ("Mattermost", "M", Some("sidebar-and-browser-arrivals")),
            Slack => ("Slack", "S", Some("sidebar-and-browser-arrivals")),
            CustomWeb => ("Custom web app", "Web", None),
            Spotify => ("Spotify", "SP", None),
            Tiktok => ("TikTok", "TT", None),
        };
        let unread = binary_unread_source.is_some();
        let notifications = unread || self == CustomWeb;
        let notification_click = if !notifications {
            None
        } else if cfg!(windows) {
            Some("originating-account-and-retained-browser-callback")
        } else if cfg!(target_os = "linux") {
            Some("originating-account-and-retained-callback-on-desktop-tap")
        } else {
            None
        };
        ProviderDefinition {
            id: self,
            display_name,
            icon,
            experimental: !matches!(self, SynologyChatplus | SynologyChat),
            unread,
            notifications,
            theme: self == SynologyChatplus,
            integration: IntegrationCapabilities {
                mode: IntegrationMode::Webview,
                attachment_download: if cfg!(windows) {
                    "webview2-session-save-dialog"
                } else if cfg!(target_os = "linux") {
                    "webkitgtk-session-save-dialog-requires-2.40"
                } else if cfg!(target_os = "macos") {
                    "wkdownload-session-save-sheet-native-acceptance-pending"
                } else {
                    "engine-dependent-unverified"
                },
                automatic_hibernation: false,
                binary_unread_source,
                exact_count_scope: match self {
                    Whatsapp => Some("notification-attention"),
                    Discord => Some("complete-guild-mentions-in-extended-modes"),
                    _ => None,
                },
                confirmed_remote_read: (self == Mattermost)
                    .then_some("server-zero-on-supported-deployments"),
                read_actions: crate::provider_read::capabilities_for(self, true, unread),
                notification_click,
                provider_toast_withdrawal: notifications && cfg!(windows),
                notification_center_dismissal: notifications.then_some("local-only"),
                background_updates: (notifications || unread)
                    .then_some("requires-loaded-provider-view"),
                media: MediaCapabilities {
                    desktop_control_transport: (self == Spotify
                        && cfg!(any(windows, target_os = "linux")))
                    .then_some(IntegrationMode::Native),
                    explicit_browser_handoff: matches!(self, Spotify | Slack)
                        .then_some(IntegrationMode::ExternalFallback),
                    background_playback: match self {
                        Spotify => "loaded-player-protected",
                        Tiktok => "pause-by-default",
                        _ => "provider-webview-dependent",
                    },
                    playback: if self == Spotify {
                        "experimental-embedded-spotify-web-player"
                    } else {
                        "provider-webview-dependent"
                    },
                    desktop_controls: match self {
                        Spotify if cfg!(windows) => {
                            Some("opt-in-exact-packaged-spotify-gsmtc-session")
                        }
                        Spotify if cfg!(target_os = "linux") => {
                            Some("opt-in-exact-spotify-mpris-owner")
                        }
                        _ => None,
                    },
                    file_and_clipboard_input: if self == Spotify {
                        "unavailable"
                    } else {
                        "provider-webview-dependent"
                    },
                    capture_permission: if self == Spotify {
                        "unavailable"
                    } else if cfg!(target_os = "linux") {
                        "webkitgtk-runtime-policy"
                    } else {
                        "runtime-and-os-consent"
                    },
                    voice_video_calls: if self == Spotify
                        || (cfg!(target_os = "linux") && self == Whatsapp)
                    {
                        "unsupported"
                    } else {
                        "unverified"
                    },
                },
            },
        }
    }
    pub fn validate_url(self, value: &str) -> Result<String, String> {
        if self == Self::Spotify {
            return match value.trim() {
                "" | "https://open.spotify.com" | SPOTIFY_WEB_PLAYER => {
                    Ok(SPOTIFY_WEB_PLAYER.into())
                }
                _ => Err("Use the official Spotify Web Player.".into()),
            };
        }
        if self == Self::Tiktok {
            return crate::tiktok::entry(value);
        }
        if self == Self::Discord && value.trim().is_empty() {
            return Ok("https://discord.com/app/".into());
        }
        if self == Self::Whatsapp && value.trim().is_empty() {
            return Ok("https://web.whatsapp.com/".into());
        }
        if self == Self::Messenger && value.trim().is_empty() {
            return Ok("https://www.facebook.com/messages/".into());
        }
        let normalized = crate::state::normalize_server(value)?;
        let url = Url::parse(&normalized).map_err(|_| "Invalid service URL.")?;
        if self == Self::CustomWeb
            && (url.scheme() != "https"
                || matches!(
                    url.host_str().map(|s| s.trim_end_matches('.')),
                    Some("ipc.localhost" | "tauri.localhost" | "asset.localhost")
                ))
        {
            return Err("Use an HTTPS web app address.".into());
        }
        if self == Self::Slack && !slack_origin(&url) {
            return Err("Use an HTTPS Slack workspace URL or https://app.slack.com/.".into());
        }
        if self == Self::Discord && !discord_origin(&url) {
            return Err("Discord web sessions require https://discord.com/.".into());
        }
        if self == Self::Whatsapp && !whatsapp_origin(&url) {
            return Err("WhatsApp web sessions require https://web.whatsapp.com/.".into());
        }
        if self == Self::Messenger && !messenger_origin(&url) {
            return Err(
                "Messenger web sessions require https://www.facebook.com/messages/.".into(),
            );
        }
        Ok(normalized)
    }
    /// Resolve a saved service root to its application entry without changing its profile.
    pub fn entry_url(self, mut url: Url) -> Url {
        if self == Self::Slack && url.as_str() == crate::slack::APP {
            url.set_path("/client/");
            return url;
        }
        let application = match self {
            Self::SynologyChatplus => "SYNO.SDS.ChatPlus.Application",
            Self::SynologyChat => "SYNO.SDS.Chat.Application",
            _ => return url,
        };
        // Swiph3l: Adapted from turbogizzmo's Windows fork. Keep explicit paths,
        // queries and the configured origin intact; only the initial URL changes.
        if url.path() == "/" && url.query().is_none() && url.fragment().is_none() {
            url.query_pairs_mut().append_pair("launchApp", application);
        }
        url
    }
    pub fn allows(self, configured: &str, target: &Url) -> bool {
        if self == Self::Spotify {
            return target.scheme() == "https"
                && target.origin().ascii_serialization() == "https://open.spotify.com"
                && target.username().is_empty()
                && target.password().is_none();
        }
        if self == Self::Tiktok {
            return crate::tiktok::allows(target);
        }
        if self == Self::Slack {
            return slack_origin(target);
        }
        if self == Self::Discord {
            return discord_origin(target);
        }
        if self == Self::Whatsapp {
            return whatsapp_origin(target);
        }
        if self == Self::Messenger {
            return messenger_origin(target);
        }
        Url::parse(configured)
            .is_ok_and(|url| crate::navigation::same_server(target, &url.origin()))
    }
}
fn messenger_origin(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port_or_known_default() == Some(443)
        && url.host_str() == Some("www.facebook.com")
        && url.username().is_empty()
        && url.password().is_none()
}
fn whatsapp_origin(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port_or_known_default() == Some(443)
        && url.host_str() == Some("web.whatsapp.com")
        && url.username().is_empty()
        && url.password().is_none()
}
pub(crate) fn discord_login(url: &Url) -> bool {
    discord_origin(url) && matches!(url.path().trim_end_matches('/'), "/login" | "/register")
}

fn discord_origin(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port_or_known_default() == Some(443)
        && url.host_str() == Some("discord.com")
        && url.username().is_empty()
        && url.password().is_none()
}
fn slack_origin(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port_or_known_default() == Some(443)
        && url.username().is_empty()
        && url.password().is_none()
        && url
            .host_str()
            .is_some_and(|host| host == "slack.com" || host.ends_with(".slack.com"))
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum NotificationColor {
    #[default]
    Auto,
    Blue,
    Cyan,
    Green,
    Amber,
    Orange,
    Red,
    Purple,
    Magenta,
    Custom(String),
}
fn custom_color(value: &str) -> Option<String> {
    (value.len() == 7
        && value.starts_with('#')
        && value.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit))
    .then(|| value.to_ascii_lowercase())
}
impl Serialize for NotificationColor {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let token = match self {
            Self::Auto => "auto",
            Self::Blue => "blue",
            Self::Cyan => "cyan",
            Self::Green => "green",
            Self::Amber => "amber",
            Self::Orange => "orange",
            Self::Red => "red",
            Self::Purple => "purple",
            Self::Magenta => "magenta",
            Self::Custom(value) => {
                return serializer
                    .serialize_str(&custom_color(value).unwrap_or_else(|| "auto".into()));
            }
        };
        serializer.serialize_str(token)
    }
}
impl<'de> Deserialize<'de> for NotificationColor {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        // A missing or unrecognized optional preference must never invalidate the
        // service list. Only known tokens and validated #rrggbb colors are saved.
        let value = serde_json::Value::deserialize(deserializer)?;
        Ok(match value.as_str() {
            Some("blue") => Self::Blue,
            Some("cyan") => Self::Cyan,
            Some("green") => Self::Green,
            Some("amber") => Self::Amber,
            Some("orange") => Self::Orange,
            Some("red") => Self::Red,
            Some("purple") => Self::Purple,
            Some("magenta") => Self::Magenta,
            Some(value) => custom_color(value).map_or(Self::Auto, Self::Custom),
            _ => Self::Auto,
        })
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum DiscordIndicator {
    #[default]
    DirectMessages,
    DirectMessagesAndMentions,
    All,
    Disabled,
}
impl DiscordIndicator {
    pub fn extended(self) -> bool {
        matches!(self, Self::DirectMessagesAndMentions | Self::All)
    }
    fn is_default(&self) -> bool {
        *self == Self::DirectMessages
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WebPreferences {
    pub background_policy: crate::performance::BackgroundPolicy,
    pub zoom_percent: u16,
    pub block_external_links: bool,
    pub hide_unread: bool,
    pub hide_badge_on_open: bool,
    pub mute_audio: bool,
    pub spell_check: bool,
    pub load_on_demand: bool,
    #[serde(skip_serializing_if = "is_true")]
    pub show_mini_player: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub control_spotify_app: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub tiktok_experimental: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pause_background_video: Option<bool>,
}
fn is_true(value: &bool) -> bool {
    *value
}

impl Default for WebPreferences {
    fn default() -> Self {
        Self {
            background_policy: Default::default(),
            zoom_percent: 100,
            block_external_links: false,
            hide_unread: false,
            hide_badge_on_open: false,
            mute_audio: false,
            spell_check: false,
            load_on_demand: false,
            show_mini_player: true,
            control_spotify_app: false,
            tiktok_experimental: false,
            pause_background_video: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceConfig {
    pub id: String,
    pub provider: ProviderId,
    pub name: String,
    pub url: String,
    pub enabled: bool,
    #[serde(default = "notifications_default")]
    pub notifications: bool,
    #[serde(default)]
    pub notification_color: NotificationColor,
    #[serde(default, skip_serializing_if = "DiscordIndicator::is_default")]
    pub discord_indicator: DiscordIndicator,
    #[serde(flatten)]
    pub web: WebPreferences,
}
impl ServiceConfig {
    pub(crate) fn definition(&self) -> ProviderDefinition {
        let mut definition = self.provider.definition();
        definition.integration.read_actions = crate::provider_read::capabilities(self);
        if self.enabled
            && self.web.control_spotify_app
            && definition
                .integration
                .media
                .desktop_control_transport
                .is_some()
        {
            definition.integration.mode = IntegrationMode::Hybrid;
        }
        definition
    }
    // Slack signs in through workspace URLs, then runs the desktop client on one origin.
    pub(crate) fn activity_url(&self) -> &str {
        if self.provider == ProviderId::Slack {
            crate::slack::APP
        } else {
            &self.url
        }
    }
    pub fn supports_notifications(&self) -> bool {
        self.provider.definition().notifications || crate::validation_fixture::mattermost(self)
    }
    pub fn unread_source_provider(&self) -> ProviderId {
        if crate::validation_fixture::mattermost(self) {
            ProviderId::SynologyChatplus
        } else {
            self.provider
        }
    }
    pub fn supports_unread(&self) -> bool {
        self.unread_source_provider().definition().unread
    }
    // The stable service ID is also its profile ID; provider type and display name
    // never determine a storage partition. The migrated primary keeps its old path.
    pub fn profile_directory(
        &self,
        app_local_data: &std::path::Path,
    ) -> Option<std::path::PathBuf> {
        (self.id != "chatplus").then(|| app_local_data.join("services").join(&self.id))
    }
}
fn notifications_default() -> bool {
    true
}
pub fn normalize_services(services: &mut [ServiceConfig]) -> Result<(), String> {
    if services.len() > 12 {
        return Err("Configure at most 12 services.".into());
    }
    let mut ids = std::collections::HashSet::new();
    // Validate every profile identity before changing any configuration. Windows
    // treats these ASCII path components case-insensitively; keep stored spelling
    // for valid IDs so this check never moves an existing profile.
    for service in services.iter() {
        if service.id.is_empty()
            || service.id.len() > 64
            || !service
                .id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err("Service IDs must contain only letters, numbers and hyphens.".into());
        }
        let profile_id = service.id.to_ascii_lowercase();
        if matches!(profile_id.as_str(), "con" | "prn" | "aux" | "nul")
            || (profile_id.len() == 4
                && (profile_id.starts_with("com") || profile_id.starts_with("lpt"))
                && matches!(profile_id.as_bytes()[3], b'1'..=b'9'))
        {
            return Err("Service IDs must not use reserved Windows device names.".into());
        }
        if matches!(
            service.provider,
            ProviderId::CustomWeb | ProviderId::Tiktok | ProviderId::Spotify
        ) && profile_id == "chatplus"
        {
            return Err("Add a separate instance for a custom web app.".into());
        }
        if !ids.insert(profile_id) {
            return Err("Service IDs must be unique regardless of letter case.".into());
        }
    }
    for service in services {
        if !(50..=300).contains(&service.web.zoom_percent) {
            return Err("Choose a zoom level between 50% and 300%.".into());
        }
        if service.provider != ProviderId::Discord {
            service.discord_indicator = DiscordIndicator::default();
        }
        if matches!(service.provider, ProviderId::Spotify | ProviderId::Tiktok) {
            service.web.load_on_demand = true;
            service.notifications = false;
        }
        if service.provider == ProviderId::Tiktok {
            service.enabled &= service.web.tiktok_experimental;
        } else {
            service.web.tiktok_experimental = false;
            service.web.pause_background_video = None;
        }
        if service.provider != ProviderId::Spotify {
            service.web.show_mini_player = true;
            service.web.control_spotify_app = false;
        }
        if let NotificationColor::Custom(value) = &service.notification_color {
            service.notification_color =
                custom_color(value).map_or(NotificationColor::Auto, NotificationColor::Custom);
        }
        service.name = service.name.trim().chars().take(60).collect();
        if service.name.is_empty() {
            service.name = service.provider.definition().display_name.into();
        }
        service.url = service.provider.validate_url(&service.url)?;
        if !service.supports_notifications() {
            service.notifications = false;
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hybrid_controls_require_an_enabled_bound_spotify_instance() {
        let mut service = profile_service("music");
        service.provider = ProviderId::Spotify;
        let mode = |service: &ServiceConfig| {
            serde_json::to_value(service.definition()).unwrap()["integration"]["mode"].clone()
        };
        assert_eq!(mode(&service), "webview");
        service.web.control_spotify_app = true;
        assert_eq!(
            mode(&service),
            if cfg!(any(windows, target_os = "linux")) {
                "hybrid"
            } else {
                "webview"
            }
        );
        service.enabled = false;
        assert_eq!(mode(&service), "webview");
        service.provider = ProviderId::Tiktok;
        service.enabled = true;
        assert_eq!(mode(&service), "webview");
    }

    #[test]
    fn catalog_distinguishes_scoped_numbers_read_actions_and_platform_support() {
        let value = |provider: ProviderId| serde_json::to_value(provider.definition()).unwrap();
        let whatsapp = value(ProviderId::Whatsapp);
        assert_eq!(whatsapp["unread"], true);
        let details = &whatsapp["integration"];
        assert_eq!(details["exactCountScope"], "notification-attention");
        assert_eq!(details["readActions"]["allLocal"], true);
        assert_eq!(details["readActions"]["allProvider"], false);
        assert!(details["confirmedRemoteRead"].is_null());
        assert_eq!(details["notificationCenterDismissal"], "local-only");
        assert_eq!(details["providerToastWithdrawal"], cfg!(windows));
        assert_eq!(
            details["notificationClick"].is_string(),
            cfg!(any(windows, target_os = "linux"))
        );
        assert_eq!(
            details["media"]["voiceVideoCalls"],
            if cfg!(target_os = "linux") {
                "unsupported"
            } else {
                "unverified"
            }
        );
        let mattermost = value(ProviderId::Mattermost);
        assert!(mattermost["integration"]["exactCountScope"].is_null());
        assert_eq!(
            mattermost["integration"]["readActions"]["currentProvider"],
            true
        );
        assert!(value(ProviderId::CustomWeb)["integration"]["binaryUnreadSource"].is_null());
        assert_eq!(
            value(ProviderId::Slack)["integration"]["backgroundUpdates"],
            "requires-loaded-provider-view"
        );
    }

    #[test]
    fn optional_media_config_is_fixed_and_preserves_older_settings() {
        let old: WebPreferences = serde_json::from_str("{}").unwrap();
        let exported = serde_json::to_value(&old).unwrap();
        assert!(old.show_mini_player);
        assert!(!old.control_spotify_app);
        assert!(exported.get("showMiniPlayer").is_none());
        assert!(exported.get("tiktokExperimental").is_none());
        let mut spotify = profile_service("music");
        spotify.provider = ProviderId::Spotify;
        spotify.url = String::new();
        normalize_services(std::slice::from_mut(&mut spotify)).unwrap();
        assert_eq!(spotify.url, SPOTIFY_WEB_PLAYER);
        assert!(spotify.web.load_on_demand);
        assert!(!spotify.notifications && !spotify.supports_unread());
        let definition = serde_json::to_value(spotify.provider.definition()).unwrap();
        let media = &definition["integration"]["media"];
        assert_eq!(
            media["playback"],
            "experimental-embedded-spotify-web-player"
        );
        assert_eq!(media["voiceVideoCalls"], "unsupported");
        assert_eq!(
            media["desktopControls"].is_string(),
            cfg!(any(windows, target_os = "linux"))
        );
        assert!(ProviderId::Spotify
            .allows(SPOTIFY_WEB_PLAYER, &Url::parse(SPOTIFY_WEB_PLAYER).unwrap()));
        for value in [
            "https://open.spotify.com/track/id",
            "https://open.spotify.com/?x=1",
            "https://open.spotify.com.example/",
            "spotify:",
        ] {
            assert!(ProviderId::Spotify.validate_url(value).is_err());
        }
        let mut tiktok = profile_service("video");
        tiktok.provider = ProviderId::Tiktok;
        tiktok.url = String::new();
        normalize_services(std::slice::from_mut(&mut tiktok)).unwrap();
        assert!(!tiktok.enabled);
        assert!(tiktok.web.load_on_demand);
        tiktok.id = "chatplus".into();
        assert!(normalize_services(std::slice::from_mut(&mut tiktok)).is_err());
    }
    #[test]
    fn bare_nas_addresses_launch_the_selected_synology_package() {
        for (provider, application) in [
            (
                ProviderId::SynologyChatplus,
                "SYNO.SDS.ChatPlus.Application",
            ),
            (ProviderId::SynologyChat, "SYNO.SDS.Chat.Application"),
        ] {
            for input in ["https://nas.example:5001", "http://192.0.2.1:5000/"] {
                let configured = provider.validate_url(input).unwrap();
                let base = Url::parse(&configured).unwrap();
                let launch = provider.entry_url(base.clone());
                assert_eq!(launch.origin(), base.origin());
                assert_eq!(
                    launch.query(),
                    Some(format!("launchApp={application}").as_str())
                );
                assert!(provider.allows(&configured, &launch));
                assert_eq!(provider.validate_url(&configured).unwrap(), configured);
            }
        }
    }
    #[test]
    fn dsm_launch_preserves_aliases_redirect_parameters_and_other_providers() {
        for input in [
            "https://chat.example/chat/",
            "https://chat.example/custom/chat/",
            "https://nas.example/?launchApp=existing",
            "https://nas.example/#existing",
        ] {
            let url = Url::parse(input).unwrap();
            assert_eq!(ProviderId::SynologyChatplus.entry_url(url.clone()), url);
        }
        for provider in [
            ProviderId::Discord,
            ProviderId::Mattermost,
            ProviderId::Slack,
            ProviderId::Whatsapp,
            ProviderId::Messenger,
        ] {
            let url = Url::parse("https://example.com/").unwrap();
            assert_eq!(provider.entry_url(url.clone()), url);
        }
    }
    #[test]
    fn custom_web_apps_require_https_and_isolate_their_origin_and_profile() {
        let provider = ProviderId::CustomWeb;
        let base = provider
            .validate_url("https://nas.internal:8443/chat")
            .unwrap();
        assert_eq!(base, "https://nas.internal:8443/chat/");
        assert!(provider.allows(&base, &Url::parse("https://nas.internal:8443/a").unwrap()));
        for target in [
            "https://nas.internal/",
            "https://other.internal:8443/",
            "http://nas.internal:8443/",
            "file:///test",
        ] {
            assert!(!provider.allows(&base, &Url::parse(target).unwrap()));
        }
        for address in [
            "http://nas.internal",
            "https://user:pass@nas.internal",
            "https://nas.internal/?key=private",
            "https://tauri.localhost",
            "https://ipc.localhost./",
            "tauri://localhost",
        ] {
            assert!(provider.validate_url(address).is_err());
        }
        let mut service = profile_service("custom");
        service.provider = provider;
        service.url = base;
        assert!(normalize_services(std::slice::from_mut(&mut service)).is_ok());
        assert!(service
            .profile_directory(std::path::Path::new("root"))
            .is_some());
        assert!(!service.supports_unread());
        service.id = "chatplus".into();
        assert!(normalize_services(std::slice::from_mut(&mut service)).is_err());
    }
    fn profile_service(id: &str) -> ServiceConfig {
        ServiceConfig {
            id: id.into(),
            provider: ProviderId::Discord,
            name: " Account ".into(),
            url: String::new(),
            enabled: true,
            notifications: false,
            notification_color: NotificationColor::Auto,
            discord_indicator: Default::default(),
            web: Default::default(),
        }
    }
    #[test]
    fn service_zoom_survives_restart_and_old_profiles_gain_neutral_defaults() {
        let mut saved = serde_json::to_value(profile_service("first")).unwrap();
        for key in [
            "zoomPercent",
            "hideUnread",
            "loadOnDemand",
            "blockExternalLinks",
            "muteAudio",
            "spellCheck",
        ] {
            saved.as_object_mut().unwrap().remove(key);
        }
        let mut first: ServiceConfig = serde_json::from_value(saved).unwrap();
        assert_eq!(first.web, WebPreferences::default());
        let mut second = profile_service("second");
        second.web.zoom_percent = 130;
        let mut services = vec![first.clone(), second];
        normalize_services(&mut services).unwrap();
        let reread: Vec<ServiceConfig> =
            serde_json::from_value(serde_json::to_value(&services).unwrap()).unwrap();
        assert_eq!(reread, services);
        first.web.zoom_percent = 301;
        assert!(normalize_services(std::slice::from_mut(&mut first)).is_err());
    }
    #[test]
    fn notification_colors_default_and_round_trip() {
        let mut historical = serde_json::to_value(profile_service("historical")).unwrap();
        historical
            .as_object_mut()
            .unwrap()
            .remove("notificationColor");
        assert_eq!(
            serde_json::from_value::<ServiceConfig>(historical.clone())
                .unwrap()
                .notification_color,
            NotificationColor::Auto
        );
        for invalid in [
            serde_json::json!("unknown"),
            serde_json::json!("BLUE"),
            serde_json::json!(null),
            serde_json::json!(42),
            serde_json::json!({ "color": "red" }),
            serde_json::json!("#fff"),
            serde_json::json!("#gg0000"),
            serde_json::json!("rgb(255, 0, 0)"),
            serde_json::json!("#000000; background: url(https://example.com/)"),
        ] {
            historical["notificationColor"] = invalid;
            assert_eq!(
                serde_json::from_value::<ServiceConfig>(historical.clone())
                    .unwrap()
                    .notification_color,
                NotificationColor::Auto
            );
        }
        for (color, token) in [
            (NotificationColor::Auto, "auto"),
            (NotificationColor::Blue, "blue"),
            (NotificationColor::Cyan, "cyan"),
            (NotificationColor::Green, "green"),
            (NotificationColor::Amber, "amber"),
            (NotificationColor::Orange, "orange"),
            (NotificationColor::Red, "red"),
            (NotificationColor::Purple, "purple"),
            (NotificationColor::Magenta, "magenta"),
        ] {
            let mut service = profile_service("colored");
            service.notification_color = color;
            let saved = serde_json::to_value(&service).unwrap();
            assert_eq!(saved["notificationColor"], token);
            assert_eq!(
                serde_json::from_value::<ServiceConfig>(saved).unwrap(),
                service
            );
        }
    }
    #[test]
    fn custom_notification_colors_validate_normalize_and_round_trip() {
        for (input, expected) in [
            ("#000000", "#000000"),
            ("#FFFFFF", "#ffffff"),
            ("#aB12Ef", "#ab12ef"),
        ] {
            let parsed: NotificationColor =
                serde_json::from_value(serde_json::json!(input)).unwrap();
            assert_eq!(parsed, NotificationColor::Custom(expected.into()));
            let mut service = profile_service("custom-color");
            service.notification_color = NotificationColor::Custom(input.into());
            normalize_services(std::slice::from_mut(&mut service)).unwrap();
            assert_eq!(service.notification_color, parsed);
            let saved = serde_json::to_value(&service).unwrap();
            assert_eq!(saved["notificationColor"], expected);
            assert_eq!(
                serde_json::from_value::<ServiceConfig>(saved).unwrap(),
                service
            );
        }
        for invalid in ["#fff", "#gg0000", "#ff000000", "#ffffff ", "var(--accent)"] {
            let mut service = profile_service("invalid-color");
            service.notification_color = NotificationColor::Custom(invalid.into());
            assert_eq!(
                serde_json::to_value(&service).unwrap()["notificationColor"],
                "auto"
            );
            normalize_services(std::slice::from_mut(&mut service)).unwrap();
            assert_eq!(service.notification_color, NotificationColor::Auto);
        }
    }
    #[test]
    fn discord_login_boundary_requires_the_known_origin_and_signin_route() {
        for (url, expected) in [
            (
                "https://discord.com/login?redirect_to=%2Fchannels%2F%40me",
                true,
            ),
            ("https://discord.com/register/", true),
            ("https://discord.com/channels/@me", false),
            ("https://discord.com/app/login", false),
            ("https://discord.com.evil.example/login", false),
        ] {
            assert_eq!(discord_login(&Url::parse(url).unwrap()), expected);
        }
    }

    #[test]
    fn discord_indicator_keeps_legacy_default_and_round_trips_per_instance() {
        let wire = serde_json::json!({"id":"work","provider":"discord","name":"Work","url":"https://discord.com/app/","enabled":true, "notifications":false});
        let mut work: ServiceConfig = serde_json::from_value(wire).unwrap();
        assert_eq!(work.discord_indicator, DiscordIndicator::DirectMessages);
        assert!(serde_json::to_value(&work)
            .unwrap()
            .get("discordIndicator")
            .is_none());
        work.discord_indicator = DiscordIndicator::All;
        let saved = serde_json::to_value(&work).unwrap();
        assert_eq!(saved["discordIndicator"], "all");
        assert_eq!(
            serde_json::from_value::<ServiceConfig>(saved).unwrap(),
            work
        );
    }

    #[test]
    fn reordered_duplicate_providers_keep_ids_profiles_and_colors_after_restart() {
        let mut first = profile_service("discord-personal");
        first.notification_color = NotificationColor::Custom("#e6b23f".into());
        let mut second = profile_service("discord-work");
        second.notification_color = NotificationColor::Purple;
        let mut services = vec![first, second];
        normalize_services(&mut services).unwrap();
        let first = services[0].clone();
        let second_profile = services[1].profile_directory(std::path::Path::new("profiles"));
        services.swap(0, 1);
        services[0].name = "Renamed work account".into();
        assert_eq!(services[1], first);
        let mut restarted: Vec<ServiceConfig> =
            serde_json::from_slice(&serde_json::to_vec(&services).unwrap()).unwrap();
        normalize_services(&mut restarted).unwrap();
        assert_eq!(restarted, services);
        assert_eq!(restarted[0].id, "discord-work");
        assert_eq!(restarted[0].notification_color, NotificationColor::Purple);
        assert_eq!(
            restarted[1].notification_color,
            NotificationColor::Custom("#e6b23f".into())
        );
        assert_eq!(
            restarted[0].profile_directory(std::path::Path::new("profiles")),
            second_profile
        );
    }
    #[test]
    fn service_profiles_reject_traversal_and_duplicate_ids() {
        let service = ServiceConfig {
            id: "service-a".into(),
            provider: ProviderId::SynologyChatplus,
            name: "Example".into(),
            url: "https://example.com/chat/".into(),
            enabled: true,
            notifications: true,
            notification_color: NotificationColor::Auto,
            discord_indicator: Default::default(),
            web: Default::default(),
        };
        assert!(normalize_services(&mut [service.clone(), service.clone()]).is_err());
        for id in ["../profile", "x/y", "x\\y", "", "."] {
            let mut invalid = service.clone();
            invalid.id = id.into();
            assert!(normalize_services(&mut [invalid]).is_err());
        }
        let mut slack = service;
        slack.provider = ProviderId::Slack;
        slack.url = "https://app.slack.com/".into();
        let mut services = [slack];
        for enabled in [false, true] {
            services[0].notifications = enabled;
            normalize_services(&mut services).unwrap();
            assert_eq!(services[0].notifications, enabled);
        }
    }
    #[test]
    fn service_profiles_reject_case_collisions_before_changing_configuration() {
        let first = profile_service("Account");
        let mut second = profile_service("account");
        // A disabled account still owns its persistent identity.
        second.enabled = false;
        let mut services = vec![first, second];
        let original = services.clone();
        let root = std::path::Path::new("profiles");
        assert_eq!(
            services[0]
                .profile_directory(root)
                .unwrap()
                .to_string_lossy()
                .to_ascii_lowercase(),
            services[1]
                .profile_directory(root)
                .unwrap()
                .to_string_lossy()
                .to_ascii_lowercase()
        );
        assert_eq!(
            normalize_services(&mut services).unwrap_err(),
            "Service IDs must be unique regardless of letter case."
        );
        assert_eq!(services, original);
    }

    #[test]
    fn valid_profile_id_spelling_survives_normalization_rename_and_restart() {
        let mut services = vec![
            profile_service("Discord-Personal"),
            profile_service("Discord-Work"),
        ];
        let root = std::path::Path::new("profiles");
        let paths = services
            .iter()
            .map(|service| service.profile_directory(root))
            .collect::<Vec<_>>();
        normalize_services(&mut services).unwrap();
        assert_eq!(services[0].id, "Discord-Personal");
        assert_eq!(services[1].id, "Discord-Work");
        assert_eq!(
            paths[0],
            Some(root.join("services").join("Discord-Personal"))
        );
        services[0].name = "Renamed account".into();
        normalize_services(&mut services).unwrap();
        let mut restarted: Vec<ServiceConfig> =
            serde_json::from_slice(&serde_json::to_vec(&services).unwrap()).unwrap();
        normalize_services(&mut restarted).unwrap();
        assert_eq!(restarted, services);
        assert_eq!(
            restarted
                .iter()
                .map(|service| service.profile_directory(root))
                .collect::<Vec<_>>(),
            paths
        );
    }

    #[test]
    fn service_profiles_reject_windows_device_names_without_rejecting_valid_prefixes() {
        let mut reserved = ["CON", "con", "PrN", "aUx", "nUl"]
            .into_iter()
            .map(str::to_owned)
            .collect::<Vec<_>>();
        for number in 1..=9 {
            reserved.push(format!("COM{number}"));
            reserved.push(format!("lpt{number}"));
        }
        for id in reserved {
            let mut service = profile_service(&id);
            let original = service.clone();
            assert_eq!(
                normalize_services(std::slice::from_mut(&mut service)).unwrap_err(),
                "Service IDs must not use reserved Windows device names.",
                "{id}"
            );
            assert_eq!(service, original);
        }
        for id in [
            "COM10",
            "lpt10",
            "console",
            "auxiliary",
            "nul-account",
            "COM1-personal",
        ] {
            let mut service = profile_service(id);
            normalize_services(std::slice::from_mut(&mut service)).unwrap();
            assert_eq!(service.id, id);
        }
    }

    #[test]
    fn providers_do_not_share_dom_adapters() {
        for provider in [
            ProviderId::SynologyChatplus,
            ProviderId::SynologyChat,
            ProviderId::Discord,
            ProviderId::Whatsapp,
            ProviderId::Messenger,
            ProviderId::Mattermost,
        ] {
            assert!(provider.definition().unread);
            assert!(provider.definition().notifications);
        }
        assert!(ProviderId::Slack.definition().unread);
        assert!(ProviderId::Slack.definition().notifications);
        assert!(!ProviderId::Slack.definition().theme);
        assert!(serde_json::from_str::<ProviderId>("\"browser\"").is_err());
        assert!(!ProviderId::SynologyChat.definition().theme);
        assert!(!ProviderId::Discord.definition().theme);
    }
    #[test]
    fn notification_capability_keeps_existing_service_mute_and_profiles() {
        for provider in [
            ProviderId::SynologyChatplus,
            ProviderId::SynologyChat,
            ProviderId::Discord,
            ProviderId::Mattermost,
        ] {
            let mut service = profile_service("muted-profile");
            service.provider = provider;
            service.url = if provider == ProviderId::Discord {
                String::new()
            } else {
                "https://example.com/chat/".into()
            };
            service.notifications = false;
            let profile = service.profile_directory(std::path::Path::new("profiles"));
            normalize_services(std::slice::from_mut(&mut service)).unwrap();
            assert!(!service.notifications);
            assert_eq!(
                service.profile_directory(std::path::Path::new("profiles")),
                profile
            );
            service.notifications = true;
            normalize_services(std::slice::from_mut(&mut service)).unwrap();
            assert!(service.notifications);
        }
    }
    #[test]
    fn discord_configuration_and_auth_navigation_are_exact_origin_only() {
        assert_eq!(
            ProviderId::Discord.validate_url("").unwrap(),
            "https://discord.com/app/"
        );
        assert_eq!(
            serde_json::from_str::<ProviderId>("\"discord\"").unwrap(),
            ProviderId::Discord
        );
        for value in [
            "https://discord.com/app",
            "https://discord.com/login",
            "https://discord.com/channels/@me",
        ] {
            assert!(ProviderId::Discord.validate_url(value).is_ok());
            assert!(
                ProviderId::Discord.allows("https://discord.com/app/", &Url::parse(value).unwrap())
            );
        }
        for value in [
            "http://discord.com/app",
            "https://discord.com:8443/app",
            "https://discord.com.evil.example/",
            "https://evil.discord.com/",
            "https://discordapp.com/",
            "https://discord.gg/",
            "https://support.discord.com/",
            "https://user:password@discord.com/",
        ] {
            assert!(ProviderId::Discord.validate_url(value).is_err());
            assert!(!ProviderId::Discord
                .allows("https://discord.com/app/", &Url::parse(value).unwrap()));
        }
        assert!(ProviderId::Discord
            .validate_url("https://discord.com/app?token=anything")
            .is_err());
        assert!(ProviderId::Discord.allows(
            "https://discord.com/app/",
            &Url::parse("https://discord.com/login?redirect_to=%2Fapp").unwrap()
        ));
    }
    #[test]
    fn same_provider_accounts_keep_independent_stable_profiles() {
        let personal = ServiceConfig {
            id: "discord-personal".into(),
            provider: ProviderId::Discord,
            name: "Personal Discord".into(),
            url: String::new(),
            enabled: true,
            notifications: true,
            notification_color: NotificationColor::Auto,
            discord_indicator: Default::default(),
            web: Default::default(),
        };
        let mut work = personal.clone();
        work.id = "discord-work".into();
        work.name = "Work Discord".into();
        let mut services = vec![personal, work];
        normalize_services(&mut services).unwrap();
        let root = std::path::Path::new("profiles");
        let paths = services
            .iter()
            .map(|s| s.profile_directory(root))
            .collect::<Vec<_>>();
        assert_ne!(paths[0], paths[1]);
        assert_eq!(
            paths[0],
            Some(root.join("services").join("discord-personal"))
        );
        assert!(services.iter().all(|s| s.notifications));
        services[0].name = "Renamed".into();
        assert_eq!(services[0].profile_directory(root), paths[0]);
        let saved = serde_json::to_vec(&services).unwrap();
        let mut restarted: Vec<ServiceConfig> = serde_json::from_slice(&saved).unwrap();
        normalize_services(&mut restarted).unwrap();
        assert_eq!(restarted[1].profile_directory(root), paths[1]);
        restarted.remove(0);
        assert_eq!(restarted[0].profile_directory(root), paths[1]);
        let mut legacy = services[0].clone();
        legacy.id = "chatplus".into();
        legacy.provider = ProviderId::SynologyChatplus;
        assert_eq!(legacy.profile_directory(root), None);
    }
    #[test]
    fn whatsapp_uses_official_https_origin_and_conservative_capabilities() {
        let provider = ProviderId::Whatsapp;
        assert_eq!(
            provider.validate_url("").unwrap(),
            "https://web.whatsapp.com/"
        );
        assert_eq!(
            serde_json::from_str::<ProviderId>("\"whatsapp\"").unwrap(),
            provider
        );
        assert_eq!(provider.definition().display_name, "WhatsApp");
        assert!(provider.definition().experimental);
        assert!(provider.definition().unread);
        assert!(provider.definition().notifications);
        assert!(!provider.definition().theme);
        for value in ["https://web.whatsapp.com/", "https://web.whatsapp.com:443/"] {
            assert!(provider.validate_url(value).is_ok());
            assert!(provider.allows("https://web.whatsapp.com/", &Url::parse(value).unwrap()));
        }
        for value in [
            "http://web.whatsapp.com/",
            "https://web.whatsapp.com:8443/",
            "https://web.whatsapp.com.evil.example/",
            "https://whatsapp.com/",
            "https://api.whatsapp.com/",
            "https://user:password@web.whatsapp.com/",
            "https://web.whatsapp.com@evil.example/",
        ] {
            assert!(provider.validate_url(value).is_err(), "{value}");
            assert!(
                !provider.allows("https://web.whatsapp.com/", &Url::parse(value).unwrap()),
                "{value}"
            );
        }
        assert!(provider
            .validate_url("https://web.whatsapp.com/?session=secret")
            .is_err());
    }
    #[test]
    fn whatsapp_instances_preserve_stable_isolated_profiles_after_restart_and_reorder() {
        let mut first = profile_service("whatsapp-personal");
        first.provider = ProviderId::Whatsapp;
        first.notifications = true;
        let mut second = first.clone();
        second.id = "whatsapp-work".into();
        second.notifications = false;
        let mut services = vec![first, second];
        normalize_services(&mut services).unwrap();
        let root = std::path::Path::new("profiles");
        let personal = services[0].profile_directory(root);
        let work = services[1].profile_directory(root);
        assert_ne!(personal, work);
        services.swap(0, 1);
        services[0].name = "Renamed".into();
        let mut restored: Vec<ServiceConfig> =
            serde_json::from_slice(&serde_json::to_vec(&services).unwrap()).unwrap();
        normalize_services(&mut restored).unwrap();
        assert_eq!(restored[0].profile_directory(root), work);
        assert_eq!(restored[1].profile_directory(root), personal);
        assert!(!restored[0].notifications);
        assert!(restored[1].notifications);
        assert_eq!(restored[0].url, "https://web.whatsapp.com/");
    }
    #[test]
    fn messenger_uses_current_official_origin_and_isolated_profiles() {
        let provider = ProviderId::Messenger;
        assert_eq!(
            provider.validate_url("").unwrap(),
            "https://www.facebook.com/messages/"
        );
        assert_eq!(
            serde_json::from_str::<ProviderId>("\"messenger\"").unwrap(),
            provider
        );
        assert_eq!(provider.definition().display_name, "Messenger");
        assert!(provider.definition().experimental);
        assert!(provider.definition().unread && provider.definition().notifications);
        assert!(!provider.definition().theme);
        for value in [
            "https://www.facebook.com/messages/",
            "https://www.facebook.com/login/",
            "https://www.facebook.com/checkpoint/",
            "https://www.facebook.com:443/messages/t/1/",
        ] {
            assert!(provider.validate_url(value).is_ok(), "{value}");
            assert!(
                provider.allows(
                    "https://www.facebook.com/messages/",
                    &Url::parse(value).unwrap()
                ),
                "{value}"
            );
        }
        for value in [
            "http://www.facebook.com/messages/",
            "https://www.facebook.com:8443/messages/",
            "https://facebook.com/messages/",
            "https://m.facebook.com/messages/",
            "https://www.facebook.com.evil.example/",
            "https://www.messenger.com/",
            "https://user:password@www.facebook.com/messages/",
        ] {
            assert!(provider.validate_url(value).is_err(), "{value}");
            assert!(
                !provider.allows(
                    "https://www.facebook.com/messages/",
                    &Url::parse(value).unwrap()
                ),
                "{value}"
            );
        }
        let mut personal = profile_service("messenger-personal");
        personal.provider = provider;
        personal.notifications = true;
        let mut work = personal.clone();
        work.id = "messenger-work".into();
        work.notifications = false;
        let mut services = vec![personal, work];
        normalize_services(&mut services).unwrap();
        let root = std::path::Path::new("profiles");
        assert_ne!(
            services[0].profile_directory(root),
            services[1].profile_directory(root)
        );
        let personal_profile = services[0].profile_directory(root);
        services.swap(0, 1);
        services[1].name = "Renamed".into();
        let mut restored: Vec<ServiceConfig> =
            serde_json::from_slice(&serde_json::to_vec(&services).unwrap()).unwrap();
        normalize_services(&mut restored).unwrap();
        assert_eq!(restored[1].profile_directory(root), personal_profile);
        assert!(restored[1].notifications);
        assert!(!restored[0].notifications);
    }
    #[test]
    fn slack_requires_exact_https_domain_boundary() {
        for url in [
            "https://app.slack.com/client/",
            "https://workspace.slack.com/",
            "https://slack.com/signin/",
        ] {
            assert!(ProviderId::Slack.validate_url(url).is_ok());
        }
        for url in [
            "https://slack.com.evil.example/",
            "http://app.slack.com/",
            "https://app.slack.com:8443/",
            "https://user:pass@slack.com/",
        ] {
            assert!(ProviderId::Slack.validate_url(url).is_err());
        }
    }

    #[test]
    fn mattermost_registration_and_serialization_keep_conservative_capabilities() {
        let provider: ProviderId = serde_json::from_str("\"mattermost\"").unwrap();
        assert_eq!(provider, ProviderId::Mattermost);
        assert_eq!(serde_json::to_string(&provider).unwrap(), "\"mattermost\"");
        let definition = provider.definition();
        assert_eq!(definition.display_name, "Mattermost");
        assert!(definition.experimental);
        assert!(definition.unread);
        assert!(definition.notifications);
        assert!(!definition.theme);
        for unknown in ["mattermost-cloud", "Mattermost", "unknown"] {
            assert!(serde_json::from_value::<ProviderId>(serde_json::json!(unknown)).is_err());
        }
    }

    #[test]
    fn mattermost_requires_a_safe_custom_server_and_normalizes_it() {
        for (input, expected) in [
            (" https://CHAT.example.com ", "https://chat.example.com/"),
            (
                "https://mattermost.example.com:443",
                "https://mattermost.example.com/",
            ),
            ("http://localhost:8065", "http://localhost:8065/"),
            (
                "https://chat.example.com/mattermost///",
                "https://chat.example.com/mattermost/",
            ),
        ] {
            assert_eq!(
                ProviderId::Mattermost.validate_url(input).unwrap(),
                expected
            );
        }
        for invalid in [
            "",
            "chat.example.com",
            "not a URL",
            "https://",
            "https://[invalid]",
            "ftp://chat.example.com",
            "file:///chat",
            "javascript:alert(1)",
            "data:text/html,chat",
            "https://user:password@chat.example.com",
            "https://chat.example.com/?token=example",
            "https://chat.example.com/#token",
            "https://chat.example.com/a b",
            "https://chat.example.com\\other",
        ] {
            assert!(
                ProviderId::Mattermost.validate_url(invalid).is_err(),
                "{invalid}"
            );
        }
    }

    #[test]
    fn mattermost_navigation_and_popups_follow_the_configured_origin() {
        let configured = "https://chat.example.com:8443/mattermost/";
        for target in [
            "https://chat.example.com:8443/login",
            "https://chat.example.com:8443/company/channels/town-square",
            "https://chat.example.com:8443/oauth/complete?code=example",
        ] {
            assert!(ProviderId::Mattermost.allows(configured, &Url::parse(target).unwrap()));
        }
        for external in [
            "https://chat.example.com/login",
            "http://chat.example.com:8443/login",
            "https://chat.example.com.evil.example:8443/",
            "https://other.example.com:8443/",
            "https://mattermost.com/",
            "https://identity.example.com/login",
            "https://user:password@chat.example.com:8443/login",
            "file:///chat",
            "javascript:alert(1)",
        ] {
            assert!(
                !ProviderId::Mattermost.allows(configured, &Url::parse(external).unwrap()),
                "{external}"
            );
        }
        assert!(!ProviderId::Mattermost
            .allows("invalid", &Url::parse("https://chat.example.com/").unwrap()));
    }

    #[test]
    fn mattermost_accounts_have_stable_separate_profiles_after_rename_and_restart() {
        let mut services: Vec<ServiceConfig> = ["company", "private"]
            .into_iter()
            .map(|id| ServiceConfig {
                id: format!("mattermost-{id}"),
                provider: ProviderId::Mattermost,
                name: format!("Mattermost — {id}"),
                // Same server, distinct accounts: isolation must use service ID.
                url: "https://chat.example.com/".into(),
                enabled: true,
                notifications: id == "company",
                notification_color: NotificationColor::Auto,
                discord_indicator: Default::default(),
                web: Default::default(),
            })
            .collect();
        normalize_services(&mut services).unwrap();
        assert!(services[0].notifications);
        assert!(!services[1].notifications);
        let root = std::path::Path::new("profiles");
        let profiles = services
            .iter()
            .map(|s| s.profile_directory(root))
            .collect::<Vec<_>>();
        assert_ne!(profiles[0], profiles[1]);
        assert_eq!(
            profiles[0],
            Some(root.join("services").join("mattermost-company"))
        );
        services[0].name = "Client A".into();
        assert_eq!(services[0].profile_directory(root), profiles[0]);
        let mut restarted: Vec<ServiceConfig> =
            serde_json::from_slice(&serde_json::to_vec(&services).unwrap()).unwrap();
        normalize_services(&mut restarted).unwrap();
        assert_eq!(restarted, services);
        assert_eq!(restarted[1].profile_directory(root), profiles[1]);
    }
}
