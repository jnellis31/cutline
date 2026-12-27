# Cutline

[Download Studio and Recorder](https://github.com/jnellis31/cutline/releases/latest) · [Standalone recorder](https://github.com/jnellis31/cutline/releases/latest/download/Cutline-Recorder.html) · [Download the 65-second tour](https://github.com/jnellis31/cutline/releases/download/v1.2.0/Cutline-tour.mp4)

Cutline is a local video editor, screen recorder and review workspace. Connect a local MCP client to watch an agent edit your project live. Reviewers can watch the cut, draw on frames, compare proposals and return feedback. There is no built-in language model or external account requirement. Connect the agent you choose.

![Cutline reviewing the sample launch video](docs/images/review.png)

## Start here

### Desktop app

[Download the desktop installer](https://github.com/jnellis31/cutline/releases/latest) for Studio and Recorder in a dedicated window. The first launch opens a sample project. Use **Record** for a screen demonstration, or the project menu to start a new video.

- **Mac** — Open the **arm64** DMG for an Apple chip or **x64** for Intel, then drag **Cutline** to **Applications**. This build has no Apple Developer ID or notarization. See the [first-launch instructions](docs/DESKTOP.md#mac) for the verification warning.
- **Windows** — Run **Cutline-windows-x64-setup.exe** and open **Cutline** in Start.
- **Linux** — Install the **.deb** or **.rpm** for your processor in the system package manager.

**Upgrading from 1.2 or earlier?** Install 1.3 or later manually once. Cutline changed its update signing key in 1.3. After that, choose **Check for Updates…** from the project name menu. The app asks before updating and verifies the signed package. The installers still lack Apple notarization and Windows publisher signing. [Desktop setup and migration](docs/DESKTOP.md) covers first launch, updates, moving projects and local builds.

### Portable edition

Choose the ZIP for your computer from the [latest release](https://github.com/jnellis31/cutline/releases/latest). The packages include the runtime, media tools and example project. The builds are unsigned. Back up your `workspaces` folder before replacing a previous installation.

Extract the entire platform ZIP to a writable folder. Open **Open Studio** for the editor or **Open Recorder** for the recorder. On Linux, run `./Open\ Studio.sh` or `./Open\ Recorder.sh` from the extracted folder. The launcher runs a local server and opens your default browser. Keep its terminal open during use. Stop it with Ctrl+C. Use a current desktop Chrome or Edge for screen capture.

### Recorder by itself

Download the [recorder HTML file](https://github.com/jnellis31/cutline/releases/latest/download/Cutline-Recorder.html) and open it in desktop Chrome or Edge. Choose your screen, microphone, camera and optional system audio. Keep **Editable tracks** for editing or choose **Single video** for a playable recording with sound and an optional presenter inset. Click **Preview sources** to grant access. Record, stop and download the result. Open the `.take.zip` in Studio through the project menu to keep any step markers. When available, **Choose folder** streams long takes to a directory on disk.

### From source

Use Node 22.12 or newer with npm. The lockfile selects the media tools for your platform.

```sh
npm ci
npm run build
npm start -- --open
```

The default editor is at `http://127.0.0.1:4317/`. Start just the recorder with `npm run recorder -- --open`. For live source edits use `npm run dev` on port 5173. When another copy is running, use `--port 0` to select a free port. The supplied projects work without network access after installation.

## Make a training video

The included [production brief](examples/training.json) turns four scenes into a 20-second, 1080p software walkthrough with a title card, zooms, a spotlight, captions, narration, music and an end card. It uses supplied media and runs offline. It needs an unused output directory. Run the following from the extracted application folder. In a source checkout, replace `./cutline` with `node bin/cutline.mjs`. On Windows use `cutline.cmd`.

```sh
./cutline produce examples/training.json workspaces/lesson --render --review --pack
./cutline -p workspaces/lesson preflight --require-captions
./cutline audit workspaces/lesson/exports/video.mp4 --frames 600 --require-audio --require-captions --loudness -16
./cutline -p workspaces/lesson serve --open --port 0
```

The output includes an editable project, MP4 with chapters and subtitles, WebVTT, a self-contained HTML review and a project ZIP. See [Make your own brief](docs/PRODUCTION.md) to use a screen take, brand logo, talking-head inset or script.

## A first workflow

1. Play the **Horizon** example. Its opening, product screens, voiceover, score, captions, sample comments and three versions are editable. The app makes a working copy on first launch.
2. Open the project name menu. Set your reviewer name, then create a project or open a project ZIP. **Record** can insert at the playhead, append footage, save assets only, or start a new project. Open **Speaker notes** to read a script. After previewing, **Pop out** moves the controls to a small window. Click a point in the recording preview to mark it for a zoom in the editor.
3. In **Review**, pause or step to a frame. Draw an arrow, pin or box and add a note. A connected agent can read your notes and drawings. When it submits a proposal, open **Review → Proposals**.
4. Compare **Before** and **After**, or drag the divider in **Split view**. Apply the proposal, or decline with a message. An edit creates a version and returns the project to review. Only the current revision can be changed.
5. Use **Edit** for direct adjustments. Drag clips, trim the edges, split, add graphics or change keyframes in the Inspector. Press **I** and **O** to set a range. The **Range** menu can ripple cut it across tracks. Use **?** for shortcuts.
6. Under **Share**, set the review status or create a self-contained HTML review copy. Recipients can leave timed notes and save a JSON feedback file. Reimport it into the same project version. Use the project ZIP to transfer editable source media and history.
7. **Export** renders the project or selected range. Choose H.264 MP4, VP9 WebM, ProRes MOV, GIF, WAV, MP3, a PNG frame, or SRT / WebVTT captions. Click a timeline warning to jump to its frame. Use **Check file** on a render to inspect decoded frames and sound. **Recent exports** reopens downloads.

## Give an agent access

Open **File → MCP…** on desktop or **Project name → MCP…** in the browser. Select **Copy URL**, then paste the URL into a trusted local MCP client using **Streamable HTTP**. Keep Cutline running. The URL grants access to this project on this computer. Changing access, revoking the URL or restarting Cutline invalidates it.

By default, the agent can edit the timeline directly. Watch the activity indicator and playhead as it works. Click **Following** to keep your place while edits continue to arrive. Turn on **Proposals only** before copying the URL if you want to approve edits in **Review**. [See the available tools and an example prompt](docs/AUTOMATION.md#connect-an-mcp-client).

### Command line

The portable CLI is `./cutline` on Linux and macOS, and `cutline.cmd` on Windows. In a source checkout, substitute `node bin/cutline.mjs`. Run the example from the application folder.

```sh
./cutline doctor
./cutline demo
./cutline -p workspaces/horizon inspect
./cutline -p workspaces/horizon feedback
./cutline -p workspaces/horizon frame 112f opening.png
./cutline -p workspaces/horizon sheet comments.png --mode feedback
./cutline -p workspaces/horizon preflight --edits examples/address-feedback.json
./cutline -p workspaces/horizon render preview.mp4 --height 720
./cutline -p workspaces/horizon mcp
```

The final command starts a stdio server intended for a client. CLI output is JSON. Commands use integer project frames with exclusive end points. Files are written locally. The app never sends messages, uploads footage, or calls a language model on its own.

## Optional local speech

On desktop, extract **Cutline-speech.zip** inside **File → Show Cutline Data Folder**. In the portable edition, extract it into the application folder. In that edition the resulting `speech` folder belongs beside `bin` and `dist`. A source checkout can instead run `npm run speech:build` to download and verify the optional pack. Run `./cutline voices` to check installation.

Choose **Add → Voiceover** to generate English narration and sentence-timed captions from a script. Choose **Edit → Captions → Transcribe a clip** for English speech recognition. The pack runs on the CPU in a temporary worker. Check wording, brand names and timing in the caption editor. Under **Inspector → Audio**, pause detection, volume leveling and ducking work without the pack.

## Files and privacy

- Desktop projects live in **File → Show Projects Folder**. Portable and source editions use `workspaces` beside the application by default. Set `CUTLINE_WORKSPACE` to use another writable directory. A project contains `project.json`, relative media paths, history and local exports. Keep a separate backup before updating the application or moving it to a different computer.
- Project ZIPs include media referenced by the current cut and, by default, earlier versions. Unused library assets can still contain private information. Choose a rendered video for viewers who should only see the final frames.
- The editor binds to loopback. It has no multi-user login, transport encryption or hosted collaboration service. Keep it on the local machine. A browser recording requires explicit source permissions. System audio depends on the operating system and chosen sharing surface.
- Local agents with access to media, transcripts and comments may send that content to their configured model providers. Consider the client's data handling settings before connecting an agent.
- The optional native recorder targets X11 on Linux, AVFoundation on macOS and GDI / DirectShow on Windows. Wayland users should use the browser picker. Hardware encoders require compatible devices, drivers and FFmpeg builds. Override media binaries with `CUTLINE_FFMPEG` and `CUTLINE_FFPROBE`.

## Guides

- [Desktop installation and builds](docs/DESKTOP.md)
- [Production briefs and software walkthroughs](docs/PRODUCTION.md)
- [Agent commands, proposals and MCP](docs/AUTOMATION.md)
- [Capture and recovery](docs/RECORDING.md)
- [Editing and review](docs/EDITING.md)
- [Architecture, tests and performance](docs/ENGINEERING.md)
- [Demo artwork and audio](docs/ARTWORK.md)
- [Bundled components](docs/COMPONENTS.md)

## License

Cutline's original software is licensed under the [Apache License, Version 2.0](LICENSE). See the [notice](NOTICE) and [component inventory](docs/COMPONENTS.md) for third-party terms. Cutline does not claim rights in your recordings or exports.
