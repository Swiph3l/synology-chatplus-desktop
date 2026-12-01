import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { configureBuild } from "./tauri-build-config.mjs";
import { macosPreviewInfo } from "./macos-bundle-info.mjs";

const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const env = { ...process.env };
if (args[0] === "build") {
  const project = JSON.parse(readFileSync("project.json", "utf8"));
  const release = configureBuild(args, env, project);
  console.log(
    release
      ? "Release build: signed updater artifacts required."
      : "Normal build: no updater artifacts or signatures; runtime updater configuration preserved.",
  );
}
if (
  args[0] === "build" &&
  !args.includes("--locked") &&
  !args.includes("--frozen")
) {
  if (!args.includes("--")) args.push("--");
  args.push("--locked");
}
if (args[0] === "build" && !args.includes("--debug")) {
  // Preserve caller flags. Encoded flags avoid shell quoting of paths with spaces.
  const flags = env.CARGO_ENCODED_RUSTFLAGS
    ? env.CARGO_ENCODED_RUSTFLAGS.split("\x1f")
    : (env.RUSTFLAGS ?? "").split(/\s+/).filter(Boolean);
  const mappings = [
    [homedir(), "/user"],
    [env.CARGO_HOME ?? path.join(homedir(), ".cargo"), "/cargo"],
    [env.RUSTUP_HOME ?? path.join(homedir(), ".rustup"), "/rustup"],
    [process.cwd(), "/chatplus"],
  ];
  for (const [source, destination] of mappings) {
    for (const variant of new Set([source, source.replaceAll("\\", "/")])) {
      flags.push(`--remap-path-prefix=${variant}=${destination}`);
    }
  }
  if (process.platform === "win32")
    flags.push("-C", "link-arg=/PDBALTPATH:chatplus-desktop.pdb");
  env.CARGO_ENCODED_RUSTFLAGS = flags.join("\x1f");
}
let tempInfo;
let mediaPlugins;
try {
  if (
    process.platform === "linux" &&
    args[0] === "build" &&
    !args.includes("--no-bundle") &&
    existsSync("src-tauri/tauri.linux.conf.json")
  ) {
    const config = JSON.parse(
      readFileSync("src-tauri/tauri.linux.conf.json", "utf8"),
    );
    const selected = args.findIndex(
      (arg) => arg === "--bundles" || arg === "-b",
    );
    const targets =
      selected < 0
        ? config.bundle.targets
        : args
            .slice(selected + 1)
            .join(",")
            .split(",");
    if (
      targets.includes("appimage") &&
      config.bundle.linux.appimage.bundleMediaFramework
    ) {
      mediaPlugins = mkdtempSync(path.join(tmpdir(), "chatplus-gstreamer-"));
      const { stageMediaPlugins } = await import("./linux/appimage-media.mjs");
      stageMediaPlugins(mediaPlugins);
      env.GSTREAMER_PLUGINS_DIR = mediaPlugins;
    }
  }
  if (process.platform === "darwin" && args[0] === "build") {
    const { version } = JSON.parse(readFileSync("package.json", "utf8"));
    const plist = macosPreviewInfo(
      version,
      readFileSync("src-tauri/Info.plist", "utf8"),
    );
    if (plist) {
      tempInfo = mkdtempSync(path.join(tmpdir(), "chatplus-bundle-info-"));
      const infoPlist = path.join(tempInfo, "Info.plist");
      writeFileSync(infoPlist, plist);
      const delimiter = args.indexOf("--");
      args.splice(
        delimiter < 0 ? args.length : delimiter,
        0,
        "--config",
        JSON.stringify({ bundle: { macOS: { infoPlist } } }),
      );
    }
  }
  const result = spawnSync(
    process.execPath,
    [require.resolve("@tauri-apps/cli/tauri.js"), ...args],
    { env, stdio: "inherit" },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  if (tempInfo) rmSync(tempInfo, { recursive: true, force: true });
  if (mediaPlugins) rmSync(mediaPlugins, { recursive: true, force: true });
}
