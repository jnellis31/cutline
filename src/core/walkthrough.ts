import { z } from 'zod'
import {
  id,
  frameNumber,
  label,
  color,
  invariant,
  clamp,
  type Project,
  type Track,
  type Clip,
  type Key,
} from './model'
import { localFrame, prop } from './animation'
import { makeClip } from './presets'

const unit = z.number().min(0).max(1)
const region = z.strictObject({ width: unit.positive(), height: unit.positive() })
const focus = z.strictObject({
  start: frameNumber,
  end: frameNumber,
  x: unit,
  y: unit,
  zoom: z.number().min(1).max(6).optional(),
  spotlight: region.optional(),
  click: z.boolean().optional(),
  label: label.max(100).optional(),
  caption: z.string().trim().min(1).max(500).optional(),
  chapter: label.optional(),
})
export const WalkthroughSchema = z.strictObject({
  op: z.literal('walkthrough.add'),
  id: id.max(64).describe('A unique prefix for the new tracks, clips and markers.'),
  clip: id.describe('A screen recording or image clip.'),
  accent: color.optional(),
  cursor: z.boolean().optional(),
  steps: z
    .array(focus)
    .min(1)
    .max(1000)
    .describe(
      'Each step is a non-overlapping [start,end) range in project frames. Center x,y and spotlight dimensions are fractions of the unzoomed project canvas.',
    ),
})
type Walkthrough = z.infer<typeof WalkthroughSchema>
type Point = { x: number; y: number; scale: number }
const animated = ['x', 'y', 'scale'] as const

/** Compile a walkthrough into ordinary keyframes and editable layout tracks.
 * All coordinates refer to the original, unzoomed project frame. For a point
 * near a screen edge, clamp the pan so it cannot expose the background.
 */
export function addWalkthrough(p: Project, screen: Clip, spec: Walkthrough) {
  invariant(screen.kind === 'video' || screen.kind === 'image', 'A walkthrough needs a video or image clip.')
  const { width: w, height: h, fps } = p
  const normal: Point = { x: w / 2, y: h / 2, scale: 1 }
  const accent = spec.accent ?? '#ff805f'
  const zooms = spec.steps.some((s) => (s.zoom ?? 1) > 1)
  const motion = screen.keyframes ?? {}
  if (zooms) {
    invariant(
      (screen.width ?? w) === w &&
        (screen.height ?? h) === h &&
        !screen.rotation &&
        !screen.flipX &&
        !screen.flipY &&
        (screen.x ?? w / 2) === w / 2 &&
        (screen.y ?? h / 2) === h / 2 &&
        (screen.scale ?? 1) === 1 &&
        !motion.width?.length &&
        !motion.height?.length &&
        !motion.rotation?.length,
      'Zoom steps require a centered, full-size screen clip without rotation or flips.',
    )
  }
  const track = (suffix: string, name: string, kind: Track['kind'] = 'overlay'): Track => ({
    id: spec.id + '-' + suffix,
    name,
    kind,
    clips: [],
  })
  const labels = track('labels', 'Step labels', 'titles')
  const pointers = track('pointer', 'Pointer')
  const highlights = track('focus', 'Screen focus')
  const captions = track('captions', 'Walkthrough captions', 'captions')
  const keys: { x: Key[]; y: Key[]; scale: Key[] } = { x: [], y: [], scale: [] }
  const frames = (seconds: number) => Math.max(1, Math.round(fps * seconds))
  const unit = Math.min(h / 1080, w / 1240)
  const px = (n: number) => Math.max(1, Math.round(n * unit))
  let previous = screen.start
  let lastPointer = { x: w * 0.5, y: h * 0.76 }
  for (const [i, step] of spec.steps.entries()) {
    const { start, end } = step
    const length = end - start
    invariant(
      length >= 5 && start >= previous && end <= screen.start + screen.duration,
      'Step ' +
        (i + 1) +
        ' must be at least five frames, in order, inside the screen clip and clear of other steps.',
    )
    previous = end
    const prefix = spec.id + '-' + (i + 1) + '-'
    const enter = Math.min(Math.floor(length / 4), frames(0.38))
    const arrival = start + enter,
      departure = end - 1 - enter
    const k = step.zoom ?? 1
    const x = step.x * w,
      y = step.y * h
    const center: Point = {
      x: clamp(w / 2 + (w / 2 - x) * k, w - (w * k) / 2, (w * k) / 2),
      y: clamp(h / 2 + (h / 2 - y) * k, h - (h * k) / 2, (h * k) / 2),
      scale: k,
    }
    const target = { x: center.x + (x - w / 2) * k, y: center.y + (y - h / 2) * k }
    if (k > 1) {
      const startLocal = localFrame(screen, start),
        endLocal = localFrame(screen, end - 1)
      for (const key of animated) {
        const existing = motion[key] ?? []
        invariant(
          !existing.some((row) => row.frame >= startLocal && row.frame <= endLocal) &&
            prop(screen, key, startLocal, normal[key]) === normal[key] &&
            prop(screen, key, endLocal, normal[key]) === normal[key],
          'Step ' +
            (i + 1) +
            ' conflicts with existing ' +
            key +
            ' keyframes. Use a different range or clear this curve.',
        )
        keys[key].push(
          { frame: startLocal, value: normal[key], ease: 'ease-in-out' },
          { frame: localFrame(screen, arrival), value: center[key], ease: 'hold' },
          { frame: localFrame(screen, departure), value: center[key], ease: 'ease-in-out' },
          { frame: endLocal, value: normal[key], ease: 'linear' },
        )
      }
    }
    const hold = departure - arrival + 1
    const fade = Math.max(1, Math.min(frames(0.18), Math.floor(hold / 3)))
    if (step.spotlight) {
      const width = Math.max(1, step.spotlight.width * w * k),
        height = Math.max(1, step.spotlight.height * h * k)
      highlights.clips.push({
        ...makeClip('spotlight', p, arrival),
        id: prefix + 'focus',
        name: 'Focus ' + (i + 1),
        ...target,
        width,
        height,
        duration: hold,
        fadeIn: fade,
        fadeOut: fade,
        radius: px(14),
        strokeWidth: px(3),
        stroke: accent,
        color: '#090d1982',
      })
    }
    const clicked = step.click === true
    if (clicked) {
      const ring = makeClip('ring', p, arrival)
      const duration = Math.min(ring.duration, hold)
      pointers.clips.push({
        ...ring,
        id: prefix + 'click',
        name: 'Click ' + (i + 1),
        ...target,
        duration,
        color: accent,
        fadeOut: Math.max(1, Math.round(duration * 0.67)),
        width: px(82),
        height: px(82),
        strokeWidth: px(6),
        keyframes: {
          scale: [
            { frame: 0, value: 0.18, ease: 'ease-out' },
            { frame: duration - 1, value: 1.25 },
          ],
        },
      })
    }
    if (spec.cursor) {
      const width = px(46)
      const curve = (key: 'x' | 'y'): Key[] => [
        { frame: 0, value: lastPointer[key], ease: 'ease-in-out' },
        { frame: enter, value: target[key], ease: 'hold' },
      ]
      const scale: Key[] = clicked
        ? [
            { frame: enter - 1, value: 1, ease: 'ease' },
            { frame: enter, value: 0.78, ease: 'ease-out' },
            { frame: enter + Math.min(hold - 1, frames(0.15)), value: 1 },
          ]
        : []
      pointers.clips.push({
        ...makeClip('cursor', p, start),
        id: prefix + 'cursor',
        name: 'Cursor ' + (i + 1),
        width,
        height: width,
        duration: departure - start + 1,
        fadeIn: Math.min(enter, frames(0.12)),
        fadeOut: fade,
        keyframes: { x: curve('x'), y: curve('y'), scale },
      })
      lastPointer = target
    }
    if (step.label) {
      const card = makeClip('callout', p, arrival)
      const width = Math.min(w * 0.8, Math.max(px(240), px(32) * Math.min(27, step.label.length * 0.68 + 1)))
      const spaceY = step.spotlight ? (step.spotlight.height * h * k) / 2 : 0
      const dy = spaceY + px(95)
      const top = target.y > h * 0.52
      const safe = px(65)
      const labelY = clamp(target.y + (top ? -dy : dy), safe, h - safe)
      const room = width / 2 + px(34)
      const labelX = room > w / 2 ? w / 2 : clamp(target.x, room, w - room)
      labels.clips.push({
        ...card,
        id: prefix + 'label',
        name: step.label,
        text: step.label,
        width,
        size: px(35),
        background: '#151820f7',
        color: '#ffffff',
        radius: px(13),
        padding: px(23),
        spacing: -0.6 * unit,
        x: labelX,
        y: labelY,
        duration: hold,
        enter: 'slide-up',
        fadeIn: fade,
        fadeOut: fade,
      })
    }
    if (step.caption)
      captions.clips.push({
        ...makeClip('caption', p, start),
        id: prefix + 'caption',
        duration: length,
        name: step.caption.slice(0, 80),
        text: step.caption,
      })
    if (step.chapter)
      p.markers.push({ id: prefix + 'chapter', frame: start, name: step.chapter, color: accent })
    invariant(
      k > 1 || clicked || spec.cursor || step.spotlight || step.caption || step.chapter || step.label,
      'Step ' + (i + 1) + ' has no action.',
    )
  }
  if (zooms) {
    const result = { ...motion }
    for (const key of animated)
      result[key] = [...(motion[key] ?? []), ...keys[key]].sort((a, b) => a.frame - b.frame)
    screen.keyframes = result
  }
  p.tracks.unshift(...[captions, labels, pointers, highlights].filter((t) => t.clips.length))
}
