import { createCanvas, loadImage } from '@napi-rs/canvas'
import { cp, mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { demo, root } from '../../src/node/platform'
import { applyBatch, type Batch } from '../../src/core/edits'
import { validate, type Project, type Clip, type Key } from '../../src/core/model'
import { ingest } from '../../src/node/media'
import { readProject, update, pack } from '../../src/node/store'
import { evaluate, interpolate } from '../../src/core/animation'
import { render, still } from '../../src/node/render'
import { subtitleFile } from '../../src/core/captions'
import { makeClip } from '../../src/core/presets'
import { fps, narration, tourDir } from './story'
import type { TourLog, Motion } from './capture'

const width = 1600,
  height = 900
// A procedural backdrop and a high-resolution copy of this application's own logomark.
async function cards() {
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#131419'
  ctx.fillRect(0, 0, width, height)
  for (const [x, y, r, color] of [
    [150, 100, 1040, '#46314b'],
    [1390, 790, 800, '#71392e'],
    [790, 360, 760, '#18151e'],
  ] as const) {
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r)
    grad.addColorStop(0, color)
    grad.addColorStop(1, color + '00')
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, width, height)
  }
  for (let i = 0; i < 19; i++) {
    ctx.lineWidth = 1.6
    ctx.strokeStyle = '#ff916836'
    ctx.beginPath()
    ctx.moveTo(375, 1030 + i * 10)
    ctx.bezierCurveTo(1090, 410 + i * 31, 1260, 1160 + i * 22, 1720, 230 + i * 24)
    ctx.stroke()
    ctx.strokeStyle = '#b89bff28'
    ctx.beginPath()
    ctx.moveTo(-90, 720 - i * 19)
    ctx.bezierCurveTo(270, -260 + i * 28, 560, 380 - i * 21, 920, -125 - i * 18)
    ctx.stroke()
  }
  const path = join(tourDir, 'intro.png')
  await writeFile(path, await canvas.encode('png'))
  const icon = createCanvas(360, 360)
  const svg = (await readFile(join(root, 'public/brand/cutline.svg'), 'utf8')).replace(
    'viewBox=',
    'width="360" height="360" viewBox=',
  )
  icon.getContext('2d').drawImage(await loadImage(Buffer.from(svg)), 0, 0, 360, 360)
  const mark = join(tourDir, 'mark.png')
  await writeFile(mark, await icon.encode('png'))
  return { path, mark }
}

function projectPointer(p: Project, screen: Clip, log: TourLog) {
  const unique = Array.from(new Map(log.cursor.map((m) => [m.frame, m])).values())
  const curve = (key: 'x' | 'y'): Key[] =>
    unique.map((point) => ({ frame: point.frame, value: point[key], ease: 'ease-in-out' }))
  const x = curve('x'),
    y = curve('y')
  const map = (m: Motion) => {
    const pose = evaluate(screen, p, m.frame)
    return { x: pose.x + (m.x - width / 2) * pose.scale, y: pose.y + (m.y - height / 2) * pose.scale }
  }
  const keyframes: { x: Key[]; y: Key[]; scale: Key[] } = { x: [], y: [], scale: [] }
  for (let frame = log.start; frame < log.duration; frame++) {
    const point = map({ frame, x: interpolate(x, frame, 0), y: interpolate(y, frame, 0) })
    const last = frame - log.start
    for (const key of ['x', 'y'] as const) {
      const keys = keyframes[key]
      const value = +point[key].toFixed(2)
      if (keys.at(-1)?.value !== value) {
        if (keys.length && keys.at(-1)!.frame < last - 1)
          keys.push({ frame: last - 1, value: keys.at(-1)!.value })
        keys.push({ frame: last, value })
      }
    }
  }
  for (const click of log.clicks) {
    const frame = click.frame - log.start
    keyframes.scale.push(
      { frame: frame - 3, value: 1, ease: 'ease' },
      { frame, value: 0.76, ease: 'ease-out' },
      { frame: frame + 6, value: 1 },
    )
  }
  const cursor: Clip = {
    id: 'pointer',
    name: 'Pointer path',
    kind: 'cursor',
    start: log.start,
    duration: p.duration - log.start,
    width: 32,
    height: 32,
    shadow: 4,
    fadeIn: 14,
    fadeOut: 29,
    keyframes,
  }
  const clicks: Clip[] = log.clicks.map((m, i) => {
    const duration = 17
    const position = (key: 'x' | 'y') =>
      Array.from({ length: duration }, (_, i) => ({ frame: i, value: map({ ...m, frame: m.frame + i })[key] }))
    return {
      ...makeClip('ring', p, m.frame),
      id: 'click-' + i,
      name: 'Click ' + (i + 1),
      ...map(m),
      duration,
      strokeWidth: 4,
      color: '#ff805a',
      width: 63,
      height: 63,
      fadeOut: 12,
      keyframes: {
        x: position('x'),
        y: position('y'),
        scale: [
          { frame: 0, value: 0.25, ease: 'ease-out' },
          { frame: 16, value: 1.22 },
        ],
      },
    }
  })
  p.tracks.unshift(
    { id: 'mouse', kind: 'overlay', name: 'Pointer', clips: [cursor] },
    { id: 'clicks', kind: 'overlay', name: 'Clicks', clips: clicks },
  )
}

export async function editTour() {
  const source = join(tourDir, 'take')
  const dir = await mkdtemp(join(tourDir, 'edit-'))
  await cp(source, dir, { recursive: true })
  const log: TourLog = JSON.parse(await readFile(join(source, 'tour-log.json'), 'utf8'))
  const { voice, lines, duration } = await narration()
  const p = await readProject(dir)
  const { path, mark } = await cards()
  const [guide, music, background, brand] = await Promise.all([
    ingest(dir, voice, 'Instructor.wav'),
    ingest(dir, join(demo, 'media', 'afterglow.mp3'), 'Afterglow.mp3'),
    ingest(dir, path, 'Opening.png'),
    ingest(dir, mark, 'Cutline.png'),
  ])
  p.assets.push(guide, music, background, brand)
  const screen = p.tracks.find((t) => t.kind === 'video')!.clips[0]
  Object.assign(screen, {
    start: log.start,
    duration: duration - log.start,
    fadeIn: 16,
    fadeOut: 28,
    name: 'Review session',
  })
  p.markers = p.markers.map((mark) => ({ ...mark, frame: mark.frame + log.start }))
  p.markers.unshift({ id: 'welcome', name: 'Welcome', frame: 0, color: '#ff8262' })
  p.name = 'Record and review a software demo'
  p.duration = duration
  p.poster = 70
  p.background = '#141318'
  const titles = p.tracks.find((t) => t.id === 'titles')!.clips
  const introEnd = log.start + 16
  const title = (
    id: string,
    start: number,
    text: string,
    size: number,
    y: number,
    spacing: number,
    color = '#ffffff',
  ): Clip => ({
    id,
    name: text,
    kind: 'text',
    text,
    start,
    duration: introEnd - start,
    size,
    y,
    spacing,
    color,
    weight: 600,
    fadeIn: 18,
    fadeOut: 15,
    enter: 'slide-up',
  })
  titles.push(
    {
      id: 'opening',
      name: 'Ribbons',
      kind: 'image',
      assetId: background.id,
      start: 0,
      duration: introEnd,
      fadeOut: 15,
      keyframes: {
        scale: [
          { frame: 0, value: 1.08, ease: 'ease-out' },
          { frame: introEnd - 1, value: 1 },
        ],
      },
    },
    {
      id: 'logo',
      name: 'Cutline',
      kind: 'image',
      assetId: brand.id,
      x: 710,
      y: 294,
      width: 54,
      height: 54,
      start: 2,
      duration: introEnd - 2,
      fadeIn: 16,
      fadeOut: 15,
      enter: 'pop',
    },
    { ...title('brand', 2, 'Cutline', 43, 294, -2.1), x: 832, enter: 'fade' },
    title('headline', 7, 'Record & review', 128, 443, -6.7),
    title('subtitle', 16, 'A software walkthrough', 46, 567, -1.3, '#ffc0a8'),
  )
  p.tracks.find((t) => t.kind === 'audio')!.clips = lines.map(({ title, start, duration, source }, i) => ({
    id: 'narration-' + i,
    name: title,
    kind: 'audio',
    assetId: guide.id,
    start,
    duration,
    sourceStart: source / fps,
    volume: 1.16,
    audioFadeIn: 1,
    audioFadeOut: 2,
  }))
  const score = p.tracks.find((t) => t.kind === 'music')!
  const first = Math.floor(music.duration! * fps)
  score.clips = [
    {
      id: 'score-a',
      kind: 'audio',
      name: 'Afterglow 1',
      start: 0,
      duration: first,
      assetId: music.id,
      volume: 0.18,
      audioFadeIn: 15,
      audioFadeOut: 15,
    },
    {
      id: 'score-b',
      kind: 'audio',
      name: 'Afterglow 2',
      start: first - 17,
      duration: duration - first + 17,
      assetId: music.id,
      volume: 0.18,
      audioFadeIn: 15,
      audioFadeOut: 40,
    },
  ]
  const step = (start: number, end: number, x: number, y: number, zoom: number) => ({ start, end, x, y, zoom })
  const guided: Batch = {
    revision: p.revision,
    author: 'Studio agent',
    note: 'Follow the reviewer through the dashboard edit',
    operations: [
      {
        op: 'walkthrough.add',
        id: 'demo',
        clip: screen.id,
        steps: [
          step(181, 354, 0.5, 0.5, 1.32),
          step(381, 449, 0.255, 0.84, 1.38),
          step(461, 545, 0.82, 0.44, 1.48),
          step(561, 627, 0.89, 0.92, 1.44),
          step(632, 735, 0.38, 0.405, 1.33),
          step(745, 896, 0.88, 0.89, 1.48),
          step(1006, 1160, 0.86, 0.23, 1.43),
          step(1360, 1442, 0.86, 0.76, 1.38),
          step(1496, 1588, 0.842, 0.295, 1.32),
          step(1621, 1773, 0.5, 0.5, 1.34),
          step(1847, duration - 14, 0.5, 0.5, 1.33),
        ],
      },
    ],
  }
  const out = applyBatch(validate(p), guided)
  const finishedScreen = out.tracks.find((t) => t.kind === 'video')!.clips[0]
  projectPointer(out, finishedScreen, log)
  out.tracks.unshift({
    id: 'transcript',
    kind: 'captions',
    name: 'English',
    hidden: true,
    clips: lines.flatMap((l) => l.captions),
  })
  const project = await update(dir, () => validate(out))
  console.log('Edited', dir, project.duration, 'frames')
  await writeFile(join(tourDir, 'latest.txt'), dir)
  return { project, dir }
}

export async function tour() {
  if (process.argv.includes('--capture')) await (await import('./capture')).capture()
  const { project, dir } = await editTour()
  if (process.argv.includes('--samples')) {
    const samples = join(tourDir, 'samples')
    await mkdir(samples, { recursive: true })
    for (const frame of [
      65, 167, 288, 406, 502, 607, 701, 806, 930, 1100, 1260, 1320, 1401, 1507, 1700, 1892,
    ]) {
      await writeFile(
        join(samples, String(frame).padStart(4, '0') + '.png'),
        await still(dir, project, frame, { height: 360 }),
      )
    }
  }
  if (process.argv.includes('--export')) {
    const folder = process.env.CUTLINE_TOUR_OUTPUT ?? join(root, 'releases')
    const path = join(folder, 'Cutline-tour')
    await mkdir(folder, { recursive: true })
    await render(dir, project, path + '.mp4', {
      quality: 'high',
      chapters: true,
      embedCaptions: true,
      loudness: -16,
    })
    await pack(dir, path + '.zip', false)
    await writeFile(path + '.vtt', subtitleFile(project, 'vtt'), { flag: 'wx' })
  }
}
