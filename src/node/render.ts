import { colorTags, graphicsColors, sourceColors } from './colors'
import { attachments, selectCaptionTrack } from './attachments'
import { videoTiming } from './sampling'
import { createCanvas, GlobalFonts, ImageData, loadImage } from '@napi-rs/canvas'
import { existsSync } from 'node:fs'
import { mkdir, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { audioPlan, normalizeMix, type AudioPlan } from './mix'
import { nativePlan } from './native'
import { overlayFrames } from './sparse'
import { setImmediate as nextTick } from 'node:timers/promises'
import { z } from 'zod'
import { id, clamp, frameNumber, invariant, uid, type Asset, type Clip, type Project } from '../core/model'
import { indexTimeline, localFrame, type Layer } from '../core/animation'
import { paint, type Context, type Surface } from '../core/paint'
import { completion, ffmpeg, fonts, inputOptions, launch, publishExclusive, quiet } from './platform'
import { verifyFiles } from './store'

export const exportFormats = ['mp4', 'webm', 'mov', 'gif', 'wav', 'mp3'] as const
export const RenderSchema = z.strictObject({
  engine: z.enum(['auto', 'canvas']).optional(),
  start: frameNumber.optional(),
  end: frameNumber.optional(),
  height: z.int().min(16).max(8192).optional(),
  format: z.enum(exportFormats).optional(),
  quality: z.enum(['draft', 'standard', 'high']).optional(),
  loudness: z.number().min(-36).max(-10).optional(),
  chapters: z.boolean().optional(),
  embedCaptions: z.boolean().optional(),
  captionTrack: id.optional(),
  captions: z.boolean().optional(),
  audio: z.boolean().optional(),
  hardware: z.enum(['cpu', 'nvenc', 'videotoolbox', 'qsv']).optional(),
})
export type RenderOptions = z.infer<typeof RenderSchema>
export type Progress = {
  phase?: 'mix' | 'measure' | 'render'
  frame: number
  frames: number
  fps: number
  percent: number
  elapsed: number
}
export function renderRange(p: Project, o: RenderOptions) {
  const start = o.start ?? 0,
    end = o.end ?? p.duration
  invariant(
    start < end && end <= p.duration,
    'Invalid export range. End must be after start and within the timeline.',
  )
  const height = Math.round((o.height ?? p.height) / 2) * 2
  const width = Math.max(2, Math.round((p.width * height) / p.height / 2) * 2)
  invariant(width <= 8192 && height <= 8192 && width * height <= 35389440, 'Resolution exceeds 8K')
  return { start, end, width, height }
}
let loaded = false
export function registerFonts() {
  if (loaded) return
  for (const w of [400, 500, 600, 700, 800]) {
    const path = join(fonts, 'inter-latin-' + w + '-normal.woff2')
    invariant(GlobalFonts.registerFromPath(path, 'Inter' + w), 'Missing Inter font ' + w)
  }
  loaded = true
}
function dec(n: number) {
  return String(Math.round(n * 1e8) / 1e8)
}
function mediaCanvas(width: number, height: number) {
  const canvas = createCanvas(width, height)
  return {
    canvas,
    ctx: canvas.getContext('2d'),
    surface: { image: canvas as unknown as CanvasImageSource, width, height },
  }
}
function videoReader(
  file: string,
  c: Clip,
  a: Asset,
  p: Project,
  frame: number,
  duration: number,
  scale: number,
  signal?: AbortSignal,
) {
  const factor = Math.min(
    1,
    scale *
      Math.max((c.width ?? p.width) / a.width!, (c.height ?? p.height) / a.height!) *
      Math.max(c.scale ?? 1, ...(c.keyframes?.scale ?? []).map((k) => k.value)),
  )
  const width = Math.max(2, Math.round(a.width! * factor))
  const height = Math.max(2, Math.round(a.height! * factor))
  const { surface, ctx } = mediaCanvas(width, height)
  const { input, filter: timing, time: offset } = videoTiming(c, frame, p.fps, file, a.videoDuration)
  const filter = timing + ',scale=' + width + ':' + height + ':flags=bicubic' + sourceColors(a)
  const child = launch(
    ffmpeg,
    [
      ...quiet,
      '-threads',
      '2',
      '-filter_threads',
      '2',
      ...input,
      ...inputOptions,
      '-i',
      file,
      '-map',
      '0:v:0',
      '-an',
      '-vf',
      filter,
      '-frames:v',
      String(duration),
      '-pix_fmt',
      'rgba',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const done = completion(child, 'Decode ' + a.name, signal)
  const iter = child.stdout![Symbol.asyncIterator]()
  const frameData = new ImageData(width, height)
  const pixels = Buffer.from(frameData.data.buffer, frameData.data.byteOffset, frameData.data.byteLength)
  let chunk: Buffer = Buffer.alloc(0)
  let hasFrame = false
  async function read() {
    let cursor = 0
    while (cursor < pixels.length) {
      if (!chunk.length) {
        const next = await iter.next()
        if (next.done) {
          await done
          if (hasFrame) return surface
          throw new Error('No video frame available in ' + a.name + ' at ' + dec(offset) + 's')
        }
        chunk = next.value
      }
      const used = chunk.copy(pixels, cursor)
      cursor += used
      chunk = chunk.subarray(used)
    }
    ctx.putImageData(frameData, 0, 0)
    hasFrame = true
    return surface
  }
  return {
    read,
    close() {
      if (child.exitCode === null) child.kill('SIGKILL')
    },
  }
}
export async function compositor(dir: string, p: Project, o: RenderOptions, signal?: AbortSignal) {
  registerFonts()
  const { width, height, start, end } = renderRange(p, o)
  const { canvas, ctx } = mediaCanvas(width, height)
  const index = indexTimeline(p)
  const assets = new Map(p.assets.map((a) => [a.id, a]))
  const images = new Map<string, Surface>()
  const readers = new Map<string, ReturnType<typeof videoReader>>()
  // Immutable layers are cached only for their visible span. In particular a
  // static title with a soft shadow should cost one blur, not one per frame.
  const prepared = new Map<string, { surface: Surface; layer: Layer }>()
  const baseLookup = (key: string, c: Clip) => (c.kind === 'video' ? videos.get(c.id) : images.get(key))
  const lookup = (key: string, c: Clip) => prepared.get(key)?.surface ?? baseLookup(key, c)
  const settings = {
    captions: o.captions,
    quality: o.quality === 'draft' ? ('low' as const) : ('medium' as const),
  }
  function optimized(layer: Layer, frame: number): Layer {
    const { clip: c, track } = layer
    if (
      track.hidden ||
      c.kind === 'audio' ||
      c.kind === 'video' ||
      c.kind === 'obscure' ||
      (c.blend && c.blend !== 'source-over') ||
      c.duration < 5
    )
      return layer
    const f = localFrame(c, frame)
    const transition = f < (c.fadeIn ?? 0) || f >= (c.animationLength ?? c.duration) - (c.fadeOut ?? 0)
    const graded =
      c.kind === 'image' &&
      ((c.brightness ?? 1) !== 1 || (c.saturation ?? 1) !== 1 || (c.contrast ?? 1) !== 1 || c.hue) &&
      !c.keyframes?.brightness &&
      !c.keyframes?.contrast &&
      !c.keyframes?.saturation &&
      !c.keyframes?.hue
    if (graded) {
      const key = 'grade@' + c.id
      const cached = prepared.get(key)
      if (cached) return cached.layer
      const image = images.get(c.assetId!)!
      if (image.width * image.height > 16000000) return layer
      const plate = mediaCanvas(image.width, image.height)
      const filters = [
        'brightness(' + (c.brightness ?? 1) + ')',
        'contrast(' + (c.contrast ?? 1) + ')',
        'saturate(' + (c.saturation ?? 1) + ')',
        'hue-rotate(' + (c.hue ?? 0) + 'deg)',
      ]
      const ctx = plate.ctx as unknown as Context
      ctx.filter = filters.join(' ')
      ctx.drawImage(image.image, 0, 0)
      const result = {
        ...layer,
        clip: { ...c, assetId: key, brightness: 1, saturation: 1, contrast: 1, hue: 0 },
      }
      prepared.set(key, { surface: plate.surface, layer: result })
      return result
    }
    if (
      transition ||
      (!c.shadow && !c.blur && c.kind !== 'image') ||
      Object.values(c.keyframes ?? {}).some((keys) => keys?.length)
    )
      return layer
    const key = 'plate@' + c.id
    const cached = prepared.get(key)
    if (cached) return cached.layer
    if (prepared.size >= Math.max(1, Math.floor(200000000 / (width * height * 4)))) return layer
    const plate = mediaCanvas(width, height)
    paint(
      plate.ctx as unknown as Context,
      { ...p, background: '#00000000' },
      frame,
      [layer],
      baseLookup,
      settings,
    )
    const result: Layer = {
      ...layer,
      clip: {
        id: c.id,
        kind: 'image',
        assetId: key,
        name: c.name,
        start: c.start,
        duration: c.duration,
        fit: 'stretch',
      },
    }
    prepared.set(key, { surface: plate.surface, layer: result })
    return result
  }
  const videos = new Map<string, Surface>()
  let previous = start - 1
  const close = () => {
    for (const v of readers.values()) v.close()
    readers.clear()
    videos.clear()
    prepared.clear()
  }
  const image = async (key: string) => {
    if (images.has(key)) return
    const asset = assets.get(key)!
    const path = join(dir, asset.kind === 'image' && asset.proxy ? asset.proxy : asset.file)
    const img = await loadImage(path)

    images.set(key, { image: img as unknown as CanvasImageSource, width: img.width, height: img.height })
  }
  const draw = async (frame: number) => {
    if (signal?.aborted) throw new Error('Cancelled')
    if (frame !== previous + 1) close()
    previous = frame
    const layers = index.at(frame)
    const active = new Set<string>()
    const present = new Set(layers.map((l) => l.clip.id))
    const needed = new Set(layers.flatMap((l) => [l.clip.assetId, l.clip.emblem]))
    for (const [key, entry] of prepared) if (!present.has(entry.layer.clip.id)) prepared.delete(key)
    for (const key of images.keys()) if (!needed.has(key)) images.delete(key)
    const pending: Promise<unknown>[] = []
    for (const { clip: c, track } of layers) {
      if (track.hidden && !(c.kind === 'caption' && o.captions)) continue
      if (c.kind === 'image') pending.push(image(c.assetId!))
      if (c.emblem) pending.push(image(c.emblem))
      if (c.kind === 'video') {
        active.add(c.id)
        let reader = readers.get(c.id)
        if (!reader) {
          const asset = assets.get(c.assetId!)!
          reader = videoReader(
            join(dir, asset.file),
            c,
            asset,
            p,
            frame,
            Math.min(c.start + c.duration, end) - frame,
            height / p.height,
            signal,
          )
          readers.set(c.id, reader)
        }
        pending.push(reader.read().then((s) => videos.set(c.id, s)))
      }
    }
    for (const [key, v] of readers)
      if (!active.has(key)) {
        v.close()
        readers.delete(key)
        videos.delete(key)
      }
    await Promise.all(pending)
    const visible = layers.map((l) => optimized(l, frame))
    paint(ctx as unknown as Context, p, frame, visible, lookup, settings)
    return canvas
  }
  return { close, draw, index, width, height }
}
export async function still(
  dir: string,
  p: Project,
  frame: number,
  o: RenderOptions = {},
  signal?: AbortSignal,
) {
  await verifyFiles(dir, p)
  const engine = await compositor(
    dir,
    selectCaptionTrack(p, o.captionTrack),
    { ...o, captions: o.captions ?? (o.captionTrack ? true : undefined), start: frame, end: frame + 1 },
    signal,
  )
  try {
    const canvas = await engine.draw(frame)
    return await canvas.encode('png')
  } finally {
    engine.close()
  }
}
function codecs(o: RenderOptions, withAudio: boolean) {
  const draft = o.quality === 'draft',
    best = o.quality === 'high'
  const crf = best ? '16' : draft ? '26' : '20'
  const mp4audio = withAudio ? ['-c:a', 'aac', '-b:a', best ? '256k' : '192k'] : []
  switch (o.format) {
    case 'wav':
      return ['-vn', '-c:a', 'pcm_s24le']
    case 'mp3':
      return ['-vn', '-c:a', 'libmp3lame', '-b:a', '192k']
    case 'webm':
      return [
        '-c:v',
        'libvpx-vp9',
        '-crf',
        best ? '22' : draft ? '36' : '29',
        '-b:v',
        '0',
        '-deadline',
        'realtime',
        '-cpu-used',
        best ? '2' : '5',
        '-row-mt',
        '1',
        '-pix_fmt',
        'yuv420p',
        ...(withAudio ? ['-c:a', 'libopus', '-b:a', '160k'] : []),
      ]
    case 'mov':
      return [
        '-c:v',
        'prores_ks',
        '-profile:v',
        '3',
        '-pix_fmt',
        'yuv422p10le',
        ...(withAudio ? ['-c:a', 'pcm_s24le'] : []),
      ]
    case 'gif':
      return [
        '-vf',
        'fps=15,split[a][b];[a]palettegen=stats_mode=single[p];[b][p]paletteuse=new=1:dither=bayer:bayer_scale=3',
        '-loop',
        '0',
      ]
    default: {
      const flags =
        o.hardware === 'nvenc'
          ? ['-c:v', 'h264_nvenc', '-preset', 'p4', '-cq', crf]
          : o.hardware === 'videotoolbox'
            ? ['-c:v', 'h264_videotoolbox', '-q:v', best ? '80' : '65']
            : o.hardware === 'qsv'
              ? ['-c:v', 'h264_qsv', '-global_quality', crf]
              : ['-c:v', 'libx264', '-preset', draft ? 'ultrafast' : best ? 'fast' : 'veryfast', '-crf', crf]
      return [...flags, '-pix_fmt', 'yuv420p', '-movflags', '+faststart', ...mp4audio]
    }
  }
}
export async function render(
  dir: string,
  p: Project,
  file: string,
  options: RenderOptions = {},
  progress?: (p: Progress) => void,
  signal?: AbortSignal,
) {
  const o = RenderSchema.parse(options)
  if (o.embedCaptions) {
    invariant(!o.captions, 'Choose switchable captions or burned-in captions, one at a time.')
    o.captions = false
  } else if (o.captionTrack && o.captions === undefined) o.captions = true
  p = selectCaptionTrack(p, o.captionTrack)
  const { width, height, start, end } = renderRange(p, o)
  const audioOnly = o.format === 'wav' || o.format === 'mp3'
  const path = resolve(file),
    temp = path + '.' + uid('render') + '.' + (o.format ?? 'mp4')
  invariant(!existsSync(path), 'Output already exists. Choose a different filename.')
  await verifyFiles(dir, p)
  await mkdir(dirname(path), { recursive: true })
  const layers = indexTimeline(p).layers
  registerFonts()
  const plates = temp + '.plates'
  const mix = temp + '.mix'
  const frames = end - start
  const began = performance.now()
  let lastUpdate = 0
  let preparing = false
  let phase: NonNullable<Progress['phase']> = 'render'
  const report = (frame: number, final = false, preparation?: number) => {
    const elapsed = (performance.now() - began) / 1000
    if (final || elapsed - lastUpdate > 0.25) {
      lastUpdate = elapsed
      const ratio = preparing
        ? preparation === undefined
          ? 0.2 + (0.8 * frame) / frames
          : 0.2 * preparation
        : frame / frames
      progress?.({
        phase,
        frame,
        frames,
        elapsed: +elapsed.toFixed(3),
        fps: +(frame / elapsed).toFixed(1),
        percent: final ? 100 : Math.min(99, Math.floor(ratio * 100)),
      })
    }
  }
  try {
    let native =
      o.engine === 'canvas' || audioOnly || o.format === 'gif'
        ? undefined
        : await nativePlan(dir, p, layers, { width, height, start, end }, plates, o.captions)
    // Leave headroom for quoted paths, codec options and the mix on Windows.
    if (native && process.platform === 'win32' && [...native.inputs, ...native.graph].join(' ').length > 15000)
      native = undefined
    const audioOffset = audioOnly ? 0 : (native?.count ?? 1)
    phase = 'mix'
    const audio: AudioPlan =
      o.format === 'gif' || o.audio === false
        ? { inputs: [], graph: [], hasAudio: false }
        : await audioPlan(dir, p, layers, start, end, audioOffset, mix, signal, (ratio) => {
            preparing = true
            report(0, false, ratio * (o.loudness === undefined ? 1 : 0.6))
          })
    if (audioOnly) invariant(audio.hasAudio, 'The selected range has no audible tracks')
    let loudness: Awaited<ReturnType<typeof normalizeMix>> | undefined
    if (o.loudness !== undefined) {
      phase = 'measure'
      const base = preparing ? 0.6 : 0
      preparing = true
      loudness = await normalizeMix(
        audio,
        audioOffset,
        o.loudness,
        Math.round((frames * 48000) / p.fps),
        signal,
        (ratio) => report(0, false, base + ratio * (1 - base)),
      )
    }
    phase = 'render'
    invariant(!signal?.aborted, 'Cancelled')
    const inputCount = audioOffset + audio.inputs.filter((arg) => arg === '-i').length
    const extra = await attachments(p, o, start, end, plates, inputCount)
    const overlay = native?.overlay
    const engine =
      audioOnly || (native && !overlay?.opaque.length) ? undefined : await compositor(dir, p, o, signal)
    const decorations = overlay ? await compositor(dir, overlay.project, o, signal) : undefined
    const input =
      native?.inputs ??
      (audioOnly
        ? []
        : [
            '-f',
            'rawvideo',
            '-pix_fmt',
            'rgba',
            '-video_size',
            width + 'x' + height,
            '-framerate',
            dec(p.fps),
            '-i',
            'pipe:0',
          ])
    const args = [
      ...quiet,
      '-progress',
      'pipe:1',
      '-filter_threads',
      '3',
      ...input,
      ...audio.inputs,
      ...extra.inputs,
      ...(native?.graph ?? (audioOnly ? [] : ['-map', '0:v:0'])),
      ...audio.graph,
      ...extra.maps,
      ...codecs(o, audio.hasAudio),
      ...(!audioOnly && o.format !== 'gif' ? [...(!native ? ['-vf', graphicsColors] : []), ...colorTags] : []),
      '-threads',
      '6',
      '-t',
      dec(frames / p.fps),
      temp,
    ]
    const child = launch(ffmpeg, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    child.stdout!.on('data', (chunk) => {
      if (!engine || overlay) {
        const match = chunk.toString().match(/out_time_us=(\d+)/)
        if (match) report(clamp(Math.round((Number(match[1]) * p.fps) / 1e6), 0, frames))
      }
    })
    const done = completion(child, 'Export', signal)
    const pipe = child.stdin!
    let pipeError: Error | undefined
    pipe.on('error', (e) => {
      pipeError = e
    })
    try {
      async function send(data: Uint8Array) {
        if (pipeError || pipe.destroyed) {
          await done
          throw pipeError ?? new Error('Encoder stopped early')
        }
        await new Promise<void>((resolve, reject) =>
          pipe.write(data, (error) => (error ? reject(error) : resolve())),
        )
      }
      if (overlay && decorations) {
        let priorFull = false
        for (const { frame, full } of overlayFrames(overlay)) {
          if (priorFull && !full) engine?.close()
          priorFull = full
          if (full) await send((await engine!.draw(frame)).data())
          else {
            const canvas = await decorations.draw(frame)
            // Canvas stores premultiplied alpha. FFmpeg expects straight RGBA.
            const data = canvas.getContext('2d').getImageData(0, 0, width, height).data
            await send(Buffer.from(data.buffer, data.byteOffset, data.byteLength))
          }
        }
      } else if (engine) {
        for (let f = start; f < end; f++) {
          if (signal?.aborted) throw new Error('Cancelled')
          const canvas = await engine.draw(f)
          await send(canvas.data())
          if (f % 16 === 0) await nextTick()
          report(f - start + 1)
        }
      }
      pipe.end()
      await done
      invariant(!signal?.aborted, 'Cancelled')
      // Publish without replacing another job that claimed this name mid-render.
      await publishExclusive(temp, path)
      await rm(temp, { force: true })
      report(frames, true)
      return {
        file: path,
        loudness,
        pipeline: audioOnly ? 'audio' : (native?.pipeline ?? 'canvas'),
        graphicsUpdates: overlay?.updates,
        bytes: (await stat(path)).size,
        width: audioOnly ? undefined : width,
        height: audioOnly ? undefined : height,
        frames,
        seconds: frames / p.fps,
        elapsed: (performance.now() - began) / 1000,
      }
    } catch (e) {
      if (child.exitCode === null) child.kill('SIGKILL')
      const encoderError = await done.then(
        () => null,
        (reason: Error) => reason,
      )
      await rm(temp, { force: true })
      if ((pipeError || (e instanceof Error && e.message.includes('EPIPE'))) && encoderError) throw encoderError
      throw e
    } finally {
      engine?.close()
      decorations?.close()
    }
  } finally {
    await Promise.all([rm(plates, { recursive: true, force: true }), rm(mix, { force: true })])
  }
}
