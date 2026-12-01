"""Windows-only acceptance helper. Requires pycaw and psutil in the QA Python environment."""
import ctypes
from ctypes import wintypes
import json
import os
import shutil
import subprocess
import uuid
from pathlib import Path
import sys
import threading
import time

user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
handle = wintypes.HANDLE
user32.CreateDesktopW.restype = handle
user32.OpenInputDesktop.restype = handle
user32.GetThreadDesktop.restype = handle
user32.GetUserObjectInformationW.argtypes = [handle, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)]
user32.CloseDesktop.argtypes = [handle]
kernel32.CloseHandle.argtypes = [handle]


def desktop_name(desktop):
    name, size = ctypes.create_unicode_buffer(256), wintypes.DWORD()
    if not desktop or not user32.GetUserObjectInformationW(desktop, 2, name, ctypes.sizeof(name), ctypes.byref(size)):
        raise ctypes.WinError(ctypes.get_last_error())
    return name.value


def assert_private_desktop():
    expected = os.environ.get("CHATPLUS_SPOTIFY_TEST_DESKTOP", "")
    current = desktop_name(user32.GetThreadDesktop(kernel32.GetCurrentThreadId()))
    visible = user32.OpenInputDesktop(0, False, 1)
    try:
        assert expected.startswith("ChatPlusSpotifyQA-") and current == expected and current != desktop_name(visible)
    finally:
        if visible:
            user32.CloseDesktop(visible)
    return True


def run_private():
    class Startup(ctypes.Structure):
        _fields_ = [("cb", wintypes.DWORD), ("reserved", wintypes.LPWSTR),
                    ("desktop", wintypes.LPWSTR), ("title", wintypes.LPWSTR),
                    ("x", wintypes.DWORD), ("y", wintypes.DWORD), ("width", wintypes.DWORD),
                    ("height", wintypes.DWORD), ("columns", wintypes.DWORD), ("rows", wintypes.DWORD),
                    ("attributes", wintypes.DWORD), ("flags", wintypes.DWORD), ("show", wintypes.WORD),
                    ("reserved_size", wintypes.WORD), ("reserved_ptr", ctypes.c_void_p),
                    ("stdin", handle), ("stdout", handle), ("stderr", handle)]

    class Process(ctypes.Structure):
        _fields_ = [("process", handle), ("thread", handle), ("pid", wintypes.DWORD), ("tid", wintypes.DWORD)]

    name = "ChatPlusSpotifyQA-" + uuid.uuid4().hex
    target = user32.CreateDesktopW(name, None, None, 0, 0x10000000, None)
    if not target:
        raise ctypes.WinError(ctypes.get_last_error())
    startup, process = Startup(), Process()
    startup.cb, startup.desktop = ctypes.sizeof(startup), "WinSta0\\" + name
    os.environ["CHATPLUS_SPOTIFY_TEST_DESKTOP"] = name
    node = shutil.which("node")
    command = ctypes.create_unicode_buffer(subprocess.list2cmdline(
        [node, str(Path(__file__).with_name("windows-spotify-playback.mjs")), sys.argv[2]]))
    try:
        if not kernel32.CreateProcessW(node, command, None, None, False, 0x08000000, None, None,
                ctypes.byref(startup), ctypes.byref(process)):
            raise ctypes.WinError(ctypes.get_last_error())
        kernel32.WaitForSingleObject(handle(process.process), wintypes.DWORD(0xffffffff))
        code = wintypes.DWORD()
        kernel32.GetExitCodeProcess(handle(process.process), ctypes.byref(code))
        return code.value
    finally:
        for item in (process.thread, process.process):
            if item:
                kernel32.CloseHandle(item)
        user32.CloseDesktop(target)


if sys.argv[1] == "--run":
    sys.exit(run_private())
if sys.argv[1] == "--verify-desktop":
    print(json.dumps(assert_private_desktop()))
    sys.exit(0)

assert_private_desktop()
import comtypes
import psutil
from pycaw.pycaw import AudioUtilities, IAudioMeterInformation


PID = int(sys.argv[1])
PROFILE = Path(sys.argv[2]).resolve()
host = psutil.Process(PID)
lock = threading.Lock()
samples = []
phase = None


def main_window():
    found = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def visit(hwnd, _):
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value == PID:
            title = ctypes.create_unicode_buffer(256)
            user32.GetWindowTextW(hwnd, title, len(title))
            if title.value == "Chat+ Desktop":
                found.append(hwnd)
        return True

    user32.EnumWindows(visit, 0)
    if len(found) != 1:
        raise RuntimeError("The isolated application's main window was not found")
    return found[0]


def owned(process, children):
    for ancestor in [process, *process.parents()]:
        if ancestor.pid not in children:
            break
        for arg in ancestor.cmdline():
            if arg.startswith("--user-data-dir=") and Path(arg.split("=", 1)[1]).resolve() == PROFILE:
                return True
    return False


def monitor():
    comtypes.CoInitialize()
    try:
        while host.is_running():
            started = time.monotonic()
            peak = None
            try:
                children = {p.pid for p in host.children(recursive=True)}
                for session in AudioUtilities.GetAllSessions():
                    if session.ProcessId in children and owned(psutil.Process(session.ProcessId), children):
                        value = session._ctl.QueryInterface(IAudioMeterInformation).GetPeakValue()
                        peak = max(peak or 0, value)
            except (psutil.Error, OSError, comtypes.COMError):
                pass
            with lock:
                if phase:
                    samples.append((phase, time.monotonic(), peak))
            time.sleep(max(0.01, .15 - (time.monotonic() - started)))
    finally:
        comtypes.CoUninitialize()


def readings(name):
    with lock:
        captured = [(when, peak) for step, when, peak in samples if step == name]
    audible = [value is not None and value > .0001 for _, value in captured]
    gaps = [b[0] - a[0] for a, b in zip(captured, captured[1:])]
    return {"samples": len(captured), "detected": sum(v is not None for _, v in captured),
            "audible": sum(audible), "maxPeak": round(max((v or 0 for _, v in captured), default=0), 6),
            "maxIntervalMs": round(max(gaps, default=0) * 1000),
            "spanMs": round((captured[-1][0] - captured[0][0]) * 1000) if captured else 0}


threading.Thread(target=monitor, daemon=True).start()
for line in sys.stdin:
    try:
        command = json.loads(line)
        action = command["action"]
        value = True
        if action == "stage":
            with lock:
                phase = command["name"]
        elif action == "read":
            value = readings(command["name"])
        elif action == "window":
            hwnd = main_window()
            requested = command.get("state")
            if requested == "minimize":
                user32.ShowWindowAsync(hwnd, 6)
            elif requested == "restore":
                user32.ShowWindowAsync(hwnd, 9)
            elif requested == "tray":
                user32.PostMessageW(hwnd, 0x0010, 0, 0)
            value = {"visible": bool(user32.IsWindowVisible(hwnd)), "minimized": bool(user32.IsIconic(hwnd))}
        else:
            raise ValueError("Unknown observation")
        print(json.dumps({"value": value}), flush=True)
    except Exception as error:
        print(json.dumps({"error": str(error)}), flush=True)
