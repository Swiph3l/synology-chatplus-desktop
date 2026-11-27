---
name: chatplus-settings-shell
description: Change the local Chat+ Desktop settings, sidebar, Quick Switch, setup flow or shell design system, including focus, localization and responsive behavior.
---

Start at `src/settings/settings.ts` for the Settings form and `src/ui/services.ts`
for the main rail. Both operate on the local shell. Provider documents are
separate native children. For rail geometry, preserve the measured service cell
in `src/ui/service-viewport.ts` and the existing native bounds calculation.

- **Settings.** Reuse the current draft and Save path for profile and service
  preferences. Mirror new persisted fields in native defaults, TypeScript,
  draft comparison, concurrent edit reconciliation and configuration backups.
  Keep immediate Notification Center actions on their dedicated native commands.
  See the [settings architecture](../../../docs/ARCHITECTURE.md#settings).
- **Navigation.** Pair each section in `src/settings/navigation.ts` with its
  mounted panel. Keep keyboard tabs, the compact picker, search results and
  native section requests on the same selection path. A result inside a
  disclosure needs to reveal the control and restore focus.
- **Appearance.** Reuse shell tokens, provider icons and the nine translation
  catalogs. Check the narrowest layout, long labels, keyboard focus, light,
  dark, Retro and reduced motion. See the [shell design rules](../../../docs/THEMING.md#local-shell-design-system).
- **Performance.** Show the native capability and effective state alongside
  editable preferences. Use the existing resource sampler on panel entry or
  explicit refresh. Discard a late reply after hiding the panel. See the
  [runtime and platform matrix](../../../docs/PERFORMANCE.md#runtime-policy).

Run the relevant component regressions, then type-check and build the bundled
shell for visual verification.

```sh
node --test tests/settings.test.mjs tests/service-settings.test.mjs tests/sidebar.test.mjs tests/theme.test.mjs
npm run format:check
npm run build
```

The DOM harness supplies focus, scroll and dialog shims. Exercise native
focus return and service geometry in the actual desktop build when changing
those interactions. [Windows acceptance](../../../docs/WINDOWS_ACCEPTANCE.md)
