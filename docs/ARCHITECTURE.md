# Architecture

The application wraps each provider's own web app. The local TypeScript shell owns
presentation/forms; Rust owns configuration, service lifecycle and desktop policy.
There is no provider credential automation, copied server bundle or private API client.

## Native and frontend structure

The native main window hosts a local `main` WebView for the service sidebar and
30-pixel status footer. Provider child views are `service-<id>`, sized around those
local controls. Settings, About, license and update windows use bundled local pages.
Use `get_window("main")` for the host: a multi-WebView window is not necessarily a
`WebviewWindow`. Native foreground must be visible, focused and not minimized;
child focus can survive minimize/background.

Tauri's `unstable` child-view feature is intentional. The selected service opens
first. A background worker then creates automatic services one at a time,
respecting Smart Startup priority and saved rail order. Hidden sessions retain their provider state and can
receive events without first being selected. Preloading does not change selection,
take focus or acknowledge unread. See [service startup](SERVICE_STARTUP.md) for the
queue and shutdown rules.

Spotify and TikTok restore a local start screen and create an isolated child on
explicit selection. Spotify's native player events update available transport
actions. Its external OS session monitor starts after explicit service binding. The
collapsible Mini Player occupies a grid row alongside the measured service
cell. Its controls can operate the bound player while a chat owns the visible
child. [Media compatibility and state ownership](providers/spotify.md).

The bundled services page measures the margins around its grid cell. Native code
uses the current host client size and scale to set child controller bounds in
physical pixels. The same calculation applies when a saved maximized window is
restored and when the rail or footer changes.

The sidebar starts at 56 logical pixels in compact mode. Select the Chat+ logo
to expand it. **Organize sidebar** saves its width (180–360 logical pixels) and
lets each configured instance use a workspace, group, pin and short text or
emoji icon. Saved order is retained within each visible group. Workspace,
collapse and unread filters change only the buttons presented by the shell.
The WebView and its authenticated profile keep the same service ID.

**File > Quick Switch** searches configured names, workspaces and local actions.
Ctrl+K on Windows/Linux and Cmd+K on macOS are app menu shortcuts. The sidebar
organizer offers the shifted binding and an Off option for provider conflicts.
Windows also routes the binding from the focused WebView2 controller. Quick
Switch temporarily expands the measured rail and Escape restores its saved size.
Recent service IDs live only in shell memory. Search never reads conversations.

The rail, Quick Switch, TikTok landing and embedded Spotify controls share
one in-flight selection. The shell keeps only the most recent waiting choice.
The pending marker follows that choice. A failed view creation rejects an
explicit selection so a second click can retry. At startup the shell stays
available for recovery. A successful retry clears only the activation error.
A later footer notice supersedes that error. Removing, disabling or replacing
the failed session also clears it.

If a native selection moves away from the requested service before its command
returns, the late reply cannot confirm another click. Discard a repeat from
before the change and preserve a fresh request made after it.

The shell sends the clicked ID, provider and URL to a blocking worker. The
worker checks all three against the enabled service under the lifecycle lock
before saving. A rename keeps the session valid. The action buttons remain
mounted across workspace changes, and Quick Switch defers reordering results
until the current press finishes. A pointer press or held Space key keeps
its original session in Quick Switch and the Mini Player. A direct click from
assistive technology without a preceding press uses the current selection.

Quick Switch and the footer bind **Reload service** to the session at the
start of the press. The shell checks that the same ID, provider and URL
are still active. The native worker repeats the check under the lifecycle
lock before it reloads a view or recreates a missing one. A stale request
leaves the new selection untouched. The footer shows a reload failure only
for the latest attempt on the current session. A retry, a newer report or
a restored connection retires that error.

A switch updates the selected service, its legacy URL and the visible workspace
through the atomic store. It skips autostart and native menu updates. A Settings
draft keeps the latest live selection while that service remains enabled.
Removing or disabling it reveals the fallback service in its workspace.
Disabled accounts retain their organization without keeping empty filters alive.

Configuration and session transitions use the native lifecycle lock. Creation
reserves a specific service identity and generation before dispatching WebView
work; stale load callbacks cannot complete a replacement session. Do not wait for
child creation or asynchronous UI callbacks while retaining that lock. UI callbacks
use `with_configured` to fail a concurrent transition rather than block a worker
that may itself need the UI. Keep guarded work to identity checks, state mutation
and capturing the originating view; perform deferred projection after unlocking.

### Autostart identity

Application storage isolation does not isolate a shared Windows autostart entry.
Both the autostart plugin and Windows command/status reconciliation must use
`state::autostart_entry_name`. The canonical identifier
`io.github.swiph3l.chatplus-desktop` retains the entry name `ChatPlus Desktop` so
existing preferences survive. Other identifiers use
`ChatPlus Desktop (<identifier>)`. This separates their Run and StartupApproved
entries and prevents an alternate build from adopting or repairing production's
autostart command. Changing only the profile directory is insufficient.

## Registry and persistence

`ProviderDefinition` declares capability, presentation and navigation rules.
`ServiceConfig` records a stable ID, provider, name, URL, enabled state and desktop
notification preference and color. `ServiceSession` connects that configuration
to its view. The Rust and TypeScript registries cover Synology ChatPlus, Synology
Chat, Discord, WhatsApp, Messenger, Slack, Mattermost and a configurable HTTPS web app.
At most 12 service instances are accepted. Capabilities and support status are
provider-specific; see [providers](PROVIDERS.md).

Discord instances also store a sidebar indicator mode. The guild activity
summary supplements the existing direct-message read model. Notification
delivery uses the originating service, its browser event and foreground evidence.
See the [Discord source comparison](DISCORD_UPSTREAM.md) and
[platform acceptance notes](PROVIDER_COMPATIBILITY.md).

ID validation rejects traversal, case-insensitive collisions and Windows reserved
names. A service ID is its account/profile identity; renaming does not change it.
Additional views use app-local-data `services/<id>` profiles on Windows/Linux.
macOS 14+ uses persistent WKWebView data-store identifiers derived from the
application and service identities. Migration preserves the legacy `chatplus`
ID's original default store. Removal retains local session data. Replacing a service's provider or URL invalidates its live session and
cached observations. Provider authentication stays in the browser profile; the
desktop does not extract or persist credentials itself.

Settings persist through the Tauri store. Connection status is a native per-session
observation. Authoritative unread and notification event tracking are memory-only;
restart observes provider DOM afresh without replaying historical toasts. There is
no persisted desktop unread count.

## Settings

The local Settings window edits a configuration draft. Profile and per-service
preferences enter the same Save transaction as the rest of the form. Services
retain their IDs across edits. When another window emits `settings-changed`,
the form merges untouched fields and detects conflicting local edits. Pending
saves lock controls until native persistence is acknowledged. Notification
Center delivery controls use immediate native commands and report their updated
policy to the form.

A change confined to the selection and sidebar updates the saved baseline,
legacy server field and permission probe. Service cards retain pointer capture,
focus and local edits. Concurrent profile or preference edits still go through
the normal merge, including Spotify Mini Player and desktop control preferences.

The local configuration backup exports an allowlist of service addresses,
display preferences, organization, shortcuts, performance and notification
policy. Share it only with people who should know the server addresses. Saved
passwords, cookies, browser profiles, notice history and local audio files
are excluded. The reader validates v1 and v2 files before showing which accounts
will be reused, created or removed. Import checks the previewed configuration
again before applying it. A newly created account profile requires sign-in.

Use the section registry for desktop tabs, compact navigation and search.
The native `settings-section-requested` event shares the page selection path.
Notification history and performance measurements are fetched on demand. A
capability snapshot exposes the effective native policy independently of edits
awaiting Save. [Shell design](THEMING.md#local-shell-design-system) ·
[Performance policies](PERFORMANCE.md#runtime-policy)

## State ownership

| State                                                                  | Owner                              | Consumers                                                     |
| ---------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------- |
| Service configuration and selected service                             | Rust settings/lifecycle            | Local forms, rail, native menus and provider session creation |
| Per-service unread, transition generation and read/arrival metadata    | Rust unread service                | Rail dots, title/taskbar/tray aggregate and diagnostics       |
| Provider DOM unread/read observations                                  | Provider adapter input             | Shared renderer bridge to validated native transitions        |
| Native foreground generation                                           | Rust host window                   | Renderer visibility projection and native read/toast guards   |
| Notification identities, pending completions and delivery reservations | Native notification bridge/service | Duplicate prevention and native submission                    |
| Update eligibility and verified download bytes                         | Rust updater service               | Local update panel; confirmation before install               |

Unread presentation uses a whole revisioned snapshot of services plus the derived
aggregate. The rail accepts current native snapshots rather than maintaining its
own unread truth. Title, taskbar and tray use the same enabled-service aggregate.
A delayed frontend snapshot cannot overwrite a newer revision. Presentation options
may hide a title/tray badge without changing the unread state.

`hasUnread` is boolean, with separate known-read/known-unread/unknown certainty,
optional counts and conversation evidence. Counts remain unavailable where providers
only expose mentions, ambiguous rows or incomplete navigation. Provider DOM
observations are inputs, and submitting a native notification never defines unread.
Selection, focus, toast activation and toast dismissal cannot acknowledge unread.
Explicit read actions retain their own provider and instance boundaries. See
[NOTIFICATIONS.md](NOTIFICATIONS.md) for the transition and proof rules.

## IPC and trust boundaries

Local commands verify the invoking view label and local origin. The capability
file grants event listen/unlisten to named bundled views; remote services have no
native Tauri capability grants. The Windows WebView2 message bridge validates the
configured service, exact source origin, packet shape, bounded values and current
foreground generation before accepting provider observations. macOS and Linux
use native `eval_with_callback` polling of a bounded provider outbox and feed the
same validated transition path. Polling does not grant remote documents Tauri IPC
access; stale service sessions and unexpected origins cannot submit observations.

Non-Windows browser notification events pass through the provider shim to the
native notification plugin. Notification preview, mute and unread policy stay in
shared native code. Per-service notification activation and individual withdrawal
remain Windows-specific. On macOS, background throttling is disabled for provider
views so hidden services retain their event stream; runtime acceptance still needs
to verify this behavior. [PLATFORMS.md](PLATFORMS.md) records platform limits.

Provider documents receive project bootstrap code, not desktop command authority.
Navigation and popup rules are per provider. Allowed popups use separate related
WebViews with the opener's profile; they do not replace the provider view. External
HTTP(S) links require the saved preference and a fresh native destination
confirmation before opening in the user's browser. Origin rules constrain document
navigation, not every subresource. TLS and updater signatures stay enabled.

Authenticated attachment requests remain in the originating WebView2 session.
Windows download handling defers the original transfer for a queued native Save As
picker, then displays the chosen full local destination. It does not copy cookies
into a custom HTTP client or execute completed files. The selected path is ephemeral
shell state. [Links and downloads](LINKS_AND_DOWNLOADS.md) defines routing,
confirmation and destination contracts. The managed download hook is
Windows-specific; macOS/Linux do not yet implement its Save As/status contract.

## Build and release boundaries

Vite builds local pages. `build-theme.mjs` bundles the ChatPlus theme separately from
provider unread bootstrap; non-ChatPlus providers do not receive ChatPlus styling.
The theme has a document-start fallback, persistent stylesheet and scoped repair
lifecycle; see [theming](THEMING.md).
The Rust build script embeds version, actual Git state, build time and toolchain
metadata. Untagged builds expose development version/channel metadata; the
application identifier still comes from Tauri configuration. Debug fixtures are
excluded from production assets and release native commands.

Normal local builds strip signing credentials and disable updater artifacts while
retaining the public runtime verification key. Version tags alone enter the signed
cross-platform draft-release workflow. Windows x64, Linux x64 and both macOS
architectures require their native checks and strict target security gates on the
same commit. The GTK3 graph resolves to upstream glib 0.22 from crates.io. The
release lockfile audit, runtime dependency and notice checks, and strict Linux
audit accompany the debug/optimized iterator regression. The previous backport
retains its own source and advisory inventory. The aggregate still requires every target manifest and all security
gates. Native acceptance and public publication remain separate operations.
[UPDATER.md](UPDATER.md) describes this boundary.

## Source map

| Contract                                  | Primary implementation                                                                                                                                                                                                                   |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Host window and local shell               | [`main.rs`](../src-tauri/src/main.rs), [`window.rs`](../src-tauri/src/window.rs), [`src/app`](../src/app)                                                                                                                                |
| Provider registry, identity and lifecycle | [`providers.rs`](../src-tauri/src/providers.rs), [`services.rs`](../src-tauri/src/services.rs), [`state.rs`](../src-tauri/src/state.rs)                                                                                                  |
| Unread evidence and notification delivery | [`unread.rs`](../src-tauri/src/unread.rs), [`notification_bridge.rs`](../src-tauri/src/notification_bridge.rs), [`desktop_notifications.rs`](../src-tauri/src/desktop_notifications.rs), [`src/theme/providers`](../src/theme/providers) |
| Navigation, confirmation and transfers    | [`navigation.rs`](../src-tauri/src/navigation.rs), [`external_links.rs`](../src-tauri/src/external_links.rs), [`downloads.rs`](../src-tauri/src/downloads.rs)                                                                            |
| Local IPC permissions                     | [`commands.rs`](../src-tauri/src/commands.rs), [`capabilities/settings.json`](../src-tauri/capabilities/settings.json)                                                                                                                   |
| Theme/bootstrap bundles                   | [`bootstrap.ts`](../src/theme/bootstrap.ts), [`dark.css`](../src/theme/dark.css), [`build-theme.mjs`](../scripts/build-theme.mjs)                                                                                                        |
