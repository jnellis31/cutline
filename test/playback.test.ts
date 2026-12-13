import test from 'node:test'
import assert from 'node:assert/strict'
import { MediaDrift, PlaybackClock, playbackRate } from '../src/ui/playbackClock'
import { PlaybackDiagnostics } from '../src/ui/playbackDiagnostics'

function near(actual: number, expected: number) {
  assert(Math.abs(actual - expected) < 1e-8, actual + ' ≠ ' + expected)
}

test('the audio clock skips late frames and preserves the fractional position of a range loop', () => {
  const range = { start: 45, end: 105 }
  const clock = new PlaybackClock(10, 85.5, 30, 1.5, range, true)
  assert.deepEqual(clock.position(9), { frame: 85.5, cycle: 0, ended: false })
  near(clock.position(10.3).frame, 99)
  const late = clock.position(13.2)
  assert.equal(late.cycle, 3)
  near(late.frame, 49.5)
  near(clock.time(late.frame, late.cycle), 13.2)
  const playback = new PlaybackClock(10, 45, 30, 0.5, range, false)
  near(playback.position(10.5).frame, 52.5)
  assert.deepEqual(playback.position(14), { frame: 104, cycle: 0, ended: true })
  assert.equal(playbackRate(0.001), 0.0625)
  assert.equal(playbackRate(32), 16)
})

test('streamed audio tolerates timing noise and makes at most one seek until recovery', () => {
  const audio = new MediaDrift()
  const unchanged = { speed: 1, seek: false }
  for (let i = 0; i < 500; i++) assert.deepEqual(audio.follow(i % 2 ? 0.03 : -0.04, i / 30, true), unchanged)
  assert.deepEqual(audio.follow(0.1, 17, true), unchanged)
  assert.deepEqual(audio.follow(0.1, 17.3, true), { speed: 1.02, seek: false })
  assert.equal(audio.follow(0.9, 20, true).seek, false)
  assert.equal(audio.follow(0.1, 20.3, true).seek, false)
  assert.equal(audio.follow(0.9, 21, true).seek, false)
  assert.equal(audio.follow(0.9, 22, true).seek, true)
  for (let i = 0; i < 500; i++) assert.equal(audio.follow(0.9, 22 + i / 30, true).seek, false)
  assert.deepEqual(audio.follow(0, 40, true), unchanged)
  audio.follow(-0.7, 41, true)
  assert.equal(audio.follow(-0.7, 42, true).seek, true)
  audio.reset()
  assert.deepEqual(audio.follow(-0.7, 43, true), unchanged)
})

test('a silent video may jump forward without the same correction on an audible player', () => {
  const video = new MediaDrift()
  const audio = new MediaDrift()
  for (const stream of [video, audio]) assert(!stream.follow(0.19, 1, stream === audio).seek)
  assert(video.follow(0.19, 1.09, false).seek)
  assert(!audio.follow(0.19, 1.09, true).seek)
  assert(!video.follow(0.19, 1.18, false).seek)
})

test('diagnostics count real output underruns where available and keep the last sample on pause', () => {
  const stats = new PlaybackDiagnostics()
  const output = { playbackStats: { underrunEvents: 4 } }
  stats.start(output as unknown as AudioContext)
  stats.rendered(performance.now(), 2, 0)
  stats.rendered(performance.now(), 2, 0)
  stats.rendered(performance.now(), 5, 0.02)
  stats.seek(true)
  stats.seek(false)
  stats.buffering('waiting')
  stats.buffering('stalled')
  stats.discontinuity()
  stats.source(false, 0, true)
  stats.source(false, 0.02)
  stats.source(true, -0.01)
  stats.rendered(performance.now(), 40, 0.015)
  output.playbackStats.underrunEvents += 2
  stats.stop()
  stats.seek(false)
  const sample = stats.read()
  assert.equal(sample.underruns, 2)
  assert.equal(sample.fps, 3)
  assert.equal(sample.buffered, 1)
  assert.equal(sample.dropped, 2)
  assert.equal(sample.clockLagMs, 15)
  assert.equal(sample.videoDriftMs, -10)
  assert.equal(sample.peakAVDriftMs, 30)
  assert.equal(sample.audioDriftMs, 20)
  assert.equal(sample.audioSeeks, 1)
  assert.equal(sample.videoSeeks, 1)
  assert.equal(sample.waiting, 1)
  assert.equal(sample.stalled, 1)
  stats.start()
  assert.equal(stats.read().underruns, undefined)
  assert.equal(stats.read().totalAudioSeeks, 0)
  assert.equal(stats.read().peakAVDriftMs, undefined)
  stats.seek(true, true)
  assert.equal(stats.read().totalVideoSeeks, 1)
  assert.equal(stats.read().totalAudioSeeks, 1)
})
