---
name: chatplus-webview-lifecycle
description: Change or profile ChatPlus Desktop native WebView sessions, service startup, background workers or resource cleanup. Use for this repository's Tauri lifecycle and performance work.
---

Read `docs/ARCHITECTURE.md` and `docs/SERVICE_STARTUP.md` from the repository root,
then inspect `src-tauri/src/services.rs`, `state.rs` and `window.rs` for the affected
transition. Use the current implementation rather than assuming Tauri's ordinary
single-WebviewWindow model.

The main native window hosts the local `main` rail and `service-<id>` child views.
Use `get_window("main")` for the host. Service ID is persistent profile identity;
provider plus URL additionally define the live session. Renaming or reordering
must preserve profiles. Removing a service closes the view and retains its disk
profile. The migrated `chatplus` service keeps its legacy default store.

The Windows geometry harness also opens two Mattermost services on one
loopback origin. After a restart, rename, reorder and URL-path swap, verify each
service still reads its original synthetic storage value. The configured top
page receives the provider observer and its same-origin iframe receives none.

For geometry work, use `service_layout.rs` for creation and synchronization.
Register window listeners before restoring and presenting Main. The local
services grid reports chrome insets, while queued native work reads current
client size and DPI on the UI thread. Keep partially created background views
offscreen. Test both a saved maximized window and a normal window.

Media providers have distinct lifecycles. Spotify uses the local shell and the
selected OS session. TikTok opens on explicit selection. Keep the Mini Player
in the measured grid so native child bounds follow expansion and collapse.
Gate platform actions on current per-instance consent, session identity and
reported transport capabilities. See `docs/providers/spotify.md` before changing playback.

Creation reserves identity and a generation ticket before UI dispatch. Revalidate
late load callbacks and completion against that ticket; an old callback must not
close a replacement using the same native label. Do not await child creation or
UI callbacks while holding the lifecycle transition lock. UI callbacks use
nonblocking validation where a worker can need the UI. Capture guarded state,
unlock, then perform deferred projection.

The selected service loads first. Smart Startup orders remaining automatic
services by notification priority and uses saved rail order within a tier.
Explicit on-demand services wait for selection. Hidden services stay alive for
notifications and unread observations. Shutdown wakes and stops the startup worker.

Use `src-tauri/src/performance.rs` for effective policy and `services.rs` for
generation-bound activity and target readback. Preserve native audio and transfer
guards and retry after an unknown capability or replaced controller. Check the
[profile and platform matrix](../../../docs/PERFORMANCE.md#runtime-policy) before
changing the controls or interpreting measurements.

For Windows process measurements, distinguish the native host, browser,
renderer, GPU and utility processes. Task Manager's grouped rows do not establish
a unique-memory total. Compare the same build mode, WebView2 runtime, profiles,
services, warm-up and foreground state. Record private bytes and working set with
their limits; do not add nested group totals or call summed working set unique
memory. Keep raw measurements and machine/account details outside the checkout.
Preserve session isolation, TLS and GPU acceleration while investigating changes;
do not infer that profiles can share browser environments from process names.
Use `docs/PERFORMANCE.md` and `scripts/profile-process-tree.ps1` for reproducible
attach-only observations; keep unknown workload declarations unset.

For recovery changes run `python tests/windows-startup-geometry.py` on Windows.
It exercises a real isolated workspace, an unavailable profile, bounded entry
retries, an injected Windows resume message and authentication and redirect
responses. A physical suspend or monitor move needs separate acceptance.

Run focused native regressions with:

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml services::removal_tests
cargo test --locked --manifest-path src-tauri/Cargo.toml performance::
cargo test --locked --manifest-path src-tauri/Cargo.toml resource_diagnostics::
```

Use `docs/TESTING.md` for other affected suites. Validate actual focus, background
notifications, account isolation and session persistence through
`docs/WINDOWS_ACCEPTANCE.md`; model tests alone cannot establish those outcomes.
Report observed process/operation changes separately from unmeasured whole-app
performance claims.
