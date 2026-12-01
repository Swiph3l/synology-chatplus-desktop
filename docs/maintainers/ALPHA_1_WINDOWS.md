# Windows acceptance for 1.1.0-alpha.1

On December 1, 2026, two production-mode builds used the same temporary Tauri identifier on Windows 11 Pro x64 build 26300 with WebView2 158.0.4370.45. Both used the application's saved settings and native WebView profile directories under that identifier. The tests used generated loopback services and left the installed Chat+ profile untouched.

| Version       | Source    | Test executable bytes | SHA-256                                                            |
| ------------- | --------- | --------------------: | ------------------------------------------------------------------ |
| 1.0.6         | `6904759` |            17,954,304 | `a795051439e32140cd8ded1a8500b4770d7f83cb9b13047f5ac421fd03c32ac8` |
| 1.1.0-alpha.1 | `ef5d7ad` |            19,440,640 | `fb1805f3cf7f644985e1a96ba959158e5338c3d4003f208704e05441a99157f8` |

These were local executable builds with `node scripts/tauri.mjs build --no-bundle --config <fixture-config>`. Windows version metadata reported the intended version in both. The test switched executables against the same profile. The signed updater, NSIS installation and Authenticode are separate checks.

## Profile and native desktop checks

- Two same-origin Mattermost WebViews set different persistent HttpOnly cookies and localStorage markers on 1.0.6. In the stable UI, the tester selected the second service, saved the light theme, and exited. Alpha verified both cookies on the wire and both localStorage markers in their originating views without setting either again. It retained service IDs, URLs, names, notification preferences, active service, theme, language, disabled automatic updates and Generic notification previews.
- The saved maximized window restored at 1920 × 989 client pixels and 96 DPI. The visible service occupied 1864 × 959 pixels beside the rail. In a separate normal window, expanding and collapsing Mini Player changed the height of the same native child from 580 to 536 and back. Quick Switch reduced its width from 864 to 680 and returned it to 864.
- A second launch restored the hidden maximized tray window. The provider child followed two monitors at 96 DPI. The loopback recovery fixture received four entry retries and one after a synthetic Windows resume message. The active, unauthorized and redirected documents received no extra requests. Starting with Spotify or TikTok selected created only the shell WebView and left the media profiles unopened.
- The live Settings view presented the media and communication catalog. Light Appearance, light and dark Performance, Diagnostics and Notification Center opened in the test profile. The application footer displayed `1.1.0-alpha.1`. The expanded Notification Center repeated its title. Commit `91492cf` gives the field group the name of the existing disclosure, and all 70 Settings tests passed.
- WebView2's native memory target readback showed Low for a quiet background service in Balanced and Eco, and Normal in Performance. In Custom, the Optimize background services preference changed Low to Normal. The selected visible service stayed at Normal. Eco enabled reduced motion. A local WAV playing in the background under Eco kept its WebView at Normal and then switched to Low once paused. This verifies the audio signal and memory policy on the test runtime. It does not establish that each provider signals every call or attachment transfer.

## Matched process measurements

Each row uses six complete samples at two-second intervals after the same startup wait. The [process collector](../../scripts/profile-process-tree.ps1) deduplicates process identities and reports additive private committed bytes, not unique resident pages. CPU is averaged per interval and normalized by this machine's 32 logical processors. Workspace ready measures process start to the first detected window in the expected visible or tray state. An apparent CPU value of zero means that the median interval recorded no measurable difference at the sampling resolution.

| Scenario                                                   | WebViews / processes, stable → alpha | Private MiB, stable → alpha | CPU %, stable → alpha | Workspace ready ms, stable → alpha |
| ---------------------------------------------------------- | ------------------------------------ | --------------------------- | --------------------- | ---------------------------------- |
| Empty workspace                                            | 1 / 7 → 1 / 7                        | 188.0 → 186.1               | 0 → 0                 | 392 → 398                          |
| Local Synology                                             | 2 / 13 → 2 / 13                      | 359.9 → 370.2               | 0 → 0                 | 924 → 1211                         |
| Local Synology in tray                                     | 2 / 13 → 2 / 13                      | 362.5 → 366.9               | 0.0221 → 0            | 203 → 84                           |
| Two local Mattermost services, alternating selection       | 3 / 19 → 3 / 19                      | 523.1 → 523.9               | 0.3745 → 0.6145       | 657 → 669                          |
| Alpha with TikTok and Spotify both configured and unopened | 1 / 7                                | 196.9                       | 0                     | 343                                |

Twelve clicks per version selected and persisted the intended Mattermost instance. Median click-to-persistence time was 21.75 ms on 1.0.6 and 16.7 ms on alpha. An alternating Synology restart check then discarded one warm-up per version and measured five starts each. Its median from process launch to both a visible workspace and a served loopback request was 558 ms on stable and 567 ms on alpha. The first paired benchmark produced a larger Synology startup difference. These single-machine measurements establish the resource counts and timings for the stated workloads. They do not establish a general speedup or an account-level workload trend. The earlier, separate main-versus-RC comparison remains available. [Provider benchmark methodology](../PROVIDER_BENCHMARKS.md)

## Media and remaining acceptance

- A muted signed-out video on the public TikTok site progressed from 0.152 to 12.837 seconds. Switching to the Spotify landing paused video at 12.866 seconds throughout the hidden capture. It remained paused after returning to TikTok. This exercised the current alpha binary with **Pause videos when this service is hidden** enabled.
- A synthetic background Mattermost notification reached the service rail in at most 55 ms and Windows acknowledged native submission in at most 90 ms. Both bounds include polling. Neither measures visible toast time.
- The Spotify client and authorized test credentials were unavailable. The native desktop displayed the Spotify landing and Mini Player. Authenticated audio, playback continuity with the installed Spotify player, provider login and TikTok messages still require acceptance. [Earlier playback and runtime evidence](PROVIDER_INTEGRATION_1_1.md)
