import { z } from 'zod'
import { cameraInset } from './camera'
import {
  type Project,
  type Asset,
  type Track,
  type Clip,
  uid,
  contentEnd,
  frameNumber,
  label,
  ScreenPoint,
} from './model'
export const sources = ['screen', 'camera', 'microphone', 'system'] as const
export type Source = (typeof sources)[number]
export const devices: Record<Source, string> = {
  screen: 'Screen',
  camera: 'Camera',
  microphone: 'Microphone',
  system: 'System audio',
}
export const captureCommands = ['start', 'pause', 'resume', 'stop', 'mark', 'status'] as const
export const CaptureMarkSchema = z.strictObject({
  name: label,
  seconds: z
    .number()
    .min(0)
    .max(7 * 86400),
  target: ScreenPoint.optional(),
})
export const CaptureMarks = z.array(CaptureMarkSchema).max(2000)
export type CaptureMark = z.infer<typeof CaptureMarkSchema>
export type Command = (typeof captureCommands)[number]
export const CaptureOptions = z.strictObject({
  name: label,
  position: z.union([frameNumber, z.enum(['append', 'library'])]),
  corner: z.enum(['top-left', 'top-right', 'bottom-left', 'bottom-right', 'full']).optional(),
  circle: z.boolean().optional(),
  marks: CaptureMarks.optional(),
})
export type CaptureOptions = z.infer<typeof CaptureOptions>
export const RecordingSchema = CaptureOptions.extend({
  combined: z.boolean().optional(),
  fps: z.number().min(1).max(120).optional(),
  elapsed: z
    .number()
    .min(0)
    .max(7 * 86400)
    .optional(),
  sources: z
    .array(z.strictObject({ source: z.enum(sources), container: z.enum(['webm', 'mp4', 'ogg']) }))
    .min(1)
    .max(4),
})
export type RecordingRequest = z.infer<typeof RecordingSchema>
export type CaptureState = 'idle' | 'armed' | 'countdown' | 'recording' | 'paused' | 'saving' | 'done' | 'error'
export type Take = Partial<Record<Source, Asset>>
export type ControlStatus = {
  state: CaptureState
  enabled: boolean
  sources: Source[]
  seconds: number
  project?: string
  result?: { version: number; revision: number; assetIds: string[]; clipIds: string[] }
  marks?: number
  lastMark?: CaptureMark
}
export function recordedTracks(p: Project, take: Take, options: CaptureOptions) {
  const hasFootage = p.tracks.some((t) => t.clips.length > 0)
  const start =
    options.position === 'append'
      ? hasFootage
        ? contentEnd(p)
        : 0
      : typeof options.position === 'number'
        ? options.position
        : 0
  const tracks: Track[] = []
  const assets: Asset[] = []
  let duration = hasFootage ? p.duration : 1
  // Encoders round their last packet differently. Align only near-identical takes.
  const lengths = Object.values(take).map((a) => a.duration!)
  const overlap = Math.min(...lengths)
  const shared = Math.max(...lengths) - overlap <= 0.25
  for (const source of ['camera', 'screen', 'microphone', 'system'] as Source[]) {
    const a = take[source]
    if (!a) continue
    assets.push(a)
    if (options.position === 'library') continue
    const length = Math.max(1, Math.floor((shared ? overlap : a.duration!) * p.fps + 0.001))
    const clip: Clip = {
      id: uid('take'),
      kind: a.kind,
      assetId: a.id,
      start,
      duration: length,
      name: a.name,
      fit: 'contain',
    }
    duration = Math.max(duration, start + length)
    const corner = options.corner ?? 'bottom-right'
    if (source === 'camera' && take.screen && corner !== 'full') {
      const circle = options.circle !== false
      const box = cameraInset(p.width, p.height, corner, circle)
      Object.assign(clip, {
        x: box.left + box.width / 2,
        y: box.top + box.height / 2,
        width: box.width,
        height: box.height,
        fit: 'cover',
        mask: circle ? 'ellipse' : 'rectangle',
        radius: 20,
        shadow: 15,
        stroke: '#ffffff',
        strokeWidth: 3,
      })
    }
    tracks.push({
      id: uid('track'),
      captureRole: source,
      kind: source === 'camera' ? 'overlay' : a.kind === 'video' ? 'video' : 'audio',
      name: devices[source],
      clips: [clip],
    })
  }
  const existing = p.tracks.filter(
    (t) => t.clips.length || hasFootage || !tracks.some((v) => v.kind === t.kind),
  )
  // Preserve the tracks, names and layer order of consecutive takes. A muted,
  // locked or intentionally repositioned layer is never silently repurposed.
  let assembled = hasFootage
    ? [...tracks, ...existing]
    : [
        ...existing.filter((t) => t.kind === 'titles'),
        ...tracks,
        ...existing.filter((t) => t.kind !== 'titles'),
      ]
  if (hasFootage && options.position === 'append') {
    const matching = tracks.map((t) =>
      existing.findIndex(
        (v) =>
          v.captureRole === t.captureRole &&
          v.kind === t.kind &&
          !v.hidden &&
          !v.locked &&
          !v.muted &&
          (v.volume ?? 1) === 1,
      ),
    )
    if (matching.every((index, i) => index >= 0 && (!i || index > matching[i - 1]))) {
      assembled = existing.slice()
      tracks.forEach((t, i) => {
        const index = matching[i],
          prior = existing[index]
        assembled[index] = { ...prior, clips: [...prior.clips, ...t.clips] }
      })
    }
  }
  const markers: Project['markers'] = [...p.markers]
  if (options.position !== 'library')
    for (const mark of options.marks ?? []) {
      markers.push({
        id: uid('chapter'),
        frame: Math.min(duration - 1, start + Math.round(mark.seconds * p.fps)),
        name: mark.name,
        color: '#ffc669',
        ...(mark.target && take.screen ? { target: { ...mark.target, assetId: take.screen.id } } : {}),
      })
    }
  return {
    markers,
    assets: [...p.assets, ...assets],
    tracks: assembled,
    duration: options.position === 'library' ? p.duration : duration,
  }
}
