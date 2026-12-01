export function macosPreviewInfo(version, plist) {
  const preview = /^(\d+\.\d+\.\d+)-(alpha|beta|rc)\.(\d+)$/.exec(version);
  if (!preview) return;
  const [, shortVersion, stage, build] = preview;
  if (+build < 1 || +build > 255) {
    throw new Error("macOS preview build number must be between 1 and 255");
  }
  const bundleVersion =
    shortVersion + { alpha: "a", beta: "b", rc: "fc" }[stage] + build;
  const end = /<\/dict>\s*<\/plist>\s*$/;
  if (
    !end.test(plist) ||
    /<key>CFBundle(?:ShortVersionString|Version)<\/key>/.test(plist)
  ) {
    throw new Error(
      "Expected the project Info.plist template without version overrides",
    );
  }
  return plist.replace(
    end,
    `    <key>CFBundleShortVersionString</key>
    <string>${shortVersion}</string>
    <key>CFBundleVersion</key>
    <string>${bundleVersion}</string>
</dict>
</plist>
`,
  );
}
