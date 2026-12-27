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

## Update Cutline

**For 1.2 and older, install 1.3 or later manually once** using the steps above. The signing key changed in 1.3, so version 1.2 cannot verify the new packages. Quit Cutline first. On Mac, drag the new app into **Applications** and choose **Replace**. Launch the installed copy after ejecting the disk image. Desktop projects and preferences live in a separate folder.

1. In version 1.3 or later, open the **project name → Check for Updates…** menu. It shows your installed version. On Mac you can also use **Cutline → Check for Updates…**. On Windows and Linux use **Help → Check for Updates…**.
2. If a newer version is available, save unfinished drafts and choose **Update and Restart**. Choose **Later** to leave the installation unchanged. Finish any recording, export or file transfer first. If one starts during download, Cutline cancels the installation so you can check again afterwards.
3. Keep Cutline open while it downloads and verifies the package. Your operating system may ask for installation permission. Cutline reopens after a successful update. If the check or download fails, you can keep editing and try again later.

Checks are manual and contact GitHub Releases over HTTPS. No project data or playback diagnostics are sent. Cutline verifies the package and release version with a built-in public key. This check is independent of Apple Developer ID and Windows publisher signing. A first install may still trigger an operating system warning. For a manual repair, download the normal installer. The Mac `.app.tar.gz` files and `latest.json` are for the updater.

The portable ZIP, standalone recorder page and browser sessions use their existing manual upgrade process.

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

For offline voiceover and transcription, extract **Cutline-speech.zip** and put its **speech** folder inside the Cutline data folder. Choose **File → MCP… → Copy URL** to connect a trusted local MCP client over Streamable HTTP. The agent uses the running engine and its installed speech pack. Each URL belongs to one project and expires when Cutline quits. See [agent controls](AUTOMATION.md).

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

## Publish a desktop update

The public key in `src-tauri/tauri.conf.json` identifies the release signer. Keep the matching private key outside the checkout, restrict it to the release owner and store an encrypted backup. A replacement key cannot update installed copies that trust the old one. The build workflow runs without private keys.

1. Keep the stable version in `package.json`, `package-lock.json`, the Tauri configuration and the Rust package and lockfile in sync. Run the checks above. Build the tagged commit on each target with **Build desktop installers**. Verify the workflow commit and download the installer artifacts into a clean staging directory. Retain the two DMGs, the two matching Mac app archives, Windows setup, and both architectures of the DEB and RPM packages.
2. On the release machine, point `TAURI_SIGNING_PRIVATE_KEY_PATH` at the private key or use the default `~/.tauri/cutline.key`. For an encrypted key, supply `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` through a secret manager. Run the following from the repository root with the actual staging directory.

   ```sh
   npm run updates:sign -- /path/to/staging
   npm run updates:verify -- /path/to/staging
   CUTLINE_UPDATE_DIR=/path/to/staging cargo test --locked --manifest-path src-tauri/Cargo.toml verify_staged_updates -- --ignored
   ```

3. The signer embeds all seven version-bound signatures in `latest.json`. Verification uses the public key only. The Rust check also rejects changed bytes and version substitutions through the native updater. Generate release checksums **after** signing. Upload the exact verified packages, `latest.json`, checksums and other downloads to a draft release tagged `vX.Y.Z`. Verify the uploaded files before publishing as the latest stable release.
4. Confirm the [public update feed](https://github.com/jnellis31/cutline/releases/latest/download/latest.json) returns the new version and that an installed copy offers the correct result. Keep existing releases and their versioned URLs intact.
