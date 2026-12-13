import { z } from 'zod'
import { color, id, invariant, type Clip, type Project } from './model'
import { WalkthroughSchema } from './walkthrough'

export const GuideSettings = z.strictObject({
  zoom: z.number().min(1).max(6).optional(),
  seconds: z.number().min(0.25).max(20).optional(),
  labels: z.boolean().optional(),
  click: z.boolean().optional(),
  highlight: z.boolean().optional(),
})
export const MarkerGuideSchema = GuideSettings.extend({
  op: z.literal('walkthrough.fromMarkers'),
  id: id.max(64),
  clip: id,
  cursor: z.boolean().optional(),
  accent: color.optional(),
  markers: z
    .array(id)
    .min(1)
    .max(1000)
    .optional()
    .describe('Choose target marker IDs. Omit to use all target markers on this clip.'),
})
export function clipTargets(p: Project, clip: Clip) {
  return p.markers
    .filter(
      (m) =>
        m.target &&
        (!m.target.assetId || m.target.assetId === clip.assetId) &&
        m.frame >= clip.start &&
        m.frame < clip.start + clip.duration,
    )
    .sort((a, b) => a.frame - b.frame)
}

// Source targets are measured against the recorded surface. Turn them into
// project coordinates only after the editor chooses an aspect ratio and fit.
export function markerGuide(p: Project, clip: Clip, spec: z.infer<typeof MarkerGuideSchema>) {
  const ids = spec.markers && new Set(spec.markers)
  const selected = clipTargets(p, clip).filter((m) => !ids || ids.has(m.id))
  invariant(
    selected.length,
    'Choose a screen clip with target markers. Click in the recorder preview to mark a location.',
  )
  invariant(!ids || selected.length === ids.size, 'A target marker is missing or outside this clip.')
  invariant(selected.length <= 1000, 'Choose at most 1,000 markers per walkthrough.')
  invariant(clip.duration >= 5, 'A walkthrough needs at least five frames.')
  const { width: w, height: h, fps } = p
  const asset = p.assets.find((a) => a.id === clip.assetId)
  invariant(asset?.width && asset.height, 'A marked walkthrough needs screen video or an image.')
  invariant(
    !clip.crop &&
      !clip.flipX &&
      !clip.flipY &&
      !clip.rotation &&
      (clip.width ?? w) === w &&
      (clip.height ?? h) === h &&
      (clip.scale ?? 1) === 1 &&
      (clip.x ?? w / 2) === w / 2 &&
      (clip.y ?? h / 2) === h / 2 &&
      !Object.entries(clip.keyframes ?? {}).some(
        ([key, keys]) =>
          keys?.length && ['x', 'y', 'width', 'height', 'rotation', 'scale', 'panX', 'panY'].includes(key),
      ),
    'Use a full-size, centered screen without crop or existing motion. Adjust the screen placement or reset its motion first.',
  )
  const k =
    clip.fit === 'contain'
      ? Math.min(w / asset.width, h / asset.height)
      : Math.max(w / asset.width, h / asset.height)
  const width = clip.fit === 'stretch' ? w : asset.width * k
  const height = clip.fit === 'stretch' ? h : asset.height * k
  const length = Math.max(5, Math.round((spec.seconds ?? 2.6) * fps))
  const lead = Math.min(Math.floor(length / 4), Math.max(1, Math.round(0.38 * fps)))
  const last = clip.start + clip.duration
  const starts = selected.map((m, i) => {
    const gap = selected[i + 1] ? selected[i + 1].frame - m.frame : last - m.frame
    const ahead = Math.max(Math.min(lead, Math.floor(gap / 3)), 5 - gap)
    return Math.max(clip.start, m.frame - ahead)
  })
  const steps = selected.map((m, i) => {
    const target = m.target!
    const x = (target.x * width + (w - width) * (clip.panX ?? 0.5)) / w
    const y = (target.y * height + (h - height) * (clip.panY ?? 0.5)) / h
    invariant(
      x >= 0 && x <= 1 && y >= 0 && y <= 1,
      'The target for ' + m.name + ' is outside the visible picture. Use Fit inside.',
    )
    const start = starts[i],
      end = Math.min(start + length, starts[i + 1] ?? last)
    invariant(
      end - start >= 5 && m.frame < end,
      'Markers near ' + m.name + ' are too close. Choose fewer steps or move the markers apart.',
    )
    return {
      start,
      end,
      x,
      y,
      zoom: spec.zoom ?? 1.5,
      click: spec.click ?? true,
      label: spec.labels ? m.name.slice(0, 100) : undefined,
      spotlight: spec.highlight ? { width: 0.15, height: 0.085 } : undefined,
    }
  })
  return WalkthroughSchema.parse({
    op: 'walkthrough.add',
    clip: clip.id,
    id: spec.id,
    cursor: spec.cursor,
    accent: spec.accent,
    steps,
  })
}
