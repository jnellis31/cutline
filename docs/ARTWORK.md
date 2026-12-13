# Demo production notes

Horizon is a fictional software brand. Its people and comments are illustrative. Two original images were generated with the built-in image generator for this example. The opening title, logo, camera motion, scene transitions, product interfaces, cursor motion, captions and timeline were built in code and remain separate in the project.

## Opening plate

The source asset is `examples/horizon/media/alpenglow.png`. The compositor crops this wide plate to fit the project. The original prompt follows.

```text
Use case: photorealistic-natural
Asset type: Full-bleed cinematic landscape, the clean background plate for the opening of a polished software brand film. Wide 16:9 composition, 2048x1152, edge to edge, no type.
Primary request: A breathtaking aerial photograph high above the Italian Alps during a luminous, atmospheric apricot sunset. Sculptural jagged blue-black mountain peaks rising out of soft pale coral and amber clouds. Many layers of distant hazy blue-violet ridgelines opening toward the horizon in the middle. Strong, crisp, almost black rocky foreground mountain slope sweeping up from lower left, striking craggy peak with glancing golden light toward the right edge. A sea of soft peach fog winds through the valley far below. 
Composition/framing: Widescreen. Bottom 40 percent has deep shadows, beautiful sharply detailed mountain texture. Horizon about halfway up. Clear middle foreground and central negative space for adding a white logo later. Sky fills upper half, soft, luminous and calm, a rich gradient of muted dusky ultramarine blue at the top into pastel lilac through vivid blush salmon then a narrow band of intense tangerine and warm cream at the horizon. Delicate long scattered streaks of pink-orange clouds across the sky. The sun is out of shot. Vast scale and elegant asymmetric composition. 
Style: high-end analogue landscape cinematography, shot on a telephoto lens from another peak, exquisite details, quiet, epic, slightly soft subtle film grain, editorial color grade. A premium desktop wallpaper that feels real. No graphic elements, no text, no logos, no borders, no people, no buildings, no paths. Avoid fantasy illustration, HDR halos, stars, flat terrain, garish saturation, a visible sun or a snow-covered landscape.
```

## Review portraits

The source asset is `public/brand/team.png`. CSS selects one quadrant for each fictional reviewer. The original prompt follows.

```text
Use case: photorealistic-natural
Asset type: square four-portrait contact sheet used for small round teammate avatars in a fictional software demo.
Create one square image composed of exactly FOUR equal square photos in a perfectly flush two by two grid split at precisely the halfway marks, no gutter, no gap, no borders, no text, fills the canvas. Each square is its own photographic head and shoulders portrait of one different fictional creative professional, friendly relaxed natural expression, each face centered within its own square and close to camera to read at icon size. Warm natural window light, candid high quality lifestyle photography, shallow focus simple backgrounds, slight film softness.
Top left photo: woman in her early thirties, dark wavy hair down, East Asian, smiling, cream t-shirt, peach tan background.
Top right photo: man age 32 with dark brown curly hair, olive skin, short brown stubble, navy tee, soft sage green background.
Bottom left photo: young Black woman with natural curls, subtle smile, burnt orange top, sunny beige background.
Bottom right photo: 31 year old light-skinned man with dark blond hair and round spectacles, black t-shirt, soft dusty blue grey backdrop.
Constraints: 1:1 full image, identical sizing and framing in all four photos, no text anywhere, no watermark, no margins.
```

## Sound and motion

The six voice tracks use local Kokoro-82M v1.0 synthesis with the af_heart preset, quantized CPU model and a rate of 0.99. Each sentence group is saved as a WAV in the project. The score is a procedural composition produced by `scripts/score.ts`. The original interface demonstration is drawn and encoded by `scripts/product.ts`. Reviewers can inspect three versions of the sample timeline.

In the source checkout, `npm run demo` rebuilds the metadata, thumbnails, waveforms and versions from the supplied files. `npm run demo -- --rebuild` also regenerates the score and product recordings. These commands replace the sample fixture. The first-launch working copy in `workspaces` is separate.
