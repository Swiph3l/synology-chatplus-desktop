// Captures only the local shell of a disposable, signed-out benchmark build.
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [port, output] = process.argv.slice(2);
const deadline = Date.now() + 20000;
let socket;
while (!socket && Date.now() < deadline) {
  try {
    const targets = await (
      await fetch(`http://127.0.0.1:${Number(port)}/json/list`)
    ).json();
    const target = targets.find((entry) => {
      const { protocol, hostname } = new URL(entry.url);
      return (
        entry.type === "page" &&
        ["https:", "http:"].includes(protocol) &&
        hostname === "tauri.localhost"
      );
    });
    if (target) {
      const endpoint = new URL(target.webSocketDebuggerUrl);
      if (
        ["127.0.0.1", "localhost"].includes(endpoint.hostname) &&
        endpoint.port === port
      ) {
        socket = new WebSocket(endpoint);
      }
    }
  } catch {
    // The local WebView2 debug listener is attached during initialization.
  }
  if (!socket) await delay(100);
}
if (!socket) throw new Error("Local test shell did not appear");
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});
let sequence = 0;
const pending = new Map();
socket.addEventListener("message", (event) => {
  const { id, result, error } = JSON.parse(event.data);
  if (!pending.has(id)) return;
  const { resolve, reject } = pending.get(id);
  pending.delete(id);
  if (error) reject(new Error(error.message));
  else resolve(result);
});
function call(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const reply = await call("Runtime.evaluate", {
    expression,
    returnByValue: true,
  });
  if (reply.exceptionDetails) throw new Error("Test shell evaluation failed");
  return reply.result.value;
}
async function capture(name, condition) {
  const end = Date.now() + 10000;
  while (!(await evaluate(condition))) {
    if (Date.now() >= end)
      throw new Error("Requested local surface did not appear");
    await delay(100);
  }
  await delay(200);
  const { data } = await call("Page.captureScreenshot", { format: "png" });
  await writeFile(
    path.join(output, name + ".png"),
    Buffer.from(data, "base64"),
  );
}
try {
  await capture(
    "tiktok-landing",
    "document.querySelector('.tiktok-landing[data-service=fixture-tiktok] button')?.isConnected",
  );
  await evaluate(
    "document.querySelector('.service-rail button[data-service=fixture-spotify]')?.click()",
  );
  await capture(
    "spotify-landing",
    "document.querySelector('.spotify-landing:not([hidden])')?.isConnected",
  );
} finally {
  socket.close();
}
