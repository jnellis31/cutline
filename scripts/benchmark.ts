import { join } from 'node:path'
import { tmpdir, cpus, totalmem } from 'node:os'
import { performance } from 'node:perf_hooks'
import { mkdtemp, rm } from 'node:fs/promises'
import { indexTimeline } from '../src/core/animation'
import { validate, type Project, type Clip } from '../src/core/model'
import { demo, ffmpeg, run } from '../src/node/platform'
import { readProject } from '../src/node/store'
import { filmstrip, probe } from '../src/node/media'
import { render, type RenderOptions } from '../src/node/render'

const args = process.argv.slice(2)
const full = args.includes('--full')
const output = await mkdtemp(join(tmpdir(), 'cutline-benchmark-'))
const base = await readProject(demo)
const report: { machine: object; index?: object; thumbnails?: object; renders: unknown[] } = {
  machine: {
    os: process.platform,
    arch: process.arch,
    cpus: cpus().length,
    model: cpus()[0].model,
    ramGiB: +(totalmem() / 2 ** 30).toFixed(1),
    node: process.version,
    ffmpeg: (await run(ffmpeg, ['-version'])).toString().split('\n')[0],
  },
  renders: [],
}
async function trial(name: string, p: Project, opts: RenderOptions = {}) {
  const path = join(output, name + '.mp4')
  const settings: RenderOptions = { quality: 'standard', format: 'mp4', ...opts }
  const start = performance.now()
  const result = await render(demo, validate(p), path, settings)
  const elapsed = (performance.now() - start) / 1000
  const media = await probe(path)
  const seconds = Number(media.format.duration)
  if (Math.abs(seconds - result.seconds) > 1 / p.fps + 0.02)
    throw new Error('Wrong encoded duration for ' + name)
  const metrics = {
    name,
    pipeline: result.pipeline,
    graphicsUpdates: result.graphicsUpdates,
    size: [result.width, result.height],
    frames: result.frames,
    seconds,
    elapsed: +elapsed.toFixed(3),
    fps: +(result.frames / elapsed).toFixed(2),
    realtime: +(seconds / elapsed).toFixed(2),
    bytes: result.bytes,
  }
  console.error('Finished ' + name + ' in ' + metrics.elapsed + 's')
  report.renders.push(metrics)
}
try {
  let seed = 49
  const random = () => ((seed = (Math.imul(1664525, seed) + 1013904223) | 0) >>> 0) / 2 ** 32
  const timeline = structuredClone(base)
  const clips = 50000,
    seeks = 100000
  const content: Clip[] = Array.from({ length: clips }, (_, i) => ({
    id: 'clip' + i,
    kind: 'shape',
    name: 'Dot',
    start: i * 20,
    duration: 15 + Math.floor(random() * 130),
  }))
  timeline.tracks = [{ ...base.tracks[0], clips: content }]
  timeline.duration = clips * 20 + 180
  const begin = performance.now()
  const index = indexTimeline(timeline)
  const ready = performance.now()
  let found = 0
  for (let i = 0; i < seeks; i++) found += index.at(Math.floor(random() * timeline.duration)).length
  const done = performance.now()
  report.index = {
    clips,
    seeks,
    found,
    buildMs: +(ready - begin).toFixed(2),
    meanQueryMicroseconds: +(((done - ready) * 1000) / seeks).toFixed(3),
  }
  const footage = structuredClone(base)
  const screen = footage.tracks.find((t) => t.kind === 'video')!.clips[1]
  screen.fadeIn = screen.fadeOut = 0
  footage.tracks.find((t) => t.kind === 'titles')!.hidden = true
  const range = { start: screen.start, end: screen.start + screen.duration }
  const long = join(output, 'meeting.mp4')
  const input = footage.assets.find((asset) => asset.id === screen.assetId)!
  await run(ffmpeg, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-stream_loop',
    '16',
    '-i',
    join(demo, input.file),
    '-c',
    'copy',
    long,
  ])
  const duration = Number((await probe(long)).format.duration)
  const beganStrip = performance.now()
  await filmstrip(long, join(output, 'strip.jpg'), duration)
  report.thumbnails = { seconds: duration, count: 12, elapsedMs: Math.round(performance.now() - beganStrip) }
  await trial('Screen recording', footage, range)
  const camera: Clip = {
    ...screen,
    assetId: 'scene-2',
    id: 'inset',
    fit: 'cover',
    mask: 'ellipse',
    x: 1690,
    y: 850,
    width: 310,
    height: 310,
    shadow: 10,
    stroke: '#ffffff',
    strokeWidth: 4,
  }
  footage.tracks.unshift({ id: 'camera', kind: 'overlay', name: 'Camera', clips: [camera] })
  await trial('Screen and presenter layout', footage, range)
  const instruction = structuredClone(footage)
  instruction.tracks.unshift({
    id: 'instruction',
    kind: 'titles',
    name: 'Training',
    clips: [0, 1, 2].map((i) => ({
      id: 'instruction-' + i,
      name: 'Notes',
      kind: 'text',
      text: ['Review your dashboard', 'Open the project', 'Check the timeline'][i],
      start: range.start + 8 + i * 62,
      duration: 55,
      size: 46,
      background: '#141415fa',
      y: 850,
      fadeIn: 5,
      fadeOut: 5,
      enter: 'slide-up',
    })),
  })
  await trial('Presenter with animated instructions', instruction, range)
  if (full)
    await trial('Presenter with instructions, canvas reference', instruction, { ...range, engine: 'canvas' })
  const recut = structuredClone(footage)
  const length = 70
  for (const role of ['video', 'camera', 'music']) {
    const track = recut.tracks.find((t) => t.id === role)!
    const source = track.clips[role === 'video' ? 1 : 0]
    track.clips = Array.from({ length }, (_, i) => ({
      ...source,
      id: role + '-' + i,
      start: range.start + 2 * i,
      duration: 2,
      sourceStart: (3 * i) / recut.fps,
    }))
  }
  await trial('Screen and presenter after 70 cuts', recut, {
    start: range.start,
    end: range.start + 2 * length,
  })
  await trial('Animated product video', base, full ? {} : { height: 540, start: 120, end: 360 })
  console.log(JSON.stringify(report, null, 2))
} finally {
  await rm(output, { recursive: true, force: true })
}
