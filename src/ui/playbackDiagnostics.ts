// Keep one second of timing data. Nothing is sent off the computer or
// retained with a project. Read counters only when the overlay is open.
type Render = { at: number; ms: number; frame: number }
type PlaybackStats = { underrunEvents?: number }

function underruns(context?: AudioContext) {
  return (context as (AudioContext & { playbackStats?: PlaybackStats }) | undefined)?.playbackStats
    ?.underrunEvents
}

function retainSecond<T>(entries: T[], now: number, time: (entry: T) => number) {
  while (entries.length && time(entries[0]) <= now - 1000) entries.shift()
}

export class PlaybackDiagnostics {
  private renders: Render[] = []
  private audio: number[] = []
  private video: number[] = []
  private totalAudio = 0
  private totalVideo = 0
  private waiting = 0
  private stalled = 0
  private dropped = 0
  private lastFrame?: number
  private baseUnderruns?: number
  private context?: AudioContext
  private active = false
  private stopTime?: number
  private clockLag?: number
  private videoDrift?: number
  private audioDrift?: number
  private peakAVDrift?: number
  private buffered = 0

  start(context?: AudioContext) {
    this.active = true
    this.stopTime = undefined
    this.context = context
    this.baseUnderruns = underruns(context)
    this.renders = []
    this.audio = []
    this.video = []
    this.totalAudio = this.totalVideo = this.waiting = this.stalled = this.dropped = 0
    this.peakAVDrift = undefined
    this.discontinuity()
  }

  discontinuity() {
    this.lastFrame = this.clockLag = undefined
    this.beginFrame()
  }

  stop() {
    if (this.active) this.stopTime = performance.now()
    this.active = false
    this.baseUnderruns = this.underrunCount()
    this.context = undefined
  }

  private underrunCount() {
    if (this.baseUnderruns === undefined || !this.context) return this.baseUnderruns
    return Math.max(0, (underruns(this.context) ?? this.baseUnderruns) - this.baseUnderruns)
  }

  seek(video: boolean, audio = !video) {
    if (!this.active) return
    const now = performance.now()
    if (video) {
      this.totalVideo++
      this.video.push(now)
      retainSecond(this.video, now, (t) => t)
    }
    if (audio) {
      this.totalAudio++
      this.audio.push(now)
      retainSecond(this.audio, now, (t) => t)
    }
  }

  buffering(type: 'waiting' | 'stalled') {
    if (!this.active) return
    if (type === 'waiting') this.waiting++
    else this.stalled++
  }

  beginFrame() {
    this.audioDrift = this.videoDrift = undefined
    this.buffered = 0
  }

  source(video: boolean, driftSeconds: number, buffered = false) {
    const ms = driftSeconds * 1000
    if (buffered) this.buffered++
    if (video) {
      if (Math.abs(ms) >= Math.abs(this.videoDrift ?? 0)) this.videoDrift = ms
    } else if (Math.abs(ms) >= Math.abs(this.audioDrift ?? 0)) this.audioDrift = ms
  }

  rendered(start: number, frame: number, lagSeconds: number) {
    if (!this.active) return
    const at = performance.now()
    if (this.lastFrame !== undefined) this.dropped += Math.max(0, frame - this.lastFrame - 1)
    this.lastFrame = frame
    this.clockLag = lagSeconds * 1000
    if (this.videoDrift !== undefined && this.audioDrift !== undefined)
      this.peakAVDrift = Math.max(this.peakAVDrift ?? 0, Math.abs(this.videoDrift - this.audioDrift))
    this.renders.push({ at, ms: at - start, frame })
    retainSecond(this.renders, at, (entry) => entry.at)
  }

  read() {
    const now = this.stopTime ?? performance.now()
    retainSecond(this.renders, now, (entry) => entry.at)
    retainSecond(this.audio, now, (t) => t)
    retainSecond(this.video, now, (t) => t)
    const count = this.renders.length
    const renderMs = count ? this.renders.reduce((sum, x) => sum + x.ms, 0) / count : 0
    return {
      fps: this.renders.filter((r, i) => i === 0 || this.renders[i - 1].frame !== r.frame).length,
      renderMs,
      dropped: this.dropped,
      clockLagMs: this.clockLag,
      audioDriftMs: this.audioDrift,
      videoDriftMs: this.videoDrift,
      peakAVDriftMs: this.peakAVDrift,
      buffered: this.buffered,
      audioSeeks: this.audio.length,
      videoSeeks: this.video.length,
      totalAudioSeeks: this.totalAudio,
      totalVideoSeeks: this.totalVideo,
      waiting: this.waiting,
      stalled: this.stalled,
      underruns: this.underrunCount(),
    }
  }
}
