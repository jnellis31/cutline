import test from 'node:test'
import assert from 'node:assert/strict'
import {
  newProject,
  validate,
  findClip,
  timecode,
  atFrame,
  timelineOf,
  mediaFile,
  type Project,
  type Clip,
} from '../src/core/model'
import { applyBatch, trimClip, Conflict, revise, type Operation } from '../src/core/edits'
import { anchorsOf } from '../src/core/timing'
import { interpolate, ease, gain, sourceTime, indexTimeline, evaluate } from '../src/core/animation'
import { parseCaptions, subtitleFile } from '../src/core/captions'
import { recordedTracks } from '../src/core/capture'
import { importFeedback } from '../src/core/review'
import { makeClip, presetInfo, type Preset } from '../src/core/presets'

const batch = (p: Project, ...ops: Operation[]) =>
  applyBatch(p, { revision: p.revision, note: 'Atomic batch', operations: ops })
function setup() {
  const p = newProject('Test', { fps: 30, duration: 300 })
  p.assets.push({
    id: 'source',
    name: 'Demo.mp4',
    kind: 'video',
    width: 640,
    height: 360,
    hasAudio: true,
    duration: 60,
    file: 'media/demo.mp4',
  })
  const c: Clip = {
    id: 'screen',
    name: 'Demo',
    kind: 'video',
    assetId: 'source',
    start: 20,
    duration: 180,
    sourceStart: 3,
    speed: 1.5,
    fadeIn: 25,
    fadeOut: 14,
    audioFadeIn: 30,
    keyframes: {
      x: [
        { frame: 0, value: 40, ease: 'spring' },
        { frame: 120, value: 2000 },
      ],
      volume: [
        { frame: 0, value: 0.9 },
        { frame: 160, value: 0.3 },
      ],
    },
  }
  p.tracks[1].clips.push(c)
  return validate(p)
}
test('project validation rejects missing media, duplicates, invalid paths and unsorted keys', () => {
  const p = setup()
  for (const file of [
    'media/../a.mp4',
    'file://a.mp4',
    'media/../outside',
    'media/a/b.png',
    'media/a.mp4\n',
    'media/a\\b.png',
    '../clip.wav',
    'media/p:bad.wav',
  ])
    assert.equal(mediaFile.safeParse(file).success, false, file)
  assert.throws(() => validate({ ...p, assets: [] }), /matching/)
  assert.throws(() => validate({ ...p, width: 55 }))
  assert.throws(() => validate({ ...p, poster: 300 }), /Poster/)
  assert.throws(
    () =>
      batch(p, {
        op: 'clip.set',
        id: 'screen',
        changes: { crop: { left: 0.8, right: 0.2, top: 0, bottom: 0 } },
      }),
    /crop/,
  )
  assert.throws(() => batch(p, { op: 'clip.set', id: 'screen', changes: { duration: 6000 } }), /source/)
  assert.throws(
    () => batch(p, { op: 'marker.add', marker: { id: 'screen', name: 'test', frame: 3 } }),
    /Duplicate/,
  )
  assert.throws(
    () =>
      batch(p, {
        op: 'clip.set',
        id: 'screen',
        changes: {
          keyframes: {
            x: [
              { frame: 0, value: 0 },
              { frame: 0, value: 3 },
            ],
          },
        },
      }),
    /ascending/,
  )
  assert.throws(() => batch(p, { op: 'unknown' } as unknown as Operation))
})
test('revision, approval, locking and failed-batch rollback', () => {
  const p = setup(),
    before = structuredClone(p)
  assert.throws(
    () => applyBatch(p, { revision: 99, operations: [{ op: 'review.set', status: 'Approved' }], note: 'x' }),
    Conflict,
  )
  assert.throws(
    () =>
      batch(
        p,
        { op: 'track.set', id: 'video', changes: { locked: true } },
        { op: 'clip.remove', id: 'screen' },
      ),
    /locked/,
  )
  assert.deepEqual(p, before)
  const approved = batch(
    p,
    { op: 'review.set', status: 'Approved' },
    { op: 'comment.add', comment: { author: 'Maya', body: 'Nice.', id: 'comment', frame: 32 } },
  )
  assert.equal(approved.version, p.version)
  assert.equal(approved.revision, 1)
  assert.equal(approved.status, 'Approved')
  const edited = batch(
    approved,
    { op: 'clip.move', id: 'screen', start: 2 },
    { op: 'comment.reply', id: 'comment', reply: { author: 'Agent', body: 'Moved.' } },
    { op: 'comment.resolve', id: 'comment', resolved: true },
  )
  assert.equal(edited.version, 2)
  assert.equal(edited.status, 'In review')
  assert.equal(edited.comments[0].replies[0].body, 'Moved.')
  assert.equal(edited.comments[0].resolved, true)
  assert.throws(() =>
    batch(p, { op: 'comment.add', comment: { author: 'Reviewer', body: 'Outside', frame: p.duration } }),
  )
})
test('split, trim and retime preserve frame samples, audio and source offsets', () => {
  const p = setup(),
    c = findClip(p, 'screen')!.clip
  const split = batch(p, { op: 'clip.split', id: 'screen', frame: 93, rightId: 'right' })
  const right = findClip(split, 'right')!.clip
  assert.equal(right.animationOffset, 73)
  assert.equal(right.animationLength, 180)
  for (let f = 20; f < 200; f++) {
    const cut = findClip(split, f < 93 ? 'screen' : 'right')!.clip
    assert(Math.abs(sourceTime(c, f, p.fps) - sourceTime(cut, f, p.fps)) < 1e-8)
    assert.deepEqual(evaluate(c, p, f), evaluate(cut, split, f))
    assert.equal(gain(c, p.tracks[1], f), gain(cut, p.tracks[1], f))
  }
  const cropped = trimClip(right, 102, 149, 30)
  assert.equal(cropped.animationOffset, 82)
  assert(Math.abs(cropped.sourceStart! - sourceTime(c, 102, 30)) < 1e-8)
  assert.throws(() => trimClip(c, 10, 10, 30), /one frame/)
  assert.throws(() => trimClip({ ...c, sourceStart: 0 }, 0, 30, 30), /first source/)
  const retimed = findClip(batch(p, { op: 'clip.retime', id: 'screen', speed: 0.75 }), 'screen')!.clip
  assert.equal(retimed.duration, 360)
  assert.equal(retimed.keyframes!.x![1].frame, 240)
  assert.equal(sourceTime(c, 140, 30), sourceTime(retimed, 260, 30))
})
test('splice shifts all layers, markers, poster and review anchors. Undo restores anchor positions', () => {
  const p = batch(
    setup(),
    { op: 'project.set', changes: { poster: 134 } },
    { op: 'marker.add', marker: { id: 'removed', name: 'A', frame: 64 } },
    { op: 'marker.add', marker: { id: 'shifted', name: 'B', frame: 141 } },
    { op: 'comment.add', comment: { frame: 65, end: 180, author: 'Alex', body: 'Mic level' } },
    { op: 'clip.duplicate', id: 'screen', track: 'titles', newId: 'pip', start: 50 },
  )
  const cut = batch(p, { op: 'timeline.splice', start: 60, end: 90 })
  assert.equal(cut.duration, 270)
  assert.equal(cut.poster, 104)
  assert.equal(cut.markers.length, 1)
  assert.equal(cut.markers[0].frame, 111)
  assert.deepEqual([cut.comments[0].frame, cut.comments[0].end], [60, 150])
  for (const track of cut.tracks.slice(0, 2)) {
    const [a, b] = track.clips
    assert.equal(a.start + a.duration, 60)
    assert.equal(b.start, 60)
    const original = findClip(p, a.id)!.clip
    assert.deepEqual(evaluate(original, p, 91), evaluate(b, cut, 61))
    assert.equal(sourceTime(original, 90, p.fps), sourceTime(b, 60, p.fps))
  }
  const undone = revise(cut, timelineOf(p), 'Undo', 'Editor', undefined, anchorsOf(p))
  assert.deepEqual(undone.comments, p.comments)
  const gap = batch(p, { op: 'timeline.splice', start: 60, end: 60, insert: 21 })
  assert.equal(gap.tracks[0].clips[1].start, 81)
  assert.equal(gap.duration, p.duration + 21)
  assert.throws(
    () =>
      batch(
        p,
        { op: 'track.set', id: 'titles', changes: { locked: true } },
        { op: 'timeline.splice', start: 1, end: 2 },
      ),
    /Unlock/,
  )
  assert.throws(() => batch(p, { op: 'timeline.splice', start: 0, end: p.duration }), /one frame/)
})
test('resize keeps the wall-clock position of notes, layers and markers', () => {
  const p = batch(
    setup(),
    { op: 'comment.add', comment: { author: 'Sam', body: 'Logo', frame: 56, end: 65 } },
    { op: 'marker.add', marker: { id: 'last', name: 'Close', frame: 299 } },
  )
  const resized = batch(p, { op: 'project.resize', width: 960, height: 540, fps: 60 })
  assert.equal(resized.fps, 60)
  assert.equal(resized.duration, 600)
  assert.equal(resized.tracks[1].clips[0].keyframes!.x![1].value, 1000)
  assert.equal(resized.comments[0].frame, 112)
  assert.equal(resized.comments[0].end, 130)
  const back = batch(resized, { op: 'project.resize', fps: 24 })
  assert.equal(back.markers[0].frame, 239)
})
test('ducking generates editable keys with a merged envelope across short speech gaps', () => {
  const p = setup()
  p.tracks[2].clips = [35, 63, 140].map((start, i) => ({
    id: 'voice' + i,
    name: 'Line',
    kind: 'audio',
    start,
    duration: 20,
    assetId: 'source',
  }))
  const ducked = batch(p, {
    op: 'audio.duck',
    id: 'screen',
    sourceTrack: 'voice',
    level: 0.25,
    attack: 6,
    release: 12,
  })
  const c = findClip(ducked, 'screen')!.clip
  assert.equal(c.keyframes!.volume!.length, 8)
  assert.equal(gain(c, ducked.tracks[1], 60), 0.25)
  assert.equal(gain(c, ducked.tracks[1], 110), 1)
  assert.equal(gain(c, ducked.tracks[1], 145), 0.25)
})
test('interval index matches exhaustive lookup, ordering and exclusive ends on 5,000 clips', () => {
  const p = setup()
  let seed = 315
  const random = () => ((seed = (Math.imul(1664525, seed) + 1013904223) | 0) >>> 0) / 2 ** 32
  for (let i = 0; i < 5000; i++)
    p.tracks[i % 4].clips.push({
      id: 'c' + i,
      kind: 'shape',
      start: Math.floor(random() * 30000),
      duration: 1 + Math.floor(random() * 200),
      name: 'Dot',
    })
  const index = indexTimeline(p)
  for (let i = 0; i < 500; i++) {
    const frame = Math.floor(random() * 30500)
    const end = frame + 1 + Math.floor(random() * 500)
    assert.deepEqual(
      index.between(frame, end).map((l) => l.order),
      index.layers.filter(({ clip: c }) => c.start < end && c.start + c.duration > frame).map((l) => l.order),
    )
    assert.deepEqual(
      index.at(frame).map((l) => l.order),
      index.layers
        .filter(({ clip: c }) => c.start <= frame && c.start + c.duration > frame)
        .map((l) => l.order),
    )
  }
})
test('easing endpoints, hold, custom Bézier solving and non-drop timecodes', () => {
  assert.equal(interpolate([], 1, 0.5), 0.5)
  assert.equal(
    interpolate(
      [
        { frame: 2, value: 4, ease: 'hold' },
        { frame: 5, value: 3 },
      ],
      4,
      2,
    ),
    4,
  )
  assert(Math.abs(ease(0.5, [0.42, 0, 0.58, 1]) - 0.5) < 0.0001)
  assert(ease(0.3, 'spring') > 1)
  assert.equal(timecode(132, 30), '00:04:12')
  assert.equal(atFrame('00:00:04:12', 30), 132)
  assert.equal(atFrame('3.5', 30), 105)
  assert.equal(atFrame('512f', 23.976), 512)
  assert.throws(() => atFrame('oops', 24))
})
test('captions round trip WebVTT and SRT with Unicode, escaped characters and line breaks', () => {
  const p = setup()
  const track = parseCaptions(
    'WEBVTT\r\n\r\n00:00.200 --> 00:02.500 align:left\r\n<b>Click</b> &amp; hold\r\nمرحبا &lt;OK&gt;\n',
    p.fps,
  )
  assert.equal(track.clips[0].text, 'Click & hold\nمرحبا <OK>')
  p.tracks.unshift(track)
  for (const kind of ['vtt', 'srt'] as const) {
    const c = parseCaptions(subtitleFile(p, kind), p.fps).clips[0]
    assert.equal(c.start, 6)
    assert.equal(c.duration, 69)
    assert.equal(c.text, track.clips[0].text)
  }
  assert.throws(() => parseCaptions('bad', p.fps), /No timed cues/)
})
test('capture assembly preserves separate sources and only aligns similar durations', () => {
  const p = newProject('Take'),
    video = setup().assets[0]
  const audio = { ...video, id: 'mic', kind: 'audio' as const, duration: 5.01 }
  const take = {
    screen: { ...video, duration: 5 },
    camera: { ...video, id: 'cam', duration: 4.99 },
    microphone: audio,
  }
  const timeline = recordedTracks(p, take, { name: 'Example', position: 0, corner: 'top-left' })
  validate({ ...p, ...timeline })
  assert.equal(timeline.duration, 149)
  assert.equal(timeline.tracks.find((t) => t.name === 'Camera')?.clips[0].mask, 'ellipse')
  assert.equal(timeline.tracks.flatMap((t) => t.clips).length, 3)
  const library = recordedTracks(p, take, { name: 'Test', position: 'library' })
  assert.equal(library.tracks.flatMap((t) => t.clips).length, 0)
  assert.equal(library.assets.length, 3)
  const next = {
    screen: { ...take.screen, id: 'screen-2' },
    camera: { ...take.camera, id: 'cam-2' },
    microphone: { ...audio, id: 'mic-2' },
  }
  const film = validate({ ...p, ...timeline })
  const again = recordedTracks(film, next, { name: 'Part two', position: 'append' })
  validate({ ...film, ...again })
  assert.equal(again.tracks.length, timeline.tracks.length)
  assert.equal(again.tracks.find((t) => t.captureRole === 'camera')?.clips[1].start, 149)
  film.tracks.find((t) => t.captureRole === 'camera')!.locked = true
  const locked = recordedTracks(film, next, { name: 'Locked', position: 'append' })
  assert.equal(locked.tracks.filter((t) => t.captureRole === 'camera').length, 2)
  assert.equal(locked.tracks.find((t) => t.locked)!.clips.length, 1)
})
test('every supplied visual preset validates at 1080p and mobile sizes', () => {
  for (const [width, height] of [
    [1920, 1080],
    [720, 1280],
    [360, 202],
  ]) {
    const p = newProject('Presets', { width, height })
    for (const key of Object.keys(presetInfo) as Preset[])
      batch(p, { op: 'clip.add', track: 'titles', clip: makeClip(key, p, 0) })
  }
})
test('offline feedback cannot be applied to the wrong cut or imported twice', () => {
  const p = setup()
  const f = {
    format: 'cutline-feedback-1',
    project: p.id,
    version: p.version,
    fps: p.fps,
    notes: [{ author: 'Reviewer', frame: 42, body: 'Focus here' }],
  }
  const next = applyBatch(p, importFeedback(p, f))
  assert.equal(next.version, p.version)
  assert.equal(next.comments[0].frame, 42)
  assert.throws(() => importFeedback(next, f), /already/)
  assert.throws(() => importFeedback(p, { ...f, version: 2 }), /version/)
  assert.throws(() => importFeedback(p, { ...f, project: 'unrelated' }), /different/)
})

test('a walkthrough compiles to editable keyframes and stage-aligned graphics without overwriting motion', () => {
  const p = setup()
  const source = p.tracks[1].clips[0]
  const op: Operation = {
    op: 'walkthrough.add',
    id: 'demo',
    clip: 'screen',
    cursor: true,
    steps: [
      {
        start: 50,
        end: 110,
        x: 0.8,
        y: 0.22,
        zoom: 1.6,
        spotlight: { width: 0.1, height: 0.04 },
        click: true,
        chapter: 'Setup',
        label: 'Choose a project',
        caption: 'Open your workspace.',
      },
      { start: 120, end: 180, x: 0.15, y: 0.5, zoom: 2, chapter: 'Settings', click: true },
    ],
  }
  assert.throws(() => batch(p, op), /conflicts/)
  source.keyframes = { volume: source.keyframes!.volume }
  source.animationOffset = 10
  source.animationLength = 190
  const out = batch(p, op)
  const screen = findClip(out, 'screen')!.clip
  const focus = findClip(out, 'demo-1-focus')!.clip
  const pointer = findClip(out, 'demo-1-cursor')!.clip
  const at = evaluate(screen, p, 80)
  assert.equal(at.scale, 1.6)
  assert(Math.abs(focus.x! - (at.x + (0.8 * p.width - p.width / 2) * at.scale)) < 0.01)
  assert(Math.abs(focus.y! - (at.y + (0.22 * p.height - p.height / 2) * at.scale)) < 0.01)
  assert.equal(evaluate(pointer, p, 80).x, focus.x)
  assert.equal(evaluate(screen, p, 110).scale, 1)
  assert.deepEqual(screen.keyframes?.volume, source.keyframes.volume)
  assert.equal(out.markers[1].name, 'Settings')
  assert.match(subtitleFile(out, 'vtt'), /Open your workspace/)
  assert.throws(() => batch(p, { ...op, steps: [op.steps[0], op.steps[0]] }), /Step 2/)
  assert.throws(() => batch(p, { ...op, steps: [{ ...op.steps[1], end: 201 }] }), /Step 1/)
  const alternate = batch(out, {
    ...op,
    id: 'third',
    steps: [{ start: 110, end: 119, x: 0.5, y: 0.5, zoom: 1.2 }],
  })
  assert.equal(evaluate(findClip(alternate, 'screen')!.clip, p, 114).scale, 1.2)
  assert.equal(out.version, p.version + 1)
  assert.equal(p.markers.length, 0)
})
test('large projects give agents a compact overview and bounded, stable clip pages', async () => {
  const { projectOverview, inspectRange } = await import('../src/core/inspect')
  const p = newProject('Long lesson', { duration: 3000 })
  p.tracks[0].clips = Array.from({ length: 300 }, (_, i) => ({
    kind: 'text',
    name: 'Step',
    id: 'step' + i,
    start: 10 * i,
    duration: 10,
    text: 'Lesson ' + i,
  }))
  const report = projectOverview(validate(p))
  assert('truncated' in report && report.truncated)
  assert(JSON.stringify(report).length < 3000)
  const first = inspectRange(p, { start: 9, end: 30, limit: 2 })
  assert.equal(first.total, 3)
  assert.deepEqual(
    first.clips.map((c) => c.id),
    ['step0', 'step1'],
  )
  const next = inspectRange(p, { start: 9, end: 30, limit: 2, offset: first.nextOffset })
  assert.deepEqual(
    next.clips.map((c) => c.id),
    ['step2'],
  )
  assert.equal(next.nextOffset, undefined)
})

test('marked walkthroughs map a portrait source onto a landscape canvas and respect source identity and trims', () => {
  const p = setup()
  const screen = p.tracks[1].clips[0]
  screen.keyframes = undefined
  screen.fit = 'contain'
  p.assets[0].width = 360
  p.assets[0].height = 640
  p.markers = [
    { id: 'step', name: 'Choose a project', frame: 80, target: { x: 0, y: 0.1, assetId: 'source' } },
    { id: 'tail', name: 'Done', frame: 199, target: { x: 0.5, y: 0.5 } },
    { id: 'before', name: 'Too early', frame: 10, target: { x: 0, y: 0 } },
    { id: 'unrelated', name: 'Another take', frame: 81, target: { x: 1, y: 1, assetId: 'other' } },
    { id: 'other', name: 'Ordinary chapter', frame: 82 },
  ]
  const op = { op: 'walkthrough.fromMarkers', clip: 'screen', id: 'walk', zoom: 1, labels: true } as const
  const result = batch(p, op)
  assert.equal(result.tracks.find((t) => t.id === 'walk-pointer')?.clips.length, 2)
  const point = findClip(result, 'walk-1-click')!.clip
  assert.equal(point.x, (1920 - (360 * 1080) / 640) / 2)
  assert.equal(point.y, 0.1 * 1080)
  assert.equal(findClip(result, 'walk-1-label')!.clip.text, 'Choose a project')
  assert.equal(findClip(batch(p, { ...op, markers: ['step'] }), 'walk-2-click'), undefined)
  assert.throws(() => batch(p, { ...op, markers: ['before'] }), /outside|target markers/)
  assert.throws(() => batch(p, { ...op, markers: ['unrelated'] }), /target markers/)
  p.markers.push({ id: 'too-close', frame: 80, name: 'Crowded', target: { x: 0.3, y: 0.3 } })
  assert.throws(() => batch(p, op), /too close/)
  screen.fit = 'cover'
  assert.throws(() => batch(p, { ...op, markers: ['step'] }), /outside the visible picture/)
})
