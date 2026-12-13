import { sourceColors, yuvColors, colorTags } from './colors'
import { basename, extname, join } from 'node:path'
import { copyFile, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { AssetSchema, invariant, uid, type Asset } from '../core/model'
import { completion, ffmpeg, ffprobe, inputOptions, launch, quiet, run, publishExclusive } from './platform'

export const imageExt = ['.jpg', '.jpeg', '.png', '.bmp', '.webp', '.tif', '.tiff', '.avif']
export const videoExt = [
  '.m4v',
  '.mp4',
  '.webm',
  '.mov',
  '.avi',
  '.mkv',
  '.gif',
  '.mpg',
  '.mpeg',
  '.mts',
  '.m2ts',
  '.ts',
  '.flv',
  '.wmv',
  '.mxf',
]
export const audioExt = [
  '.mp3',
  '.mp2',
  '.m4a',
  '.wav',
  '.aac',
  '.opus',
  '.ogg',
  '.oga',
  '.flac',
  '.aiff',
  '.aif',
  '.weba',
  '.wma',
  '.caf',
]
type Stream = {
  codec_type: string
  codec_name: string
  color_range?: string
  color_space?: string
  width?: number
  height?: number
  disposition?: { attached_pic?: number }
  duration?: string
  avg_frame_rate?: string
  time_base?: string
  side_data_list?: { rotation?: number }[]
}
export type Probe = { streams: Stream[]; format: { duration?: string; format_name: string } }
export async function probe(file: string, signal?: AbortSignal): Promise<Probe> {
  const buffer = await run(
    ffprobe,
    ['-v', 'error', ...inputOptions, '-show_streams', '-show_format', '-of', 'json', file],
    signal,
  )
  return JSON.parse(buffer.toString())
}
function rate(expr = '', base = '') {
  const [num, den] = expr.split('/').map(Number)
  const [tick, clock] = base.split('/').map(Number)
  const fps = num / den
  // Variable-rate WebM files sometimes report the millisecond clock as
  // their nominal frame rate. Do not start a long proxy job for that.
  if (!Number.isFinite(fps) || fps <= 0 || (fps >= 500 && fps === clock / tick)) return undefined
  return fps
}
class MissingDuration extends Error {}
export async function inspectMedia(
  file: string,
  assetId: string,
  name: string,
  relative: string,
  signal?: AbortSignal,
) {
  const src = await probe(file, signal)
  const video = src.streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const audio = src.streams.find((s) => s.codec_type === 'audio')
  invariant(video || audio, 'No audio or video in ' + name)
  const ext = extname(name).toLowerCase()
  const still = video && imageExt.includes(ext)
  const duration = still ? undefined : Number(video?.duration || src.format.duration || audio?.duration || 0)
  if (!still && (!duration || !Number.isFinite(duration) || duration <= 0))
    throw new MissingDuration('Media has no readable duration.')
  const rotate = Math.abs(video?.side_data_list?.find((s) => s.rotation)?.rotation ?? 0) % 180 === 90
  if (video)
    invariant(
      video.width && video.height && video.width * video.height <= 100_000_000,
      'Media dimensions exceed the import limit',
    )
  const matrix = AssetSchema.shape.colorSpace.safeParse(video?.color_space).data
  const range = AssetSchema.shape.colorRange.safeParse(video?.color_range).data
  const asset: Asset = {
    ...(matrix && !still ? { colorSpace: matrix } : {}),
    ...(range && !still ? { colorRange: range } : {}),
    id: assetId,
    name: name.slice(0, 160),
    kind: still ? 'image' : video ? 'video' : 'audio',
    width: rotate ? video?.height : video?.width,
    height: rotate ? video?.width : video?.height,
    file: relative,
    duration,
    hasAudio: !!audio,
    fps: still ? undefined : rate(video?.avg_frame_rate, video?.time_base),
  }
  return { asset, video: video?.codec_name, audio: audio?.codec_name }
}
export async function peaks(path: string, duration: number, signal?: AbortSignal) {
  const sampleRate = 8000
  const result = new Float32Array(Math.max(64, Math.min(8192, Math.ceil(duration * 72))))
  const args = [
    ...quiet,
    ...inputOptions,
    '-i',
    path,
    '-vn',
    '-map',
    '0:a:0',
    '-ac',
    '1',
    '-ar',
    String(sampleRate),
    '-f',
    's16le',
    'pipe:1',
  ]
  const child = launch(ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  const done = completion(child, 'Audio waveform', signal)
  let offset = 0,
    odd = -1,
    peak = 0.0001
  const multiplier = result.length / (sampleRate * duration)
  child.stdout!.on('data', (chunk: Buffer) => {
    if (odd >= 0) chunk = Buffer.concat([Buffer.from([odd]), chunk])
    odd = chunk.length % 2 ? chunk[chunk.length - 1] : -1
    for (let i = 0; i + 1 < chunk.length; i += 2, offset++) {
      const index = Math.min(result.length - 1, Math.floor(offset * multiplier))
      const amplitude = Math.abs(chunk.readInt16LE(i))
      if (amplitude > result[index]) result[index] = amplitude
      if (amplitude > peak) peak = amplitude
    }
  })
  await done
  return Array.from(result, (v) => Math.round((v / peak) * 1000) / 1000)
}
const tileSize = (colors: string) =>
  'scale=144:80' + colors + ':force_original_aspect_ratio=increase,crop=144:80'
async function sampleStrip(
  path: string,
  output: string,
  duration: number,
  colors: string,
  signal?: AbortSignal,
) {
  const { createCanvas } = await import('@napi-rs/canvas')
  const canvas = createCanvas(144 * 12, 80),
    ctx = canvas.getContext('2d')
  const frame = ctx.createImageData(144, 80)
  let cursor = 0
  async function worker() {
    while (cursor < 12) {
      const index = cursor++
      const at = (index * duration) / 12
      const pixels = await run(
        ffmpeg,
        [
          ...quiet,
          '-ss',
          at.toFixed(6),
          '-threads',
          '2',
          ...inputOptions,
          '-i',
          path,
          '-an',
          '-filter_threads',
          '1',
          '-vf',
          tileSize(colors),
          '-frames:v',
          '1',
          '-f',
          'rawvideo',
          '-pix_fmt',
          'rgba',
          'pipe:1',
        ],
        signal,
      )
      if (pixels.length !== frame.data.length) throw new Error('Could not seek to thumbnail.')
      frame.data.set(pixels)
      ctx.putImageData(frame, index * 144, 0)
    }
  }
  const results = await Promise.allSettled([worker(), worker()])
  for (const result of results) if (result.status === 'rejected') throw result.reason
  await writeFile(output, await canvas.encode('jpeg', 84))
}
export async function filmstrip(
  path: string,
  output: string,
  duration: number,
  signal?: AbortSignal,
  asset?: Asset,
) {
  const colors = sourceColors(asset)
  // Avoid decoding an entire meeting just to show twelve thumbnails. A short
  // clip or a container without usable seeks is cheaper to read sequentially.
  if (duration >= 45) {
    try {
      await sampleStrip(path, output, duration, colors, signal)
      return
    } catch (error) {
      if (signal?.aborted) throw error
    }
  }
  const filter =
    'fps=12/' +
    Math.max(0.01, duration) +
    ':round=up,' +
    tileSize(colors) +
    ',format=rgb24,tile=12x1,scale=out_color_matrix=bt601:out_range=pc,format=yuvj420p'
  await run(
    ffmpeg,
    [
      ...quiet,
      '-y',
      '-threads',
      '2',
      ...inputOptions,
      '-i',
      path,
      '-an',
      '-vf',
      filter,
      '-frames:v',
      '1',
      '-q:v',
      '4',
      output,
    ],
    signal,
  )
}
const proxyScale =
  "scale='min(1920,iw)':'min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2"
export async function ingest(
  dir: string,
  file: string,
  name = basename(file),
  options: {
    proxy?: 'auto' | 'always' | 'never'
    signal?: AbortSignal
    assetId?: string
    staged?: boolean
    captureFps?: number
  } = {},
): Promise<Asset> {
  const ext = extname(name).toLowerCase(),
    signal = options.signal
  invariant([...imageExt, ...videoExt, ...audioExt].includes(ext), 'Unsupported extension ' + ext)
  invariant((await stat(file)).size > 0, 'Media is empty')
  await mkdir(join(dir, 'media'), { recursive: true })
  const key = options.assetId ?? uid('media')
  const relative = 'media/' + key + ext
  const full = join(dir, relative)
  const created: string[] = []
  try {
    // A finalised recording already lives on this volume. External files always
    // get their own copy so later source changes cannot alter a saved version.
    if (options.staged) await publishExclusive(file, full)
    else await copyFile(file, full, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    created.push(full)
    if (options.staged) await rm(file)
    const { asset, video, audio } = await inspectMedia(full, key, name, relative, signal).catch(
      async (error) => {
        if (!(error instanceof MissingDuration) || !['.webm', '.weba', '.mkv', '.mp4'].includes(ext))
          throw error
        const ready = full + '.indexed' + (ext === '.weba' ? '.webm' : ext)
        created.push(ready)
        await run(
          ffmpeg,
          [
            ...quiet,
            '-fflags',
            '+genpts',
            ...inputOptions,
            '-i',
            full,
            '-map',
            '0:v?',
            '-map',
            '0:a?',
            '-c',
            'copy',
            '-avoid_negative_ts',
            'make_zero',
            ready,
          ],
          signal,
        )
        await rename(ready, full)
        return inspectMedia(full, key, name, relative, signal)
      },
    )
    const isVideo = asset.kind === 'video'
    if (isVideo && options.captureFps && (!asset.fps || asset.fps > options.captureFps * 1.01))
      asset.fps = options.captureFps
    const needsVideo =
      isVideo &&
      (options.proxy === 'always' ||
        (options.proxy !== 'never' &&
          (!(
            (['.mp4', '.m4v'].includes(ext) && video === 'h264' && (!audio || audio === 'aac')) ||
            (ext === '.webm' && ['vp8', 'vp9'].includes(video ?? '') && (!audio || audio === 'opus'))
          ) ||
            (asset.width ?? 1) * (asset.height ?? 1) > 1920 * 1080 ||
            (asset.fps ?? 0) > 60)))
    const needsAudio =
      asset.kind === 'audio' &&
      !['.mp3', '.wav', '.m4a', '.mp4', '.ogg', '.flac', '.weba', '.webm'].includes(ext)
    const needsImage = asset.kind === 'image' && !['.jpg', '.jpeg', '.png', '.webp'].includes(ext)
    if (needsVideo || needsAudio || needsImage) {
      asset.proxy = 'media/' + key + '-preview.' + (needsVideo ? 'mp4' : needsAudio ? 'm4a' : 'png')
      const dest = join(dir, asset.proxy)
      created.push(dest)
      const colors = yuvColors(asset)
      const flags = needsVideo
        ? [
            '-vf',
            proxyScale + colors.scale + colors.tail + ',fps=' + Math.min(asset.fps ?? 30, 30),
            '-c:v',
            'libx264',
            ...colorTags,
            '-profile:v',
            'high',
            '-preset',
            'veryfast',
            '-crf',
            '21',
            '-pix_fmt',
            'yuv420p',
            '-g',
            '30',
            '-c:a',
            'aac',
            '-movflags',
            '+faststart',
          ]
        : needsAudio
          ? ['-vn', '-c:a', 'aac', '-b:a', '192k']
          : ['-frames:v', '1']
      await run(ffmpeg, [...quiet, ...inputOptions, '-i', full, ...flags, dest], signal)
    }
    if (isVideo) {
      asset.thumbnail = 'media/' + key + '-strip.jpg'
      const thumbnail = join(dir, asset.thumbnail)
      created.push(thumbnail)
      await filmstrip(
        asset.proxy ? join(dir, asset.proxy) : full,
        thumbnail,
        asset.duration!,
        signal,
        asset.proxy ? undefined : asset,
      )
    }
    if (asset.hasAudio && asset.duration) asset.peaks = await peaks(full, asset.duration, signal)
    return asset
  } catch (error) {
    await Promise.all(created.map((path) => rm(path, { force: true })))
    throw error
  }
}
