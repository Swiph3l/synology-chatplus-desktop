# Links and downloads

Provider navigation, external browser links and attachment transfers have separate
policies. Provider authentication and blob state stay in the originating browser
profile. Downloads are never reissued through a desktop HTTP client with extracted
cookies, and completed files are never opened automatically.

## Navigation and external confirmation

| Destination                                                 | Handling                                                                                             |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Allowed provider document                                   | Keep the configured provider's navigation policy.                                                    |
| Exact configured-origin blob                                | Allow the browser attachment path; reject opaque, foreign-origin or credential-bearing blob targets. |
| Allowed provider, attachment or initial `about:blank` popup | Create a related popup using the opener's environment/profile.                                       |
| Other credential-free HTTP(S) URL                           | Cancel embedded navigation and request local confirmation if external links are enabled.             |
| Other scheme or URL credentials                             | Reject the provider link; never pass it to the operating-system opener.                              |

On Windows, a document-start capture handler forwards a trusted, unmodified
primary click on an external anchor directly to the native confirmation path.
This runs before provider handlers that may cancel or defer browser navigation.
It does not intercept downloads, editable or disabled links, provider routes,
Slack workspace navigation or authenticated Discord attachments. Modified clicks
and ordinary navigation retain the native navigation/popup fallback. The bridge
is separate from provider theming and checks the exact live document, configured
service and WebView registration before requesting a prompt.

When a TikTok anchor points to the exact Google OAuth endpoint, the bridge
shows the same local sign-in guidance as a popup request. It discards the
destination without creating a confirmation or opening a browser. The existing
Apple and Facebook sign-in routes stay in the account's WebView.

The bundled `external-link` window uses the saved shell theme and language. It displays
the complete serialized ASCII URI as selectable, read-only text, the destination
origin and an additional warning for HTTP. The hostname and explicit port appear
above the full address, beside an HTTP/HTTPS transport marker; the marker does not
claim the destination is safe. Internationalized hostnames use punycode
and percent escapes remain intact. Do not decode or reconstruct signed query
strings. Full destinations may contain sensitive values and must not be logged or
placed in the local page's query string.

**Copy link** copies the retained address, including its query and fragment,
without approving the request. If the WebView denies clipboard access, the
prompt selects the address for manual copying. Cancel still closes the prompt.

Rust retains the exact URL, originating service/view and a fresh one-time request
ID. The frontend receives only the display payload and returns the request ID plus
an approval or cancellation; it cannot choose a replacement URL. The prompt's IPC
commands accept only the bundled local `external-link` view, and provider pages gain
no native permissions.

Creation is queued after the WebView callback returns. The owned window stays hidden
until its controls and safe default focus are ready, then disables its parent while
leaving the event loop responsive. Cancel is the default; closing or Escape never
opens a browser. An optional gentle chime plays once after display and respects the
saved notification-sound mute preference, without a stock warning-sound fallback.

Retire the completed request's exact window without sending another close request.
A fresh click may wait for native destruction and label removal before creating
its own prompt. Late close/destruction callbacks must affect only the matching
request; they must never cancel or approve the successor's destination.

Open requires the active, visible prompt. Recheck the external-link preference,
enabled service identity and original source document before opening the retained
destination. A changed source document, hidden parent, stale response or bounded
timeout cancels the request and restores the parent. Consume approval once; never
cache it for another click. Failures are reported in the local shell. Confirmation
does not scan or guarantee the safety of the destination.

## Related popups and attachments

A popup must preserve the opener's WebView2 environment and isolated profile.
Replacing the main provider view or opening a fresh profile breaks opener,
authentication and blob semantics. Validate every later navigation against the
captured service configuration; remote popup pages receive no Tauri capabilities.
Nested allowed windows follow the same related-window creation path as the first
popup. The browser retains the original request, including a form's POST body,
the immediate `window.opener`, its callbacks and later navigation from
`about:blank`. Replacing the request with `navigate()` loses those semantics.
Unrelated external targets still require confirmation.

At most eight related popups may remain open across the application. Close an
existing popup before retrying a request at the limit; closing a popup frees its
slot. Removing or disabling a service, or changing its provider/address, closes
its existing popups, while other services' windows stay open. Renaming a service
keeps its windows. Every navigation and new-window request also rechecks the
captured service identity.

On Windows, a provider's `window.close()` also destroys the popup's native frame.
Closing only the embedded WebView leaves an empty window and occupies a popup
slot. This handling applies to related popups, preserving the main application.

Attachment windows use the shell theme for their native frame and default loading
canvas, with a localized title and no inherited desktop menu. Configure these
surfaces before showing the initial blank view, while preserving the opener's
explicit size/position. Live appearance updates target only app-owned chrome and
the default background; do not inject theme CSS into remote attachments or PDF
documents.

Discord attachment exceptions are limited to credential-free HTTPS on port 443 at
`cdn.discordapp.com` or `media.discordapp.net`, under a populated
`/attachments/<channel>/<attachment>/<filename>` path. Do not classify arbitrary CDN
URLs by extension. A trusted click in Discord on a CDN attachment targeting the
current document temporarily targets a related window. This includes an explicit
or inherited target matching the current window's name and a cross-origin
`<a download>`, which the browser can treat as navigation. Match the current
window before checking child frames, even if a frame uses the same name.
Names such as `_chat` are literal. Other windows and embedded frames keep
their normal routing. The original signed URL stays on the anchor and Discord can
still cancel the click or show its file warning. The server response controls
whether the engine offers a download or displays an inline preview.

Alpha.3 enabled the opener plugin's global click handler. It cancelled
`target="_blank"` clicks and attempted a plugin command from remote pages.
Provider pages lack that permission, so the browser never received the new
window request. Alpha.4 disables the plugin's automatic click handling. The
desktop continues to open approved external destinations through its explicit
Rust actions. [Discord issue #82](https://github.com/Swiph3l/synology-chatplus-desktop/issues/82)

## Windows Save As and transfer lifecycle

1. `DownloadStarting` retains the original WebView2 transfer and an owning-apartment
   deferral. A bounded queue serializes native pickers, including downloads that
   arrive while another modal picker is open.
2. Dispatch the picker after the WebView callback returns. COM references remain on
   their original UI apartment; workers carry scheduling data only. Tauri may run
   main-thread dispatch inline, so posting from inside the callback is insufficient.
3. Sanitize the provider-suggested filename, preserving a valid extension. Handle
   encoded separators, invalid Windows/device names, bidi controls and UTF-16 length.
   Propose a noncolliding destination and supply the extension as the picker's default.
4. Cancel aborts the transfer and completes the deferral. An accepted selection must
   be an absolute filesystem path. Use that exact chosen path without subsequent
   decoding, sanitization or renaming; the native picker owns overwrite confirmation.
5. Reserve in-flight paths across service instances to prevent parallel downloads
   from overwriting one another. Revalidate the service after the picker, set the
   destination, and retain native browser pause/cancel and security controls.
6. Publish requested, in-progress, paused, cancelled, completed or failed state with
   the chosen full local path where available. The shell renders localized status
   text and a title using text-safe APIs. Release reservations on terminal states;
   resumable interrupted transfers retain theirs.

The event shape is `{ serviceId, state, path? }`. The local destination is ephemeral
display state, not download-history persistence or provider data. Signed URLs,
cookies, message content and pairing information do not enter download events or
logs. Hook setup failure is reported as unavailable. A download already intercepted
is cancelled when its picker or deferral fails; do not fall back to a second transfer
or a different destination.

## WebKit downloads

Tauri's `on_download` returns the decision for `DownloadEvent::Requested`
synchronously. On macOS, `Finished` can omit the destination. Chat+ uses each
engine's native continuation so a Save dialog can remain open after the
callback returns. A single manager publishes status for the originating
account. [Tauri WebviewBuilder](https://docs.rs/tauri/2.12.5/tauri/webview/struct.WebviewBuilder.html#method.on_download)

On macOS 14+, the service and its related windows attach a native
`WKDownloadDelegate` to an authorized WebKit transfer. A main-frame download
action, an attachment disposition, or unsupported MIME can start the transfer.
The native Save sheet supplies the destination. Cancellation supplies no
destination. The delegate checks redirects against the service policy and
sends the terminal result to the local shell. A data URL is eligible only
as an explicit download from an allowed main document. Native macOS
acceptance is pending. [Apple WKDownloadDelegate](https://developer.apple.com/documentation/webkit/wkdownloaddelegate)

On Linux, WebKitGTK 2.40+ can defer the destination until a GTK Save dialog
returns. The download's originating WebView identifies its account, even
when a popup and its parent share the native WebKit context. WRY 0.57.0
installs a handler that accepts a filename in Downloads or the process's
working directory. Every Linux view disables that implicit save. The owning
provider view takes over destination selection for its individual download.
Account replacement invalidates the pending selection. GTK uses the configured Downloads folder if
available and otherwise starts in the home directory. Earlier engines cannot
use asynchronous destination selection and report a failed transfer.
[WRY default download handler](https://docs.rs/wry/0.57.0/src/wry/lib.rs.html#868),
[WRY GTK destination selection](https://docs.rs/wry/0.57.0/src/wry/webkitgtk/web_context.rs.html),
[WebKitGTK destination selection](https://webkitgtk.org/reference/webkit2gtk/2.40.2/signal.Download.decide-destination.html)

Both WebKit paths propose an available name and reject an occupied
destination. They keep the transfer in the provider session. WebView2 uses
the native picker's overwrite confirmation. On all three platforms a printable
HTTP error page for an authorized Discord CDN attachment can report a failed
download before the engine creates a transfer.

## Platform and validation boundaries

External-link confirmation has native paths on Windows, macOS and Linux. The Windows
geometry suite clicks a related link, cancels its native picker, then saves a
redirected main-view attachment at a chosen path and checks its exact bytes.
Both requests must carry the isolated fixture's synthetic HTTP-only cookie.
The packaged Linux fixture cancels a main-view Save dialog and saves a
redirected related-window attachment, verifying its cookie and exact bytes.
An authenticated Discord account is still required to check its current
attachment controls and the headers returned by its real CDN. Provider behavior
determines whether a click creates a browser download, popup or notification; a
public `window.open` override can also prevent an attachment popup. See
[platform capability boundaries](PLATFORMS.md#capability-boundaries).

Maintain regression coverage for exact URL preservation, rejected schemes/origins,
stale/cancelled confirmations, related popup policy, modal queue reentrancy, selected
path integrity, collision reservations and text-safe status rendering. Native dialog
appearance and provider popup behavior also require
[platform acceptance](PLATFORMS.md#native-acceptance-checklist); authenticated
transfers additionally need [Windows acceptance](WINDOWS_ACCEPTANCE.md).

Source: [`navigation.rs`](../src-tauri/src/navigation.rs),
[`external_links.rs`](../src-tauri/src/external_links.rs),
[`downloads.rs`](../src-tauri/src/downloads.rs),
[`downloads_linux.rs`](../src-tauri/src/downloads_linux.rs),
[`navigation_macos.m`](../src-tauri/src/navigation_macos.m),
[`services.rs`](../src-tauri/src/services.rs),
[`platform.rs`](../src-tauri/src/platform.rs) and
[`external-link.ts`](../src/ui/external-link.ts). Theme injection must preserve these
navigation semantics; see [theming](THEMING.md).
