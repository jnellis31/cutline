import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { validate, type Project, type Clip } from '../src/core/model'
import { makeClip } from '../src/core/presets'
import { applyBatch } from '../src/core/edits'
import { ffmpeg, quiet, run } from '../src/node/platform'
import { createProject } from '../src/node/store'
import { ingest, probe } from '../src/node/media'
import { render, still, renderRange } from '../src/node/render'
import { beginTake, recoverable, recordingPath, finishTake } from '../src/node/record'

async function setup(t: TestContext, withAudio = true) {
  const dir = await mkdtemp(join(tmpdir(), 'Cutline media '))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let p = await createProject(dir, 'Integration', { width: 320, height: 180, duration: 30, fps: 30 })
  if (withAudio) {
    const path = join(dir, 'tone.wav')
    await run(ffmpeg, [...quiet, '-f', 'lavfi', '-i', 'sine=frequency=550:sample_rate=48000:duration=2', path])
    const asset = await ingest(dir, path)
    p.assets.push(asset)
    p.tracks[2].clips.push({
      id: 'voiceover',
      name: 'Sound',
      assetId: asset.id,
      kind: 'audio',
      start: 0,
      duration: 30,
    })
  }
  return { dir, p }
}
async function colors(dir: string, p: Project) {
  const path = join(dir, 'colors.mp4')
  await run(ffmpeg, [
    ...quiet,
    '-f',
    'lavfi',
    '-i',
    'color=c=red:s=320x180:d=1:r=30',
    '-f',
    'lavfi',
    '-i',
    'color=c=blue:s=320x180:d=1:r=30',
    '-filter_complex',
    '[0][1]concat=n=2:v=1:a=0',
    '-c:v',
    'libx264',
    '-g',
    '15',
    '-pix_fmt',
    'yuv420p',
    path,
  ])
  const asset = await ingest(dir, path)
  assert(asset.thumbnail)
  p.assets.push(asset)
  const clip: Clip = { id: 'screen', kind: 'video', name: 'Screen', assetId: asset.id, start: 0, duration: 60 }
  p.tracks[1].clips.push(clip)
  p.duration = 60
  return clip
}
async function pixels(path: string, width: number, height: number) {
  const raw = await run(
    ffmpeg,
    [...quiet, '-i', path, '-an', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'],
    undefined,
    32 * 1024 * 1024,
  )
  return {
    frames: raw.length / (width * height * 3),
    at(frame: number, x: number, y: number) {
      const start = (frame * width * height + y * width + x) * 3
      return Array.from(raw.subarray(start, start + 3))
    },
  }
}
const red = (p: number[]) => p[0] > 210 && p[1] < 50 && p[2] < 50
const blue = (p: number[]) => p[2] > 210 && p[1] < 50 && p[0] < 50
test('6 formats encode locally, preserve expected duration and reject accidental replacement', async (t) => {
  const { dir, p } = await setup(t)
  p.tracks[0].clips.push({ ...makeClip('heading', p, 0), duration: 30, text: 'Cutline', size: 32 })
  for (const [format, codec] of [
    ['mp4', 'h264'],
    ['webm', 'vp9'],
    ['mov', 'prores'],
    ['gif', 'gif'],
    ['wav', 'pcm_s24le'],
    ['mp3', 'mp3'],
  ] as const) {
    const file = join(dir, 'out.' + format)
    const progress: number[] = []
    const out = await render(
      dir,
      validate(p),
      file,
      { format, start: 3, end: 27, height: 96, quality: 'draft' },
      ({ percent }) => progress.push(percent),
    )
    assert(out.bytes > 100)
    assert.equal(out.frames, 24)
    assert.equal(progress.at(-1), 100)
    const result = await probe(file)
    assert.equal(result.streams[0].codec_name, codec)
    if (['mov', 'mp4', 'webm'].includes(format)) assert.equal(result.streams[1].codec_type, 'audio')
    assert(Math.abs(Number(result.format.duration) - 0.8) < 0.09, format + ' length ' + result.format.duration)
    await assert.rejects(render(dir, p, file, { format }), /already exists/)
  }
  assert.throws(() => renderRange(p, { end: 32 }), /range/)
  assert.throws(() => renderRange(p, { start: 9, end: 9 }), /range/)
})
test('native and canvas paths cut at the same exact frame, including subranges and text overlays', async (t) => {
  const { dir, p } = await setup(t)
  const clip = await colors(dir, p)
  assert.equal(clip.duration, 60)
  p.tracks[0].clips.push({
    id: 'badge',
    name: 'Label',
    kind: 'shape',
    shape: 'rectangle',
    x: 160,
    y: 90,
    width: 64,
    height: 60,
    start: 29,
    duration: 3,
    color: '#ffffff',
  })
  const split = applyBatch(validate(p), {
    note: 'Slide',
    revision: 0,
    operations: [{ op: 'clip.split', id: 'screen', rightId: 'next', frame: 30 }],
  })
  for (const engine of ['auto', 'canvas'] as const) {
    const path = join(dir, engine + '.mp4')
    const out = await render(dir, split, path, { format: 'mp4', start: 20, end: 50, engine })
    assert.equal(out.pipeline, engine === 'auto' ? 'native' : 'canvas')
    const video = await pixels(path, p.width, p.height)
    assert.equal(video.frames, 30)
    assert(red(video.at(9, 6, 6)))
    assert(blue(video.at(10, 6, 6)))
    assert(red(video.at(8, 160, 90)))
    assert(video.at(9, 160, 90).every((n) => n > 230))
    assert(video.at(11, 160, 90).every((n) => n > 230))
    assert(blue(video.at(12, 160, 90)))
  }
})
test('native static camera inset preserves mask, start and end frames', async (t) => {
  const { dir, p } = await setup(t, false)
  const clip = await colors(dir, p)
  p.tracks[0].clips.push({
    ...clip,
    id: 'camera',
    sourceStart: 1,
    start: 5,
    duration: 12,
    mask: 'ellipse',
    width: 80,
    height: 80,
    x: 220,
    y: 70,
    fit: 'cover',
    strokeWidth: 2,
    stroke: '#ffffff',
    shadow: 3,
  })
  const file = join(dir, 'camera.mp4')
  const out = await render(dir, validate(p), file, { end: 25 })
  assert.equal(out.pipeline, 'native')
  const video = await pixels(file, p.width, p.height)
  assert.equal(video.frames, 25)
  assert(red(video.at(4, 220, 70)))
  assert(blue(video.at(5, 220, 70)))
  assert(blue(video.at(16, 220, 70)))
  assert(red(video.at(11, 181, 31)))
  assert(red(video.at(17, 220, 70)))
})
test('still rendering includes all requested visual effects, subtitle overrides and sketched graphics', async (t) => {
  const { dir, p } = await setup(t, false)
  const layer = p.tracks[0]
  const title = {
    ...makeClip('heading', p, 0),
    text: 'Video title',
    duration: 30,
    size: 48,
    fadeIn: 0,
    fadeOut: 0,
  }
  layer.clips = [title]
  const base = await still(dir, p, 11)
  layer.clips.push({ ...makeClip('obscure', p, 0), duration: 30 })
  const masked = await still(dir, p, 11)
  assert(!base.equals(masked))
  const read = async (png: Buffer) => {
    const img = await loadImage(png)
    const canvas = createCanvas(p.width, p.height),
      ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0)
    return ctx.getImageData(140, 70, 40, 40).data
  }
  assert.notDeepEqual(await read(base), await read(masked))
  for (const type of [
    'lower',
    'cursor',
    'arrow',
    'rectangle',
    'circle',
    'spotlight',
    'ring',
    'gradient',
  ] as const)
    layer.clips.push({ ...makeClip(type, p, 0), duration: 30 })
  const before = await still(dir, validate(p), 16)
  assert(!masked.equals(before))
  p.tracks.unshift({
    id: 'cues',
    name: 'CC',
    kind: 'captions',
    hidden: true,
    clips: [{ ...makeClip('caption', p, 0), duration: 30 }],
  })
  assert((await still(dir, validate(p), 16)).equals(before))
  assert(!(await still(dir, p, 16, { captions: true })).equals(before))
  await assert.rejects(still(dir, p, p.duration), /range/)
})
test('volume automation, delay, muted layers and resampling match expected samples', async (t) => {
  const { dir, p } = await setup(t)
  const clip = p.tracks[2].clips[0]
  Object.assign(clip, {
    speed: 1.5,
    start: 3,
    duration: 24,
    volume: 1,
    keyframes: {
      volume: [
        { frame: 0, value: 1, ease: 'hold' },
        { frame: 12, value: 0.1 },
      ],
    },
  })
  const file = join(dir, 'gain.wav')
  await render(dir, validate(p), file, { format: 'wav' })
  const pcm = await run(ffmpeg, [...quiet, '-i', file, '-ac', '1', '-ar', '48000', '-f', 'f32le', 'pipe:1'])
  const samples = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 4)
  assert.equal(samples.length, 48000)
  const rms = (a: number, b: number) =>
    Math.sqrt(samples.slice(a, b).reduce((sum, x) => sum + x * x, 0) / (b - a))
  assert(rms(0, 3000) < 0.0001)
  assert(rms(8000, 19000) > 0.04)
  assert(Math.abs(rms(8000, 19000) / rms(28000, 38000) - 10) < 0.5)
  assert(rms(45000, 48000) < 0.0001)
  p.tracks[2].muted = true
  await assert.rejects(render(dir, p, join(dir, 'muted.wav'), { format: 'wav' }), /audible/)
})
test('partial capture recovery remuxes unindexed browser chunks, commits once and cleans staging', async (t) => {
  const { dir } = await setup(t, false)
  const key = await beginTake(dir, {
    name: 'Recovered',
    position: 'append',
    sources: [{ source: 'screen', container: 'webm' }],
  })
  const bytes = await run(ffmpeg, [
    ...quiet,
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=160x90:d=1:r=30',
    '-c:v',
    'libvpx',
    '-deadline',
    'realtime',
    '-f',
    'webm',
    'pipe:1',
  ])
  const raw = join(recordingPath(dir, key), 'screen.webm')
  await writeFile(raw, bytes)
  const asset = await ingest(dir, raw)
  assert(Math.abs(asset.duration! - 1) < 0.1)
  assert.equal((await recoverable(dir)).length, 1)
  const result = await finishTake(dir, key)
  assert.equal(result.ids.length, 1)
  assert.equal(result.project.duration, 30)
  assert.equal((await recoverable(dir)).length, 0)
  await assert.rejects(finishTake(dir, key))
})
test('aborted render leaves no partial output or cached overlays on disk', async (t) => {
  const { dir, p } = await setup(t, false)
  await colors(dir, p)
  p.tracks[0].clips.push({ id: 'title', name: 'Text', text: 'Title', kind: 'text', start: 0, duration: 60 })
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    render(dir, p, join(dir, 'cancelled.mp4'), {}, undefined, controller.signal),
    /Cancelled/,
  )
  assert.deepEqual(
    (await readdir(dir)).filter((f) => f.includes('cancelled')),
    [],
  )
})
test('pause detection accounts for clip speed, offset and padding on the timeline', async (t) => {
  const { analyzeAudio } = await import('../src/node/analyze')
  const { dir, p } = await setup(t, false)
  const file = join(dir, 'pause.wav')
  await run(ffmpeg, [
    ...quiet,
    '-f',
    'lavfi',
    '-i',
    'sine=f=440:r=48000:d=3',
    '-af',
    "volume=enable='between(t,1,2)':volume=0",
    file,
  ])
  const a = await ingest(dir, file)
  p.assets.push(a)
  p.duration = 90
  p.tracks[2].clips.push({
    kind: 'audio',
    assetId: a.id,
    id: 'speech',
    name: 'Speech',
    start: 10,
    duration: 36,
    speed: 2,
    sourceStart: 0.5,
  })
  const report = await analyzeAudio(dir, validate(p), 'speech', { minimum: 0.35, padding: 0.1 })
  assert.equal(report.pauses.length, 1)
  assert(Math.abs(report.pauses[0].start - 21) <= 1)
  assert(Math.abs(report.pauses[0].end - 29) <= 1)
  assert(report.peakDb! < 0 && report.suggestedVolume > 1)
  assert.equal((await analyzeAudio(dir, p, 'speech', { minimum: 1 })).pauses.length, 0)
})

test('long edits mix many cuts and dense volume curves with bounded inputs and clean up on cancellation', async (t) => {
  const { dir, p } = await setup(t)
  const track = p.tracks[2],
    source = track.clips[0]
  const length = 100
  p.duration = length + 5
  track.clips = Array.from({ length }, (_, i) => ({
    ...source,
    id: 'sample-' + i,
    start: i + 2,
    duration: 1,
    volume: i < 50 ? 0.75 : 0.375,
    sourceStart: (i % 9) / 30,
  }))
  const channel = { ...source, id: 'channel', start: 27, duration: 15, volume: 0.75, sourceStart: 1 / 30 }
  track.clips.push(channel)
  async function read(name: string) {
    const path = join(dir, name + '.wav')
    await render(dir, validate(p), path, { format: 'wav' })
    const pcm = await run(ffmpeg, [...quiet, '-i', path, '-ac', '1', '-ar', '48000', '-f', 'f32le', 'pipe:1'])
    const samples = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 4)
    assert.equal(samples.length, Math.round((p.duration * 48000) / p.fps))
    return (a: number, b: number) => {
      const region = samples.slice(a * 1600, b * 1600)
      return Math.sqrt(region.reduce((sum, x) => sum + x * x, 0) / region.length)
    }
  }
  const rms = await read('many')
  assert(rms(0, 2) < 0.001 && rms(102, 105) < 0.001)
  assert(rms(4, 25) > 0.03)
  assert(rms(29, 40) > rms(4, 25))
  assert(Math.abs(rms(5, 24) / rms(55, 99) - 2) < 0.03)
  // A trimmed subrange may have thousands of volume keys outside the visible interval.
  track.clips = [
    {
      ...source,
      duration: 60,
      animationLength: 512,
      keyframes: {
        volume: Array.from({ length: 500 }, (_, i) => ({
          frame: i,
          value: i < 30 ? 1 : 0.25,
          ease: 'hold' as const,
        })),
      },
    },
  ]
  const dense = await read('dense')
  assert(Math.abs(dense(5, 25) / dense(35, 55) - 4) < 0.03)
  const controller = new AbortController()
  const task = render(dir, validate(p), join(dir, 'stop.wav'), { format: 'wav' }, undefined, controller.signal)
  controller.abort()
  await assert.rejects(task, /cancel/i)
  assert(!(await readdir(dir)).some((name) => name.includes('.mix') || name === 'stop.wav'))
})

test('mixed frame rates preserve the last visible source picture and exact trims', async (t) => {
  const { dir, p } = await setup(t, false)
  const file = join(dir, 'low-rate.mp4')
  await run(ffmpeg, [
    ...quiet,
    '-f',
    'lavfi',
    '-i',
    'nullsrc=s=160x90:r=10:d=1,geq=lum=20+N*20:cb=128:cr=128',
    '-c:v',
    'libx264',
    '-qp',
    '0',
    '-g',
    '5',
    file,
  ])
  const asset = await ingest(dir, file)
  p.assets.push(asset)
  p.tracks[1].clips = [
    { id: 'test', kind: 'video', assetId: asset.id, start: 0, duration: 30, name: '10fps footage' },
  ]
  const img = await loadImage(await still(dir, validate(p), 29))
  const ctx = createCanvas(p.width, p.height).getContext('2d')
  ctx.drawImage(img, 0, 0)
  assert(ctx.getImageData(20, 20, 1, 1).data[0] > 200)
  for (const engine of ['auto', 'canvas'] as const) {
    const path = join(dir, engine + '.mp4')
    await render(dir, p, path, { engine, start: 2 })
    const video = await pixels(path, p.width, p.height)
    assert.equal(video.frames, 28)
    for (let i = 0; i < 28; i++) {
      const expected = ((4 + Math.floor((i + 2) / 3) * 20) * 255) / 219
      assert(Math.abs(video.at(i, 20, 20)[0] - expected) < 6, engine + ' timed incorrectly at ' + i)
    }
    const last = join(dir, engine + '-last.mp4')
    await render(dir, p, last, { engine, start: 29 })
    const frame = await pixels(last, p.width, p.height)
    assert.equal(frame.frames, 1)
    assert(frame.at(0, 20, 20)[0] > 200)
  }
})

test('soft subtitle streams and chapter metadata stay optional, escaped and relative to the selected range', async (t) => {
  const { dir, p } = await setup(t)
  await colors(dir, p)
  const { ffprobe } = await import('../src/node/platform')
  p.markers = [
    { id: 'intro', name: 'Overview #1; step = 1', frame: 0 },
    { id: 'last', name: 'Wrap\nup', frame: 15 },
    { id: 'late', name: 'Outside', frame: 29 },
  ]
  const cue: Clip = {
    id: 'caption-a',
    kind: 'caption',
    name: 'Instruction',
    text: 'Open the window.',
    start: 0,
    duration: 40,
  }
  p.tracks.unshift(
    { id: 'english', kind: 'captions', name: 'English', hidden: true, clips: [cue] },
    {
      id: 'french',
      kind: 'captions',
      name: 'Français',
      hidden: true,
      clips: [{ ...cue, id: 'caption-b', text: 'Ouvrez la fenêtre.' }],
    },
  )
  const chapters = async (file: string) =>
    JSON.parse((await run(ffprobe, ['-v', 'error', '-show_chapters', '-of', 'json', file])).toString()).chapters
  const clean = join(dir, 'clean.mp4')
  await render(dir, validate(p), clean, { start: 3, end: 27 })
  assert.equal((await chapters(clean)).length, 0)
  assert(!(await probe(clean)).streams.some((s) => s.codec_type === 'subtitle'))
  for (const format of ['mp4', 'mov', 'webm'] as const) {
    const file = join(dir, 'titles.' + format)
    await render(dir, p, file, {
      format,
      start: 3,
      end: 27,
      chapters: true,
      embedCaptions: true,
      captionTrack: format === 'mp4' ? undefined : 'french',
    })
    const toc = await chapters(file)
    assert.equal(toc.length, 2, JSON.stringify(toc))
    assert.equal(toc[0].tags.title, 'Overview #1; step = 1')
    assert.equal(toc[1].tags.title, 'Wrap up')
    assert(Math.abs(Number(toc[1].start_time) - 0.4) < 0.02)
    const media = await probe(file)
    assert.equal(media.streams.filter((s) => s.codec_type === 'subtitle').length, format === 'mp4' ? 2 : 1)
    const extracted = await run(ffmpeg, [...quiet, '-i', file, '-map', '0:s:0', '-f', 'srt', 'pipe:1'])
    assert.match(extracted.toString(), format === 'mp4' ? /Open the window/ : /Ouvrez la fenêtre/)
    if (format === 'mp4') assert.match(extracted.toString(), /00:00:00,000 --> 00:00:00,800/)
  }
  await assert.rejects(
    render(dir, p, join(dir, 'bad.mp4'), { embedCaptions: true, captions: true }),
    /one at a time/,
  )
  await assert.rejects(render(dir, p, join(dir, 'bad.wav'), { format: 'wav', chapters: true }), /MP4/)
  await assert.rejects(render(dir, p, join(dir, 'bad.mp4'), { captionTrack: 'missing' }), /Unknown caption/)
})

test('two-pass loudness measures the selected range, including audio after visual inputs', async (t) => {
  const { dir, p } = await setup(t)
  await colors(dir, p)
  const track = p.tracks[2]
  track.clips[0].duration = 60
  track.clips[0].volume = 0.26
  const wav = join(dir, 'normalized.wav')
  const out = await render(dir, validate(p), wav, { format: 'wav', loudness: -16, start: 6, end: 48 })
  assert.equal(out.loudness?.applied, true)
  assert(out.loudness?.inputLUFS !== undefined && out.loudness.inputLUFS < -27)
  const file = join(dir, 'normalized.mp4')
  const mp4 = await render(dir, validate(p), file, { loudness: -16 })
  assert.equal(mp4.pipeline, 'native')
  const asset = await ingest(dir, file)
  p.assets.push(asset)
  track.clips[0].assetId = asset.id
  track.clips[0].volume = 1
  const again = await render(dir, validate(p), join(dir, 'measured.wav'), { format: 'wav', loudness: -16 })
  assert(
    again.loudness?.inputLUFS !== undefined && Math.abs(again.loudness.inputLUFS + 16) < 0.6,
    'Expected -16 LUFS. ' + JSON.stringify(again.loudness),
  )
  assert(Math.abs(Number((await probe(wav)).format.duration) - 1.4) < 0.001)
  track.clips[0].volume = 0
  const silent = await render(dir, validate(p), join(dir, 'silent.wav'), { format: 'wav', loudness: -16 })
  assert.equal(silent.loudness?.applied, false)
})

test('many ripple cuts stream each recording once with a frame-aligned presenter and subrange', async (t) => {
  const { dir, p } = await setup(t, false)
  const path = join(dir, 'ramp.mp4')
  await run(ffmpeg, [
    ...quiet,
    '-f',
    'lavfi',
    '-i',
    'nullsrc=s=320x180:r=30:d=4,geq=lum=20+N*1.5:cb=128:cr=128',
    '-c:v',
    'libx264',
    '-crf',
    '0',
    '-pix_fmt',
    'yuv420p',
    path,
  ])
  const asset = await ingest(dir, path)
  p.assets.push(asset)
  p.duration = 60
  for (let i = 0; i < 30; i++) {
    const c: Clip = {
      id: 'take' + i,
      kind: 'video',
      assetId: asset.id,
      name: 'Screen',
      start: i * 2,
      duration: 2,
      sourceStart: (i * 4) / 30,
    }
    p.tracks[1].clips.push(c)
    p.tracks[0].clips.push({
      ...c,
      id: 'face' + i,
      x: 160,
      y: 90,
      width: 80,
      height: 80,
      mask: 'ellipse',
      sourceStart: (1 + i * 4) / 30,
    })
  }
  for (const [start, end] of [
    [0, 60],
    [5, 45],
  ]) {
    const dest = join(dir, 'joined' + start + '.mp4')
    const out = await render(dir, validate(p), dest, { start, end, quality: 'high' })
    assert.equal(out.pipeline, 'native')
    const frames = await pixels(dest, p.width, p.height)
    assert.equal(frames.frames, end - start)
    for (let i = start; i < end; i++) {
      for (const [x, offset] of [
        [8, 0],
        [160, 1],
      ]) {
        const expected = Math.round(4 * Math.floor(i / 2) + (i % 2) + offset)
        const level = ((Math.trunc(20 + expected * 1.5) - 16) * 255) / 219
        const pixel = frames.at(i - start, x, 90)[0]
        assert(Math.abs(pixel - level) < 4, 'frame ' + i + ' at ' + x + ' wanted ' + level + ', got ' + pixel)
      }
    }
  }
})

test('streaming audio discards gaps at sample boundaries and preserves per-cut levels', async (t) => {
  const { dir, p } = await setup(t, false)
  const path = join(dir, 'source.wav')
  await run(ffmpeg, [
    ...quiet,
    '-f',
    'lavfi',
    '-i',
    'aevalsrc=0.3*sin(2*PI*300*t)*(0.25+t/8):s=48000:d=5',
    '-ac',
    '2',
    '-c:a',
    'pcm_f32le',
    path,
  ])
  const asset = await ingest(dir, path)
  p.assets.push(asset)
  p.duration = 75
  p.tracks[2].clips = Array.from({ length: 25 }, (_, i) => ({
    id: 'clip' + i,
    name: 'Mic',
    kind: 'audio',
    assetId: asset.id,
    start: 3 * i,
    duration: 3,
    sourceStart: (6 * i) / 30,
    volume: i % 2 ? 0.75 : 0.5,
  }))
  const file = join(dir, 'processed.wav')
  await render(dir, validate(p), file, { format: 'wav', start: 4, end: 74 })
  const read = async (f: string) => {
    const data = await run(ffmpeg, [...quiet, '-i', f, '-ac', '2', '-ar', '48000', '-f', 'f32le', 'pipe:1'])
    return new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4)
  }
  const before = await read(path),
    after = await read(file)
  assert.equal(after.length, 70 * 1600 * 2)
  for (let i = 0; i < after.length; i += 73) {
    const at = i + 4 * 3200,
      clip = Math.floor(at / (3 * 3200))
    const expected = before[at + clip * 3 * 3200] * (clip % 2 ? 0.75 : 0.5)
    assert(Math.abs(after[i] - expected) < 0.0001, 'wrong gain or time at ' + i)
  }
})

test('sampling a long recording produces ordered thumbnails from the full range', async (t) => {
  const { dir } = await setup(t, false)
  const path = join(dir, 'long.mp4')
  await run(ffmpeg, [
    ...quiet,
    '-f',
    'lavfi',
    '-i',
    'nullsrc=s=160x90:r=2:d=60,geq=lum=20+N*1.5:cb=128:cr=128',
    '-c:v',
    'libx264',
    '-g',
    '8',
    '-crf',
    '0',
    '-pix_fmt',
    'yuv420p',
    path,
  ])
  const asset = await ingest(dir, path)
  const img = await loadImage(join(dir, asset.thumbnail!))
  assert.equal(img.width, 144 * 12)
  const ctx = createCanvas(img.width, img.height).getContext('2d')
  ctx.drawImage(img, 0, 0)
  for (let i = 0; i < 12; i++) {
    const pixel = ctx.getImageData(144 * i + 50, 40, 1, 1).data[0]
    assert(Math.abs(pixel - ((4 + i * 15) * 255) / 219) < 6, 'thumbnail ' + i + ' is out of order.')
  }
})

test('sparse graphics match the canvas on appearance, fade, hold, transparency and removal', async (t) => {
  const { dir, p } = await setup(t)
  await colors(dir, p)
  const b: Clip = {
    kind: 'shape',
    id: 'titlebox',
    shape: 'rectangle',
    name: 'Plate',
    color: '#ffffff',
    x: 120,
    y: 90,
    width: 72,
    height: 80,
    start: 6,
    duration: 38,
    fadeIn: 4,
    fadeOut: 5,
    keyframes: {
      opacity: [
        { frame: 0, value: 0.5, ease: 'hold' },
        { frame: 17, value: 1, ease: 'hold' },
        { frame: 20, value: 0.25 },
      ],
    },
  }
  p.tracks[0].clips.push(b)
  p.tracks[0].clips.push({
    ...b,
    id: 'alert',
    color: '#00ff00',
    x: 220,
    start: 33,
    duration: 2,
    fadeIn: 0,
    fadeOut: 0,
    keyframes: undefined,
  })
  for (const [start, end] of [
    [0, 60],
    [7, 52],
    [12, 33],
  ]) {
    const outputs = []
    for (const engine of ['auto', 'canvas'] as const) {
      const path = join(dir, engine + start + '-' + end + '.mp4')
      const result = await render(dir, validate(p), path, { engine, start, end, quality: 'high' })
      if (engine === 'auto') assert.equal(result.pipeline, 'sparse')
      const file = await pixels(path, p.width, p.height)
      assert.equal(file.frames, end - start)
      outputs.push(file)
    }
    for (let frame = 0; frame < end - start; frame++)
      for (const x of [5, 120, 220]) {
        const [a, b] = outputs.map((f) => f.at(frame, x, 90))
        assert(
          a.every((v, i) => Math.abs(v - b[i]) < 10),
          'at ' + (frame + start) + ' x=' + x + ' sparse ' + a + ' versus canvas ' + b,
        )
      }
  }
})
test('sparse composition handles video keyframes, a redaction and exactly timed black gaps', async (t) => {
  const { dir, p } = await setup(t, false)
  const path = join(dir, 'slide.mp4')
  await run(ffmpeg, [
    ...quiet,
    '-f',
    'lavfi',
    '-i',
    'color=red:s=320x180:r=30:d=4,drawbox=x=140:y=70:w=40:h=40:color=green:t=fill',
    '-c:v',
    'libx264',
    '-crf',
    '0',
    path,
  ])
  const a = await ingest(dir, path)
  p.assets.push(a)
  p.duration = 160
  p.background = '#000000'
  p.tracks[1].clips.push({
    kind: 'video',
    id: 'recording',
    assetId: a.id,
    name: 'Video',
    start: 10,
    duration: 120,
    fadeIn: 3,
    fadeOut: 3,
    keyframes: {
      scale: [
        { frame: 12, value: 1, ease: 'ease' },
        { frame: 17, value: 3, ease: 'hold' },
        { frame: 28, value: 3, ease: 'ease' },
        { frame: 32, value: 1 },
      ],
    },
  })
  p.tracks[0].clips.push({
    kind: 'obscure',
    id: 'blurred',
    name: 'Blur',
    x: 160,
    y: 90,
    width: 100,
    height: 100,
    blur: 25,
    start: 80,
    duration: 6,
  })
  for (const [start, end] of [
    [0, 160],
    [39, 145],
    [22, 110],
    [22, 96],
  ]) {
    const outputs = []
    for (const engine of ['auto', 'canvas'] as const) {
      const file = join(dir, engine + start + '-' + end + '.mp4')
      const result = await render(dir, validate(p), file, { engine, start, end, quality: 'high' })
      if (engine === 'auto') {
        if (end === 96) assert.equal(result.pipeline, 'canvas')
        else {
          assert.equal(result.pipeline, 'sparse')
          assert(result.graphicsUpdates! < 44)
        }
      }
      const frames = await pixels(file, p.width, p.height)
      assert.equal(frames.frames, end - start)
      outputs.push(frames)
    }
    for (let frame = 0; frame < end - start; frame++)
      for (const x of [5, 160, 205]) {
        const [a, b] = outputs.map((f) => f.at(frame, x, 90))
        assert(
          a.every((v, i) => Math.abs(v - b[i]) < 13),
          'at ' + (frame + start) + ' x=' + x + ' sparse ' + a + ' versus canvas ' + b,
        )
      }
  }
})
test('a static slide deck streams only changed graphics and ends on its last frame', async (t) => {
  const { dir, p } = await setup(t, false)
  p.fps = 29.97
  p.duration = 100
  p.tracks[0].clips = Array.from({ length: 25 }, (_, i) => ({
    id: 'slide-' + i,
    name: 'Slide',
    kind: 'shape',
    shape: 'rectangle',
    start: 4 * i,
    duration: 4,
    color: i % 2 ? '#0000ff' : '#ff0000',
  }))
  const file = join(dir, 'cards.mp4')
  const result = await render(dir, validate(p), file, { quality: 'high' })
  assert.equal(result.pipeline, 'sparse')
  assert.equal(result.graphicsUpdates, 25)
  const frames = await pixels(file, p.width, p.height)
  assert.equal(frames.frames, 100)
  for (let i = 0; i < 100; i++)
    assert((Math.floor(i / 4) % 2 ? blue : red)(frames.at(i, 150, 70)), 'wrong slide at ' + i)
})
test(
  'static desktop ends at the recording clock, including stills and seeks inside the held tail',
  { timeout: 15000 },
  async (t) => {
    const { dir } = await setup(t, false)
    const key = await beginTake(dir, {
      name: 'Still desktop',
      position: 'append',
      sources: [{ source: 'screen', container: 'webm' }],
    })
    const raw = join(recordingPath(dir, key), 'screen.webm')
    await run(ffmpeg, [
      ...quiet,
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=320x180:d=1:r=15',
      '-c:v',
      'libvpx',
      '-deadline',
      'realtime',
      raw,
    ])
    const result = await finishTake(dir, key, undefined, [], 2.6)
    const p = result.project
    assert.equal(p.duration, 78)
    assert(Math.abs(p.assets[0].videoDuration! - 1) < 0.1)
    for (const engine of ['auto', 'canvas'] as const) {
      const path = join(dir, engine + '.mp4')
      const start = engine === 'canvas' ? 63 : 0
      await render(dir, p, path, { start, engine, audio: false })
      const movie = await pixels(path, p.width, p.height)
      assert.equal(movie.frames, 78 - start)
      assert(blue(movie.at(movie.frames - 1, 165, 100)))
    }
    const frame = await loadImage(await still(dir, p, 75, {}))
    const canvas = createCanvas(p.width, p.height)
    const ctx = canvas.getContext('2d')
    ctx.drawImage(frame, 0, 0)
    assert(blue(Array.from(ctx.getImageData(50, 50, 1, 1).data)))
  },
)

test('full-range VP8 screen colors agree in thumbnails, preview, native and canvas exports', async (t) => {
  const { dir, p } = await setup(t, false)
  const file = join(dir, 'browser.webm')
  await run(ffmpeg, [
    ...quiet,
    '-f',
    'lavfi',
    '-i',
    'color=c=0x252242:s=320x180:d=1:r=30,format=rgb24,drawbox=x=160:y=0:w=160:h=180:t=fill:c=0xff6540',
    '-vf',
    'scale=out_range=pc:out_color_matrix=bt709,format=yuv420p',
    '-c:v',
    'libvpx',
    '-b:v',
    '2M',
    '-colorspace',
    'bt709',
    '-color_range',
    'pc',
    file,
  ])
  const a = await ingest(dir, file, undefined, { proxy: 'always' })
  assert.equal(a.colorSpace, 'bt709')
  assert.equal(a.colorRange, 'pc')
  p.assets.push(a)
  p.tracks[1].clips.push({ id: 'clip', kind: 'video', name: 'Screen', assetId: a.id, start: 0, duration: 30 })
  const check = (dark: number[], accent: number[], file: string) => {
    for (const [pixel, expected] of [
      [dark, [37, 34, 66]],
      [accent, [255, 101, 64]],
    ]) {
      assert(
        pixel.slice(0, 3).every((v, i) => Math.abs(v - expected[i]) < 9),
        file + ' expected ' + expected + ' got ' + pixel,
      )
    }
  }
  const plate = async (file: string | Buffer, width: number) => {
    const img = await loadImage(file)
    const ctx = createCanvas(img.width, img.height).getContext('2d')
    ctx.drawImage(img, 0, 0)
    const rgb = (x: number) => Array.from(ctx.getImageData(x, 27, 1, 1).data)
    check(rgb(width / 4), rgb((3 * width) / 4), typeof file === 'string' ? file : 'still')
  }
  await plate(join(dir, a.thumbnail!), 144)
  await plate(await still(dir, p, 10), 320)
  const preview = await pixels(join(dir, a.proxy!), 320, 180)
  check(preview.at(0, 60, 45), preview.at(0, 240, 45), 'proxy')
  for (const engine of ['auto', 'canvas'] as const) {
    const out = join(dir, engine + '.mp4')
    const r = await render(dir, p, out, { engine, end: 8, quality: 'high' })
    assert.equal(r.pipeline, engine === 'auto' ? 'native' : 'canvas')
    const video = (await probe(out)).streams.find((s) => s.codec_type === 'video')!
    assert.equal(video.color_space, 'bt709')
    assert.equal(video.color_range, 'tv')
    const frames = await pixels(out, 320, 180)
    assert.equal(frames.frames, 8)
    check(frames.at(0, 60, 45), frames.at(0, 240, 45), engine)
  }
})
