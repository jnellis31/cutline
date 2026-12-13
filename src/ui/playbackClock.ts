import { clamp } from '../core/primitives'

export type Range = { start: number; end: number }

// All times here are seconds on a single clock. Only the canvas rounds down
// to a frame. Audio starts, trims, speed changes and loop boundaries do not.
export class PlaybackClock {
  readonly framesPerSecond: number
  readonly length: number

  constructor(
    readonly origin: number,
    readonly initial: number,
    readonly fps: number,
    readonly rate: number,
    readonly range: Range,
    readonly loop: boolean,
  ) {
    this.framesPerSecond = fps * rate
    this.length = range.end - range.start
  }

  time(frame: number, cycle: number) {
    return this.origin + (frame + cycle * this.length - this.initial) / this.framesPerSecond
  }

  position(now: number) {
    const absolute = this.initial + Math.max(0, now - this.origin) * this.framesPerSecond
    if (absolute < this.range.end) return { frame: absolute, cycle: 0, ended: false }
    if (!this.loop) return { frame: this.range.end - 1, cycle: 0, ended: true }
    const cycle = Math.floor((absolute - this.range.start) / this.length)
    return { frame: absolute - cycle * this.length, cycle, ended: false }
  }
}

// Corrections for streaming players use continuous media time, not the
// timestamp of a delayed animation callback or the previous painted frame.
export class MediaDrift {
  private since = 0
  private severeSince?: number
  private direction = 0
  private lastJump = -Infinity
  private recovering = false

  reset() {
    this.since = 0
    this.direction = 0
    this.severeSince = undefined
    this.lastJump = -Infinity
    this.recovering = false
  }

  follow(error: number, now: number, audible: boolean) {
    const distance = Math.abs(error)
    if (distance < 0.045) {
      this.direction = 0
      this.severeSince = undefined
      this.recovering = false
      return { speed: 1, seek: false }
    }
    if (this.direction !== Math.sign(error)) {
      this.direction = Math.sign(error)
      this.since = now
      this.severeSince = undefined
    }
    if (distance > 0.5) this.severeSince ??= now
    else this.severeSince = undefined
    const severe = this.severeSince === undefined ? 0 : now - this.severeSince
    // A buffering stall must never turn into a seek on every frame.
    // Require recovery before allowing a second hard jump in audible media.
    if (
      audible
        ? severe >= 1 && !this.recovering && now - this.lastJump >= 5
        : now - this.since >= 0.04 && now - this.lastJump >= 0.25
    ) {
      this.lastJump = now
      this.recovering = true
      this.direction = 0
      return { speed: 1, seek: true }
    }
    // Changing playbackRate on a silent WebKit video can flush the decoder.
    // Leave it running and drop late frames. An audible stream instead uses
    // a small pitch-preserving speed correction for sustained minor drift.
    const correct = audible && now - this.since >= 0.25
    return { speed: correct ? 1 + Math.sign(error) * 0.02 : 1, seek: false }
  }
}

export function playbackRate(rate: number) {
  return clamp(rate, 0.0625, 16)
}
