import { createCanvas, type SKRSContext2D } from '@napi-rs/canvas'
import { z } from 'zod'
import { type Annotation, type Project, timecode, frameNumber, invariant } from '../core/model'
import { compositor } from './render'
import { verifyFiles } from './store'

export const SheetSchema = z.strictObject({
  mode: z.enum(['even', 'feedback', 'chapters', 'cuts']).optional(),
  frames: z.array(frameNumber).min(1).max(24).optional(),
  start: frameNumber.optional(),
  end: frameNumber.optional(),
  count: z.int().min(1).max(24).optional(),
  columns: z.int().min(1).max(6).optional(),
  width: z.int().min(160).max(800).optional(),
  captions: z.boolean().optional(),
  annotations: z.boolean().optional(),
})
type SheetOptions = z.infer<typeof SheetSchema>

function select(p: Project, o: SheetOptions) {
  const { mode = 'even', start = 0, end = p.duration, count = 9 } = o
  invariant(start < end && end <= p.duration, 'Choose a range within the cut.')
  if (o.frames) {
    invariant(
      o.frames.every((f) => f >= start && f < end),
      'A requested frame is outside this range.',
    )
    return { frames: o.frames, total: o.frames.length }
  }
  let values: number[]
  if (mode === 'feedback') values = p.comments.filter((c) => !c.resolved).map((c) => c.frame)
  else if (mode === 'chapters') values = p.markers.map((m) => m.frame)
  else if (mode === 'cuts')
    values = p.tracks.filter((t) => t.kind === 'video' && !t.hidden).flatMap((t) => t.clips.map((c) => c.start))
  else {
    const n = Math.min(count, end - start)
    values = Array.from({ length: n }, (_, i) => Math.floor(start + ((i + 0.5) * (end - start)) / n))
  }
  const available = [...new Set(values.filter((v) => v >= start && v < end))].sort((a, b) => a - b)
  invariant(available.length, 'No ' + mode + ' frames in this range.')
  return { frames: available.slice(0, count), total: available.length }
}

function drawInk(ctx: SKRSContext2D, ink: Annotation, width: number, height: number) {
  const pts = ink.points.map(([x, y]) => [x * width, y * height])
  const [[x, y]] = pts,
    [x2, y2] = pts.at(-1)!
  const size = Math.max(1.8, (ink.width ?? 0.005) * height)
  ctx.strokeStyle = ctx.fillStyle = ink.color
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.lineWidth = size
  ctx.beginPath()
  if (ink.type === 'pin') {
    ctx.arc(x, y, Math.max(4, height * 0.024), 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = '#fff'
  } else if (ink.type === 'rectangle') ctx.rect(x, y, x2 - x, y2 - y)
  else if (ink.type === 'arrow') {
    const angle = Math.atan2(y2 - y, x2 - x)
    ctx.moveTo(x, y)
    ctx.lineTo(x2, y2)
    for (const alpha of [angle - 0.55, angle + 0.55]) {
      ctx.moveTo(x2, y2)
      ctx.lineTo(x2 - Math.cos(alpha) * size * 6, y2 - Math.sin(alpha) * size * 6)
    }
  } else {
    ctx.moveTo(x, y)
    for (const [a, b] of pts) ctx.lineTo(a, b)
    if (pts.length === 1) ctx.arc(x, y, size / 2, 0, Math.PI * 2)
  }
  ctx.stroke()
}
export async function contactSheet(dir: string, p: Project, options: SheetOptions = {}, signal?: AbortSignal) {
  const o = SheetSchema.parse(options)
  const { frames, total } = select(p, o)
  await verifyFiles(dir, p)
  const columns = Math.min(o.columns ?? 3, frames.length),
    rows = Math.ceil(frames.length / columns)
  const tileWidth = o.width ?? 400
  const tileHeight = Math.min(
    Math.max(16, Math.round((tileWidth * p.height) / p.width)),
    Math.round(tileWidth * 1.5),
  )
  const gap = 10,
    label = 29
  const width = columns * (tileWidth + gap) + gap,
    height = rows * (tileHeight + gap + label) + gap
  invariant(
    width * height < 34_000_000 && height < 16384,
    'Choose fewer frames, more columns or a smaller tile width.',
  )
  const board = createCanvas(width, height)
  const ctx = board.getContext('2d')
  ctx.fillStyle = '#131419'
  ctx.fillRect(0, 0, width, height)
  const view = await compositor(
    dir,
    p,
    { height: tileHeight, captions: o.captions, quality: 'standard' },
    signal,
  )
  const metadata = []
  try {
    const scale = Math.min(tileWidth / view.width, tileHeight / view.height)
    const w = Math.round(view.width * scale),
      h = Math.round(view.height * scale)
    for (const [i, frame] of frames.entries()) {
      const left = gap + (i % columns) * (gap + tileWidth),
        top = gap + Math.floor(i / columns) * (tileHeight + label + gap)
      const x = left + (tileWidth - w) / 2,
        y = top + (tileHeight - h) / 2
      const canvas = await view.draw(frame)
      ctx.drawImage(canvas, x, y, w, h)
      const comments = p.comments.filter((c) => !c.resolved && c.frame === frame)
      const marker = p.markers.find((m) => m.frame === frame)
      ctx.save()
      ctx.translate(x, y)
      ctx.beginPath()
      ctx.rect(0, 0, w, h)
      ctx.clip()
      if (o.annotations ?? o.mode === 'feedback')
        for (const note of comments) for (const a of note.annotations ?? []) drawInk(ctx, a, w, h)
      ctx.restore()
      const base = top + tileHeight
      ctx.fillStyle = '#23242b'
      ctx.fillRect(left, base, tileWidth, label)
      const stamp = timecode(frame, p.fps)
      const lead = stamp + '   ·   ' + frame + 'f'
      ctx.font = '600 12px Inter600'
      ctx.textBaseline = 'middle'
      ctx.fillStyle = '#ff987b'
      ctx.fillText(lead, left + 10, base + label / 2, tileWidth - 20)
      const available = tileWidth - ctx.measureText(lead).width - 32
      const short = marker?.name ?? comments[0]?.author
      if (short && available > 65) {
        ctx.fillStyle = '#d7d9e1'
        ctx.textAlign = 'right'
        ctx.fillText(short, left + tileWidth - 10, base + label / 2, available)
        ctx.textAlign = 'left'
      }
      metadata.push({
        frame,
        timecode: stamp,
        chapter: marker?.name,
        comments: comments.map((c) => c.id),
        clips: view.index.at(frame).map((layer) => layer.clip.id),
      })
    }
    const png = await board.encode('png')
    return { png, info: { revision: p.revision, width, height, columns, rows, total, frames: metadata } }
  } finally {
    view.close()
  }
}
