import { useSyncExternalStore } from 'react'
import { clamp, type Project, type Clip } from '../core/model'
import { gain, indexTimeline, sourceTime, type Layer } from '../core/animation'
import { paint, type Surface } from '../core/paint'
import { urlFor } from './api'
import { PlaybackClock, MediaDrift, playbackRate, type Range } from './playbackClock'
import { PlaybackDiagnostics } from './playbackDiagnostics'
import { PreviewAudio } from './previewAudio'

export type { Range } from './playbackClock'

const indexes = new WeakMap<Project, ReturnType<typeof indexTimeline>>()
// Project snapshots are immutable. The player and the timeline can share one search tree.
export function timelineIndex(p: Project) {
  const existing = indexes.get(p)
  if (existing) return existing
  const index = indexTimeline(p)
  indexes.set(p, index)
  return index
}
type Listener = () => void
type Player = {
  el: HTMLMediaElement
  gain?: GainNode
  source?: MediaElementAudioSourceNode
  drift: MediaDrift
  lastTarget: number
  lastGain?: number
  running: boolean
  primed: boolean
}
type Settings = {
  playing: boolean
  rate: number
  volume: number
  muted: boolean
  loop: boolean
  captions: boolean
  diagnostics: boolean
  quality: 'auto' | 'full' | 'half' | 'quarter'
  selection: Range | null
  error: string
}
export class Transport {
  private listeners = new Set<Listener>()
  private frameListeners = new Set<Listener>()
  private images = new Map<string, HTMLImageElement>()
  private media = new Map<string, Player>()
  private assets: Map<string, Project['assets'][number]>
  private index: ReturnType<typeof indexTimeline>
  private canvas?: HTMLCanvasElement
  private ctx?: CanvasRenderingContext2D
  private audio?: PreviewAudio
  readonly diagnostics = new PlaybackDiagnostics()
  private observe?: ResizeObserver
  private reference?: Transport
  private visualOnly = false
  private clock?: PlaybackClock
  private epoch = 0
  private cycle = 0
  private priming?: AbortController
  private position = 0
  private nextId = 0
  private lastWarm = -1
  private dirty = false
  private lastDraw = -1
  private previewScale = 1
  private pressure = 0
  private adjustSize = false
  private videoLate = false
  frame = 0
  state: Settings = {
    playing: false,
    rate: 1,
    volume: 0.85,
    muted: false,
    loop: false,
    captions: true,
    diagnostics: false,
    quality: 'auto',
    selection: null,
    error: '',
  }
  constructor(
    public key: string,
    public project: Project,
    frame = 0,
  ) {
    this.position = this.frame = frame
    this.index = timelineIndex(project)
    this.assets = new Map(project.assets.map((a) => [a.id, a]))
    this.state.captions = project.tracks.some((t) => t.kind === 'captions' && !t.hidden)
  }
  snapshot = () => this.state
  current = () => this.frame
  subscribe = (fn: Listener) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  subscribeTime = (fn: Listener) => {
    this.frameListeners.add(fn)
    return () => {
      this.frameListeners.delete(fn)
    }
  }
  private update(changes: Partial<Settings>) {
    this.state = { ...this.state, ...changes }
    for (const listen of this.listeners) listen()
  }
  private setFrame(next: number) {
    if (this.frame === next) return
    this.frame = next
    for (const listen of this.frameListeners) listen()
  }
  change(p: Project) {
    if (this.project === p) return
    const old = this.project
    // A feedback-only revision rehydrates the same cut with new object
    // identities. An incoming comment should never restart its soundtrack.
    const feedback = old.id === p.id && old.version === p.version && old.revision !== p.revision
    const position = this.clock?.position(this.now()).frame ?? this.frame
    this.project = p
    this.assets = new Map(p.assets.map((a) => [a.id, a]))
    this.index = timelineIndex(p)
    this.lastWarm = -1
    for (const [id, player] of this.media) {
      const c = this.index.layers.find((l) => l.clip.id === id)?.clip
      if (!c || c.assetId !== player.el.dataset.asset) this.remove(id, player)
    }
    if (this.state.selection && this.state.selection.end > p.duration) this.update({ selection: null })
    if (p.duration <= this.frame) this.seek(p.duration - 1)
    else if (
      this.state.playing &&
      !feedback &&
      (old.tracks !== p.tracks || old.assets !== p.assets || p.fps !== old.fps || p.duration !== old.duration)
    )
      this.restart(position)
    if (p.width !== old.width || p.height !== old.height) this.resize()
    if (
      old.tracks.some((t) => t.kind === 'captions' && !t.hidden) !==
      p.tracks.some((t) => t.kind === 'captions' && !t.hidden)
    )
      this.update({ captions: p.tracks.some((t) => t.kind === 'captions' && !t.hidden) })
    this.invalidate()
  }
  attach(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d', { alpha: false, desynchronized: true }) ?? undefined
    this.observe = new ResizeObserver(() => this.resize())
    this.observe.observe(canvas)
    this.resize()
    document.fonts.ready.then(this.invalidate)
    for (const w of [400, 500, 600, 700, 800])
      document.fonts
        .load(w + ' 32px Inter')
        .then(this.invalidate)
        .catch(() => {})
    return () => {
      this.pause()
      this.observe?.disconnect()
      this.ctx = undefined
      this.canvas = undefined
      for (const [id, player] of this.media) this.remove(id, player)
      this.images.clear()
      this.audio?.close()
      this.audio = undefined
      cancelAnimationFrame(this.nextId)
      this.nextId = 0
    }
  }
  // A comparison surface follows the main player's frame clock. It never
  // opens a second audio graph, and is released as soon as comparison ends.
  compare(canvas: HTMLCanvasElement, source: Project) {
    const view = new Transport(this.key, source)
    view.visualOnly = true
    const detach = view.attach(canvas)
    this.reference = view
    this.invalidate()
    return () => {
      if (this.reference === view) this.reference = undefined
      detach()
    }
  }
  private drawReference() {
    const view = this.reference
    if (!view?.ctx) return
    const target = Math.round((this.frame * view.project.fps) / this.project.fps)
    const playing = this.state.playing && target < view.project.duration
    const resize =
      view.state.quality !== this.state.quality ||
      view.state.playing !== playing ||
      view.previewScale !== this.previewScale
    view.previewScale = this.previewScale
    view.state = { ...this.state, muted: true, playing }
    view.frame = Math.min(target, view.project.duration - 1)
    view.position = playing ? (this.position * view.project.fps) / this.project.fps : view.frame
    if (view.cycle !== this.cycle) view.stopStreams()
    view.cycle = this.cycle
    if (resize) view.resize()
    view.draw()
    view.lastDraw = view.frame
    view.dirty = false
  }
  private resize() {
    this.adjustSize = false
    if (!this.canvas) return
    const { width, height } = this.project
    const { playing, quality } = this.state
    const density = clamp(window.devicePixelRatio, playing ? 1 : 1.5, 2)
    const fit = clamp((this.canvas.clientWidth * density) / width, 0.1, 1)
    const ratio =
      quality === 'auto'
        ? fit * (playing ? this.previewScale : 1)
        : { full: 1, half: 0.5, quarter: 0.25 }[quality]
    this.canvas.width = Math.round(width * ratio)
    this.canvas.height = Math.round(height * ratio)
    this.invalidate()
  }
  private adapt(drawMs: number, frames: number) {
    if (this.state.quality !== 'auto' || this.previewScale <= 0.6) return
    const fps = Math.min(60, this.project.fps * this.state.rate)
    // Leave time for the decoder and UI. Adjust only the playing canvas
    // after several slow paints. Pause restores full review detail.
    const late = this.videoLate || drawMs > 500 / fps || (fps <= 30 && frames > 1)
    this.pressure = Math.max(0, this.pressure + (late ? 2 : -1))
    if (this.pressure >= 6) {
      this.pressure = 0
      this.previewScale = this.previewScale === 1 ? 0.8 : 0.6
      this.adjustSize = true
    }
  }
  private now() {
    return this.audio?.context.currentTime ?? performance.now() / 1000
  }
  private stopStreams() {
    for (const p of this.media.values()) {
      if (!p.el.paused) p.el.pause()
      p.running = false
      p.drift.reset()
    }
  }
  private cancelRun() {
    this.epoch++
    this.priming?.abort()
    this.priming = undefined
    this.clock = undefined
    this.cycle = 0
    this.audio?.stop()
    this.stopStreams()
    this.reference?.stopStreams()
  }
  // Prime streaming clips at the requested trim before starting the clock.
  // A slow decoder must not eat the opening syllable of a voiceover.
  private prime(clip: Clip, frame: number) {
    const p = this.player(clip)
    const { el } = p
    const target = sourceTime(clip, frame, this.project.fps)
    const ready = () => {
      if (
        el.readyState >= 1 &&
        !el.seeking &&
        Math.abs(el.currentTime - target) > 0.32 / this.project.fps &&
        p.lastTarget !== target
      )
        this.jump(p, target)
      return el.readyState >= 2 && !el.seeking
    }
    if (ready()) return
    const signal = (this.priming ??= new AbortController()).signal
    return new Promise<void>((resolve) => {
      const check = () => {
        if (ready()) done()
      }
      const done = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', done)
        for (const event of ['loadedmetadata', 'loadeddata', 'seeked']) el.removeEventListener(event, check)
        el.removeEventListener('error', done)
        resolve()
      }
      const timer = window.setTimeout(done, 450)
      signal.addEventListener('abort', done)
      for (const event of ['loadedmetadata', 'loadeddata', 'seeked']) el.addEventListener(event, check)
      el.addEventListener('error', done)
    })
  }
  private restart(frame: number) {
    this.cancelRun()
    this.diagnostics.discontinuity()
    this.position = frame
    const epoch = this.epoch
    const { rate, loop, selection } = this.state
    const { fps, duration } = this.project
    const range = selection ?? { start: 0, end: duration }
    const start = () => {
      if (this.epoch !== epoch || !this.state.playing) return
      const origin = this.now() + (this.audio ? 0.01 : 0)
      this.clock = new PlaybackClock(origin, frame, fps, rate, range, loop)
      this.audio?.start({ clock: this.clock, between: this.index.between, assets: this.assets })
      // Start the video decoder alongside scheduled sound even if the next
      // requestAnimationFrame is late. Future ticks only paint the latest frame.
      this.dirty = true
      cancelAnimationFrame(this.nextId)
      this.tick()
    }
    const pending: Promise<void>[] = []
    const context = this.audio?.context
    if (context && context.state !== 'running') pending.push(context.resume())
    const ready = this.audio?.prepare(
      this.index.between(frame, Math.min(range.end, frame + fps * rate * 0.25)),
      this.assets,
      rate,
    )
    if (ready) pending.push(ready)
    for (const { clip } of this.index.at(frame)) {
      if (clip.kind !== 'video' && clip.kind !== 'audio') continue
      if (this.audio?.canSchedule(clip, this.assets, rate)) {
        const asset = this.assets.get(clip.assetId!)!
        // A cold or unsupported decoder may fall back to streaming. Prime
        // that player at the trim before advancing the clock, too.
        if (ready) {
          pending.push(
            ready.then(() => {
              if (epoch === this.epoch && !this.audio?.decoded(asset)) return this.prime(clip, frame)
            }),
          )
          continue
        }
        if (this.audio.decoded(asset)) continue
      }
      const primed = this.prime(clip, frame)
      if (primed) pending.push(primed)
    }
    if (!pending.length) return start()
    const fail = () => {
      if (this.epoch !== epoch) return
      this.pause()
      this.update({ error: 'Audio output is unavailable. Click Play to retry.' })
    }
    // resume() can stay pending when a WebView blocks output. Never leave
    // the transport showing Play in progress without an advancing clock.
    const timeout = window.setTimeout(fail, 2000)
    void Promise.all(pending).then(
      () => {
        clearTimeout(timeout)
        start()
      },
      () => {
        clearTimeout(timeout)
        fail()
      },
    )
  }
  set(options: Partial<Omit<Settings, 'playing'>>) {
    const position = this.clock?.position(this.now()).frame ?? this.frame
    const previous = this.state
    this.update(options)
    if (options.quality) this.resize()
    if (this.state.muted !== previous.muted || this.state.volume !== previous.volume)
      this.audio?.volume(this.state.muted ? 0 : this.state.volume)
    if (
      this.state.playing &&
      (previous.rate !== this.state.rate ||
        previous.loop !== this.state.loop ||
        previous.selection !== this.state.selection)
    )
      this.restart(position)
    this.invalidate()
  }
  seek = (frame: number) => {
    this.position = clamp(Math.round(frame), 0, this.project.duration - 1)
    this.setFrame(this.position)
    if (this.state.playing) this.restart(this.position)
    this.invalidate()
  }
  step = (distance: number) => {
    this.pause()
    this.seek(this.frame + distance)
  }
  cut = (direction: number) => {
    this.pause()
    const marks = new Set([0, this.project.duration - 1, ...this.project.markers.map((m) => m.frame)])
    for (const { clip, track } of this.index.layers)
      if (!track.hidden && !['audio', 'caption'].includes(clip.kind)) marks.add(clip.start)
    const closest = [...marks]
      .filter((m) => direction * (m - this.frame) > 0)
      .sort((a, b) => direction * (a - b))[0]
    this.seek(closest ?? (direction < 0 ? 0 : this.project.duration - 1))
  }
  play = () => {
    if (this.state.playing) return
    if (!this.audio && typeof AudioContext !== 'undefined') {
      try {
        this.audio = new PreviewAudio(this.key)
      } catch {
        // Browsers without an available audio graph can still stream media.
      }
    }
    this.audio?.volume(this.state.muted ? 0 : this.state.volume)
    const { start, end } = this.state.selection ?? { start: 0, end: this.project.duration }
    if (this.frame >= end - 1 || this.frame < start) this.seek(start)
    this.diagnostics.start(this.audio?.context)
    this.previewScale = 1
    this.pressure = 0
    this.update({ playing: true, error: '' })
    if (this.state.quality === 'auto') this.resize()
    this.restart(this.frame)
  }
  pause = () => {
    const position = this.clock?.position(this.now())
    this.cancelRun()
    if (position) this.setFrame(Math.floor(position.frame))
    this.position = this.frame
    this.diagnostics.stop()
    if (this.state.playing) {
      this.update({ playing: false })
      if (this.state.quality === 'auto') this.resize()
    }
    this.invalidate()
  }
  toggle = () => (this.state.playing ? this.pause() : this.play())
  private tick = () => {
    this.nextId = 0
    if (!this.ctx) return
    const clock = this.clock
    if (clock) {
      const position = clock.position(this.now())
      if (position.ended) {
        this.pause()
        this.seek(clock.range.end - 1)
      } else {
        if (position.cycle !== this.cycle) {
          this.stopStreams()
          this.diagnostics.discontinuity()
          this.cycle = position.cycle
          this.dirty = true
        }
        this.position = position.frame
        this.setFrame(Math.floor(position.frame))
      }
    }
    if (this.lastDraw !== this.frame || this.dirty) {
      if (this.adjustSize) this.resize()
      const frames = this.frame - this.lastDraw
      const start = performance.now()
      this.dirty = false
      this.videoLate = false
      if (this.clock) this.diagnostics.beginFrame()
      this.draw()
      this.lastDraw = this.frame
      if (this.clock) {
        this.diagnostics.rendered(start, this.frame, this.now() - this.clock.time(this.frame, this.cycle))
        this.adapt(performance.now() - start, frames)
      }
    }
    if (this.clock && !this.nextId) this.nextId = requestAnimationFrame(this.tick)
  }
  private invalidate = () => {
    this.dirty = true
    if (!this.nextId && this.ctx) this.nextId = requestAnimationFrame(this.tick)
  }
  private connect(p: Player) {
    if (!this.audio || p.source || p.el.dataset.silent) return
    try {
      p.source = this.audio.context.createMediaElementSource(p.el)
      p.gain = this.audio.context.createGain()
      p.source.connect(p.gain)
      p.gain.connect(this.audio.master)
      p.el.volume = 1
    } catch {
      /* Native volume remains available if Web Audio is unavailable. */
    }
  }
  private player(c: Clip) {
    if (this.media.has(c.id)) return this.media.get(c.id)!
    const asset = this.assets.get(c.assetId!)!
    const el = document.createElement(c.kind === 'video' ? 'video' : 'audio')
    if (el instanceof HTMLVideoElement) el.playsInline = true
    el.preload = 'auto'
    el.dataset.asset = asset.id
    if (this.visualOnly || (!asset.hasAudio && c.kind === 'video')) {
      el.dataset.silent = 'true'
      el.muted = true
    }
    const p: Player = {
      el,
      lastTarget: -1,
      drift: new MediaDrift(),
      running: false,
      primed: false,
    }
    el.onloadedmetadata = this.invalidate
    el.onloadeddata = this.invalidate
    el.onseeked = this.invalidate
    if (!el.dataset.silent) {
      el.onwaiting = () => {
        if (p.running) this.diagnostics.buffering('waiting')
      }
      el.onstalled = () => {
        if (p.running) this.diagnostics.buffering('stalled')
      }
    }
    el.onerror = () =>
      this.update({ error: 'Cannot preview ' + asset.name + '. Try importing with a preview proxy.' })
    el.src = urlFor(this.key, asset.proxy ?? asset.file)
    this.media.set(c.id, p)
    return p
  }
  private remove(key: string, p: Player) {
    p.el.pause()
    p.el.onerror = null
    p.el.onseeked = null
    p.el.onloadeddata = null
    p.el.onloadedmetadata = null
    p.el.onwaiting = p.el.onstalled = null
    p.source?.disconnect()
    p.gain?.disconnect()
    p.el.removeAttribute('src')
    p.el.load()
    this.media.delete(key)
  }
  private jump(p: Player, target: number) {
    if (p.el.seeking || p.el.readyState < 1 || !Number.isFinite(target)) return
    p.el.currentTime = target
    p.lastTarget = target
    this.diagnostics.seek(p.el instanceof HTMLVideoElement, !p.el.dataset.silent)
  }
  private sync(layer: Layer) {
    const { clip, track } = layer,
      p = this.player(clip)
    const { el } = p
    const offset = sourceTime(clip, this.position, this.project.fps)
    const encoded = this.assets.get(clip.assetId!)?.videoDuration
    const target = encoded ? Math.min(offset, Math.max(0, encoded - 0.001)) : offset
    const play = this.state.playing && (this.visualOnly || !!this.clock) && (!encoded || target === offset)
    const rate = playbackRate((clip.speed ?? 1) * this.state.rate)
    const level = gain(clip, track, this.position)
    const audible = !el.dataset.silent
    const muted = this.state.muted || !audible || !level
    if (el.muted !== muted) el.muted = muted
    // Native streaming preserves pitch. Only route it through Web Audio
    // when a boosted mix requires gain beyond the media element's range.
    if (level > 1 && !p.gain) this.connect(p)
    if (p.gain) {
      if (p.lastGain !== level) p.gain.gain.setTargetAtTime(level, this.now(), 0.005)
      p.lastGain = level
    } else if (audible) {
      const volume = clamp(level * this.state.volume, 0, 1)
      if (Math.abs(el.volume - volume) > 0.0001) el.volume = volume
    }
    let speed = rate
    if (!play || !p.running || !p.primed) {
      p.primed = play && el.readyState >= 1 && !el.seeking
      p.drift.reset()
      if (Math.abs(el.currentTime - target) > 0.32 / this.project.fps && (play || p.lastTarget !== target))
        this.jump(p, target)
    } else if (el.readyState >= 2 && !el.paused && !el.seeking) {
      const error = (target - el.currentTime) / rate
      if (clip.kind === 'video') {
        this.diagnostics.source(true, -error)
        if (!track.hidden && error > 0.018) this.videoLate = true
      }
      if (audible) this.diagnostics.source(false, -error)
      const correction = p.drift.follow(error, this.now(), audible)
      if (correction.seek) {
        // A silent decoder can skip ahead during an overloaded paint. Bound
        // prediction to one slow frame, and never advance a soundtrack.
        const lead = !audible && error > 0 ? Math.min(error / 2, 0.12) * rate : 0
        this.jump(p, Math.min(target + lead, encoded ?? el.duration))
      } else speed = playbackRate(rate * correction.speed)
    }
    if (Math.abs(el.playbackRate - speed) > 0.0001) el.playbackRate = speed
    if (play && !p.running) {
      p.running = true
      p.lastTarget = -1
      el.play()
        .then(this.invalidate)
        .catch((e) => {
          if (e.name !== 'AbortError' && p.running && this.state.playing && this.media.get(clip.id) === p) {
            this.pause()
            this.update({ error: 'Playback was blocked. Click play to retry.' })
          }
        })
    }
    if (!play && p.running) {
      p.running = false
      el.pause()
    }
  }
  private image = (key: string) => {
    let img = this.images.get(key)
    if (!img) {
      const a = this.assets.get(key)
      if (!a) return
      img = new Image()
      img.onload = this.invalidate
      img.onerror = () => this.update({ error: 'Cannot open ' + a.name })
      img.src = urlFor(this.key, a.proxy ?? a.file)
      this.images.set(key, img)
    }
    if (img.complete && img.naturalWidth)
      return { image: img, width: img.naturalWidth, height: img.naturalHeight }
  }
  private surface = (key: string, c: Clip): Surface | undefined => {
    if (c.kind === 'video') {
      const video = this.media.get(c.id)?.el as HTMLVideoElement
      if (video?.readyState >= 2 && video.videoWidth)
        return { image: video, width: video.videoWidth, height: video.videoHeight }
      return
    }
    return this.image(key)
  }
  private draw() {
    const layers = this.index.at(this.frame)
    const active = new Set<string>()
    for (const layer of layers) {
      const { clip: c } = layer
      if (c.kind === 'audio') {
        if (this.visualOnly || !this.clock) continue
        if (this.audio?.buffered(c, this.cycle)) {
          this.diagnostics.source(false, 0, true)
          continue
        }
      } else if (c.kind !== 'video' || (this.visualOnly && layer.track.hidden)) continue
      active.add(c.id)
      this.sync(layer)
    }
    for (const [id, p] of this.media)
      if (!active.has(id) && p.running) {
        p.running = false
        p.el.pause()
      }
    if (this.lastWarm < 0 || Math.abs(this.lastWarm - this.frame) > this.project.fps / 3) {
      this.lastWarm = this.frame
      // Preload the next cuts, even if they are too short to intersect a
      // single look-ahead point. Bound the decoder count for rapid montages.
      const horizon = this.frame + Math.ceil(this.project.fps * Math.max(1, this.state.rate) * 1.2)
      const soon = this.index
        .between(this.frame + 1, horizon + 1)
        .filter((l) => l.clip.start > this.frame)
        .sort((a, b) => a.clip.start - b.clip.start)
      let warmed = 0
      for (const { clip: c, track } of soon) {
        if ((this.visualOnly && (c.kind === 'audio' || track.hidden)) || active.has(c.id)) continue
        if (
          c.kind === 'video' ||
          (c.kind === 'audio' && (!this.audio || !this.audio.canSchedule(c, this.assets, this.state.rate)))
        ) {
          if (warmed >= 6) continue
          warmed++
          const p = this.player(c)
          if (
            !active.has(c.id) &&
            p.el.readyState > 0 &&
            p.el.paused &&
            (c.sourceStart ?? 0) > 0 &&
            Math.abs(p.el.currentTime - c.sourceStart!) > 0.02
          )
            this.jump(p, c.sourceStart!)
          active.add(c.id)
        }
        if (this.images.size < 18 && c.kind === 'image' && !track.hidden) this.image(c.assetId!)
      }
      if (this.media.size > 9)
        for (const [key, player] of this.media) if (!active.has(key)) this.remove(key, player)
      if (this.images.size >= 18) {
        const needed = layers.flatMap((l) => [l.clip.assetId, l.clip.emblem])
        for (const key of this.images.keys()) if (!needed.includes(key)) this.images.delete(key)
      }
    }
    const captions = !this.state.captions
      ? false
      : this.project.tracks.some((t) => t.kind === 'captions' && !t.hidden)
        ? undefined
        : true
    paint(this.ctx!, this.project, this.frame, layers, this.surface, { captions, quality: 'low' })
    if (this.reference) this.drawReference()
  }
}
export function useTime(player: Transport) {
  return useSyncExternalStore(player.subscribeTime, player.current)
}
export function usePlayback(player: Transport) {
  return useSyncExternalStore(player.subscribe, player.snapshot)
}
