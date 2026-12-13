import { uid } from './primitives'
import { z } from 'zod'
export { uid, clamp, timecode } from './primitives'

export const id = z
  .string()
  .min(1)
  .max(96)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/)
export const label = z.string().trim().min(1).max(160)
export const frameNumber = z.int().min(0).max(50_000_000)
const positiveFrames = frameNumber.min(1)
const unit = z.number().min(0).max(1)
const coordinate = z.number().min(-100_000).max(100_000)
const size = z.number().min(1).max(32768)
export const color = z.string().regex(/^#([\da-f]{6}|[\da-f]{8})$/i)
const isoDate = z.iso.datetime()
export const mediaFile = z
  .string()
  .max(220)
  .regex(/^media\/[a-zA-Z0-9_-][a-zA-Z0-9 _.-]*\.[a-zA-Z0-9]{1,9}$/)
export const AssetSchema = z.strictObject({
  id,
  name: label,
  kind: z.enum(['video', 'audio', 'image']),
  file: mediaFile,
  width: z.int().positive().optional(),
  height: z.int().positive().optional(),
  duration: z.number().positive().optional(),
  fps: z.number().positive().optional(),
  // Browser display sharing can stop sending packets while the picture is
  // static. In that case duration includes the final hold, videoDuration
  // records the end of the encoded source.
  videoDuration: z.number().positive().optional(),
  colorRange: z.enum(['pc', 'tv']).optional(),
  colorSpace: z.enum(['bt709', 'bt470bg', 'smpte170m', 'bt2020nc']).optional(),
  hasAudio: z.boolean().optional(),
  proxy: mediaFile.optional(),
  thumbnail: mediaFile.optional(),
  peaks: z.array(unit).max(16384).optional(),
})
export type Asset = z.infer<typeof AssetSchema>
export const easingNames = ['linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out', 'spring', 'hold'] as const
export const EasingSchema = z.union([
  z.enum(easingNames),
  z.tuple([unit, z.number().min(-10).max(10), unit, z.number().min(-10).max(10)]),
])
export const KeySchema = z.strictObject({
  frame: frameNumber,
  value: coordinate,
  ease: EasingSchema.optional(),
})
export type Key = z.infer<typeof KeySchema>
export const animatedProps = [
  'x',
  'y',
  'width',
  'height',
  'scale',
  'rotation',
  'opacity',
  'blur',
  'brightness',
  'contrast',
  'saturation',
  'hue',
  'volume',
  'radius',
  'size',
  'spacing',
  'reveal',
  'shadow',
  'panX',
  'panY',
] as const
export type AnimProp = (typeof animatedProps)[number]
export const MotionSchema = z.partialRecord(z.enum(animatedProps), z.array(KeySchema).max(10000))
export const transitions = [
  'fade',
  'slide-up',
  'slide-down',
  'slide-left',
  'slide-right',
  'zoom',
  'pop',
  'wipe',
  'blur',
  'typewriter',
] as const
const transition = z.enum(transitions)
export const ClipSchema = z.strictObject({
  id,
  name: label,
  kind: z.enum(['video', 'image', 'audio', 'text', 'caption', 'shape', 'cursor', 'spotlight', 'obscure']),
  start: frameNumber,
  duration: positiveFrames,
  assetId: id.optional(),
  sourceStart: z.number().min(0).max(1e7).optional(),
  speed: z.number().min(0.125).max(8).optional(),
  muted: z.boolean().optional(),
  volume: z.number().min(0).max(8).optional(),
  audioFadeIn: frameNumber.optional(),
  audioFadeOut: frameNumber.optional(),
  // An edit can expose a subrange of a longer animation, without changing its timing.
  animationOffset: frameNumber.optional(),
  animationLength: positiveFrames.optional(),
  x: coordinate.optional(),
  y: coordinate.optional(),
  width: size.optional(),
  height: size.optional(),
  scale: z.number().min(0).max(100).optional(),
  rotation: coordinate.optional(),
  opacity: unit.optional(),
  flipX: z.boolean().optional(),
  flipY: z.boolean().optional(),
  fit: z.enum(['cover', 'contain', 'stretch']).optional(),
  panX: unit.optional(),
  panY: unit.optional(),
  crop: z.strictObject({ left: unit, right: unit, top: unit, bottom: unit }).optional(),
  mask: z.enum(['rectangle', 'ellipse']).optional(),
  radius: z.number().min(0).max(16384).optional(),
  blend: z
    .enum([
      'source-over',
      'multiply',
      'screen',
      'overlay',
      'darken',
      'lighten',
      'difference',
      'luminosity',
      'color-dodge',
    ])
    .optional(),
  blur: z.number().min(0).max(256).optional(),
  brightness: z.number().min(0).max(5).optional(),
  contrast: z.number().min(0).max(5).optional(),
  saturation: z.number().min(0).max(5).optional(),
  hue: coordinate.optional(),
  shadow: z.number().min(0).max(500).optional(),
  shadowColor: color.optional(),
  shadowY: coordinate.optional(),
  color: color.optional(),
  background: color.optional(),
  padding: z.number().min(0).max(1000).optional(),
  text: z.string().max(20000).optional(),
  font: z.enum(['Inter', 'serif', 'monospace', 'sans-serif']).optional(),
  weight: z.union([z.literal(400), z.literal(500), z.literal(600), z.literal(700), z.literal(800)]).optional(),
  size: size.max(2048).optional(),
  spacing: z.number().min(-100).max(500).optional(),
  lineHeight: z.number().min(0.5).max(5).optional(),
  align: z.enum(['left', 'center', 'right']).optional(),
  wrap: z.boolean().optional(),
  reveal: unit.optional(),
  emblem: id.optional(),
  emblemWidth: size.optional(),
  emblemGap: coordinate.optional(),
  shape: z.enum(['rectangle', 'ellipse', 'line', 'arrow', 'triangle', 'ring', 'star']).optional(),
  stroke: color.optional(),
  strokeWidth: z.number().min(0).max(2000).optional(),
  gradient: color.optional(),
  gradientAngle: coordinate.optional(),
  fadeIn: frameNumber.optional(),
  fadeOut: frameNumber.optional(),
  enter: transition.optional(),
  exit: transition.optional(),
  keyframes: MotionSchema.optional(),
})
export type Clip = z.infer<typeof ClipSchema>
export const TrackSchema = z.strictObject({
  id,
  name: label,
  kind: z.enum(['video', 'titles', 'audio', 'music', 'overlay', 'captions']),
  captureRole: z.enum(['camera', 'screen', 'microphone', 'system']).optional(),
  hidden: z.boolean().optional(),
  muted: z.boolean().optional(),
  locked: z.boolean().optional(),
  volume: z.number().min(0).max(8).optional(),
  clips: z.array(ClipSchema).max(50000),
})
export type Track = z.infer<typeof TrackSchema>
export const ScreenPoint = z.strictObject({ x: unit, y: unit })
export type ScreenPoint = z.infer<typeof ScreenPoint>
export const MarkerSchema = z.strictObject({
  id,
  frame: frameNumber,
  name: label,
  color: color.optional(),
  target: ScreenPoint.extend({ assetId: id.optional() }).nullable().optional(),
})
export type Marker = z.infer<typeof MarkerSchema>
export const AnnotationSchema = z.strictObject({
  color,
  points: z
    .array(z.tuple([unit, unit]))
    .min(1)
    .max(4096),
  type: z.enum(['pen', 'arrow', 'rectangle', 'pin']),
  width: unit.optional(),
})
export type Annotation = z.infer<typeof AnnotationSchema>
export const ReplySchema = z.strictObject({
  id,
  author: label,
  body: z.string().trim().min(1).max(20000),
  createdAt: isoDate,
})
export const CommentSchema = ReplySchema.extend({
  frame: frameNumber,
  end: frameNumber.optional(),
  version: z.int().positive(),
  annotations: z.array(AnnotationSchema).max(64).optional(),
  resolved: z.boolean(),
  replies: z.array(ReplySchema).max(2000),
  reactions: z.array(label).max(2000).optional(),
})
export type Comment = z.infer<typeof CommentSchema>
export type Reply = z.infer<typeof ReplySchema>
export const statusOptions = ['In review', 'Changes requested', 'Approved'] as const
export const TimelineSchema = z.strictObject({
  name: label,
  width: z.int().min(16).max(8192).multipleOf(2),
  height: z.int().min(16).max(8192).multipleOf(2),
  fps: z.number().min(1).max(120),
  duration: positiveFrames,
  background: color,
  poster: frameNumber.optional(),
  assets: z.array(AssetSchema).max(10000),
  tracks: z.array(TrackSchema).max(256),
  markers: z.array(MarkerSchema).max(10000),
})
export type Timeline = z.infer<typeof TimelineSchema>
export const ProjectSchema = TimelineSchema.extend({
  schemaVersion: z.literal(1),
  id,
  revision: z.int().nonnegative(),
  version: z.int().positive(),
  updatedAt: isoDate,
  versionAt: isoDate,
  versionNote: label,
  versionAuthor: label,
  status: z.enum(statusOptions),
  comments: z.array(CommentSchema).max(50000),
})
export type Project = z.infer<typeof ProjectSchema>
export type Version = {
  version: number
  versionNote: string
  versionAuthor: string
  versionAt: string
  duration: number
  fps: number
}
export function newProject(name: string, options: Partial<Timeline> = {}, projectId = uid('film')): Project {
  const time = new Date().toISOString()
  return validate({
    schemaVersion: 1,
    id: projectId,
    revision: 0,
    version: 1,
    updatedAt: time,
    versionAt: time,
    versionNote: 'Initial cut',
    versionAuthor: 'Editor',
    status: 'In review',
    comments: [],
    name,
    width: 1920,
    height: 1080,
    fps: 30,
    duration: 300,
    background: '#101116',
    assets: [],
    markers: [],
    tracks: [
      { id: 'titles', kind: 'titles', name: 'Titles', clips: [] },
      { id: 'video', kind: 'video', name: 'Video', clips: [] },
      { id: 'voice', kind: 'audio', name: 'Voiceover', clips: [] },
      { id: 'music', kind: 'music', name: 'Music', clips: [] },
    ],
    ...options,
  })
}
export function timelineOf(p: Project): Timeline {
  const { name, width, height, fps, duration, background, poster, assets, tracks, markers } = p
  return { name, width, height, fps, duration, background, poster, assets, tracks, markers }
}
export function versionOf(p: Version): Version {
  const { version, versionAt, versionNote, versionAuthor, duration, fps } = p
  return { version, versionAt, versionNote, versionAuthor, duration, fps }
}
export function invariant(test: unknown, message: string): asserts test {
  if (!test) throw new Error(message)
}
export function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input)
  if (!result.success)
    throw new Error(
      result.error.issues
        .slice(0, 8)
        .map((i) => i.path.join('.') + ' ' + i.message)
        .join('\n'),
    )
  return result.data
}
export function validate(input: unknown): Project {
  const p = parse(ProjectSchema, input)
  const ids = new Set<string>()
  const claim = (value: string) => {
    invariant(!ids.has(value), 'Duplicate identifier ' + value)
    ids.add(value)
  }
  invariant(p.width * p.height <= 35_389_440, 'Canvas exceeds 8K')
  invariant((p.poster ?? 0) < p.duration, 'Poster is outside the timeline')
  const assets = new Map(p.assets.map((a) => [a.id, a]))
  for (const asset of p.assets) {
    claim(asset.id)
    if (asset.kind !== 'image') invariant(asset.duration, 'Missing duration for ' + asset.name)
    if (asset.videoDuration !== undefined)
      invariant(
        asset.kind === 'video' &&
          !asset.hasAudio &&
          asset.duration &&
          asset.videoDuration <= asset.duration &&
          asset.duration - asset.videoDuration <= 3.001,
        'Invalid final screen hold.',
      )
    if (asset.kind !== 'audio') invariant(asset.width && asset.height, 'Missing dimensions for ' + asset.name)
  }
  for (const track of p.tracks) {
    claim(track.id)
    for (const c of track.clips) {
      claim(c.id)
      invariant(c.start + c.duration <= p.duration, c.id + ' ends after the timeline')
      if (c.kind === 'text' || c.kind === 'caption') invariant(c.text !== undefined, c.id + ' needs text')
      if (['image', 'video', 'audio'].includes(c.kind)) {
        const a = assets.get(c.assetId ?? '')
        invariant(
          a && (c.kind === a.kind || (c.kind === 'audio' && a.hasAudio)),
          c.id + ' needs a matching media asset',
        )
        if (a.duration) {
          const end = (c.sourceStart ?? 0) + (c.duration / p.fps) * (c.speed ?? 1)
          invariant(end <= a.duration + (c.speed ?? 1) / p.fps + 0.002, c.id + ' extends past the source media')
        }
      }
      if (c.emblem) invariant(assets.get(c.emblem)?.kind === 'image', c.id + ' emblem must be an image')
      if (c.crop)
        invariant(c.crop.left + c.crop.right < 1 && c.crop.top + c.crop.bottom < 1, c.id + ' has an empty crop')
      for (const [key, keys] of Object.entries(c.keyframes ?? {})) {
        let last = -1
        for (const k of keys ?? []) {
          invariant(k.frame > last, c.id + ' ' + key + ' keyframes must be unique and in ascending order')
          last = k.frame
        }
      }
    }
  }
  for (const m of p.markers) {
    claim(m.id)
    invariant(m.frame < p.duration, 'Marker is outside the timeline')
  }
  for (const c of p.comments) {
    claim(c.id)
    invariant(c.end === undefined || c.end >= c.frame, 'A comment range ends before it starts')
    for (const r of c.replies) claim(r.id)
  }
  return p
}
export function findClip(p: Timeline, clipId: string) {
  for (const track of p.tracks) {
    const clip = track.clips.find((c) => c.id === clipId)
    if (clip) return { track, clip }
  }
}
export function atFrame(value: string, fps: number) {
  if (/^\d+f$/.test(value)) return parseInt(value)
  const parts = value.split(':').map(Number)
  invariant(
    parts.length <= 4 && parts.every((n) => Number.isFinite(n) && n >= 0),
    'Expected seconds, hh:mm:ss:ff, or 123f',
  )
  if (parts.length === 4) {
    const frames = parts.pop()!
    return Math.round(parts.reduce((t, n) => 60 * t + n, 0) * Math.round(fps) + frames)
  }
  return Math.round(parts.reduce((t, n) => 60 * t + n, 0) * fps)
}
export function contentEnd(t: Timeline) {
  return t.tracks.reduce(
    (end, track) => track.clips.reduce((n, c) => Math.max(n, c.start + c.duration), end),
    1,
  )
}
