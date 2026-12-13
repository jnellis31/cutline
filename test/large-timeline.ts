import { strict as assert } from 'node:assert'
import { cp, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type Page } from 'playwright-core'
import { demo } from '../src/node/platform'
import { readProject } from '../src/node/store'
import { newProject, validate, type Clip } from '../src/core/model'

export async function largeTimelineTest(page: Page, project: string, url: string, output: string) {
  const dest = join(project, '.projects', 'long-test')
  await cp(demo, dest, { recursive: true })
  const p = await readProject(dest)
  const background = p.tracks.find((t) => t.kind === 'video')!.clips[0]
  const music = p.tracks.find((t) => t.kind === 'music')!.clips[0]
  p.duration = 2 * 3600 * 30
  const total = 18000,
    segment = p.duration / total
  p.poster = p.duration / 2
  p.name = 'Two hour training'
  p.comments = []
  p.markers = []
  p.tracks = [
    {
      kind: 'titles',
      id: 'titles',
      name: 'Steps',
      clips: Array.from({ length: total }, (_, i): Clip => ({
        id: 'step' + i,
        start: segment * i,
        duration: segment,
        kind: 'text',
        text: 'Step ' + i,
        name: 'Step ' + i,
        size: 80,
        color: '#ffffff',
      })),
    },
    {
      kind: 'video',
      id: 'video',
      name: 'Background',
      clips: [
        {
          id: 'cover',
          kind: 'image',
          name: 'Background',
          assetId: background.assetId,
          start: 0,
          duration: p.duration,
        },
      ],
    },
    {
      kind: 'music',
      id: 'music',
      name: 'Music',
      clips: Array.from({ length: p.duration / music.duration }, (_, i) => ({
        ...music,
        start: i * music.duration,
        id: 'score' + i,
      })),
    },
  ]
  await writeFile(join(dest, 'project.json'), JSON.stringify(validate(p)))
  const started = performance.now()
  await page.goto(new URL('/edit?project=long-test', url).href)
  await page.locator('.track-overview').waitFor({ timeout: 20000 })
  const loaded = performance.now()
  assert((await page.locator('.clip').count()) < 500)
  await page.getByLabel('Timeline zoom').press('End')
  await page.waitForFunction(() => document.querySelector('.timeline-scroll')!.scrollLeft > 500000)
  await page.locator('.track-titles .clip').first().waitFor()
  const stat = () =>
    page.evaluate(() => ({
      mounted: document.querySelectorAll('.clip').length,
      ticks: document.querySelectorAll('.tick').length,
      widths: Array.from(document.querySelectorAll<HTMLCanvasElement>('.filmstrip,.waveform')).map(
        (c) => c.width,
      ),
      offset: document.querySelector('.timeline-scroll')!.scrollLeft,
    }))
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll<HTMLCanvasElement>('.filmstrip')).some((c) => c.width > 500),
  )
  const before = await stat()
  assert(before.mounted > 5 && before.mounted < 110)
  assert(before.ticks > 5 && before.ticks < 100)
  assert(before.widths.length && before.widths.every((w) => w <= 8192))
  await page.locator('.timeline-scroll').evaluate((el) => {
    el.scrollLeft += 52500
  })
  await page.waitForFunction(() => document.querySelector('.timeline-scroll')!.scrollLeft > 800000)
  await page.locator('[aria-label="Step 9625 clip"]').waitFor()
  const now = await stat()
  assert(now.offset > before.offset)
  const track = await page.locator('.track-titles').boundingBox()
  assert(track)
  await page.mouse.click(800, track.y + track.height / 2)
  await page.screenshot({ path: join(output, 'zoomed.png') })
  await page.getByLabel('Fit timeline (0)').click()
  await page.locator('.track-overview').waitFor()
  const click = (name: string) =>
    page.getByRole('button', { name, exact: true }).first().click({ timeout: 15000 })
  await click('Add or edit marker (K)')
  await page
    .getByRole('dialog')
    .getByRole('textbox', { name: /^Name at/ })
    .fill('Long edit')
  await click('Add marker')
  await page.locator('.timeline-marker[title^="Long edit"]').waitFor({ timeout: 15000 })
  const restore = page.waitForResponse(
    (r) => r.url().endsWith('/versions/' + p.version + '/restore') && r.request().method() === 'POST',
    { timeout: 15000 },
  )
  await click('Undo (Ctrl Z)')
  const response = await restore
  assert(response.ok())
  const bytes = response.request().postDataBuffer()!.byteLength
  assert(bytes < 512)
  await page.locator('.timeline-marker[title^="Long edit"]').waitFor({ state: 'detached', timeout: 15000 })
  const after = await readProject(dest)
  assert.equal(after.version, p.version + 2)
  assert.equal(after.versionNote, 'Undo edit')
  assert.equal(after.markers.length, 0)
  assert.equal(after.tracks[0].clips.length, total)
  await click('Redo (Ctrl Shift Z)')
  await page.locator('.timeline-marker[title^="Long edit"]').waitFor({ timeout: 15000 })
  const redone = await readProject(dest)
  assert.equal(redone.versionNote, 'Redo edit')
  assert.equal(redone.markers[0].name, 'Long edit')
  console.log(
    '✓ long timeline undo request ' +
      bytes +
      ' bytes for ' +
      Buffer.byteLength(JSON.stringify(p)) +
      ' bytes of project data',
  )
  console.log(
    '✓ two-hour timeline with ' +
      total +
      ' titles loaded in ' +
      Math.round(loaded - started) +
      'ms, ' +
      now.mounted +
      ' clip nodes at maximum zoom',
  )
}

export async function transcriptTest(page: Page, project: string, url: string, output: string) {
  const dest = join(project, '.projects', 'transcript')
  const count = 7200
  const lesson = newProject('Two hour transcript', {
    duration: count * 30,
    fps: 30,
    tracks: ['English', 'Español'].map((name, n) => ({
      kind: 'captions',
      hidden: n !== 0,
      name,
      id: n ? 'es' : 'en',
      clips: Array.from({ length: count }, (_, i) => ({
        id: 'cue_' + n + '_' + i,
        start: 30 * i,
        duration: 30,
        kind: 'caption',
        name: (n ? 'Paso ' : 'Step ') + i,
        text: (n ? 'Paso ' : 'Step ') + i,
      })),
    })),
  })
  await mkdir(dest, { recursive: true })
  await writeFile(join(dest, 'project.json'), JSON.stringify(lesson))
  await page.goto(new URL('/edit?project=transcript', url).href)
  const click = (name: string) =>
    page.getByRole('button', { name, exact: true }).first().click({ timeout: 15000 })
  await click('Edit')
  await click('Captions')
  await page.getByText('14400 cues', { exact: true }).waitFor()
  const rows = page.locator('.caption-row')
  const field = (name: string) => page.getByRole('textbox', { name: 'Caption ' + name, exact: true })
  await field('Step 0').waitFor()
  const mounted = await rows.count()
  assert(mounted > 1 && mounted < 25)
  await page.getByLabel('Transcript track').selectOption('en')
  await page.getByText('7200 cues', { exact: true }).waitFor()
  const vtt = await page.getByRole('link', { name: 'VTT' }).getAttribute('href')
  assert(vtt && vtt.endsWith('/captions/vtt?track=en'))
  const subtitles = await (await page.request.get(new URL(vtt, url).href)).text()
  assert(subtitles.startsWith('WEBVTT') && subtitles.includes('Step 7199') && !subtitles.includes('Paso'))
  const search = page.getByRole('textbox', { name: 'Find in transcript' })
  await search.fill('Paso')
  await page.getByText('No matching cues').waitFor()
  await search.fill('step 7199')
  assert.equal(await rows.count(), 1)
  await click('Select cue range')
  await page.locator('.time-now', { hasText: '01:59:59:00' }).waitFor()
  await click('Clear transcript search')
  await click('Find cue at playhead')
  await field('Step 7199').waitFor()
  await page
    .locator('.caption-row')
    .filter({ has: field('Step 7197') })
    .getByRole('button', { name: 'Select cue range' })
    .click({ modifiers: ['Shift'] })
  await page.locator('.time-now', { hasText: '01:59:57:00' }).waitFor()
  await click('Selection options')
  await page.getByText('01:59:57:00 – 02:00:00:00', { exact: true }).waitFor()
  await click('Clear playback range')
  await page.screenshot({ path: join(output, 'transcript.png') })
  const last = field('Step 7199')
  await last.fill('Final instruction')
  const scroll = page.locator('.transcript')
  await scroll.evaluate((panel) => {
    panel.scrollTop = 0
  })
  await field('Step 0').waitFor()
  assert.equal(await last.inputValue(), 'Final instruction')
  assert(await last.evaluate((el) => el === document.activeElement))
  assert((await rows.count()) < 25)
  const saved = page.waitForResponse(
    (r) => r.url().endsWith('/transcript/edit') && r.request().method() === 'POST',
    { timeout: 15000 },
  )
  await search.focus()
  assert((await saved).ok())
  await page.locator('.version-chip', { hasText: 'v2' }).waitFor({ timeout: 15000 })
  await click('Find cue at playhead')
  await field('Final instruction').waitFor()
  await click('Undo (Ctrl Z)')
  await last.waitFor({ timeout: 15000 })
  assert.equal(await last.inputValue(), 'Step 7199')
  console.log(
    '✓ ' +
      count * 2 +
      ' cues across two languages, ' +
      mounted +
      ' rows on open, search, sidecar, selection, preserved focus and undo',
  )
}
