# Windows provider benchmarks

## Alpha 4 media on Windows

On December 11, 2026, the signed-out media probes used release-mode x64 binaries for the Alpha 3 tag (`dccd42d`) and the Alpha 4 candidate. Both ran on Windows build 26300, WebView2 158.0.4370.61, with 32 logical processors. Each binary used its own test-only application identifier. The tests used public media and a loopback fixture in private Windows desktops. Neither test stored audio.

| Workload                         | Build   | Complete samples | Processes | Private MiB | Working set MiB |  CPU % |
| -------------------------------- | ------- | ---------------: | --------: | ----------: | --------------: | -----: |
| Spotify public preview playing   | Alpha 3 |              6/6 |        29 |     1,586.5 |         2,279.2 | 0.2815 |
| Spotify public preview playing   | Alpha 4 |              5/6 |        29 |     1,552.5 |         2,227.5 | 0.5205 |
| Full TikTok video playing, muted | Alpha 3 |              6/6 |        14 |       966.9 |         1,321.5 | 0.4804 |
| Full TikTok video playing, muted | Alpha 4 |              6/6 |        14 |     1,142.3 |         1,331.7 | 1.1526 |
| TikTok hidden, Spotify selected  | Alpha 3 |              6/6 |        22 |     1,560.4 |         1,850.2 | 0.9188 |
| TikTok hidden, Spotify selected  | Alpha 4 |              6/6 |        22 |     1,725.7 |         1,808.1 | 1.1042 |

The figures are medians across the entire application process tree, sampled every two seconds for 12 seconds. One Alpha 4 Spotify sample had incomplete process counters and was excluded. Private bytes can be added across processes. Total working sets count shared pages more than once. CPU percentages use the 32-processor total. Each build ran each workload once. The live video, site resources, caches and host activity can differ between runs.

The Spotify workspace loaded a local Synology fixture, the signed-out Discord page and the public Spotify player. During the Balanced capture the Spotify-scoped Windows audio session produced 64/64 positive readings on Alpha 3 and 59/59 on Alpha 4. The candidate exposed EME and Media Session, reported probable AAC support, accepted temporary Widevine and PlayReady AAC configurations and rejected the tested FairPlay configuration. Its public preview exposed no eligible writable HTML media volume. Protected playback requires a separate licence and an eligible account.

In a second Alpha 4 run the public preview produced 162/162 positive playing readings and 0/20 paused readings across Performance, Balanced, Eco and Custom. Each policy retained the same player document through switches to Synology and Discord, minimization, tray hiding and restoration. The Spotify rail icon showed its playing indicator in the foreground and after switching to Synology, and cleared it on Pause. On the ordinary signed-out full track, a Play click yielded 0/10 positive readings and no active media element.

The TikTok workspace had three configured services. The active video played in the full-site TikTok view. Switching to Spotify left TikTok loaded and started the Spotify service. The additional browser processes and their memory belong to the combined workload. On Alpha 4 the video advanced from 0.152 to 13.001 seconds, stayed paused at 13.304 seconds throughout the hidden capture and was paused at 13.393 seconds after returning. These runs explicitly enabled pause on Alpha 3 and used the saved-settings default on Alpha 4. The subsequent silent synthetic Mattermost event appeared on the Alpha 4 rail within 65 ms and native submission was visible within 85 ms.

The Alpha 3 QA executable SHA-256 was `18b1aae6a6bf9e172c3525570b6a31c2eee3ec30a3d5206ec2837765eeaf2366`. The Alpha 4 QA executable SHA-256 was `af9a3471c722be042cb74a81a2ba511e77584bede73041da3704a43a78f52118`. To repeat the Spotify capture, set `CHATPLUS_SPOTIFY_MEASURE_TREE=1` for `python -B tests/windows-spotify-audio.py --run <fresh-directory>`. Use `tests/windows-provider-benchmark.py --live-tiktok-only` for the live video workload with a fresh QA binary, identifier and output directory. [Spotify verification](providers/spotify.md) · [TikTok verification](providers/tiktok.md)

## Earlier RC comparison

On December 1, 2026, the baseline and candidate used the same number of processes for an empty workspace, a local Synology fixture and two local Mattermost fixtures. Twelve alternating Mattermost rail clicks reached the persisted active service in a median of 22.1 ms on the baseline and 21.7 ms on the candidate. A single run per build and workload does not establish a performance trend.

## Process groups

| Workload                                                       | Build | Workspace ready (ms) | Native WebViews | Processes (median) | Private MiB (median) | Private MiB change | CPU % (median) |
| -------------------------------------------------------------- | ----- | -------------------: | --------------: | -----------------: | -------------------: | -----------------: | -------------: |
| Empty workspace                                                | Main  |                  476 |               1 |                  8 |                191.3 |               −2.6 |         0.0241 |
| Empty workspace                                                | RC    |                  484 |               1 |                  8 |                189.7 |               −2.6 |              0 |
| One local Synology ChatPlus                                    | Main  |                  627 |               2 |                 14 |                369.9 |               −1.8 |              0 |
| One local Synology ChatPlus                                    | RC    |                  673 |               2 |                 14 |                372.8 |               −3.5 |              0 |
| Two local Mattermost services, 12 switches                     | Main  |                1,112 |               3 |                 20 |                528.1 |              −22.4 |         0.5543 |
| Two local Mattermost services, 12 switches                     | RC    |                  617 |               3 |                 20 |                523.7 |              −21.8 |         0.4767 |
| Start in tray, one local Synology ChatPlus                     | Main  |                  118 |               2 |                 14 |                361.3 |               −3.0 |              0 |
| Start in tray, one local Synology ChatPlus                     | RC    |                  108 |               2 |                 14 |                370.2 |               −3.4 |              0 |
| Two-minute idle, empty workspace                               | Main  |                  436 |               1 |                  8 |                181.8 |               −5.7 |              0 |
| Two-minute idle, empty workspace                               | RC    |                  423 |               1 |                  8 |                182.5 |               −5.3 |              0 |
| Selected TikTok Messages and configured Spotify, both unloaded | RC    |                  390 |               1 |                  8 |                190.7 |               −2.8 |              0 |

Restoring the two configured media services added zero service controllers. The shell showed the local TikTok landing. Selecting Spotify showed its local launcher. The screenshots were refreshed at revision `1181805` and contain only the synthetic local workspace. [TikTok landing](screenshots/desktop-110-tiktok-landing.png) · [Spotify landing](screenshots/desktop-110-spotify-landing.png)

All six samples in each 12-second run and all 60 samples in each two-minute run had complete process-tree counters. The collector walks the host's descendant process tree with process creation-time matching. Private bytes measure committed memory private to those processes and can be added without counting shared pages twice. CPU is the sum of process CPU-time deltas divided by wall time and 32 logical processors. A median of zero means at least half the measured intervals rounded to zero. Private MiB change is the final complete sample minus the first. The two-minute observation cannot establish long-term memory growth.

The timer starts just before process launch. Workspace readiness is the first visible fixture window at least 800 client pixels wide with a WebView controller. The tray case uses the first hidden workspace with a controller. The harness waits separately for the expected number of controllers, waits two seconds, then attaches the collector for 12 seconds at two-second intervals. The longer idle workload uses 120 seconds. Switch latency ends when the selected fixture ID is persisted. Screen paint, message rendering and delivery require separate measurements.

## Environment and sizes

The runs used Windows build 26300, 32 logical processors, 125.7 GiB of physical memory and WebView2 158.0.4370.45. They ran on a development workstation alongside other work. Each source checkout received a new application identifier, an unsigned native debug build and the normal production web bundle. Each workload restarted its application. The two builds used separate fresh user profiles and operating-system caches were warm. The local HTTP fixture served a static document. No account, cookies, notifications or server from an existing profile entered the run.

| Build       | Git revision                               | Debug executable SHA-256                                           | Executable bytes | Production web assets (uncompressed bytes / files) |
| ----------- | ------------------------------------------ | ------------------------------------------------------------------ | ---------------: | -------------------------------------------------: |
| Main        | `32f88fdfde9c2c9abfca5c44897e5f2f3ac41d1d` | `1ea74bf8e066c206c5bc948f1d6763dc999eeb743bb5b5ba256800d6a025f0bd` |       28,541,952 |                                       677,784 / 27 |
| v1.1.0-rc.1 | `fd8e8b7a77817eb7f199fb8384d5d910d1de0e08` | `b3220cde4c0846e9537d814c86b9f25a149ccf03fcf2f4373383df266da44f36` |       29,122,048 |                                       715,085 / 32 |

The production web bundle grew by 37,301 uncompressed bytes (5.5%). These byte counts cover the complete `dist` directory. The native executable figures apply to the instrumented build configuration above. Installer compression and platform-specific runtime redistribution affect release download size.

## Signed-out TikTok playback and a synthetic notification

An additional Windows run used native candidate revision `1181805a482e673509c2a3a7c3664345051e2cc5` (debug executable SHA-256 `bb9a864c713d2bb5e76f54523cc225a9b7530badcc01e87e5de9bd095cf7b59b`). A new profile had three configured services. TikTok was explicitly opened in Full TikTok mode with per-service audio muted and background pause enabled. Spotify retained its local landing, and the synthetic Mattermost service remained unloaded throughout the media samples. Only the live probe enabled scoped loopback WebView2 debugging to confirm HTML video state. The private-byte and CPU figures include every attributed descendant. All six two-second samples were complete in both workloads.

| Workload                                     | Processes (median) | Private MiB (median) | CPU % (median) | Observed video state                        |
| -------------------------------------------- | -----------------: | -------------------: | -------------: | ------------------------------------------- |
| Full TikTok active, signed out               |                 16 |              1,161.1 |         0.7726 | Playing, time advanced from 0.15 to 12.84 s |
| Spotify landing selected, TikTok kept loaded |                 16 |              1,035.8 |         0.0246 | Paused at 12.871 s throughout the capture   |

On returning to TikTok, its page attempted to resume. Chat+ paused it by the next media event. The video was paused at 12.938 seconds when checked 750 ms after the switch. Trusted interaction within the visible site releases the hold. A live feed varies with content, network, region and runtime. These are individual observations from one video with no audio output.

After those captures, the harness opened the loopback Mattermost fixture, switched back to Spotify and fired one silent Web Notification in the background fixture. Its WebView permission was granted. Within 65 ms the rail displayed unread activity. Within 85 ms the local Settings window reported successful native submission. These are upper bounds that include WebView inspection and polling, for one event. OS display time and delivery from an authenticated remote sender remain unmeasured.

## Reproduction

On Windows, create separate worktrees at `32f88fd` (main baseline) and `231340d` (candidate). The latter has the same source tree as the original benchmark build `fd8e8b7`. The table records the original binary hashes. Rebuilding embeds a new build time and commit identity. Install each checkout's locked Node dependencies and use the repository's Windows Rust/MSVC build environment. Keep the candidate's acceptance scripts available to drive both binaries. In each worktree, use the following PowerShell sequence. Set `$harness` to the absolute path to this revision's `tests/windows-provider-benchmark.py`. Use `--media --screenshots` only for the candidate.

```powershell
$id = 'io.github.swiph3l.chatplus-desktop.bench' + [guid]::NewGuid().ToString('N')
$cfg = Join-Path $env:TEMP ($id + '.json')
@{ identifier = $id } | ConvertTo-Json | Set-Content -Encoding ascii -LiteralPath $cfg
npm ci
node scripts/tauri.mjs build --debug --no-bundle --config $cfg
$bin = (Resolve-Path 'src-tauri/target/debug/chatplus-desktop.exe').Path
$output = Join-Path $env:TEMP ($id + '-samples')
python -B $harness --binary $bin --identifier $id --output $output
```

The harness checks that the identifier is embedded in the binary and that its Windows profile directories are unused. It writes one summary plus the collector's per-process samples, role totals and runtime provenance under the output directory. Both isolated profiles remain available for local inspection. Only synthetic screenshots explicitly captured from the local application shell belong in documentation.

To repeat the live check, build revision `b62a2f5`, which has the same tree as the measured `1181805` under a new benchmark identifier and add `--live-tiktok-only` to the Python invocation. This opens the public site, verifies foreground and hidden playback through HTML video state, and submits one silent synthetic notification. The output adds two process-tree captures and `playback.json`. Use `--screenshots-only` with another fresh identifier to capture just the local landings. The signed-in Spotify app, Spotify playback alongside active workspaces, and authenticated cross-platform messaging require eligible test sessions. See the [provider compatibility matrix](PROVIDER_COMPATIBILITY.md) and [TikTok verification](providers/tiktok.md) for the corresponding coverage.
