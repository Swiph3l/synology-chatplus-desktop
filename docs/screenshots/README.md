# Screenshots

## Version 1.3.1

These screenshots come from the English Windows development build running
WebView2 with an isolated profile. The shell, account switcher and settings
are the application UI. The signed-out test profile contains fictional services.

- [Quick Switch](desktop-131-quick-switch.png) shows two Synology ChatPlus
  profiles in separate workspaces. A local page supplies the example conversation,
  trail illustration and fictional participants. Another local page supplies
  the unread activity for Studio NAS. No provider account was used.
- [Add service](desktop-131-add-service.png) shows the provider picker in Light.
- [Changelog](desktop-131-changelog.png) shows the bundled release notes in Dark.

## Version 1.0.4

These older captures use isolated profiles with synthetic services.
Windows uses WebView2. Ubuntu uses WebKitGTK.

- [Windows workspace](desktop-104-workspace.png) includes the native window and
  service rail. The conversation is a local HTML fixture with fictional messages.
- [Windows onboarding](desktop-104-onboarding.png) shows the two supported
  Synology services and the experimental integrations.
- Windows Settings in [Light](desktop-104-settings-light.png),
  [Dark](desktop-104-settings-dark.png) and [Retro](desktop-104-settings-retro.png).
- The [Light](desktop-104-unread-light.png), [Dark](desktop-104-unread-dark.png)
  and [Retro](desktop-104-unread-retro.png) conversation lists are details from
  native Windows screenshots at 100% scaling, captured with fictional contacts
  and channels.
- [Resource usage](desktop-104-resources.png) and [report preview](desktop-104-report.png)
  show the native Windows sample and a user-reviewed Markdown draft.
- [Linux Settings](desktop-104-linux-settings.png) and [resource usage](desktop-104-linux-resources.png)
  show the Ubuntu 24.04 native build. WebKit process metrics are unavailable there.

## Existing assets

The setup, services and service-rail images were captured on 1 October 2026.
They describe an older interface; review the current application before using
them in release material.

| Assets                                                                                  | Scope                                                              |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `setup.png`, `services.png`                                                             | First-run and service settings with synthetic configuration        |
| `service-rail.png`, `service-rail-minimum.png`                                          | Multiple service instances and a 900 × 600 client window           |
| `service-rail-125-render.png`, `service-rail-150-render.png`                            | Emulated WebView2 rendering scale; not native monitor-DPI tests    |
| `service-rail-unread.png`, `service-rail-focus.png`, `service-rail-inactive-unread.png` | Synthetic unread and keyboard-focus states                         |
| `settings.png`, `notifications.png`, `updates.png`, `about.png`                         | Historical settings/dialog appearance; version text is not current |

## Capturing replacements

Use the candidate native build and a dedicated synthetic profile. Show public
example URLs, no account identifiers, provider messages, QR codes or private hosts.
Inspect every image before committing it. Record enough source/version context
to identify what the image illustrates, and distinguish rendered-scale emulation
from actual Windows DPI changes.

Keep temporary captures and test logs outside the checkout. Commit only the
sanitized assets referenced by documentation or release material. Follow
[Windows acceptance](../WINDOWS_ACCEPTANCE.md) for behavioral testing.
