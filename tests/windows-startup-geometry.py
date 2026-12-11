"""Exercise saved maximized startup in a newly built, isolated Windows app."""

import ctypes
from ctypes import wintypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import time
import uuid


user32 = ctypes.windll.user32
enumerator = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)


def windows(parent=None):
    handles = []
    callback = enumerator(lambda handle, _: handles.append(handle) is None)
    if parent is None:
        user32.EnumWindows(callback, 0)
    else:
        user32.EnumChildWindows(parent, callback, 0)
    return handles


def presented(window):
    cloaked = wintypes.DWORD()
    ctypes.windll.dwmapi.DwmGetWindowAttribute(
        window, 14, ctypes.byref(cloaked), ctypes.sizeof(cloaked)
    )
    return user32.IsWindowVisible(window) and not cloaked.value


def class_name(window):
    name = ctypes.create_unicode_buffer(128)
    user32.GetClassNameW(window, name, len(name))
    return name.value


def bounds(window, host):
    rect = wintypes.RECT()
    origin = wintypes.POINT()
    user32.GetClientRect(window, ctypes.byref(rect))
    user32.MapWindowPoints(window, host, ctypes.byref(origin), 1)
    return origin.x, origin.y, rect.right, rect.bottom


def assert_workspace(host, rail_width=56):
    _, _, width, height = bounds(host, host)
    dpi = user32.GetDpiForWindow(host)
    rail = (rail_width * dpi + 48) // 96
    footer = (30 * dpi + 48) // 96
    expected = (rail, 0, width - rail, height - footer)
    controllers = [
        bounds(child, host) for child in windows(host)
        if class_name(child) == "WRY_WEBVIEW" and user32.IsWindowVisible(child)
    ]
    assert (0, 0, width, height) in controllers, (width, height, controllers)
    assert expected in controllers, (expected, controllers)
    print(f"Host {width}x{height}, {dpi} DPI, service {expected}")


def test_monitor_move(host):
    monitors = []
    callback_type = ctypes.WINFUNCTYPE(
        wintypes.BOOL, wintypes.HANDLE, wintypes.HDC, ctypes.POINTER(wintypes.RECT), wintypes.LPARAM
    )
    @callback_type
    def collect(monitor, _, rect, __):
        area = rect.contents
        monitors.append((monitor, area.left, area.top, area.right - area.left, area.bottom - area.top))
        return True
    assert user32.EnumDisplayMonitors(None, None, collect, 0)
    if len(monitors) < 2:
        print("Multi-monitor move skipped on a single display.")
        return
    user32.MonitorFromWindow.restype = wintypes.HANDLE
    scales = []
    for monitor, x, y, width, height in monitors:
        assert user32.SetWindowPos(host, None, x + 12, y + 12, min(width - 24, 1100),
                                   min(height - 24, 720), 0x14)  # NOZORDER | NOACTIVATE
        deadline = time.monotonic() + 6
        while time.monotonic() < deadline:
            if user32.MonitorFromWindow(host, 2) == monitor:
                try:
                    assert_workspace(host)
                    scales.append(user32.GetDpiForWindow(host))
                    break
                except AssertionError:
                    pass
            time.sleep(0.03)
        else:
            raise AssertionError("Child bounds did not follow the host to another monitor")
    print(f"Verified physical child bounds on {len(scales)} monitors, DPI {scales}.")


def wait_for_workspace(app, phase, hidden=False):
    # A new WebView2 profile can take longer to start on a hosted Windows VM.
    # Once the first workspace is presented, its initial geometry is tested immediately.
    started = time.monotonic()
    deadline = started + 90
    observed = []
    while app.poll() is None and time.monotonic() < deadline:
        observed = []
        for window in windows():
            owner = wintypes.DWORD()
            user32.GetWindowThreadProcessId(window, ctypes.byref(owner))
            if owner.value != app.pid:
                continue
            width, height = bounds(window, window)[2:]
            shown = bool(presented(window))
            if not hidden and shown and width >= 800:
                return window
            controllers = sum(class_name(c) == "WRY_WEBVIEW" for c in windows(window))
            observed.append((class_name(window), width, height, shown, controllers))
            if hidden and controllers:
                assert not shown, f"{phase}: tray launch exposed the workspace"
                if controllers >= 2:
                    return window
        time.sleep(0.05 if hidden else 0.01)
    raise AssertionError(
        f"{phase} after {time.monotonic() - started:.1f}s: exit={app.poll()}, "
        f"last windows (class, width, height, presented, WebViews)={observed}"
    )


def test_geometry(binary, profile, maximized, tray=False, services=None, exercise=None,
                  sidebar=None, close_to_tray=False):
    # An unreachable fixture also covers startup before the provider is ready.
    service = dict(id="fixture", provider="synology-chatplus", name="Fixture",
                   url="http://127.0.0.1:9/", enabled=True)
    services = services or [service]
    settings = dict(onboardingCompleted=True, serviceSchema=1, activeService=services[0]["id"],
                    services=services, automaticUpdates=False, closeToTray=close_to_tray, language="en")
    if sidebar is not None:
        settings["sidebar"] = sidebar
    (profile / "settings.json").write_text(json.dumps({"settings": settings}))
    state = dict(width=920, height=610, x=30, y=30, prev_x=30, prev_y=30,
                 maximized=maximized, visible=True, decorated=True, fullscreen=False)
    (profile / ".window-state.json").write_text(json.dumps({"main": state}))
    case = f"{services[0]['id']} ({'maximized' if maximized else 'normal'}, {'tray' if tray else 'visible'})"
    print(f"Starting Windows workspace: {case}", flush=True)
    app = subprocess.Popen([binary, *(["--start-in-tray"] if tray else [])])
    host = None
    try:
        if tray:
            # Wait for the hidden workspace and provider controller before
            # exercising the same restore path as a second desktop launch.
            wait_for_workspace(app, f"{case}: waiting for hidden service", hidden=True)
            subprocess.Popen([binary]).wait(timeout=12)
        host = wait_for_workspace(app, f"{case}: waiting for first visible workspace")
        assert bool(user32.IsZoomed(host)) == maximized
        if exercise:
            exercise(host)
            assert app.poll() is None, f"Fixture host unexpectedly exited with {app.returncode}"
        else:
            assert_workspace(host, sidebar["width"] if sidebar and sidebar["expanded"] else 56)
    finally:
        try:
            if host and user32.IsWindow(host):
                if close_to_tray:
                    invoke_menu(host, "Quit")
                else:
                    user32.PostMessageW(host, 0x0010, 0, 0)
            app.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass
        finally:
            if app.poll() is None:
                app.terminate()
                app.wait()


def test_close_to_tray(binary, profile):
    """The shell and selected quiet service hide their WebView2 windows and resume in place."""
    loads = 0
    document_state = None
    observed = threading.Lock()

    class Fixture(BaseHTTPRequestHandler):
        def do_GET(self):
            nonlocal loads, document_state
            if self.path == "/quiet/":
                with observed:
                    loads += 1
                body = b"""<!doctype html><title>Quiet workspace</title><script>
                    const report = () => fetch('/' + document.visibilityState, {keepalive: true});
                    document.addEventListener('visibilitychange', report);
                    report();
                </script>"""
            elif self.path in ("/visible", "/hidden"):
                with observed:
                    document_state = self.path[1:]
                body = b""
            else:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass

    def exercise(host):
        user32.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
        user32.GetWindowLongW.restype = wintypes.LONG

        def wait_visibility(visible, original=None):
            deadline = time.monotonic() + 15
            while time.monotonic() < deadline:
                wrappers = {child for child in windows(host) if class_name(child) == "WRY_WEBVIEW"}
                # IsWindowVisible includes the hidden host. Read each browser window's
                # own WS_VISIBLE bit to catch a controller left visible in the tray.
                widgets = {wrapper: [
                    bool(user32.GetWindowLongW(child, -16) & 0x10000000)
                    for child in windows(wrapper) if class_name(child) == "Chrome_WidgetWin_0"
                ] for wrapper in wrappers}
                with observed:
                    state, count = document_state, loads
                if (bool(presented(host)) == visible and len(widgets) == 2
                        and all(flags == [visible] for flags in widgets.values())
                        and state == ("visible" if visible else "hidden")):
                    assert count == 1, f"Quiet workspace loaded {count} times"
                    assert original is None or wrappers == original, (original, wrappers)
                    return wrappers
                time.sleep(0.05)
            raise AssertionError(("Tray visibility", visible, bool(presented(host)), widgets, state, count))

        controllers = wait_visibility(True)
        assert_workspace(host)
        assert user32.PostMessageW(host, 0x0010, 0, 0)  # WM_CLOSE, close-to-tray enabled
        wait_visibility(False, controllers)
        subprocess.run([binary], check=True, timeout=12)  # normal single-instance restore
        wait_visibility(True, controllers)
        assert_workspace(host)
        print("Both WebView2 windows hid and restored in place. The quiet service kept its document.")

    with ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            service = dict(id="quiet-tray", name="Quiet", provider="mattermost", enabled=True,
                           url=f"http://127.0.0.1:{server.server_port}/quiet/", muteAudio=True,
                           notifications=False)
            test_geometry(binary, profile, False, services=[service], exercise=exercise, close_to_tray=True)
        finally:
            server.shutdown()


def test_switcher(host):
    assert_workspace(host)
    user32.GetForegroundWindow.restype = wintypes.HWND
    user32.SetForegroundWindow(host)
    focus_deadline = time.monotonic() + 4
    while user32.GetForegroundWindow() != host and time.monotonic() < focus_deadline:
        time.sleep(0.05)
    can_send_keys = user32.GetForegroundWindow() == host
    # WebView2 handles accelerated key events at its focused child controller.
    # Send the real desktop chord only while this unique test host owns focus.
    def chord():
        if user32.GetForegroundWindow() != host:
            raise AssertionError("Fixture lost foreground focus")
        for key, flags in [(0x11, 0), (0x4B, 0), (0x4B, 2), (0x11, 2)]:
            user32.keybd_event(key, 0, flags, 0)
    deadline = time.monotonic() + 8
    while True:
        if can_send_keys:
            chord()
        else:
            invoke_menu(host, "Quick Switch")
        time.sleep(0.25)
        try:
            assert_workspace(host, 240)
            break
        except AssertionError:
            if time.monotonic() >= deadline:
                raise
    if not can_send_keys:
        print("Desktop did not grant fixture foreground focus. File > Quick Switch verified; keyboard input skipped.")
        return
    if user32.GetForegroundWindow() != host:
        raise AssertionError("Fixture lost foreground focus")
    user32.keybd_event(0x1B, 0, 0, 0)
    user32.keybd_event(0x1B, 0, 2, 0)
    while True:
        time.sleep(0.05)
        try:
            assert_workspace(host)
            break
        except AssertionError:
            if time.monotonic() >= deadline:
                raise


def test_media_panel(host):
    """Invoke the bundled shell's accessible button without clicking another window."""
    assert_workspace(host)
    _, _, width, height = bounds(host, host)
    controllers = [child for child in windows(host)
                   if class_name(child) == "WRY_WEBVIEW" and user32.IsWindowVisible(child)]
    service, = [child for child in controllers if bounds(child, host)[0] > 0]
    original = bounds(service, host)
    script = r"""
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$hostElement = [Windows.Automation.AutomationElement]::FromHandle([IntPtr]__HANDLE__)
$name = [Windows.Automation.PropertyCondition]::new(
    [Windows.Automation.AutomationElement]::NameProperty, 'Spotify Mini Player')
$button = [Windows.Automation.PropertyCondition]::new(
    [Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Button)
$match = [Windows.Automation.AndCondition]::new($name, $button)
$deadline = [DateTime]::UtcNow.AddSeconds(12)
do {
    $item = $hostElement.FindFirst([Windows.Automation.TreeScope]::Descendants, $match)
    if ($item) {
        $invoke = $null
        if ($item.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$invoke)) {
            $invoke.Invoke()
            return
        }
        # Chromium exposes aria-expanded buttons through ExpandCollapse on
        # some WebView2 builds. Both patterns activate the same shell control.
        $toggle = $null
        if ($item.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$toggle)) {
            if ($toggle.Current.ExpandCollapseState -eq [Windows.Automation.ExpandCollapseState]::Collapsed) {
                $toggle.Expand()
            } else {
                $toggle.Collapse()
            }
            return
        }
    }
    Start-Sleep -Milliseconds 150
} while ([DateTime]::UtcNow -lt $deadline)
$patterns = if ($item) { @($item.GetSupportedPatterns() | ForEach-Object { $_.ProgrammaticName }) }
throw ('The fixture shell Mini Player button was unavailable. Supported patterns: ' + ($patterns -join ', '))
"""
    for expand in (True, False):
        subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command",
                        script.replace("__HANDLE__", str(host))], timeout=25, check=True)
        deadline = time.monotonic() + 6
        while time.monotonic() < deadline:
            current = bounds(service, host)
            if (user32.IsWindowVisible(service) and current[:3] == original[:3]
                    and (0 < current[3] < original[3] if expand else current == original)):
                break
            time.sleep(0.05)
        else:
            raise AssertionError(("Mini Player native child bounds", expand, original, current))
        assert bounds(host, host)[2:] == (width, height)
        print(f"Mini Player expanded={expand}, same service controller {current}.")


def test_restored_media(binary, profile, local_profile):
    entries = [dict(id="cold-music", provider="spotify", name="Music",
                    url="https://open.spotify.com/", enabled=True),
               dict(id="cold-video", provider="tiktok", name="Video",
                    url="https://www.tiktok.com/messages", enabled=True, tiktokExperimental=True)]

    def exercise(host):
        deadline = time.monotonic() + 2
        while time.monotonic() < deadline:
            controllers = [child for child in windows(host) if class_name(child) == "WRY_WEBVIEW"]
            _, _, width, height = bounds(host, host)
            assert len(controllers) == 1 and bounds(controllers[0], host) == (0, 0, width, height)
            assert all(not (local_profile / "services" / item["id"]).exists() for item in entries)
            time.sleep(.1)

    for selected in (entries, list(reversed(entries))):
        test_geometry(binary, profile, False, services=selected, exercise=exercise)
        print(f'Restored {selected[0]["provider"]} with only the local shell and no media profiles.')


def invoke_menu(host, title):
    user32.GetMenu.restype = wintypes.HMENU
    user32.GetSubMenu.argtypes = [wintypes.HMENU, ctypes.c_int]
    user32.GetSubMenu.restype = wintypes.HMENU
    user32.GetMenuItemCount.argtypes = [wintypes.HMENU]
    user32.GetMenuItemID.argtypes = [wintypes.HMENU, ctypes.c_int]
    user32.GetMenuStringW.argtypes = [
        wintypes.HMENU, wintypes.UINT, wintypes.LPWSTR, ctypes.c_int, wintypes.UINT
    ]
    def find(menu):
        for i in range(user32.GetMenuItemCount(menu)):
            label = ctypes.create_unicode_buffer(256)
            user32.GetMenuStringW(menu, i, label, len(label), 0x400)  # MF_BYPOSITION
            if label.value.replace("&", "").startswith(title):
                return user32.GetMenuItemID(menu, i)
            child = user32.GetSubMenu(menu, i)
            if child:
                command = find(child)
                if command is not None:
                    return command
        return None
    command = find(user32.GetMenu(host))
    assert command is not None, f"Missing File > {title} menu item"
    assert user32.PostMessageW(host, 0x0111, command, 0)  # WM_COMMAND


def test_recovery(binary, profile, local_profile):
    requests = {}
    ready = threading.Event()
    observed = threading.Condition()

    class Fixture(BaseHTTPRequestHandler):
        def do_GET(self):
            with observed:
                requests[self.path] = requests.get(self.path, 0) + 1
                observed.notify_all()
            status = {"/login/": 401, "/deep/": 503, "/redirect/": 302,
                      "/outage/": 200 if ready.is_set() else 503}.get(self.path, 200)
            self.send_response(status)
            if status == 302:
                self.send_header("Location", "/deep/")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(b"<title>Local service fixture</title>")

        def log_message(self, *args):
            pass

    def wait_for(path, count):
        with observed:
            assert observed.wait_for(lambda: requests.get(path, 0) >= count, timeout=35), (path, requests)

    # This profile belongs to the freshly generated application identifier.
    # A file where the WebView expects a directory forces actual child creation failure.
    blocked = local_profile / "services" / "active"
    blocked.parent.mkdir(parents=True, exist_ok=True)
    blocked.write_text("fixture")
    with ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        services = [dict(id=name, name=name, provider="synology-chatplus",
                         url=f"http://127.0.0.1:{server.server_port}/{name}/", enabled=True)
                    for name in ("active", "outage", "login", "redirect")]

        def exercise(host):
            wait_for("/outage/", 1)
            assert "/active/" not in requests
            assert presented(host)
            blocked.unlink()
            invoke_menu(host, "Reload Chat+")
            wait_for("/active/", 1)
            wait_for("/deep/", 1)
            wait_for("/outage/", 5)
            time.sleep(2)  # Allow the final response and completion callback.
            assert requests["/outage/"] == 5
            ready.set()
            # Inject the actual resume notification into only this fixture HWND.
            assert user32.PostMessageW(host, 0x0218, 18, 0)
            wait_for("/outage/", 6)
            assert user32.PostMessageW(host, 0x0218, 18, 0)
            time.sleep(2)
            assert [requests[p] for p in ("/active/", "/login/", "/redirect/", "/deep/", "/outage/")] == [1, 1, 1, 1, 6], requests
            assert user32.IsWindow(host), "The originating workspace closed during recovery"
            print("Manual profile recovery succeeded; four entry retries and one resume retry, no active, 401 or redirected document reload.")

        try:
            test_geometry(binary, profile, True, services=services, exercise=exercise)
        finally:
            server.shutdown()


def test_profile_isolation(binary, profile):
    # Both pages have the same origin and localStorage key. Only the native
    # service profiles can keep their values separate across a process restart.
    markers = ("sample-personal", "sample-work")
    results = {}
    observed = threading.Condition()
    phase = "seed"

    class Fixture(BaseHTTPRequestHandler):
        def do_GET(self):
            page = self.path.strip("/")
            if page == "nested":
                body = b"<!doctype html><title>Same-origin nested fixture</title>"
            elif page in markers:
                marker = page if phase == "seed" else next(value for value in markers if value != page)
                body = f"""<!doctype html><title>Local profile fixture</title>
                <iframe id="child" src="/nested/"></iframe><script>
                    const marker = {json.dumps(marker)}, phase = {json.dumps(phase)};
                    window.addEventListener('load', () => {{
                      let result = 'storage';
                      try {{
                        const previous = localStorage.getItem('chatplus-fixture');
                        if (phase === 'seed') localStorage.setItem('chatplus-fixture', marker);
                        if ((phase === 'seed' ? previous !== null : previous !== marker) ||
                            localStorage.getItem('chatplus-fixture') !== marker) return;
                        result = 'top';
                        if (window.__chatplusProvider !== 'mattermost' ||
                            typeof window.__chatplusSetForeground !== 'function') return;
                        result = 'frame';
                        const child = document.getElementById('child').contentWindow;
                        if (child.location.pathname !== '/nested/' ||
                            '__chatplusProvider' in child || '__chatplusSetForeground' in child) return;
                        result = 'pass';
                      }} finally {{
                        fetch('/result/' + phase + '/' + marker + '/' + result);
                      }}
                    }}, {{ once: true }});
                </script>""".encode()
            else:
                parts = self.path.strip("/").split("/")
                if (len(parts) != 4 or parts[:2] != ["result", phase] or parts[2] not in markers
                        or parts[3] not in ("pass", "storage", "top", "frame")):
                    self.send_error(404)
                    return
                with observed:
                    results[parts[2]] = parts[3]
                    observed.notify_all()
                body = b""
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    def exercise(host):
        with observed:
            assert observed.wait_for(lambda: len(results) == 2, timeout=35), (phase, results)
            assert all(value == "pass" for value in results.values()), (phase, results)
        assert_workspace(host)

    with ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        services = [dict(id=marker, name=marker, provider="mattermost",
                         url=f"http://127.0.0.1:{server.server_port}/{marker}/", enabled=True)
                    for marker in markers]
        try:
            test_geometry(binary, profile, False, services=services, exercise=exercise)
            with observed:
                phase = "restore"
                results.clear()
            # A store keyed by the URL path would otherwise pass this check.
            services[0]["url"], services[1]["url"] = services[1]["url"], services[0]["url"]
            services.reverse()
            for entry in services:
                entry["name"] = "Renamed " + entry["id"]
            test_geometry(binary, profile, True, services=services, exercise=exercise)
            print("Two same-origin Mattermost service profiles retained separate values after restart, rename, path swap and reorder; only top documents received provider observations.")
        finally:
            server.shutdown()


def test_embedded_frames(binary, profile):
    rendered = threading.Event()
    requests = []

    class Site(BaseHTTPRequestHandler):
        def do_GET(self):
            requests.append(("provider" if self.server is provider else "media", self.path))
            if self.server is provider and self.path == "/workspace/":
                body = f'<iframe src="http://127.0.0.1:{media.server_port}/embed/player"></iframe>'
            elif self.server is media and self.path == "/embed/player":
                body = '<iframe src="/nested"></iframe>'
            elif self.server is media and self.path == "/nested":
                body = """<script>
                    if (window !== window.top && !('__chatplusProvider' in window))
                      fetch('/rendered');
                </script>"""
            elif self.server is media and self.path == "/rendered":
                rendered.set()
                body = ""
            else:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body.encode())

        def log_message(self, *_):
            pass

    def exercise(host):
        assert rendered.wait(35), f"{kind}: missing cross-origin nested frame receipt; requests={requests}"
        assert user32.IsWindowEnabled(host), "The frame disabled the provider with a modal"

    with ThreadingHTTPServer(("127.0.0.1", 0), Site) as provider, ThreadingHTTPServer(("127.0.0.1", 0), Site) as media:
        for server in (provider, media):
            threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            for kind in ("synology-chatplus", "synology-chat", "mattermost"):
                requests.clear()
                rendered.clear()
                service = dict(id="frames-" + kind, name=kind, provider=kind, enabled=True,
                               url=f"http://127.0.0.1:{provider.server_port}/workspace/")
                test_geometry(binary, profile, False, services=[service], exercise=exercise)
                print(f"{kind}: cross-origin nested frame loaded without a modal or provider observer.")
        finally:
            provider.shutdown()
            media.shutdown()


def invoke_provider_control(host, name, control_type):
    """Activate the named control through WebView2's accessibility tree."""
    script = """
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
$root = [Windows.Automation.AutomationElement]::FromHandle([IntPtr][long]$env:CHATPLUS_TEST_HOST)
$role = $env:CHATPLUS_TEST_CONTROL_TYPE
$name = [Windows.Automation.PropertyCondition]::new(
    [Windows.Automation.AutomationElement]::NameProperty, $env:CHATPLUS_TEST_CONTROL_NAME)
$type = [Windows.Automation.PropertyCondition]::new(
    [Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::$role)
$match = [Windows.Automation.AndCondition]::new($name, $type)
$end = [DateTime]::UtcNow.AddSeconds(12)
do {
    $item = $root.FindFirst([Windows.Automation.TreeScope]::Descendants, $match)
    if ($item -and $item.Current.IsEnabled -and -not $item.Current.IsOffscreen) {
        $invoke = $null
        if ($item.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$invoke)) {
            $invoke.Invoke()
            return
        }
    }
    Start-Sleep -Milliseconds 100
} while ([DateTime]::UtcNow -lt $end)
throw "The provider control '$env:CHATPLUS_TEST_CONTROL_NAME' did not become available"
"""
    env = dict(os.environ, CHATPLUS_TEST_HOST=str(host), CHATPLUS_TEST_CONTROL_NAME=name,
               CHATPLUS_TEST_CONTROL_TYPE=control_type)
    subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
                   env=env, timeout=20, check=True)


def test_attachment_download(binary, profile):
    content = b"Chat+ synthetic attachment\x00\xff"
    hits = []

    class Site(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/":
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.send_header("Set-Cookie", "fixture=sample; Path=/; HttpOnly; SameSite=Strict")
                self.end_headers()
                self.wfile.write(b'<a download href="/redirect">Save test download</a> '
                                 b'<a target="_blank" href="/child">Cancel related download</a>')
            elif self.path == "/redirect":
                self.send_response(302)
                self.send_header("Location", "/main")
                self.end_headers()
            elif self.path in ("/main", "/child") and self.headers.get("Cookie") == "fixture=sample":
                hits.append(self.path)
                self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Disposition", 'attachment; filename="chatplus-fixture.bin"')
                self.send_header("Content-Length", str(len(content)))
                self.end_headers()
                self.wfile.write(content)
            else:
                if self.path in ("/main", "/child"):
                    hits.append(self.path + "-without-fixture-cookie")
                self.send_error(404)

        def log_message(self, *_):
            pass

    def exercise(host):
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(host, ctypes.byref(pid))
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / "chosen-file.bin"
            for label, accept in [("Cancel related download", False), ("Save test download", True)]:
                invoke_provider_control(host, label, "Hyperlink")
                deadline = time.monotonic() + 15
                while time.monotonic() < deadline:
                    dialog = None
                    for handle in windows():
                        owner = wintypes.DWORD()
                        title = ctypes.create_unicode_buffer(100)
                        user32.GetWindowThreadProcessId(handle, ctypes.byref(owner))
                        if owner.value == pid.value and class_name(handle) == "#32770":
                            user32.GetWindowTextW(handle, title, len(title))
                            if title.value == "Save attachment as" and presented(handle):
                                dialog = handle
                                break
                    if dialog:
                        break
                    time.sleep(0.05)
                assert dialog, f"No native Save As after {label}; completed fixture requests {hits}"
                if accept:
                    edit = next(child for child in windows(dialog) if class_name(child) == "Edit"
                                and user32.GetDlgCtrlID(child) == 1001)
                    checked = ctypes.create_unicode_buffer(1024)
                    # Replace the selection as an edit operation. WM_SETTEXT can
                    # update the child text without updating IFileSaveDialog's model.
                    user32.SendMessageW(edit, 0x00b1, 0, -1)
                    user32.SendMessageW(edit, 0x00c2, 1, ctypes.c_wchar_p(str(path)))
                    user32.SendMessageW(edit, 0x000d, len(checked), ctypes.byref(checked))
                    assert checked.value == str(path)
                # IDOK or IDCANCEL are sent only to this fixture process's Save As dialog.
                button = user32.GetDlgItem(dialog, 1 if accept else 2)
                assert button and user32.PostMessageW(button, 0x00f5, 0, 0)
                while user32.IsWindow(dialog) and time.monotonic() < deadline:
                    time.sleep(0.05)
                assert not user32.IsWindow(dialog), "Save As did not finish"
                if accept:
                    while (not path.exists() or path.stat().st_size != len(content)) and time.monotonic() < deadline:
                        time.sleep(0.05)
                    assert path.read_bytes() == content
            assert hits == ["/child", "/main"], "Both requests must retain the synthetic account cookie"
            assert list(Path(work).iterdir()) == [path]

    with ThreadingHTTPServer(("127.0.0.1", 0), Site) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            service = dict(id="download-test", name="Download", provider="mattermost", enabled=True,
                           url=f"http://127.0.0.1:{server.server_port}/")
            test_geometry(binary, profile, False, services=[service], exercise=exercise)
            print("WebView2 saved exact fixture bytes after redirect and cancelled a related-window transfer.")
        finally:
            server.shutdown()


def test_related_popup(binary, profile):
    """A trusted top-document form keeps its POST and its isolated profile."""
    completed = threading.Event()

    class Login(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Set-Cookie", "fixture=sample; Path=/; HttpOnly; SameSite=Strict")
            self.end_headers()
            self.wfile.write(b"""<form action="/callback" method="post" target="fixture-auth">
                <input type="hidden" name="check" value="sample"><button>Test provider sign-in</button></form>""")

        def do_POST(self):
            body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
            if self.path == "/callback" and self.headers.get("Cookie") == "fixture=sample" and body == b"check=sample":
                completed.set()
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(b"<title>Provider callback</title>")

        def log_message(self, *_):
            pass

    def exercise(host):
        invoke_provider_control(host, "Test provider sign-in", "Button")
        assert completed.wait(12), "The related window did not deliver the original form and profile cookie"

    with ThreadingHTTPServer(("127.0.0.1", 0), Login) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            service = dict(id="popup-test", name="Popup", provider="mattermost", enabled=True,
                           url=f"http://127.0.0.1:{server.server_port}/")
            test_geometry(binary, profile, False, services=[service], exercise=exercise)
            print("A real related window retained its trusted form POST and isolated session cookie.")
        finally:
            server.shutdown()


if __name__ == "__main__":
    user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
    identifier = f"io.github.swiph3l.chatplus-desktop.geometry-{uuid.uuid4().hex}"
    profile = Path(os.environ["APPDATA"]) / identifier
    root = Path(__file__).resolve().parents[1]
    with tempfile.TemporaryDirectory() as work:
        config = Path(work) / "geometry.json"
        config.write_text(json.dumps({"identifier": identifier}))
        subprocess.run(["node", "scripts/tauri.mjs", "build", "--debug", "--no-bundle",
                        "--config", str(config)], cwd=root, check=True)
        target = root / os.environ.get("CARGO_TARGET_DIR", "src-tauri/target")
        binary = Path(work) / "chatplus-geometry.exe"
        shutil.copy2(target / "debug/chatplus-desktop.exe", binary)
        assert identifier.encode("ascii") in binary.read_bytes(), "Expected an isolated fixture binary"
        profile.mkdir()
        try:
            for maximized in (True, False):
                test_geometry(binary, profile, maximized)
            test_geometry(binary, profile, True, tray=True)
            test_close_to_tray(binary, profile)
            sidebar = dict(expanded=True, width=264, unreadOnly=False, workspace="", collapsed=[],
                           entries={}, shortcut="primary-k")
            test_geometry(binary, profile, True, sidebar=sidebar)
            test_recovery(binary, profile, Path(os.environ["LOCALAPPDATA"]) / identifier)
            test_profile_isolation(binary, profile)
            test_embedded_frames(binary, profile)
            test_related_popup(binary, profile)
            test_attachment_download(binary, profile)
            test_restored_media(binary, profile, Path(os.environ["LOCALAPPDATA"]) / identifier)
            test_geometry(binary, profile, False, services=[
                dict(id="fixture", provider="synology-chatplus", name="Fixture",
                     url="http://127.0.0.1:9/", enabled=True),
                dict(id="music", provider="spotify", name="Music",
                     url="https://open.spotify.com/", enabled=True, showMiniPlayer=True),
            ], exercise=test_media_panel)
            test_geometry(binary, profile, False, exercise=test_monitor_move)
            test_geometry(binary, profile, False, exercise=test_switcher)
        finally:
            # Only the fresh identifier generated above belongs to this run.
            for location in ("APPDATA", "LOCALAPPDATA"):
                parent = Path(os.environ[location]).resolve()
                path = (parent / identifier).resolve()
                if path.parent == parent and path.name == identifier and path.is_dir():
                    for attempt in range(25):
                        try:
                            shutil.rmtree(path)
                            break
                        except OSError as error:
                            # WebView2 can finish writing caches and retain file
                            # handles briefly after the final host exits.
                            if not path.exists():
                                break
                            if error.winerror not in (2, 3, 5, 32, 145) or attempt == 24:
                                raise
                            time.sleep(0.2)
