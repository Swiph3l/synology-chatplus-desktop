# Dependency policy

Dependency changes must preserve supported runtimes, compatible native bindings,
license obligations and signed update verification. The manifests and lockfiles
are the version inventory; this guide describes the checks required to change them.

## Version compatibility

- Keep the JavaScript Tauri API, native Tauri and CLI on compatible minor lines.
  Upgrade Windows and WebView2 COM bindings together with their Tauri parents.
  Dependabot skips breaking version updates for the `windows` crate, including
  jumps between 0.x lines. Compatible patches and security updates remain
  enabled. For a manual migration, check the bindings used by Tauri, Wry and
  WebView2 and compile the locked dependency tree on Windows.
  Run `npm run check:dependencies` to check these relationships.
- Keep `@types/node` on the oldest supported Node major in `package.json`.
  Review CI and typings together when changing supported runtimes.
- Commit npm and Cargo lockfile changes. Prefer targeted updates and review
  transitive changes before accepting a new lockfile.
- Treat compiler, bundler, native binding and updater migrations as coordinated
  changes. Include migration work and relevant native acceptance in the PR.
- Pin GitHub Actions to full commit SHAs with readable version comments. Review
  action runtimes, permissions and artifact behavior when updating.

## Security and license gates

The [security workflow](../.github/workflows/security.yml) runs npm auditing,
RustSec, cargo-deny and Gitleaks. [deny.toml](../deny.toml) defines the dependency
policy; [check-dependencies.mjs](../scripts/check-dependencies.mjs) checks
cross-language version constraints.

```sh
npm run check:dependencies
npm audit
node scripts/check-glib-backport.mjs --metadata
cargo audit --file src-tauri/Cargo.lock
cargo deny --manifest-path src-tauri/Cargo.toml --config deny.toml --locked check
node scripts/audit-linux.mjs
```

The default cargo-deny target is `x86_64-pc-windows-msvc`, including build and
development dependencies. Each signed release job additionally runs the strict
gate for its actual target: `x86_64-pc-windows-msvc`, `x86_64-unknown-linux-gnu`,
`aarch64-apple-darwin` or `x86_64-apple-darwin`. Vulnerabilities, unsoundness, yanked crates, unapproved
licenses and unknown sources fail the gate. The advisory ignore list is empty.
Direct unmaintained dependencies fail; transitive maintenance notices remain
visible in the whole-lockfile audit and need dependency review.

Third-party licenses remain in force under the project's GPL license. The
crate-specific `webpki-root-certs` exception permits CDLA-Permissive-2.0 and retains
its license text in [third-party](../third-party/webpki-root-certs-LICENSE.txt).
See [licensing](LICENSING.md) for distribution requirements.

## Linux advisory boundary

GTK 0.19 and WebKitGTK 3 share the official glib 0.22 crate from crates.io.
The locked Linux graph must contain exactly one stable glib on this line,
selected by both runtime consumers. RustSec lists the upstream fix for
[RUSTSEC-2024-0429](https://rustsec.org/advisories/RUSTSEC-2024-0429.html)
from 0.20.0 onward. Cargo verifies registry checksums against the committed
lockfile. The resolution check also compares the shipped glib notices with
the resolved package.

Earlier releases used a [glib 0.18.5 backport](../vendor/glib-0.18.5).
The [provenance manifest](../security/glib-backport.json) records the original
archive, all 121 file hashes and the exact
[upstream fix](https://github.com/gtk-rs/gtk-rs-core/commit/05dff0ee696f9bcd8617cd48c4b812d046d440cb).
The [source and resolution check](../scripts/check-glib-backport.mjs)
authenticates these archived sources independently of the runtime.

The [Linux audit](../scripts/audit-linux.mjs) runs RustSec on the actual release
lockfile and rejects any advisory for the shipped glib. It checks the original
0.18.5 registry identity in a separate historical inventory and requires its
known advisory to remain visible. Cargo-deny enforces the Linux target policy
with an empty advisory ignore list.

Run the source/audit checks on any development host with Cargo, cargo-audit and cargo-deny.
On Linux, also run the integration regression in both build modes; optimized
execution matters for this pointer-write defect:

```sh
node scripts/check-glib-backport.mjs --metadata
node scripts/audit-linux.mjs
cargo deny --manifest-path src-tauri/Cargo.toml --config deny.toml --target x86_64-unknown-linux-gnu --locked check
cargo test --locked --manifest-path src-tauri/Cargo.toml --test glib_variant_iter
cargo test --release --locked --manifest-path src-tauri/Cargo.toml --test glib_variant_iter
```

Record results for the candidate revision. Linux failures block the aggregate
release across all four targets. Test the operating system's native libraries
and packaged runtime as part of platform acceptance.

Inspect normal/build and development edges when evaluating reachability:

```sh
cargo tree --locked --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc --edges normal,build,dev -i <crate>
cargo tree --locked --manifest-path src-tauri/Cargo.toml --target x86_64-unknown-linux-gnu --edges normal,build,dev -i <crate>
```

Dependency presence establishes graph reachability, not an exploitable call path.
Do not force incompatible child versions or add a second fixed crate and assume
the original vulnerable chain is repaired. Prefer compatible parent upgrades.

### Linux D-Bus dependencies

The Tauri notification, opener and single-instance plugins still require
`zbus` 5 on Linux. Version 5.19.2 retains the
[backported fix for RUSTSEC-2026-0724](https://github.com/RustSec/advisory-db/pull/3841)
and addresses [RUSTSEC-2026-0740](https://github.com/RustSec/advisory-db/blob/main/crates/zbus/RUSTSEC-2026-0740.md).
The locked `zvariant` 5.15.2 addresses
[RUSTSEC-2026-0741](https://github.com/RustSec/advisory-db/blob/main/crates/zvariant/RUSTSEC-2026-0741.md).
RustSec separately reports that the standalone
[`zvariant`](https://rustsec.org/advisories/RUSTSEC-2026-0370.html),
[`zbus_names`](https://rustsec.org/advisories/RUSTSEC-2026-0371.html) and
[`zvariant_derive`](https://rustsec.org/advisories/RUSTSEC-2026-0372.html)
crates are unmaintained. Their functionality moved into `zbus` 6.

After the [Tauri plugin migration](https://github.com/tauri-apps/plugins-workspace/issues/3716),
review the three plugins together. Updating only `notify-rust` leaves the
plugins' direct dependencies on `zbus` 5 in place. Check the Linux graph
for both major versions and rerun the whole-lockfile audit. Exercise
notification clicks and dismissal, opening an external link and launching
a second instance on a Linux desktop.

## Reviewing an update

Record the reason for the change, affected dependency paths, migration details
and validation in the PR. Run the applicable [test gates](TESTING.md), including
production asset checks. Native COM, session, notification and updater changes
also require the relevant [platform acceptance](PLATFORMS.md#native-acceptance-checklist)
and [Windows acceptance](WINDOWS_ACCEPTANCE.md) cases for affected targets.
Keep one-off audit output and machine-specific logs outside the source checkout.
