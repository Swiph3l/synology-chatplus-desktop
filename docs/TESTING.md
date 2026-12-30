# Testing

Automated tests validate policy, state transitions and synthetic provider DOM.
Native acceptance covers actual WebView2, WKWebView or WebKitGTK behavior,
notification presentation, provider sessions and dialogs. Record automated and
native evidence separately for each operating system and architecture. macOS and
Linux are candidate platforms; a build alone does not establish their acceptance.
Stable `1.0.0` acceptance requires native results on every advertised target,
authenticated provider and separate-account checks, and installed signed-update
verification. Record unperformed checks as pending.

## Full automated checks

From the repository root, with the host's native development dependencies available
(including the MSVC/C++ environment on Windows):

```sh
npm ci
npm run check:dependencies
npm run format:check
npm run typecheck
npm test
npm audit
npm run build
npm run check:release
node scripts/check-glib-backport.mjs --metadata
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo check --locked --manifest-path src-tauri/Cargo.toml
cargo test --locked --manifest-path src-tauri/Cargo.toml
git diff --check
```

Use `npm.cmd` where PowerShell restricts scripts. `npm run build` produces the
frontend assets and provider/theme bundles embedded by native builds. The release
asset check rejects development fixtures in production output. Prettier and
rustfmt provide formatting checks; there is no separate application lint script.

CI runs native checks on Windows x64, Ubuntu 22.04 x64, macOS Apple Silicon and macOS
Intel, plus a separate frontend job on the other supported Node major. Linux
headless native tests use `xvfb-run -a cargo test --locked --manifest-path
src-tauri/Cargo.toml`. Security workflows cover npm, Rust advisories,
licenses/sources, secrets and static analysis. Follow
[DEPENDENCY_POLICY.md](DEPENDENCY_POLICY.md) when reviewing findings.

## Check ChatPlus reads on WebKitGTK

Run `node --test tests/webkit-bridge.test.mjs tests/minimized-notification.test.mjs`
for the outbox and read transitions. For native validation use disposable
profiles, a focused window and a local fixture with the Chats and Teams controls
and a visible last post. Under Xvfb use a window manager. Check
`navigator.onLine` first. WebKitGTK can report offline in a loopback-only
network namespace, in which case an empty sidebar cannot establish a read.

1. Keep Teams unread while clearing Chats. Clear Teams and check the service
   dot, window title and tray icon. With two profiles, the title and tray
   should stay marked until both profiles are clear.
2. Queue a browser notification, show a badge and clear it before the next
   500 ms poll. Repeat with two notifications and with a delay over one second.
   The last visible read should clear without another click.
3. Change the route with `history.replaceState` during notification observation.
   Verify that the next read and a subsequent new badge still reach the shell.
4. Send another notification after the visible read and before the next poll.
   The new notification must remain unread.

## Reproduce the Linux AppImage startup check

Use an x86_64 Linux machine with a graphical runtime, an ordinary desktop user
and working FUSE. The [compatibility workflow](../.github/workflows/appimage-compatibility.yml)
lists the X11, D-Bus, AppStream, OCR and ELF inspection packages. Build on
Ubuntu 22.04 using the [development prerequisites](DEVELOPMENT.md), or supply
the same canonical AppImage from a previous build to each test machine.

```bash
npm ci
npm run tauri -- build --bundles appimage
name=$(node scripts/release-targets.mjs --appimage-name)
install -Dm755 src-tauri/target/release/bundle/appimage/*.AppImage "appimage-candidate/$name"
image=$(realpath "appimage-candidate/$name")
mkdir -p evidence
python3 scripts/linux/audit-appimage.py "$image" evidence
sudo unshare --net -- bash -eu -c '
  ip link set lo up
  exec runuser -u "$1" -- bash scripts/linux/smoke-appimage.sh "$2" evidence
' smoke "$(id -un)" "$image"
```

The audit records the ELF version requirements, search paths and library
resolution. It checks the desktop entry, AppStream metadata and icon files.
For frame-aware navigation on WebKitGTK 2.50+, repeat the isolated smoke command
with `--navigation` after the evidence directory. It drives a cross-origin
player fixture, a nested redirect and a GIF, then clicks an external link and
dismisses the native confirmation. Separate GET, POST and redirect cases check
that automatic top-level navigation never reaches the external fixture server.
The Ubuntu 22.04 compatibility job runs this scenario on both the CI candidate
and the signed release AppImage. Its screenshots are in `evidence/navigation`.
It plays a generated PCM tone and a one-second VP8 clip in the packaged WebView.
The test checks the audio clock reached the end and samples the decoded green video frame.
The startup check launches the actual AppImage twice under Xvfb. It reads the
rendered first-run picker, then starts a saved account offline, opens Settings
and checks that the app and service profile survive. The evidence includes
screenshots, window icon verification and the process's library maps.
The same checks run on CI candidates and the signed release artifact before
draft creation. For the Debian runtime on an Ubuntu host with Docker Buildx,
run `bash scripts/linux/smoke-debian.sh "$image" evidence-debian`.

## Native Spotify playback checks

**Windows manual test.** This test plays audible music on the machine’s default audio output. Its private Windows desktop isolates the test window and input. People using another desktop can still hear the preview through the shared speakers or headphones. Run it at a suitable time on a dedicated QA machine, or select a suitable output device before starting.

From the configured Windows native build shell, use Python with `pycaw` and `psutil`, a working audio endpoint and network access to Spotify. Supply a new evidence directory.

```powershell
python tests/windows-spotify-audio.py --run .\spotify-preview-evidence
```

For a separate Balanced process-tree capture, set `CHATPLUS_SPOTIFY_MEASURE_TREE=1` for that run and use a fresh evidence directory. The fixture confirms output with the service-scoped audio meter, collects the native host and WebView2 descendants over 12 seconds, and checks that every audio reading during collection remained above threshold. The ordinary four-profile playback and tray exercise uses the default mode.

The script builds a release-mode executable with a disposable app identifier and writes `playback.json` in the evidence directory. It drives the Mini Player’s **Track preview** action and samples only the Spotify WebView2 audio sessions. Compare playing, paused and signed-out **Open full track** separately. The Alpha 3 run measured 185/185 positive readings while playing and 0/24 while paused across Performance, Balanced, Eco and Custom, with at most 273 ms between samples within a playing phase. The signed-out full-track Play attempt measured 0/10.

**Linux and macOS.** The Linux live preview run used the actual packaged AppImage and a private PulseAudio null sink under Xvfb. It measured output after Play, Pause, Resume, service switches and tray restore. The offline AppImage test above checks the packaged audio and video decoders with generated fixtures. On macOS, `tests/macos-spotify-preview.py` opens Spotify’s public embed in a separate native WKWebView. Read the `CHATPLUS_MACOS_SPOTIFY_PREVIEW` receipt for a trusted click, advancing Spotify timestamps and native playing state. The bundled-app smoke checks nested frames, and `CHATPLUS_MACOS_PROVIDER_RECEIPT` reports key-system eligibility. Authenticated full-track playback requires a separate account test. [Platform measurements](providers/spotify.md#runtime-results)

## Focused regression checks

Examples:

```sh
node --test tests/theme.test.mjs tests/provider-bootstrap.test.mjs
node --test tests/discord-unread.test.mjs tests/discord-read.test.mjs tests/provider-read.test.mjs
node --test tests/synology-adapters.test.mjs tests/minimized-notification.test.mjs
node --test tests/whatsapp.test.mjs tests/whatsapp-unread.test.mjs
node --test tests/external-links.test.mjs tests/messenger.test.mjs
cargo test --locked --manifest-path src-tauri/Cargo.toml authentication_diagnostics::
cargo test --locked --manifest-path src-tauri/Cargo.toml unread::
cargo test --locked --manifest-path src-tauri/Cargo.toml services::removal_tests
```

Some Node suites rebuild the ignored provider bootstrap bundles so they exercise
production code. Do not substitute copied selectors or real account data for
synthetic fixtures. Keep fixtures faithful to the public provider UI that was
actually inspected.

Messenger authentication diagnostics tests must verify that serialization contains
only fixed categories, booleans and valid HTTP status codes, including failures
on unrecognized Google/Facebook routes. Cover hostile URL/query sentinels,
lookalike hosts, non-Messenger services, stale navigation and the 64-event memory
bound. On Windows, use an isolated synthetic provider profile to verify main-view
and related-popup responses reach **Copy diagnostics** without changing request
methods, POST data, callbacks or navigation. Keep real credentials, cookies,
headers, bodies and account details out of fixtures and reports. A successful
existing session and a successful fresh login are separate acceptance checks;
HTTP 400 remediation must not be reported as passing without a real reproduction.

| Area                                        | Primary suites or modules                                                                                                                    |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Renderer read lifecycle and arrival tokens  | `unread.test.mjs`, `unread-state.test.mjs`, native `unread`                                                                                  |
| Provider evidence and foreground projection | `synology-adapters.test.mjs`, `discord-unread.test.mjs`, `whatsapp-unread.test.mjs`, `messenger.test.mjs`, `minimized-notification.test.mjs` |
| Explicit scoped read actions                | `provider-read.test.mjs`, `discord-read.test.mjs`, native `provider_read`                                                                    |
| Native notification identity and delivery   | Native `notification_bridge`, `desktop_notifications`, `notification_presentation`                                                           |
| Service IDs, profiles, startup and settings | `services.test.mjs`, `service-removal.test.mjs`, `service-settings.test.mjs`, native `services` and `state`                                  |
| Theme persistence and provider isolation    | `theme.test.mjs`, `provider-bootstrap.test.mjs`                                                                                              |
| Navigation and downloads                    | `navigation.test.mjs`, `attachment-download.test.mjs`, native `navigation`, `external_links` and `downloads`                                 |
| Platform packages and native integration    | Release target/collection/metadata suites, native `platform`; [platform acceptance](PLATFORMS.md#native-acceptance-checklist)                |
| Updater and release boundaries              | `updates.test.mjs`, release/wrapper/metadata/checksum suites, native updater tests                                                           |
| Locales and UI contracts                    | `localization.test.mjs`, settings, rail, footer and notification-color suites                                                                |

## Performance regression checks

Run the deterministic DOM-work checks alongside the read-state tests:

```sh
node --test tests/provider-dom.test.mjs tests/unread.test.mjs tests/discord-unread.test.mjs
cargo test --locked --manifest-path src-tauri/Cargo.toml tray::tests
cargo test --locked --manifest-path src-tauri/Cargo.toml connection::tests
```

The fixtures count pane discovery, content-context checks and active Discord
viewport queries. Empty or presentation-only mutation batches need no pane
discovery. Badge observations retain their snapshots while layout-dependent read
checks require a live read candidate, including Discord's verified current view,
pending acknowledgements and toast navigation. Content changes, pane replacement, navigation and new arrivals must
still revoke stale evidence before any acknowledgement.

Tray tests verify that repeated presentation values skip native setters, failed
writes remain retryable, and translated labels and icon state update independently.
Connection tests retain separate per-service transport states while suppressing
duplicate reports.

Operation counts are regression budgets, not measurements of whole-application
CPU or memory. Compare native builds using the same operating system, engine,
services, accounts, window state and warm-up period; include the shell and its
WebView processes. Keep
native measurements, environment details and raw profiles outside the source
checkout. Report live provider acceptance separately from fixture results.

## Unread and notification invariants

Regression coverage should establish that:

- Focus, service selection, restore, toast click and toast dismissal never
  acknowledge unread by themselves.
- Current-conversation read evidence cannot clear unrelated channels, threads,
  services or newer arrivals.
- Missing, collapsed, filtered or virtualized provider DOM is unknown unless the
  adapter has reliable evidence of a complete zero.
- Explicit local acknowledgement is distinguished from provider-confirmed read.
  Discord Inbox automation requires its supported public controls and fresh
  reliable provider zero; a click, timeout, disabled button or error is not proof.
- Two instances of the same provider retain separate profiles, unread and actions.
- Mute and permission changes affect delivery without clearing unread or silently
  rewriting saved notification intent.
- Distinct browser notification events survive identical previews; replaying one
  event does not deliver it twice.
- Rail, aggregate and tray inputs agree with the same authoritative native snapshot.
- Background startup neither changes selection nor focuses a provider, and stale
  callbacks cannot resurrect a removed or reconfigured session.

Include races involving arrivals during read queries, service replacement,
foreground changes, shutdown and failed native submissions. Add a regression for
a reproduced failure without weakening existing assertions.

## Native and release checks

Build a standalone debug app with:

```sh
npm run tauri -- build --debug --no-bundle
```

Use the [platform acceptance checklist](PLATFORMS.md#native-acceptance-checklist)
for actual provider, notification, theme, session and desktop behavior on every
target. Windows additionally uses [WINDOWS_ACCEPTANCE.md](WINDOWS_ACCEPTANCE.md)
for its toast/download contracts. Record build identity, OS/architecture and engine
versions, provider version and each observed result. Keep logs and private
screenshots outside the repository. Do not count an unimplemented platform feature
or an unperformed authenticated-provider check as passing.

Run optimized Rust tests when changing behavior sensitive to build mode:

```sh
cargo test --release --locked --manifest-path src-tauri/Cargo.toml
```

The ignored `production_artifact_signature_verifies` test requires a valid signed
production installer supplied through `CHATPLUS_SIGNED_ARTIFACT`. Run that fixture
explicitly when validating production signatures. It does not replace an installed
signed-updater test. Packaging, installation and restart gates are covered by the
[release checklist](RELEASE_CHECKLIST.md) and [updater guide](UPDATER.md).
Each release target also needs its strict `cargo deny --target <rust-target>` gate.
The GTK3 graph resolves one upstream glib 0.22 from crates.io. The resolution
guard verifies the GTK and WebKitGTK runtime edges and the bundled license
notices. `node scripts/audit-linux.mjs` audits the release lockfile and target,
then checks the historical backport with its own registry inventory.

On Linux, exercise the first-party integration regression in both modes:

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml --test glib_variant_iter
cargo test --release --locked --manifest-path src-tauri/Cargo.toml --test glib_variant_iter
```

The Linux CI job runs the optimized regression in addition to its full debug
suite, and release jobs run full debug/release suites. Until those native checks
complete for the candidate, record them as pending. These checks do not establish
authenticated provider, desktop or installed-update acceptance.

## Windows startup geometry

On a Windows desktop with WebView2, Python, the Rust/MSVC build environment
and installed npm dependencies, run `python tests/windows-startup-geometry.py`
from the repository root. It builds an isolated debug executable, seeds a
fresh offline Synology profile and reads the native child HWNDs at first
presentation. It checks saved normal and maximized windows and a tray launch
restored by opening the same app again. The Windows CI job runs this check.
