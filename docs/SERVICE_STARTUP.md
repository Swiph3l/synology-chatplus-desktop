# Automatic service startup

## Queue behavior

ChatPlus restores the host geometry and presents the saved selection first.
Spotify presents a local launcher. TikTok presents its local landing until
explicitly opened, even when selected at the previous shutdown. Neither
service enters the automatic WebView queue. Other selected providers open
their service view.
Smart Startup is enabled by default. A single worker then selects other enabled
services in three tiers, keeping saved rail order within each tier.

1. Priority services and services configured as Always active.
2. Services that support notifications and have both per-service and global desktop notifications enabled.
3. Remaining services set to start automatically.

Turning off Smart Startup makes all tiers use saved rail order. Start on demand
skips the background queue. Explicit selection can always open an enabled
service. Existing sessions are reused. The worker allows at least 750 ms between
starts. A loading document yields after two seconds when another prioritized
service is waiting, or eight seconds otherwise. Network activity can continue
after the next view starts.

Each step reads the current configuration. Disabled and removed services are
skipped, manually opened views are reused, and a changed provider or URL gets a
new session identity. A failed attempt is not retried continuously by the same
queue; opening that service remains a way to retry.

## Presentation and identity contract

Background views start unfocused outside the client area and are hidden before
returning to normal bounds. Layout skips a reserved view until that initial hide
is complete. Background startup does not select a service, write preferences,
reorder the rail, acknowledge unread or manufacture notifications. Normal provider
notification and permission policies still apply.

Stable service IDs determine profile directories. Session identity additionally
includes provider and URL, and each creation has a generation ticket. Late load
callbacks and completions must validate that ticket before changing a current
view. A stale completion must not close a newer view that reused the same native
label.

Windows audio observation can fire during child creation, inside WRY's
`with_webview` callback. The performance manager posts a coalesced request
from a worker before inspecting native views on the UI thread. Dispatching
inline from the audio callback can re-enter WRY's window-ID lock and leave
the application running with its first window still hidden.

Clicking a service during creation defers that explicit presentation request.
Completion checks the current identity and selected service; deferred focus is
allowed only while ChatPlus is still foreground. The queue never focuses a
service after the user switches away or leaves the application.

## Restored windows and service geometry

On Linux, Tauri initially adds the WebKit widgets to its vertical GTK box.
The host keeps the native menu in that box and places the local shell inside
a GTK overlay. Each live provider occupies the content rectangle in the overlay,
using the shell's rail and footer measurements as logical margins. Packing the
shell and provider as ordinary box children made them divide the available
height. The packaged Linux startup smoke checks actual webpage viewport
dimensions after resizing the native window.

On v1.0.6 a Windows user saw the selected Synology view at its former size
inside a maximized frame until a second resize or service selection. A local
Windows reproduction restored a 1024 × 640 normal window to a 1920 × 989
maximized client while its service stayed at 968 × 610. The startup path sized
the child, showed the frame and only then registered the resize handler. The
window-state plugin independently restored its saved size and maximized state
in its window-ready hook. On Windows, Tao postpones actual maximization of a
hidden window until it is shown. That transition could leave both the shell
and service at their last normal bounds. In the locked multi-WebView runtime,
the primary shell also has an automatic proportional resize handler. During
verification, its queued resize reapplied older bounds to the shell after
the service had reached its correct size.
The listener-after-creation sequence goes back to `9416477`. The first
release on which users experienced the symptom has not been established.

The host now registers its listeners, explicitly restores the saved geometry
once and then creates the selected child. For a saved maximized window on
Windows, a short DWM cloak lets the frame take its actual size before first
presentation. The host disables the shell's automatic proportional resize.
The UI thread applies both shell and service rectangles before
releasing the cloak. Showing or restoring the host requests another
synchronization. Resize, DPI changes, shell layout, activation and
background creation completion converge on `service_layout.rs`. Each queued
callback measures the current native client on the UI thread, so a delayed
callback cannot replay an earlier size. A minimized or empty client waits for
the next usable rectangle. Normal resizing never navigates the document.

The local grid owns the rail and footer dimensions. Its stable service cell
reports the logical space occupied by surrounding controls via ResizeObserver.
The shell sends one measurement at a time and skips identical chrome. Initial
creation seeds the rail from the saved compact or expanded sidebar width,
and reserves a 30-pixel footer until the shell reports its first layout.
The native calculator rounds the edges at the current
monitor scale, then subtracts them from physical client dimensions. It compares
the resulting parent-relative rectangle with each controller before calling
`set_bounds`. Hidden controllers stay at their staging position during
creation. The selected provider, theme, zoom and network connection are
independent of this geometry.

The locked versions for this investigation are Tauri 2.12.5,
tauri-runtime-wry 2.12.3, WRY 0.57.0 and tauri-plugin-window-state 2.5.0.
WRY's Windows child implementation moves its child HWND and changes the
WebView2 controller bounds. Upstream issue 1875 discusses that coordinate
system. It does not establish a dependency regression in Chat+. See the
[Tauri Webview API](https://docs.rs/tauri/2.12.5/tauri/webview/struct.Webview.html),
[Window API](https://docs.rs/tauri/2.12.5/tauri/window/struct.Window.html),
[JavaScript Webview reference](https://tauri.app/reference/javascript/api/namespacewebview/)
and [WRY issue 1875](https://github.com/tauri-apps/wry/issues/1875).
The Windows cloak is the compositor's
[DWMWA_CLOAK attribute](https://learn.microsoft.com/en-us/windows/win32/api/dwmapi/ne-dwmapi-dwmwindowattribute).

For a size mismatch, generate the normal diagnostics report while the problem
is visible. The service layout entry shows the live client size in physical
and logical units, scale, expected viewport, active controller bounds and
most recent synchronization trigger. It contains no account or document data.
The same report includes the selected provider's registry capabilities and
document load state, the last source of unread evidence, the notification
bridge and previously observed permission decisions. Missing observations
appear as unknown. Collecting the report never probes a provider document.

To cold-start a configured client in the system tray, add `--start-in-tray`
to its launch command. The service queue runs in the hidden workspace. Choose
**Open Chat+** from the tray or launch the application normally to restore it.
First-run onboarding remains visible. An explicit `--settings` takes precedence.

## Concurrency and shutdown

`src-tauri/src/services.rs` owns the lifecycle transition lock, queue state,
generation tickets and wakeup condition. Native creation reserves the stable
label, then releases lifecycle locks before waiting for UI work. Completion
revalidates identity before presentation. UI callbacks use nonblocking validation
when another transition may need the UI; native work must not be awaited while
holding a lock that the UI needs.

`window::open` starts the queue after initial window setup. Configuration
reconciliation wakes or restarts it as needed. Shutdown marks the queue stopped
and wakes the waiting worker without blocking on the lifecycle transition lock;
no subsequent queue step is scheduled. An in-flight native creation is revalidated
before it can be presented.

## Session lifecycle and recovery

These states describe observable ownership and transitions. Selection, connection
and authentication are separate facts. A connected document can be a login page.

| State           | Entry, retained resources and exit                                                                                                                                                                                                                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Not initialized | Configured service with no live child or creation reservation. Selecting it or reaching its background queue slot can start creation.                                                                                                                                                                        |
| Initializing    | Stable ID, provider, URL and a generation ticket are reserved. Native child creation and document navigation are separate operations. A load deadline advances the startup queue even if the provider is slow.                                                                                               |
| Active          | Selected child is shown. Native window foreground still gates read evidence. Reselecting the service reuses its child, and unchanged selection needs no settings write.                                                                                                                                      |
| Background      | The initialized child and its profile remain alive when another service is selected or the host is hidden. Normal switching does not reload it.                                                                                                                                                              |
| Recovering      | An eligible Windows failure has one pending retry. The timer retains metadata only and rechecks the current ticket and service on the UI thread. Navigation or successful completion invalidates pending work.                                                                                               |
| Failed          | Creation failure, exhausted retry budget or ineligible transport failure leaves the profile intact. The native connection state can indicate error/offline. A user can retry a navigation manually. Browser-process loss requires an app restart.                                                            |
| Disposed        | Removal, disablement or replacement closes the child, invalidates the ticket and purges unread and connection state. The per-ID profile stays on disk. Shutdown stops the startup worker. A committed document exit disposes adapter observers/listeners; a page saved in browser history retains its owner. |

Windows entry retries use a new GET to the configured URL, including the existing
Synology DSM launch query when applicable. Exact entry matching and top-level
navigation IDs protect a subsequent login, deep link or provider redirect.
Eligible failures are DNS, disconnect, timeout, refused/reset/unreachable transport
and HTTP 502–504. Authentication challenges, 4xx responses, canceled requests and
TLS failures require provider or user action. A main renderer exit can navigate
back to the configured entry for the current provider origin. The provider may
reopen a different conversation or lose an unsent draft after a crash. Subframe,
GPU and transient unresponsive reports do not trigger a full-page navigation.

The retry sequence waits 1, 2, 4 and 8 seconds with independently selected 0–500 ms
jitter on each attempt. Four automatic attempts exhaust a failure burst.
A successful document must remain connected for at least 60 seconds before
another failure can rearm the budget. Rapid successful loads followed by another
crash cannot sustain an automatic reload loop. No idle health-check requests,
cookie operations or provider sign-in submissions are involved. In-page reconnects
and live traffic after OS wake use the provider's existing connection logic.
The Windows failure kinds follow [Microsoft's WebView2 process event documentation](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/process-related-events).

On Windows an exhausted, transiently failed entry can receive one additional GET
after the local shell observes the network returning or the OS reports a wake.
Both events share that allowance. Starting another navigation cancels a pending
retry. A wake also remeasures the client and child bounds. Healthy documents,
authentication challenges and provider deep links retain their current page.
The host listens for the documented [Windows resume broadcast](https://learn.microsoft.com/en-us/windows/win32/power/pbt-apmresumeautomatic).

A failure to open the selected service's profile leaves the workspace visible.
Other configured services continue through startup. Use **Reload service** in
the footer or context menu after correcting the profile or connection problem.
**File → Reload Chat+** also recreates a missing selected view. The active
selection and its profile path are retained. The shell reports per-service
transport changes by service ID. WebKit reports unknown after document load
where transport success could not be established.

## Validation

Native model tests in `services::removal_tests` cover saved order, selected-service
preservation, disabled accounts, profile identities, load completion/timeout,
configuration changes, manual activation, stale callbacks, failed attempts,
shutdown wakeup and offscreen staging.

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml services::removal_tests
```

Actual Windows acceptance must also check focus, paint, login behavior and
background notifications. Follow [WINDOWS_ACCEPTANCE.md](WINDOWS_ACCEPTANCE.md);
model tests do not establish those visual or provider results.

### Reproduce a temporary entry outage on Windows

Use a disposable application profile and a loopback-only HTTP server. The
following example requires Node and counts requests to one path, so browser
favicon requests cannot advance the scenario.

```js
// Save outside the checkout as retry-fixture.cjs, then run node retry-fixture.cjs.
const http = require("node:http");
let attempts = 0;
http
  .createServer((req, res) => {
    if (req.url !== "/retry/" || req.method !== "GET") {
      res.writeHead(404).end();
      return;
    }
    attempts += 1;
    console.log(attempts, Date.now());
    const available = attempts >= 2;
    res.writeHead(available ? 200 : 503, {
      "Cache-Control": "no-store",
      "Content-Type": "text/html",
    });
    res.end(
      available ? "<title>Recovered fixture</title>Recovered" : "Unavailable",
    );
  })
  .listen(19407, "127.0.0.1");
```

1. Add a temporary Synology service with `http://127.0.0.1:19407/retry/` in the disposable profile. Open it once. The server should record the initial GET and one automatic GET after the retry delay. The child should show **Recovered**.
2. To measure exhaustion, set `available` to `false`, restart the fixture and launch a fresh test view. Keep it untouched for 25 seconds. The expected total is five entry requests including the initial GET.
3. Verify another enabled service can open while the first is recovering. Repeat after disabling or removing the failed service before the retry. A stale timer must not visit the former entry. For a 401/403/404 response or a failed provider deep link, expect zero automatic entry requests following the failure.
