import { clamp, invariant, type Clip, type Key, type Project, type Track } from './model'
export type Anchor = { id: string; frame: number; end?: number }
export function anchorsOf(p: Project): Anchor[] {
  return p.comments.map(({ id, frame, end }) => ({ id, frame, end }))
}
export function alignFeedback(p: Project, fps: number, anchors?: Anchor[]) {
  const known = new Map(anchors?.map((a) => [a.id, a]))
  const at = (frame: number) => Math.round((frame * fps) / p.fps)
  return p.comments.map((c) => {
    const saved = known.get(c.id)
    return saved
      ? { ...c, frame: saved.frame, end: saved.end }
      : { ...c, frame: at(c.frame), end: c.end === undefined ? undefined : at(c.end) }
  })
}
export function trimClip(clip: Clip, start: number, end: number, fps: number): Clip {
  invariant(end > start, 'Trim must leave at least one frame')
  const delta = start - clip.start
  const next = { ...clip, start, duration: end - start }
  if (clip.kind === 'video' || clip.kind === 'audio') {
    const offset = (clip.sourceStart ?? 0) + (delta * (clip.speed ?? 1)) / fps
    invariant(offset >= -0.00001, 'Cannot trim before the first source frame')
    next.sourceStart = Math.max(0, offset)
  }
  next.animationLength = Math.max(
    clip.animationLength ?? clip.duration,
    end - clip.start + (clip.animationOffset ?? 0),
  )
  next.animationOffset = Math.max(0, (clip.animationOffset ?? 0) + delta)
  return next
}
export function retimeClip(c: Clip, speed: number): Clip {
  invariant(c.kind === 'video' || c.kind === 'audio', 'Only video and audio can be retimed')
  const factor = (c.speed ?? 1) / speed
  const next = structuredClone(c)
  next.speed = speed
  next.duration = Math.max(1, Math.round(c.duration * factor))
  for (const k of [
    'animationLength',
    'animationOffset',
    'fadeIn',
    'fadeOut',
    'audioFadeIn',
    'audioFadeOut',
  ] as const) {
    if (next[k] !== undefined)
      next[k] = Math.max(k === 'animationLength' ? 1 : 0, Math.round(next[k]! * factor))
  }
  for (const keys of Object.values(next.keyframes ?? {})) {
    if (!keys) continue
    const scaled = new Map<number, Key>()
    for (const k of keys) {
      const frame = Math.round(k.frame * factor)
      scaled.set(frame, { ...k, frame })
    }
    keys.splice(0, keys.length, ...scaled.values())
  }
  return next
}

// Replace [start, end) with a gap of the requested length. Split every affected
// clip on the same boundaries, preserving source, fade and animation positions.
export function spliceTimeline(p: Project, start: number, end: number, insert: number) {
  invariant(start <= end && end <= p.duration, 'Range must be within the timeline')
  invariant(start < end || insert > 0, 'Choose a range to cut or a gap to insert')
  const delta = insert - (end - start),
    duration = p.duration + delta
  invariant(duration >= 1, 'Keep at least one frame in the timeline')
  const ids = new Set(p.tracks.flatMap((t) => t.clips.map((c) => c.id)))
  let counter = 0
  const rightId = (id: string) => {
    let value: string
    do {
      value = id.slice(0, 60) + '-part-' + p.revision + '-' + ++counter
    } while (ids.has(value))
    ids.add(value)
    return value
  }
  for (const track of p.tracks) {
    track.clips = track.clips.flatMap((c) => {
      const last = c.start + c.duration
      if (last <= start) return [c]
      if (c.start >= end && delta === 0) return [c]
      invariant(!track.locked, 'Unlock ' + track.name + ' before changing this range')
      if (c.start >= end) return [{ ...c, start: c.start + delta }]
      const next: Clip[] = []
      if (c.start < start) next.push(trimClip(c, c.start, start, p.fps))
      if (last > end)
        next.push({
          ...trimClip(c, end, last, p.fps),
          start: start + insert,
          id: next.length ? rightId(c.id) : c.id,
        })
      return next
    })
  }
  const remap = (frame: number) =>
    clamp(frame < start ? frame : frame >= end ? frame + delta : start, 0, duration - 1)
  if (p.poster !== undefined) p.poster = remap(p.poster)
  p.markers = p.markers
    .filter((m) => m.frame < start || m.frame >= end)
    .map((m) => ({ ...m, frame: remap(m.frame) }))
  for (const comment of p.comments) {
    comment.frame = remap(comment.frame)
    if (comment.end !== undefined) comment.end = remap(comment.end)
  }
  p.duration = duration
}

// Generate ordinary, editable volume keyframes. Merge short gaps so a pause
// between two narration clips doesn't produce an audible surge in music.
export function duckVolume(target: Clip, speech: Track, level: number, attack: number, release: number) {
  invariant(!speech.muted, 'The narration track is muted')
  const times = speech.clips
    .filter(
      (c) =>
        !c.muted &&
        (c.kind === 'audio' || c.kind === 'video') &&
        c.start < target.start + target.duration &&
        c.start + c.duration > target.start,
    )
    .sort((a, b) => a.start - b.start)
  const spans: { a: number; b: number }[] = []
  for (const c of times) {
    const prev = spans.at(-1),
      a = c.start - target.start,
      b = a + c.duration
    if (prev && prev.b + release + attack >= a) prev.b = Math.max(prev.b, b)
    else spans.push({ a, b })
  }
  invariant(spans.length > 0, 'Choose a track with narration that overlaps this clip')
  const curve = new Map<number, number>()
  const volume = target.volume ?? 1
  const last = target.duration - 1
  const put = (frame: number, value: number) =>
    curve.set(clamp(frame, 0, last) + (target.animationOffset ?? 0), value)
  for (const { a, b } of spans) {
    if (a > 0) put(a - Math.max(attack, 1), volume)
    put(a, volume * level)
    put(b - 1, volume * level)
    if (b <= last) put(b - 1 + Math.max(release, 1), volume)
  }
  return Array.from(curve, ([frame, value]) => ({ frame, value })).sort((a, b) => a.frame - b.frame)
}
