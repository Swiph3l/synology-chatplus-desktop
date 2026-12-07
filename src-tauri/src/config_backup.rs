//! Portable configuration uses an explicit allowlist at both boundaries.
use crate::{providers::ServiceConfig, state::Settings};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashSet};

pub const LIMIT: usize = 256 * 1024;
const INVALID: &str = "Invalid or unsupported configuration backup.";
const FIELDS: &[&str] = &[
    "activeService",
    "services",
    "theme",
    "language",
    "minimizeToTray",
    "closeToTray",
    "externalLinks",
    "desktopNotifications",
    "notificationPreview",
    "notificationCooldown",
    "notificationSound",
    "unreadTitle",
    "unreadTray",
    "sidebar",
    "notificationPolicy",
    "performance",
];
const SERVICE_FIELDS: &[&str] = &[
    "id",
    "provider",
    "name",
    "url",
    "enabled",
    "notifications",
    "notificationColor",
    "discordIndicator",
    "zoomPercent",
    "hideUnread",
    "hideBadgeOnOpen",
    "backgroundPolicy",
    "blockExternalLinks",
    "loadOnDemand",
    "muteAudio",
    "spellCheck",
    "tiktokExperimental",
    "pauseBackgroundVideo",
    "showMiniPlayer",
    "controlSpotifyApp",
];

fn select(value: &Value, fields: &[&str]) -> Value {
    Value::Object(
        fields
            .iter()
            .filter_map(|&key| Some((key.into(), value.get(key)?.clone())))
            .collect(),
    )
}

pub fn export(settings: &Settings) -> Result<Value, String> {
    let source = serde_json::to_value(settings).map_err(|_| INVALID)?;
    let mut portable = select(&source, FIELDS);
    portable["services"] = Value::Array(
        source["services"]
            .as_array()
            .ok_or(INVALID)?
            .iter()
            .map(|s| select(s, SERVICE_FIELDS))
            .collect(),
    );
    let result = json!({"format": "chatplus-settings", "version": 2, "configuration": portable});
    if serde_json::to_string_pretty(&result)
        .map_err(|_| INVALID)?
        .len()
        > LIMIT
    {
        return Err("Configuration exceeds the backup size limit.".into());
    }
    Ok(result)
}

fn parse(text: &str) -> Result<Settings, String> {
    if text.len() > LIMIT {
        return Err(INVALID.into());
    }
    let file: Value = serde_json::from_str(text).map_err(|_| INVALID)?;
    let config = file
        .get("configuration")
        .and_then(Value::as_object)
        .ok_or(INVALID)?;
    if file.get("format") != Some(&json!("chatplus-settings"))
        || !matches!(file.get("version").and_then(Value::as_u64), Some(1 | 2))
    {
        return Err(INVALID.into());
    }
    let mut settings: Settings =
        serde_json::from_value(Value::Object(config.clone())).map_err(|_| INVALID)?;
    if !matches!(settings.notification_cooldown, 0 | 30 | 60 | 90) {
        return Err(INVALID.into());
    }
    settings.service_schema = 1;
    settings.migrate_services().map_err(|_| INVALID)?;
    let mut canonical = export(&settings)?;
    if file["version"] == 1 {
        canonical["version"] = json!(1);
        let config = canonical["configuration"].as_object_mut().ok_or(INVALID)?;
        config.remove("performance");
        let original = file["configuration"]["services"]
            .as_array()
            .ok_or(INVALID)?;
        for (service, previous) in config
            .get_mut("services")
            .ok_or(INVALID)?
            .as_array_mut()
            .ok_or(INVALID)?
            .iter_mut()
            .zip(original)
        {
            let service = service.as_object_mut().ok_or(INVALID)?;
            service.remove("hideBadgeOnOpen");
            service.remove("backgroundPolicy");
            if previous.get("spellCheck").is_none() {
                service.remove("spellCheck");
            }
        }
        for policy in config.get_mut("notificationPolicy").ok_or(INVALID)?["services"]
            .as_object_mut()
            .ok_or(INVALID)?
            .values_mut()
        {
            policy.as_object_mut().ok_or(INVALID)?.remove("priority");
        }
    }
    // Compare the entire normalized file including its keys and references.
    if canonical != file {
        return Err(INVALID.into());
    }
    Ok(settings)
}

fn import_prefix(id: &str) -> String {
    let key = crate::platform::profile_identifier("chatplus-backup-v1", id);
    format!("import-{:032x}-", u128::from_be_bytes(key))
}

fn reusable<'a>(service: &ServiceConfig, current: &'a Settings) -> Option<&'a ServiceConfig> {
    let same_site = |s: &&ServiceConfig| s.provider == service.provider && s.url == service.url;
    let prefix = import_prefix(&service.id);
    current
        .services
        .iter()
        .filter(same_site)
        .find(|s| s.id == service.id)
        .or_else(|| {
            current
                .services
                .iter()
                .filter(same_site)
                .find(|s| s.id.starts_with(&prefix))
        })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    expected: Value,
    accounts: Vec<PreviewAccount>,
    removed: Vec<String>,
}
#[derive(Serialize)]
struct PreviewAccount {
    name: String,
    url: String,
    reuse: bool,
}

pub fn preview(text: &str, current: &Settings) -> Result<Preview, String> {
    let incoming = parse(text)?;
    let kept: HashSet<_> = incoming
        .services
        .iter()
        .filter_map(|s| reusable(s, current).map(|s| &s.id))
        .collect();
    Ok(Preview {
        expected: export(current)?,
        accounts: incoming
            .services
            .iter()
            .map(|s| PreviewAccount {
                name: s.name.clone(),
                url: s.url.clone(),
                reuse: reusable(s, current).is_some(),
            })
            .collect(),
        removed: current
            .services
            .iter()
            .filter(|s| !kept.contains(&s.id))
            .map(|s| s.name.clone())
            .collect(),
    })
}

pub fn restore(text: &str, expected: &Value, current: &Settings) -> Result<Settings, String> {
    if &export(current)? != expected {
        return Err("Settings changed. Preview the backup again.".into());
    }
    let incoming = parse(text)?;
    let mut portable = export(&incoming)?["configuration"].clone();
    let mut ids = BTreeMap::new();
    for service in &incoming.services {
        let id = match reusable(service, current) {
            Some(known) => known.id.clone(),
            None => {
                // A removed account may still have a disk profile under its old ID.
                // New imports get fresh persistent stores on every WebView engine.
                let mut nonce = [0; 12];
                getrandom::fill(&mut nonce)
                    .map_err(|_| "Could not allocate an isolated profile.")?;
                let suffix: String = nonce.iter().map(|b| format!("{b:02x}")).collect();
                format!("{}{suffix}", import_prefix(&service.id))
            }
        };
        ids.insert(service.id.clone(), id);
    }
    for service in portable["services"].as_array_mut().ok_or(INVALID)? {
        let id = service["id"].as_str().ok_or(INVALID)?;
        service["id"] = Value::String(ids[id].clone());
    }
    if let Some(active) = portable["activeService"].as_str() {
        portable["activeService"] = Value::String(ids[active].clone());
    }
    for (field, entries) in [("sidebar", "entries"), ("notificationPolicy", "services")] {
        let old = portable[field][entries].as_object_mut().ok_or(INVALID)?;
        let mapped: Map<_, _> = std::mem::take(old)
            .into_iter()
            .map(|(id, v)| (ids[&id].clone(), v))
            .collect();
        *old = mapped;
    }
    let mut local = serde_json::to_value(current).map_err(|_| INVALID)?;
    for (key, value) in portable.as_object().ok_or(INVALID)? {
        local[key] = value.clone();
    }
    local["serviceSchema"] = json!(1);
    local["onboardingCompleted"] = json!(true);
    let mut result: Settings = serde_json::from_value(local).map_err(|_| INVALID)?;
    result.migrate_services()?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> Settings {
        let mut settings = Settings::default();
        settings.services = serde_json::from_value(json!([{"id":"work","provider":"custom-web","name":"NAS","url":"https://nas.internal/app/","enabled":true,"zoomPercent":140}])).unwrap();
        settings.migrate_services().unwrap();
        settings
    }
    #[test]
    fn backup_round_trip_remaps_fresh_profiles_and_reuses_authenticated_matches() {
        let mut original = sample();
        original.sidebar = serde_json::from_value(json!({"expanded":true,"width":240,"unreadOnly":false,"workspace":"Work","collapsed":[],
            "entries":{"work":{"workspace":"Work","group":"","icon":"N","pinned":true}},"shortcut":"off"})).unwrap();
        original.notification_policy = serde_json::from_value(json!({"doNotDisturb":true,"quietHours":null,"services":{"work":{"muteUntil":null,"sound":false,"preview":"generic"}}})).unwrap();
        let file = export(&original).unwrap();
        let text = file.to_string();
        let mut local = Settings::default();
        local.autostart = true;
        let restored = restore(&text, &export(&local).unwrap(), &local).unwrap();
        let id = &restored.services[0].id;
        assert_ne!(id, "work");
        assert_eq!(id.len(), 64);
        assert!(restored.autostart);
        assert_eq!(restored.services[0].web.zoom_percent, 140);
        assert_eq!(restored.active_service.as_ref(), Some(id));
        let result = export(&restored).unwrap();
        assert_eq!(
            result["configuration"]["sidebar"]["entries"][id]["workspace"],
            "Work"
        );
        assert_eq!(
            result["configuration"]["notificationPolicy"]["services"][id]["sound"],
            false
        );
        assert_eq!(
            export(&restore(&text, &result, &restored).unwrap()).unwrap(),
            result
        );
        assert_eq!(
            export(&restore(&text, &file, &original).unwrap()).unwrap(),
            file
        );
        assert!(restore(&text, &file, &local).is_err());
    }
    #[test]
    fn phase_two_exports_migrate_with_neutral_profile_and_badge_defaults() {
        let local = sample();
        let mut file = export(&local).unwrap();
        file["version"] = json!(1);
        let config = file["configuration"].as_object_mut().unwrap();
        config.remove("performance");
        for service in config.get_mut("services").unwrap().as_array_mut().unwrap() {
            let fields = service.as_object_mut().unwrap();
            fields.remove("hideBadgeOnOpen");
            fields.remove("backgroundPolicy");
        }
        let restored = parse(&file.to_string()).unwrap();
        assert_eq!(restored.services[0].web.zoom_percent, 140);
        assert!(!restored.services[0].web.hide_badge_on_open);
        file["configuration"]["services"][0]["hideBadgeOnOpen"] = json!(true);
        assert!(parse(&file.to_string()).is_err());
    }
    #[test]
    fn optional_media_fields_round_trip_and_old_v2_exports_keep_their_defaults() {
        let old = export(&sample()).unwrap();
        let service = &old["configuration"]["services"][0];
        for field in [
            "tiktokExperimental",
            "pauseBackgroundVideo",
            "showMiniPlayer",
            "controlSpotifyApp",
        ] {
            assert!(service.get(field).is_none());
        }
        assert!(parse(&old.to_string()).is_ok());
        let mut settings = Settings::default();
        settings.services = serde_json::from_value(json!([
            {"id":"one","provider":"tiktok","name":"Messages","url":"https://www.tiktok.com/messages","enabled":true,"tiktokExperimental":true,"pauseBackgroundVideo":true},
            {"id":"two","provider":"tiktok","name":"Site","url":"https://www.tiktok.com/","enabled":false,"pauseBackgroundVideo":false},
            {"id":"music","provider":"spotify","name":"Music","url":"https://open.spotify.com/","enabled":true,"showMiniPlayer":false,"controlSpotifyApp":true}
        ])).unwrap();
        settings.migrate_services().unwrap();
        let file = export(&settings).unwrap();
        let restored = parse(&file.to_string()).unwrap();
        assert_eq!(export(&restored).unwrap(), file);
        assert_eq!(restored.services[0].web.pause_background_video, Some(true));
        assert_eq!(restored.services[1].web.pause_background_video, Some(false));
        // Alpha 3 omitted the default false on disk. Missing values adopt
        // background pause while explicitly saved choices round-trip.
        let mut legacy = file.clone();
        legacy["configuration"]["services"][1]
            .as_object_mut()
            .unwrap()
            .remove("pauseBackgroundVideo");
        let migrated = parse(&legacy.to_string()).unwrap();
        assert_eq!(migrated.services[1].web.pause_background_video, None);
        assert!(restored.services[0].web.tiktok_experimental);
        assert!(!restored.services[1].enabled);
        assert!(!restored.services[1].web.tiktok_experimental);
        assert!(!restored.services[2].web.show_mini_player);
        assert!(restored.services[2].web.control_spotify_app);
    }
    #[test]
    fn invalid_or_private_input_cannot_replace_settings_or_rebind_an_account() {
        let local = sample();
        let file = export(&local).unwrap();
        for (path, value) in [
            ("/version", json!(99)),
            (
                "/configuration/services/0/url",
                json!("https://nas.internal/?token=secret"),
            ),
            ("/configuration/services/0/zoomPercent", json!(999)),
            ("/configuration/activeService", json!("missing")),
            ("/configuration/language", json!("unknown")),
            ("/configuration/notificationCooldown", json!(10)),
        ] {
            let mut bad = file.clone();
            *bad.pointer_mut(path).unwrap() = value;
            assert!(parse(&bad.to_string()).is_err(), "{path}");
        }
        let mut bad = file.clone();
        bad["configuration"]["services"][0]["cookies"] = json!("private");
        assert!(parse(&bad.to_string()).is_err());
        let mut other = file.clone();
        other["configuration"]["services"][0]["url"] = json!("https://other.internal/");
        let preview = preview(&other.to_string(), &local).unwrap();
        assert!(!preview.accounts[0].reuse);
        assert_eq!(preview.removed.len(), 1);
        assert_ne!(
            restore(&other.to_string(), &file, &local).unwrap().services[0].id,
            "work"
        );
        assert!(parse(&" ".repeat(LIMIT + 1)).is_err());
    }
}
