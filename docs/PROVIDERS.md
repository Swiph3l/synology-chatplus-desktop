# Service providers

The Rust and TypeScript registries define each provider's entry URL, presentation
and capabilities. `ServiceConfig` stores its stable ID, provider, display name,
URL, enabled state, notification preference and notification color. This is a
closed registry, not a general browser or plugin framework.

## Capabilities

The table describes Windows integration. Experimental providers retain their own
Web UI and may have account, browser or server-version compatibility limits.

| Provider          | Status       | Unread evidence                         | Native browser notifications   | ChatPlus theme |
| ----------------- | ------------ | --------------------------------------- | ------------------------------ | -------------- |
| Synology ChatPlus | Supported    | Aggregate DOM                           | Yes                            | Yes            |
| Synology Chat     | Supported    | Aggregate DOM                           | Yes                            | No             |
| Discord           | Experimental | DM evidence and optional guild activity | Yes                            | No             |
| WhatsApp          | Experimental | Official notification-attention counter | Yes                            | No             |
| Messenger         | Experimental | Browser notification arrivals only      | Yes                            | No             |
| Slack             | Experimental | Unavailable                             | No                             | No             |
| Mattermost        | Experimental | Browser arrivals; verified server zero  | Yes                            | No             |
| Custom web app    | Experimental | No DOM adapter                          | Yes, for its configured origin | No             |

The following actions apply to a live, enabled service. A Windows toast can
return a click to the originating browser notification. The provider determines
whether that click opens a conversation. A local Notification Center entry
opens its originating account. See [Notifications and unread](NOTIFICATIONS.md).

| Provider                   | Categories and count scope                                                                            | Explicit read or clear action                                        |
| -------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Synology ChatPlus and Chat | Aggregate navigation evidence. A partial list cannot establish an exact total.                        | Local clear and supported current-conversation evidence.             |
| Discord                    | DMs, optional guild mentions and general activity. A number requires complete, distinct mention rows. | Public Inbox action with scope checks, or clear the local indicator. |
| WhatsApp                   | Notification-attention count reported by the provider.                                                | Clear local state. Observed zero applies to the attention counter.   |
| Messenger                  | Validated browser arrivals. Facebook can emit notifications outside Messenger.                        | Clear local state.                                                   |
| Mattermost                 | Browser arrivals, with fresh server metadata for the supported zero check.                            | Clear local state.                                                   |
| Slack and custom web apps  | No provider-specific read evidence.                                                                   | Provider UI owns remote read state.                                  |

Configured providers keep their live views while the main window is hidden.
A service set to start on demand can receive desktop events after its first
open. A signed-in provider and OS permission are prerequisites for real
delivery.

See the [v1.0.4 compatibility matrix](PROVIDER_COMPATIBILITY.md) for capability-level
evidence, unverified authenticated flows and a repeatable acceptance checklist.

## Identity and storage

Each service uses a `service-<id>` child WebView. The selected enabled service loads
first. Smart Startup orders remaining eligible services by priority and uses
rail order within each priority. See
[Service startup](SERVICE_STARTUP.md).

The stable service ID also identifies its isolated WebView profile at
`services/<id>` under application local data. Provider type, display name and rail
order do not determine storage identity. Renaming or reordering preserves the
profile; removing a service closes its view and retains its profile on disk. The
migrated `chatplus` ID is the sole exception and retains the original default
profile. Chat+ does not copy cookies, tokens or profile contents between services.

At most 12 services are allowed. IDs contain only ASCII letters, numbers and
hyphens, are limited to 64 characters and must be unique regardless of letter case.
Windows device names and path traversal are rejected without rewriting valid IDs.

Remote provider views have no Tauri command capabilities. Local commands validate
their caller's label and URL. The WebView2 observation bridge checks the configured
service, current source origin and document/session identity before accepting
bounded unread or notification input.

The native rail menu targets the clicked stable ID. Open, supported all-read,
mute/unmute, Service settings and Remove stay at the top level. More groups
supported current-conversation read, browser permission repair and desktop
notification settings. Synology, WhatsApp, Messenger and Mattermost offer explicitly
labelled local all-read; Discord uses its public Inbox action. Rename is available
in Service settings. Unsupported read actions are omitted. These controls do not
change provider-side mute, membership or server administration.

## URL and navigation policy

Configured URLs reject credentials, query parameters and fragments. Provider
navigation can use normal routes and query parameters within its allowed origin.

| Provider                          | Allowed embedded origin                    |
| --------------------------------- | ------------------------------------------ |
| Synology ChatPlus / Synology Chat | Exact configured HTTP(S) origin            |
| Discord                           | `https://discord.com:443`                  |
| WhatsApp                          | `https://web.whatsapp.com:443`             |
| Messenger                         | `https://www.facebook.com:443`             |
| Slack                             | HTTPS `slack.com` or a subdomain, port 443 |
| Mattermost                        | Exact configured HTTP(S) origin            |
| Custom web app                    | Exact configured HTTPS origin              |

Messenger also permits `https://accounts.google.com:443` for Facebook account
verification navigation, including related popups and same-window redirects. This
exception does not make Google a provider origin or grant it notification,
read-state or native command access. It preserves the browser's original request,
opener and return to Facebook.

Other sibling domains, suffix lookalikes, URL credentials and unsupported ports
are not authentication exceptions. Other off-origin HTTP(S) links require the
external-browser preference and an explicit destination confirmation. External
identity-provider cookie handoff is not implemented, which limits some SSO flows.

Related popups share the originating profile and remain subject to navigation
guards. Downloads use that profile's authenticated WebView2 pipeline; Chat+
does not export cookies or auto-execute attachments. See
[Links and downloads](LINKS_AND_DOWNLOADS.md).

## Adapter contracts

Provider-specific selectors live in `src/theme/providers`. The shared lifecycle
in `provider-unread.ts` handles observation revisions, foreground generations,
trusted interactions and exact arrival proofs. The native unread store owns the
resulting per-service state. Adapters must preserve unknown when evidence is
missing, partial, virtualized or ambiguous; focus and selection are not read proof.
DOM badge changes never manufacture message notifications.

### Synology ChatPlus

ChatPlus alone receives the project theme; see [Theming](THEMING.md). Its adapter
uses sidebar tab indicators and requires a uniquely mapped visible conversation
scroller at the latest messages, or its mapped main composer, for read context.
Selected tabs and document-title badges are insufficient. Browser notification
tags have no reliable exact conversation mapping, so foreground notifications are
delivered conservatively.

### Synology Chat

The dedicated adapter uses channel highlights and complete group metadata.
Starred rows can duplicate channels and badges can count mentions, so their sum is
not a message total. Read context requires the matching `#channels/<id>` route,
visible message panel, FleXcroll content end/newest-message control and mapped main
composer. Thread, edit and search inputs cannot acknowledge the main conversation.

The adapter projects native foreground into public document visibility APIs so a
logically visible background child does not enable upstream read activity. It
uses no private provider state. Unrecognized server markup remains unknown, and
notification titles or sender names cannot establish exact viewing proof.

### Discord

The entry URL is `https://discord.com/app/`; login uses the normal provider UI and
WebView profile. No token handling, private stores, webpack APIs or security-check
bypasses are used.

Each Discord instance starts in **Direct messages only** mode. Dedicated DM
badges and ordinary private-channel navigation supply its read evidence.
Personal and group DMs share this scope because their public channel links do
not reliably indicate group membership.
Missing positions, muted or ambiguous other DM rows and request/spam scopes remain
unknown. Only the exact visible latest current DM can resolve its own selected-row
ambiguity. Positive DM identities are retained per instance; exact conversation
read evidence can retire its own previously observed unread without requiring a
complete private list. Other observed DMs, unmapped positive badges and overflow
remain latched. This is not account-wide zero. Fresh native-validated engagement,
an explicit current-read action, or exact target view/read proof following a
bounded native toast intent is still required for a clear.
An empty mention group alone cannot establish that every DM is read.

Service settings also offer **Direct messages and mentions**, **All supported
activity** and **Disabled**. These options control desktop indicators independently
of notification delivery. Extended modes inspect the guild rail on relevant
navigation mutations and cache the result between changes. A numeric badge
represents guild mentions only when the complete top-level set of distinct
guild rows exposes exact values. Folders, incomplete coverage, duplicate rows
and capped values allow a binary indication. Home and Favorites can duplicate
other activity and contribute no numeric count. All mode also shows a neutral
dot for a server pill or an unread channel in the current guild's navigation.
Recognizably muted activity uses an outlined dot. When DMs and guild mentions
coexist, a second dot marks the DM and the upper badge represents mentions. Unknown and signed-out views
supply no supplemental marker. Observations from the previous account are
discarded when the native WebView confirms Discord’s login or registration
screen. A partial DM list or loss of connectivity alone retains prior DM proof.

The service menu offers the provider’s scoped **Mark Inbox as read** and a
separate **Clear local activity indicator**. The latter acknowledges the current
instance’s local evidence. It leaves Discord’s server-side state and notification
preferences intact. Reload and Add another instance are available in More.

DM zero and provider-wide zero are separate adapter capabilities. The public Inbox
operation retains complete guild/folder/Favorites and private-sidebar validation;
DM zero cannot certify guild messages as read. Native parsing requires the explicit
`direct-messages` unread scope. Browser notifications keep their delivery/routing
lifecycle but own no Discord unread tokens or read barriers.

Native foreground floors public `document.hasFocus()` and drives public blur/focus
transitions. This prevents minimized or background WebViews from appearing active
to Discord. Generation-only updates do not repeatedly refocus the page.

Exact toast suppression requires the notification's message snowflake in the
matching route's visible, unobscured latest viewport. A channel ID, similar title,
offscreen message or unrelated content change is insufficient. History/error bars
block proof. Current-content identity follows the newest rendered message, so
loading older history does not appear to be a new incoming message. See
[Read acknowledgement](NOTIFICATIONS.md#read-acknowledgement) and
[Explicit service read actions](NOTIFICATIONS.md#explicit-service-read-actions).

Provider `Notification.close()` withdraws only its corresponding native toast.
This prevents replaced Discord notifications from leaving dead Action Center
entries. The public click handler runs before host focus; a click alone never
acknowledges a DM and Chat+ does not infer channel URLs from message tags.

### WhatsApp

The entry URL is `https://web.whatsapp.com/`. QR and phone-number pairing use
WhatsApp's official UI when offered. The normal Chromium/WebView2 identity is
retained; no user-agent spoof, pairing/session interception or custom credential
storage is implemented. Each instance has its own linked-device profile. Chat+
does not control the browser name shown by WhatsApp on a phone.

The indicator follows WhatsApp's own notification-attention counter in its
canonical publisher title. It has the explicit `notification-attention` scope:
WhatsApp excludes some muted, archived, locked and otherwise hidden chats from
that counter. Zero means no attention in this scope, not that all account
messages have been read. A recognized zero can clear the indicator after reading
on another device or opening the conversation through WhatsApp's own sidebar.
Unknown titles, incomplete or missing authenticated UI and loading screens retain
the previous known attention state. Contact, preview and photo labels are not
inspected; visible row positions and bare message IDs are not treated as chat
identities.

There is no reliable privacy-safe current-chat/message mapping. Current read,
provider-wide read-all and exact foreground suppression are unavailable. **Mark all
as read (local)** explicitly clears only that instance's Chat+ unread state;
it does not read WhatsApp messages on the server. Later arrivals or changed
provider attention evidence can restore the indicator. Native browser events
provide notification content and rearm local acknowledgement on new events, but
do not independently own this indicator. DOM observations do not scrape messages
or fabricate toasts. Activation
selects the correct instance and may invoke the provider's own retained click
handler without guessing a conversation URL or acknowledging unread.
The integration remains Experimental. Chat+ Desktop is independent of WhatsApp
and Meta.

Opt-in notification diagnostics can observe fixed structural flags and compare
the incoming opaque tag with public message-key metadata in the unique visible
main pane. No phone component, message text or contact label is extracted or
exported. This diagnostic-only probe does not grant current-chat read capability,
provide account-wide zero or change unread state. See
[Diagnostics and verification](NOTIFICATIONS.md#diagnostics-and-verification).

### Messenger

The entry URL is `https://www.facebook.com/messages/`. Normal Facebook login and
same-origin security checkpoints stay within that exact origin. Facebook's Google
account verification may navigate to the exact Google Accounts origin described
above and return in the same service profile. The normal WebView2 identity and
isolated service profile are retained.

Google can independently reject embedded sign-in with `disallowed_useragent` under
its [OAuth policy](https://developers.google.com/identity/protocols/oauth2/policies).
Permitting the verification navigation does not bypass that restriction or prove
account verification succeeds for every account. If offered, use Facebook's own
alternative verification method. Encrypted-history PIN restoration requires a
separate authenticated acceptance check; ordinary login and messaging do not prove
that restoration completed. Chat+ does not read, store or submit the PIN.

On Windows, local About/settings diagnostics and **Copy diagnostics** include up
to 64 recent Messenger authentication events retained in memory. Events use fixed Google/Facebook stage,
request-method and transport categories, parameter presence flags and numeric HTTP
status codes. HTTP 4xx/5xx responses on unrecognized routes are retained as coarse
categories. The collector excludes URLs and query values, credentials, cookies,
account names, headers and request or response bodies. It creates no permanent
authentication log or automatic network export and does not change navigation or
verification requirements.
The history is shared across Messenger instances; reproduce one sign-in attempt
at a time before copying it. An empty history is inconclusive.

A generic Google HTTP 400 after submitting the sign-in form has no confirmed
cause or remedy yet. A working session that was already signed in does not
verify fresh login. Retain these as separate acceptance results when reporting
authentication behavior.

The dedicated DOM adapter reports unknown. Browser notification arrivals supply
unread and native delivery; Facebook navigation badges, contact labels, title
counts and missing/filtered lists are not message evidence. Counts, conversation
correlation and provider read actions are unavailable. **Mark all as read (local)**
clears only that instance's Chat+ unread state; it does not read messages on
the server. Later native arrivals restore unread.

This is a whole-origin Facebook session: navigation and browser notifications can
include non-Messenger Facebook content. Chat+ cannot reliably classify every
event as a Messenger message. Provider-side notification categories remain under
the user's control. No contacts, history, profile data or hidden API is scraped.
The integration remains Experimental. Chat+ Desktop is independent of Messenger
and Meta.

### Mattermost

Mattermost requires an explicit server URL and uses its normal Web login in an
isolated profile. Standard browser `Notification` events pass through the shared
native bridge, validated against that instance's exact configured origin and live
session. Browser arrivals own unread. A dedicated adapter maps the main message
pane/composer and checks complete channel, membership and team/thread read metadata
through documented same-origin GET endpoints after trusted conversation engagement.
The existing WebView session authenticates requests; tokens/cookies and private
stores are not read. Requests do not mark server messages read, and message bodies
are not fetched. Metadata is reduced in memory and never logged or persisted.

Automatic verification currently requires version 11.7.2 and a public unlicensed
status, which establishes primary-store reads in the audited release. Licensed or
unknown deployments and other versions retain explicit local all-read: lagging
read replicas cannot provide the required fresh-zero guarantee. Incomplete or
incompatible metadata also remains unknown; no account-wide count is invented.
Legacy text tags are not treated as post IDs, so exact foreground suppression and
current-conversation read remain unavailable. **Mark all as read (local)** provides
an instance-scoped fallback. Later arrivals restore unread. See
[Notifications and unread](NOTIFICATIONS.md#mattermost). ChatPlus theme CSS is not
injected.

Browser permission, Chat+ global delivery, the instance's notification toggle
and Mattermost's own **Desktop and mobile notifications** preference must allow
delivery. Existing saved mute preferences remain unchanged. Use the rail menu's
**More > Allow provider notifications** for the exact instance, then reload if
Mattermost still shows a cached permission prompt. HTTPS is recommended; browser
security requirements can prevent notifications on insecure servers. Provider
policies and external SSO can also limit embedded login. See Mattermost's
[Web notification requirements](https://docs.mattermost.com/end-user-guide/preferences/manage-your-web-notifications)
and [troubleshooting guide](https://docs.mattermost.com/end-user-guide/preferences/troubleshoot-notifications).

### Slack

Slack accepts a workspace URL and uses normal Web login in an isolated profile.
It has no unread or native notification adapter and does not inherit ChatPlus
selectors or theme CSS. Provider policies and external SSO can limit embedded login.

## Migration

Legacy schema 0 plus `serverUrl` produces one deterministic `chatplus` service and
saves schema 1. Migration is idempotent and preserves preferences. `serverUrl`
remains a compatibility mirror; service configuration is authoritative.

An invalid active ID selects the first enabled service; no enabled service means
no active session. Invalid stored service configuration is retained on disk while
the legacy URL is used in memory. A failed migration write restores the old store
record, runs the migrated in-memory configuration and retries at next startup.

## Adding a provider

1. Establish its public UI, notification and read semantics independently.
2. Add matching Rust/TypeScript registry entries, accurate capability/status flags,
   a strict origin policy and a stable-ID profile. Do not grant remote Tauri IPC.
3. Implement a dedicated adapter's snapshot, observer and scoped read/view methods.
   Missing identity or incomplete layout must remain unknown. Keep shared lifecycle
   and native state policy outside provider selectors.
4. Expose read actions only with safe provider-specific evidence or a bounded,
   explicit public UI operation. Label local acknowledgements honestly. Do not
   mass-click conversations, scrape content or invoke private APIs.
5. Cover origins, multiple instances, partial/virtualized DOM, background arrivals,
   trusted versus synthetic input, stale generations, read races and cleanup.
6. Validate login/session persistence, native notifications, routing and supported
   read actions on Windows. Keep accounts, QR/session secrets and private content
   out of the repository, diagnostics and test artifacts.

## Bundled artwork

Provider icons in `public/providers` and `src-tauri/icons/providers` are bundled
locally; runtime UI does not hotlink them. Third-party marks identify their
providers and are not licensed as project code. Original asset sources, usage
terms and non-affiliation notices are retained in [NOTICE](../NOTICE).
