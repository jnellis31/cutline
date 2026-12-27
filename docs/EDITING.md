# Editing and review

## Open a project

Use **Open Studio** or start the local service with `./cutline serve --open --port 0`. On Windows use `cutline.cmd`. From source use `node bin/cutline.mjs`. Studio makes a working copy of the fictional Horizon launch on first use. Its names, example comments, portraits, narration and software screens are illustrative.

Use the project name menu to change **Reviewer name**, create or open projects and set dimensions, duration, frame rate, poster frame and background color. **Fit content** adjusts the length to the end of your material. Use **Open project** for a Cutline project ZIP or a `.take.zip`. Drop footage onto Studio or use **Import media**. Keep original source backups.

## Review a cut

1. Press Space to play or pause. Use the arrow keys for precise steps. Click the time readout to seek by timecode. Choose a lower preview resolution in playback settings on a small machine. The server renders from source media at the requested output size.
2. Click a comment's timestamp to jump to it. Use **N** to start a note. Choose the pencil to mark a frame with a pen, arrow, box or pin. Finish drawing, describe the intended change and send. A drawing can stand alone. Enter submits and Shift+Enter adds a line break.
3. For a range, press **I** at its start and **O** at its last frame, or hold Alt while dragging across the ruler. Use the time control in the comment composer and choose **Attach playback range**. Drawings attach to one frame.
4. Reply in the thread or use its options to copy a local link, edit or delete a comment. Filter by author or resolution and mark a thread resolved when the change is verified.
5. To connect a local agent, use **File → MCP…** or choose **MCP…** from the project name menu. [Copy the project URL into your MCP client](AUTOMATION.md#connect-an-mcp-client). The viewer shows tool activity and the timeline updates as edits are saved. For a PNG of open note frames with drawings, use **Share → Contact sheet**. It includes up to 24 distinct frames or samples the timeline if there are no open notes.
6. Open **Review → Proposals → Review proposal** when a proposal arrives. Click timed changes to jump to them. Compare **Before**, **After** or **Split view**. Drag the divider or focus it and use left and right arrows. Shift moves ten percent, Home and End go to either edge, and double-click resets the divider. The preview supplies audio. The comparison surface is muted. Apply the batch or decline the proposal with a message.
7. Open the version chip to inspect older cuts. **Compare with current** places the older picture on the left. Restoring creates a new version. Return to current before making edits.
8. Open **Share** and select **In review**, **Changes requested** or **Approved**. Project edits return the new cut to review. Reviewer names and statuses are local workflow labels. The application does not authenticate people or issue signed approvals.

A second local editor or agent can update an open project. Studio watches for revisions. It rejects stale changes and resets the local undo stack after an external edit. Version history remains on disk. Undo and redo keep up to 40 version numbers locally. They retrieve saved cuts and preserve current review discussions. Opening or restoring a saved version revalidates its full timeline.

![Comparing a proposed edit with the current cut](images/comparison.png)

## Check preview playback

During playback, Studio follows the audio clock and can skip picture frames when a scene is expensive to draw. **Playback settings → Fit display** can temporarily lower the canvas resolution while playing. Pause to inspect the full detail that fits the viewer. Select **Full**, **Half** or **Quarter** for a fixed preview resolution. These settings have no effect on exported files.

Open **Playback settings → Playback diagnostics** to see actual frame rate, average draw time, skipped frames and the time between the displayed frame and the playback clock. Audio and video drift show the largest active source offset from the clock. **Peak A/V difference** keeps the largest sampled difference between those offsets during the pass. It measures playback timing inside Studio, so it excludes speaker and display hardware latency. Scheduled audio uses the clock directly. Streaming sources can show a small offset. Seek counters show the last second and the whole pass. An intentional seek or loop may reposition a player. A seek in a video with embedded sound counts toward both totals.

**Audio waits / stalls** counts streaming player events. **Output underruns** comes from the audio device statistics when the web view provides them. **Unavailable** means the device counter cannot be read. Pause to freeze the readout. The copy button puts timings, counts and playback settings on the clipboard without project names, file paths or media. Nothing is uploaded.

## Send a review

**Link on this computer** works on the machine running the service while the same server and port are available. For review on another computer, choose **Share → Create review file**. Download the resulting HTML file and transfer it through your approved channel. Open it in a modern desktop browser with local video and scripts enabled. It includes a review encode, chapters and open threads. Source files, earlier edits and the agent connection stay in the project.

Recipients can review frame by frame, draw, reply, add notes and record a decision. They save a feedback JSON file and return it to the project owner. Use **Share → Import notes** to inspect the file and choose whether to apply the included decision. The import checks project identity, version, creation time when present, and frame rate. Exact repeat notes and replies are skipped. If the cut has changed, open the referenced version and reconcile timing before carrying feedback forward.

The HTML includes the movie as base64 data, which adds roughly one third to its size. Very long files can exceed browser or email limits. For a long course, break the review into lessons or distribute the rendered MP4 and VTT through your usual video system. Treat downloaded HTML as executable content and share it only through trusted channels.

```sh
./cutline -p workspaces/lesson review review.html
./cutline -p workspaces/lesson feedback --import feedback.json
./cutline -p workspaces/lesson feedback --all
./cutline -p workspaces/lesson pack lesson.zip
./cutline unpack lesson.zip restored-lesson
```

A portable project ZIP contains the timeline, library media, waveforms, preview files and comments. Include history to transfer previous versions and their media. A ZIP can contain private, unused or cropped-out material. Use a rendered file when a recipient should see only the approved picture and sound. ZIP archives exclude exports, the inbox, recording control files, interrupted takes and the proposal queue. Copy the entire closed project folder if you need that additional working state.

## Edit the timeline

- Choose **Edit**. Drag media from the library, move clips along the timeline or to another track, and trim from either edge. Use the blade or split at the playhead. The first track appears above the others. Hide picture and mute sound separately. A track's icon opens rename, audio, order and removal options. Lock finished tracks to prevent accidental direct edits.
- **Add** creates tracks, titles, lower thirds, shapes, gradients, arrows, callouts, click rings, pointers, spotlights, captions and blur regions. Reposition and scale a selected visual directly over the viewer. For precise motion, use Inspector diamonds at successive playhead positions and choose easing.
- Overlap layers to composite media. Use in and out transitions, opacity animation, masks, crops, flips, color adjustments, shadows and blend modes. Use opaque graphics to cover sensitive fields and inspect the delivered frames. A blur can leave information recognizable. Never distribute the editable project to conceal source details.
- The selected range can loop for review. Ripple cut it to remove the same time from every track, including camera, narration and captions. The single-clip ripple delete only shifts later clips on that track. Check overlapping layers and markers after any timing change.
- Press **K** to create or edit a named marker. Use markers as chapters when exporting. Recording steps can arrive as markers automatically.

## Speech and captions

The optional speech add-on runs on the local CPU. Extract `Cutline-speech.zip` into the application directory so `speech` is beside `bin` and `dist`. Check `./cutline voices`. Source users can build the add-on with `npm run speech:build`. Keep it out of projects to avoid copying the runtime and model weights with each job.

Choose **Add → Voiceover** to generate English narration from a script. Choose a voice, speed, placement and whether to add timed captions. Use **Edit → Captions → Transcribe a clip** for local English speech recognition. Correct software names, timing and punctuation in the captions panel. For other languages, import prepared SRT or WebVTT and verify font coverage. Preview caption visibility with **C**. Multiple caption tracks can be kept in one project.

Use **Find in transcript** to search for a phrase. With multiple caption tracks, select a language to limit the cue list and SRT or VTT download to that track. Downloads include the whole selected track even while a text search is active. The track's eye icon on the timeline controls its visibility.

Click a cue time to seek. **Find cue at playhead** brings the nearby cue into view without changing playback. Choose the double arrow **Select cue range** to mark a whole spoken line. Shift-click the same control on another line to extend the range. You can now loop it, comment on the passage, export it or use **Range → Ripple cut all tracks**. Verify the audio and picture on both sides of a cut because captions can start or end a little early.

```sh
./cutline -p workspaces/lesson narrate script.txt --voice af_heart --at 0f
./cutline -p workspaces/lesson transcribe CLIP_ID --output auto.vtt
./cutline -p workspaces/lesson import checked.vtt
./cutline -p workspaces/lesson captions subtitles.srt --track TRACK_ID
```

Without `--output`, `transcribe` adds the new caption track. Generated script timing uses speech segments. Recognition can miss, repeat or invent words. Check each cue before release. Synthetic audio and example media are identified in [demo production notes](ARTWORK.md).

## Sound

Inspect an audio or video clip with sound. **Levels & pauses** measures the source before volume changes. Set a silence threshold, minimum duration and padding. Click a proposed pause to inspect it. Deselect useful pauses, including quiet periods when the on-screen action matters. The chosen cuts remove the same time from every track. The suggested clip gain targets active speech RMS with a peak limit. A final loudness pass measures the complete mix separately.

For music, use **Auto ducking** and select a speech track. Specify the percentage of music volume to retain during overlapping narration clips. Applying replaces that clip's existing volume keyframes with an editable envelope. A single long microphone clip counts as active across its whole span. Split it or trim pauses for more precise ducking.

## Picture color

For SDR productions the video importer reads container range and color matrix metadata when available. This matters for full-range browser recordings and dark software interfaces. MP4, MOV and WebM exports use a limited-range BT.709 matrix and tags. Untagged input defaults to the BT.601 matrix. The editor does not provide an HDR grading or tone mapping workflow. Prepare HDR footage as SDR before import and review a test export on the intended display.

## Export

Open **Export**, choose the entire timeline or selection and pick a destination format. Let the local service run until processing finishes. **Continue editing** leaves the job running on the saved snapshot. The local file remains in `PROJECT/exports` and you can download a second copy. Export paths are never silently overwritten.

| Format | Use |
| --- | --- |
| MP4 | H.264 video and optional AAC sound for software training and delivery |
| WebM | VP9 and optional Opus |
| MOV | ProRes 422 HQ and optional 24-bit PCM for a further edit |
| GIF | A looping, silent 15 fps animation. Use a short range and small size. |
| WAV or MP3 | Stereo 48 kHz audio, 24-bit PCM or 192 kbps MP3 |
| PNG | Current frame |
| SRT or VTT | Timed text, relative to the chosen range |

In MP4, WebM or MOV, turn on **Markers as chapters** to include chapter metadata. Select **Switchable subtitles** to include one stream per selected caption track. Player support varies. Choose **Burn into picture** to keep captions visible everywhere. Burn one language at a time if cues overlap. The CLI defaults to project visibility for captions. `--captions` burns all tracks, `--no-captions` omits them, `--embed-captions` creates subtitle streams and `--caption-track ID` selects a track.

```sh
./cutline -p workspaces/lesson validate --probe
./cutline -p workspaces/lesson render lesson.mp4 --quality high --chapters --embed-captions --loudness -16
./cutline -p workspaces/lesson render detail.gif --start 3 --end 6 --height 360
./cutline -p workspaces/lesson render mix.wav
./cutline -p workspaces/lesson frame 90f still.png
```

Only request chapters, subtitles and audio when present in the range. `--loudness` accepts targets between −36 and −10 LUFS and uses a measured two-pass mix. The process skips silence below the measurement gate. The default H.264 encoder is software x264. `--hardware nvenc`, `qsv` or `videotoolbox` require a compatible FFmpeg build, driver and device. If unavailable, use the default. `--engine canvas` forces frame-by-frame rendering for comparison with automatic rendering.

## Check a delivery

Open **Export**. A timeline check runs on the selected range and respects the chosen sound and caption settings. Expand the findings and click a time to return to the relevant frame or thread. Empty picture intervals, absent sound sources, blank titles, fast or overlapping captions and open comments deserve inspection. These checks use clip metadata. For example, a fully opaque overlay counts as a visual even if it hides the screen recording.

After a render, **Check file** decodes the output, counts video frames and measures integrated loudness and true peak. Examine very dark intervals, long quiet passages and any peak at or above 0 dBTP. An intentional pause or fade may be valid. A clean result cannot check that the right account appeared on screen, that a caption is correct, or that a workflow is current. Watch the whole delivery before publishing.

Choose **Recent exports** for the 50 newest supported files in the project’s exports folder. This includes files made by local agents. HTML review copies can be downloaded again. For command-line thresholds, see [delivery checks](AUTOMATION.md#delivery-checks).

## Common shortcuts

| Task | Keys |
| --- | --- |
| Play, step, jump to cuts or markers | Space, ← / →, ↑ / ↓ |
| Step ten frames, go to endpoints | Shift+← / →, Home / End |
| Mute, captions, fullscreen | M, C, F |
| Review/edit, comment, record | E, N, R |
| Range, marker, clear selection | I / O, K, Esc |
| Select, blade, hand | V, B, H |
| Split, duplicate, delete | S, Ctrl+D, Delete |
| Toggle snapping, zoom, fit | Shift+S, + / −, 0 |
| Undo or redo | Ctrl+Z, Ctrl+Shift+Z |
| Import, export, all shortcuts | Ctrl+I, Ctrl+E, ? |

Use Cmd in place of Ctrl on macOS.
