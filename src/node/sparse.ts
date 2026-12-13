import { type Layer } from '../core/animation'
import { type Clip, type Project } from '../core/model'

type Span = { start: number; end: number }
function union(spans: Span[]) {
  const result: Span[] = []
  for (const span of spans.sort((a, b) => a.start - b.start)) {
    if (span.end <= span.start) continue
    const last = result.at(-1)
    if (last && span.start <= last.end) last.end = Math.max(last.end, span.end)
    else result.push({ ...span })
  }
  return result
}
function overlaps(spans: Span[], start: number, end: number) {
  let lo = 0,
    hi = spans.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (spans[mid].end <= start) lo = mid + 1
    else hi = mid
  }
  return lo < spans.length && spans[lo].start < end
}

// PTS on the auxiliary stream represents the project frame that changed.
// Hold it until the next update. A tree keeps lookup depth logarithmic for
// transcribed presentations with thousands of distinct caption windows.
function timing(spans: { input: number; delta: number }[], i = 0, end = spans.length): string {
  if (end === i + 1) return 'N+' + spans[i].delta
  const mid = (i + end) >>> 1
  return 'if(lt(N,' + spans[mid].input + '),' + timing(spans, i, mid) + ',' + timing(spans, mid, end) + ')'
}

export type SparseOverlay = {
  project: Project
  frames: Span[]
  opaque: Span[]
  pts: string
  updates: number
}
export function sparseLayers(p: Project, visible: Layer[], start: number, end: number) {
  if (end - start < 5 || p.background.length > 7) return
  const movies: Layer[] = []
  const edits: Span[] = [{ start, end: start + 1 }],
    patches: Span[] = []
  const videoRanges = union(
    visible
      .filter((l) => l.clip.kind === 'video')
      .map(({ clip }) => ({ start: clip.start, end: clip.start + clip.duration })),
  )
  let lastMovie = visible.length - 1
  while (lastMovie >= 0 && visible[lastMovie].clip.kind !== 'video') lastMovie--
  const graphics = new Set<string>()
  let count = 0
  for (const [index, layer] of visible.entries()) {
    const c = layer.clip,
      video = c.kind === 'video'
    const lo = Math.max(c.start, start),
      hi = Math.min(c.start + c.duration, end)
    const origin = c.start - (c.animationOffset ?? 0)
    function mark(a: number, b: number, full = video) {
      const first = Math.max(lo, a),
        last = Math.min(hi, b)
      if (first >= last) return
      edits.push({ start: first, end: last })
      if (full) patches.push({ start: first, end: last })
      count++
    }
    if (video) {
      const clip: Clip = { ...c, keyframes: undefined, fadeIn: 0, fadeOut: 0 }
      movies.push({ ...layer, clip })
    } else {
      graphics.add(c.id)
      edits.push({ start: lo, end: lo + 1 }, { start: hi, end: hi + 1 })
      if (
        c.kind === 'obscure' ||
        (c.blend && c.blend !== 'source-over') ||
        (index < lastMovie && overlaps(videoRanges, lo, hi))
      ) {
        mark(lo, hi, true)
        continue
      }
    }
    if (c.fadeIn) mark(origin, origin + c.fadeIn + 1)
    if (c.fadeOut) {
      const tail = origin + (c.animationLength ?? c.duration)
      mark(tail - c.fadeOut, hi)
    }
    for (const [key, values] of Object.entries(c.keyframes ?? {})) {
      if (key === 'volume' || !values?.length) continue
      // A moving video needs the full composite. Only the identity parts of
      // x, y and scale can safely run in the underlying video decoder.
      if (video) {
        const identity =
          key === 'x' ? p.width / 2 : key === 'y' ? p.height / 2 : key === 'scale' ? 1 : undefined
        if (
          identity === undefined ||
          (key === 'x' && c.x !== undefined && c.x !== identity) ||
          (key === 'y' && c.y !== undefined && c.y !== identity)
        )
          return
        if (values[0].value !== identity) mark(lo, origin + values[0].frame)
        for (const [i, a] of values.entries()) {
          const b = values[i + 1]
          if (a.value !== identity || (b && a.ease !== 'hold' && b.value !== identity))
            mark(origin + a.frame, b ? origin + b.frame : hi)
        }
      } else {
        for (const [i, a] of values.entries()) {
          const b = values[i + 1]
          const changed = b && a.ease !== 'hold' && a.value !== b.value
          mark(origin + a.frame, origin + (changed ? b!.frame : a.frame) + 1)
        }
      }
      if (count > 150000) return
    }
  }
  const opaque = union(patches)
  for (const { end: edge } of opaque) edits.push({ start: edge, end: edge + 1 })
  const frames = union(edits).filter((s) => s.start < end)
  const schedule: { input: number; delta: number }[] = []
  let updates = 0
  for (const span of frames) {
    span.end = Math.min(span.end, end)
    schedule.push({ input: updates, delta: span.start - start - updates })
    updates += span.end - span.start
  }
  // Dense motion is cheaper to paint directly. Avoid an extra pass over
  // video if the compositor would have to decode most of it anyway.
  const repainted = opaque.reduce((n, s) => n + s.end - s.start, 0)
  if (updates > (end - start) * 0.55 || repainted > (end - start) * 0.32 || schedule.length > 50000) return
  const project = {
    ...p,
    background: '#00000000',
    tracks: p.tracks
      .map((t) => ({ ...t, clips: t.clips.filter((c) => graphics.has(c.id)) }))
      .filter((t) => t.clips.length),
  }
  return {
    movies,
    overlay: { project, frames, opaque, pts: timing(schedule), updates } satisfies SparseOverlay,
  }
}

export function* overlayFrames(plan: SparseOverlay) {
  let at = 0
  for (const s of plan.frames)
    for (let frame = s.start; frame < s.end; frame++) {
      while (at < plan.opaque.length && plan.opaque[at].end <= frame) at++
      yield { frame, full: at < plan.opaque.length && plan.opaque[at].start <= frame }
    }
}
