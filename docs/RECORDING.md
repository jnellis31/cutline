# Capture and recovery

For the installed app, see [desktop recording and permissions](DESKTOP.md#record-a-demonstration).

## Pick a recorder

| Situation | Start here | What you get |
| --- | --- | --- |
| A presenter wants to record and edit | Open **Record** in Studio | An editable take in the current or a new project |
| A presenter wants only the recorder UI | **Open Recorder** or `./cutline -p PROJECT recorder --open --port 0` | The same recording controls in a dedicated window |
| A teammate needs a single file | Open **Cutline Recorder.html** in a current desktop Chrome or Edge | A playable video, editable take ZIP, separate downloads or a new take folder |
| An agent directs an attended recording | Preview devices, enable **Agent control**, use `capture` or MCP | The operator chooses sources and can stop at any time |
| An agent records its own software demonstration | Native `record` or an MCP server with an explicit `--native-screen` | Direct local capture of an authorized display |

The standalone HTML file includes the recorder, typeface and icons. The portable edition also includes a copy in `dist/recorder`. There is no installation or network requirement for that file. Some browsers restrict device APIs on local files. When that happens, use the portable recorder's loopback address.

![The standalone recorder with all four inputs selected](images/recorder.png)

## Choose the output

After selecting multiple sources including a screen or camera, choose the recording format below the source switches.

- **Editable tracks** is the default. Screen, camera, mic and system audio are separate source files. Use this for company training or marketing when you may need to edit a pause, replace narration, move the presenter, or adjust audio levels independently.
- **Single video** saves one playable movie. Screen plus camera uses the selected inset shape and corner. When mic and system audio are both active, they are mixed at half gain each to leave headroom. The layout and mix become part of the video. The original tracks cannot be recovered separately. With just one picture input the recorder passes that picture directly to the encoder. Compositing two video inputs requires browser video frame APIs, available in supported desktop Chromium browsers.
- **One source** already gives you its individual file. An audio-only take needs no screen permission.

If you need the result in MP4, open the take in Studio and export H.264. The browser chooses its own capture container, usually WebM. The standalone recorder offers **Download video** for a combined take and **Download take** for the ZIP with its step markers. In the Studio recorder, clicking the saved filename downloads the movie.

## Make a clean take

1. Close private windows, mute notifications and use a demo account. Select just the tab or window you need. Make sure everyone appearing or speaking knows the session is being recorded.
2. Choose **Screen**, **Microphone**, **Camera** or a combination. For app sound, enable **System audio** with the screen. Also enable sound in the browser's share picker, if offered. Sharing a tab and sharing a whole display can offer different audio choices.
3. Choose a take name, destination, quality and countdown. A new Studio project uses the chosen frame rate and the actual source dimensions when available. In an existing project you can append, start at the playhead or keep just the media. Starting at the playhead layers the take above existing footage.
4. Select **Preview sources**. Grant only the access you need, check the live picture and watch the audio meters. Device names may appear after approval. **Device settings** selects microphones and cameras and can toggle browser noise suppression, echo cancellation and automatic gain together.
5. Choose a camera corner, circle or wide inset. With **Editable tracks**, **Full screen** puts the presenter above the screen and an inset remains an editable clip. When both picture sources are selected, the requested camera height is 720p.
6. Record ten seconds first. Check small text, echo, speech level, sync and system audio. Start the full recording, mark each step, and **Stop & save**. Stopping browser sharing while recording also asks Cutline to finish the take. Keep the window open until saving completes.

The default is screen only, requested at 1080p and 30 fps. Quality choices include 720p, 1080p, 1440p and 2160p at 30 or 60 fps. Device, browser and display limits determine the actual recording. Higher settings increase encode workload and disk use. Use headphones and avoid capturing the same sound through both the mic and system audio. With the recorder focused, Ctrl or Cmd + Shift + M marks a step, P pauses or resumes and S stops and saves. Some browser or OS shortcut assignments can take precedence.

Studio writes compressed chunks to the project as the browser produces them. On save it rebuilds file indexes, measures audio, generates timeline thumbnails and prepares any required preview proxies. Near-equal source lengths use their common portion to absorb codec padding. The editor does not continuously correct independent device clocks. Check synchronization after a long recording.

## Presenter controls

Open **Speaker notes**, paste your script, choose a reading speed and select **Use script**. Scrolling follows the recording clock and stops when paused. Scroll by hand to hold the text or use **Hold script**. Choose **Auto scroll** to continue and the reset arrow to restart the script. The text stays in browser memory. It is omitted from the project, recorder control messages and take bundle.

After preview, **Pop out** opens a small control panel. Chrome can keep it above the software you're demonstrating. Other browsers may use a regular pop-up window. Use this panel to start, mark, pause or stop. Mute and unmute the microphone from either panel. The mic remains connected when muted. **Bring back** restores controls to the recording page. Closing the floating panel leaves the recorder running.

Share a tab or application window to leave out your notes. An entire display can include everything visible, including the controls. Pausing recording keeps sources live. Stop sharing before showing sensitive information. Resume allows a short moment for the display to refresh before writing again. When a still screen stops delivering frames just before Stop, the editor can hold its last image for up to three seconds to meet the recorded end time.

## Mark where to focus

During screen recording, click a control in the **preview** to attach a target to a step. This saves coordinates and time. It does not click the underlying software or listen to inputs in other apps. Use **Mark** to save a plain step without a location. If the camera covers the whole preview, switch to an inset before starting to mark screen targets.

Open the take in Studio. In **Edit**, select the screen clip. In **Screen targets**, select the useful steps, choose the zoom strength, and optionally add step labels, spotlights or an animated pointer. Click **Create focus steps**. The output is ordinary editable motion and layers. Undo the change to choose different options. Press **K** on a marker to change its name, adjust its target as percentages of the original screen or turn an ordinary marker into a target.

## Single-file recorder

On browsers offering **Choose folder**, select a writable destination before recording a long session. Each take gets a new subdirectory with `take.json` plus its media. The browser commits each stream when saving completes. Keep the page open throughout.

Otherwise, the recorder tries browser-managed temporary storage and falls back to a bounded memory buffer. If only memory is available it stops around 512 MiB. Download the take before closing the page or starting another one. Take ZIPs use uncompressed ZIP32 entries for already-compressed media. At about 4 GiB total, use a folder or individual file downloads. With **Editable tracks**, each input is also available as its own file. Individual downloads lack the shared marker and layout manifest. Direct downloads from compatible Chromium recorders include a playback duration. Studio builds a seek index during take import.

Open `.take.zip` from **Project menu → Open project** for a new project. Drop the ZIP into Studio or use **Import media** to append it. Import a take folder or ZIP at the command line as follows.

```sh
./cutline init workspaces/intro --name "Product basics" --size 1920x1080 --fps 30
./cutline -p workspaces/intro import-take "Demo.take.zip" --at append
./cutline -p workspaces/intro import-take "/path/to/second take" --at library
./cutline -p workspaces/intro inspect
```

The standalone page offers an in-page JavaScript API only after preview and **Agent control** authorization. A trusted browser automation client with access to that page can call `await window.cutlineRecorder.status()`, `start()`, `mark("Open a report", {x: 0.2, y: 0.16})`, `pause()`, `resume()` and `stop()` on that object. Enabling control applies to that take. The object is removed on disconnection or completion. No network listener is added by the HTML file.

## Agent control of the local recorder

Start the recorder against the desired project. Choose **End of timeline** to append there. The standalone window defaults to **New project**, which writes to a separate project. Preview the sources and enable **Agent control**. In another terminal or through your agent, run the commands at the appropriate times.

```sh
./cutline -p workspaces/intro capture status
./cutline -p workspaces/intro capture start
./cutline -p workspaces/intro capture mark --name "Open the dashboard" --x 0.2 --y 0.16
./cutline -p workspaces/intro capture pause
./cutline -p workspaces/intro capture resume
./cutline -p workspaces/intro capture stop
```

Use the initial project as the command target throughout this session. The returned status identifies the recording destination once known. MCP exposes the same operations via `recorder` with `command` and optional `name`. Start waits through the countdown. Stop waits for processing and returns the new revision, asset IDs and clip IDs in `result`. Marker times exclude pauses. The selected recording format stays under operator control. With **Single video**, the reported inputs can include multiple sources, but the saved result has one asset. Send an optional `target` with `x` and `y` from 0 to 1 to record an editable screen location. The local control file is temporary, holds a capability token and is omitted from project archives. Turn off the switch to revoke agent control during a take. The person can still finish it.

## Native capture without a browser

Native recording is an explicit local command. It can capture immediately once the OS permits access. Use an isolated display or test account. `doctor` lists capture backends compiled into the installed FFmpeg. The availability of a backend does not mean a specific device is accessible. `CUTLINE_FFMPEG` can point to a compatible local build if your backend is missing.

| Platform | Screen | Camera | Microphone and system audio |
| --- | --- | --- | --- |
| Linux X11 | X display such as `:99.0`, optional origin such as `:99.0+40,80` | V4L2 device, for example `/dev/video0` | PulseAudio source name. Use an output monitor source for system audio. |
| macOS | AVFoundation screen device index | AVFoundation video device index | AVFoundation audio index. System sound requires an available loopback input. |
| Windows | `desktop` or `title=Window title` for GDI capture | DirectShow video device name | DirectShow audio device name, including an available loopback device for system audio |

Use the browser picker for Wayland. Device names, supported camera rates and screen permissions depend on the machine. On macOS, inspect available devices with the bundled FFmpeg using `-f avfoundation -list_devices true -i ""`. On Windows use `-list_devices true -f dshow -i dummy`. On Linux, `pactl list short sources` lists audio sources when PulseAudio tools are installed. These examples assume the specified devices exist.

```sh
./cutline -p workspaces/intro record --screen :99.0 --size 1600x900 --seconds 60 --fps 30 --name "Dashboard"
./cutline -p workspaces/intro record --microphone default --seconds 20 --name "Voice take" --at library
```

Add `--camera`, `--microphone` and `--system` as needed. Each takes a device identifier. `--no-pointer` hides a supported native cursor. `--corner top-left --rectangle` selects a wide presenter inset. `--at` accepts `append`, `library` or a timeline time. `--seconds` is required and is capped at 24 hours. Ctrl+C asks the recorder to end early and finalize. Native capture uses fragmented H.264 and AAC files with short keyframe spacing.

An MCP client can drive a bounded interactive screen take. Start the server with `./cutline -p workspaces/intro mcp --native-screen :99.0 --size 1600x900`, substituting only an authorized screen. The operator selects the display and geometry. The agent receives no camera or microphone control through this native tool. Keep the same MCP connection for these calls.

1. Call `display_session` with `{"command":"start","name":"Dashboard","seconds":90,"fps":30,"pointer":false}`. Wait for the recording state.
2. Perform the authorized app steps with your separate UI driver. Use `{"command":"mark","name":"Filter results","target":{"x":0.72,"y":0.15}}` at meaningful changes. The recorder itself sends no UI inputs.
3. Use `{"command":"status"}` to check elapsed time. Call `{"command":"stop"}` to finalize and return clip IDs. The configured limit, an explicit stop or disconnection ends capture. Interactive native sessions are limited to one hour.
4. Use `inspect_range`, `contact_sheet` and `walkthrough.add` to turn the recording into a lesson. For a timed capture that waits until completion, call `record_display` with a name and seconds.

## Interrupted takes

Studio keeps unfinished files under `PROJECT/.takes`. Wait for the active session to finish before attempting recovery. The recorder lists unfinished takes across the local workspace. **Recover** attempts to remux and import them, and **Discard** permanently removes those staged files after confirmation. A browser that disappeared can take about two minutes to be recognized as inactive. Refresh the recorder window to rescan.

```sh
./cutline -p workspaces/intro recover
./cutline -p workspaces/intro recover rec-ID
```

Use the project where the recording was saved. If recovery fails, preserve a copy of the take folder before further processing. Truncated or empty source streams may be unrecoverable. A successful project ZIP omits unfinished recordings. Browser-managed temporary files in the standalone HTML edition are separate from Studio recovery.
