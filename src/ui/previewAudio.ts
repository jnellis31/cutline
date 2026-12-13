import { gain, sourceTime, type Layer } from '../core/animation'
import type { Asset, Clip } from '../core/model'
import { urlFor } from './api'
import type { PlaybackClock } from './playbackClock'

const MiB = 1024 * 1024
const decodeLimit = 24 * MiB
const cacheLimit = 64 * MiB
const lookAhead = 1.25

type Voice = { source: AudioBufferSourceNode; level: GainNode; end: number }
type Plan = {
  clock: PlaybackClock
  assets: Map<string, Asset>
  between: (start: number, end: number) => Layer[]
}

function bytes(buffer: AudioBuffer) {
  return buffer.length * buffer.numberOfChannels * 4
}

// Only decode bounded, audio-only files. Long recordings, muxed audio and
// pitch-preserving speed changes use the streaming player.
function candidate(clip: Clip, assets: Map<string, Asset>, rate: number) {
  if (clip.kind !== 'audio' || (clip.speed ?? 1) * rate !== 1) return
  const asset = assets.get(clip.assetId!)
  if (asset?.kind === 'audio' && asset.duration && asset.duration <= 120) return asset
}

function automate(param: AudioParam, layer: Layer, from: number, to: number, at: number, duration: number) {
  const { clip, track } = layer
  if (
    !clip.keyframes?.volume?.length &&
    !(clip.audioFadeIn ?? clip.fadeIn) &&
    !(clip.audioFadeOut ?? clip.fadeOut)
  ) {
    param.value = gain(clip, track, from)
    return
  }
  // Schedule the envelope on the audio thread, including the exact end of
  // a fade. A slow canvas frame must not hold or skip a volume change.
  const count = Math.max(2, Math.min(32768, Math.ceil(to - from) + 1))
  const values = new Float32Array(count)
  for (let i = 0; i < count; i++) values[i] = gain(clip, track, from + ((to - from) * i) / (count - 1))
  param.setValueCurveAtTime(values, at, duration)
}

export class PreviewAudio {
  readonly context = new AudioContext({ latencyHint: 'interactive' })
  readonly master = this.context.createGain()
  private buffers = new Map<string, AudioBuffer>()
  private memory = 0
  private pending = new Map<string, Promise<void>>()
  private unavailable = new Set<string>()
  private abort = new AbortController()
  private voices = new Map<string, Voice>()
  private streaming = new Map<string, number>()
  private timer?: number
  private plan?: Plan

  constructor(private key: string) {
    this.master.connect(this.context.destination)
    // A running WebKit clock can precede the first device write. Send
    // actual zero samples through the output while the soundtrack decodes.
    const warm = this.context.createBufferSource()
    warm.buffer = this.context.createBuffer(
      1,
      Math.ceil(this.context.sampleRate * 0.16),
      this.context.sampleRate,
    )
    warm.connect(this.context.destination)
    warm.onended = () => warm.disconnect()
    warm.start()
  }

  volume(value: number) {
    this.master.gain.setTargetAtTime(value, this.context.currentTime, 0.005)
  }

  canSchedule(clip: Clip, assets: Map<string, Asset>, rate: number) {
    const asset = candidate(clip, assets, rate)
    return !!asset && !this.unavailable.has(asset.proxy ?? asset.file)
  }

  decoded(asset: Asset) {
    return this.buffers.has(asset.proxy ?? asset.file)
  }

  private load(asset: Asset) {
    const file = asset.proxy ?? asset.file
    if (this.unavailable.has(file) || this.buffers.has(file)) return
    const existing = this.pending.get(file)
    if (existing) return existing
    if (this.pending.size >= 3) return
    const pending = this.decode(file)
      .catch(() => {
        // Some WebViews can play a container they cannot decodeAudioData.
        this.unavailable.add(file)
      })
      .finally(() => this.pending.delete(file))
    this.pending.set(file, pending)
    return pending
  }

  private async decode(file: string) {
    const response = await fetch(urlFor(this.key, file), { signal: this.abort.signal })
    const length = Number(response.headers.get('content-length'))
    if (!response.ok || !(length > 0 && length <= decodeLimit)) {
      await response.body?.cancel()
      throw new Error('Use streaming playback')
    }
    const buffer = await this.context.decodeAudioData(await response.arrayBuffer())
    if (this.abort.signal.aborted) return
    const size = bytes(buffer)
    if (size > cacheLimit) throw new Error('Audio buffer exceeds cache')
    for (const [key, old] of this.buffers) {
      if (this.memory + size <= cacheLimit) break
      this.buffers.delete(key)
      this.memory -= bytes(old)
    }
    this.buffers.set(file, buffer)
    this.memory += size
  }

  // Give the opening soundtrack a short head start. Never leave the
  // transport waiting indefinitely for a network response or a decoder.
  prepare(layers: Layer[], assets: Map<string, Asset>, rate: number) {
    const pending: Promise<void>[] = []
    for (const layer of layers) {
      const asset = candidate(layer.clip, assets, rate)
      const task = asset && this.load(asset)
      if (task) pending.push(task)
    }
    // This also applies to pitch-preserving and long streaming sources.
    const warmup = 95 - this.context.currentTime * 1000
    if (warmup > 0 && layers.some(({ clip }) => clip.kind === 'audio' || assets.get(clip.assetId!)?.hasAudio))
      pending.push(new Promise((resolve) => window.setTimeout(resolve, warmup)))
    if (pending.length) {
      return new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 1000)
        void Promise.all(pending).then(() => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
  }

  start(plan: Plan) {
    this.plan = plan
    this.schedule()
    this.timer = window.setInterval(this.schedule, 125)
  }

  // Once streaming has started, never introduce a second copy when an
  // asynchronous decode completes. The next loop may use the cached buffer.
  buffered(clip: Clip, cycle: number) {
    const key = cycle + '/' + clip.id
    if (this.voices.has(key)) return true
    this.streaming.set(key, clip.start + clip.duration)
    return false
  }

  private schedule = () => {
    if (!this.plan) return
    const { context } = this
    const { clock, assets, between } = this.plan
    const now = context.currentTime
    const position = clock.position(now)
    for (const [key, voice] of this.voices) {
      if (voice.end > now) continue
      voice.source.disconnect()
      voice.level.disconnect()
      this.voices.delete(key)
    }
    for (const [key, end] of this.streaming)
      if (!key.startsWith(position.cycle + '/') || end <= position.frame) this.streaming.delete(key)
    if (position.ended) return

    // Schedule across loop boundaries. Keep the original clock origin even
    // if the next animation callback arrives well into the following loop.
    const last = clock.position(now + lookAhead).cycle
    for (let cycle = position.cycle; cycle <= last; cycle++) {
      const from = cycle === position.cycle ? position.frame : clock.range.start
      const to = Math.min(
        clock.range.end,
        from + (now + lookAhead - clock.time(from, cycle)) * clock.framesPerSecond,
      )
      for (const layer of between(from, to)) {
        const { clip } = layer
        const asset = candidate(layer.clip, assets, clock.rate)
        if (!asset) continue
        const key = cycle + '/' + clip.id
        if (this.voices.has(key) || this.streaming.has(key)) continue
        const file = asset.proxy ?? asset.file
        const buffer = this.buffers.get(file)
        if (!buffer) {
          this.load(asset)
          continue
        }
        // Refresh LRU order. Active sources retain their own buffer.
        this.buffers.delete(file)
        this.buffers.set(file, buffer)
        const first = Math.max(from, clip.start)
        const final = Math.min(clip.start + clip.duration, clock.range.end)
        const at = clock.time(first, cycle)
        const end = clock.time(final, cycle)
        if (end <= at || end <= context.currentTime) continue
        const offset = sourceTime(clip, first, clock.fps)
        const source = context.createBufferSource()
        const level = context.createGain()
        source.buffer = buffer
        automate(level.gain, layer, first, final, at, end - at)
        source.connect(level)
        level.connect(this.master)
        source.start(at, offset)
        source.stop(end)
        this.voices.set(key, { source, level, end })
      }
    }
  }

  stop() {
    clearInterval(this.timer)
    this.plan = undefined
    for (const { source, level } of this.voices.values()) {
      source.stop()
      source.disconnect()
      level.disconnect()
    }
    this.voices.clear()
    this.streaming.clear()
  }

  close() {
    this.stop()
    this.abort.abort()
    this.buffers.clear()
    this.master.disconnect()
    void this.context.close().catch(() => {})
  }
}
