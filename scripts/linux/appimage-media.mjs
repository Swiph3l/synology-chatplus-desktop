import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync } from "node:fs";
import path from "node:path";

// linuxdeploy copies every module from its input directory. Select the desktop
// playback plugins explicitly so the signed AppImage is independent of unrelated
// codecs, capture devices or CDMs present on a particular build machine.
export function stageMediaPlugins(destination) {
  const libdir = execFileSync(
    "pkg-config",
    ["--variable=libdir", "webkit2gtk-4.1"],
    { encoding: "utf8" },
  ).trim();
  const source = path.join(libdir, "gstreamer-1.0");
  const video = existsSync(path.join(source, "libgstvideoconvertscale.so"))
    ? ["videoconvertscale"]
    : ["videoconvert", "videoscale"];
  for (const plugin of [
    "app",
    "audioconvert",
    "audiofx",
    "audiomixer",
    "audioparsers",
    "audiorate",
    "audioresample",
    "autodetect",
    "coreelements",
    "flac",
    "gio",
    "id3demux",
    "interleave",
    "isomp4",
    "matroska",
    "mpg123",
    "ogg",
    "opus",
    "pbtypes",
    "playback",
    "pulseaudio",
    "rawparse",
    "soup",
    "typefindfunctions",
    ...video,
    "videorate",
    "volume",
    "vorbis",
    "vpx",
    "wavparse",
  ]) {
    const file = `libgst${plugin}.so`;
    copyFileSync(path.join(source, file), path.join(destination, file));
  }
}
