# Chat+ Desktop

<img src="src-tauri/icons/64x64.png" alt="Chat+ Desktop app icon" width="64" />

Chat+ Desktop is an unofficial messaging client for Synology ChatPlus and Synology
Chat on Windows, macOS and Linux. Its Rust and Tauri desktop app keeps separate
accounts signed in, delivers native notifications and offers Light, Dark and Retro
themes. Discord, WhatsApp, Messenger, Mattermost and Slack integrations are
experimental. Chat+ Desktop is licensed under GPL-3.0-only and is independent of
Synology, Meta and Discord.
[Project website](https://chatplus.bir.gg/).

[![Latest stable release](https://img.shields.io/github/v/release/Swiph3l/synology-chatplus-desktop)](https://github.com/Swiph3l/synology-chatplus-desktop/releases/latest)
[![Windows x64](https://img.shields.io/badge/Windows-x64-0078D4)](https://github.com/Swiph3l/synology-chatplus-desktop/releases)
[![GPLv3](https://img.shields.io/badge/license-GPLv3-blue)](LICENSE)
[![CI](https://github.com/Swiph3l/synology-chatplus-desktop/actions/workflows/ci.yml/badge.svg)](https://github.com/Swiph3l/synology-chatplus-desktop/actions/workflows/ci.yml)
[![Security checks](https://github.com/Swiph3l/synology-chatplus-desktop/actions/workflows/security.yml/badge.svg)](https://github.com/Swiph3l/synology-chatplus-desktop/security)
[![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8DB)](https://v2.tauri.app/)

**[Download the latest stable release](https://github.com/Swiph3l/synology-chatplus-desktop/releases/latest).**

## Why Chat+ Desktop?

- Keep Synology ChatPlus or Synology Chat close at hand with a convenient desktop app.
- Switch between multiple communication services and separate account profiles.
- See unread indicators and native notifications while working in other applications.
- Keep the app in the system tray and choose your theme, language and update preferences.

## A look at Chat+ 1.0.4

![Two services in a Chat+ window on Windows, with an example conversation about the desktop icons](docs/screenshots/desktop-104-workspace.png)

The Windows development build above uses a local conversation fixture with fictional
messages. The service rail, window and menus come from the running application.

### Light, Dark and Retro

| Light                                                                                                                                                                           | Dark                                                                                                                                                               | Retro (Windows 95/98)                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [![Light conversation list with pale blue unread rows and short blue underlines](docs/screenshots/desktop-104-unread-light.png)](docs/screenshots/desktop-104-unread-light.png) | [![Dark conversation list with slate unread rows and pale underlines](docs/screenshots/desktop-104-unread-dark.png)](docs/screenshots/desktop-104-unread-dark.png) | [![Retro conversation list with brass unread underlines and a navy selection](docs/screenshots/desktop-104-unread-retro.png)](docs/screenshots/desktop-104-unread-retro.png) |

Choose a theme in **Settings → General → Appearance**. In these Windows views of
Synology ChatPlus, a short underline marks unread conversations and channels.

| Choose your first service on Windows                                                                                            | Inspect resource usage on Linux                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [![English first-run service picker](docs/screenshots/desktop-104-onboarding.png)](docs/screenshots/desktop-104-onboarding.png) | [![Native Settings with an expanded resource sample on Ubuntu](docs/screenshots/desktop-104-linux-resources.png)](docs/screenshots/desktop-104-linux-resources.png) |

Settings can display an on-demand resource sample and prepare a local problem
report. Read the preview before saving the Markdown file. Opening GitHub Issues
leaves the choice of what to share with you.
[More screenshots and capture details](docs/screenshots/README.md).

## Supported services

The table describes the `1.1.0-alpha.4` source candidate. See the [provider compatibility matrix](docs/PROVIDER_COMPATIBILITY.md) for runtime-specific test results and [Using services in Chat+ Desktop 1.1](docs/PROVIDER_INTEGRATION_UPGRADE.md) for setup.

| Service           | Status                                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Synology ChatPlus | Supported / primary; dedicated theme, unread and notification integration                                                                  |
| Synology Chat     | Supported, with dedicated unread and notification integration                                                                              |
| Discord           | Dedicated unread/notification integration; Experimental service UI                                                                         |
| WhatsApp          | Experimental. Shows the official notification-attention count when the linked chat list can verify it.                                     |
| Messenger         | Experimental. Shows a binary indicator for eligible unread thread markers and notification arrivals.                                       |
| Mattermost        | Experimental. Recognizes channel, thread and team activity and supports marking the selected unread channel as read.                       |
| Spotify           | Experimental. Opens the official Web Player inside Chat+. The optional Mini Player follows the embedded player or a bound desktop session. |
| TikTok            | Experimental, opt-in. Opens Messages or the full site on selection. Hidden-video pause is optional.                                        |
| Slack             | Experimental web client with sidebar activity, client notifications and a browser fallback                                                 |

Discord has a dedicated notification adapter and remains experimental. Provider login/SSO, calls
and other features depend on each web app and its policies.
[Provider details](docs/PROVIDERS.md) explain capability boundaries; no Slack/Discord
desktop-client parity is claimed.

WhatsApp Web integration is experimental. It uses the official Web login and an
isolated profile for each account. Unread totals and mark-read actions remain
unavailable. Chat+ is independent of WhatsApp
and Meta; [WhatsApp integration](docs/PROVIDERS.md#whatsapp) describes the current
capabilities and limitations.

An optional **Retro (Windows 95/98)** theme adds classic desktop controls to the
shell and Synology ChatPlus. Its original chime can be previewed in Appearance
settings and accompanies Windows link confirmations when sounds are enabled.

Messenger uses the official Facebook messages page and its Facebook login flow.
Read actions and DOM unread totals are unavailable.
See [Messenger integration](docs/PROVIDERS.md#messenger); this is an independent
client with no Meta affiliation.

## Features

- Multiple chat services in one app, with persistent per-service sessions.
- Native notifications with Full, Sender/chat or Generic previews and sound.
- Per-service unread dots and shared tray/title unread presentation, plus Windows
  taskbar indicators.
- Service-specific desktop notification mute and tray restore/hide controls.
- Automatic update checks (optional), signed updates and an **Include beta updates** preference.
- On Windows, PDF and ordinary attachment downloads through the provider's WebView2 session,
  with an explicit Save As dialog, visible destination and safe duplicate filenames.
- External web links show their destination in a confirmation before opening the
  default browser.
- Light, Dark, Retro and System themes; English, Polish, Spanish, German, French,
  Japanese, Traditional Chinese, Brazilian Portuguese and Italian interface.
- Native menus, zoom/fullscreen, saved window geometry and optional start at login.

Windows x64 remains the established target. Native build and release preparation
covers macOS 14+ on Apple Silicon
and Intel, and Linux x64. The 1.0.6 Linux candidate is built on Ubuntu 22.04.
The published 1.0.5 AppImage requires a newer glibc and exits on Ubuntu 22.04.
These platforms require
native acceptance before their support is promoted. Linux uses a verified source
backport of the upstream glib iterator fix; its native debug/optimized regression
and every target's security gate must pass before distribution. See
[platform status and limitations](docs/PLATFORMS.md).

## Download

The [latest stable release](https://github.com/Swiph3l/synology-chatplus-desktop/releases/latest)
lists direct installer downloads for each system.

| System    | Architecture          | Installer                 |
| --------- | --------------------- | ------------------------- |
| Windows   | x64                   | Setup (.exe)              |
| macOS 14+ | Apple Silicon (arm64) | Disk image (.dmg)         |
| macOS 14+ | Intel (x64)           | Disk image (.dmg)         |
| Linux     | x64                   | AppImage or Debian (.deb) |

Windows x64 is the established target. macOS and Linux remain candidate platforms;
read the [platform requirements and limitations](docs/PLATFORMS.md) before installing.

On macOS 15.8.2, Gatekeeper rejected both 1.0.4 downloads. The Apple Silicon
app also failed strict bundle-signature verification. Both builds opened and
retained settings in the installer tests. See the [macOS test results](https://github.com/Swiph3l/synology-chatplus-desktop/actions/runs/44574489339).

Already installed? Open **Settings > Updates** to check for an update.
For older installers and release notes, see [all releases](https://github.com/Swiph3l/synology-chatplus-desktop/releases).

Stable releases are intended for regular use; beta and pre-release builds include changes for testing. Enable
**Include beta updates** in Settings to consider both stable and beta releases;
leave it off for stable releases only. Installation/restart requires confirmation.
Development work described here may be newer than the latest published release.

Updater signatures verify updates separately from Windows Authenticode. Unsigned
Windows builds may display a SmartScreen prompt. See [update details](docs/UPDATER.md).

## Installation

1. Download the package for your system from the table above.
   See [platform installation](docs/PLATFORMS.md) for runtime requirements.
2. On Windows, run the setup; it can install the required Microsoft WebView2 runtime.
   On macOS, open the DMG and drag the app into Applications.
   On Linux, install the DEB or make the AppImage executable and launch it.
3. Enter your Synology ChatPlus/Synology Chat server URL, for example
   `https://nas.example.com`, and sign in through the provider's own interface.
   A bare NAS address uses Synology's Chat launcher. Existing `/chat/`, `/chatplus/`
   or custom reverse-proxy paths are preserved; a dedicated chat hostname can use `/`.
4. Use **Settings > Services** to add other services or separate accounts. Enable global
   Desktop notifications and the desired service preference, then Save.

Provider notification preferences and operating-system permissions also apply. Settings Save
keeps the window open with inline confirmation; Close is separate. Sessions are
managed locally by the platform WebView. Finish drafts/calls before changing a service URL/provider.

## Privacy

Chat+ Desktop adds no advertising and does not monetize conversation content.
Providers load from their own services; the shell does not collect sign-in passwords.
The platform WebView handles local cookies/session profiles, with separate stores
for added services. macOS isolation requires macOS 14 or later. Removing a service
retains its local session store.

Optional update checks contact GitHub for release metadata/packages. Notification
previews use the provider's supplied content according to your preference. Diagnostics
omit message content, credentials, cookies/tokens and private URLs. Your provider's
own privacy policy still applies. See [security reporting](SECURITY.md).

Spotify opens the official Web Player in its own Chat+ service profile. Playback depends on the system WebView and Spotify authorization. An explicit browser or desktop-app fallback uses that application's account.
Desktop controls require explicit binding to one Chat+ service. Now-playing metadata stays in memory.
TikTok uses a separate Chat+ WebView profile per configured instance.

The project's [GitHub Security page](https://github.com/Swiph3l/synology-chatplus-desktop/security)
lists its security policy and published advisories.

## Contributing

Start with the [development guide](docs/DEVELOPMENT.md) and
[CONTRIBUTING.md](CONTRIBUTING.md). Contributions to bug fixes, provider integration,
translations, accessibility, documentation and native platform testing are welcome.

See [Contributors on GitHub](https://github.com/Swiph3l/synology-chatplus-desktop/graphs/contributors)
for project activity, and [community forks](https://github.com/Swiph3l/synology-chatplus-desktop/forks)
to explore related work.

See also [architecture](docs/ARCHITECTURE.md), [notifications](docs/NOTIFICATIONS.md),
[provider integration](docs/PROVIDERS.md) and [testing](docs/TESTING.md).

## Reporting bugs

[Open a GitHub issue](https://github.com/Swiph3l/synology-chatplus-desktop/issues/new/choose)
with app, operating-system and WebView versions, provider version and safe reproduction steps.
For unread issues, describe foreground/background/minimized state, selected service,
restore versus actual conversation input/reply, and sidebar/tray/toast results.
About > **Copy diagnostics** supplies bounded privacy-safe transition information.
Do not include private messages, credentials/tokens, server/attachment URLs or profiles.

## License

GNU GPLv3 (GPL-3.0-only). See [LICENSE](LICENSE), [NOTICE](NOTICE) and
[licensing notes](docs/LICENSING.md). See the [branding sources and icon exports](assets/branding/README.md). Dependencies retain their own licenses.

## Disclaimer

Chat+ Desktop is an independent community project maintained by **Swiph3l**. It
is not affiliated with or endorsed by Synology or other supported providers. Product
names and trademarks identify compatibility and belong to their respective owners.
No proprietary Synology server application bundles are redistributed.
