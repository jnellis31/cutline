import { open, type FileHandle } from 'node:fs/promises'
import { endianness } from 'node:os'
import { join } from 'node:path'
import { gain, ease, localFrame, sourceTime, type Layer } from '../core/animation'
import { type Clip, type Project, type Track, invariant } from '../core/model'
import { completion, ffmpeg, inputOptions, launch, quiet } from './platform'

const rate = 48000,
  channels = 2,
  bytes = channels * 4
const floatFormat = endianness() === 'LE' ? 'f32le' : 'f32be'
const dec = (v: number) => String(Math.round(v * 1e8) / 1e8)
function speedFilter(speed: number) {
  const filters = []
  while (speed < 0.5) {
    filters.push('atempo=0.5')
    speed *= 2
  }
  while (speed > 2) {
    filters.push('atempo=2')
    speed /= 2
  }
  if (speed !== 1) filters.push('atempo=' + dec(speed))
  return filters
}
function volumeFilter(c: Clip, track: Track, offset: number, fps: number) {
  const volume = track.volume ?? 1
  const keys = c.keyframes?.volume
  const parts = []
  if (keys?.length) {
    // Sample non-linear curves into short affine pieces. Volume is evaluated every 10 ms.
    const entries = [keys[0]]
    for (let i = 0; i < keys.length - 1; i++) {
      const a = keys[i],
        b = keys[i + 1]
      const steps = a.ease && a.ease !== 'linear' && a.ease !== 'hold' ? Math.min(12, b.frame - a.frame) : 1
      for (let s = 1; s < steps; s++)
        entries.push({
          value: a.value + (b.value - a.value) * ease(s / steps, a.ease),
          frame: a.frame + ((b.frame - a.frame) * s) / steps,
        })
      entries.push(b)
    }

    let expr = dec(entries[0].value)
    for (let i = 1; i < entries.length; i++) {
      const a = entries[i - 1],
        b = entries[i],
        v = dec(b.value - a.value)
      const portion =
        a.ease === 'hold'
          ? 'gte(t,' + dec((b.frame - offset) / fps) + ')'
          : 'clip((t-(' + dec((a.frame - offset) / fps) + '))/' + dec((b.frame - a.frame) / fps) + ',0,1)'
      expr += '+(' + v + ')*' + portion
    }
    parts.push('clip((' + expr + '),0,8)*' + dec(volume))
  } else parts.push(dec((c.volume ?? 1) * volume))
  const fadeIn = c.audioFadeIn ?? (c.kind === 'audio' ? c.fadeIn : 0)
  const fadeOut = c.audioFadeOut ?? (c.kind === 'audio' ? c.fadeOut : 0)
  if (fadeIn) parts.push('clip((t+' + dec(offset / fps) + ')/' + dec(fadeIn / fps) + ',0,1)')
  if (fadeOut)
    parts.push(
      'clip((' +
        dec(((c.animationLength ?? c.duration) - offset) / fps) +
        '-t)/' +
        dec(fadeOut / fps) +
        ',0,1)',
    )
  return "volume='" + parts.join('*') + "':eval=frame"
}

export type AudioPlan = { inputs: string[]; graph: string[]; hasAudio: boolean }
type Source = {
  clip: Clip
  track: Track
  first: number
  delay: number
  length: number
  input: string[]
  filters: string[]
}
const limiter = 'alimiter=limit=0.97:level=false:latency=true,aformat=sample_rates=48000'

function sourcesFor(dir: string, p: Project, layers: Layer[], start: number, end: number) {
  const assets = new Map(p.assets.map((a) => [a.id, a]))
  const sources: Source[] = []
  for (const { track, clip: c } of layers) {
    if (
      track.muted ||
      c.muted ||
      c.start >= end ||
      c.start + c.duration <= start ||
      !['audio', 'video'].includes(c.kind)
    )
      continue
    const asset = assets.get(c.assetId!)
    if (!asset || (c.kind === 'video' && !asset.hasAudio)) continue
    const first = Math.max(start, c.start),
      last = Math.min(end, c.start + c.duration)
    const seconds = (last - first) / p.fps,
      delay = Math.round(((first - start) * rate) / p.fps)
    // Round adjacent boundaries together to avoid single-sample holes in fractional-rate projects.
    const length = Math.round(((last - start) * rate) / p.fps) - delay
    const speed = c.speed ?? 1
    const input = [
      '-ss',
      dec(sourceTime(c, first, p.fps)),
      '-t',
      dec(seconds * speed),
      '-threads',
      '1',
      ...inputOptions,
      '-i',
      join(dir, asset.file),
    ]
    const filters = [
      'asetpts=PTS-STARTPTS',
      'aformat=sample_rates=48000:channel_layouts=stereo',
      ...speedFilter(speed),
      'apad',
      'atrim=end_sample=' + length,
    ]
    sources.push({ clip: c, track, first, delay, length, input, filters })
  }
  return sources
}
function direct(sources: Source[], fps: number, inputIndex: number, samples: number): AudioPlan | undefined {
  // Avoid thousands of open demuxers, per-input delay buffers or a platform command-line limit.
  if (sources.length > 16 || sources.reduce((n, s) => n + s.delay, 0) > rate * 900) return
  const inputs: string[] = [],
    filters: string[] = [],
    outputs: string[] = []
  for (const s of sources) {
    if ((s.clip.keyframes?.volume?.length ?? 0) > 32) return
    const volume = volumeFilter(s.clip, s.track, localFrame(s.clip, s.first), fps)
    if (volume.length > 3000) return
    const idx = inputIndex + outputs.length
    inputs.push(...s.input)
    const nodes = [...s.filters, 'asetnsamples=n=480:p=0', volume, 'adelay=' + s.delay + 'S:all=1']
    const name = '[out' + idx + ']'
    filters.push('[' + idx + ':a:0]' + nodes.join(',') + name)
    outputs.push(name)
  }
  const mix =
    outputs.join('') +
    'amix=inputs=' +
    outputs.length +
    ':duration=longest:normalize=0,' +
    limiter +
    ',apad,atrim=end_sample=' +
    samples +
    '[mix]'
  const graph = [
    '-filter_complex_threads',
    '2',
    '-filter_complex',
    [...filters, mix].join(';'),
    '-map',
    '[mix]',
  ]
  if ([...graph, ...inputs].join(' ').length > 12000) return
  return { inputs, graph, hasAudio: true }
}

type AudioRun = {
  windows: { source: Source; from: number }[]
  delay: number
  length: number
  span: number
}
// If pauses have been cut out of a continuous recording, retain the decoder,
// discard only unused PCM samples and keep each clip's gain and fades.
function audioRuns(sources: Source[], fps: number) {
  const runs: AudioRun[] = []
  for (const s of sources) {
    const prev = runs.at(-1)
    const first = prev?.windows[0].source
    if (
      prev &&
      first &&
      first.track === s.track &&
      first.clip.assetId === s.clip.assetId &&
      prev.delay + prev.length === s.delay &&
      (first.clip.speed ?? 1) === 1 &&
      (s.clip.speed ?? 1) === 1
    ) {
      const from = Math.round(
        (sourceTime(s.clip, s.first, fps) - sourceTime(first.clip, first.first, fps)) * rate,
      )
      if (from >= prev.span && from - prev.span <= 15 * rate) {
        prev.windows.push({ source: s, from })
        prev.span = from + s.length
        prev.length += s.length
        continue
      }
    }
    runs.push({ windows: [{ source: s, from: 0 }], delay: s.delay, length: s.length, span: s.length })
  }
  return runs.sort((a, b) => a.delay - b.delay)
}

// The large-project path uses sparse, interleaved 32-bit float audio. Each source is
// decoded once, in chunks. Peak JS memory is independent of the recording length.
async function mixRun(
  file: FileHandle,
  run: AudioRun,
  fps: number,
  signal: AbortSignal | undefined,
  progress: (samples: number) => void,
) {
  let s = run.windows[0].source
  const options = [...s.input],
    filters = [...s.filters]
  if (run.windows.length > 1) {
    options[options.indexOf('-t') + 1] = dec(run.span / rate)
    filters[filters.length - 1] = 'atrim=end_sample=' + run.span
  }
  const args = [
    ...quiet,
    '-filter_threads',
    '1',
    ...options,
    '-vn',
    '-map',
    '0:a:0',
    '-af',
    filters.join(','),
    '-ar',
    String(rate),
    '-ac',
    '2',
    '-f',
    floatFormat,
    'pipe:1',
  ]
  const child = launch(ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  const done = completion(child, 'Mix ' + s.clip.name, signal)
  const block = new Float32Array((rate * channels) / 2)
  const mix = new Float32Array(block.length)
  const input = Buffer.from(block.buffer)
  const output = Buffer.from(mix.buffer)
  let count = 0,
    cursor = 0
  async function flush() {
    invariant(count % bytes === 0, 'Incomplete audio block in ' + s.clip.name)
    const size = count / bytes
    const base = (s.delay + cursor) * bytes
    for (let offset = 0; offset < count;) {
      const { bytesRead } = await file.read(output, offset, count - offset, base + offset)
      invariant(bytesRead > 0, 'Unexpected end of the audio mix.')
      offset += bytesRead
    }
    // Interpolate every millisecond. This tracks the reviewer's envelope even with thousands of keys.
    const at = (n: number) => gain(s.clip, s.track, s.first + ((cursor + n) * fps) / rate)
    let level = at(0)
    for (let i = 0; i < size;) {
      const until = Math.min(size, i + 48),
        next = at(until),
        delta = (next - level) / (until - i)
      for (; i < until; i++) {
        mix[2 * i] += block[2 * i] * level
        mix[2 * i + 1] += block[2 * i + 1] * level
        level += delta
      }
      level = next
    }
    for (let offset = 0; offset < count;) {
      const { bytesWritten } = await file.write(output, offset, count - offset, base + offset)
      invariant(bytesWritten > 0, 'Could not write the audio mix. Check available disk space.')
      offset += bytesWritten
    }
    count = 0
    cursor += size
    progress(size)
  }
  let pos = 0,
    index = 0
  try {
    for await (const data of child.stdout!) {
      for (let offset = 0; offset < data.length;) {
        invariant(index < run.windows.length, 'Unexpected samples after the final edit.')
        const from = run.windows[index].from * bytes
        const skip = Math.min(data.length - offset, Math.max(0, from - pos))
        offset += skip
        pos += skip
        if (offset === data.length) break
        const remaining = from + s.length * bytes - pos
        const used = data.copy(input, count, offset, Math.min(data.length, offset + remaining))
        count += used
        offset += used
        pos += used
        if (count === input.length || used === remaining) await flush()
        if (used === remaining) {
          invariant(cursor === s.length, 'Audio duration mismatch in ' + s.clip.name)
          cursor = 0
          index++
          if (index < run.windows.length) s = run.windows[index].source
        }
      }
    }
    await done
    invariant(index === run.windows.length, 'Incomplete audio in ' + s.clip.name)
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL')
    await done.catch(() => {})
  }
}

async function premix(
  path: string,
  sources: Source[],
  samples: number,
  fps: number,
  signal: AbortSignal | undefined,
  progress: (ratio: number) => void,
) {
  const file = await open(path, 'wx+', 0o600)
  try {
    await file.truncate(samples * bytes)
    const total = sources.reduce((n, s) => n + s.length, 0)
    const runs = audioRuns(sources, fps)
    let index = 0,
      processed = 0
    progress(0)
    while (index < runs.length) {
      invariant(!signal?.aborted, 'Cancelled')
      const jobs: Promise<void>[] = []
      let last = 0
      // Only disjoint writes may be in flight at the same time.
      while (index < runs.length && runs[index].delay >= last && jobs.length < 4) {
        const run = runs[index++]
        last = run.delay + run.length
        jobs.push(
          mixRun(file, run, fps, signal, (n) => {
            processed += n
            progress(processed / total)
          }),
        )
      }
      const results = await Promise.allSettled(jobs)
      for (const result of results) if (result.status === 'rejected') throw result.reason
    }
  } finally {
    await file.close()
  }
}

export async function audioPlan(
  dir: string,
  p: Project,
  layers: Layer[],
  start: number,
  end: number,
  inputIndex: number,
  temp: string,
  signal: AbortSignal | undefined,
  progress: (ratio: number) => void,
): Promise<AudioPlan> {
  const sources = sourcesFor(dir, p, layers, start, end)
  if (!sources.length) return { inputs: [], graph: [], hasAudio: false }
  const samples = Math.round(((end - start) * rate) / p.fps)
  const plan = direct(sources, p.fps, inputIndex, samples)
  if (plan) return plan
  await premix(temp, sources, samples, p.fps, signal, progress)
  return {
    inputs: ['-f', floatFormat, '-ar', String(rate), '-ac', String(channels), '-i', temp],
    graph: [
      '-filter_complex',
      '[' + inputIndex + ':a:0]' + limiter + ',apad,atrim=end_sample=' + samples + '[mix]',
      '-map',
      '[mix]',
    ],
    hasAudio: true,
  }
}

/**
 * First pass measures the same mix, fades and trims as the encoder. FFmpeg
 * returns a signed offset and integrated LUFS, which feed the second pass.
 * Silence and sub-gate takes are left untouched rather than amplifying noise.
 */
export async function normalizeMix(
  plan: AudioPlan,
  inputOffset: number,
  target: number,
  samples: number,
  signal?: AbortSignal,
  progress?: (ratio: number) => void,
) {
  const index = plan.graph.indexOf('-filter_complex') + 1
  invariant(plan.hasAudio && index > 0, 'Choose a range with audio before setting a loudness target.')
  const source = plan.graph[index].replace(/\[mix\]$/, '')
  const local = source.replace(/\[(\d+):a:0\]/g, (_, n) => '[' + (Number(n) - inputOffset) + ':a:0]')
  const filter = 'aformat=sample_rates=48000,loudnorm=I=' + target + ':LRA=11:TP=-1.5'
  const child = launch(
    ffmpeg,
    [
      '-nostdin',
      '-hide_banner',
      '-nostats',
      '-progress',
      'pipe:1',
      ...plan.inputs,
      '-filter_complex_threads',
      '2',
      '-filter_complex',
      local + ',' + filter + ':print_format=json[analysis]',
      '-map',
      '[analysis]',
      '-f',
      'null',
      '-',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let log = ''
  child.stdout!.on('data', (chunk) => {
    const match = /out_time_us=(\d+)/.exec(chunk.toString())
    if (match) progress?.(Math.min(1, ((Number(match[1]) / 1e6) * rate) / samples))
  })
  child.stderr!.on('data', (chunk) => {
    log = (log + chunk.toString()).slice(-6000)
  })
  await completion(child, 'Loudness analysis', signal)
  const data = log.match(/\{\s*"input_i"[^{}]*\}/)
  invariant(data, 'The encoder did not return a loudness measurement.')
  const report = JSON.parse(data[0])
  const measured = [
    report.input_i,
    report.input_tp,
    report.input_lra,
    report.input_thresh,
    report.target_offset,
  ].map(Number)
  if (!measured.every(Number.isFinite))
    return { applied: false, reason: 'The selected audio is silent or below the loudness measurement gate.' }
  const [integrated, peak, range, threshold, offset] = measured
  plan.graph[index] =
    source +
    ',' +
    filter +
    ':measured_I=' +
    integrated +
    ':measured_TP=' +
    peak +
    ':measured_LRA=' +
    range +
    ':measured_thresh=' +
    threshold +
    ':offset=' +
    offset +
    ':linear=true,aresample=48000,apad,atrim=end_sample=' +
    samples +
    '[mix]'
  return { applied: true, target, inputLUFS: integrated, inputTruePeak: peak }
}
