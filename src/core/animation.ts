import { clamp, type Clip, type Timeline, type Key, type AnimProp, type Track } from './model'

function bezier(a: number, b: number, t: number) {
  return 3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t
}
export function ease(t: number, mode: Key['ease'] = 'linear') {
  if (t <= 0 || t >= 1) return clamp(t, 0, 1)
  switch (mode) {
    case 'hold':
      return 0
    case 'ease':
      return t * t * (3 - 2 * t)
    case 'ease-in':
      return t * t * t
    case 'ease-out':
      return 1 - (1 - t) ** 3
    case 'ease-in-out':
      return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2
    case 'spring':
      return 1 - Math.exp(-6.5 * t) * Math.cos(10 * t)
    case 'linear':
      return t
    default: {
      let a = 0,
        b = 1
      for (let n = 0; n < 16; n++) {
        const x = (a + b) / 2
        if (bezier(mode[0], mode[2], x) < t) a = x
        else b = x
      }
      return bezier(mode[1], mode[3], (a + b) / 2)
    }
  }
}
export function interpolate(keys: Key[] | undefined, frame: number, initial: number): number {
  if (!keys?.length) return initial
  if (frame <= keys[0].frame) return keys[0].value
  if (frame >= keys[keys.length - 1].frame) return keys[keys.length - 1].value
  let low = 0,
    high = keys.length - 1
  while (high - low > 1) {
    const mid = (low + high) >>> 1
    if (keys[mid].frame <= frame) low = mid
    else high = mid
  }
  const a = keys[low],
    b = keys[high]
  return a.value + (b.value - a.value) * ease((frame - a.frame) / (b.frame - a.frame), a.ease)
}
export function localFrame(c: Clip, frame: number) {
  return frame - c.start + (c.animationOffset ?? 0)
}
export function sourceTime(c: Clip, frame: number, fps: number) {
  return (c.sourceStart ?? 0) + (Math.max(0, frame - c.start) * (c.speed ?? 1)) / fps
}
export function prop(c: Clip, key: AnimProp, f: number, fallback: number) {
  return interpolate(c.keyframes?.[key], f, c[key] ?? fallback)
}
export function gain(c: Clip, t: Track, frame: number) {
  if (t.muted || c.muted) return 0
  const f = localFrame(c, frame)
  const a = c.audioFadeIn ?? (c.kind === 'audio' ? c.fadeIn : 0),
    b = c.audioFadeOut ?? (c.kind === 'audio' ? c.fadeOut : 0)
  const factor = Math.min(1, a ? f / a : 1, b ? ((c.animationLength ?? c.duration) - f) / b : 1)
  return Math.max(0, clamp(prop(c, 'volume', f, 1), 0, 8) * (t.volume ?? 1) * factor)
}
export function evaluate(c: Clip, t: Timeline, frame: number) {
  const f = localFrame(c, frame)
  const size = Math.max(1, prop(c, 'size', f, c.kind === 'caption' ? t.height * 0.045 : t.height * 0.08))
  const text = c.kind === 'text' || c.kind === 'caption'
  const state = {
    x: prop(c, 'x', f, t.width / 2),
    y: prop(c, 'y', f, c.kind === 'caption' ? t.height * 0.88 : t.height / 2),
    width: Math.max(1, prop(c, 'width', f, text ? t.width * 0.88 : t.width)),
    height: Math.max(1, prop(c, 'height', f, text ? size * (c.lineHeight ?? 1.15) : t.height)),
    scale: clamp(prop(c, 'scale', f, 1), 0, 100),
    opacity: clamp(prop(c, 'opacity', f, 1), 0, 1),
    rotation: prop(c, 'rotation', f, 0),
    radius: Math.max(0, prop(c, 'radius', f, 0)),
    shadow: Math.max(0, prop(c, 'shadow', f, 0)),
    blur: clamp(prop(c, 'blur', f, c.kind === 'obscure' ? 20 : 0), 0, 256),
    brightness: clamp(prop(c, 'brightness', f, 1), 0, 5),
    contrast: clamp(prop(c, 'contrast', f, 1), 0, 5),
    saturation: clamp(prop(c, 'saturation', f, 1), 0, 5),
    hue: prop(c, 'hue', f, 0),
    panX: clamp(prop(c, 'panX', f, 0.5), 0, 1),
    panY: clamp(prop(c, 'panY', f, 0.5), 0, 1),
    reveal: clamp(prop(c, 'reveal', f, 1), 0, 1),
    wipe: 1,
    size,
    spacing: prop(c, 'spacing', f, 0),
  }
  function transition(style: Clip['enter'] = 'fade', progress: number, dir: number) {
    if (progress >= 1) return
    const eased = ease(progress, 'ease-out'),
      move = 1 - eased
    if (style !== 'wipe' && style !== 'typewriter') state.opacity *= clamp(progress * 1.25, 0, 1)
    switch (style) {
      case 'slide-up':
        state.y += move * t.height * 0.085 * dir
        break
      case 'slide-down':
        state.y -= move * t.height * 0.085 * dir
        break
      case 'slide-right':
        state.x -= move * t.width * 0.12 * dir
        break
      case 'slide-left':
        state.x += move * t.width * 0.12 * dir
        break
      case 'zoom':
        state.scale *= 1 - 0.18 * move * dir
        break
      case 'pop':
        state.scale *= 0.68 + ease(progress, 'spring') * 0.32
        break
      case 'wipe':
        state.wipe *= eased
        break
      case 'blur':
        state.blur += move * 22
        break
      case 'typewriter':
        state.reveal *= clamp(progress, 0, 1)
        break
    }
  }
  if (c.fadeIn) transition(c.enter, f / c.fadeIn, 1)
  if (c.fadeOut) transition(c.exit, ((c.animationLength ?? c.duration) - 1 - f) / c.fadeOut, -1)
  return state
}
export type Pose = ReturnType<typeof evaluate>

export type Layer = { track: Track; clip: Clip; order: number }
// A centered interval tree keeps random seeks and long projects independent of past edits.
type Node = { mid: number; left?: Node; right?: Node; byStart: Layer[]; byEnd: Layer[] }
function node(layers: Layer[]): Node | undefined {
  if (!layers.length) return
  const mid = layers[layers.length >>> 1].clip.start
  const a: Layer[] = [],
    b: Layer[] = [],
    here: Layer[] = []
  for (const item of layers) {
    const c = item.clip
    if (c.start + c.duration <= mid) a.push(item)
    else if (c.start > mid) b.push(item)
    else here.push(item)
  }
  return {
    mid,
    left: node(a),
    right: node(b),
    byStart: here,
    byEnd: [...here].sort(({ clip: a }, { clip: b }) => b.start + b.duration - (a.start + a.duration)),
  }
}
export function indexTimeline(p: Timeline) {
  const layers: Layer[] = []
  for (let i = p.tracks.length - 1; i >= 0; i--) {
    const track = p.tracks[i]
    for (const clip of track.clips) layers.push({ track, clip, order: layers.length })
  }
  const root = node([...layers].sort((a, b) => a.clip.start - b.clip.start))
  const at = (frame: number) => {
    const result: Layer[] = []
    let n = root
    while (n) {
      if (frame < n.mid) {
        for (const entry of n.byStart) {
          if (entry.clip.start > frame) break
          result.push(entry)
        }
        n = n.left
      } else {
        for (const entry of n.byEnd) {
          if (entry.clip.start + entry.clip.duration <= frame) break
          result.push(entry)
        }
        n = n.right
      }
    }
    return result.sort((a, b) => a.order - b.order)
  }
  // Inclusive left, exclusive right, like the project timeline.
  const between = (start: number, end: number) => {
    const result: Layer[] = []
    const visit = (n?: Node) => {
      if (!n) return
      if (end <= n.mid) {
        for (const entry of n.byStart) {
          if (entry.clip.start >= end) break
          result.push(entry)
        }
        visit(n.left)
      } else if (start > n.mid) {
        for (const entry of n.byEnd) {
          if (entry.clip.start + entry.clip.duration <= start) break
          result.push(entry)
        }
        visit(n.right)
      } else {
        for (const entry of n.byStart) result.push(entry)
        if (start < n.mid) visit(n.left)
        visit(n.right)
      }
    }
    if (end > start) visit(root)
    return result.sort((a, b) => a.order - b.order)
  }
  return { at, between, layers }
}
