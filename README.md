# Chat+ Desktop

**An open-source, multi-account desktop client for Synology ChatPlus and Synology Chat.**
Keep your work and personal chats in one window on Windows, macOS or Linux.
Sign in to two Synology NAS servers at once. Experimental integrations let you
add Discord, WhatsApp, Messenger, Mattermost or Slack alongside them.

**[Download Chat+ Desktop](https://github.com/Swiph3l/synology-chatplus-desktop/releases/latest)** · [Installation](#installation) · [Supported services](#supported-services) · [Changelog](CHANGELOG.md) · [Website](https://chatplus.bir.gg/)

[![Latest stable release](https://img.shields.io/github/v/release/Swiph3l/synology-chatplus-desktop)](https://github.com/Swiph3l/synology-chatplus-desktop/releases/latest)
[![CI](https://github.com/Swiph3l/synology-chatplus-desktop/actions/workflows/ci.yml/badge.svg)](https://github.com/Swiph3l/synology-chatplus-desktop/actions/workflows/ci.yml)
[![Security checks](https://github.com/Swiph3l/synology-chatplus-desktop/actions/workflows/security.yml/badge.svg)](https://github.com/Swiph3l/synology-chatplus-desktop/security)
[![GPLv3](https://img.shields.io/badge/license-GPLv3-blue)](LICENSE)

![Chat+ Desktop on Windows with Quick Switch open, an unread dot on Studio NAS and a separate Weekend club conversation](docs/screenshots/desktop-131-quick-switch.png)

_Quick Switch in Chat+ Desktop 1.3.1 for Windows. The conversation and accounts are fictional._

## Why Chat+ Desktop?

Looking for an **alternative to Ferdium, Rambox or Franz** that works with
your Synology NAS? Chat+ is an unofficial multi-messenger with dedicated
unread indicators for Synology ChatPlus and Synology Chat. It uses Rust,
Tauri and your operating system's web engine to give each account its own
session.

- **Switch accounts without signing out.** Group services into workspaces. Press
  **Ctrl+K** on Windows or Linux, or **Cmd+K** on macOS, to find an account or
  jump to the next unread service.
- **See which account needs attention.** In Synology ChatPlus, the dot covers
  both **Chats** and **Teams**. In the example above, Studio NAS has unread
  activity while Weekend club is open.
- **Choose what appears on screen.** Show the full notification, just the sender
  or chat, or a generic alert. Mute one service while keeping the others active.

## Supported services

| Service           | Support              | What to expect                                                                                             |
| ----------------- | -------------------- | ---------------------------------------------------------------------------------------------------------- |
| Synology ChatPlus | Supported            | Separate NAS profiles, native notifications, unread indicators and dedicated Light, Dark and Retro themes. |
| Synology Chat     | Supported            | Multiple accounts, native notifications and unread indicators.                                             |
| Discord           | Experimental         | Direct message indicators and optional server activity.                                                    |
| WhatsApp Web      | Experimental         | The notification count from the linked chat list when available.                                           |
| Messenger         | Experimental         | An unread dot for eligible Facebook Messages threads or incoming notifications.                            |
| Mattermost        | Experimental         | Channel, thread and team activity. Mark the current channel as read.                                       |
| Slack             | Experimental         | Sidebar activity, notifications and a browser fallback.                                                    |
| Custom web apps   | Experimental         | Add an HTTPS site in its own profile. The site handles read status.                                        |
| Spotify           | Experimental         | Web Player and an optional Mini Player.                                                                    |
| TikTok            | Experimental, opt-in | Messages or the full site. Videos pause by default when you switch away.                                   |

Each provider controls sign-in, calls and media playback. WhatsApp and Messenger
use their official web sign-ins. Open the service to mark messages as read.
See the [setup guide](docs/PROVIDER_INTEGRATION_UPGRADE.md),
[provider details](docs/PROVIDERS.md) and [compatibility tests](docs/PROVIDER_COMPATIBILITY.md).

| Add a service                                                                                                                                                                               | Read what's new                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [![Light theme service picker with Synology ChatPlus, Synology Chat and experimental services](docs/screenshots/desktop-131-add-service.png)](docs/screenshots/desktop-131-add-service.png) | [![Dark theme changelog showing Synology ChatPlus unread fixes in version 1.3.1](docs/screenshots/desktop-131-changelog.png)](docs/screenshots/desktop-131-changelog.png) |

[More screenshots and capture details](docs/screenshots/README.md)

## Features

- Native notifications, Notification Center, unread dots in the sidebar, title
  and system tray, and a Windows taskbar indicator.
- Optional startup at login, saved window size and position, zoom and full screen.
- Light, Dark, Retro (Windows 95/98) and System themes in **Settings → Appearance**.
- English, Polish, Spanish, German, French, Japanese, Traditional Chinese,
  Brazilian Portuguese and Italian menus and settings.
- A confirmation showing the destination of external links. On Windows, save
  attachments and PDFs through the signed-in WebView2 session.
- Optional update checks, signed updates and a choice of stable or beta releases.
- On-demand resource usage and a local problem report you can review before sharing.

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

1. Download the package for your system from the [latest stable release](https://github.com/Swiph3l/synology-chatplus-desktop/releases/latest).
   See [platform installation](docs/PLATFORMS.md) for runtime requirements.
2. On Windows, run the installer. It can install the required Microsoft WebView2 runtime.
   On macOS, open the DMG and drag the app into Applications.
   On Linux, install the DEB or make the AppImage executable and launch it.
3. Choose a service. For Synology ChatPlus or Synology Chat, enter your server URL, for example
   `https://nas.example.com`, and sign in through the provider's own interface.
   A bare NAS address uses Synology's Chat launcher. Existing `/chat/`, `/chatplus/`
   or custom reverse-proxy paths are preserved. A dedicated chat hostname can use `/`.
4. Open **Settings → Services → Add service** to add a second account. Give it a
   distinct name and choose **Save**. To receive alerts, enable desktop
   notifications in **Settings → Notifications** and for the individual service.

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
