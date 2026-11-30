use crate::{providers::ServiceConfig, state::NotificationPreview};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};
use time::OffsetDateTime;

const HISTORY_LIMIT: usize = 128;
const MAX_TIMESTAMP_MS: i64 = 8_640_000_000_000_000;

fn timestamp_ms(now: OffsetDateTime) -> i64 {
    (now.unix_timestamp_nanos().div_euclid(1_000_000)) as i64
}

pub(crate) fn now_ms() -> i64 {
    timestamp_ms(OffsetDateTime::now_utc())
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Policy {
    pub do_not_disturb: bool,
    pub quiet_hours: Option<QuietHours>,
    pub services: BTreeMap<String, ServicePolicy>,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QuietHours {
    pub start_minute: u16,
    pub end_minute: u16,
}

impl QuietHours {
    fn validate(self) -> Result<(), String> {
        if self.start_minute >= 1440
            || self.end_minute >= 1440
            || self.start_minute == self.end_minute
        {
            return Err("Choose distinct times for quiet hours.".into());
        }
        Ok(())
    }

    fn contains(self, minute: u16) -> bool {
        if self.start_minute < self.end_minute {
            (self.start_minute..self.end_minute).contains(&minute)
        } else {
            minute >= self.start_minute || minute < self.end_minute
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct ServicePolicy {
    pub mute_until: Option<i64>,
    pub sound: bool,
    pub preview: Option<NotificationPreview>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub priority: bool,
}

impl Default for ServicePolicy {
    fn default() -> Self {
        Self {
            mute_until: None,
            sound: true,
            preview: None,
            priority: false,
        }
    }
}

impl Policy {
    pub fn priority(&self, id: &str) -> bool {
        self.services
            .get(id)
            .is_some_and(|service| service.priority)
    }

    pub fn validate(&self) -> Result<(), String> {
        if let Some(hours) = self.quiet_hours {
            hours.validate()?;
        }
        if self.services.len() > 12
            || self.services.values().any(|entry| {
                entry
                    .mute_until
                    .is_some_and(|time| !(0..=MAX_TIMESTAMP_MS).contains(&time))
            })
        {
            return Err("Invalid notification preferences.".into());
        }
        Ok(())
    }

    pub fn suppression(
        &self,
        id: &str,
        now: OffsetDateTime,
    ) -> Option<crate::diagnostics::NotificationReason> {
        use crate::diagnostics::NotificationReason;
        if self.do_not_disturb
            || self.quiet_hours.is_some_and(|hours| {
                // Respect quiet hours if the OS cannot resolve its own clock.
                time::UtcOffset::local_offset_at(now).map_or(true, |offset| {
                    let local = now.to_offset(offset);
                    hours.contains(u16::from(local.hour()) * 60 + u16::from(local.minute()))
                })
            })
        {
            Some(NotificationReason::QuietMode)
        } else if self
            .services
            .get(id)
            .and_then(|policy| policy.mute_until)
            .is_some_and(|until| until > timestamp_ms(now))
        {
            Some(NotificationReason::ServiceMuted)
        } else {
            None
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case", deny_unknown_fields)]
pub enum PolicyChange {
    ToggleDoNotDisturb,
    DoNotDisturb {
        enabled: bool,
    },
    QuietHours {
        hours: Option<QuietHours>,
    },
    Mute {
        id: String,
        muted: bool,
    },
    Sound {
        id: String,
        enabled: bool,
    },
    Priority {
        id: String,
        enabled: bool,
    },
    Preview {
        id: String,
        preview: Option<NotificationPreview>,
    },
    Reset {
        id: String,
    },
}

fn service_override(
    settings: &mut crate::state::Settings,
    id: String,
) -> Result<&mut ServicePolicy, String> {
    if !settings
        .services
        .iter()
        .any(|service| service.id == id && service.supports_notifications())
    {
        return Err("Notification service is no longer configured.".into());
    }
    Ok(settings.notification_policy.services.entry(id).or_default())
}

pub fn apply_change(
    settings: &mut crate::state::Settings,
    change: PolicyChange,
    now: i64,
) -> Result<(), String> {
    match change {
        PolicyChange::ToggleDoNotDisturb => {
            settings.notification_policy.do_not_disturb =
                !settings.notification_policy.do_not_disturb
        }
        PolicyChange::DoNotDisturb { enabled } => {
            settings.notification_policy.do_not_disturb = enabled
        }
        PolicyChange::QuietHours { hours } => {
            if let Some(hours) = hours {
                hours.validate()?;
            }
            settings.notification_policy.quiet_hours = hours;
        }
        PolicyChange::Mute { id, muted } => {
            service_override(settings, id)?.mute_until = muted.then_some(now + 3_600_000)
        }
        PolicyChange::Sound { id, enabled } => service_override(settings, id)?.sound = enabled,
        PolicyChange::Preview { id, preview } => service_override(settings, id)?.preview = preview,
        PolicyChange::Priority { id, enabled } => {
            service_override(settings, id)?.priority = enabled
        }
        PolicyChange::Reset { id } => {
            settings.notification_policy.services.remove(&id);
        }
    }
    Ok(())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    id: u64,
    service_id: String,
    time: i64,
    read: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    conversation_group: Option<u64>,
}

struct Entry {
    notice: Notice,
    conversation: Option<u64>,
    provider: crate::providers::ProviderId,
    url: String,
}

impl Entry {
    fn matches(&self, service: &ServiceConfig) -> bool {
        service.enabled
            && self.notice.service_id == service.id
            && self.provider == service.provider
            && self.url == service.url
    }
}

#[derive(Default)]
pub struct History {
    next_id: u64,
    entries: VecDeque<Entry>,
}

impl History {
    fn record(&mut self, service: &ServiceConfig, time: i64) -> u64 {
        self.next_id += 1;
        if self.entries.len() == HISTORY_LIMIT {
            self.entries.pop_back();
        }
        self.entries.push_front(Entry {
            notice: Notice {
                id: self.next_id,
                service_id: service.id.clone(),
                time,
                read: false,
                conversation_group: None,
            },
            conversation: None,
            provider: service.provider,
            url: service.url.clone(),
        });
        self.next_id
    }

    fn group(&mut self, service: &ServiceConfig, id: u64, conversation: u64) -> bool {
        if service.provider != crate::providers::ProviderId::Discord {
            return false;
        }
        let group = self
            .entries
            .iter()
            .find(|e| e.matches(service) && e.conversation == Some(conversation))
            .and_then(|e| e.notice.conversation_group)
            .unwrap_or(id);
        let Some(entry) = self
            .entries
            .iter_mut()
            .find(|e| e.matches(service) && e.notice.id == id)
        else {
            return false;
        };
        if entry.conversation.is_some() {
            return false;
        }
        entry.conversation = Some(conversation);
        entry.notice.conversation_group = Some(group);
        true
    }

    fn retain_configured(&mut self, services: &[ServiceConfig]) {
        self.entries
            .retain(|entry| services.iter().any(|service| entry.matches(service)));
    }

    fn update(&mut self, id: u64, action: LocalAction) {
        if let Some(i) = self.entries.iter().position(|entry| entry.notice.id == id) {
            match action {
                LocalAction::Read => self.entries[i].notice.read = true,
                LocalAction::Dismiss => {
                    self.entries.remove(i);
                }
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LocalAction {
    Read,
    Dismiss,
}

#[derive(Default)]
pub struct Center(Mutex<History>);

fn changed(app: &AppHandle) {
    if let Some(settings) = app.get_webview_window("settings") {
        let _ = settings.emit_to("settings", "notification-center-changed", ());
    }
}

/// Called once per distinct, validated provider event, before OS delivery policy.
pub fn record(app: &AppHandle, service: &ServiceConfig, first: bool) -> Option<u64> {
    if !first {
        return None;
    }
    let state = app.state::<crate::state::AppState>();
    let settings = state.0.lock().unwrap_or_else(|e| e.into_inner());
    if !crate::services::configured_identity(&settings, service) {
        return None;
    }
    let id = app
        .state::<Center>()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .record(service, now_ms());
    drop(settings);
    changed(app);
    Some(id)
}

pub fn group(app: &AppHandle, service: &ServiceConfig, id: Option<u64>, conversation: Option<u64>) {
    if let (Some(id), Some(conversation)) = (id, conversation) {
        let changed_group = app
            .state::<Center>()
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .group(service, id, conversation);
        if changed_group {
            changed(app);
        }
    }
}

pub fn retain_configured(app: &AppHandle, services: &[ServiceConfig]) {
    app.state::<Center>()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .retain_configured(services);
}

pub fn entries(app: &AppHandle) -> Vec<Notice> {
    app.state::<Center>()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entries
        .iter()
        .map(|e| e.notice.clone())
        .collect()
}

pub fn update(app: &AppHandle, id: u64, action: LocalAction) {
    app.state::<Center>()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .update(id, action);
    changed(app);
}

pub fn open(app: &AppHandle, id: u64) -> Result<(), String> {
    let settings = crate::state::current(app);
    let center = app.state::<Center>();
    let history = center.0.lock().unwrap_or_else(|e| e.into_inner());
    let service = history
        .entries
        .iter()
        .find(|e| e.notice.id == id)
        .and_then(|entry| {
            settings
                .services
                .iter()
                .find(|service| entry.matches(service))
        })
        .ok_or("Notification service is no longer configured.")?;
    drop(history);
    crate::services::activate_configured(app, service)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn account(id: &str) -> ServiceConfig {
        serde_json::from_value(json!({"id":id,"provider":"synology-chat","name":"NAS","url":"https://nas.example/chat/","enabled":true})).unwrap()
    }

    #[test]
    fn quiet_hours_use_the_os_wall_clock_for_the_notification_instant() {
        let now = OffsetDateTime::from_unix_timestamp(1_800_000_000).unwrap();
        let offset = time::UtcOffset::local_offset_at(now).expect("system time zone");
        let local = now.to_offset(offset);
        let minute = u16::from(local.hour()) * 60 + u16::from(local.minute());
        let policy = Policy {
            quiet_hours: Some(QuietHours {
                start_minute: minute,
                end_minute: (minute + 1) % 1440,
            }),
            ..Policy::default()
        };
        assert!(matches!(
            policy.suppression("service", now),
            Some(crate::diagnostics::NotificationReason::QuietMode)
        ));
        assert!(policy
            .suppression("service", now + time::Duration::minutes(1))
            .is_none());
        assert_eq!(
            timestamp_ms(OffsetDateTime::from_unix_timestamp_nanos(-1).unwrap()),
            -1
        );
    }

    #[test]
    fn overnight_and_daytime_quiet_hours_use_local_minutes_with_exclusive_end() {
        for (start, end, samples) in [
            (
                1320,
                420,
                [
                    (1319, false),
                    (1320, true),
                    (0, true),
                    (419, true),
                    (420, false),
                ],
            ),
            (
                480,
                540,
                [
                    (479, false),
                    (480, true),
                    (500, true),
                    (539, true),
                    (540, false),
                ],
            ),
        ] {
            let hours = QuietHours {
                start_minute: start,
                end_minute: end,
            };
            assert!(hours.validate().is_ok());
            for (minute, expected) in samples {
                assert_eq!(hours.contains(minute), expected);
            }
        }
        for (start_minute, end_minute) in [(0, 0), (1440, 60), (50, 1440)] {
            assert!(QuietHours {
                start_minute,
                end_minute
            }
            .validate()
            .is_err());
        }
    }

    #[test]
    fn overrides_are_instance_scoped_and_legacy_settings_inherit_global_choices() {
        let mut settings: crate::state::Settings = serde_json::from_value(json!({
            "services":[account("alpha"), account("beta")], "notificationSound":false, "notificationPreview":"generic"
        })).unwrap();
        let initial = serde_json::to_value(&settings.notification_policy).unwrap();
        assert_eq!(
            initial,
            json!({"doNotDisturb":false,"quietHours":null,"services":{}})
        );
        apply_change(&mut settings, PolicyChange::ToggleDoNotDisturb, 0).unwrap();
        assert!(matches!(
            settings
                .notification_policy
                .suppression("alpha", OffsetDateTime::now_utc()),
            Some(crate::diagnostics::NotificationReason::QuietMode)
        ));
        apply_change(
            &mut settings,
            PolicyChange::Mute {
                id: "alpha".into(),
                muted: true,
            },
            90,
        )
        .unwrap();
        apply_change(
            &mut settings,
            PolicyChange::Preview {
                id: "alpha".into(),
                preview: Some(NotificationPreview::Sender),
            },
            90,
        )
        .unwrap();
        let entry = &settings.notification_policy.services["alpha"];
        assert_eq!(entry.mute_until, Some(3_600_090));
        assert!(entry.sound && matches!(entry.preview, Some(NotificationPreview::Sender)));
        assert!(!settings.notification_policy.services.contains_key("beta"));
        assert!(apply_change(
            &mut settings,
            PolicyChange::Sound {
                id: "missing".into(),
                enabled: false
            },
            0
        )
        .is_err());
        assert!(
            !settings.notification_sound
                && matches!(settings.notification_preview, NotificationPreview::Generic)
        );
        let restored: crate::state::Settings =
            serde_json::from_value(serde_json::to_value(&settings).unwrap()).unwrap();
        assert!(restored.notification_policy.do_not_disturb);
        assert_eq!(
            restored.notification_policy.services["alpha"].mute_until,
            Some(3_600_090)
        );
        apply_change(
            &mut settings,
            PolicyChange::DoNotDisturb { enabled: false },
            0,
        )
        .unwrap();
        let instant = |ms: i64| {
            OffsetDateTime::from_unix_timestamp_nanos(i128::from(ms) * 1_000_000).unwrap()
        };
        assert!(settings
            .notification_policy
            .suppression("beta", instant(100))
            .is_none());
        assert!(matches!(
            settings
                .notification_policy
                .suppression("alpha", instant(3_600_089)),
            Some(crate::diagnostics::NotificationReason::ServiceMuted)
        ));
        assert!(settings
            .notification_policy
            .suppression("alpha", instant(3_600_090))
            .is_none());
        settings.services.remove(0);
        settings.migrate_services().unwrap();
        assert!(settings.notification_policy.services.is_empty());
    }

    #[test]
    fn bounded_notice_metadata_read_dismiss_and_reconfigured_accounts() {
        let mut history = History::default();
        let alpha = account("alpha");
        let beta = account("beta");
        for time in 0..=HISTORY_LIMIT {
            history.record(&alpha, time as i64);
        }
        history.record(&beta, 700);
        assert_eq!(history.entries.len(), HISTORY_LIMIT);
        assert_eq!(history.entries.back().unwrap().notice.id, 3);
        let newest = history.entries.front().unwrap().notice.id;
        history.update(newest, LocalAction::Read);
        let entry = &history.entries.front().unwrap().notice;
        assert_eq!(
            serde_json::to_value(entry).unwrap(),
            json!({"serviceId":"beta","id":newest,"time":700,"read":true})
        );
        history.update(3, LocalAction::Dismiss);
        assert_eq!(history.entries.len(), HISTORY_LIMIT - 1);
        let mut replacement = alpha.clone();
        replacement.url = "https://changed.example/".into();
        history.retain_configured(&[replacement, beta]);
        assert_eq!(history.entries.len(), 1);
        assert_eq!(history.entries.front().unwrap().notice.id, newest);
        history.retain_configured(&[]);
        assert!(history.entries.is_empty());
    }
}
