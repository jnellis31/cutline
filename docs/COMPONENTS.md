# Bundled components

Cutline's original software uses the [Apache License, Version 2.0](../LICENSE). The [notice](../NOTICE) accompanies it. The third-party components below retain their own licenses. Keep the upstream notices with the software. The ZIPs are unsigned application builds.

## Desktop application

The desktop shell uses Tauri 2, Wry and Rust, with the system WebKit or WebView2 runtime. The pinned dependency tree is in `src-tauri/Cargo.lock`. Each installed engine contains `DESKTOP-NOTICES.txt` with the crate versions, source links, authors and license notices for that platform. Supplemental upstream licenses live in `docs/licenses`. The desktop engine includes the same Node.js, FFmpeg, FFprobe and drawing packages as the corresponding portable edition.

## Application and portable runtime

| Component | Version | Purpose | Package license |
| --- | --- | --- | --- |
| Node.js | 22.22.1 | Server, command line and export workers in the portable editions | Node and dependency notices in `runtime/LICENSE` |
| `@seankit/ffmpeg` and `@seankit/ffprobe` | 9.0.2 | Local child processes for media import, rendering, audio and capture | GPL-3.0-or-later |
| `@napi-rs/canvas` | 1.2.1 | Server-side 2D drawing with Skia | MIT |
| `@fontsource-variable/inter` and `@fontsource/inter` | 5.3.2 | Interface, preview and render fonts | OFL-1.1 |
| React and React DOM | 19.3.1 | Browser interface | MIT |
| Lucide React | 1.91.0 | Icons | ISC with additional notices in the package |
| Express | 5.3.0 | Loopback server | MIT |
| `@modelcontextprotocol/sdk` | 1.32.2 | MCP tools over Streamable HTTP and stdio | MIT |
| Commander | 15.1.0 | CLI | MIT |
| Zod | 4.6.7 | Validation and JSON Schema | MIT |
| yauzl and yazl | 3.4.0 and 3.3.1 | Project and take ZIP handling | MIT |

See [the lockfile](../package-lock.json) for pinned package artifacts, integrity strings and transitive dependencies. The source edition pins development tools for TypeScript, bundling, formatting and browser tests. Browser executables are supplied by the operator. The portable edition includes only the runtime, prepared web and command-line bundles, selected native packages, fonts, examples, documentation and runtime dependencies.

The source packaging script `scripts/portable.mjs` downloads Node from its versioned distribution directory and compares the raw files with platform-specific SHA-256 values. The platform packages come from the lockfile and are matched against its integrity records. For the FFmpeg executables see `node_modules/@seankit/ffmpeg-PLATFORM/BUILDINFO.json` and the corresponding `ffprobe` directory inside the portable edition. These include upstream build information and source references. The application launches these executables as separate processes. The executable paths can be overridden independently with `CUTLINE_FFMPEG` and `CUTLINE_FFPROBE`.

The single-file recorder and offline review template embed their own copies of the browser libraries, Inter and the accompanying notices at the bottom of the HTML. They use the browser's built-in media APIs. The standalone recorder contains no FFmpeg or inference runtime.

### Media tool sources

The [v1.3.0 media source archive](https://github.com/jnellis31/cutline/releases/download/v1.3.0/Cutline-media-sources.zip) includes the FFmpeg source trees identified by the binary providers and the build metadata for each FFmpeg and FFprobe executable. Cutline runs these programs unmodified. The upstream FFmpeg packages use GPL-3.0-or-later. Their license files are next to the binaries in the platform packages.

| Platform | FFmpeg source | Build information |
| --- | --- | --- |
| Linux x64 and ARM64 | [7adfbe40dc](https://github.com/FFmpeg/FFmpeg/tree/7adfbe40dcde598f93a6963d2f7b22cd75202ccc) | [FFmpeg-Builds, October 31](https://github.com/FFmpeg-Builds/FFmpeg-Builds/tree/5031c6f1082414e53688d39e521849905071070d) |
| Windows x64 | [9.0.2](https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz) | [Gyan's essentials build](https://www.gyan.dev/ffmpeg/builds/) |
| macOS Intel and Apple silicon | [9.0.2](https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz) | [Martin Riedl's build scripts](https://git.martin-riedl.de/ffmpeg/build-script/src/commit/6a611e19870e197bc37c6e4c7fccddebd3715466) |

## Optional English speech pack

The speech pack is a separate download. Model checksums and revision IDs in `addons/speech/models.json` in the source edition pin the selected assets. The matching `addons/speech/package-lock.json` pins runtime packages. The complete installed inventory is in `speech/cutline-speech.json`. No model is downloaded at inference time.

| Component | Purpose | Package or model-card license |
| --- | --- | --- |
| `onnx-community/Kokoro-82M-v1.0-ONNX` | Quantized narration model and selected voice data | Apache-2.0 per model card |
| `Xenova/whisper-base.en` | Quantized English speech recognition | Apache-2.0 per model card |
| `kokoro-js` 1.2.1, `phonemizer` 1.2.1 | Speech synthesis and phoneme preparation | Apache-2.0 |
| `@huggingface/transformers` 3.8.1 | Local inference support | Apache-2.0 |
| `onnxruntime-node` 1.21.0 | CPU model execution | MIT |
| `sharp` 0.34.5 and platform packages | Transformers dependency | Apache-2.0, separate native licenses including libvips |

See `speech/kokoro/README.md`, `speech/whisper/README.md` and the individual packages under `speech/node_modules` for notices and model descriptions. [Artwork and audio](ARTWORK.md) identifies the synthetic example materials. Neither the example company nor the people shown in its review threads are real customers.

