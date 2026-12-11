"""Drive the normal packaged UI with X11. Called by smoke-appimage.sh."""

from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import math
import os
from pathlib import Path
import re
import signal
import struct
import subprocess
import sys
from threading import Event, Thread
import time
import wave
from urllib.parse import parse_qs, urlparse


IMAGE = Path(sys.argv[1])
EVIDENCE = Path(sys.argv[2])
DATA = Path(os.environ["XDG_DATA_HOME"]) / "io.github.swiph3l.chatplus-desktop"
STORE = DATA / "settings.json"


def output(*args):
    return subprocess.check_output(args, text=True, stderr=subprocess.DEVNULL).strip()


@contextmanager
def launch(scenario):
    log = EVIDENCE / f"{scenario}.log"
    with log.open("w") as stream:
        process = subprocess.Popen([IMAGE], stdout=stream, stderr=subprocess.STDOUT,
                                   start_new_session=True)
        try:
            yield process
        finally:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGTERM)
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)
                    process.wait()
    pattern = (
        r"(?im)^.*(?:GLIBC[\w.]*.{0,20}not found|symbol lookup error|error while loading "
        r"shared libraries|panicked at|segmentation fault|failed to initialize|[\w-]+-CRITICAL\b).*$"
    )
    failures = re.findall(pattern, log.read_text(errors="replace"))
    if failures:
        raise RuntimeError("\n".join(failures))


def check_alive(process):
    if process.poll() is not None:
        raise RuntimeError(f"AppImage exited prematurely with status {process.returncode}")


def windows():
    result = subprocess.run(["xdotool", "search", "--onlyvisible", "--name", r"Chat\+ Desktop"],
                            capture_output=True, text=True)
    return result.stdout.splitlines()


def observe(process, label, expected, exclude=None):
    deadline = time.monotonic() + 50
    screenshot = EVIDENCE / f"{label}.png"
    transcript = EVIDENCE / f"{label}.txt"
    while time.monotonic() < deadline:
        check_alive(process)
        for window in windows():
            if window == exclude:
                continue
            subprocess.run(["import", "-silent", "-window", window, screenshot],
                           check=True, timeout=8)
            content = output("tesseract", screenshot, "stdout", "-l", "eng", "--psm", "11")
            transcript.write_text(content + "\n")
            if re.search(expected, " ".join(content.split()), re.I):
                return window
        time.sleep(0.6)
    raise RuntimeError(f"{label}: expected rendered text matching {expected!r}, see {transcript}")


def verify_window(window, scenario):
    pid = output("xdotool", "getwindowpid", window)
    executable = Path(f"/proc/{pid}/exe").resolve(strict=True)
    if executable.name != "chatplus-desktop":
        raise RuntimeError(f"Window belongs to {executable}")
    # Request numeric CARDINALs so we can compare the actual X11 artwork.
    prop = output("xprop", "-id", window, "-notype", "-f", "_NET_WM_ICON", "32c", "_NET_WM_ICON")
    values = [int(value) for value in re.findall(r"\d+", prop.partition("=")[2])]
    if values[:2] != [32, 32] or len(values) < 2 + 32 * 32:
        raise RuntimeError("Mapped application window lacks its expected 32x32 icon")
    png = executable.parents[1] / "share/icons/hicolor/32x32/apps/chatplus-desktop.png"
    raw = subprocess.check_output(["convert", png, "-depth", "8", "rgba:-"])
    expected = [(a << 24) | (r << 16) | (g << 8) | b
                for r, g, b, a in struct.iter_unpack("BBBB", raw)]
    icon = values[2:2 + len(expected)]
    # RGB in transparent or translucent pixels may be premultiplied by GTK.
    if any(actual >> 24 != approved >> 24 or (approved >> 24 == 255 and actual != approved)
           for actual, approved in zip(icon, expected)):
        raise RuntimeError("Visible window icon differs from the packaged Chat+ artwork")
    wm_class = output("xprop", "-id", window, "-notype", "WM_CLASS")
    (EVIDENCE / f"{scenario}-window.txt").write_text(
        f"{executable}\n{wm_class}\n_NET_WM_ICON: matched packaged 32x32 PNG\n")
    # The live loader map distinguishes bundled libraries from the host even
    # when AppRun sets search paths that are invisible to a standalone ldd.
    (EVIDENCE / f"{scenario}-maps.txt").write_bytes(Path(f"/proc/{pid}/maps").read_bytes())
    return pid


def verify_service_layout():
    measurements = []

    class Fixture(BaseHTTPRequestHandler):
        def do_GET(self):
            route = urlparse(self.path)
            if route.path == "/size":
                query = parse_qs(route.query)
                measurements.append((int(query["w"][0]), int(query["h"][0])))
                self.send_response(204)
                self.end_headers()
                return
            page = b"""<p>Local geometry fixture</p><script>
              const report = () => fetch('/size?w=' + innerWidth + '&h=' + innerHeight);
              addEventListener('resize', report); report();
            </script>"""
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Content-Length", str(len(page)))
            self.end_headers()
            self.wfile.write(page)

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            values = json.loads(STORE.read_text())
            service = {"id": "geometry", "provider": "mattermost", "name": "Geometry",
                       "url": f"http://127.0.0.1:{server.server_port}/", "enabled": True}
            values["settings"].update(services=[service], activeService=service["id"])
            STORE.write_text(json.dumps(values))
            with launch("geometry") as process:
                main = observe(process, "geometry-initial", "Local geometry fixture")
                for width, height in [(960, 640), (1180, 720)]:
                    output("xdotool", "windowsize", "--sync", main, str(width), str(height))
                    deadline = time.monotonic() + 10
                    while time.monotonic() < deadline:
                        check_alive(process)
                        if measurements:
                            w, h = measurements[-1]
                            # Leave room for the compact rail, native menu and footer.
                            if width - 80 <= w <= width - 40 and height - 90 <= h <= height - 25:
                                break
                        time.sleep(.1)
                    else:
                        raise RuntimeError(f"Incorrect WebKit allocation for {width}x{height}: {measurements}")
                subprocess.run(["import", "-silent", "-window", main, EVIDENCE / "geometry-final.png"],
                               timeout=8, check=True)
                (EVIDENCE / "geometry.json").write_text(json.dumps(measurements) + "\n")
        finally:
            server.shutdown()


def run():
    with launch("fresh") as process:
        window = observe(process, "onboarding", r"Choose the service you want to add first")
        verify_window(window, "onboarding")
    # Seed an ordinary persisted profile, without a network dependency or
    # production credentials. Preserve all unrelated first-run store keys.
    DATA.mkdir(parents=True, exist_ok=True)
    values = json.loads(STORE.read_text()) if STORE.exists() else {}
    service = {"id": "smoke", "provider": "synology-chatplus", "name": "Offline fixture",
               "url": "https://offline.invalid/chat/", "enabled": True, "notifications": False}
    values["settings"] = {"onboardingCompleted": True, "activeService": "smoke", "serviceSchema": 1,
                          "services": [service], "automaticUpdates": True, "language": "en"}
    STORE.write_text(json.dumps(values))
    profile = DATA / "services/smoke"
    profile.mkdir(parents=True, exist_ok=True)
    marker = profile / "session-preservation.txt"
    marker.write_text("synthetic profile data")
    with launch("configured") as process:
        main = observe(process, "offline-workspace",
                       r"network unavailable|offline /|(?:could not|cannot|can.t|unable to|failed to) "
                       r"(?:connect|resolve|reach)|error resolving|server not found")
        pid = verify_window(main, "workspace")
        subprocess.run(["xdotool", "windowfocus", "--sync", main, "key", "--clearmodifiers",
                        "ctrl+comma"], check=True, timeout=6)
        observe(process, "settings", r"Appearance|Minimize to tray", exclude=main)
        # AppImageHub observes for eleven seconds. Catch delayed termination,
        # disappearing windows and repeated WebKit crashes on the same screen.
        web_processes = set()
        for _ in range(12):
            check_alive(process)
            if main not in windows() or output("xdotool", "getwindowpid", main) != pid:
                raise RuntimeError("Original workspace disappeared or restarted")
            for child in Path("/proc").glob("[0-9]*/stat"):
                try:
                    stat = child.read_text()
                except (FileNotFoundError, PermissionError, ProcessLookupError):
                    continue
                fields = stat[stat.rfind(")") + 2:].split()
                if fields[3] == str(process.pid) and "(WebKitWebProces" in stat:
                    web_processes.add(child.parent.name)
            time.sleep(1)
        (EVIDENCE / "renderer-pids.txt").write_text("\n".join(sorted(web_processes)) + "\n")
        if not web_processes:
            raise RuntimeError("No live WebKit renderer observed during the stability check")
        if len(web_processes) > 5:
            raise RuntimeError(f"Unexpected WebKit renderer churn: {sorted(web_processes)}")
    saved = json.loads(STORE.read_text())["settings"]
    if not any(s["id"] == service["id"] and s["url"] == service["url"] for s in saved["services"]):
        raise RuntimeError("Offline startup lost the configured account")
    if marker.read_text() != "synthetic profile data":
        raise RuntimeError("Offline startup cleared the service profile")
    verify_service_layout()
    print("Observed rendered onboarding, offline workspace and Settings with the original process.")


def verify_embedded_navigation():
    """Run in the smoke harness's isolated XDG profile, X11 display and loopback network."""
    events = set()
    attach = Event()
    guard_started = Event()
    popup_check = Event()
    popup_redirect = Event()
    audio_ended = Event()
    video_painted = Event()
    attachment_requests = []
    expired_attachment = Event()
    attachment_bytes = b"Chat+ WebKit test attachment\x00\x01\xff"
    guard = ""
    download_popup = False
    sample = io.BytesIO()
    with wave.open(sample, "wb") as wav:
        wav.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
        wav.writeframes(b"".join(struct.pack("<h", int(1200 * math.sin(i * 2 * math.pi * 440 / 8000)))
                                 for i in range(2400)))

    class Fixture(BaseHTTPRequestHandler):
        def do_GET(self):
            route = urlparse(self.path).path
            if self.server is provider and route == "/":
                # After the nested frame renders, exercise ordinary top-level
                # routing independently in each fresh process.
                action = {
                    "": "",
                    "get": f"location.assign('{other}/outside')",
                    "redirect": "location.assign('/redirect-out')",
                    "post": f"const f=document.createElement('form'); f.method='post'; f.action='{other}/outside'; document.body.append(f); f.submit()",
                }[guard]
                body = f"""<title>Navigation fixture</title><body style="margin:0">
                    <a style="display:block;width:100%;height:100px" href="{other}/outside">Open link</a>
                    <a style="display:block;width:100%;height:100px" href="/auth" target="serviceAuth">Service window</a>
                    <a style="display:block;width:100%;height:85px" href="/fixture-download?ticket=test">Save attachment</a>
                    <button style="position:absolute;right:0;top:0;width:180px;height:95px"
                        onclick="document.querySelector('audio').play(); document.querySelector('video').play()">Play sample</button>
                    <audio preload="none" src="/sample.wav" onended="if(this.currentTime >= 0.25) fetch('/audio-ended')"></audio>
                    <video preload="none" width="32" height="32" muted playsinline src="/sample.webm"></video>
                    <canvas width="1" height="1" hidden></canvas>
                    <iframe></iframe><script>
                    const clip = document.querySelector('video');
                    clip.addEventListener('ended', () => {{
                      const ctx = document.querySelector('canvas').getContext('2d');
                      ctx.drawImage(clip, 0, 0, 1, 1);
                      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
                      if (clip.currentTime >= 0.5 && g > 150 && r < 50 && b < 50) fetch('/video-painted');
                    }});
                    if ({json.dumps(bool(guard))}) addEventListener('message', e => {{
                      if (e.origin === '{other}' && e.data === 'painted')
                        fetch('/guard-start').then(() => {{ {action} }});
                    }});
                    fetch('/attach').then(() => {{
                      document.querySelector('iframe').src='{other}/embed/player';
                    }})</script>""".encode()
            elif self.server is provider and route == "/request-file":
                self.send_response(302)
                self.send_header("Location", "/fixture-download?ticket=test")
                self.end_headers()
                return
            elif self.server is provider and route == "/expired-file":
                # Expired signed URLs can return an error body under an attachment header.
                self.send_response(403)
                self.send_header("Content-Disposition", 'attachment; filename="chatplus-attachment-expired.bin"')
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Length", "7")
                self.end_headers()
                self.wfile.write(b"expired")
                expired_attachment.set()
                return
            elif self.server is provider and route == "/fixture-download":
                # Only the original account session and complete query can fetch this response.
                if ("download_fixture=allowed" not in self.headers.get("Cookie", "").split("; ")
                        or self.path != "/fixture-download?ticket=test"):
                    self.send_error(403)
                    return
                attachment_requests.append(route)
                self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Disposition", 'attachment; filename="chatplus-attachment.bin"')
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(attachment_bytes)))
                self.end_headers()
                self.wfile.write(attachment_bytes)
                return
            elif self.server is provider and route == "/sample.wav":
                body = sample.getvalue()
            elif self.server is provider and route == "/sample.webm":
                # One second of 32 x 32 solid green, generated with videotestsrc
                # pattern=green, vp8enc and webmmux. No network media is required.
                body = Path(__file__).with_name("green-vp8.webm").read_bytes()
            elif self.server is provider and route == "/video-painted":
                video_painted.set()
                body = b""
            elif self.server is provider and route == "/audio-ended":
                audio_ended.set()
                body = b""
            elif self.server is provider and route == "/auth" and download_popup:
                body = b"""<a style="position:fixed;inset:0" href="/request-file">Download file</a>
                           <a style="position:fixed;left:0;top:160px;width:220px;height:80px"
                              href="/expired-file?ticket=stale" download>Expired attachment</a>"""
            elif self.server is provider and route == "/auth":
                body = f"""<a style="position:fixed;inset:0" href="{other}/outside">Help link</a>
                    <script>fetch('/popup-ready').then(() => location.assign('/popup-redirect'))</script>""".encode()
            elif self.server is provider and route == "/popup-ready":
                popup_check.wait(30)
                body = b""
            elif self.server is provider and route == "/guard-start":
                guard_started.set()
                body = b""
            elif self.server is provider and route in ("/redirect-out", "/popup-redirect"):
                if route == "/popup-redirect":
                    popup_redirect.set()
                self.send_response(302)
                self.send_header("Location", f"{other}/outside")
                self.end_headers()
                return
            elif self.server is provider and route == "/attach":
                attach.wait(30)
                body = b""
            elif self.server is media and route == "/embed/player":
                body = b'<iframe src="/redirect"></iframe>'
            elif self.server is media and route == "/redirect":
                self.send_response(302)
                self.send_header("Location", "/nested")
                self.end_headers()
                return
            elif self.server is media and route == "/nested":
                body = b"""<img src="/poster.gif" onload="fetch('/rendered').then(() => top.postMessage('painted','*'))">"""
            elif self.server is media and route == "/poster.gif":
                body = bytes.fromhex("47494638396101000100800000ffffff0000002c00000000010001000002024401003b")
            elif self.server is media and route in ("/rendered", "/outside"):
                body = b""
            else:
                self.send_error(404)
                return
            if self.server is media:
                events.add(route)
            self.send_response(200)
            if self.server is provider and route == "/":
                self.send_header("Set-Cookie", "download_fixture=allowed; Path=/; HttpOnly; SameSite=Strict")
            self.send_header("Content-Type", {"/poster.gif": "image/gif", "/sample.wav": "audio/wav",
                                              "/sample.webm": "video/webm"}.get(route, "text/html"))
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            events.add(self.path)
            self.send_response(204)
            self.end_headers()

        def log_message(self, *_):
            pass

    def prompts():
        return subprocess.run(["xdotool", "search", "--onlyvisible", "--name", "^Open external link"],
                              capture_output=True, text=True).stdout.splitlines()

    def pickers():
        return subprocess.run(["xdotool", "search", "--onlyvisible", "--name", "^Save attachment as$"],
                              capture_output=True, text=True).stdout.splitlines()

    def attachment_picker(process, window, x, y, save_to=None):
        output("xdotool", "mousemove", "--window", window, str(x), str(y), "click", "1")

        deadline = time.monotonic() + 12
        while not pickers() and time.monotonic() < deadline:
            check_alive(process)
            time.sleep(.1)
        shown = pickers()
        assert len(shown) == 1, (
            f"Expected one native Save As dialog, saw {len(shown)} "
            f"after {len(attachment_requests)} authenticated attachment request(s). "
            f"Files with the suggested name under the synthetic home: "
            f"{len(list(Path.home().rglob('chatplus-attachment.bin')))}"
        )
        output("xdotool", "windowfocus", "--sync", shown[0])
        if save_to:
            output("xdotool", "key", "ctrl+l", "ctrl+a")
            output("xdotool", "type", "--clearmodifiers", str(save_to))
            output("xdotool", "key", "Return")
        else:
            output("xdotool", "key", "Escape")
        deadline = time.monotonic() + 12
        def pending():
            return pickers() or (save_to and
                                 (not save_to.exists() or save_to.stat().st_size != len(attachment_bytes)))

        while pending() and time.monotonic() < deadline:
            check_alive(process)
            time.sleep(.1)
        assert not pickers(), "The native attachment dialog remained open"

    def unexpected_files(main):
        pid = output("xdotool", "getwindowpid", main)
        working_dir = Path(f"/proc/{pid}/cwd").resolve(strict=True)
        return (list(Path.home().rglob("chatplus-attachment*.bin"))
                + list(working_dir.glob("chatplus-attachment*.bin")))

    with ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as provider, ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as media:
        other = f"http://127.0.0.1:{media.server_port}"
        for server in (media, provider):
            Thread(target=server.serve_forever, daemon=True).start()
        try:
            service = {"id": "frames", "provider": "mattermost", "name": "Frame fixture",
                       "url": f"http://127.0.0.1:{provider.server_port}/", "enabled": True}
            DATA.mkdir(parents=True, exist_ok=True)
            if STORE.exists():
                raise RuntimeError("The navigation check requires a fresh synthetic profile")
            STORE.write_text(json.dumps({"settings": {"onboardingCompleted": True, "serviceSchema": 1,
                "services": [service], "activeService": "frames", "externalLinks": True, "language": "en",
                "automaticUpdates": False, "desktopNotifications": False}}))
            with launch("navigation") as process:
                main = observe(process, "frame-provider", "Open link")
                attach.set()
                deadline = time.monotonic() + 10
                while "/rendered" not in events and time.monotonic() < deadline:
                    check_alive(process)
                    if prompts():
                        raise RuntimeError("Ordinary cross-origin iframe opened the native external-link prompt")
                    time.sleep(.1)
                assert "/rendered" in events, f"Nested GIF did not render. Media requests: {sorted(events)}"
                assert not prompts(), "Unexpected external-link confirmation before the user clicked"
                def verify_link(window, x, y):
                    output("xdotool", "mousemove", "--window", window, x, y, "click", "1")
                    deadline = time.monotonic() + 8
                    while not prompts() and time.monotonic() < deadline:
                        time.sleep(.1)
                    shown = prompts()
                    assert len(shown) == 1, "Explicit external link did not open one confirmation"
                    output("xdotool", "windowfocus", "--sync", shown[0], "key", "Escape")
                    deadline = time.monotonic() + 8
                    while prompts() and time.monotonic() < deadline:
                        time.sleep(.1)
                    assert not prompts() and "/outside" not in events, "Cancel did not retain the provider"

                geometry = output("xdotool", "getwindowgeometry", "--shell", main)
                width = int(re.search(r"^WIDTH=(\d+)$", geometry, re.MULTILINE).group(1))
                output("xdotool", "mousemove", "--window", main, str(width - 85), "55", "click", "1")
                assert audio_ended.wait(15), "The bundled media runtime did not finish playing the PCM fixture"
                assert video_painted.wait(10), "The packaged WebView did not decode and paint the VP8 clip"
                print("The packaged WebView finished the PCM sample and painted the generated green VP8 clip.")
                verify_link(main, "230", "50")
                output("xdotool", "windowfocus", "--sync", main)
                output("xdotool", "mousemove", "--window", main, "230", "160", "click", "1")
                popup = observe(process, "frame-related", "Help link", exclude=main)
                verify_link(popup, "130", "100")
                popup_check.set()
                assert popup_redirect.wait(8), "Related window did not exercise the redirect"
                deadline = time.monotonic() + 2
                while time.monotonic() < deadline:
                    check_alive(process)
                    assert not prompts() and "/outside" not in events, "Related external redirect escaped"
                    time.sleep(.1)
                print("Cross-origin embed, nested redirect and GIF rendered. Main and related external links each prompted once; Escape dismissed them.")
            # Start a new browser session so the file navigation cannot cancel a pending
            # fetch used by the independent authentication-redirect fixture.
            download_popup = True
            with launch("attachment") as process:
                main = observe(process, "attachment-source", "Save attachment")
                attachment_picker(process, main, 230, 245)
                assert len(attachment_requests) == 1, "Expected one authenticated transfer before cancel"
                assert not unexpected_files(main), "Cancel wrote the proposed file to HOME or the app working directory"
                output("xdotool", "mousemove", "--window", main, "230", "160", "click", "1")
                popup = observe(process, "attachment-related", "Download file", exclude=main)
                saved_attachment = Path.home() / "native-download.bin"
                attachment_picker(process, popup, 130, 100, saved_attachment)
                assert len(attachment_requests) == 2, "Native save restarted the authenticated request"
                assert saved_attachment.read_bytes() == attachment_bytes, "The related window saved unexpected bytes"
                assert not unexpected_files(main), "Saving to a chosen path also created a file at an unchosen location"
                output("xdotool", "mousemove", "--window", popup, "110", "200", "click", "1")
                assert expired_attachment.wait(8), "The expired attachment fixture did not receive a request"
                deadline = time.monotonic() + 2
                while time.monotonic() < deadline:
                    check_alive(process)
                    assert not pickers(), "An expired attachment offered the error body for saving"
                    time.sleep(.1)
                assert not unexpected_files(main), "An expired attachment wrote a file"
                print("Main-view cancel, redirected related-window save, and expired attachment rejection passed.")
            download_popup = False
            for guard in ("get", "post", "redirect"):
                guard_started.clear()
                attach.clear()
                events.clear()
                with launch(f"navigation-{guard}") as process:
                    observe(process, f"frame-{guard}", "Open link")
                    attach.set()
                    assert guard_started.wait(15), f"{guard}: frame did not reach the navigation check"
                    deadline = time.monotonic() + 2
                    while time.monotonic() < deadline:
                        check_alive(process)
                        assert "/outside" not in events, f"{guard}: external server received a top-level request"
                        assert not prompts(), f"{guard}: automatic navigation opened a confirmation"
                        time.sleep(.1)
                    print(f"Automatic {guard}: zero external destination requests and zero visible confirmations.")
        finally:
            media.shutdown()
            provider.shutdown()


if __name__ == "__main__":
    if "--navigation" in sys.argv[3:]:
        verify_embedded_navigation()
    else:
        run()
