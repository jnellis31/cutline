# Engineering and validation

For the native app, see [desktop builds and validation](DESKTOP.md#build-and-verify).

## Build a checkout

Use Node 22.12 or later, npm and a current Chrome or Chromium. The source edition includes a lockfile, example project and sample media. Run commands from the folder containing `package.json`. Source-oriented commands in this guide require the source edition.

```sh
npm ci
npm run build
npm start -- --open
```

`npm run dev` builds the offline HTML templates and starts the TypeScript service with Vite middleware on port 5173. The production default is `127.0.0.1:4317`. Use `--port 0` for a free port, or `node bin/cutline.mjs -p PATH serve --open --port 0` to open a specific project. A successful start prints the local URL. Stop the server with Ctrl+C after recording or exporting. If browser capture is unavailable in your default browser, paste the printed loopback URL into desktop Chrome or Edge.

`npm run build` rebuilds `dist`. It bundles the CLI, local desktop engine, render worker and speech worker with esbuild, compiles the Studio and recorder clients with Vite, writes JSON Schemas and creates the embedded recorder and review template. `npm run recorder:build` only rebuilds those single-file browser assets. Run `node bin/cutline.mjs doctor` to see the local platform, executable versions, capture backends and speech availability.

| Environment variable | Effect |
| --- | --- |
| `CUTLINE_WORKSPACE` | Override the default project library at `workspaces`. |
| `CUTLINE_FFMPEG`, `CUTLINE_FFPROBE` | Paths to compatible executables. No arguments or shell fragments. |
| `CHROME_PATH` | Browser executable for the integration tests and the tutorial capture. |
| `XVFB_PATH` | Optional path to Xvfb for the isolated Chrome capture test and tutorial. |
| `CUTLINE_TEST_DISPLAY` | **Opt in** to the native integration test by supplying a dedicated test X11 display. The test records this display. Never point it at a personal desktop. |
| `CUTLINE_TOUR_OUTPUT` | Optional output folder for the tutorial MP4, VTT and editable project archive. |

## How the pieces fit together

1. **Shared project model.** `src/core/model.ts` defines strict projects, tracks, clips, assets, keyframes, versions, comments and markers. Ranges are half-open in integer timeline frames. Source offsets use seconds. The same parser and `applyBatch` run in preview, CLI, HTTP and MCP. A batch is validated against its expected revision. Complex actions such as camera moves, screen guides and audio ducking generate normal editable data.
2. **Local persistence.** `src/node/store.ts` serializes edits with an on-disk project lock, verifies media references and atomically replaces JSON. Every timeline change preserves the prior cut in `versions`. `src/node/snapshots.ts` stores these as gzip-compressed JSON with optional summary indexes. Legacy plain JSON is supported. The current cut remains plain JSON. Metadata is limited to 64 MiB per document and ZIPs transfer ordinary JSON with a bounded queue. A missing index falls back to the validated snapshot. Media are referenced by relative path. The Studio watches for changes by other tools and rejects stale edits. Pending proposals and live recorder credentials are outside project ZIPs.
3. **Playback.** `src/ui/transport.ts` controls media elements, canvas presentation and Web Audio. A timeline interval index finds active layers. A continuous audio clock drives fractional timeline positions. The canvas paints the latest whole frame. The preview audio scheduler looks ahead 1.25 seconds and schedules trims, gain envelopes and loops on the audio thread. It bounds whole-file decoding to audio-only assets up to 120 seconds and 24 MiB, with a 64 MiB decoded cache. Long files, audio in video, and pitch-preserving speed changes use streaming media. Stream drift must persist before correction. A large audible error can trigger a single hard seek until the stream has recovered. The editor preloads nearby short clips, reuses active elements and virtualizes the horizontal timeline. The captions panel mounts a window of rows, preserves a focused editor during scrolling, and updates active highlights at cue boundaries. The split comparison drives the second, muted surface from the same playhead. The automatic resolution setting can reduce the number of pixels during costly renders and returns to review resolution on pause.
4. **Capture.** The dedicated recorder entry loads independently from the editor. In editable mode each authorized input has a MediaRecorder and a bounded upload queue. In single-video mode, one encoder receives the selected video and audio. Two picture inputs use `src/ui/recordMix.ts` to read native video frames and composite on an offscreen canvas. Only the newest frame from each source is retained. Two audio inputs share a Web Audio destination. Studio acknowledges disk offsets so a retry can resume the same chunk. Expiring leases protect live takes. Finalization remuxes browser streams, preserves track identity and adds thumbnails and peaks. The portable HTML edition uses a selected folder, browser-managed files or bounded memory. The native recorder launches a separate FFmpeg process with explicit device arguments.
5. **Production.** `src/node/produce.ts` compiles a brief into a new project, reuses media references, assembles branded scenes and can create a master, subtitle file, review page and project ZIP. The destination appears only after successful staging. The local speech add-on runs in a separate process on demand.
6. **Rendering.** `src/node/render.ts` selects a pipeline for the requested range. The regular FFmpeg path handles compatible edits and static plates. Eligible consecutive cuts are combined so one source decoder can skip removed spans. For infrequently changing graphics, `sparse.ts` sends only changed overlays to the compositor. Opaque patches handle localized changes that need the original picture. Complex combinations use the shared canvas painter frame by frame. Both use the same project clock and source sampling. `--engine canvas` is useful as a reference.
7. **Audio and delivery.** A small mix runs as a direct FFmpeg graph. Many sources or long delayed tracks use a temporary 48 kHz stereo float mix, roughly 1.38 GB per hour before sparse-file savings. The optional loudness pass measures the complete mix before encoding. The export queue runs jobs in a separate process and releases the server's project copy after dispatch. Recent downloads can be located on disk after restart. `preflight` reads timeline metadata and `audit` decodes the encoded delivery.

## Reproduce the checks

```sh
npm run format:check
npm run check
npm run test:capture
npm run test:capture -- --long
npx tsx scripts/history-benchmark.ts
npm run benchmark -- --full
```

- `check` runs TypeScript, builds the production application, executes Node tests and exercises the UI with Playwright. The playback regression uses a real 44.1 kHz test tone, an audio worklet and deliberately delayed animation callbacks to detect audio gaps, unintended seeks and timeline regressions. The browser test uses injected canvas and Web Audio streams. It records to disk, downloads a take, opens it in Studio, generates focus steps, renders, opens a self-contained review, returns feedback and exercises proposal comparison. Screenshots and small test outputs are written under `test-results`. The test uses a temporary workspace. Speech-dependent cases run with the optional add-on installed.
- `test:capture` is a separate opt-in Linux test. Install Xvfb and Chrome and run after the build. The test starts a fresh virtual display and browser profile, shares only a uniquely titled test tab through Chrome's real capture API, plays a synthesized tone and changes the displayed content. It exercises the recorder controls, tests the floating prompter where supported, pauses, marks, resumes, ingests and renders. It decodes the result to check picture colors, the paused interval, the final frame and audible tab sound. A second take includes a simulated presenter in single-video mode. `--long` runs each format with all four inputs for about 65 seconds. Each run writes a `CAPTURE_RESULT` line with JSON measurements.
- For the native test, create a clean test display, for example with `xvfb-run -a -s "-screen 0 800x600x24 -nolisten tcp" sh -c 'CUTLINE_TEST_DISPLAY="$DISPLAY" npm test'`. It exercises MCP recording start, mark, status and stop. Never use a display containing personal information. The tutorial capture and `test:capture` allocate their own displays.
- The verification machine ran Linux x64, Node 22.22.1, Chrome, Xvfb, the speech pack and the native X11 backend. The full 59-test run enabled both optional paths. Physical microphones, cameras, macOS and Windows device APIs, GPUs and driver-specific encoders require testing on the target workstation. The software can operate offline after installation. Tests neither upload media nor call a language model service.

## Performance sample

[Machine-readable results](benchmark.json) include the environment, frame counts, encoded bytes, timings and selected pipelines. These are single runs, useful for comparison on the same machine. The machine exposed ten logical CPUs on an Intel Core i7-8700 and 11.1 GiB RAM. Exports used standard-quality software H.264 at 1920 × 1080 and 30 fps. The screen and presenter examples use two different included product recordings as deterministic sources. Results depend on codecs, disk, effects and available CPU.

| 1080p workload | Media seconds | Export seconds | Encoded fps |
| --- | ---: | ---: | ---: |
| Screen clip | 7 | 1.126 | 186.50 |
| Screen and circular presenter layout | 7 | 1.517 | 138.40 |
| Presenter with animated instructions | 7 | 1.986 | 105.72 |
| Same animation, forced canvas pipeline | 7 | 6.740 | 31.16 |
| 70 cuts on screen, presenter and music | 4.667 | 1.339 | 104.57 |
| Complete Horizon example with audio | 40 | 16.502 | 72.72 |

The seeded index test built 50,000 clips in 62.98 ms. The mean query over 100,000 frame lookups was 0.90 microseconds. That measures layer lookup only. Twelve thumbnail samples from a 119-second file took 471 ms. In a separate browser test, a two-hour project with 18,000 titles loaded in 451 ms and kept 32 clip elements at maximum zoom. The two-hour transcript test opened 14,400 cues across two languages with 11 cue rows mounted at 1440 × 900. It checked a single-track WebVTT download, seeking and extending a selection through the last frame, preserving unsaved text across a long scroll and undoing an edit.

A separate visual regression comparison rendered the complete Horizon timeline once per engine, with sound disabled. Both outputs had 1,200 frames. FFmpeg's SSIM comparison after scaling to 640 × 360 averaged 0.996947, with a lowest frame score of 0.992960. Pixel differences are possible with native YUV processing, browser text shaping, accelerated decode and chroma subsampling. Check the actual delivery at its intended size.

### Longer recordings and history

The [capture measurements](capture-benchmark.json) used an isolated Chrome tab with a moving shape, changing background and a generated tone. The shared tab delivered 1814 × 1020. The simulated camera supplied 1280 × 720 and a second tone represented the microphone. The test used a software-rendered X11 display, real browser capture and MediaRecorder, and a local file store. A pause and two step markers were recorded in each take. Both deliveries passed frame and audio checks. This simple screen workload compresses readily. Higher motion, physical devices, thermal limits and storage speed can change results.

| Recording mode | Take length | Stop to saved | Recorder tab JS heap samples |
| --- | ---: | ---: | ---: |
| Four editable tracks | 65.07 s | 1.265 s | 4.73–6.77 MiB |
| One mixed video | 65.07 s | 0.854 s | 4.88–6.77 MiB |

The heap figures are sampled every five seconds during a one-minute interval. They exclude native video buffers, browser processes and the service. The resident set in the raw report includes the Node test runner and Playwright. The finalization time includes local ingest, waveforms and thumbnails, with no preview transcode for either take. Check real-device sync during a long presentation.

The [history measurement](history-benchmark.json) used twelve archived cuts of a two-hour project with 18,000 titles. Uncompressed compact snapshots totaled 26,926,772 bytes. Compressed snapshots and indexes totaled 2,735,669 bytes, saving 89.84%. With the current cut already open, listing the same versions took 1,416 ms from JSON, 7.14 ms from disk indexes and 0.67 ms from memory indexes. The browser undo test sent a 46-byte request for a 2,379,526-byte project. The reply still contains the restored cut.

## Package and move

```sh
npm run portable -- --all --media-sources
npm run test:portable
npm run speech:build
npm run test:portable -- --speech
```

The packager needs npm dependencies, tar and network access for the initial pinned downloads. It caches them in `tmp/portable-cache` and validates hashes on reuse. Without `--all` it builds the host target. Explicit target names are `linux-x64`, `linux-arm64`, `darwin-x64`, `darwin-arm64` and `win32-x64`. Linux packages use glibc. The Linux/macOS smoke test uses unzip. The Windows test uses tar. The smoke test extracts to a temporary path containing spaces outside the source tree and uses only the packaged runtime and application.

The source ZIP omits installed packages, project workspaces, private takes, speech weights, test results and built releases. The `--media-sources` option with `--all` also builds a separate ZIP of pinned media tool sources and build metadata. It checks the packaged FFmpeg and FFprobe executable hashes against their manifests. Verify the SHA-256 values in `releases/SHA256SUMS.txt` after transfer. To update the checksums and source ZIP after adding optional files, run `node scripts/portable.mjs --source-only`. The installed application needs a writable project directory. Back up `workspaces` and any separately installed `speech` folder before replacing an existing installation.

The optional `npm run tour -- --capture --samples --export` workflow rebuilds a narrated tutorial with a clean Xvfb display, Chrome and the speech add-on. It drives a sample copy of Studio through Playwright, records it via the MCP display session and submits an edit with a proposals-only client. It builds an editable project around the take. Use a fresh output folder for each export and move a prior `tmp/tour/take` before starting another recording.

