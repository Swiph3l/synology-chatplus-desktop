"""Run the normal macOS app with a disposable bundle ID and two loopback origins."""

from contextlib import ExitStack
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import platform
import plistlib
from queue import Empty, Queue
import shutil
import subprocess
import tempfile
from threading import Event, Thread
import time
import uuid


ROOT = Path(__file__).resolve().parents[1]

SLACK_PROBE = '''<!doctype html><meta charset="utf-8"><script>
async function keySystem(name, initDataType) {
  if (!navigator.requestMediaKeySystemAccess) return "api-unavailable";
  const config = {initDataTypes:[initDataType], distinctiveIdentifier:"not-allowed",
    persistentState:"not-allowed", sessionTypes:["temporary"],
    audioCapabilities:[{contentType:'audio/mp4; codecs="mp4a.40.2"'}]};
  try {
    return await Promise.race([
      navigator.requestMediaKeySystemAccess(name, [config]).then(() => "available"),
      new Promise(resolve => setTimeout(() => resolve("timed-out"), 2500))
    ]);
  } catch (error) { return error.name; }
}
(async () => {
  const [fairPlay, widevine] = await Promise.all([
    keySystem("com.apple.fps", "sinf"), keySystem("com.widevine.alpha", "cenc")
  ]);
  await fetch("/slack-receipt", {method:"POST", body:JSON.stringify({
    navigatorUA:navigator.userAgent, secureContext:isSecureContext, fairPlay, widevine
  })});
})();
</script>'''


def build_app(work, identifier):
    config = work / "config.json"
    config.write_text(json.dumps({"identifier": identifier, "productName": "ChatPlus WK Smoke",
                                 "bundle": {"macOS": {"bundleName": "ChatPlus WK Smoke"}}}))
    subprocess.run(["node", "scripts/tauri.mjs", "build", "--debug", "--bundles", "app",
                    "--config", str(config)], cwd=ROOT, check=True)
    target = ROOT / os.environ.get("CARGO_TARGET_DIR", "src-tauri/target")
    for bundle in (target / "debug/bundle/macos").glob("*.app"):
        info = plistlib.loads((bundle / "Contents/Info.plist").read_bytes())
        if info["CFBundleIdentifier"] == identifier:
            return bundle / "Contents/MacOS" / info["CFBundleExecutable"]
    raise RuntimeError("The bundle with the disposable identifier was not built")


def fixture(stack, start, mounted, results, provider_results=None):
    class Site(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def reply(self, body):
            data = body.encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            if self.path == "/slack-probe" and self.server is top and provider_results is not None:
                provider_results.put(self.headers.get("User-Agent"))
                self.reply(SLACK_PROBE)
            elif self.path == "/provider/" and self.server is top:
                # The receipt is produced by the original top document after both frames answer.
                self.reply(f'''<!doctype html><main id="provider">Provider</main><script>
                const outer = document.createElement('iframe'), marker = document.querySelector('#provider');
                const childOrigin = {json.dumps(origin(child))};
                addEventListener('message', e => {{
                  if (e.origin !== childOrigin || e.source !== outer.contentWindow || e.data !== 'nested-painted') return;
                  const media = document.createElement('video');
                  fetch('/receipt', {{method:'POST', body:JSON.stringify({{
                    providerPresent: top === self && marker.isConnected && outer.getBoundingClientRect().width > 0,
                    userAgent:navigator.userAgent, emeApi:typeof navigator.requestMediaKeySystemAccess === 'function',
                    secureContext:isSecureContext, aac:media.canPlayType('audio/mp4; codecs="mp4a.40.2"'),
                    h264:media.canPlayType('video/mp4; codecs="avc1.42E01E"')
                  }})}});
                }});
                fetch('/start').then(() => {{ outer.src=childOrigin+'/embed'; document.body.append(outer); }});
                </script>''')
            elif self.path == "/start" and self.server is top:
                mounted.set()
                start.wait(45)
                self.reply("")
            elif self.path == "/embed" and self.server is child:
                self.reply(f'''<!doctype html><body><script>
                const inner=document.createElement('iframe'), topOrigin={json.dumps(origin(top))};
                addEventListener('message', e => {{
                  if(e.origin===topOrigin && e.source===inner.contentWindow && e.data==='painted')
                    parent.postMessage('nested-painted',topOrigin);
                }});
                inner.src=topOrigin+'/nested'; document.body.append(inner);
                </script>''')
            elif self.path == "/nested" and self.server is top:
                self.reply(f'''<!doctype html><main>Nested frame</main><script>
                requestAnimationFrame(() => {{
                  if(top !== self && document.querySelector('main').getBoundingClientRect().height > 0)
                    parent.postMessage('painted',{json.dumps(origin(child))});
                }});
                </script>''')
            else:
                self.send_error(404)

        def do_POST(self):
            destination = {"/receipt": results, "/slack-receipt": provider_results}.get(self.path)
            if destination is None or self.server is not top:
                self.send_error(404)
                return
            length = int(self.headers.get("Content-Length", 0))
            if not 0 < length < 2048:
                self.send_error(400)
                return
            destination.put(json.loads(self.rfile.read(length)))
            self.reply("")

    def origin(server):
        return f"http://127.0.0.1:{server.server_port}"

    top, child = [stack.enter_context(ThreadingHTTPServer(("127.0.0.1", 0), Site)) for _ in range(2)]
    for server in (top, child):
        Thread(target=server.serve_forever, daemon=True).start()
        stack.callback(server.shutdown)
    return origin(top) + "/provider/"


def provider_probe(helper, entry, identity, default_ua, results):
    url = entry.removesuffix("/provider/") + "/slack-probe"
    with subprocess.Popen([helper, "--probe", url, identity["selectedUA"] or ""]) as probe:
        try:
            header = results.get(timeout=15)
            document = results.get(timeout=15)
        finally:
            probe.terminate()
    expected = identity["selectedUA"] or default_ua
    assert header == document["navigatorUA"] == expected, (header, document, identity)
    assert document["secureContext"], document
    print("CHATPLUS_MACOS_PROVIDER_RECEIPT " + json.dumps({
        "arch": platform.machine(), "macOS": platform.mac_ver()[0], **identity,
        "httpUA": header, **document}, sort_keys=True))


def smoke(binary, helper, profile, identity):
    start, mounted, results = Event(), Event(), Queue()
    with ExitStack() as stack:
        provider_results = Queue() if identity else None
        entry = fixture(stack, start, mounted, results, provider_results)
        settings = {"onboardingCompleted": True, "serviceSchema": 1, "activeService": "mac-fixture",
                    "services": [{"id": "mac-fixture", "provider": "mattermost", "name": "Fixture",
                                  "enabled": True, "notifications": False, "url": entry}],
                    "automaticUpdates": False, "desktopNotifications": False, "language": "en"}
        (profile / "settings.json").write_text(json.dumps({"settings": settings}))
        app = subprocess.Popen([binary])
        try:
            def windows():
                if app.poll() is not None:
                    raise RuntimeError(f"Chat+ exited with status {app.returncode}")
                return json.loads(subprocess.check_output([helper, str(app.pid)], timeout=10))

            if not mounted.wait(45):
                raise RuntimeError("The selected provider did not reach its loopback entry")
            deadline = time.monotonic() + 15
            while True:
                before = windows()
                if before["windows"]:
                    break
                if time.monotonic() >= deadline:
                    raise RuntimeError("WindowServer did not report the fixture workspace")
                time.sleep(0.15)
            assert len(before["windows"]) == 1, before
            start.set()
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline:
                assert windows()["windows"] == before["windows"], "Additional native window during iframe navigation"
                try:
                    result = results.get(timeout=0.15)
                    break
                except Empty:
                    pass
            else:
                raise RuntimeError("The original provider did not receive the nested frame reply")
            # Prompt presentation is queued on the UI thread after navigation.
            for _ in range(4):
                time.sleep(0.2)
                assert windows()["windows"] == before["windows"], "Additional native window after frame load"
            assert result["providerPresent"] and "AppleWebKit/" in result["userAgent"], result
            assert all(result[key] in ("", "maybe", "probably") for key in ("aac", "h264")), result
            print(json.dumps({"macOS": platform.mac_ver()[0], "arch": platform.machine(),
                              "webKitBuild": before["webKitBuild"], "visibleAppWindows": 1,
                              "nestedFrameReplied": True, **result}, indent=2))
            if identity:
                assert identity["webKitBuild"] == before["webKitBuild"], (identity, before)
                provider_probe(helper, entry, identity, result["userAgent"], provider_results)
        finally:
            start.set()
            if app.poll() is None:
                app.terminate()
                try:
                    app.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    app.kill()
                    app.wait()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--provider-receipt", action="store_true", help="probe the hosted Slack UA and EME APIs")
    args = parser.parse_args()
    if platform.system() != "Darwin":
        raise SystemExit("Run this native test on macOS")
    identifier = "io.github.swiph3l.chatplus-desktop.smoke-" + uuid.uuid4().hex
    with tempfile.TemporaryDirectory() as work:
        work = Path(work)
        identity = None
        if args.provider_receipt:
            receipt = work / "slack-identity.json"
            subprocess.run(["cargo", "test", "--locked", "--manifest-path", "src-tauri/Cargo.toml",
                            "--bin", "chatplus-desktop", "slack::tests::write_hosted_runtime_identity",
                            "--", "--exact", "--ignored"], cwd=ROOT, check=True,
                           env={**os.environ, "CHATPLUS_QA_SLACK_RECEIPT": str(receipt)})
            identity = json.loads(receipt.read_text())
        binary = build_app(work, identifier)
        helper = work / "inspect-windows"
        subprocess.run(["xcrun", "clang", "-fobjc-arc", str(ROOT / "tests/macos-window-receipt.m"),
                        "-framework", "Foundation", "-framework", "CoreGraphics", "-framework", "WebKit",
                        "-framework", "AppKit",
                        "-o", str(helper)], check=True)
        profile = Path.home() / "Library/Application Support" / identifier
        profile.mkdir(exist_ok=False)
        try:
            smoke(binary, helper, profile, identity)
        finally:
            shutil.rmtree(profile)


if __name__ == "__main__":
    main()
