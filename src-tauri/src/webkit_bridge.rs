//! Linux/macOS provider transport through native evaluation callbacks. Remote
//! documents have no Tauri commands or capabilities. Only their bounded top-frame
//! outbox is sampled; an independent evaluation checks its document identity.
use super::{parse_diagnostic, parse_unread, trusted_origin, EventHistory};

const BATCH_LIMIT: usize = 32;
const MESSAGE_LIMIT: usize = 32_768;
const RESULT_LIMIT: usize = 2_097_152;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Batch {
    document_id: String,
    url: String,
    attention_epoch: Option<String>,
    messages: Vec<String>,
}

fn parse_batch(json: &str) -> Option<Batch> {
    if json.len() > RESULT_LIMIT {
        return None;
    }
    let value: Batch = serde_json::from_str(json).ok()?;
    (valid_document(&value.document_id)
        && value.url.len() <= 16_384
        && value.messages.len() <= BATCH_LIMIT
        && value
            .messages
            .iter()
            .all(|message| message.len() <= MESSAGE_LIMIT))
    .then_some(value)
}

fn valid_document(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Document {
    document_id: String,
    url: String,
    attention_epoch: Option<String>,
}

fn current_document(batch: &Batch, value: &str, current: &url::Url) -> bool {
    if value.len() > 65_536 {
        return false;
    }
    let Ok(document) = serde_json::from_str::<Document>(value) else {
        return false;
    };
    document.document_id == batch.document_id
        && document.attention_epoch == batch.attention_epoch
        && document.url == batch.url
        && url::Url::parse(&document.url).is_ok_and(|url| url == *current)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct IncomingNotification {
    chatplus_notification: u8,
    session: String,
    id: u64,
    title: String,
    body: String,
    tag: String,
    silent: bool,
}

#[derive(Debug, PartialEq)]
enum BrowserEventIdentity {
    DiscordMessage(u64),
    Notification { session: String, id: u64 },
}

impl IncomingNotification {
    fn identity(&self, provider: crate::providers::ProviderId) -> BrowserEventIdentity {
        // Discord's message tag is stable across multiple browser objects for
        // that message. Other providers may reuse tags for whole conversations.
        if provider == crate::providers::ProviderId::Discord
            && (17..=20).contains(&self.tag.len())
            && self.tag.bytes().all(|byte| byte.is_ascii_digit())
            && !self.tag.starts_with('0')
        {
            if let Ok(message) = self.tag.parse::<u64>() {
                return BrowserEventIdentity::DiscordMessage(message);
            }
        }
        BrowserEventIdentity::Notification {
            session: self.session.clone(),
            id: self.id,
        }
    }
}

fn parse_notification(json: &str) -> Option<IncomingNotification> {
    if json.len() > MESSAGE_LIMIT {
        return None;
    }
    let mut value: IncomingNotification = serde_json::from_str(json).ok()?;
    if value.chatplus_notification != 1
        || !valid_document(&value.session)
        || value.id == 0
        || value.id > 9_007_199_254_740_991
    {
        return None;
    }
    value.title = value.title.chars().take(160).collect();
    value.body = value.body.chars().take(500).collect();
    value.tag = super::bounded_notification_tag(&value.tag).into();
    Some(value)
}

#[cfg(any(not(windows), test))]
use tauri::Manager;

#[cfg(any(not(windows), test))]
const DOCUMENT: &str = "(()=>({documentId:window.__chatplusWebkitBridge?.documentId,url:location.href,attentionEpoch:window.__chatplusUnreadObservationEpoch??null}))()";

#[cfg(any(not(windows), test))]
pub(crate) async fn evaluate(
    view: &tauri::Webview,
    script: impl Into<String>,
) -> Result<String, ()> {
    let receiver = start_evaluation(view, script)?;
    tokio::time::timeout(std::time::Duration::from_secs(2), receiver)
        .await
        .map_err(|_| ())?
        .map_err(|_| ())
}

#[cfg(any(not(windows), test))]
fn start_evaluation(
    view: &tauri::Webview,
    script: impl Into<String>,
) -> Result<tokio::sync::oneshot::Receiver<String>, ()> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let sender = std::sync::Mutex::new(Some(sender));
    view.eval_with_callback(script, move |value| {
        if let Some(sender) = sender
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .take()
        {
            let _ = sender.send(value);
        }
    })
    .map_err(|_| ())?;
    Ok(receiver)
}

#[cfg(any(not(windows), test))]
async fn evaluate_live(
    app: &tauri::AppHandle,
    service: &crate::providers::ServiceConfig,
    bridge: u64,
    view: &tauri::Webview,
    script: impl Into<String>,
) -> Result<String, ()> {
    let mut receiver = start_evaluation(view, script)?;
    loop {
        tokio::select! {
            value = &mut receiver => return value.map_err(|_| ()),
            _ = tokio::time::sleep(std::time::Duration::from_secs(1)) => {
                if !live(app, service, bridge) || app.get_webview(view.label()).is_none() {
                    return Err(());
                }
            }
        }
    }
}

#[cfg(any(not(windows), test))]
pub fn attach(
    app: &tauri::AppHandle,
    view: &tauri::Webview,
    service: &crate::providers::ServiceConfig,
) -> tauri::Result<()> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let bridge = NEXT.fetch_add(1, Ordering::Relaxed);
    crate::external_links::track_source(app, view.label(), bridge);
    {
        let tracking = app.state::<crate::desktop_notifications::Service>();
        tracking
            .0
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .bridges
            .insert(
                service.id.clone(),
                (bridge, service.supports_notifications()),
            );
    }
    let app = app.clone();
    let service = service.clone();
    let label = view.label().to_string();
    tauri::async_runtime::spawn(async move {
        run(&app, &label, &service, bridge).await;
        let tracking = app.state::<crate::desktop_notifications::Service>();
        let mut tracking = tracking.0.lock().unwrap_or_else(|error| error.into_inner());
        if tracking
            .bridges
            .get(&service.id)
            .is_some_and(|(current, _)| *current == bridge)
        {
            tracking.bridges.remove(&service.id);
        }
    });
    Ok(())
}

#[cfg(any(not(windows), test))]
fn live(app: &tauri::AppHandle, service: &crate::providers::ServiceConfig, bridge: u64) -> bool {
    crate::services::configured(app, service) && super::current_bridge(app, &service.id, bridge)
}

#[cfg(any(not(windows), test))]
async fn run(
    app: &tauri::AppHandle,
    label: &str,
    service: &crate::providers::ServiceConfig,
    bridge: u64,
) {
    let mut history = EventHistory::<BrowserEventIdentity>::default();
    'poll: while live(app, service, bridge) {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        if !live(app, service, bridge) {
            break;
        }
        let Some(view) = app.get_webview(label) else {
            break;
        };
        let Ok(before) = view.url() else {
            continue;
        };
        let activity = trusted_origin(service.activity_url(), before.as_str());
        if !activity && !crate::external_links::external_link_document(service, &before) {
            continue;
        }
        // Keep one pending receiver through OS sleep/renderer suspension. Never
        // submit another drain before it finishes; lifecycle checks cancel stale
        // sessions and a resumed renderer can recover without discarding packets.
        let Ok(value) = evaluate_live(
            app,
            service,
            bridge,
            &view,
            "window.__chatplusWebkitBridge?.drain()??null",
        )
        .await
        else {
            break;
        };
        let Some(batch) = parse_batch(&value) else {
            continue;
        };
        if batch.messages.is_empty() {
            continue;
        }
        let Ok(verification) = evaluate_live(app, service, bridge, &view, DOCUMENT).await else {
            break;
        };
        let Ok(current) = view.url() else {
            continue;
        };
        if current != before
            || !current_document(&batch, &verification, &current)
            || !live(app, service, bridge)
        {
            continue;
        }
        // A provider can navigate in place while a callback is pending.
        // Discard the rest of that batch, but keep polling the live WebView:
        // history.replaceState does not start a replacement page load.
        for packet in &batch.messages {
            if !live(app, service, bridge) {
                return;
            }
            crate::external_links::receive_packet(app, &view, service, &current, packet);
            if !activity {
                continue;
            }
            if crate::spotify_track::preview_update(service.provider, &current, packet) {
                crate::spotify_controls::web_changed(app, &service.id);
                continue;
            }
            if let Some(diagnostic) = parse_diagnostic(packet) {
                if diagnostic.source.accepts(service.unread_source_provider()) {
                    crate::diagnostics::notification(
                        app,
                        &service.id,
                        diagnostic.event,
                        diagnostic.reason,
                        diagnostic.generation,
                    );
                }
            } else if let Some(observation) = parse_unread(packet) {
                if !service.supports_unread() || !observation.accepts_document(&current) {
                    continue;
                }
                if observation.server_read_through.is_some()
                    && !super::mattermost_activity_route(&service.url, &current)
                {
                    continue;
                }
                if service.provider == crate::providers::ProviderId::Discord
                    && crate::providers::discord_login(&current)
                {
                    crate::unread::forget_discord_login(app, &service.id);
                    continue;
                }
                if let Some(epoch) = observation.attention_epoch.as_deref() {
                    if batch.attention_epoch.as_deref() != Some(epoch) {
                        continue;
                    }
                    let Some(query) = observation.begin_epoch_query(app, service) else {
                        continue;
                    };
                    loop {
                        let result =
                            observation.publish_epoch_query(app, service, bridge, &query, epoch);
                        if result != crate::unread::AttentionPublication::Retry {
                            break;
                        }
                        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                        let Ok(verification) =
                            evaluate_live(app, service, bridge, &view, DOCUMENT).await
                        else {
                            continue 'poll;
                        };
                        let Ok(current) = view.url() else {
                            continue 'poll;
                        };
                        if !live(app, service, bridge)
                            || !current_document(&batch, &verification, &current)
                        {
                            continue 'poll;
                        }
                    }
                } else {
                    crate::unread::publish_for(
                        app,
                        &service.id,
                        observation.count,
                        observation.known.then_some(observation.has_unread),
                        observation.source,
                        &observation.reason,
                        observation.acknowledgement,
                        &observation.read_arrivals,
                        observation.proof_only,
                        observation.provider_zero,
                        observation.conversation_read,
                        &observation.evidence,
                    );
                }
            } else if let Some(incoming) = parse_notification(packet) {
                if !service.supports_notifications() {
                    continue;
                }
                let (token, first) = history.observe(incoming.identity(service.provider));
                let center_id = crate::notification_center::record(app, service, first);
                let generation = crate::unread::begin_incoming_for(
                    app,
                    &service.id,
                    first,
                    history.read_generation(token),
                );
                history.remember_read_generation(token, generation.read);
                let viewing = evaluate_live(
                    app,
                    service,
                    bridge,
                    &view,
                    super::observation_script(
                        service,
                        &incoming.tag,
                        &incoming.title,
                        generation.read,
                    ),
                )
                .await;
                // A replacement WebView can inherit this service's unread state.
                // Release only this query's pending token even on cancellation.
                // The arrival stays unread until a fresh proof is accepted.
                crate::unread::complete_incoming_for(app, &service.id, generation.read, first);
                if !live(app, service, bridge) {
                    return;
                }
                let verification = if viewing.is_ok() {
                    evaluate_live(app, service, bridge, &view, DOCUMENT).await
                } else {
                    Err(())
                };
                if !live(app, service, bridge) {
                    return;
                }
                let document_current = verification.as_ref().is_ok_and(|value| {
                    view.url()
                        .is_ok_and(|url| current_document(&batch, value, &url))
                });
                let (viewed, conversation) = viewing
                    .as_ref()
                    .map(|value| super::observation(value))
                    .unwrap_or_default();
                if document_current {
                    crate::notification_center::group(app, service, center_id, conversation);
                }
                let viewed = document_current && viewed;
                let owns_unread = crate::unread::provider_tracks_browser_arrivals(service.provider);
                if owns_unread
                    && crate::unread::acknowledged_after(app, &service.id, generation.read)
                {
                    crate::unread::accept_read_for(app, &service.id, &[generation.read]);
                    if !document_current {
                        continue 'poll;
                    }
                    continue;
                }
                let native_viewed = crate::unread::incoming_for(
                    app,
                    &service.id,
                    first,
                    generation.read,
                    generation.visibility,
                    viewed,
                );
                let completion = if first
                    && document_current
                    && service.provider == crate::providers::ProviderId::SynologyChatplus
                {
                    let key = serde_json::json!(format!("{}:{}", incoming.session, incoming.id));
                    let document = serde_json::json!(batch.document_id);
                    let url = serde_json::json!(batch.url);
                    // This callback can itself be queued behind a navigation.
                    // Only the verified top-level document gets the receipt.
                    format!(
                        "if (window.__chatplusWebkitBridge?.documentId === {document}) \
                         window.__chatplusCompleteArrival?.({}, location.href === {url} ? {key} : undefined)",
                        generation.read
                    )
                } else {
                    format!("window.__chatplusCompleteArrival?.({})", generation.read)
                };
                let _ = view.eval(completion);
                if owns_unread
                    && native_viewed
                    && !crate::unread::arrival_requires_read(app, &service.id, generation.read)
                {
                    crate::unread::accept_read_for(app, &service.id, &[generation.read]);
                }
                let target = crate::desktop_notifications::WebkitTarget {
                    document: batch.document_id.clone(),
                    session: incoming.session.clone(),
                    id: incoming.id,
                };
                #[cfg(not(windows))]
                if let Some(id) = center_id.filter(|_| document_current) {
                    crate::notification_center::remember_click(app, service, id, bridge, &target);
                }
                let delivered = crate::desktop_notifications::deliver_for(
                    app,
                    crate::desktop_notifications::NotificationDelivery {
                        #[cfg(target_os = "linux")]
                        webkit_target: &target,
                        service,
                        bridge_id: bridge,
                        title: &incoming.title,
                        body: &incoming.body,
                        identity: &format!("{bridge}:{token}"),
                        first_observation: first,
                        visibility_generation: generation.visibility,
                        provider_viewed: viewed,
                        arrival_generation: generation.read,
                        provider_silent: incoming.silent,
                    },
                );
                if delivered {
                    if let Some(script) = target.script(service, "show") {
                        let _ = view.eval(script);
                    }
                }
                if !document_current {
                    continue 'poll;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stale_document_or_address_cannot_publish_a_drained_packet() {
        let id = "0123456789abcdef0123456789abcdef";
        let value = serde_json::json!({"documentId":id,"url":"https://nas.test/chat/","attentionEpoch":null,"messages":["{}"]});
        let batch = parse_batch(&value.to_string()).unwrap();
        let document = serde_json::json!({"documentId":id,"url":"https://nas.test/chat/","attentionEpoch":null});
        let url = url::Url::parse("https://nas.test/chat/").unwrap();
        assert!(current_document(&batch, &document.to_string(), &url));
        let mut changed = document.clone();
        changed["documentId"] = "11111111111111111111111111111111".into();
        assert!(!current_document(&batch, &changed.to_string(), &url));
        assert!(!current_document(
            &batch,
            &document.to_string(),
            &url::Url::parse("https://other.test/chat/").unwrap()
        ));
        let mut changed = value;
        changed["messages"] = serde_json::json!(vec!["{}"; BATCH_LIMIT + 1]);
        assert!(parse_batch(&changed.to_string()).is_none());
    }
    #[test]
    fn in_page_navigation_rejects_the_old_batch_but_accepts_the_next_drain() {
        let id = "0123456789abcdef0123456789abcdef";
        let packet = |url: &str| {
            parse_batch(
                &serde_json::json!({
                    "documentId": id, "url": url, "messages": ["{}"]
                })
                .to_string(),
            )
            .unwrap()
        };
        let old = packet("https://nas.test/chat/#one");
        let url = url::Url::parse("https://nas.test/chat/#two").unwrap();
        let current = serde_json::json!({"documentId": id, "url": url.as_str()}).to_string();
        assert!(!current_document(&old, &current, &url));
        assert!(current_document(&packet(url.as_str()), &current, &url));
    }

    #[test]
    fn notification_identity_is_exact_and_untrusted_text_is_bounded() {
        let mut value = serde_json::json!({"chatplusNotification":1,"session":"0123456789abcdef0123456789abcdef","id":1,"title":"x".repeat(200),"body":"b".repeat(700),"tag":"t".repeat(513),"silent":false});
        let incoming = parse_notification(&value.to_string()).unwrap();
        assert_eq!(incoming.title.len(), 160);
        assert_eq!(incoming.body.len(), 500);
        assert!(incoming.tag.is_empty());
        value["id"] = 0.into();
        assert!(parse_notification(&value.to_string()).is_none());
        value["id"] = 1.into();
        value["session"] = "".into();
        assert!(parse_notification(&value.to_string()).is_none());
    }

    #[test]
    fn discord_replay_deduplicates_only_exact_messages_in_one_bridge() {
        use crate::providers::ProviderId::{Discord, Mattermost};
        let mut incoming = IncomingNotification {
            chatplus_notification: 1,
            session: "0123456789abcdef0123456789abcdef".into(),
            id: 1,
            title: "Message".into(),
            body: "Preview".into(),
            tag: "1234567890123456789".into(),
            silent: false,
        };
        let mut personal = EventHistory::default();
        let mut work = EventHistory::default();
        let original = incoming.identity(Discord);
        assert_eq!(personal.observe(original), (1, true));
        assert_eq!(work.observe(incoming.identity(Discord)), (1, true));
        let mattermost_original = incoming.identity(Mattermost);
        incoming.session = "fedcba9876543210fedcba9876543210".into();
        incoming.id = 2;
        assert_eq!(personal.observe(incoming.identity(Discord)), (1, false));
        assert_ne!(incoming.identity(Mattermost), mattermost_original);

        incoming.tag = "1234567890123456790".into();
        assert_eq!(personal.observe(incoming.identity(Discord)), (2, true));
        for opaque in [
            "conversation",
            "+12345678901234567",
            "00012345678901234567",
            "99999999999999999999",
        ] {
            incoming.tag = opaque.into();
            assert!(matches!(
                incoming.identity(Discord),
                BrowserEventIdentity::Notification { id: 2, .. }
            ));
        }
    }
}
