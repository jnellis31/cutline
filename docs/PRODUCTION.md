# Produce a lesson from a brief

Use a production brief to create a new cut from reusable scenes. Give the brief to a trusted local agent or run it yourself. Every title, pointer, zoom, caption and sound remains editable in Studio. Use an [edit batch](AUTOMATION.md) when revising an existing project.

Run this from the extracted application directory. On Windows use `cutline.cmd`. From source use `node bin/cutline.mjs`.

```sh
./cutline produce examples/training.json workspaces/lesson --render --review --pack --progress
./cutline -p workspaces/lesson serve --port 0 --open
```

This [20-second example](../examples/training.json) uses the supplied media and requires no speech model. Each run needs a new destination folder. A failed or cancelled build cleans up its staging directory. The command prints absolute paths as JSON. With `--progress`, progress events go to stderr so an agent can parse stdout.

| Option | Output inside the destination |
| --- | --- |
| Always | `project.json`, `media/` and `inbox/`. The first cut is version 1, revision 0. |
| `--render` | `exports/video.mp4` with chapters and switchable subtitles when available. Also writes `exports/captions.vtt` when captions exist. |
| `--quality draft` | Faster review encode. Available values are `draft`, `standard` and `high`. The default for `produce` is `high`. |
| `--review` | `exports/review.html` containing a review encode, player, comments and drawing tools for offline use. |
| `--pack` | `exports/project.zip` containing the editable project and referenced assets. |

For a fast draft, omit the export flags, inspect frames, then render only the approved revision. A production master with audible tracks uses a target of −16 LUFS. To choose another target or codec, use `render` on the assembled project.

## Adapt it to your software

Save a brief next to a recording and replace its filenames with your own. The example below expects a screen recording at least six seconds long. Times in a brief are seconds relative to the start of each scene. Cutline rounds to the nearest project frame. The lower-level timeline API uses integer frames.

```json
{
  "schemaVersion": 1,
  "name": "Invite a teammate",
  "width": 1920,
  "height": 1080,
  "fps": 30,
  "brand": { "accent": "#55dbb5", "logo": "logo.png" },
  "scenes": [
    {
      "type": "card",
      "title": "Invite a teammate",
      "subtitle": "Workspace basics",
      "duration": 2.5
    },
    {
      "type": "take",
      "file": "invite.take.zip",
      "in": 1,
      "out": 6,
      "chapter": "Send an invitation",
      "corner": "bottom-left",
      "steps": [
        {
          "start": 0.5,
          "end": 3.8,
          "x": 0.84,
          "y": 0.12,
          "zoom": 1.6,
          "spotlight": { "width": 0.12, "height": 0.065 },
          "label": "Invite members",
          "click": true,
          "caption": "Choose Invite members in the top right."
        }
      ]
    },
    { "type": "card", "title": "Check your invitations", "duration": 2 }
  ]
}
```

`./cutline schema brief` prints the full JSON Schema. A path in a brief is resolved relative to the brief file. For stdin (`produce - destination`), the base is the current working directory. Absolute local paths also work. Inspect a brief from an outside source before running it. Its media paths determine which local files get copied into the project.

### Scenes

- **Card** uses `title`, optional `subtitle` and an optional still `backdrop`. The title, logo, contrast treatment and subtitle are distinct layers. A card creates a chapter with its title unless you set `chapter`.
- **Image** uses `file` with `fit` set to `contain` or `cover`. Use steps to call out parts of a screenshot. Cards and images default to four seconds, extended to fit an attached voiceover.
- **Clip** uses a video `file`. Optional `in` and `out` trim the source. An explicit `duration` retimes that range. Omit it for normal playback. If an attached voiceover needs more time, the footage slows to match. Retiming must stay between 0.125× and 8×. Use `fit` to choose how the image fills the frame.
- **Take** reads a Cutline `.take.zip` or a complete take folder. It requires screen or camera video. The same trim and retiming apply to all sources. The screen, presenter, mic and system audio remain on separate tracks. Saved markers follow the retiming. Choose `top-left`, `top-right`, `bottom-left`, `bottom-right` or `full` for `corner`. Set `circle` to false for a rounded rectangle.

Any scene can set `chapter`. For a clip, image or take, use `lowerThird` for a speaker label. Use `brand.watermark` with `brand.logo` for an additional corner logo on footage. Choose the output aspect ratio by setting even pixel dimensions, including vertical and square formats.

### Guided steps

For clips, images and takes, specify ordered, non-overlapping `steps`, each at least five frames long. The step's `start` is inclusive, its `end` is exclusive, and both refer to the output scene after trimming and retiming. Set `x` and `y` to the target's center on the original canvas, as fractions from 0 to 1 measured from the top left. Include any letterbox padding. Spotlight dimensions are fractions of that same canvas.

Set `zoom` between 1 and 6, add a `label`, enable a `click` ring, describe a `spotlight` region, add a `chapter` or attach a `caption`. Enable `cursor` on the scene to animate a pointer between targets. Leave it off when a visible pointer is already in the source recording. Keep sensitive data out of the source itself. Spotlights, blurs and crops are editable visual effects.

A take can supply its own points of interest. Use a scene such as `{"type":"take","file":"demo.take.zip","guide":{"zoom":1.6,"highlight":true,"labels":true}}` to generate a walkthrough from [screen targets](RECORDING.md#mark-where-to-focus). Trimming and retiming apply to the recorded points. Use either a `guide` or explicit `steps` in one scene. If the points are too close together, create the take scene first and select a subset of markers in the editor.

### Sound and captions

- Add recorded narration with `"voiceover": { "file": "intro.wav" }`. With the [speech pack](EDITING.md#speech-and-captions), use `"voiceover": { "text": "Welcome to the team.", "voice": "af_heart", "speed": 1 }`. A text script creates sentence-timed captions by default. Check each script and timing before publishing.
- When a voiceover is present, original scene audio defaults to muted. Otherwise it plays at normal gain. Specify `volume` to override this. Gain is a multiplier from 0 to 8. An explicit duration shorter than the narration raises an error.
- Use `"captions": "scene.vtt"` for a scene-relative subtitle file or `"captions": "auto"` for local English transcription. The latter chooses the new voiceover first, then the take's microphone, then video audio. Set `captions` to false to suppress script captions. Choose a single source per scene when using step captions.
- At the top level, `"music": { "file": "bed.mp3", "volume": 0.12, "duck": 0.45 }` loops the bed as needed. Ducking applies a gain multiplier under active voiceover and microphone clips. The resulting volume curve is editable.

To preview a brief without a video encode, run `produce` with no delivery flags and use `sheet storyboard.png --count 12` on the project. Then send the review copy to your reviewer through your usual channel. [Review and export](EDITING.md) covers returning notes and making changes.
