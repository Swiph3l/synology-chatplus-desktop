"""Record a signed-out public Spotify preview in WKWebView on a hosted Mac."""

from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import platform
import subprocess
import tempfile
from threading import Thread


HERE = Path(__file__).resolve().parent


@contextmanager
def fixture():
    html = (HERE / "macos-spotify-preview.html").read_bytes()

    class Site(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path != "/":
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(html)))
            self.end_headers()
            self.wfile.write(html)

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Site) as site:
        Thread(target=site.serve_forever, daemon=True).start()
        try:
            yield f"http://127.0.0.1:{site.server_port}/"
        finally:
            site.shutdown()


def main():
    if platform.system() != "Darwin":
        raise SystemExit("Run this native observation on macOS")
    with tempfile.TemporaryDirectory() as work:
        helper = Path(work) / "spotify-preview"
        subprocess.run(["xcrun", "clang", "-fobjc-arc", str(HERE / "macos-spotify-preview.m"),
                        "-framework", "AppKit", "-framework", "WebKit", "-framework", "Foundation",
                        "-o", str(helper)], check=True)
        with fixture() as entry:
            try:
                report = json.loads(subprocess.check_output([helper, entry], timeout=55))
            except subprocess.TimeoutExpired:
                report = {"observation": "timed-out"}
        print("CHATPLUS_MACOS_SPOTIFY_PREVIEW " + json.dumps({
            "arch": platform.machine(), "macOS": platform.mac_ver()[0], **report}, sort_keys=True))


if __name__ == "__main__":
    main()
