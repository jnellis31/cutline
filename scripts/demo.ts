import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { newProject, validate, type Project, type Track, type Clip, type Comment } from '../src/core/model'
import { inspectMedia, filmstrip, peaks } from '../src/node/media'
import { demo } from '../src/node/platform'
import { registerFonts, still } from '../src/node/render'
import { brand, product } from './product'
import { writeScore } from './score'
registerFonts()
const media = join(demo, 'media')
await mkdir(join(demo, '../../tmp'), { recursive: true })
await mkdir(media, { recursive: true })
await mkdir(join(demo, 'versions'), { recursive: true })
const lengths = [7, 7, 7, 8, 6, 5]
const starts = lengths.map((_, i) => lengths.slice(0, i).reduce((sum, n) => sum + n, 0))
const file = (name: string) => join(media, name)
const rebuild = process.argv.includes('--rebuild')
await brand(file('horizon.png'))
if (rebuild || !existsSync(file('afterglow.mp3'))) await writeScore(file('afterglow.mp3'))
for (let i = 0; i < 4; i++) {
  const out = file('walkthrough-' + i + '.mp4')
  if (rebuild || !existsSync(out)) {
    console.log('Creating scene', i + 1)
    await product(i, lengths[i + 1], out)
  }
}

const labels = ['Meet Horizon', 'Overview', 'Project boards', 'Timeline view', 'Team updates', 'Get started']
const footage = ['Alpenglow', 'Dashboard', 'Board', 'Timeline', 'Updates', 'Alpenglow']
const titles = [
  'Meet Horizon',
  'All your work in one place.',
  'From idea to done.',
  'A clear path to launch.',
  'Keep everyone in the loop.',
  'Find your focus.',
]
const lines = [
  ['Meet Horizon.', 'A clearer way to bring your team’s work together.'],
  ['Start your morning with one view of every project,', 'and see what needs your attention.'],
  ['Open a board, assign a task,', 'and move work forward with a single drag.'],
  ['Switch to the timeline to see how everything fits.', 'If plans change, just move the deadline.'],
  ['Share a quick update,', 'and keep the whole team in the loop.'],
  ['Horizon.', 'Make space for your best work.'],
]
const offsets = [0.95, 0.85, 0.72, 0.7, 0.86, 0.7]
const p = newProject(
  'Horizon — Product Launch',
  { poster: 112, duration: 1200, background: '#121324' },
  'horizon',
)
async function add(assetId: string, path: string, label?: string) {
  const { asset } = await inspectMedia(file(path), assetId, path, 'media/' + path)
  if (label) asset.name = label
  if (asset.kind === 'video') {
    asset.thumbnail = 'media/' + assetId + '-strip.jpg'
    await filmstrip(file(path), join(demo, asset.thumbnail), asset.duration!)
  }
  if (asset.hasAudio) asset.peaks = await peaks(file(path), asset.duration!)
  p.assets.push(asset)
  return asset
}
await add('alps', 'alpenglow.png', 'Alpenglow.png')
await add('logo', 'horizon.png', 'Horizon symbol.png')
await add('score', 'afterglow.mp3', 'Afterglow.mp3')
const captions: Track = { id: 'subtitles', kind: 'captions', name: 'Captions', clips: [], hidden: true }
for (let i = 0; i < 6; i++) {
  const start = starts[i] * 30,
    duration = lengths[i] * 30
  const bookend = i === 0 || i === 5
  if (!bookend) await add('scene-' + i, 'walkthrough-' + (i - 1) + '.mp4', footage[i] + '.mp4')
  const voice = await add('vo-' + i, 'voice' + i + '.wav', 'Narration ' + (i + 1) + '.wav')
  const name = labels[i]
  const style: Partial<Clip> = bookend
    ? {
        emblem: 'logo',
        emblemWidth: 181,
        emblemGap: 32,
        y: 622,
        size: i === 0 ? 156 : 139,
        spacing: -7.2,
        shadow: 17,
        shadowColor: '#27173536',
        shadowY: 5,
      }
    : { y: 122, size: 75, spacing: -3.6, color: i % 2 === 1 ? '#252039' : '#ffffff' }
  p.tracks[0].clips.push({
    id: 'title-' + i,
    kind: 'text',
    name,
    start,
    duration,
    text: titles[i],
    ...style,
    weight: 600,
    enter: 'slide-up',
    fadeIn: i === 0 ? 30 : 17,
    fadeOut: 14,
    exit: 'fade',
  })
  p.tracks[1].clips.push({
    id: 'shot-' + i,
    kind: bookend ? 'image' : 'video',
    assetId: bookend ? 'alps' : 'scene-' + i,
    name: footage[i],
    start,
    duration,
    ...(bookend
      ? {
          keyframes: {
            scale: [
              { frame: 0, value: i === 0 ? 1.005 : 1.13 },
              { frame: duration - 1, value: i === 0 ? 1.065 : 1.03 },
            ],
          },
          brightness: 0.91,
        }
      : {}),
    fadeIn: i === 0 ? 12 : 7,
    fadeOut: i === 5 ? 18 : 7,
  })
  const intro = start + Math.round(offsets[i] * 30),
    length = Math.floor(voice.duration! * 30)
  p.tracks[2].clips.push({
    id: 'voice-' + i,
    name: 'Narration ' + (i + 1),
    kind: 'audio',
    assetId: voice.id,
    start: intro,
    duration: length,
    volume: 1.16,
    audioFadeIn: 2,
    audioFadeOut: 4,
  })
  const split = Math.round(length * [0.31, 0.57, 0.46, 0.52, 0.4, 0.27][i])
  for (let k = 0; k < 2; k++) {
    const text = lines[i][k]
    captions.clips.push({
      id: 'cue-' + i + '-' + k,
      name: text,
      text,
      kind: 'caption',
      size: 47,
      start: intro + (k ? split : 0),
      duration: k ? length - split : split,
    })
  }
}
p.tracks[3].clips = [
  {
    id: 'soundtrack',
    kind: 'audio',
    name: 'Afterglow',
    start: 0,
    duration: 1200,
    assetId: 'score',
    volume: 0.38,
    audioFadeOut: 36,
    keyframes: {
      volume: [
        { frame: 0, value: 0.58, ease: 'ease' },
        { frame: 35, value: 0.34 },
        { frame: 1160, value: 0.34, ease: 'ease' },
        { frame: 1199, value: 0.5 },
      ],
    },
  },
]
p.tracks.unshift(captions)
const ago = (mins: number) => new Date(Date.now() - 60000 * mins).toISOString()
const comments: Comment[] = [
  {
    id: 'note-intro',
    createdAt: ago(128),
    author: 'Maya Chen',
    frame: 92,
    version: 3,
    body: 'Love this opening. Can we hold the title for a beat longer before the cut?',
    resolved: false,
    replies: [
      {
        id: 'reply-intro',
        createdAt: ago(114),
        author: 'Noah Davis',
        body: 'Agreed. An extra half second should do it.',
      },
    ],
  },
  {
    id: 'note-screen',
    createdAt: ago(54),
    author: 'Alex Morgan',
    frame: 369,
    version: 3,
    body: 'Let’s zoom in on the dashboard here so the numbers are easier to read.',
    resolved: false,
    replies: [],
  },
  {
    id: 'note-music',
    createdAt: ago(26),
    author: 'Jade Wilson',
    frame: 818,
    version: 3,
    body: 'The music is a little loud under the voiceover. Could we bring it down a bit?',
    resolved: false,
    replies: [],
  },
]
const save = async (path: string, proj: Project) =>
  writeFile(path, JSON.stringify(validate(proj), null, 2) + '\n')
const v1 = structuredClone(p)
v1.versionNote = 'First assembly'
v1.tracks[0].clips = []
v1.tracks[1].clips[0].text = 'Introducing Horizon'
v1.tracks[1].clips[0].emblem = undefined
v1.tracks[2].clips[0].keyframes = undefined
v1.tracks[3].clips = []
v1.versionAt = v1.updatedAt = ago(2200)
v1.versionAuthor = 'Maya Chen'
await save(join(demo, 'versions', '1.json'), v1)
const v2 = structuredClone(p)
v2.version = 2
v2.revision = 1
v2.versionAt = v2.updatedAt = ago(1460)
v2.versionAuthor = 'Alex Morgan'
v2.versionNote = 'Added narration and title animation'
v2.tracks[1].clips[0].text = 'Introducing Horizon'
v2.tracks[1].clips[0].size = 132
v2.tracks[4].clips = []
await save(join(demo, 'versions', '2.json'), v2)
p.version = 3
p.revision = 5
p.comments = comments
p.updatedAt = ago(26)
p.versionAt = ago(180)
p.versionAuthor = 'Alex Morgan'
p.versionNote = 'Refined intro and added music'
await save(join(demo, 'project.json'), p)
await mkdir(join(demo, '../../tmp'), { recursive: true })
await writeFile(join(demo, '../../tmp/hero.png'), await still(demo, p, p.poster!, { height: 720 }))
console.log('Demo ready')
