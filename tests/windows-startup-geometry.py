"""Exercise saved maximized startup in a newly built, isolated Windows app."""

import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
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


def assert_workspace(host):
    _, _, width, height = bounds(host, host)
    dpi = user32.GetDpiForWindow(host)
    rail = (56 * dpi + 48) // 96
    footer = (30 * dpi + 48) // 96
    expected = (rail, 0, width - rail, height - footer)
    controllers = [
        bounds(child, host) for child in windows(host)
        if class_name(child) == "WRY_WEBVIEW" and user32.IsWindowVisible(child)
    ]
    assert (0, 0, width, height) in controllers, (width, height, controllers)
    assert expected in controllers, (expected, controllers)
    print(f"Host {width}x{height}, {dpi} DPI, service {expected}")


def test_geometry(binary, profile, maximized, tray=False):
    # An unreachable fixture also covers startup before the provider is ready.
    service = dict(id="fixture", provider="synology-chatplus", name="Fixture",
                   url="http://127.0.0.1:9/", enabled=True)
    settings = dict(onboardingCompleted=True, serviceSchema=1, activeService="fixture",
                    services=[service], automaticUpdates=False, closeToTray=False)
    (profile / "settings.json").write_text(json.dumps({"settings": settings}))
    state = dict(width=920, height=610, x=30, y=30, prev_x=30, prev_y=30,
                 maximized=maximized, visible=True, decorated=True, fullscreen=False)
    (profile / ".window-state.json").write_text(json.dumps({"main": state}))
    app = subprocess.Popen([binary, *(["--start-in-tray"] if tray else [])])
    host = None
    try:
        if tray:
            # Wait for the hidden workspace and provider controller before
            # exercising the same restore path as a second desktop launch.
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline and app.poll() is None:
                ready = False
                for window in windows():
                    owner = wintypes.DWORD()
                    user32.GetWindowThreadProcessId(window, ctypes.byref(owner))
                    if owner.value != app.pid:
                        continue
                    controllers = [c for c in windows(window) if class_name(c) == "WRY_WEBVIEW"]
                    if len(controllers) >= 2:
                        assert not presented(window), "Tray launch exposed the workspace"
                        ready = True
                        break
                if ready:
                    break
                time.sleep(0.05)
            else:
                raise AssertionError("Tray startup did not initialize the hidden service")
            subprocess.Popen([binary]).wait(timeout=12)
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline and app.poll() is None:
            for window in windows():
                owner = wintypes.DWORD()
                user32.GetWindowThreadProcessId(window, ctypes.byref(owner))
                if owner.value == app.pid and presented(window) and bounds(window, window)[2] >= 800:
                    host = window
                    break
            if host:
                break
            time.sleep(0.01)
        assert host, "Timed out waiting for the first visible workspace"
        assert bool(user32.IsZoomed(host)) == maximized
        assert_workspace(host)
    finally:
        if host:
            user32.PostMessageW(host, 0x0010, 0, 0)
        try:
            app.wait(timeout=5)
        except subprocess.TimeoutExpired:
            app.terminate()
            app.wait()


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
        binary = target / "debug/chatplus-desktop.exe"
        profile.mkdir()
        try:
            for maximized in (True, False):
                test_geometry(binary, profile, maximized)
            test_geometry(binary, profile, True, tray=True)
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
                        except PermissionError:
                            # WebView2 can briefly retain profile handles after host exit.
                            if attempt == 24:
                                raise
                            time.sleep(0.2)
