import { readFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
export function connectProfilePage(directory, expectedHost, queryKey) {
  const file = path.join(directory, "EBWebView", "DevToolsActivePort");
  // Re-read the profile port on each attempt. A restarted WebView2 process may
  // still have its previous port on disk before the new listener is ready.
  return connectPage(
    async () => (await readFile(file, "utf8")).split(/\r?\n/)[0],
    expectedHost,
    queryKey,
  );
}

export async function connectPage(portSource, expectedHost, queryKey) {
  const deadline = Date.now() + 45000;
  let socket;
  while (!socket && Date.now() < deadline) {
    try {
      const port =
        typeof portSource === "function" ? await portSource() : portSource;
      const targets = await (
        await fetch(`http://127.0.0.1:${Number(port)}/json/list`, {
          signal: AbortSignal.timeout(700),
        })
      ).json();
      const target = targets.find((entry) => {
        const { protocol, hostname, searchParams } = new URL(entry.url);
        return (
          entry.type === "page" &&
          ["https:", "http:"].includes(protocol) &&
          hostname === expectedHost &&
          (!queryKey || searchParams.has(queryKey))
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
  if (!socket) throw new Error("Expected test page did not appear");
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
      awaitPromise: true,
    });
    if (reply.exceptionDetails) throw new Error("Test page evaluation failed");
    return reply.result.value;
  }
  return { call, evaluate, close: () => socket.close() };
}
