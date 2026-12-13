import { z } from 'zod'
import { frameNumber, id, invariant, type Project } from './model'

export const PreflightSchema = z.strictObject({
  start: frameNumber.optional(),
  end: frameNumber.optional(),
  picture: z.boolean().optional(),
  audio: z.boolean().optional(),
  captions: z.enum(['off', 'visible', 'all', 'streams']).optional(),
  captionTrack: id.optional(),
  maxCps: z.number().min(1).max(100).optional(),
  requireCaptions: z.boolean().optional(),
  requireApproval: z.boolean().optional(),
  limit: z.int().min(1).max(250).optional(),
  offset: z.int().nonnegative().optional(),
})
type CheckOptions = z.infer<typeof PreflightSchema>
export type Finding = {
  code:
    | 'picture-gap'
    | 'no-audio'
    | 'caption-speed'
    | 'caption-lines'
    | 'empty-caption'
    | 'caption-overlap'
    | 'no-captions'
    | 'open-thread'
    | 'approval'
    | 'empty-title'
  severity: 'warning' | 'note'
  frame: number
  end?: number
  clip?: string
  track?: string
  comment?: string
  message: string
}
type Span = { frame: number; end: number }
type Cue = Span & { clip: string; track: string }
const order = (a: Span, b: Span) => a.frame - b.frame || b.end - a.end
function gaps(spans: Span[], start: number, end: number) {
  const result: Span[] = []
  let head = start
  for (const span of spans.sort(order)) {
    if (span.frame > head) result.push({ frame: head, end: span.frame })
    head = Math.max(head, span.end)
    if (head >= end) break
  }
  if (head < end) result.push({ frame: head, end })
  return result
}

// Inspect timeline structure in one pass over clips and sorted intervals.
// No per-frame scan, decoding or mutation. Findings are hints, never edits.
export function preflight(p: Project, options: CheckOptions = {}) {
  const {
    start = 0,
    end = p.duration,
    picture = true,
    audio = true,
    captions = 'streams',
    captionTrack,
    maxCps = 20,
    requireCaptions,
    requireApproval,
    limit = 50,
    offset = 0,
  } = PreflightSchema.parse(options)
  invariant(start < end && end <= p.duration, 'Choose a nonempty range within the timeline.')
  if (captionTrack)
    invariant(
      p.tracks.some((t) => t.id === captionTrack && t.clips.some((c) => c.kind === 'caption')),
      'Unknown caption track ' + captionTrack,
    )
  const findings: Finding[] = [],
    visuals: Span[] = []
  const audioAssets = new Set(p.assets.filter((a) => a.kind === 'audio' || a.hasAudio).map((a) => a.id))
  let soundClips = 0,
    cues = 0,
    threads = 0
  const groups = new Map<string, Cue[]>()
  const warn = (code: Finding['code'], message: string, place: Partial<Finding> = {}) =>
    findings.push({ code, severity: 'warning', frame: start, message, ...place })
  for (const t of p.tracks) {
    const useCaptions =
      captions !== 'off' && (!captionTrack || captionTrack === t.id) && (captions !== 'visible' || !t.hidden)
    for (const c of t.clips) {
      if (c.start >= end || c.start + c.duration <= start) continue
      const at = {
        clip: c.id,
        track: t.id,
        frame: Math.max(start, c.start),
        end: Math.min(end, c.start + c.duration),
      }
      if (c.kind === 'caption') {
        if (!useCaptions) continue
        const text = c.text?.trim()
        if (!text) {
          warn('empty-caption', 'This caption has no text.', at)
          continue
        }
        cues++
        const key = captions === 'streams' ? t.id : 'all'
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key)!.push(at)
        const seconds = (at.end - at.frame) / p.fps
        const cps = Array.from(text.replace(/\s+/gu, ' ')).length / seconds
        if (cps > maxCps)
          warn(
            'caption-speed',
            'Caption runs at ' + Math.ceil(cps) + ' characters per second. Shorten it or allow more time.',
            at,
          )
        if (text.split(/\r?\n/).length > 2)
          warn('caption-lines', 'Caption has more than two lines. Check the space available.', at)
        continue
      }
      if (
        audio &&
        c.assetId &&
        audioAssets.has(c.assetId) &&
        !t.muted &&
        !c.muted &&
        (t.volume ?? 1) > 0 &&
        (c.keyframes?.volume?.length ? c.keyframes.volume.some((k) => k.value > 0) : (c.volume ?? 1) > 0)
      )
        soundClips++
      if (
        !picture ||
        t.hidden ||
        c.kind === 'audio' ||
        c.kind === 'obscure' ||
        c.kind === 'spotlight' ||
        c.kind === 'cursor'
      )
        continue
      if (!c.keyframes?.opacity?.length && c.opacity === 0) continue
      if (c.kind === 'text' && !c.text?.trim() && !c.emblem && !c.background) {
        warn('empty-title', 'This title has no text or artwork.', at)
        continue
      }
      visuals.push(at)
    }
  }
  for (const group of groups.values()) {
    let last: Cue | undefined
    for (const cue of group.sort(order)) {
      if (last && cue.frame < last.end)
        warn('caption-overlap', 'Two captions overlap. Check their timing.', {
          ...cue,
          end: Math.min(last.end, cue.end),
        })
      if (!last || cue.end > last.end) last = cue
    }
  }
  if (picture)
    for (const gap of gaps(visuals, start, end)) {
      const length = gap.end - gap.frame
      warn(
        'picture-gap',
        'No video, image, shape or title for ' + length + (length === 1 ? ' frame.' : ' frames.'),
        gap,
      )
    }
  if (audio && !soundClips) warn('no-audio', 'No unmuted sound source in this range.')
  if (requireCaptions && !cues) warn('no-captions', 'No captions in the selected output.')
  for (const c of p.comments) {
    if (c.resolved || c.frame >= end || (c.end ?? c.frame) < start) continue
    threads++
    warn('open-thread', 'Open comment from ' + c.author, {
      severity: 'note',
      frame: Math.max(c.frame, start),
      end: Math.min(end, (c.end ?? c.frame) + 1),
      comment: c.id,
    })
  }
  if (requireApproval && p.status !== 'Approved') warn('approval', 'This cut has not been marked approved.')
  findings.sort((a, b) => a.frame - b.frame || a.code.localeCompare(b.code))
  const warnings = findings.filter((f) => f.severity === 'warning').length
  const next = offset + limit
  return {
    revision: p.revision,
    version: p.version,
    status: p.status,
    start,
    end,
    fps: p.fps,
    maxCps,
    counts: { soundClips, cues, threads, warnings, total: findings.length },
    findings: findings.slice(offset, next),
    nextOffset: next < findings.length ? next : undefined,
  }
}
