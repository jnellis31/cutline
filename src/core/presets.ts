import { type Clip, type Project, type Timeline, type AnimProp, uid, clamp, timelineOf } from './model'
export const presetInfo = {
  heading: ['Title', 'Large centered headline'],
  lower: ['Lower third', 'Name or role'],
  caption: ['Caption', 'Timed subtitle'],
  callout: ['Callout', 'Label with a background'],
  rectangle: ['Rectangle', 'Rounded or square box'],
  circle: ['Circle', 'Filled ellipse'],
  arrow: ['Arrow', 'Point to a control'],
  cursor: ['Cursor', 'Animate a mouse pointer'],
  spotlight: ['Spotlight', 'Dim the surrounding UI'],
  obscure: ['Blur area', 'Soften part of the frame'],
  ring: ['Click ring', 'Animated highlight'],
  gradient: ['Gradient', 'Two-color backdrop'],
} as const
export type Preset = keyof typeof presetInfo
export function makeClip(kind: Preset, p: Project, start: number): Clip {
  const u = p.height / 1080,
    w = p.width,
    h = p.height
  const frames = (n: number) => Math.max(1, Math.round(n * p.fps))
  const common = {
    id: uid('clip'),
    name: presetInfo[kind][0],
    start,
    duration: frames(kind === 'ring' ? 0.8 : 4),
  }
  const color = '#ff8665'
  const size = (n: number) => Math.max(2, Math.round(n * u))
  const mid = { x: w / 2, y: h / 2 }
  switch (kind) {
    case 'heading':
      return {
        ...common,
        kind: 'text',
        text: 'Your title',
        weight: 600,
        spacing: -4 * u,
        size: size(124),
        shadow: size(16),
        enter: 'slide-up',
        fadeIn: frames(0.55),
        fadeOut: frames(0.3),
      }
    case 'lower':
      return {
        ...common,
        kind: 'text',
        text: 'Name · Role',
        weight: 600,
        spacing: -1.7 * u,
        size: size(54),
        x: w * 0.5,
        y: h * 0.81,
        width: w * 0.81,
        align: 'left',
        background: '#101116e6',
        padding: size(27),
        radius: size(16),
        enter: 'slide-right',
        fadeIn: frames(0.4),
        fadeOut: frames(0.2),
      }
    case 'caption':
      return { ...common, kind: 'caption', text: 'New caption', size: size(48), duration: frames(2.5) }
    case 'callout':
      return {
        ...common,
        ...mid,
        kind: 'text',
        text: 'Click here',
        weight: 600,
        size: size(44),
        color: '#241114',
        background: color,
        padding: size(25),
        radius: size(24),
        shadow: size(16),
        enter: 'pop',
        fadeIn: frames(0.35),
        fadeOut: frames(0.2),
      }
    case 'cursor':
      return {
        ...common,
        ...mid,
        kind: 'cursor',
        width: size(55),
        height: size(55),
        shadow: size(9),
        keyframes: {
          x: [
            { frame: 0, value: w * 0.24, ease: 'ease-in-out' },
            { frame: frames(1.1), value: w * 0.5 },
          ],
          y: [
            { frame: 0, value: h * 0.75, ease: 'ease-in-out' },
            { frame: frames(1.1), value: h * 0.5 },
          ],
          scale: [
            { frame: frames(1.17), value: 1, ease: 'ease' },
            { frame: frames(1.3), value: 0.75, ease: 'ease-out' },
            { frame: frames(1.46), value: 1 },
          ],
        },
      }
    case 'arrow':
      return {
        ...common,
        ...mid,
        kind: 'shape',
        shape: 'arrow',
        color,
        width: size(240),
        height: size(84),
        strokeWidth: size(14),
        rotation: -25,
        shadow: size(16),
        enter: 'pop',
        fadeIn: frames(0.33),
        fadeOut: frames(0.22),
      }
    case 'rectangle':
      return {
        ...common,
        ...mid,
        kind: 'shape',
        shape: 'rectangle',
        width: w * 0.25,
        height: h * 0.2,
        color,
        radius: size(25),
      }
    case 'circle':
      return { ...common, ...mid, kind: 'shape', shape: 'ellipse', width: size(245), height: size(245), color }
    case 'spotlight':
      return {
        ...common,
        ...mid,
        kind: 'spotlight',
        width: w * 0.3,
        height: h * 0.25,
        radius: size(26),
        color: '#040715bb',
        stroke: color,
        strokeWidth: size(4),
        fadeIn: frames(0.3),
        fadeOut: frames(0.3),
      }
    case 'obscure':
      return {
        ...common,
        ...mid,
        kind: 'obscure',
        width: w * 0.25,
        height: h * 0.18,
        radius: size(12),
        blur: size(28),
      }
    case 'ring':
      return {
        ...common,
        ...mid,
        kind: 'shape',
        shape: 'ring',
        width: size(102),
        height: size(102),
        color,
        strokeWidth: size(7),
        keyframes: {
          scale: [
            { frame: 0, value: 0.3, ease: 'ease-out' },
            { frame: common.duration - 1, value: 1.5 },
          ],
        },
        fadeOut: frames(0.52),
      }
    case 'gradient':
      return {
        ...common,
        kind: 'shape',
        shape: 'rectangle',
        color: '#524fe4',
        gradient: '#ffa989',
        gradientAngle: 40,
      }
  }
}
export function resizeTimeline(p: Project, width: number, height: number, fps: number): Timeline {
  const t = structuredClone(timelineOf(p))
  const dx = width / p.width,
    dy = height / p.height,
    uniform = Math.min(dx, dy),
    df = fps / p.fps
  const frame = (f: number) => Math.round(f * df)
  const scale: Partial<Record<AnimProp, number>> = {
    x: dx,
    y: dy,
    width: dx,
    height: dy,
    size: uniform,
    shadow: uniform,
    radius: uniform,
    spacing: uniform,
    blur: uniform,
  }
  for (const track of t.tracks)
    for (const c of track.clips) {
      const { start, duration } = c
      c.start = frame(start)
      c.duration = Math.max(1, frame(start + duration) - c.start)
      for (const k of [
        'fadeIn',
        'fadeOut',
        'audioFadeIn',
        'audioFadeOut',
        'animationOffset',
        'animationLength',
      ] as const) {
        if (c[k] !== undefined) c[k] = Math.max(k === 'animationLength' ? 1 : 0, frame(c[k]!))
      }
      for (const k of [
        'x',
        'y',
        'height',
        'width',
        'size',
        'shadow',
        'radius',
        'spacing',
        'blur',
        'emblemWidth',
        'emblemGap',
        'padding',
        'strokeWidth',
        'shadowY',
      ] as const) {
        if (c[k] !== undefined) c[k] = c[k]! * (scale[k as AnimProp] ?? uniform)
      }
      for (const [key, keys] of Object.entries(c.keyframes ?? {})) {
        const map = new Map(
          (keys ?? []).map((k) => [
            frame(k.frame),
            { ...k, frame: frame(k.frame), value: k.value * (scale[key as AnimProp] ?? 1) },
          ]),
        )
        c.keyframes![key as AnimProp] = [...map.values()]
      }
    }
  t.markers.forEach((m) => (m.frame = clamp(frame(m.frame), 0, Math.max(0, frame(t.duration) - 1))))
  return {
    ...t,
    width,
    height,
    fps,
    duration: Math.max(1, frame(t.duration)),
    poster: t.poster !== undefined ? Math.min(frame(t.poster), Math.max(0, frame(t.duration) - 1)) : undefined,
  }
}
