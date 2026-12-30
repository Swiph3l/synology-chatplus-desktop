# Changelog

All notable changes will be documented here. Versions follow Semantic Versioning.

## 1.3.1 - 2026-12-30

### Unread messages and notifications

- In Synology ChatPlus, the unread dot now clears without another click when the latest message is visible and both **Chats** and **Teams** are clear. Unread Teams activity still counts when the conversation list is closed.
- On Linux and macOS, Chat+ keeps checking for notifications after you switch conversations. Reading several ChatPlus messages in quick succession no longer leaves a dot behind when a notification arrives late.
- Moving from a conversation to search in Discord, Synology Chat or Synology ChatPlus stops a pending read from clearing unrelated activity.
- Mattermost rechecks unread activity when the sidebar finishes loading. If the sidebar disappears during the check, Chat+ can retry once when it returns on the same channel.
- At startup, the sidebar uses the latest unread state for each account, even when an older update arrives later.

### Release notes

- **Settings** and the update window now show headings, lists, bold text and inline code consistently. In smaller windows, scroll through the changes while the update buttons stay in reach.

### Linux and build tools

- Updated the Linux D-Bus libraries to address two security issues that could interrupt desktop integration or exhaust memory.
- Updated the Rust build helper `cc` to 1.16.0 and Vite to 8.4.6. Windows builds keep the bindings shared by Tauri and WebView2.

## 1.3.0 - 2026-12-28

### Links and attachments

- Choose **Copy link** in the external link dialog to copy the full address without opening your browser. If clipboard access is blocked, Chat+ selects the address for you to copy manually.
- Paste a single `open.spotify.com/…` link without `https://` or a link in angle brackets into the Mini Player. Opening an earlier link no longer clears your latest edit, even if you paste the same address again.
- Discord attachments that target the current window by name no longer replace your conversation.
- When you choose Google sign-in on TikTok, Chat+ now explains how to use a QR code, phone number, email or username instead.

### Accounts and notifications

- Quick Switch and the Mini Player keep track of the account you pressed, even if the list changes while you hold Space or the mouse button. **Reload service** cancels if you switch accounts before releasing the button.
- Rapid switches follow your latest choice. Removing or disabling the active account reveals its replacement in the sidebar. Switching accounts or resizing the sidebar preserves unsaved edits and drag operations in Settings.
- On Windows and Linux, a delayed notification click no longer takes you back to an account you just left. The Notification Center updates the mute control when a temporary mute ends.
- Retrying a failed reload clears the old error. A late error no longer hides a newer download notice.

### Performance and readability

- Chat+ skips unnecessary conversation scans in background Synology ChatPlus accounts and avoids repeated visibility updates while you resize the window.
- Form fields and search hints are easier to see. Synology ChatPlus highlights keyboard focus, invalid fields and calendar dates more clearly in dark mode.

### Desktop runtime

- Updated the Windows notification library. On Linux, updated the D-Bus library to keep the app connected when it receives a message with an unfamiliar header field.

## 1.2.1 - 2026-12-17

### Fixes

- Selected answers in Synology ChatPlus polls now have a dark blue background so you can read the answer and vote count in Dark mode. This also applies when System follows a dark appearance.

## 1.2.0 - 2026-12-15

### Find accounts and actions in Settings

- Search by account name to jump to its Edit button. You can also find Add service, notification tools, configuration backups and Report a problem.
- Use the arrow keys to move through results. Enter takes you to the matching control without running the action. Escape returns to the search box.

### Fixes

- Resetting a service now restores the shared background policy when you apply and save your changes.
- Starting a new configuration export removes the previous download link. Failed or delayed exports can no longer offer an outdated backup.
- Updated the window restoration component to handle a disconnected monitor when reopening the main window.

### Desktop runtime

- Updated Tauri to 2.13.1. Windows builds now skip an unused notification plugin and keep the existing native notification path.

## 1.1.0 - 2026-12-13

### Accounts and notifications

- Organize accounts into workspaces and groups, pin favorites and use Quick Switch to find a service or command.
- Filter the Notification Center by account, provider or read state. Clear one account's history without marking messages as read in the service. Chat+ keeps up to 128 notices for 24 hours while it runs.
- Set quiet hours, temporarily mute a service and choose how much of each message appears in a notification.
- Search settings, choose which accounts load on demand and preview a configuration backup before restoring it. Sign-ins stay in each local profile.

### Services and media

- Choose which Discord activity lights up the sidebar. See WhatsApp's notification count and activity from Messenger threads and Mattermost channels.
- Play available Spotify track previews and control playback from another chat with the Mini Player. Full tracks require a compatible WebView and Spotify account.
- Open TikTok Messages or the full site. Videos pause by default when you switch away. TikTok message notifications and unread badges remain unavailable.
- Insert GIFs from Mattermost's picker and watch embedded Slack videos inside Chat+. The [service guide](https://github.com/Swiph3l/synology-chatplus-desktop/blob/v1.1.0/docs/PROVIDER_INTEGRATION_UPGRADE.md) covers setup and the limits of experimental integrations.

### Fixes

- Fixed a problem that could leave attachment clicks with no response. The account that opened the attachment now handles the download.
- Restored the service view on maximized Windows startup and corrected its size beside the sidebar on Linux.
- Brought offscreen sign-in windows back onto a connected display.

## 1.1.0-alpha.4 - prerelease

### Added

- Filter the Notification Center by provider, account and local read state. Related Discord notices share a conversation group when the provider supplies matching evidence.
- Clear the displayed notices or clear one account's local notification history from its service menu. New arrivals survive a clear made from an older snapshot.
- See which Spotify account is playing on its sidebar icon, including when its Mini Player is collapsed.

### Improved

- Opening a local notice can invoke its original browser notification while the account and callback are still current. Older notices open the originating account when its session is available.
- Keep keyboard focus in the Notification Center when new events arrive or the last filtered row is cleared or marked read.
- Supported Spotify catalog links and URIs open in the selected Spotify profile. The Mini Player exposes volume when the embedded player reports a working volume control.
- Supported TikTok Apple and Facebook sign-in windows stay in the originating account. The login page explains the provider's Google embedded-browser restriction.
- Update the desktop runtime to Tauri 2.13. Linux uses the upstream GLib bindings that include the fix previously carried by Chat+. macOS keeps the same WebView data-store identifier for each account.

### Fixed

- Let the owning browser session handle attachment buttons and related windows. Previously the opener plugin could silently consume a download click before the browser received it. A Windows fixture reproduced the failure and verified native Save As, cancellation and redirected file contents. [Issue #82](https://github.com/Swiph3l/synology-chatplus-desktop/issues/82)
- Show a GTK Save dialog for managed attachments and prevent WRY from choosing the current directory when the Downloads directory is unavailable. Use a WKDownload save sheet on macOS, pending native acceptance.
- Recover an offscreen provider sign-in window onto a visible monitor. Preserve usable positions on secondary displays.
- Pause TikTok video by default when switching away. A saved explicit choice to keep playing is respected.
- Update the settings store dependency to include its upstream fix for a lock-order deadlock during load and close.

### Security

- Keep provider notification click routing scoped to a current account and browser event. The local shell receives opaque notice IDs.
- Update the native TLS and JSON dependencies, replace yanked Rust packages and update the CSS selector parser used by the DOM test suite.

### Performance

- Expire local notification history after 24 hours within the existing 128-entry limit. An open history view schedules a refresh at expiry.

### Known limitations

- Spotify protected full tracks require a compatible system WebView and account. A successful codec or key-system check only describes the runtime.
- TikTok chat counters and native message notifications remain unavailable. Signed-in provider acceptance and macOS package acceptance are tracked separately.

## 1.1.0-alpha.3 - prerelease

### Spotify, Slack and embedded media

- Selecting Spotify now opens the official Web Player in that service's isolated profile. Its supported sign-in pages stay with the service. Opening the desktop app or a browser requires an explicit action.
- **Track preview** in the Mini Player and Spotify's sidebar menu accepts a Spotify song link and opens its official preview inside Chat+. **Open full track** returns to the regular Web Player.
- The main window shows **Play** or **Pause** for the selected Spotify session. You can control a playing preview from another chat with the Mini Player collapsed.
- Spotify's account page now explains Google's browser requirement and keeps email sign-in available. Supported Facebook and Apple sign-in pages stay in the service profile.
- The Linux AppImage includes the GStreamer playback plugins used by track previews, PCM audio and VP8 video. Spotify receives the selected interface language when the system has a POSIX locale that its preview cannot parse.
- The Mini Player can read playback state and available controls from the embedded player. You can check protected-audio support on demand. An initialized Spotify view keeps its normal memory target during service switches and silent gaps between tracks.
- The default Slack entry now opens the workspace sign-in page. On macOS, reviewed WebKit builds report their corresponding browser version to Slack. Visible unread rows can light the service indicator, and eligible browser notifications use the existing notification settings.
- Slack's **Watch video** control now opens its embedded YouTube player inside Chat+. Ordinary external links still ask for confirmation.
- Frame navigation and external-link confirmation now take different paths. The confirmation opens for an explicit external link. On macOS, the confirmation itself is the window's sheet. Keyboard focus stays within the prompt and returns to the originating view on cancellation.

### Windows memory

- Performance settings show how much private RAM belongs to the native process, the interface, the service WebViews and their shared processes. The panel explains how starting a service on demand affects memory and notifications.
- Minimizing Chat+ or sending it to the tray now tells WebView2 that the interface is hidden. Eligible idle services can release their drawing surfaces while their sessions remain open. Restoring the window shows the selected service again.

Spotify remains experimental. DRM and codec support vary by system WebView. Protected full-track Spotify playback, enterprise Slack SSO and physical-device audio and dialog appearance on macOS still require testing. See the [provider compatibility matrix](https://github.com/Swiph3l/synology-chatplus-desktop/blob/v1.1.0-alpha.3/docs/PROVIDER_COMPATIBILITY.md).

## 1.1.0-alpha.2 - prerelease

### Added

- Find communication, media and custom services in the searchable catalog. TikTok can open its Messages inbox or full site on first selection and optionally pause videos when hidden.
- Open the official Spotify Web Player from Chat+. An optional Mini Player can control a compatible Spotify desktop session after you bind one service in Settings.
- Organize accounts in workspaces and groups, pin services, and switch between accounts or commands from Quick Switch.
- Add an isolated HTTPS web app, set zoom per account, and preview a local configuration backup before restoring it.
- View recent notices by account in the local Notification Center. Set priority, temporary mute, quiet hours and preview privacy independently.
- Search desktop settings and choose a performance profile. On supported Windows runtimes, eligible background services can use WebView2's low memory target while remaining open.
- Start notification-priority accounts first and choose which services load on demand. The Performance panel reports resource usage when the platform exposes the required counters.

### Improved

- Discord instances have independent sidebar activity preferences for direct messages, mentions and general unread activity. The service menu offers a separate action to clear the local indicator.
- WhatsApp shows its verified notification count in the sidebar and refreshes it when the linked chat list or connection returns.
- Messenger recognizes explicit unread markers on supported Facebook Messages threads and keeps account-wide read actions in Messenger.
- Mattermost reports channel, thread and team activity. Use the service menu to mark the current unread channel as read. On audited servers, a verified server-wide zero can also clear the indicator after a read on another device.
- The footer reports when the app is up to date and highlights a confirmed update in each desktop theme.

### Fixed

- Discard stale Discord read evidence when the service goes offline. Keep provider observations in the configured top-level document.
- Restore the full messaging viewport next to the sidebar on Linux. On Windows, avoid a startup hang when WebView2 reports audio activity during creation of the first service.
- Restore the service viewport on maximized Windows startup and synchronize its bounds when the desktop layout or display scale changes.
- Preserve the originating service on Windows when a provider notification click callback fails. Deduplicate repeated Discord WebKit events with the same validated message identifier.
- Let Mattermost's GIF picker insert the selected GIF into the composer.
- Verify the packaged Linux AppImage with either approved launcher icon, 64 or 512 pixels.

### Upgrade and test

- Back up your service configuration before upgrading if you need to restore it later. The export contains preferences and service definitions. Your WebView profiles hold your sign-ins separately.
- Test account switching and notifications with your usual services. For Mattermost, select a GIF and confirm it appears in the composer. If you report a problem, include the app version, platform and provider. Share a sanitized report with the [issue tracker](https://github.com/Swiph3l/synology-chatplus-desktop/issues).

### Known limitations

- Spotify opens in the official desktop player where supported or in a browser. The Mini Player offers native controls only for compatible desktop sessions on Windows and Linux.
- TikTok is experimental and requires opt-in. Video depends on the system web runtime and codecs. Read and send messages in TikTok itself.
- macOS and Linux remain candidate platforms. See the [provider guide](https://github.com/Swiph3l/synology-chatplus-desktop/blob/main/docs/PROVIDER_INTEGRATION_UPGRADE.md) for setup and provider limits.

## 1.1.0-alpha.1 - not published

The AppImage failed release verification. Alpha 2 carries the preview features and the packaging verification fix.

## 1.0.6 - 2026-11-20

### Fixed

- The Linux x86_64 AppImage now builds against Ubuntu 22.04's glibc 2.35.
  Version 1.0.5 exited before opening its first window there. The AppImage also
  includes a library needed on minimal Debian desktops.

### Changed

- The Linux download is named `ChatPlus-Desktop-1.0.6-x86_64.AppImage` and
  includes AppStream metadata with the app description and a Linux screenshot.
  Existing installations keep their signed updater download name.

## 1.0.5 - 2026-11-19

### Fixed

- On Windows, **Measure resource usage** shows private RAM for the Chat+ process,
  interface WebViews and service WebViews. When the interface and a service
  share a WebView2 profile, the panel reports that group once. The previous
  total could count the same shared memory pages in several processes.

## 1.0.4 - 2026-11-19

Chat+ has a new icon and two new tools in Settings. You can check resource use
while a service is open and prepare a problem report to share with the project.

### Added

- Choose **Measure resource usage** in Settings or About to take a single reading
  of the main app's memory, average CPU use since launch, uptime, open service
  views and runtime versions. On Windows, the reading also shows the
  WebView2 process count and combined memory, which can include shared pages.
- Use **Report a problem** to describe an issue and its reproduction steps.
  Preview the Markdown with optional diagnostics. Copy it and open the GitHub bug
  report form in one step, then paste the report and submit it when ready. You
  can also copy the report on its own or save it to Downloads.

### Changed

- The new Chat+ icon appears in the app, tray, launchers and installers.
  Synology Chat joins Synology ChatPlus as a supported service.
- Unread conversations and channels in Synology ChatPlus have a subtle background
  and a short underline in Light, Dark and Retro. A quieter marker identifies muted
  services in the rail. Windows uses a smaller dot on the taskbar and tray icons.
- Release notes now link directly to Windows Setup, the Apple Silicon and Intel
  disk images, and the Linux DEB and AppImage. On Windows, setup and removal
  use the system language when it is supported.

### Fixed

- Selecting the current service again restores focus without writing settings
  to disk on each click.
- On Windows, Chat+ retries temporary failures when opening a service's configured
  address. Navigating away or replacing the session cancels the remaining attempts.
- WhatsApp refreshes its notification count when a background page finishes loading.
  Services also clean up their page observers when you leave a document.
- Use English when a profile contains an unrecognized interface language and
  format download progress using the selected language.

## 1.0.3 - 2026-11-15

### Fixed

- Avoid unnecessary service-rail redraws when delayed unread updates arrive,
  retaining the current controls and keyboard focus.
- Clean up retired service startup state after removing, disabling or changing
  a service, while preserving account profiles and background notifications.
- Update a Linux dependency with an upstream memory-safety fix.

### Changed

- Update desktop integrations for starting another app instance, handling updates
  and opening external links, along with build and test dependencies.

## 1.0.2 - 2026-11-04

### Added

- Add bounded Messenger authentication diagnostics on Windows. Keep the last 64
  events in memory as fixed stage, method and transport categories, parameter
  presence flags and numeric HTTP status codes. Make them available to the local
  About/settings diagnostics and copy them on the explicit **Copy diagnostics**
  action, without automatic file or network export.
- Retain HTTP 4xx/5xx responses on unrecognized Google Accounts and Facebook
  routes so a generic sign-in error remains visible in the diagnostic summary.
  URLs, query values, credentials, cookies, account names, headers and request or
  response bodies are excluded; no permanent authentication log is created.

The Google verification flow from 1.0.1 and existing service profiles are retained.
The cause and remedy for the reported Google HTTP 400 remain unconfirmed; a
working signed-in session does not establish that a fresh login succeeds.

## 1.0.1 - 2026-11-04

### Fixed

- Allow Messenger's Google account verification to open and return to Facebook
  without leaving a blank authentication window. Preserve related popups, form
  POST data, callbacks and the originating account profile.
- Keep Help and Privacy links usable during same-window Google verification.

## 1.0.0 - prerelease candidate

### Added

- Add an optional Windows 95/98-inspired Retro theme for the desktop interface
  and Synology ChatPlus, with classic controls and keyboard focus indicators.
- Add an original retro chime, an explicit sound preview and themed Windows link
  confirmation audio that respects the saved sound preference.
- Prepare native macOS 14+ builds for Apple Silicon and Intel, and Linux x64
  AppImage/Debian packages alongside the existing Windows x64 installer.
- Add native CI and per-platform release provenance, package/signature checks
  and exact-platform signed updater selection.
- Add Brazilian Portuguese and Italian interface resources shared by the shell,
  native menus and errors, bringing the total to nine languages.
- Add a Contributors link in About that opens GitHub's standard contributor graph.
- Add a bounded WebKit notification/unread transport without granting remote
  provider pages native IPC permissions, plus separate macOS account stores.

### Fixed

- Backport the upstream glib string-iterator fix for the GTK3-compatible Linux
  dependency graph. Verify the retained source and resolved dependency, preserve
  the original advisory review, and require strict audits and optimized regression
  coverage.
- Preserve nested provider authentication windows, including form POST data,
  opener callbacks and delayed `about:blank` navigation. Limit simultaneous
  popups and close windows when their service is removed, disabled or pointed
  at a different provider/address.
- Close the full Windows popup when its provider requests `window.close()`,
  preventing an empty native frame from remaining after the page closes.
- Recheck the destination before opening a confirmed browser link, preventing
  internal Facebook authentication pages and session-bound attachments from being
  sent to the system browser.
- Open Synology ChatPlus or Synology Chat from a bare NAS address through the
  DSM package launcher. Existing `/chat/` or custom paths remain supported;
  configured URLs and origin restrictions are preserved.
- Adapt macOS menu, Dock and text-editing behavior from turbogizzmo's forks.

### Changed

- Incorporate dependency updates from PRs #44–49: Tauri CLI 2.12.4, Vite 8.3.5,
  linkedom 0.18.14, Tokio 1.54.1, clipboard-manager/store 2.5.0 and the paired
  CodeQL action update. Node typings remain aligned with supported Node 22/24.
- Replace the yanked async-executor 1.14.0 dependency with compatible 1.14.1.
- Include the fixes and performance work prepared for the unpublished 0.9.1
  candidate below. Preserve upstream fork attribution in NOTICE.

This candidate is unpublished. New platform support still needs native acceptance.
Linux includes a checked source backport for `RUSTSEC-2024-0429`; its native
debug/optimized regression and all target security gates must pass before
distribution. See [platform support](docs/PLATFORMS.md) and the
[release checklist](docs/RELEASE_CHECKLIST.md). No advisory ignore replaces the fix
or its validation.

## 0.9.1 - prerelease candidate

### Fixed

- Clear Discord's unread indicator after the matching DM is read with its newest
  message visible at latest, without requiring another message click. Retain other
  unread DMs, unknown scopes and protection against background or stale evidence.

### Performance

- Reduce repeated provider DOM scans while tracking unread messages. Empty and
  presentation-only mutation batches skip pane discovery, and message-content
  checks run when there is a read candidate to verify. Pending read proofs retain
  their existing checks for navigation, content changes and new arrivals.
- Reuse Discord's active-conversation observation when checking its DM list.
- Update tray labels, tooltip and icon only when their displayed state changes;
  retry failed native updates and preserve live language changes. Repeated
  connection reports no longer resend an unchanged state to local windows.

### Changed

- Refresh Light, Dark and System shell themes with quieter surfaces, clearer
  Settings tabs, consistent keyboard focus and a refined service rail and footer.
  Match app-owned native loading backgrounds to the refreshed palette.
- Simplify hover feedback and respect reduced-motion preferences for save feedback.
- Make the destination hostname and port prominent in external-link confirmation,
  with a separate HTTP/HTTPS transport indicator, the full selectable address and
  a distinct HTTP warning. Cancel remains the default action; the exact retained
  destination still requires one-time approval.

This candidate is unpublished. Automated operation-count tests demonstrate less
redundant work; whole-application CPU/RAM improvements have not been measured.
Native provider, notification, link and signed installer/upgrade acceptance remain
required before publication. See the [release checklist](docs/RELEASE_CHECKLIST.md).

## 0.9.0 - prerelease candidate

### Fixed

- Mirror WhatsApp's own notification counter in the unread indicator, including
  reads on another device. This scope excludes some muted and archived chats;
  loading or unrecognized state retains the previous indicator. Local read-all
  remains independent of server read state.
- Restrict Discord's unread indicator to direct messages and clear only verified
  reads of the matching conversation, preserving other unread DMs and new arrivals.
- Verify Mattermost read state on the supported unlicensed 11.7.2 configuration;
  unsupported or incomplete evidence retains unread and local read-all.
- Keep notification permission checks and explicit grants bound to the selected
  service instance, report failures and preserve saved mute preferences.
- Withdraw the exact Windows toast when its provider closes the notification;
  retire its activation context without marking messages read.
- Handle primary external-link clicks before provider scripts can swallow them,
  while preserving internal navigation and authenticated attachments. Closing or
  cancelling confirmation allows another link to reopen it immediately.
- Apply the shell theme to attachment-window chrome before showing the view.

### Changed

- Show a small service-colored dot with a thin dark outline on notification icons.
- Expose supported all-read actions directly in service menus. Local actions
  acknowledge only the clicked ChatPlus instance; Discord offers its public Inbox
  action with provider confirmation and scoped completion checks.
- Use a themed external-link confirmation with the full selectable destination,
  destination origin, an HTTP warning and a gentle optional chime.
- Add opt-in QA notification logs containing fixed technical outcomes, with no
  message content, contact names, tags or private URLs.
- Create signed release drafts as prereleases, including a plain `v0.9.0` tag.
  An accepted plain-version candidate can be promoted without rebuilding assets.

This unpublished candidate includes the earlier development changes below.
Automated checks do not replace live Windows acceptance: the final candidate
still needs WhatsApp indicator and primary-link checks, applicable provider
routing/download checks, and signed installer/upgrade validation before publication.
See the [release checklist](docs/RELEASE_CHECKLIST.md).

## 0.5.0-beta.6 - development candidate

### Added

- Provider-neutral first-run setup using the shared Services editor, with an
  explicit provider choice, multiple-service setup and Skip for now. Existing
  profiles keep their workspace, and skipped setup opens an empty workspace.
- Compact Services Manager cards and separate add, edit and confirmed removal
  dialogs, with independent drafts for duplicate provider instances.
- Service ordering with drag handles, move controls and keyboard navigation;
  sidebar icons also support holding for two seconds and dragging up or down.
- Per-service notification colors, including RGB/HEX controls and random color
  selection, retained with each service's stable identity.
- A compact status-bar update button showing the updater's resolved target after
  a successful check, with a tooltip and keyboard access to Settings -> Updates.
- Complete German, French, Japanese and Traditional Chinese interfaces alongside
  English, Polish and Spanish, including Settings and native menus.

### Changed

- Replace the update-channel selector with **Include beta updates**, off by default.
  Existing Stable preferences migrate to off; Beta/Pre-release preferences migrate
  to on without resetting services or settings.
- All update checks select from published GitHub Releases using SemVer precedence.
  Beta opt-in considers stable and prerelease versions together; drafts and
  unpublished releases are excluded, and older versions are never offered.
- Refine Settings service controls, update metadata, release-note layout, draft
  feedback and keyboard focus.
- Compact the Settings tabs, controls and fixed footer, align Theme and Language,
  and group startup and window preferences with less vertical space.
- Update the native Windows notification backend to
  `tauri-winrt-notification 0.8.1` and the Settings store to
  `tauri-plugin-store 2.4.5`, retaining the existing direct Windows and WebView2
  bindings. Native acceptance remains pending.

### Fixed

- Keep services saved during first-run setup and reconcile a successful native
  save even when a later window operation reports an error.
- Preserve applied Settings drafts until Save, including removal, ordering, colors
  and explicit per-service notification edits during external settings changes.
- Persist settings through atomic replacement and retain the original profile if
  migration cannot be saved.
- Keep update manifests, Windows installer assets, signatures and installation
  confirmation bound to the selected release and saved beta preference.
- Invalidate cached updates and verified downloads when the beta preference changes;
  delayed events cannot restore a disallowed beta status-bar button.
- Treat repositories without a newer eligible stable release as a successful
  no-update check instead of a missing stable-feed error.
- Serialize Windows startup and queue repeated-launch activation outside WebView
  focus callbacks, retaining requests received before setup completes.

### Security

- Update `rustls` to `0.23.46` for `RUSTSEC-2026-0346`, `RUSTSEC-2026-0347`,
  `RUSTSEC-2026-0348` and `RUSTSEC-2026-0349`, without advisory suppression.
- Update the pinned CodeQL action to v4.38.3.
- Pin release jobs to the triggering commit, validate tag/source identity and
  artifact provenance, and require collected updater signatures to verify against
  the configured public key before upload.

This is an unpublished prerelease candidate, **not release-ready**. Windows
notification acceptance and the final production-build smoke test are incomplete.
GLib 0.18.5 remains under the reviewed Linux-only audit classification, and a signed
beta.6 installation/restart has not been validated. Beta.6 must be published as a
prerelease with valid signed assets before eligible users can receive it. The final
release gates are described in the [release checklist](docs/RELEASE_CHECKLIST.md).

## 0.5.0-beta.4 - development candidate

### Fixed

- Unread stays visible when a selected conversation receives messages while ChatPlus
  is minimized or backgrounded. Restoring/selecting alone does not mark messages read.
- Genuine engagement in the correct latest conversation or main composer clears stale
  unread when the provider supplies reliable read evidence, including Synology services
  without exact notification tags. Other unread conversations/services remain.
- Sidebar, tray and taskbar/title indicators update from the same service state;
  delayed updates cannot restore an old unread dot.
- Distinct consecutive messages remain eligible for Windows notifications even with
  identical previews; repeated processing of one event still produces only one toast.
- Update notes use available space in larger windows. Thanks to Azathoth for reporting
  the update-dialog scrolling issue.

### Added

- Windows attachment download handling through the authenticated provider session,
  including safe names, duplicate filenames and native save/cancel/failure controls.
- Privacy-safe notification transition history in Copy diagnostics for bug reports.

### Changed

- Synology Chat and Discord unread/native notifications have dedicated supported
  integration alongside Synology ChatPlus, with independent provider read/composer rules.
- Compatible dependency/security patches and clearer developer/contributor documentation.

Authenticated provider notifications, native attachment UI, installed session retention,
signed update/restart and actual Windows DPI checks remain pending for this candidate.
See the [Windows acceptance checklist](docs/WINDOWS_ACCEPTANCE.md).
No release tag or publication is implied.

## 0.5.0-beta.3

Changes since 0.5.0-beta.2:

### Added

- Multi-service/provider architecture with typed provider definitions and isolated,
  lazily created service WebViews.
- Compact vertical service rail with distinct provider icons and per-service unread
  presentation; previously activated services stay alive while hidden.
- Native service rail context menu with Open, Rename/Service settings, confirmed
  Remove service and ChatPlus notification controls.
- Provider-specific settings and connection state, including server/workspace URL
  controls and Discord's fixed web-app entry.
- Isolated service profiles for separate accounts; one-time legacy migration
  retains preferences and the original ChatPlus profile path.
- Experimental Synology Chat, Slack, Discord and Mattermost support. Desktop
  unread/native notifications remain disabled for these four providers.

### Fixed

- Service removal persists immediately after confirmation, retains account profiles
  and preserves unrelated Settings drafts; Save/removal overlap is serialized.
- Windows service profile IDs reject case collisions and reserved device names
  without renaming valid existing profiles.
- Pre-release updater selection includes newer stable releases using SemVer
  precedence while retaining channel and signature checks.
- Unread/notification lifecycle uses per-service state, focused-service suppression,
  source-service notification click routing and duplicate-event suppression
  independent of conversation cooldown. Unread remains boolean; title fallback
  and navigation-based resets were removed.
- Service transitions are serialized and desktop restore focuses the active view;
  host window actions use the correct window after child WebViews are added.
- Theme/reaction styling covers dark surfaces, hover, selected and keyboard-focus
  states; Settings has a separate Close action, inline Save feedback and restored
  Save-button keyboard focus. Rail and service-form styling were refined.

Synology ChatPlus remains **Primary / Supported**. Synology Chat, Slack, Discord
and Mattermost remain **Experimental**.

This is a prerelease preparation, not final stable 0.5.0. Native Windows/real-server
acceptance, installed migration/login retention, signed updater install/restart and
fresh screenshots remain outstanding as recorded in
[WINDOWS_ACCEPTANCE.md](docs/WINDOWS_ACCEPTANCE.md). Automated regression coverage
does not establish native acceptance.

## 0.5.0-beta.1 — prepared, not published

First public beta target: Windows x64 NSIS only. Linux and macOS are experimental.
Windows binaries are unsigned; SmartScreen warnings are possible. Camera,
microphone and Synology Meet runtime behavior remain unconfirmed.

The signed updater requires the owner's production key and a successful
beta.1-to-beta.2 install/restart test before production operation is claimed.

### Added

- Structured native menus, zoom/fullscreen actions and a separate About window.
- Automatic Git/build/toolchain metadata and safe clipboard diagnostics.
- Central project links and an optional support entry.
- Signed updater infrastructure with channels, progress and explicit installation;
  disabled until production signing and release configuration are supplied.
- Centered auxiliary windows, shared shell themes and main-only window persistence.
- A debug-only development fixture and release-isolation checks.
- Connection status in About and tray, with native WebView2 transport events.
- Initial 0.1.0 development scaffold using Tauri 2, Rust and vanilla TypeScript.
- Local setup/settings window with HTTP(S) server validation and persistent store.
- Remote ChatPlus webview with origin restrictions and external browser handling.
- Light, Dark and System preferences; bundled document-start EOS dark stylesheet.
- Desktop tray, native Settings menu, window geometry persistence and optional
  minimize/close-to-tray behavior.
- Official Tauri autostart integration and persistent system webview profile.
- Unread adapter interface without private Synology APIs.
- Windows NSIS packaging configuration and Windows/Linux/macOS validation CI.
- Project icon used across application windows, tray, installers, settings and README.
- GPLv3 license, contributor guidance and security policy.

### Changed

- Application version is 0.5.0-beta.1. No release tag is implied.

- Compact desktop preferences, a server-only first-run dialog and a concise
  About window with collapsed technical details and separate license viewing.
  Notification and update preferences have dedicated tabs.
- Consistent independent-project and trademark notices; no Synology application
  files are bundled.
- Project licensing is now GNU GPLv3 (GPL-3.0-only), with local
  license access in About and an acceptance page in the Windows installer.
- README clarifies source availability, independent branding and project support.
- Dependency and secret audits now run on pushes to `main` and on pull requests
  targeting `main`, avoiding expensive runs on every `beta/fixes` push while
  preserving pre-merge protection.

### Fixed

- Successful Save keeps setup/settings open so multiple preferences can be
  adjusted without reopening the window.
- Theme changes no longer reopen the main window and now apply live, improving
  Windows menu bar stability.
- Dark theme gives the ChatPlus header wordmark a readable foreground color.
