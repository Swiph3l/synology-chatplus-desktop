# Theming

The local shell follows the saved Dark, Light, System or Retro preference. Provider theme
injection is an explicit registry capability. Synology ChatPlus receives the
Dark and Retro palettes and unread-row styling in all three themes.
Synology Chat, Discord, WhatsApp, Messenger, Slack and
Mattermost retain their own appearance. Their unread adapters are separate bundles.

## Local shell design system

`src/ui/shell.css` defines shared surface, subtle-surface, hover, selection and
keyboard-focus colors for Light, Dark and System modes. Settings, the service
rail, footer and external-link confirmation use these tokens. Keep selected state
and keyboard focus visible independently, and honor reduced-motion preferences
for save feedback. Prefer solid color changes over filter effects or animated
card shadows for ordinary hover feedback.

The bundled stylesheet sets the base type to Segoe UI or the platform system
font at 13 px. Use the existing 4, 8, 12, 16 and 24 px spacing tokens, the
32 px control height, 5 px control radius and 2 px focus width for new shell
controls. `--canvas` and `--sidebar` distinguish the navigation and content
areas. `--selection` marks the active choice. Keep unread dots or counts distinct
from the focus outline and expose their meaning through accessible names.
Use the existing provider icons in the rail, catalog and service policy list.
Use `--field-border` for field boundaries and `--muted` for placeholders.
Check both Light and Dark against the adjacent surface. Retro keeps its
inset controls and dedicated placeholder color.

A confirmed update or a verified download ready to install highlights the
footer’s version button. Light and Retro use green (`#087443`) with white
text. Dark uses mint green (`#66db9a`) with dark text. The 30 px footer
keeps its normal surface and the provider retains its full conversation area.

Settings keeps section navigation and the Save footer outside the scrollable
content. At widths up to 570 CSS pixels the same sections use a select next to
search. Use fieldsets and legends to group related preferences and details for
advanced options. Keyboard activation of a search result opens its panel and
any enclosing disclosure. Check long translated names at the narrowest size.

The motion token defaults to 110 ms. The operating system's reduced-motion
preference and the local reduced-motion setting set its duration to zero. Eco
also enables reduced shell motion. State changes should remain clear with the
transition disabled.

Native app-owned loading canvases should match the shell palette. Provider
WebViews retain their separate opt-in appearance and pre-document colors; do not
apply local shell tokens to remote provider content or authenticated attachments.

## Retro appearance and sound

Select **Retro (Windows 95/98)** in Settings > Appearance or the native
theme menu. Existing profiles keep their saved preference; new profiles still use
System. Retro uses a light gray canvas, square controls, raised/inset borders,
navy headings and dotted keyboard focus, regardless of the operating-system theme.
The layout, controls and provider icons retain their existing behavior.

`src/ui/retro.css` styles the local shell. `src/theme/retro.css` separately scopes
the opted-in Synology ChatPlus treatment to the Retro root and EOS containers.
Other providers retain their own interface. The existing singleton stylesheet
contains the scoped palettes and unread-row rules. Switching to Light restores
the provider's base palette and applies the light unread accents in its sidebar.

Unread styling follows the provider's channel and conversation rows. Selecting
or hovering over an unread row keeps its marker visible while the provider
reports it as unread. A channel badge can include replies as well as mentions,
so the badge alone does not change the row's priority. In the local service
rail, the selected edge and keyboard focus are independent of the unread marker.
Turning off notifications for a service gives its unread dot a hollow center.

Retro includes an original synthesized chime, generated reproducibly by
`node scripts/generate-retro-sound.mjs`. It contains no Windows audio samples.
Appearance offers an explicit preview on each platform, disabled when notification
sounds are muted. On Windows, existing local link confirmations select this cue
in Retro and retain their usual cue in other themes. Automated notification audio
continues through the native operating-system notification service, preserving its
mute and Do Not Disturb behavior.

## Theme lifecycle

1. Native session creation sets the opt-in child WebView background before
   navigation: `#0f1115` for resolved Dark, white for resolved Light and `#c0c0c0`
   for Retro. Window theme
   changes update the same native surfaces.
2. A document-start initialization script supplies the saved preference and bundled
   CSS. If the document root does not exist yet, the bootstrap observes its creation.
3. `bootstrap.ts` creates or reuses `style#chatplus-desktop-theme`, attached directly
   to the document root rather than the provider-owned head/body. Ordinary message,
   thread, composer and loading-node replacement inherits its rules immediately.
4. The singleton `window.__chatplusThemeBootstrap` prevents duplicate styles,
   observers and media listeners. `window.__chatplusSetTheme` changes the saved
   preference without replacing the stylesheet.
5. Narrow observers repair document/root replacement, the resolved theme attribute,
   style removal, disabled/media attributes and stylesheet text changes. Provider
   subtree mutations do not require a whole-document rescan or reinjection.

System resolves through `prefers-color-scheme: dark`; explicit Dark, Light and Retro ignore
system changes. The resolved value is stored in `data-chatplus-theme` on the root.
Every provider color override must remain below its `dark` or `retro`
`data-chatplus-theme` root.
Light and System-resolved Light leave the provider's original palette available.

## Surfaces and animations

Cover provider containers and their transient loading, editing, menu and reaction
surfaces with scoped selectors. Avoid blanket color replacement on images,
attachments or arbitrary message content. A selector should match recreated nodes
as soon as they are inserted, rather than depend on a later mutation callback.

The provider's `jumphighlight` animation uses `--eos-bg-fill-theme-light` before
fading to transparent. Its pale default conflicts with the dark-mode foreground. The dark
stylesheet supplies the actual EOS base, hover, active and foreground tokens:

| Token                              | Dark value |
| ---------------------------------- | ---------- |
| `--eos-bg-fill-theme-light`        | `#20344f`  |
| `--eos-bg-fill-theme-light-hover`  | `#243b57`  |
| `--eos-bg-fill-theme-light-active` | `#294260`  |
| `--eos-fg-on-fill-theme-light`     | `#a8cdff`  |

Keep the provider's animation timing and transparent fade target. Overriding the
tokens lets new and recreated rows use the corrected contrast immediately.
Controlled surfaces exclude background-color transitions while retaining supported
movement, opacity and foreground transitions.

Selected poll options use the EOS info palette. In Dark and System with a dark
OS preference, the light info fills reuse the blue values above. This also keeps
vote counts and other EOS info text legible. Leave the provider's check marks,
radio buttons, progress bars and voting behavior intact.

The EOS field backgrounds, status fills and text colors also apply to code
spans, filter tags and alerts. Check both the status color and ordinary text
on each tinted background. The provider defines some Vue variables directly
on menus, pickers, notification panels and timeline headers. Override these
at the component under the dark EOS root. Changing the global white palette
would also affect swatches and artwork.

Keep ID selectors separate from class lists in `:is()` for form controls.
An ID raises the specificity of every alternative and can hide focus and
error borders. A focused invalid field needs a separate focus outline.
In calendars, use a muted foreground for adjacent months. Dimming the entire
cell also reduces the contrast of the selected date and border.

Theme code must not acknowledge unread, dispatch notifications, intercept clicks,
rewrite link targets or navigate provider pages. Those operations belong to their
native/provider controllers. See [links and downloads](LINKS_AND_DOWNLOADS.md).

## Extending and validating

- Inspect the provider's actual CSS and semantic containers before adding rules.
  Scope new selectors to the opted-in provider and the matching resolved theme root.
- Preserve the singleton style object through head/root replacement and repeated
  bootstrap evaluation. Limit observers to the surfaces that need repair.
- Exercise incoming messages, conversation switches, threads, history loading,
  composer focus, editing and reactions/menus in Dark, Light, System and Retro modes.
- Check single and multiple choice polls before and after selection. Verify the
  answer text, vote count, selection border and keyboard focus at narrow widths.
- Test open and selected menu items, advanced search suggestions, invalid form
  fields, calendar dates, alerts and notification titles with the provider CSS
  loaded after the theme. Aim for 4.5:1 for normal text and 3:1 for control
  boundaries. Check the local search placeholders and field borders separately.
- Check disabled radio controls in table cells where the label is hidden.
  Exercise warning and success fills in the default, hover and active states.
- Run `node --test tests/theme.test.mjs tests/shell-contrast.test.mjs tests/theme-contrast-edge.test.mjs`.
  The Edge test uses a temporary profile and synthetic component styles.
  It skips when Edge is unavailable. Recheck the provider UI separately.
- Keep structural coverage for style continuity, selector matching, animation
  contrast, root repair, mode restoration and unmodified link events. Structural
  tests cannot establish that no native Windows frame flashes; visual checks belong
  in [Windows acceptance](WINDOWS_ACCEPTANCE.md).

Source: [`bootstrap.ts`](../src/theme/bootstrap.ts),
[`dark.css`](../src/theme/dark.css),
[`services.rs`](../src-tauri/src/services.rs),
[`window.rs`](../src-tauri/src/window.rs) and
[`build-theme.mjs`](../scripts/build-theme.mjs). Relevant tests are
[`theme.test.mjs`](../tests/theme.test.mjs) and
[`provider-bootstrap.test.mjs`](../tests/provider-bootstrap.test.mjs).
