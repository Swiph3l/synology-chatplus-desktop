import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { parseHTML } from "linkedom";

const built = await build({
  entryPoints: ["src/theme/external-links.ts"],
  bundle: true,
  write: false,
  format: "esm",
});
const { installExternalLinks } = await import(
  `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`
);

function fixture({
  provider = "whatsapp",
  origin = "https://web.whatsapp.com",
  documentOrigin = origin,
  post,
  beforeCapture,
} = {}) {
  const { window, document } = parseHTML(
    "<html><head></head><body></body></html>",
  );
  Object.defineProperty(document, "baseURI", {
    value: `${documentOrigin}/app/`,
  });
  Object.defineProperty(document, "location", {
    value: new URL(documentOrigin),
  });
  // Linkedom does not implement ancestor capture ordering. Model only that
  // transport phase explicitly; real DOM nodes, listeners and URL parsing stay
  // in use, and every installation must request capture on the window.
  const captures = beforeCapture ? [beforeCapture] : [];
  Object.defineProperty(document, "defaultView", {
    value: {
      addEventListener(type, listener, capture) {
        assert.equal(type, "click");
        assert.equal(capture, true);
        captures.push(listener);
      },
      removeEventListener(type, listener, capture) {
        assert.equal(type, "click");
        assert.equal(capture, true);
        const index = captures.indexOf(listener);
        if (index >= 0) captures.splice(index, 1);
      },
    },
  });
  const messages = [];
  const dispose = installExternalLinks(
    document,
    {
      provider,
      origin,
      authenticationDocuments:
        {
          spotify: [
            "https://www.facebook.com/v23.0/dialog/oauth",
            "https://www.facebook.com/login.php",
          ],
          tiktok: [
            "https://appleid.apple.com/auth/authorize",
            "https://www.facebook.com/v18.0/dialog/oauth",
            "https://www.facebook.com/login.php",
          ],
        }[provider] ?? [],
      authenticationOrigins:
        {
          messenger: ["https://accounts.google.com"],
          spotify: [
            "https://accounts.spotify.com",
            "https://appleid.apple.com",
          ],
          slack: ["https://appleid.apple.com"],
        }[provider] ?? [],
    },
    post ?? ((value) => messages.push(JSON.parse(value))),
  );
  const anchor = document.createElement("a");
  anchor.href = "https://example.test/article?value=one%2Ftwo#part";
  anchor.target = "_blank";
  anchor.rel = "noopener noreferrer";
  document.body.append(anchor);
  let providerCalls = 0;
  anchor.addEventListener("click", () => providerCalls++);
  function click(options = {}, target = anchor) {
    const event = new window.Event("click", {
      bubbles: true,
      cancelable: options.cancelable ?? true,
      composed: true,
    });
    Object.assign(event, {
      button: 0,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      ...options,
    });
    Object.defineProperty(event, "isTrusted", {
      value: options.isTrusted ?? true,
    });
    const path = [];
    for (let node = target; node; node = node.parentNode) path.push(node);
    Object.defineProperty(event, "composedPath", { value: () => [...path] });
    let stopped = false;
    const stop = event.stopImmediatePropagation.bind(event);
    event.stopImmediatePropagation = () => {
      stopped = true;
      stop();
    };
    for (const capture of captures) {
      capture(event);
      if (stopped) break;
    }
    if (!stopped) target.dispatchEvent(event);
    const allowed = !event.defaultPrevented;
    return { event, allowed };
  }
  return {
    window,
    document,
    anchor,
    messages,
    dispose,
    click,
    providerCalls: () => providerCalls,
  };
}

test("a genuine external left click requests confirmation before the provider can swallow or duplicate it", () => {
  const f = fixture();
  const span = f.document.createElement("span");
  span.textContent = "Public fixture link";
  f.anchor.append(span);
  let providerPopup = 0;
  f.anchor.addEventListener("click", (event) => {
    event.preventDefault();
    providerPopup++;
  });
  const original = f.anchor.outerHTML;
  const { event, allowed } = f.click({}, span);
  assert.deepEqual(f.messages, [
    {
      chatplusExternalLink: 1,
      href: "https://example.test/article?value=one%2Ftwo#part",
    },
  ]);
  assert.equal(event.defaultPrevented, true);
  assert.equal(allowed, false);
  assert.equal(providerPopup, 0);
  assert.equal(f.providerCalls(), 0);
  assert.equal(f.anchor.outerHTML, original);
});

test("external anchors route regardless of blank, current, or absent target", () => {
  for (const target of ["_blank", "_self", ""]) {
    const f = fixture();
    f.anchor.target = target;
    f.click();
    assert.equal(f.messages.length, 1, target);
  }
});

test("a link targeting a named embedded frame stays with the browser", () => {
  const f = fixture({ provider: "slack", origin: "https://work.slack.com" });
  const frame = f.document.createElement("iframe");
  frame.setAttribute("name", "video-player");
  f.document.body.append(frame);
  f.anchor.href = "https://www.youtube-nocookie.com/embed/fixture";
  f.anchor.target = "video-player";
  assert.equal(f.click().allowed, true);
  assert.deepEqual(f.messages, []);
  f.anchor.target = "_blank";
  assert.equal(f.click().allowed, false);
  assert.equal(f.messages.length, 1);
});

test("the composed path finds an anchor behind nested SVG and a retargeted host", () => {
  const f = fixture();
  const svg = f.document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const path = f.document.createElementNS("http://www.w3.org/2000/svg", "path");
  svg.append(path);
  f.anchor.append(svg);
  const { event } = f.click({}, path);
  assert.equal(event.defaultPrevented, true);
  assert.equal(f.messages.length, 1);
});

for (const [name, options] of [
  ["Ctrl", { ctrlKey: true }],
  ["Meta", { metaKey: true }],
  ["Shift", { shiftKey: true }],
  ["Alt", { altKey: true }],
  ["middle", { button: 1 }],
  ["right", { button: 2 }],
  ["synthetic provider", { isTrusted: false }],
  ["uncancelable", { cancelable: false }],
]) {
  test(`${name} clicks retain provider and native fallback semantics`, () => {
    const f = fixture();
    const { event } = f.click(options);
    assert.deepEqual(f.messages, []);
    assert.equal(f.providerCalls(), 1);
    assert.equal(event.defaultPrevented, false);
  });
}

test("a click already prevented by an earlier capture handler stays provider-owned", () => {
  const f = fixture({ beforeCapture: (event) => event.preventDefault() });
  const { event } = f.click();
  assert.equal(event.defaultPrevented, true);
  assert.equal(f.providerCalls(), 1);
  assert.deepEqual(f.messages, []);
});

test("internal relative routes keep the provider handler and its preventDefault", () => {
  for (const href of [
    "../conversation/123",
    "/app/#conversation",
    "#message",
    "https://web.whatsapp.com/login?state=opaque",
  ]) {
    const f = fixture();
    f.anchor.setAttribute("href", href);
    let handled = false;
    f.anchor.addEventListener("click", (event) => {
      handled = true;
      event.preventDefault();
    });
    f.click();
    assert.equal(handled, true, href);
    assert.deepEqual(f.messages, [], href);
  }
});

test("a trusted same-view Discord attachment uses a related request and restores the original anchor", async () => {
  const f = fixture({ provider: "discord", origin: "https://discord.com" });
  f.anchor.href =
    "https://cdn.discordapp.com/attachments/1/2/report.pdf?signature=opaque";
  f.anchor.removeAttribute("target");
  f.click({ isTrusted: false });
  assert.equal(f.anchor.getAttribute("target"), null);
  assert.equal(f.click().allowed, true);
  assert.equal(f.anchor.getAttribute("target"), "_blank");
  assert.deepEqual(f.messages, []);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(f.anchor.getAttribute("target"), null);
});

test("issue 82 routes a Discord download control into its account window while preserving Discord's safety handler", async () => {
  const f = fixture({ provider: "discord", origin: "https://discord.com" });
  const href =
    "https://cdn.discordapp.com/attachments/11/22/diagram.png?ex=test&hm=a%2Fb";
  f.anchor.setAttribute("href", href);
  f.anchor.removeAttribute("target");
  f.anchor.setAttribute("download", "diagram.png");
  const icon = f.document.createElement("span");
  f.anchor.append(icon);
  let targetSeenByProvider;
  f.anchor.addEventListener("click", (event) => {
    targetSeenByProvider = f.anchor.getAttribute("target");
    event.preventDefault();
  });
  f.click({}, icon);
  assert.equal(targetSeenByProvider, "_blank");
  assert.equal(f.anchor.getAttribute("href"), href);
  assert.equal(f.anchor.getAttribute("download"), "diagram.png");
  assert.deepEqual(f.messages, []);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(f.anchor.getAttribute("target"), null);
});

test("Discord attachments targeting the current named window use a related request and restore explicit or inherited targets", async () => {
  for (const inherited of [false, true]) {
    const f = fixture({ provider: "discord", origin: "https://discord.com" });
    const name = "discord-profile";
    f.document.defaultView.name = name;
    const href =
      "https://media.discordapp.net/attachments/11/22/file.png?hm=a%2Fb";
    f.anchor.setAttribute("href", href);
    if (inherited) {
      const base = f.document.createElement("base");
      base.setAttribute("target", name);
      f.document.head.append(base);
      f.anchor.removeAttribute("target");
    } else {
      f.anchor.setAttribute("target", name);
    }
    assert.equal(f.click().allowed, true);
    assert.equal(f.anchor.getAttribute("target"), "_blank");
    assert.equal(f.providerCalls(), 1);
    assert.deepEqual(f.messages, []);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(f.anchor.getAttribute("target"), inherited ? null : name);
    assert.equal(f.anchor.getAttribute("href"), href);
    f.anchor.setAttribute("target", "other-window");
    assert.equal(f.click().allowed, true);
    assert.equal(f.anchor.getAttribute("target"), "other-window");
  }
});

for (const [name, frame] of [
  ["chat", "chat"],
  ["_chat", "other"],
]) {
  test(`Discord protects the current window ${name} with a frame named ${frame}`, async () => {
    const f = fixture({ provider: "discord", origin: "https://discord.com" });
    f.document.defaultView.name = name;
    const child = f.document.createElement("iframe");
    child.setAttribute("name", frame);
    f.document.body.append(child);
    f.anchor.removeAttribute("rel");
    f.anchor.href = "https://media.discordapp.net/attachments/11/22/file.png";
    f.anchor.target = name;
    assert.equal(f.click().allowed, true);
    assert.equal(f.anchor.target, "_blank");
    assert.equal(f.providerCalls(), 1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(f.anchor.target, name);

    f.document.defaultView.name = "different";
    f.anchor.target = frame;
    assert.equal(f.click().allowed, true);
    assert.equal(f.anchor.target, frame);
    assert.deepEqual(f.messages, []);
  });
}

test("the current window name never promotes ordinary links or untrusted clicks to Discord attachments", () => {
  const origin = "https://discord.com";
  const f = fixture({ provider: "discord", origin });
  const name = "discord-profile";
  f.document.defaultView.name = name;
  f.anchor.setAttribute("target", name);
  f.anchor.href = "https://cdn.discordapp.com/attachments/11/22/file.png";
  assert.equal(f.click({ isTrusted: false }).allowed, true);
  assert.equal(f.anchor.getAttribute("target"), name);
  assert.deepEqual(f.messages, []);
  for (const href of [
    "https://cdn.discordapp.com/assets/file.png",
    "https://cdn.discordapp.com/attachments/11//file.png",
    "https://cdn.discordapp.com:444/attachments/11/22/file.png",
    "https://media.discordapp.net.example/attachments/11/22/file.png",
  ]) {
    f.anchor.href = href;
    assert.equal(f.click().allowed, false);
    assert.equal(f.anchor.getAttribute("target"), name);
    assert.deepEqual(f.messages.pop(), { chatplusExternalLink: 1, href });
  }
});

test("TikTok forwards Google sign-in once for native guidance while Apple and Facebook stay with the provider", () => {
  for (const target of ["_blank", "_self"]) {
    const f = fixture({ provider: "tiktok", origin: "https://www.tiktok.com" });
    f.anchor.target = target;
    for (const href of [
      "https://appleid.apple.com/auth/authorize?state=sample",
      "https://www.facebook.com/v18.0/dialog/oauth?state=sample",
      "https://www.facebook.com/login.php?next=sample",
    ]) {
      f.anchor.href = href;
      assert.equal(f.click().allowed, true);
    }
    const href = "https://accounts.google.com/o/oauth2/v2/auth?state=sample";
    f.anchor.href = href;
    assert.equal(f.click().allowed, false);
    assert.equal(f.providerCalls(), 3);
    assert.deepEqual(f.messages, [{ chatplusExternalLink: 1, href }]);
  }
});

test("Spotify Facebook sign-in anchors stay in the profile and unrelated Facebook links require confirmation", () => {
  const f = fixture({
    provider: "spotify",
    origin: "https://open.spotify.com",
    documentOrigin: "https://accounts.spotify.com",
  });
  f.anchor.href = "https://www.facebook.com/v23.0/dialog/oauth?state=sample";
  assert.equal(f.click().allowed, true);
  f.anchor.href = "https://www.facebook.com/login.php?next=sample";
  assert.equal(f.click().allowed, true);
  f.anchor.href = "https://accounts.spotify.com/pl/login/google?state=sample";
  assert.equal(f.click().allowed, true);
  assert.deepEqual(f.messages, []);
  f.anchor.href = "https://www.facebook.com/music/";
  assert.equal(f.click().allowed, false);
  assert.equal(f.messages.length, 1);
});

test("Slack workspace and Discord signed attachment links keep their native profile paths", () => {
  for (const [provider, origin, href] of [
    ["slack", "https://work.slack.com", "https://other.slack.com/client/"],
    [
      "slack",
      "https://work.slack.com",
      "https://slack.com/signin?state=opaque",
    ],
    [
      "discord",
      "https://discord.com",
      "https://cdn.discordapp.com/attachments/1/2/report.pdf?signature=opaque",
    ],
    [
      "discord",
      "https://discord.com",
      "https://media.discordapp.net/attachments/1/2/image.png",
    ],
  ]) {
    const f = fixture({ provider, origin });
    f.anchor.href = href;
    assert.equal(f.click().allowed, true, href);
    assert.equal(f.providerCalls(), 1, href);
    assert.deepEqual(f.messages, [], href);
  }
});

test("Slack's showcase opens its matched player while ordinary embed links retain confirmation", () => {
  const id = "Ab12cdef-_3";
  const href = `https://www.youtube.com/embed/${id}`;
  for (const [provider, origin, control, video, url, handled] of [
    ["slack", "https://slack.com", true, id, href, true],
    ["slack", "https://app.slack.com", true, id, href, true],
    ["slack", "https://app.slack.com", false, id, href, false],
    ["slack", "https://app.slack.com", true, "different01", href, false],
    ["slack", "https://other.example", true, id, href, false],
    [
      "slack",
      "https://app.slack.com",
      true,
      id,
      "https://www.youtube.com/watch?v=" + id,
      false,
    ],
    ["mattermost", "https://slack.com", true, id, href, false],
  ]) {
    const f = fixture({ provider, origin });
    f.anchor.href = url;
    f.anchor.dataset.yt = video;
    if (control) f.anchor.className = "c-youtube-video--showcase__link";
    f.anchor.addEventListener("click", (event) => event.preventDefault());
    f.click();
    assert.equal(f.providerCalls(), Number(handled));
    assert.deepEqual(
      f.messages,
      handled ? [] : [{ chatplusExternalLink: 1, href: url }],
    );
  }
});

test("selecting a Mattermost GIF tile reaches the composer without an external-link prompt", () => {
  const f = fixture({ provider: "mattermost", origin: "https://chat.test" });
  const picker = f.document.createElement("div");
  picker.className = "emoji-picker__items gif-picker__items";
  f.document.body.append(picker);
  f.anchor.className = "giphy-gif";
  f.anchor.href = "https://giphy.com/gifs/example";
  const image = f.document.createElement("img");
  f.anchor.append(image);
  picker.append(f.anchor);
  const selections = [];
  picker.addEventListener("click", (event) => {
    event.preventDefault();
    selections.push(event.target.closest("a").href);
  });

  f.click({}, image);
  assert.deepEqual(selections, [f.anchor.href]);
  assert.deepEqual(f.messages, []);
});

test("ordinary links keep confirmation outside the Mattermost GIF tile exception", () => {
  const origin = "https://chat.test";
  const gif = "https://giphy.com/gifs/example";
  for (const [provider, documentOrigin, container, tileClass, href] of [
    ["mattermost", origin, "post-message", "giphy-gif", gif],
    ["mattermost", origin, "gif-picker__items", "credit", "https://giphy.com/"],
    [
      "mattermost",
      origin,
      "gif-picker__items",
      "giphy-gif",
      "https://other.test/gifs/example",
    ],
    ["mattermost", "https://login.test", "gif-picker__items", "giphy-gif", gif],
    ["slack", origin, "gif-picker__items", "giphy-gif", gif],
  ]) {
    const f = fixture({ provider, origin, documentOrigin });
    f.document.body.className = container;
    f.anchor.className = tileClass;
    f.anchor.href = href;
    f.click();
    assert.deepEqual(f.messages, [{ chatplusExternalLink: 1, href }]);
    assert.equal(f.providerCalls(), 0);
  }
});

test("Messenger Google verification preserves popup and same-window provider handlers", () => {
  for (const target of ["_blank", "_self", "google-verification", ""]) {
    for (const href of [
      "https://accounts.google.com/o/oauth2/v2/auth?state=synthetic",
      "https://accounts.google.com:443/v3/signin/challenge/pwd",
    ]) {
      const f = fixture({
        provider: "messenger",
        origin: "https://www.facebook.com",
      });
      f.anchor.href = href;
      f.anchor.target = target;
      let handled = false;
      f.anchor.addEventListener("click", (event) => {
        handled = true;
        event.preventDefault();
      });
      f.click();
      assert.equal(handled, true, `${target}: ${href}`);
      assert.equal(f.providerCalls(), 1, href);
      assert.deepEqual(f.messages, [], href);
    }
  }
});

test("Google verification navigation is limited to the exact Messenger account origin", () => {
  for (const href of [
    "http://accounts.google.com/",
    "https://accounts.google.com:8443/",
    "https://accounts.google.com.evil.test/",
    "https://google.com/",
    "https://www.google.com/",
  ]) {
    const f = fixture({
      provider: "messenger",
      origin: "https://www.facebook.com",
    });
    f.anchor.href = href;
    assert.equal(f.click().allowed, false, href);
    assert.equal(f.messages.length, 1, href);
    assert.equal(f.providerCalls(), 0, href);
  }
  for (const provider of ["slack", "discord", "whatsapp", "mattermost"]) {
    const f = fixture({ provider });
    f.anchor.href = "https://accounts.google.com/o/oauth2/v2/auth";
    assert.equal(f.click().allowed, false, provider);
    assert.equal(f.messages.length, 1, provider);
  }
});

test("same-window Google auth keeps account navigation and confirms external help links", () => {
  const f = fixture({
    provider: "messenger",
    origin: "https://www.facebook.com",
    documentOrigin: "https://accounts.google.com",
  });
  f.anchor.href = "https://support.google.com/accounts/answer/synthetic";
  assert.equal(f.click().allowed, false);
  assert.deepEqual(f.messages, [
    {
      chatplusExternalLink: 1,
      href: "https://support.google.com/accounts/answer/synthetic",
    },
  ]);
  f.messages.length = 0;
  f.anchor.setAttribute("href", "/v3/signin/challenge/pwd");
  assert.equal(f.click().allowed, true);
  assert.deepEqual(f.messages, []);
  assert.equal(f.providerCalls(), 1);
});

test("lookalike hosts, nonstandard ports and nonattachment CDN paths still require confirmation", () => {
  for (const [provider, origin, href] of [
    [
      "slack",
      "https://work.slack.com",
      "https://work.slack.com.evil.test/path",
    ],
    ["slack", "https://work.slack.com", "https://other.slack.com:444/path"],
    [
      "discord",
      "https://discord.com",
      "https://cdn.discordapp.com/not-attachment",
    ],
    [
      "discord",
      "https://discord.com",
      "https://cdn.discordapp.com:444/attachments/1/2/image.png",
    ],
  ]) {
    const f = fixture({ provider, origin });
    f.anchor.href = href;
    f.click();
    assert.equal(f.messages.length, 1, href);
  }
});

test("download anchors, blob/auth schemes and malformed URLs remain unchanged", () => {
  for (const href of [
    "blob:https://web.whatsapp.com/attachment-id",
    "about:blank",
    "mailto:public@example.test",
    "tel:+1234",
    "javascript:void(0)",
    "data:text/plain,fixture",
    "https://user:secret@example.test/",
    "https://[invalid",
    "https://example.test/" + "x".repeat(16_384),
  ]) {
    const f = fixture();
    f.anchor.setAttribute("href", href);
    assert.equal(f.click().allowed, true);
    assert.deepEqual(f.messages, []);
  }
  for (const value of ["", "report.pdf"]) {
    const f = fixture();
    f.anchor.setAttribute("download", value);
    assert.equal(f.click().allowed, true);
    assert.equal(f.providerCalls(), 1);
    assert.deepEqual(f.messages, []);
    assert.equal(f.anchor.getAttribute("download"), value);
  }
});

test("a failed native post leaves default navigation and provider handlers available", () => {
  const f = fixture({
    post: () => {
      throw new Error("fixture native bridge unavailable");
    },
  });
  assert.equal(f.click().allowed, true);
  assert.equal(f.providerCalls(), 1);
});

test("editable, disabled and inert provider links retain their own interaction", () => {
  for (const state of ["editable", "disabled", "inert"]) {
    const f = fixture();
    if (state === "editable")
      Object.defineProperty(f.anchor, "isContentEditable", { value: true });
    if (state === "disabled") f.anchor.setAttribute("aria-disabled", "true");
    if (state === "inert") f.document.body.setAttribute("inert", "");
    assert.equal(f.click().allowed, true, state);
    assert.equal(f.providerCalls(), 1, state);
    assert.deepEqual(f.messages, [], state);
  }
});

test("keyboard activation, replacement links and disposal use one document lifecycle", () => {
  const f = fixture();
  f.click({ detail: 0 });
  assert.equal(f.messages.length, 1);
  const next = f.document.createElement("a");
  next.href = "https://example.test/next";
  f.anchor.replaceWith(next);
  f.click({}, next);
  assert.equal(f.messages.length, 2);
  f.dispose();
  assert.equal(f.click({}, next).allowed, true);
  assert.equal(f.messages.length, 2);
});

test("malicious-looking URLs remain serialized data and never become DOM markup", () => {
  const f = fixture();
  f.anchor.href =
    "https://example.test/<img src=x onerror=alert(1)>?next=\"&value='";
  const originalChildren = f.anchor.childNodes.length;
  f.click();
  assert.equal(f.messages.length, 1);
  assert.equal(f.messages[0].href, new URL(f.anchor.href).href);
  assert.equal(f.anchor.childNodes.length, originalChildren);
  assert.equal(f.document.querySelector("img"), null);
});
