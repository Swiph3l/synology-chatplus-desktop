// Captures only the local shell of a disposable, signed-out benchmark build.
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { connectPage } from "./helpers/webview2-test-page.mjs";

const [port, output] = process.argv.slice(2);
const { call, evaluate, close } = await connectPage(port, "tauri.localhost");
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
  close();
}
