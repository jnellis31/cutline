import { createInterface } from 'node:readline'
import { basename, join, resolve } from 'node:path'
import { lstat, readdir } from 'node:fs/promises'
import { z } from 'zod'
import { invariant } from '../core/model'
import { completion, inputOptions, launch, ffmpeg } from './platform'
import { probe } from './media'

const mediaName = /^[^./\\:\x00-\x1f][^/\\:\x00-\x1f]{0,244}\.(?:mp4|mov|webm|wav|mp3|gif)$/i
const outputName = (name: string) =>
  mediaName.test(name) || /^[^./\\:\x00-\x1f][^/\\:\x00-\x1f]{0,244}\.(?:srt|vtt|png|html)$/i.test(name)
export async function exportFile(dir: string, name: string, forScan = true) {
  invariant(forScan ? mediaName.test(name) : outputName(name), 'Choose a rendered file in this project.')
  const root = join(dir, 'exports')
  invariant((await lstat(root)).isDirectory(), 'Exports must be a normal directory.')
  const file = join(root, name)
  invariant((await lstat(file)).isFile(), 'Export is not an ordinary file.')
  return file
}
export async function recentExports(dir: string) {
  const root = join(dir, 'exports')
  const info = await lstat(root).catch(() => null)
  if (!info?.isDirectory()) return []
  const names = (await readdir(root, { withFileTypes: true })).filter((f) => f.isFile() && outputName(f.name))
  const results = []
  for (let i = 0; i < names.length; i += 32) {
    const data = await Promise.all(
      names.slice(i, i + 32).map(async ({ name }) => {
        const entry = await lstat(join(root, name)).catch(() => null)
        if (entry?.isFile())
          return { name, bytes: entry.size, at: entry.mtime.toISOString(), media: mediaName.test(name) }
      }),
    )
    for (const file of data) if (file) results.push(file)
  }
  return results.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50)
}
export type ExportFile = Awaited<ReturnType<typeof recentExports>>[number]

const interval = z.number().min(0).max(86400)
export const AuditSchema = z.strictObject({
  black: interval.optional(),
  silence: interval.optional(),
  freeze: interval.optional(),
  loudness: z.number().min(-36).max(-10).optional(),
  frames: z.int().min(1).max(50_000_000).optional(),
  requireAudio: z.boolean().optional(),
  requireCaptions: z.boolean().optional(),
})
type AuditOptions = z.infer<typeof AuditSchema>
type Alert = {
  kind: 'black' | 'silence' | 'freeze' | 'peak' | 'loudness' | 'frames' | 'audio' | 'captions'
  start?: number
  end?: number
  message: string
}
export type Audit = Awaited<ReturnType<typeof audit>>

// Check one encoded file, including the bytes that a recipient will decode.
// A small luma image is sufficient for black/idle detection. Leave audio intact
// for the EBU measurement. Static slides are normal, so freeze checks are opt-in.
export async function audit(path: string, input: AuditOptions = {}, signal?: AbortSignal) {
  const {
    black = 0.3,
    silence = 4,
    freeze = 0,
    frames,
    loudness,
    requireAudio,
    requireCaptions,
  } = AuditSchema.parse(input)
  const file = resolve(path)
  const { streams, format } = await probe(file, signal)
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const audio = streams.find((s) => s.codec_type === 'audio')
  const subtitles = streams.filter((s) => s.codec_type === 'subtitle').map((s) => s.codec_name)
  invariant(video || audio, 'Expected video or audio to check.')
  const filters: string[] = [],
    args: string[] = []
  if (video) {
    const fx = ['scale=320:-2:flags=fast_bilinear', 'format=yuv420p']
    if (black) fx.push('blackdetect=d=' + black + ':pic_th=0.98:pix_th=0.06')
    if (freeze) fx.push('freezedetect=n=-54dB:d=' + freeze)
    filters.push('[0:V:0]' + fx.join(',') + '[picture]')
    args.push('-map', '[picture]', '-fps_mode', 'passthrough')
  }
  if (audio) {
    const fx = []
    if (silence) fx.push('silencedetect=n=-50dB:d=' + silence)
    fx.push('ebur128=peak=true:framelog=verbose')
    filters.push('[0:a:0]' + fx.join(',') + '[mix]')
    args.push('-map', '[mix]')
  }
  const child = launch(
    ffmpeg,
    [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'info',
      '-xerror',
      '-nostats',
      ...inputOptions,
      '-i',
      file,
      '-filter_complex',
      filters.join(';'),
      ...args,
      '-progress',
      'pipe:1',
      '-f',
      'null',
      '-',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const done = completion(child, 'Export inspection', signal)
  const alerts: Alert[] = []
  let count = 0
  function add(issue: Alert) {
    count++
    if (alerts.length < 100) alerts.push(issue)
  }
  function intervalAlert(kind: 'black' | 'silence' | 'freeze', start: number | undefined, end: number) {
    if (start === undefined || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) return
    const subject = { black: 'Nearly black picture', silence: 'Quiet audio', freeze: 'Still picture' }[kind]
    add({ kind, start, end, message: subject + ' for ' + (end - start).toFixed(2) + ' s.' })
  }
  let decoded = 0,
    micros = 0,
    integrated: number | undefined,
    truePeak: number | undefined,
    range: number | undefined
  let freezeStart: number | undefined,
    silenceStart: number | undefined,
    summary = false
  const output = createInterface({ input: child.stdout!, crlfDelay: Infinity })
  const diagnostics = createInterface({ input: child.stderr!, crlfDelay: Infinity })
  output.on('line', (line) => {
    if (line.startsWith('frame=')) decoded = Number(line.slice(6))
    if (line.startsWith('out_time_us=')) micros = Number(line.slice(12)) || micros
  })
  diagnostics.on('line', (line) => {
    if (line.startsWith('[Parsed_ebur128_') && line.endsWith('Summary:')) summary = true
    if (summary) {
      const value = Number(line.trim().split(/\s+/)[1])
      if (Number.isFinite(value)) {
        if (/^\s*I:/.test(line)) integrated = value
        if (/^\s*Peak:/.test(line)) truePeak = value
        if (/^\s*LRA:/.test(line)) range = value
      }
    }
    if (line.startsWith('[Parsed_blackdetect_')) {
      const m = /black_start:\s*([\d.e+-]+)\s+black_end:\s*([\d.e+-]+)/.exec(line)
      if (m) intervalAlert('black', Number(m[1]), Number(m[2]))
    }
    if (line.startsWith('[Parsed_freezedetect_')) {
      const m = /freeze_(start|end):\s*([\d.e+-]+)/.exec(line)
      if (m?.[1] === 'start') freezeStart = Number(m[2])
      if (m?.[1] === 'end') {
        intervalAlert('freeze', freezeStart, Number(m[2]))
        freezeStart = undefined
      }
    }
    if (line.startsWith('[Parsed_silencedetect_')) {
      const m = /silence_(start|end):\s*([\d.e+-]+)/.exec(line)
      if (m?.[1] === 'start') silenceStart = Number(m[2])
      if (m?.[1] === 'end') {
        intervalAlert('silence', silenceStart, Number(m[2]))
        silenceStart = undefined
      }
    }
  })
  await done
  const seconds = micros / 1e6 || Number(format.duration) || 0
  if (video) invariant(decoded > 0, 'No video frames could be decoded.')
  intervalAlert('freeze', freezeStart, Number(video?.duration) || seconds)
  intervalAlert('silence', silenceStart, Number(audio?.duration) || seconds)
  if (frames !== undefined && frames !== decoded)
    add({ kind: 'frames', message: 'Expected ' + frames + ' frames and decoded ' + decoded + '.' })
  if (!audio && (requireAudio || loudness !== undefined))
    add({ kind: 'audio', message: 'No audio stream in the file.' })
  if (!subtitles.length && requireCaptions)
    add({ kind: 'captions', message: 'No switchable subtitle stream in the file.' })
  if (truePeak !== undefined && truePeak >= 0)
    add({ kind: 'peak', message: 'True peak reaches ' + truePeak.toFixed(1) + ' dBTP. Check for clipping.' })
  if (audio && loudness !== undefined && (integrated === undefined || Math.abs(loudness - integrated) > 1))
    add({ kind: 'loudness', message: 'Mix is outside the ±1 LU tolerance for ' + loudness + ' LUFS.' })
  return {
    name: basename(file),
    seconds,
    video: video
      ? { codec: video.codec_name, width: video.width, height: video.height, frames: decoded }
      : undefined,
    audio: audio
      ? { codec: audio.codec_name, integratedLUFS: integrated, truePeakDBTP: truePeak, rangeLU: range }
      : undefined,
    subtitles,
    count,
    alerts: alerts.sort((a, b) => (a.start ?? 0) - (b.start ?? 0)),
  }
}
