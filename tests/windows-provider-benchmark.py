"""Measure a Windows benchmark build with a new, dedicated Tauri identifier."""

import argparse
import ctypes
import importlib.util
import json
import os
from pathlib import Path
import re
import socket
import statistics
import subprocess
import threading
import time
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("geometry", ROOT / "tests/windows-startup-geometry.py")
geometry = importlib.util.module_from_spec(spec)
spec.loader.exec_module(geometry)


class Fixture(BaseHTTPRequestHandler):
    def do_GET(self):
        body = b"<!doctype html><title>Fixture</title><main>Local test workspace</main>"
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


def workspace(pid, hidden=False):
    for window in geometry.windows():
        owner = geometry.wintypes.DWORD()
        geometry.user32.GetWindowThreadProcessId(window, ctypes.byref(owner))
        if (owner.value == pid and geometry.presented(window) != hidden
                and geometry.bounds(window, window)[2] >= 800 and controllers(window)):
            return window


def controllers(host):
    return [c for c in geometry.windows(host) if geometry.class_name(c) == "WRY_WEBVIEW"]


def until(action, description):
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        result = action()
        if result:
            return result
        time.sleep(0.01)
    raise RuntimeError(description)


def click_rail(host, entry):
    # Address only the test shell's renderer. A native service child has a
    # smaller client area starting to the right of the rail.
    width = geometry.bounds(host, host)[2]
    shell = next(c for c in controllers(host) if geometry.bounds(c, host)[2] == width)
    widget = next(c for c in geometry.windows(shell) if geometry.class_name(c) == "Chrome_RenderWidgetHostHWND")
    dpi = geometry.user32.GetDpiForWindow(host)
    x = round(25 * dpi / 96)
    y = round((80 + 46 * entry) * dpi / 96)
    point = (y << 16) | x
    for message, flags in [(0x0200, 0), (0x0201, 1), (0x0202, 0)]:
        assert geometry.user32.PostMessageW(widget, message, flags, point)


def collect(args, profile, name, services, switches=0):
    settings_path = profile / "settings.json"
    prefs = dict(services=services, activeService=services[0]["id"] if services else None,
                 serviceSchema=1, onboardingCompleted=True, automaticUpdates=False, closeToTray=False,
                 minimizeToTray=False, language="en")
    settings_path.write_text(json.dumps({"settings": prefs}), encoding="utf-8")
    state = dict(width=920, height=610, x=30, y=30, prev_x=30, prev_y=30,
                 maximized=False, visible=True, decorated=True, fullscreen=False)
    (profile / ".window-state.json").write_text(json.dumps({"main": state}))
    start = time.monotonic()
    tray = name == "tray"
    app = subprocess.Popen([args.binary, *(["--start-in-tray"] if tray else [])], creationflags=subprocess.CREATE_NO_WINDOW,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    host = None
    try:
        host = until(lambda: workspace(app.pid, tray), "No test workspace in expected state")
        latency = round((time.monotonic() - start) * 1000)
        expected = 1 if name == "media" else 1 + len(services)
        until(lambda: len(controllers(host)) == expected, f"Expected {expected} fixture controllers")
        minimized = name == "minimized"
        if minimized:
            geometry.user32.ShowWindow(host, 6)  # SW_MINIMIZE
            until(lambda: geometry.user32.IsIconic(host), "Workspace did not minimize")
        time.sleep(2)
        capture_dir = args.output / name
        duration = args.idle_seconds if name == "extended-idle" else 12
        command = ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
                   str(ROOT / "scripts/profile-process-tree.ps1"), "-RootProcessId", str(app.pid),
                   "-DurationSeconds", str(duration), "-SampleIntervalSeconds", "2",
                   "-OutputDirectory", str(capture_dir), "-Scenario", "switching" if switches else "tray" if tray else "idle",
                   "-WindowState", "tray" if tray else "minimized" if minimized else "foreground", "-ServiceCount", str(len(services)),
                   "-AccountCount", "0", "-SwitchesPerformed", str(switches)]
        sampler = subprocess.Popen(command, stdout=subprocess.DEVNULL)
        switch_ms = []
        if switches:
            until(lambda: capture_dir.exists(), "Profiler did not start")
            for n in range(switches):
                row = (n + 1) % 2
                switch_start = time.monotonic()
                click_rail(host, row)
                selected = services[row]["id"]
                def active():
                    try:
                        return json.loads(settings_path.read_text(encoding="utf-8-sig"))["settings"]["activeService"] == selected
                    except (OSError, ValueError):
                        return False
                until(active, f"Fixture rail did not activate row {row}")
                switch_ms.append(round((time.monotonic() - switch_start) * 1000, 1))
                time.sleep(0.55)
        if sampler.wait(timeout=duration + 30):
            raise RuntimeError("Process sampler failed")
        actual = len(controllers(host))
        assert actual == expected, (actual, expected)
        raw = json.loads((capture_dir / "samples.json").read_text(encoding="utf-8-sig"))
        values = [s["total"] for s in raw if s["total"]["complete"]]
        assert len(values) >= 3, "Insufficient complete process-tree samples"
        cpu = [v["cpuPercent"] for v in values if v["cpuPercent"] is not None]
        return dict(scenario=name, workspaceReadyMs=latency, controllers=actual, verifiedSwitches=switches,
                    switchMedianMs=statistics.median(switch_ms) if switch_ms else None,
                    complete=len(values), samples=len(raw),
                    medianProcesses=statistics.median(v["processCount"] for v in values),
                    medianPrivateMiB=round(statistics.median(v["privateBytes"] for v in values) / 2**20, 1),
                    medianWorkingSetMiB=round(statistics.median(v["workingSetBytes"] for v in values) / 2**20, 1),
                    deltaPrivateMiB=round((values[-1]["privateBytes"]-values[0]["privateBytes"])/2**20, 1),
                    medianCpuPercent=round(statistics.median(cpu), 4))
    finally:
        close(app, host)


def close(app, host):
    if host:
        geometry.user32.PostMessageW(host, 0x0010, 0, 0)
    try:
        app.wait(timeout=5)
    except subprocess.TimeoutExpired:
        app.terminate()
        app.wait(timeout=5)


def capture_media(args, profile):
    # This separate process runs after all samples. Only its synthetic local
    # shell gets a temporary loopback DevTools listener.
    prefs = dict(services=media_services(), activeService="fixture-tiktok", serviceSchema=1,
                 onboardingCompleted=True, automaticUpdates=False, closeToTray=False, language="en")
    (profile / "settings.json").write_text(json.dumps({"settings": prefs}), encoding="utf-8")
    state = dict(width=920, height=610, x=30, y=30, prev_x=30, prev_y=30,
                 maximized=False, visible=True, decorated=True, fullscreen=False)
    (profile / ".window-state.json").write_text(json.dumps({"main": state}))
    with socket.socket() as reservation:
        reservation.bind(("127.0.0.1", 0))
        port = str(reservation.getsockname()[1])
    env = dict(os.environ, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=
               f"--remote-debugging-address=127.0.0.1 --remote-debugging-port={port}")
    app = subprocess.Popen([args.binary], env=env, creationflags=subprocess.CREATE_NO_WINDOW,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    host = None
    try:
        host = until(lambda: workspace(app.pid), "No capture workspace")
        subprocess.run(["node", str(ROOT / "tests/windows-provider-capture.mjs"),
                        port, str(args.output.resolve())], check=True, timeout=50)
    finally:
        close(app, host)


def live_video(args, profile, url):
    prefs = dict(serviceSchema=1, onboardingCompleted=True, activeService="fixture-tiktok",
                 automaticUpdates=False, closeToTray=False, desktopNotifications=True, language="en",
                 services=[
                     dict(id="fixture-tiktok", name="TikTok", provider="tiktok", url="https://www.tiktok.com/",
                          enabled=True, tiktokExperimental=True, pauseBackgroundVideo=True, muteAudio=True),
                     dict(id="fixture-spotify", name="Spotify", provider="spotify", url="https://open.spotify.com/",
                          enabled=True),
                     dict(id="fixture-nas", name="Local fixture", provider="mattermost", url=url, enabled=True,
                          notifications=True, loadOnDemand=True)])
    (profile / "settings.json").write_text(json.dumps({"settings": prefs}), encoding="utf-8")
    env = dict(os.environ, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=
               "--remote-debugging-address=127.0.0.1 --remote-debugging-port=0")
    app = subprocess.Popen([args.binary], env=env, creationflags=subprocess.CREATE_NO_WINDOW,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    host = None
    try:
        host = until(lambda: workspace(app.pid), "No capture workspace")
        subprocess.run(["node", str(ROOT / "tests/windows-tiktok-playback.mjs"),
                        str(Path(os.environ["LOCALAPPDATA"]) / args.identifier),
                        str(app.pid), str(args.output.resolve())], cwd=ROOT, timeout=160, check=True)
    finally:
        close(app, host)


def media_services():
    return [
        dict(id="fixture-tiktok", name="TikTok Messages", provider="tiktok", enabled=True,
             tiktokExperimental=True, loadOnDemand=True, url="https://www.tiktok.com/messages"),
        dict(id="fixture-spotify", name="Spotify", provider="spotify", enabled=True,
             loadOnDemand=True, url="https://open.spotify.com/"),
    ]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", required=True, type=Path)
    parser.add_argument("--identifier", required=True)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--media", action="store_true")
    parser.add_argument("--screenshots", action="store_true", help="Capture local media landings after sampling")
    parser.add_argument("--screenshots-only", action="store_true", help="Capture local media landings in a fresh test profile")
    parser.add_argument("--live-tiktok-only", action="store_true", help="Open the public full site in a new muted test profile and measure playing and hidden video")
    parser.add_argument("--idle-seconds", type=int, default=120, choices=range(12, 14401), metavar="12..14400")
    args = parser.parse_args()
    if not re.fullmatch(r"io\.github\.swiph3l\.chatplus-desktop\.bench[a-z0-9]+(?:-[0-9]+)?", args.identifier):
        parser.error("Use a new benchmark-only identifier")
    if args.identifier.encode("ascii") not in args.binary.read_bytes():
        parser.error("The executable does not contain this benchmark identifier")
    profile = Path(os.environ["APPDATA"]) / args.identifier
    if any((Path(os.environ[key]) / args.identifier).exists() for key in ["APPDATA", "LOCALAPPDATA"]):
        parser.error("Benchmark identifier must have no existing user data")
    args.output.mkdir(parents=True, exist_ok=False)
    profile.mkdir()
    geometry.user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
    server = ThreadingHTTPServer(("127.0.0.1", 0), Fixture)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_port}/"
    fixtures = [dict(id="fixture-" + row, provider="mattermost", name="Fixture " + row,
                     url=url + row + "/", enabled=True) for row in ["a", "b"]]
    synology = [dict(id="fixture-nas", provider="synology-chatplus", name="Test NAS", url=url, enabled=True)]
    scenarios = [("empty", [], 0), ("synology", synology, 0), ("switching", fixtures, 12),
                 ("minimized", synology, 0), ("tray", synology, 0), ("extended-idle", [], 0)]
    for count in (5, 10):
        accounts = [dict(fixtures[0], id=f"fixture-{n}", name=f"Fixture {n}", url=f"{url}{n}/")
                    for n in range(count)]
        scenarios.append((f"profiles-{count}", accounts, 0))
    if args.media:
        scenarios.append(("media", media_services(), 0))
    results = []
    try:
        if args.screenshots_only:
            capture_media(args, profile)
            sys.exit(0)
        if args.live_tiktok_only:
            live_video(args, profile, url)
            sys.exit(0)
        for scenario in scenarios:
            result = collect(args, profile, *scenario)
            results.append(result)
            print(json.dumps(result), flush=True)
            (args.output / "summary.json").write_text(json.dumps(results, indent=2))
        if args.media and args.screenshots:
            capture_media(args, profile)
    finally:
        server.shutdown()
