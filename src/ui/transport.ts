import { useSyncExternalStore } from 'react'
import { clamp, type Project, type Clip } from '../core/model'
import { gain, indexTimeline, sourceTime, type Layer } from '../core/animation'
import { paint, type Surface } from '../core/paint'
import { urlFor } from './api'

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
  lastTarget: number
}
export type Range = { start: number; end: number }
type Settings = {
  playing: boolean
  rate: number
  volume: number
  muted: boolean
  loop: boolean
  captions: boolean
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
  private audio?: AudioContext
  private observe?: ResizeObserver
  private reference?: Transport
  private visualOnly = false
  private anchor = 0
  private anchorFrame = 0
  private nextId = 0
  private lastWarm = -1
  private dirty = false
  private lastDraw = -1
  frame = 0
  state: Settings = {
    playing: false,
    rate: 1,
    volume: 0.85,
    muted: false,
    loop: false,
    captions: true,
    quality: 'auto',
    selection: null,
    error: '',
  }
  constructor(
    public key: string,
    public project: Project,
    frame = 0,
  ) {
    this.frame = frame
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
    this.project = p
    this.assets = new Map(p.assets.map((a) => [a.id, a]))
    this.index = timelineIndex(p)
    this.lastWarm = -1
    for (const [id, player] of this.media) {
      const c = this.index.layers.find((l) => l.clip.id === id)?.clip
      if (!c || c.assetId !== player.el.dataset.asset) this.remove(id, player)
    }
    if (p.duration <= this.frame) this.seek(p.duration - 1)
    if (this.state.selection && this.state.selection.end > p.duration) this.update({ selection: null })
    if (p.fps !== old.fps) this.resetClock()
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
      this.audio?.close().catch(() => {})
      this.audio = undefined
      cancelAnimationFrame(this.nextId)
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
    const resize = view.state.quality !== this.state.quality || view.state.playing !== playing
    view.state = { ...this.state, muted: true, playing }
    view.frame = Math.min(target, view.project.duration - 1)
    if (resize) view.resize()
    view.draw()
    view.lastDraw = view.frame
    view.dirty = false
  }
  private resize() {
    if (!this.canvas) return
    const { width, height } = this.project
    const ratio =
      this.state.quality === 'auto'
        ? Math.min(
            1,
            Math.max(
              0.1,
              (this.canvas.clientWidth *
                Math.min(2, Math.max(this.state.playing ? 1 : 1.5, window.devicePixelRatio))) /
                width,
            ),
          )
        : this.state.quality === 'full'
          ? 1
          : this.state.quality === 'half'
            ? 0.5
            : 0.25
    this.canvas.width = Math.round(width * ratio)
    this.canvas.height = Math.round(height * ratio)
    this.invalidate()
  }
  private resetClock() {
    this.anchor = performance.now()
    this.anchorFrame = this.frame
  }
  set(options: Partial<Omit<Settings, 'playing'>>) {
    this.update(options)
    if (options.quality) this.resize()
    if (options.rate) this.resetClock()
    this.invalidate()
  }
  seek = (frame: number) => {
    this.setFrame(clamp(Math.round(frame), 0, this.project.duration - 1))
    this.resetClock()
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
      this.audio = new AudioContext()
      for (const player of this.media.values()) this.connect(player)
    }
    this.audio?.resume().catch(() => {})
    const { start, end } = this.state.selection ?? { start: 0, end: this.project.duration }
    if (this.frame >= end - 1 || this.frame < start) this.seek(start)
    this.resetClock()
    this.update({ playing: true, error: '' })
    if (this.state.quality === 'auto') this.resize()
    this.invalidate()
  }
  pause = () => {
    if (this.state.playing) {
      this.update({ playing: false })
      if (this.state.quality === 'auto') this.resize()
    }
    for (const player of this.media.values()) if (!player.el.paused) player.el.pause()
    this.invalidate()
  }
  toggle = () => (this.state.playing ? this.pause() : this.play())
  private tick = (now: number) => {
    this.nextId = 0
    if (!this.ctx) return
    if (this.state.playing && !this.visualOnly) {
      const { start, end } = this.state.selection ?? { start: 0, end: this.project.duration }
      const next =
        this.anchorFrame +
        Math.floor((Math.max(0, now - this.anchor) * this.state.rate * this.project.fps) / 1000)
      if (next >= end) {
        if (this.state.loop) this.seek(start)
        else {
          this.pause()
          this.seek(end - 1)
        }
      } else this.setFrame(next)
    }
    if (this.lastDraw !== this.frame || this.dirty) {
      this.dirty = false
      this.draw()
      this.lastDraw = this.frame
    }
    if (this.state.playing && !this.visualOnly && !this.nextId) this.nextId = requestAnimationFrame(this.tick)
  }
  private invalidate = () => {
    this.dirty = true
    if (!this.nextId && this.ctx) this.nextId = requestAnimationFrame(this.tick)
  }
  private connect(p: Player) {
    if (!this.audio || p.source || p.el.dataset.silent) return
    try {
      p.source = this.audio.createMediaElementSource(p.el)
      p.gain = this.audio.createGain()
      p.source.connect(p.gain)
      p.gain.connect(this.audio.destination)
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
    if (!asset.hasAudio && c.kind === 'video') {
      el.dataset.silent = 'true'
      el.muted = true
    }
    const p: Player = { el, lastTarget: -1 }
    el.onloadedmetadata = () => {
      const target = sourceTime(c, clamp(this.frame, c.start, c.start + c.duration - 1), this.project.fps)
      if (target > 0 && el.paused && Number.isFinite(target))
        el.currentTime = asset.videoDuration
          ? Math.min(target, Math.max(0, asset.videoDuration - 0.001))
          : target
    }
    el.onloadeddata = this.invalidate
    el.onseeked = () => {
      if (this.state.playing) p.lastTarget = -1
      this.invalidate()
    }
    el.onerror = () =>
      this.update({ error: 'Cannot preview ' + asset.name + '. Try importing with a preview proxy.' })
    el.src = urlFor(this.key, asset.proxy ?? asset.file)
    this.media.set(c.id, p)
    this.connect(p)
    return p
  }
  private remove(key: string, p: Player) {
    p.el.pause()
    p.el.onerror = null
    p.el.onseeked = null
    p.el.onloadeddata = null
    p.el.onloadedmetadata = null
    p.source?.disconnect()
    p.gain?.disconnect()
    p.el.removeAttribute('src')
    p.el.load()
    this.media.delete(key)
  }
  private sync(layer: Layer, frame: number) {
    const { clip, track } = layer,
      p = this.player(clip)
    const { el } = p
    const offset = sourceTime(clip, frame, this.project.fps)
    const encoded = this.assets.get(clip.assetId!)?.videoDuration
    const target = encoded ? Math.min(offset, Math.max(0, encoded - 0.001)) : offset
    const play = this.state.playing && (!encoded || target === offset)
    if (play && !el.seeking) p.lastTarget = -1
    const rate = clamp((clip.speed ?? 1) * this.state.rate, 0.0625, 16)
    if (el.playbackRate !== rate) el.playbackRate = rate
    const level = gain(clip, track, frame) * this.state.volume
    const muted = this.state.muted || !!el.dataset.silent || !level
    if (el.muted !== muted) el.muted = muted
    if (p.gain) {
      if (p.gain.gain.value !== level) p.gain.gain.setTargetAtTime(level, this.audio!.currentTime, 0.005)
    } else el.volume = clamp(level, 0, 1)
    if (
      el.readyState >= 1 &&
      !el.seeking &&
      Math.abs(el.currentTime - target) >
        (play && !el.paused ? Math.max(0.07, 0.09 * rate) : 0.32 / this.project.fps) &&
      p.lastTarget !== target
    ) {
      el.currentTime = target
      p.lastTarget = target
    }
    if (play && el.paused && !el.ended)
      el.play()
        .then(this.invalidate)
        .catch((e) => {
          if (e.name !== 'AbortError' && this.state.playing)
            this.update({ error: 'Playback was blocked. Click play to retry.' })
        })
    if (!play && !el.paused) el.pause()
    return p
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
      if (
        (c.kind === 'audio' && !this.visualOnly) ||
        (c.kind === 'video' && (!this.visualOnly || !layer.track.hidden))
      ) {
        active.add(c.id)
        this.sync(layer, this.frame)
      }
    }
    for (const [id, p] of this.media) if (!active.has(id) && !p.el.paused) p.el.pause()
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
        if (c.kind === 'video' || c.kind === 'audio') {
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
            p.el.currentTime = c.sourceStart!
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
