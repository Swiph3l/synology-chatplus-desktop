import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { parseHTML } from "linkedom";

const player = await build({
  entryPoints: ["src/ui/spotify-player.ts"],
  bundle: true,
  write: false,
  format: "iife",
  globalName: "spotify",
});

function fixture() {
  const { window, document } = parseHTML(
    "<html><body><main></main><footer></footer></body></html>",
  );
  const requests = [];
  window.__TAURI_INTERNALS__ = {
    transformCallback: () => 1,
    invoke(command, args) {
      if (command === "open_spotify_track")
        return new Promise((resolve, reject) =>
          requests.push({ ...args, resolve, reject }),
        );
    },
  };
  const context = { window, document };
  runInNewContext(player.outputFiles[0].text, context);
  const view = context.spotify.mountSpotifyPlayer(
    document.querySelector("main"),
    document.querySelector("footer"),
    assert.fail,
    () => {},
    assert.fail,
  );
  const account = {
    id: "music",
    name: "Music",
    provider: "spotify",
    enabled: true,
  };
  view.update([account], account.id, false);
  document.querySelector(".spotify-compact").click();
  const form = document.querySelector(".spotify-preview form");
  const input = form.querySelector("input");
  form.reportValidity = () => true;
  return {
    input,
    requests,
    open: form.querySelector(".spotify-open-track"),
    status: form.querySelector('[role="status"]'),
    paste(text) {
      input.value = text;
      input.dispatchEvent(
        Object.assign(new window.Event("input"), {
          inputType: "insertFromPaste",
        }),
      );
    },
  };
}

const link =
  "open.spotify.com/intl-pl/track/11dFghVXANMlKmJXsNCbNl?si=test#share";

test("pasting a single chat link makes the Spotify destination visible before opening it", () => {
  const f = fixture();
  for (const raw of ["<https://" + link + ">", link, "https://" + link]) {
    f.paste(raw);
    assert.equal(f.input.value, "https://" + link);
  }
  for (const raw of [
    "open.spotify.com.example/track/1",
    "<https://user@open.spotify.com/track/1>",
    "<http://" + link + ">",
    "open.spotify.com:444/track/1",
    "Listen to https://" + link,
    "<https://" + link + "> <https://" + link + ">",
    "spotify:album:11dFghVXANMlKmJXsNCbNl",
  ]) {
    f.paste(raw);
    assert.equal(f.input.value, raw);
  }
  assert.equal(f.requests.length, 0);
  f.paste(link);
  f.open.click();
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].id, "music");
  assert.equal(f.requests[0].trackUrl, "https://" + link);
  assert.equal(f.requests[0].destination, "fullTrack");
  f.requests[0].resolve();
});

test("an earlier Spotify navigation cannot clear a newer paste or label it invalid", async () => {
  const f = fixture();
  for (const success of [true, false]) {
    f.paste(link);
    f.open.click();
    const request = f.requests.at(-1);
    const other = "https://" + link.replace("/track/", "/playlist/");
    f.paste(other);
    if (success) request.resolve();
    else request.reject("invalidTrack");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.input.value, other);
    assert.equal(f.status.textContent, "");
    assert.equal(f.open.disabled, false);
  }
});

test("pasting the original Spotify URL again protects the new edit from both late outcomes", async () => {
  const f = fixture();
  for (const success of [true, false]) {
    f.paste(link);
    f.open.click();
    const request = f.requests.at(-1);
    f.paste("https://" + link.replace("/track/", "/playlist/"));
    f.paste("<https://" + link + ">");
    assert.equal(f.input.value, request.trackUrl);
    if (success) request.resolve();
    else request.reject("invalidTrack");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.input.value, request.trackUrl);
    assert.equal(f.status.textContent, "");
    assert.equal(f.open.disabled, false);
  }
});
