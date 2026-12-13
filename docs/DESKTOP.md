# Cutline desktop

Studio and Recorder share one application and project library. You can edit, review and export offline. The interface uses the operating system’s web view. Launching Cutline starts the editor in its own window with its local engine in the background.

## Install

Get the installer from [Cutline releases](https://github.com/jnellis31/cutline/releases/latest). These builds have no verified publisher or Apple notarization. Only install a build whose source you trust. The release includes SHA-256 checksums.

### Mac

1. Choose **Apple menu → About This Mac**. For an Apple M-series chip, download **Cutline-macOS-arm64.dmg**. For an Intel processor, choose **Cutline-macOS-x64.dmg**. Use macOS 13 or newer.
2. Open the disk image and drag **Cutline** into **Applications**. Eject the disk image.
3. In Applications, double-click **Cutline**. If Apple says it cannot verify the developer, choose **Done**. If you trust the download, go to **System Settings → Privacy & Security**, scroll to the Cutline message, and choose **Open Anyway**. Follow the [Apple instructions](https://support.apple.com/en-us/102445). Stop if macOS reports malware or damage.
4. Choose **Record** to make a take. macOS asks for access to the sources you choose. If you change recording permissions in System Settings, reopen Cutline.

Apple Silicon requires a local code signature. Cutline uses an ad hoc seal without a Developer ID. It does not establish publisher identity.

### Windows

Run **Cutline-windows-x64-setup.exe** to install for your Windows user. Open **Cutline** from Start. This version uses Microsoft Edge WebView2. Setup may need internet access to install the runtime. The installer is unsigned. Check your organization’s software policy if Windows blocks installation.

### Linux

Choose **x64** for a 64-bit Intel or AMD system, or **arm64** for a 64-bit ARM system. Open the corresponding **.deb** or **.rpm** in your package manager to install Cutline and the system WebKitGTK and GStreamer packages. Launch **Cutline** from the applications menu. Codec availability varies with the distribution. The portable ZIP can use an existing browser if your distribution lacks WebKitGTK 4.1 or a required codec.

## Record a demonstration

Choose **File → Record** or press **Cmd+Shift+R** on Mac or **Ctrl+Shift+R** elsewhere. Choose **Open Recorder window** for a separate window. Enable the screen, microphone and camera sources you need. **Preview sources** lets you check the inputs before recording.

- **Entire main display** on Mac and X11 needs approval on every preview and includes notifications. It uses a low-rate preview and records H.264 directly to disk at the selected target frame rate. Pausing ends the active segment. Resuming begins a new keyframe. The preview stays live until you stop sharing. Audio and camera have separate tracks. Export from Studio to combine them.
- **System picker** depends on your web view and operating system. Use **Record a browser tab instead** to open the browser recorder for tab sharing or audio when available. Choose a surface and enable audio in its picker. Chrome and Edge have the broadest capture support. Keep the app running.
- **Agent control** is off until you enable it for an armed take. An agent with access to the project can start, pause, resume, mark and stop that take. See [recording and recovery](RECORDING.md) for the CLI and MCP controls.

## Projects, backups and agents

**File → Show Projects Folder** opens your project library. **File → Show Cutline Data Folder** opens its parent directory, which also holds preferences and the optional speech pack.

| System | Default data directory |
| --- | --- |
| macOS | `~/Library/Application Support/com.jnellis31.cutline` |
| Windows | `%LOCALAPPDATA%\com.jnellis31.cutline` |
| Linux | `$XDG_DATA_HOME/com.jnellis31.cutline` or `~/.local/share/com.jnellis31.cutline` |

The desktop app keeps projects outside the installation. Back up your projects before upgrading. To move work from a portable edition, use **Download portable project** in that edition, then open the ZIP from the desktop project menu. Keep the original until you have checked the imported timeline and media.

For offline voiceover and transcription, extract **Cutline-speech.zip** and put its **speech** folder inside the Cutline data folder. The **Agent** tab copies an MCP configuration pointing to the bundled engine, the open project and the correct speech folder. Regenerate it if you move the app or switch projects. See [agent controls](AUTOMATION.md).

Copying a local project link gives a browser on the same computer a one-time link that expires in ten minutes. The resulting browser session can edit local projects while Cutline runs. For review on another computer, export the offline HTML review from **Share** and import the returned feedback.

## Build and verify

Install Node 22.12 or newer, npm, a current stable Rust toolchain and the [Tauri 2 platform prerequisites](https://v2.tauri.app/start/prerequisites/). Use a native host for the target platform. On Linux, install the RPM tools for RPM builds.

```sh
npm ci
npm run desktop:dev
npm run desktop:build
```

The first build fetches pinned runtime components. The app uses the same checked runtime, native canvas library and FFmpeg packages as the portable downloads. The builder stages only the launch resources and notices under `src-tauri/engine`. Run `npm run desktop:prepare` to refresh this directory without compiling the shell. Re-run the desktop command after changing the web client or engine. Installers appear in `src-tauri/target/release/bundle`.

For a single package, use `npm run desktop:build -- --bundles deb` or the equivalent `rpm`, `nsis`, or `app,dmg` on its target system. The manual **Build desktop installers** action runs with read-only repository access. It verifies each package on its target architecture, launches Studio in a clean profile, checks that the UI remembered the sample project and renders a frame with the bundled engine. It does not publish releases.

```sh
npm run check
cargo test --locked --manifest-path src-tauri/Cargo.toml
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
```

The desktop tests cover local session isolation, one-time links, project persistence, native Save dialogs, permission cancellation and streaming preview frames. The screen integration test runs only when explicitly given a disposable X11 display. For example, on Linux with Xvfb installed, run the following from the checkout.

```sh
xvfb-run -a sh -c 'CUTLINE_TEST_DISPLAY="$DISPLAY" node --import tsx --test test/desktop.test.ts'
```
