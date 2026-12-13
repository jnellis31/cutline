import { z } from 'zod'
import { findClip, invariant, type Project } from '../core/model'
import { mediaPath } from './store'
import { ffmpeg, launch, completion, quiet, inputOptions } from './platform'

export const AnalyzeOptions = z.strictObject({
  threshold: z.number().min(-90).max(-5).default(-42),
  minimum: z.number().min(0.1).max(120).default(0.65),
  padding: z.number().min(0).max(10).default(0.12),
})
export type Pause = { start: number; end: number }
export type AudioReport = {
  revision: number
  clip: string
  peakDb: number | null
  activeRmsDb: number | null
  suggestedVolume: number
  pauses: Pause[]
  options: z.infer<typeof AnalyzeOptions>
}
const db = (amplitude: number) => (amplitude > 0 ? Math.round(200 * Math.log10(amplitude)) / 10 : null)
// Stream signed, stereo samples. A 10 ms RMS window detects low-level sections
// without treating individual zero crossings in speech as pauses.
export async function analyzeAudio(
  dir: string,
  p: Project,
  id: string,
  raw: z.input<typeof AnalyzeOptions> = {},
  signal?: AbortSignal,
): Promise<AudioReport> {
  const options = AnalyzeOptions.parse(raw),
    { threshold, minimum, padding } = options
  const clip = findClip(p, id)?.clip
  invariant(clip && ['video', 'audio'].includes(clip.kind), 'Choose a video or audio clip')
  const asset = p.assets.find((a) => a.id === clip.assetId)
  invariant(asset && (asset.kind === 'audio' || asset.hasAudio), 'This clip has no audio stream')
  const source = await mediaPath(dir, asset.file)
  const rate = 16000,
    speed = clip.speed ?? 1,
    framesPerSample = p.fps / (speed * rate * 2)
  const windowSamples = (rate * 2) / 100,
    limit = 10 ** (threshold / 10)
  const args = [
    ...quiet,
    '-ss',
    String(clip.sourceStart ?? 0),
    '-t',
    String((clip.duration * speed) / p.fps),
    '-threads',
    '1',
    ...inputOptions,
    '-i',
    source,
    '-map',
    '0:a:0',
    '-vn',
    '-ac',
    '2',
    '-ar',
    String(rate),
    '-f',
    's16le',
    'pipe:1',
  ]
  const child = launch(ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  const done = completion(child, 'Analyze audio', signal)
  let total = 0,
    count = 0,
    squared = 0,
    peak = 0,
    signalCount = 0,
    signalPower = 0,
    quietStart = -1
  const pauses: Pause[] = []
  const finish = (at: number) => {
    if (quietStart < 0) return
    const start = clip.start + Math.ceil(quietStart * framesPerSample + padding * p.fps - 1e-7)
    const end = clip.start + Math.min(clip.duration, Math.floor(at * framesPerSample - padding * p.fps + 1e-7))
    if ((at - quietStart) * framesPerSample >= minimum * p.fps - 1e-7 && end > start)
      pauses.push({ start, end })
    quietStart = -1
  }
  function evaluate() {
    if (!count) return
    if (squared / count < limit) {
      if (quietStart < 0) quietStart = total - count
    } else {
      signalPower += squared
      signalCount += count
      finish(total - count)
    }
    count = 0
    squared = 0
  }
  let odd = -1
  try {
    for await (let chunk of child.stdout!) {
      if (odd !== -1) chunk = Buffer.concat([Buffer.from([odd]), chunk])
      odd = chunk.length % 2 ? chunk[chunk.length - 1] : -1
      for (let n = 0; n + 1 < chunk.length; n += 2) {
        const amplitude = chunk.readInt16LE(n) / 32768
        peak = Math.max(peak, Math.abs(amplitude))
        squared += amplitude * amplitude
        count++
        total++
        if (count === windowSamples) evaluate()
      }
    }
    await done
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL')
  }
  evaluate()
  finish(total)
  invariant(total > 0, 'The decoder returned no audio samples for this range')
  const rms = signalCount ? Math.sqrt(signalPower / signalCount) : 0
  // Mild speech leveling. This is active-signal RMS, not an integrated LUFS measurement.
  const suggestedVolume = rms ? Math.min(8, 10 ** (-18 / 20) / rms, 10 ** (-1 / 20) / peak) : 1
  return {
    revision: p.revision,
    clip: id,
    peakDb: db(peak),
    activeRmsDb: db(rms),
    suggestedVolume: Math.round(suggestedVolume * 1000) / 1000,
    pauses,
    options,
  }
}
