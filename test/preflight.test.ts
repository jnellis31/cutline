import { test } from 'node:test'
import assert from 'node:assert/strict'
import { newProject, type Clip } from '../src/core/model'
import { preflight } from '../src/core/preflight'
import { ExportQueue } from '../src/node/jobs'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

function fixture() {
  const p = newProject('Course', { duration: 90 })
  p.assets.push({
    id: 'screen',
    kind: 'video',
    name: 'Screen',
    file: 'media/screen.mp4',
    hasAudio: true,
    width: 1080,
    height: 720,
    duration: 10,
  })
  const clip: Clip = { id: 'intro', kind: 'video', assetId: 'screen', name: 'Start', start: 0, duration: 30 }
  p.tracks[1].clips = [clip, { ...clip, id: 'outro', start: 31, duration: 58 }]
  p.comments = [
    {
      id: 'first',
      frame: 7,
      end: 14,
      createdAt: p.updatedAt,
      author: 'Colin',
      body: 'Revise the title',
      resolved: false,
      version: 1,
      replies: [],
    },
  ]
  return p
}
test('preflight finds single-frame gaps, checks cropped ranges, and pages review threads without mutating the cut', () => {
  const p = fixture(),
    original = structuredClone(p)
  const report = preflight(p)
  assert.equal(report.counts.threads, 1)
  assert.equal(report.counts.warnings, 2)
  assert.deepEqual(
    report.findings.map((f) => [f.frame, f.end]),
    [
      [7, 15],
      [30, 31],
      [89, 90],
    ],
  )
  assert.equal(preflight(p, { start: 8, end: 12 }).findings[0].frame, 8)
  assert.equal(preflight(p, { limit: 1, offset: 1 }).nextOffset, 2)
  assert.equal(preflight(p, { start: 15, end: 30 }).counts.total, 0)
  assert.deepEqual(p, original)
  p.tracks[1].hidden = true
  assert.equal(preflight(p).findings[0].code, 'picture-gap')
  assert.equal(preflight(p).counts.soundClips, 2)
  p.tracks[1].muted = true
  assert.deepEqual(
    preflight(p, { start: 20, picture: false, requireApproval: true }).findings.map((f) => f.code),
    ['approval', 'no-audio'],
  )
  assert.throws(() => preflight(p, { start: 90 }), /nonempty range/)
})
test('preflight handles independent language streams, readable durations and partial cue exports', () => {
  const p = fixture()
  const cue: Clip = { id: 'en', name: 'English', kind: 'caption', text: 'Open', start: 32, duration: 30 }
  p.tracks.push(
    { name: 'English', id: 'titles-en', kind: 'captions', clips: [cue] },
    {
      name: 'French',
      id: 'titles-fr',
      hidden: true,
      kind: 'captions',
      clips: [{ ...cue, id: 'fr', text: 'Ouvrir' }],
    },
  )
  assert.equal(preflight(p, { start: 31, end: 70 }).counts.total, 0)
  assert.equal(preflight(p, { start: 31, end: 70, captions: 'all' }).findings[0].code, 'caption-overlap')
  assert.equal(preflight(p, { start: 31, end: 70, captions: 'visible' }).counts.cues, 1)
  assert.equal(
    preflight(p, { start: 31, end: 70, captions: 'off', requireCaptions: true }).findings[0].code,
    'no-captions',
  )
  assert.equal(
    preflight(p, { start: 60, end: 70, captionTrack: 'titles-fr' }).findings[0].code,
    'caption-speed',
  )
  assert.throws(() => preflight(p, { captionTrack: 'unknown' }), /Unknown caption/)
})
test(
  'exports release snapshots as soon as the worker takes over or a queued job is cancelled',
  { timeout: 30000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'Cutline queue '))
    const q = new ExportQueue()
    t.after(async () => {
      q.close()
      await rm(dir, { recursive: true, force: true })
    })
    const p = newProject('Test export', { width: 160, height: 90, duration: 4 })
    const first = await q.submit(dir, p, { audio: false })
    const second = await q.submit(dir, p, { audio: false })
    assert.equal(q.jobs.get(first.id)?.task, undefined)
    assert(q.jobs.get(second.id)?.task)
    q.cancel(second.id)
    assert.equal(second.state, 'cancelled')
    assert.equal(q.jobs.get(second.id)?.task, undefined)
    while (q.running) await delay(30)
    assert.equal(first.state, 'done', first.error)
    assert((await stat(q.jobs.get(first.id)!.file)).size > 0)
    await assert.rejects(stat(q.jobs.get(second.id)!.file), /ENOENT/)
  },
)

test('file checks decode output, flag black and silent intervals, and verify expected streams', async (t) => {
  const { audit, exportFile, recentExports } = await import('../src/node/audit')
  const { mkdir } = await import('node:fs/promises')
  const { ffmpeg, run, quiet } = await import('../src/node/platform')
  const dir = await mkdtemp(join(tmpdir(), 'Encoded video '))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const dest = join(dir, 'exports')
  await mkdir(dest)
  const file = join(dest, 'An export.mp4')
  await run(ffmpeg, [
    ...quiet,
    '-f',
    'lavfi',
    '-i',
    'color=black:s=192x108:r=15:d=2',
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=48000:cl=stereo:d=2',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    file,
  ])
  const check = await audit(file, { frames: 32, silence: 1, freeze: 1, loudness: -16, requireCaptions: true })
  assert.equal(check.video?.frames, 30)
  assert.equal(check.audio?.codec, 'aac')
  assert.deepEqual(check.alerts.map((a) => a.kind).sort(), [
    'black',
    'captions',
    'frames',
    'freeze',
    'loudness',
    'silence',
  ])
  const files = await recentExports(dir)
  assert.equal(files.length, 1)
  assert.equal(file, await exportFile(dir, files[0].name))
  await assert.rejects(exportFile(dir, '../An export.mp4'))
  await assert.rejects(exportFile(dir, 'C:\\other.mp4'))
  const clip = join(dest, 'No speech.wav')
  await run(ffmpeg, [...quiet, '-i', file, '-vn', clip])
  const audio = await audit(clip, { silence: 0 })
  assert.equal(audio.count, 0)
  assert.equal(audio.video, undefined)
  await assert.rejects(audit(clip, {}, AbortSignal.abort()), /Cancelled/)
})
