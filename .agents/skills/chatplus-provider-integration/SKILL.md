---
name: chatplus-provider-integration
description: Maintain ChatPlus Desktop provider adapters, unread/read evidence, native notifications or provider navigation. Use for Synology, Discord, WhatsApp, Messenger, Slack and Mattermost integration changes in this repository.
---

Read the affected provider in `docs/PROVIDERS.md` and the relevant transition
contract in `docs/NOTIFICATIONS.md`. Inspect both registries
(`src-tauri/src/providers.rs` and `src/app/providers.ts`) and the adapter under
`src/theme/providers`; follow the existing file layout if it changes.

Rust owns authoritative unread, generation and notification delivery state.
The Notification Center records only the first validated arrival for each
event, before toast policy. Keep its process-local read and dismissal state
independent of provider evidence. Test temporary mute, quiet hours and DND
against the delivery decision when changing a notification path.
Notification priority also affects Smart Startup and inherited memory targets.
Preserve the user's delivery preferences when changing profiles. The optional
hide-on-open preference filters the current local badge generation. Exercise
the next arrival and verify the underlying unread evidence survives selection.
Adapters submit evidence; notification delivery never defines unread. Focus,
selection, restore, toast activation and dismissal cannot acknowledge messages.
Missing, filtered, collapsed or virtualized DOM remains unknown without a proven
complete zero. Keep current-conversation proof scoped to its service, conversation
and arrival generation; newer arrivals revoke stale proof.

Preserve these provider differences instead of applying a shared selector fix:

- Discord read proof is scoped to direct messages. Keep optional guild mentions,
  muted and channel activity in the presentation summary. Exact mention counts
  need complete disjoint guild rows. Inbox read-all has its own completeness
  contract. Exercise per-instance modes, local clear and the default DM path.
- WhatsApp numeric attention belongs to the current linked chat list. Test title
  replacement, scoped zero, logout/relink, offline fallback to a dot, and recovery.
  Keep the number separate from total unread messages. No public tag-to-chat
  mapping was verified. [Reviewed sources](../../../docs/providers/whatsapp.md)
- Messenger accepts a positive explicitly labelled decoration in a recognized
  visible inbox thread. Missing, muted or partial rows cannot confirm a remote
  read. Browser notifications own toast content and click routing. Test the
  Facebook Messages document separately from login, checkpoints and unrelated
  Facebook pages. [Reviewed sources](../../../docs/providers/messenger.md)
- Mattermost channel, thread and team decorations overlap. Report binary
  activity. For cross-device zero validate the exact build, topology, complete
  counters, document and incoming generation. Match the row, header and public
  menu ID before submitting a user-requested channel read. Keep team-wide and
  instance-local actions distinct. [Reviewed sources](../../../docs/providers/mattermost.md)
- Slack has no unread or native notification adapter. Preserve Experimental
  status for integrations unless actual acceptance supports a status change.

Remote provider views have no Tauri command capabilities. Validate configured
service identity, exact permitted source origin, packet shape and live generation
at native boundaries. Public provider UI and the existing WebView session own
authentication. Do not extract cookies, tokens, message content or private stores.
Authentication diagnostics retain only their fixed, bounded categories.

An adapter's `observe` returns its cleanup function. Changes to observers, timers,
subscriptions or document replacement must retain disposal and stale-callback
guards. Use synthetic DOM fixtures and observable transition assertions; fixture
operation counts are not whole-application CPU or memory measurements.

Find affected suites in `docs/TESTING.md`. For example:

```sh
node --test tests/discord-unread.test.mjs tests/discord-read.test.mjs
node --test tests/provider-read.test.mjs tests/minimized-notification.test.mjs
cargo test --locked --manifest-path src-tauri/Cargo.toml unread::
cargo test --locked --manifest-path src-tauri/Cargo.toml notification_center::
```

Also exercise the actual provider, two separate account profiles, background
arrival, read races and restart/session persistence for the changed behavior.
Report synthetic tests and authenticated native acceptance separately.
