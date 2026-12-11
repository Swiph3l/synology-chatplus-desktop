# Alpha 4 branch review

## Review after the alpha.4 test run

The base for this pass was `origin/main` at `4b42692755f7bf6ee595393bb8a9006fae723a7d`. Five PRs were open on December 11. The earlier review below records the state before that commit.

- [#78](https://github.com/Swiph3l/synology-chatplus-desktop/pull/78) updates the workflow pins to setup-node 7.2.0 and CodeQL 4.39.5. All eight version comments match their verified revisions.
- [#79](https://github.com/Swiph3l/synology-chatplus-desktop/pull/79) updates Vite to 8.4.1 along with Prettier and Node 22 typings. The updated npm lock retains css-what 8.1.0.
- [#70](https://github.com/Swiph3l/synology-chatplus-desktop/pull/70) updates the Tauri API and CLI to 2.13. The candidate pairs them with native Tauri 2.13 and Wry 0.58.2. Linux uses the matching GTK3 and WebKitGTK bindings and upstream glib 0.22. macOS passes the existing account identifier to the updated WebView builder.
- [#83](https://github.com/Swiph3l/synology-chatplus-desktop/pull/83) updates cc, getrandom and rcgen. The Windows job failed while activating a download link. Moving the fixture links reproduced the same empty request list. The test now invokes the visible named link through WebView2 accessibility before checking cancellation, the session cookie and the saved file bytes.
- [#80](https://github.com/Swiph3l/synology-chatplus-desktop/pull/80) requested tauri-runtime 2.12.4, tauri-build 2.7.6 and windows 0.101.0. The Tauri migration includes newer versions of both Tauri crates. The Windows bindings must stay on 0.62 while Tauri, Wry and WebView2 expose those types to the application. Testing the 0.101 change on Windows produced compiler errors at the window handle, string and COM boundaries. Revisit this part when the runtime crates publish compatible bindings. [Tauri 2.13 dependencies](https://docs.rs/crate/tauri/2.13.0) · [WebView2 COM dependencies](https://docs.rs/crate/webview2-com/0.39.1)

## Initial review against alpha.3

`git fetch origin` on December 11, 2026 confirmed that `origin/main` and the peeled `v1.1.0-alpha.3` tag both pointed to `dccd42d31d3683cbfe1b0061038de3426d43d76f`. The working directory and index on `main` were clean before the first change. At the time of the expanded branch review, two local media commits and in-progress changes were already present. They were preserved.

## Open pull requests against main

| PR and head                                                                   | Review and local decision                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [#72](https://github.com/Swiph3l/synology-chatplus-desktop/pull/72) `a9ddac5` | Included the two-line store lockfile patch. Upstream 2.5.1 fixes lock ordering during store creation, resource closing and exit. Existing path, serialization and atomic writer remain applicable. The original PR failed its Windows geometry step, so the candidate requires its own Windows restart and saved-geometry tests.                                                   |
| [#81](https://github.com/Swiph3l/synology-chatplus-desktop/pull/81) `fd40ef0` | Included the reviewed lockfile changes to rustls, libc, cc and find-msvc-tools. This changes neither direct interfaces nor the number of runtime dependencies. The PR's hosted native validations passed and its audit failed. Local auditing independently identified vulnerable serde_json and yanked Rust packages, and an npm dev dependency. These received targeted updates. |
| [#70](https://github.com/Swiph3l/synology-chatplus-desktop/pull/70) `d8c281b` | Deferred the JS API/CLI 2.13 migration. The locked Rust Tauri is 2.12 and the repository checks their minor versions. Frontend and native checks on this head failed.                                                                                                                                                                                                              |
| [#80](https://github.com/Swiph3l/synology-chatplus-desktop/pull/80) `5ab3139` | Deferred the Windows runtime migration. The patch changes direct Windows bindings to 0.101 while WRY/WebView2 still exchanges 0.62 COM values. It adds a second set of Windows crates. The runtime/interface alignment check must pass before migration.                                                                                                                           |
| [#79](https://github.com/Swiph3l/synology-chatplus-desktop/pull/79) `bad952e` | Deferred the Vite 8.4.1 bundler, Prettier and Node type changes. These are development tools. The PR does not update the flagged css-what package. Alpha 4 updates that test dependency separately and keeps the existing bundler for the native comparison.                                                                                                                       |
| [#78](https://github.com/Swiph3l/synology-chatplus-desktop/pull/78) `70d281b` | Deferred the CI-only setup-node and CodeQL revision changes. They affect CI and the release signing workflow, and the proposed version comments still describe the previous revisions. A separate workflow update can correct the comments and verify the hosted jobs.                                                                                                             |

The two accepted patches were applied individually after checking their diffs against the fetched base. There was no branch merge. A clean textual merge alone would accept both incompatible runtime proposals.

## Historical branches and independent worktrees

- The final source of the phase-I, phase-II and provider-integration series maps to reachable trees `e0e9844`, `02f9063` and `450ca81`. The provider-history and alpha-1 audit trees map to `58c8461` and `3e27929`. Residual tree differences concern workspace-only instructions and references to them.
- The old 0.9.1 backup tips match the tree of `337eff2`. The local-fixes backup matches `15bd47b`. Reviewed clipboard/Node fixes have equivalent patches. The 1.0.3/1.0.4 dependency, final-release and downloads-doc branches are represented in current history, with newer screenshots, guides or workspace instruction placement. AppImage compatibility on main includes additional EGL/Mesa checks.
- The old Windows, WebView2, window-state and single-instance Dependabot branches target versions already reached or surpassed. The Copilot plan has no file changes. Former alpha PR tracking refs and local reviews point to earlier dependency combinations. Current open heads were inspected independently.
- The historical native-install validation branch contains an installer QA workflow targeting specific 1.0.3/1.0.4 artifacts, registry entries and hosted test environments. Its hardcoded targets do not exercise this candidate. Nine other dirty validation/diagnostic worktrees contain old staged patches, provider audit fixtures, dependency experiments or private QA instrumentation. They were inspected separately from the clean application worktree and left in place.

## Fetched inventory

The table includes all 32 local branch refs, the 14 remote heads actually advertised by `git ls-remote --heads origin`, and nine additional local remote-tracking refs. Ahead/behind compares each tip to fetched `origin/main`. Dates are the committers' dates. Conflict counts are the number of unresolved paths reported by `git merge-tree` against that base, without changing a worktree or index. `main` shows the two commits present when the expanded review began.

| Ref                                                                      | Tip       | Date       | Behind | Ahead | Conflict paths |
| ------------------------------------------------------------------------ | --------- | ---------- | -----: | ----: | -------------: |
| `backup/0.9.1-accidental-merge-20261030`                                 | `430c494` | 2026-10-30 |    162 |     5 |              0 |
| `backup/0.9.1-before-date-correction-20261030`                           | `4bea6b7` | 2026-10-30 |    166 |     4 |             18 |
| `backup/alpha1-audit-before-timing-20261201`                             | `646b0bb` | 2026-12-01 |    122 |   113 |             68 |
| `backup/local-fixes-before-timing-2026-10-24`                            | `2362b03` | 2026-10-24 |    188 |    17 |             49 |
| `beta/fixes`                                                             | `42e5e95` | 2026-09-15 |    292 |     0 |              0 |
| `build/v1.0.4-dependencies`                                              | `6aa17a0` | 2026-11-19 |    122 |    20 |             13 |
| `contrib/draykons-retro`                                                 | `87e8759` | 2026-11-04 |    136 |     0 |              0 |
| `docs/v1.0.3-downloads`                                                  | `799c958` | 2026-11-15 |    122 |    12 |             13 |
| `docs/v1.0.4-download-links`                                             | `9d5e538` | 2026-11-19 |    122 |    51 |             60 |
| `feature/v1.1.0-phase-i`                                                 | `b5f6311` | 2026-11-21 |    122 |    62 |             62 |
| `feature/v1.1.0-phase-ii`                                                | `32f88fd` | 2026-11-28 |    122 |    92 |             72 |
| `feature/v1.1.0-provider-integrations`                                   | `4666815` | 2026-12-01 |    122 |   134 |             69 |
| `fix/appimagehub-12233`                                                  | `da0e683` | 2026-11-20 |    122 |    61 |             61 |
| `fix/clipboard-yanked-crate`                                             | `5475eb8` | 2026-10-23 |    211 |     1 |              0 |
| `fix/dependency-pr-closeout-20261023`                                    | `88c5c5b` | 2026-10-23 |    207 |     0 |              0 |
| `fix/mattermost-gif-picker`                                              | `b5f6311` | 2026-11-21 |    122 |    62 |             62 |
| `fix/node-types-runtime-baseline`                                        | `2d907f2` | 2026-10-23 |    211 |     1 |              0 |
| `integration/provider-history-november`                                  | `ef5d7ad` | 2026-11-30 |    122 |   105 |             68 |
| `main`                                                                   | `74ad9f5` | 2026-12-11 |      0 |     2 |              0 |
| `release/v1.0.3-dependencies`                                            | `d4b2e36` | 2026-11-15 |    122 |    10 |             12 |
| `release/v1.0.3-maintenance`                                             | `c9875ab` | 2026-11-14 |    127 |     8 |             12 |
| `release/v1.0.4-final`                                                   | `63a96a6` | 2026-11-19 |    122 |    40 |             60 |
| `release/v1.0.4-local`                                                   | `f6ddeb5` | 2026-11-19 |    122 |    51 |             61 |
| `release/v1.0.6`                                                         | `91eed27` | 2026-11-20 |     62 |     0 |              0 |
| `release/v1.1.0-alpha.3`                                                 | `dccd42d` | 2026-12-01 |      0 |     0 |              0 |
| `review/alpha1-codeql-74`                                                | `22dc58e` | 2026-12-01 |    122 |   107 |             69 |
| `review/alpha1-pr72`                                                     | `ff03a85` | 2026-12-01 |    122 |   106 |             68 |
| `review/alpha1-pr73`                                                     | `e01924d` | 2026-12-01 |    122 |   106 |             68 |
| `review/alpha1-pr76`                                                     | `fc6a85c` | 2026-12-01 |    122 |   106 |             68 |
| `review/dependabot-40-41-43`                                             | `9ce57ff` | 2026-10-23 |    206 |     3 |              3 |
| `review/dependabot-40-43`                                                | `100884a` | 2026-10-23 |    206 |     4 |              4 |
| `validation/v1.0.4-native-install`                                       | `c948e66` | 2026-11-19 |    122 |    24 |             13 |
| `origin/alpha-audit-pr/70` (cached)                                      | `c80dc8f` | 2026-12-01 |    122 |    93 |             72 |
| `origin/alpha-audit-pr/72` (cached)                                      | `9330567` | 2026-12-01 |    122 |   106 |             68 |
| `origin/alpha-audit-pr/73` (cached)                                      | `7299b5d` | 2026-11-30 |    122 |    63 |             62 |
| `origin/alpha-audit-pr/74` (cached)                                      | `3e9cedb` | 2026-11-30 |    122 |    63 |             63 |
| `origin/alpha-audit-pr/76` (cached)                                      | `b003a88` | 2026-12-01 |    122 |   106 |             68 |
| `origin/contrib/draykons-retro`                                          | `87e8759` | 2026-11-04 |    136 |     0 |              0 |
| `origin/copilot/fix-failing-github-actions-job`                          | `101dc88` | 2026-10-14 |    231 |     1 |              0 |
| `origin/dependabot/cargo/src-tauri/cargo-compatible-305e921b3b` (cached) | `b003a88` | 2026-12-01 |    122 |   106 |             68 |
| `origin/dependabot/cargo/src-tauri/cargo-compatible-a27256e00d`          | `fd40ef0` | 2026-12-07 |      0 |     1 |              0 |
| `origin/dependabot/cargo/src-tauri/cargo-compatible-ac07c20bf6` (cached) | `04a3136` | 2026-12-01 |      0 |     1 |              0 |
| `origin/dependabot/cargo/src-tauri/tauri-plugin-single-instance-2.5.4`   | `5e6c86d` | 2026-10-23 |    206 |     1 |              2 |
| `origin/dependabot/cargo/src-tauri/tauri-plugin-store-2.5.1`             | `a9ddac5` | 2026-12-01 |      0 |     1 |              0 |
| `origin/dependabot/cargo/src-tauri/tauri-plugin-window-state-2.5.0`      | `d2c661e` | 2026-10-23 |    211 |     1 |              0 |
| `origin/dependabot/cargo/src-tauri/tauri-windows-runtime-7ce7307f83`     | `5ab3139` | 2026-12-07 |      0 |     1 |              0 |
| `origin/dependabot/cargo/src-tauri/webview2-com-0.39.1`                  | `caee833` | 2026-09-16 |    292 |     1 |              2 |
| `origin/dependabot/cargo/src-tauri/windows-0.62.2`                       | `94f01a3` | 2026-09-16 |    292 |     1 |              2 |
| `origin/dependabot/github_actions/github-actions-2fe4df5559`             | `70d281b` | 2026-12-07 |      0 |     1 |              0 |
| `origin/dependabot/github_actions/github-actions-dd39455b1f` (cached)    | `22d42be` | 2026-11-30 |     61 |     1 |              0 |
| `origin/dependabot/npm_and_yarn/npm-compatible-559f5d6ce7`               | `bad952e` | 2026-12-07 |      0 |     1 |              0 |
| `origin/dependabot/npm_and_yarn/npm-compatible-582e49d058` (cached)      | `ee94412` | 2026-11-30 |     61 |     1 |              0 |
| `origin/dependabot/npm_and_yarn/tauri-javascript-afd9729548`             | `d8c281b` | 2026-12-07 |      0 |     1 |              0 |
| `origin/main`                                                            | `dccd42d` | 2026-12-01 |      0 |     0 |              0 |
| `origin/release/v1.0.6`                                                  | `91eed27` | 2026-11-20 |     62 |     0 |              0 |
