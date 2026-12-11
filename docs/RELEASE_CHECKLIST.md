# Release checklist

Version tags trigger the native matrix signed draft-release pipeline for Windows
x64, Linux x64 and macOS Apple Silicon/Intel. Every new draft is marked prerelease,
including plain tags such as `v1.0.0`. Publishing and stable promotion are separate
maintainer actions. New platforms need [native acceptance](PLATFORMS.md) before
distribution. The upstream Linux glib dependency must pass the locked graph, strict audit
and optimized regression checks. Verify the archived backport independently.

Keep the candidate commit, tool versions, test results and final artifact hashes
with the release record. An unchecked or unavailable check is not a pass.

## Source and validation

For 1.0.0, treat the platform matrix below as the support contract. Keep new
platforms explicitly marked candidate until their native checklist passes, retain
existing settings/session identities through upgrades, and publish only capabilities
actually exercised on the advertised systems. A version bump does not complete
these checks.

- [ ] Review the source revision and confirm it contains no private files,
      account profiles, machine paths or development fixtures.
- [ ] Synchronize versions in npm, Cargo and Tauri manifests/lockfiles with the
      intended tag, and write user-facing release notes.
- [ ] Run the [automated gates](TESTING.md), dependency/secret audits and
      [target-specific dependency policy](DEPENDENCY_POLICY.md).
- [ ] Verify the upstream glib resolution and archived backport with `node scripts/check-glib-backport.mjs --metadata`
      and `node scripts/audit-linux.mjs`. On Linux, record the `glib_variant_iter`
      integration test in debug and release modes. Keep the original-registry
      advisory review with the release evidence.
- [ ] Require all four native CI jobs, CodeQL and security checks on the exact tagged main
      commit. Review failures and advisories rather than suppressing them.
- [ ] Complete [Windows acceptance](WINDOWS_ACCEPTANCE.md) for the candidate,
      including isolated profiles, background startup, notifications, read
      actions, links, downloads, themes and DPI.
- [ ] Complete macOS 14+ Apple Silicon/Intel and Linux acceptance in
      [platform support](PLATFORMS.md), including two-account isolation,
      notifications, Edit shortcuts, restart and signed upgrade behavior.
- [ ] Review remote-view capabilities, local command origin checks and provider
      navigation/permission boundaries.

## Packaging and signing

- [ ] Provision production signing as described in
      [UPDATER_SIGNING.md](UPDATER_SIGNING.md). Keep private credentials outside
      source and limited to the release build step.
- [ ] Pass strict dependency checks for every target. Verify the single registry glib
      resolution and the archived source provenance. Keep the advisory ignore list empty.
- [ ] Build signed NSIS, AppImage and macOS update packages using the tag workflow. Keep package version,
      tag, source commit, manifest URL and signature aligned.
- [ ] Verify the collected package with the production signature fixture.
- [ ] Review the offline startup evidence for the signed Linux AppImage from
      each compatibility runner. Match its SHA-256 to the canonical download
      and its legacy Linux updater alias. Verify that both sidecars match the
      Linux signature in the channel manifest.
- [ ] Review all four provenance records and updater manifest targets; verify
      that `.dmg` and `.deb` manual downloads are not used as update payloads.
- [ ] Check Debian's internal package version with `dpkg-deb --field PACKAGE.deb Version`.
      The release workflow writes `1.1.0~alpha.4` for `1.1.0-alpha.4` so Debian
      sorts previews before the stable package. For local Tauri builds, apply
      `bash scripts/linux/deb-prerelease-version.sh PACKAGE.deb SEMVER` before
      computing checksums. The filename, executable version and AppImage keep SemVer.
- [ ] Inspect installer name, publisher, icon, license, architecture and contents.
      Exclude local profiles, private URLs, build logs and debug fixtures.
- [ ] Generate npm/Rust SBOMs and retain required third-party notices and
      corresponding source. See [LICENSING.md](LICENSING.md).
- [ ] Match the bundled glib license and copyright notices to the linked package.
      Retain the archived glib source, license and provenance in source distributions.
- [ ] Finalize distribution filenames and signing before generating checksums.
      Verify downloaded bytes against `SHA256SUMS.txt` and artifact attestations.
- [ ] Check app/installer Authenticode and scan the final files with an active,
      updated antivirus engine. Record actual results; updater signing does not
      imply Authenticode or remove SmartScreen warnings.
- [ ] Verify macOS Developer ID signing/notarization separately when configured;
      a Tauri update signature does not establish Apple trust. Confirm the
      actual Gatekeeper behavior of the distributed image.
- [ ] Inspect both built macOS `Info.plist` files. For Alpha 4 the display version
      is `1.1.0` and the development build version is `1.1.0a4`. The app and
      update channel still report `1.1.0-alpha.4`.

Useful verification commands, with the final artifact substituted:

```powershell
Get-FileHash -LiteralPath '<artifact>' -Algorithm SHA256
Get-AuthenticodeSignature -LiteralPath '<artifact>'
gh attestation verify '<artifact>' -R Swiph3l/synology-chatplus-desktop
```

Changing or signing a file invalidates its earlier hashes and scan results.
Keep raw local evidence outside the checkout. Any third-party binary scan upload
must use an artifact intended for public distribution.

## Installation and updates

- [ ] Fresh-install on clean Windows with WebView2 present and absent.
- [ ] Fresh-install the `.dmg` on macOS 14+ for each architecture and the Linux
      `.deb`/AppImage on the supported WebKitGTK 4.1 distribution. Verify executable
      permission, FUSE requirements and package dependencies.
- [ ] Upgrade from a supported prior production-key version. Verify the installed
      version, settings, isolated provider sessions and normal restart behavior.
- [ ] Exercise stable/beta eligibility with **Include beta updates** off and on;
      confirm drafts and downgrades are excluded.
- [ ] Test network failure, cancellation, signature rejection and confirmation
      before installation.
- [ ] Verify single-instance handling, close-to-tray and autostart after login.
- [ ] Test uninstall/reinstall, shortcut and autostart cleanup, and data-retention
      choices without modifying unrelated files.

## Publication

- [ ] For the 1.1 preview, verify in the packaged app that selecting a GIF in Mattermost inserts it in the composer and ordinary external links still ask for confirmation. Once the prerelease is public and the fix is verified, close [issue #68](https://github.com/Swiph3l/synology-chatplus-desktop/issues/68) with a link to the published prerelease.
- [ ] Review the generated Download section and the draft verification step. It
      matches uploaded files, URLs, sizes and GitHub SHA-256 digests to the staged
      installers, updater payloads, sidecar signatures, channel manifest and checksums.
- [ ] Save the four `evidence-<tag>-<target>` artifacts in the release record
      before Actions retention expires (90 days or the repository limit). Each
      contains the npm and native Rust SBOMs, inventory notes and the exact build
      commit. Use them to review distribution notices and corresponding source.
      The public draft carries attestations for the distribution files.
- [ ] Capture current, sanitized [screenshots](screenshots/README.md) if needed.
- [ ] Approve initial publication as a prerelease with the unchanged reviewed
      artifacts. Confirm discovery with **Include beta updates** on, exclusion
      with it off, and retain source and recovery downloads.
- [ ] After acceptance, a plain SemVer release such as `v0.9.0` can be promoted
      by clearing its GitHub prerelease flag. Keep the same tag, signed files,
      checksums and `latest.json`; confirm stable users can discover it.

Promotion does not rebuild an artifact or make an equal version an update.
Testers already running `0.9.0` keep those accepted bytes. If a published
candidate needs code changes, prepare a higher version instead of replacing
its tag or files. A hyphenated version such as `0.9.0-beta.1` remains a SemVer
prerelease even if its GitHub flag is cleared; its stable successor needs its
own plain version and signed artifacts.

## Download statistics

Run `node scripts/release-downloads.mjs` to compare published releases. For the
per-asset names, architectures, sizes, counts and URLs, add `--csv downloads.csv`
or `--json downloads.json`. The report reads the GitHub Releases REST API. Public
data is available anonymously. A read-only `GH_TOKEN` can raise the API quota.

Windows setup and AppImage counts include automatic updates. macOS updates use
separate archives. The report groups standalone Windows downloads, update archives,
signatures, metadata and reports separately in its JSON export. GitHub supplies
no release-asset count for its automatic source archives. Older releases have
had more time to accumulate downloads. Use this as a maintainer report. Public
adoption counters would conflate reinstalls, automated downloads and people.

GitHub repository traffic is a separate, access-controlled, rolling 14-day
dataset of views, clones and popular referrers. It does not identify installer
languages or download geography. See [GitHub's traffic API](https://docs.github.com/en/rest/metrics/traffic)
and [release assets API](https://docs.github.com/en/rest/releases/assets).
