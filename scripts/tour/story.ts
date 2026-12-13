import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { createProject, readProject } from '../../src/node/store'
import { root } from '../../src/node/platform'
import { synthesize } from '../../src/node/speech'
import { invariant, type Clip } from '../../src/core/model'

export const tourDir = join(root, 'tmp', 'tour')
export const fps = 30
export const story = [
  ['Record and review', 'Here’s how to record and review a software demo in Cutline.'],
  [
    'Choose sources',
    'Start with Record. Choose your screen, microphone, and camera, then preview your sources before recording.',
  ],
  [
    'Review the timeline',
    'Each source gets its own track. In Review, select a comment’s timecode to jump straight to that frame.',
  ],
  ['Annotate a frame', 'Choose the pencil, select an arrow, and point to the detail you want changed.'],
  ['Send a comment', 'Ask for a specific edit and send your note. The drawing stays with the frame.'],
  [
    'Review a proposal',
    'A connected agent can propose edits without changing your current cut. Open the Agent tab to review the proposal.',
  ],
  ['Compare versions', 'Select a timed change. Switch between Before and After to compare the same moment.'],
  ['Apply the edit', 'Apply the edits to create a new version. You can always return to an earlier cut.'],
  [
    'Collect feedback',
    'To collect feedback offline, open Share and create a review file. Anyone with the file can watch and send back notes.',
  ],
  ['Export', 'When you’re ready, export an M P four for your training library.'],
] as const
type Line = { title: string; start: number; source: number; duration: number; captions: Clip[] }
export async function narration() {
  const dir = join(tourDir, 'speech')
  await mkdir(tourDir, { recursive: true })
  const script = story.map(([, line]) => line).join('\n')
  const hash = join(tourDir, 'script.txt')
  if (!existsSync(hash)) {
    const empty = await createProject(dir, 'Tour voice', { duration: 10, width: 1600, height: 900, fps })
    const result = await synthesize(dir, empty, {
      text: script,
      voice: 'af_heart',
      speed: 1.045,
      name: 'Guide',
    })
    invariant(result.captions, 'Expected script captions')
    await writeFile(hash, script)
  }
  invariant(
    (await readFile(hash, 'utf8')) === script,
    'Clear tmp/tour/speech and tmp/tour/script.txt after changing the script.',
  )
  const project = await readProject(dir)
  const cues = project.tracks.find((t) => t.kind === 'captions')!.clips
  let i = 0,
    playhead = 13
  const lines: Line[] = []
  for (const [title, text] of story) {
    const captions: Clip[] = []
    let current = ''
    const source = cues[i].start
    while (current.length < text.length && i < cues.length) {
      const cue = cues[i++]
      current += (current ? ' ' : '') + cue.text
      const display = cue.text!.replace('M P four', 'MP4')
      captions.push({ ...cue, name: display, text: display, start: cue.start - source + playhead })
    }
    invariant(text === current, 'Unexpected caption grouping at ' + title)
    const end = cues[i]?.start ?? project.duration
    lines.push({ title, start: playhead, source, duration: end - source, captions })
    playhead += end - source + 10
  }
  const voice = join(dir, project.assets[0].file)
  return { voice, lines, duration: playhead + 28 }
}
