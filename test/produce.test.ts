import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, mkdir, writeFile, mkdtemp, rm, readdir, copyFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { demo, ffmpeg, ffprobe, quiet, run } from '../src/node/platform'
import { produce } from '../src/node/produce'
import { readProject, unpack, verifyFiles } from '../src/node/store'
import { speechReady } from '../src/node/speech'

async function fresh(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'Production '))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
const brief = { schemaVersion: 1, name: 'New workspace', width: 320, height: 180, fps: 30 }
test('one brief produces a portable editable video, switchable subtitles, chapters and offline review', async (t) => {
  const dir = await fresh(t)
  const out = join(dir, 'New project')
  const spec = JSON.parse(await readFile(join(demo, '..', 'training.json'), 'utf8'))
  const result = await produce({ ...spec, ...brief, fps: 10 }, join(demo, '..'), out, {
    render: true,
    pack: true,
    review: true,
    quality: 'draft',
  })
  assert.equal(result.frames, 200)
  const p = await readProject(out)
  assert.deepEqual(
    p.markers.map((m) => m.frame),
    [0, 30, 100, 170],
  )
  assert.equal(p.tracks.find((t) => t.id === 'captions')?.clips.length, 4)
  assert.equal(p.tracks.find((t) => t.id === 'screen')?.clips[0].keyframes?.scale?.length, 4)
  assert(p.tracks.find((t) => t.id === 'music')?.clips[0].keyframes?.volume?.length)
  const { files } = result
  assert.match(await readFile(files.subtitles, 'utf8'), /one view of every project/)
  const info = JSON.parse(
    (
      await run(ffprobe, ['-v', 'error', '-show_streams', '-show_chapters', '-of', 'json', files.movie])
    ).toString(),
  )
  assert.equal(info.chapters.length, 4)
  assert(info.streams.some((s: { codec_name: string }) => s.codec_name === 'mov_text'))
  assert.match(await readFile(files.review, 'utf8'), /New workspace/)
  const moved = await unpack(files.archive, join(dir, 'Moved'))
  assert.deepEqual(moved, p)
  await verifyFiles(join(dir, 'Moved'), moved)
  await assert.rejects(produce(spec, demo, out), /new directory/)
})
test('retimed multi-source take scenes reuse input media and carry the right chapter positions', async (t) => {
  const dir = await fresh(t),
    take = join(dir, 'my take')
  await mkdir(take)
  const sources = ['screen', 'camera', 'microphone'].map((source) => ({ source, container: 'mp4' }))
  await writeFile(
    join(take, 'take.json'),
    JSON.stringify({
      name: 'How to',
      position: 'append',
      sources,
      marks: [
        { name: 'Open', seconds: 1.25, target: { x: 0.28, y: 0.7 } },
        { name: 'Later', seconds: 2.5 },
      ],
    }),
  )
  for (const name of ['screen', 'camera'])
    await copyFile(join(demo, 'media', 'walkthrough-0.mp4'), join(take, name + '.mp4'))
  await run(ffmpeg, [
    ...quiet,
    '-i',
    join(demo, 'media', 'voice0.wav'),
    '-c:a',
    'aac',
    join(take, 'microphone.mp4'),
  ])
  const scene = {
    type: 'take',
    file: 'my take',
    in: 1,
    out: 2,
    duration: 2,
    corner: 'top-left',
    cursor: true,
    steps: [{ start: 0.3, end: 1.6, x: 0.52, y: 0.7, click: true }],
  }
  const { files } = await produce({ ...brief, scenes: [scene, scene] }, dir, join(dir, 'lesson'))
  const p = await readProject(dirname(files.project))
  assert.equal(p.assets.length, 3)
  assert.equal(p.duration, 120)
  assert.deepEqual(
    p.markers.map((m) => m.frame),
    [15, 75],
  )
  const camera = p.tracks.find((t) => t.id === 'camera')!
  assert(camera.clips[0].x! < 160)
  for (const id of ['screen', 'camera', 'microphone']) {
    const clips = p.tracks.find((t) => t.id === id)!.clips
    assert.equal(clips[1].speed, 0.5)
    assert.equal(clips[1].sourceStart, 1)
    assert.equal(clips[1].start, 60)
  }
  const guided = await produce(
    { ...brief, scenes: [{ ...scene, steps: undefined, guide: { labels: true, zoom: 1.7 } }] },
    dir,
    join(dir, 'guided'),
  )
  const edit = await readProject(dirname(guided.files.project))
  assert.equal(edit.markers[0].frame, 15)
  assert.equal(edit.markers[0].target?.x, 0.28)
  assert.equal(edit.tracks.find((t) => t.id === 'screen')!.clips[0].keyframes?.scale?.[1].value, 1.7)
  assert.equal(edit.tracks.find((t) => t.id === 'labels')!.clips[0].text, 'Open')
  assert.deepEqual((await readdir(join(dir, 'lesson'))).sort(), ['inbox', 'media', 'project.json'])
})
test('invalid media, caption conflicts and cancellation clean staging without touching source files', async (t) => {
  const dir = await fresh(t),
    out = join(dir, 'lesson')
  const scene = {
    type: 'clip',
    file: 'media/walkthrough-0.mp4',
    duration: 1,
    voiceover: { file: 'media/voice0.wav' },
  }
  await assert.rejects(produce({ ...brief, scenes: [scene] }, demo, out), /Narration lasts/)
  await assert.rejects(produce({ ...brief, scenes: [{ ...scene, out: 50 }] }, demo, out), /out points/)
  await assert.rejects(
    produce(
      {
        ...brief,
        scenes: [
          {
            ...scene,
            duration: 5,
            captions: 'test.vtt',
            steps: [{ start: 0, end: 1, x: 0, y: 0, caption: 'Open' }],
          },
        ],
      },
      demo,
      out,
    ),
    /single caption/,
  )
  await assert.rejects(
    produce({ ...brief, scenes: [scene] }, demo, out, { signal: AbortSignal.abort() }),
    /abort/,
  )
  assert.deepEqual(await readdir(dir), [])
})
test(
  'a scripted title sizes itself to the generated voice and timed captions',
  { skip: !speechReady(), timeout: 90000 },
  async (t) => {
    const dir = await fresh(t),
      out = join(dir, 'script')
    await produce(
      {
        ...brief,
        scenes: [
          {
            type: 'card',
            title: 'First steps',
            voiceover: {
              text: 'Welcome. Let us create a new board, then invite a few people to the workspace.',
            },
          },
        ],
      },
      dir,
      out,
    )
    const p = await readProject(out)
    const voice = p.tracks.find((t) => t.id === 'voice')!.clips[0]
    assert(voice.duration > 0 && voice.duration < p.duration)
    assert(p.tracks.find((t) => t.id === 'captions')!.clips[0].text!.includes('Welcome'))
  },
)
