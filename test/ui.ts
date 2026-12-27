import { chromium } from 'playwright-core'
import { strict as assert } from 'node:assert'
import { existsSync } from 'node:fs'
import { cp, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { serve } from '../src/node/server'
import { demo, root } from '../src/node/platform'
import { readProject } from '../src/node/store'
import { probe } from '../src/node/media'
import { propose, listProposals } from '../src/node/proposals'
import { largeTimelineTest, transcriptTest } from './large-timeline'
import { playbackTest } from './playback'
import { offlineReviewTest } from './offline-review'
import { speechReady } from '../src/node/speech'
import { offlineCaptureTest, captureTest } from './recording'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { uid, type Project } from '../src/core/model'

const output = join(root, 'test-results')
const project = join(output, 'test-' + uid('ui'))
await mkdir(output, { recursive: true })
await cp(demo, project, { recursive: true })
const app = await serve({ project, port: 0 })
const executablePath = [
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find((p) => p && existsSync(p))
const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
  ],
})
const errors: string[] = []
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })
async function tab() {
  const page = await context.newPage()
  page.setDefaultTimeout(6500)
  page.on('pageerror', (e) => {
    errors.push(e.message)
    console.error('Page error', e)
  })
  page.on('response', async (r) => {
    if (r.status() >= 400) {
      console.error('HTTP error', r.status(), r.url(), (await r.text().catch(() => '')).slice(0, 250))
      errors.push(r.status() + ' ' + r.url())
    }
  })
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error('Browser', msg.text().slice(0, 500))
  })
  return page
}
const page = await tab()
const button = (name: string) => page.getByRole('button', { name, exact: true })
const click = (name: string) => button(name).first().click()
const shot = async (name: string) => {
  await page.evaluate(() => document.fonts.ready)
  await delay(180)
  await page.screenshot({ path: join(output, name + '.png') })
}
const projectNow = () => readProject(project)
async function saved(check: (p: Project) => boolean) {
  const start = Date.now()
  while (Date.now() - start < 5500) {
    const p = await projectNow()
    if (check(p)) return p
    await delay(55)
  }
  throw new Error('Project did not update. ' + String(check))
}
async function seeViewer() {
  await page.waitForFunction(() => {
    const c = document.querySelector('.display canvas') as HTMLCanvasElement
    if (!c) return false
    const a = c.getContext('2d')!.getImageData(c.width / 3, c.height / 3, 1, 1).data
    return a[0] + a[1] + a[2] > 135
  })
}
async function run() {
  await page.goto(app.url)
  await seeViewer()
  await shot('review')
  await click('Playback settings')
  await page.getByText('Playback diagnostics', { exact: true }).click()
  await page.locator('.playback-diagnostics').getByText('Audio seeks').waitFor()
  await click('Close playback diagnostics')
  assert.equal(await page.locator('.comment-card').count(), 3)
  // First play can start the browser audio service. Wait for observed frame
  // advance instead of a fixed delay on machines with a cold audio device.
  const initialTime = await page.locator('.time-now').innerText()
  await button('Play (Space)').first().click({ timeout: 15000 })
  await page.waitForFunction(
    (time) =>
      !!document.querySelector('.time-now') && document.querySelector('.time-now')!.textContent !== time,
    initialTime,
  )
  await click('Pause (Space)')
  assert.notEqual(await page.locator('.time-now').innerText(), initialTime)
  await page.locator('.comment-copy .time-tag').nth(1).click()
  assert.equal(await page.locator('.time-now').innerText(), '00:12:09')
  await seeViewer()
  await shot('dashboard')
  await click('Show captions (C)')
  await shot('subtitles')
  await click('Hide captions (C)')
  await click('Next frame (→)')
  assert.equal(await page.locator('.time-now').innerText(), '00:12:10')
  await click('Draw on frame')
  const surface = await page.locator('.draw-layer').boundingBox()
  assert(surface)
  await click('Arrow')
  await page.mouse.move(surface.x + 100, surface.y + 146)
  await page.mouse.down()
  await page.mouse.move(surface.x + 245, surface.y + 213, { steps: 10 })
  await page.mouse.up()
  await click('Finish drawing')
  await page.getByLabel('Add a comment', { exact: true }).fill('Please enlarge these numbers.')
  await click('Send comment (Enter)')
  const after = await saved((p) => p.comments.length === 4)
  assert.equal(after.comments[3].frame, 370)
  assert.equal(after.comments[3].annotations?.[0].type, 'arrow')
  await page.getByText('Please enlarge these numbers.', { exact: false }).waitFor()
  await shot('drawing')
  const note = page.locator('.comment-card').filter({ hasText: 'Please enlarge' })
  await note.getByRole('button', { name: 'Reply', exact: true }).click()
  await note.getByRole('textbox').fill('A reply to the reviewer')
  await note.getByRole('textbox').press('Enter')
  await saved((p) => p.comments[3].replies.length === 1)
  await note.getByRole('button', { name: 'Resolve comment' }).click()
  const version = await saved((p) => p.comments[3].resolved)
  assert.equal(version.version, 3)
  console.log('✓ playback, seeking, captions, annotation, threaded comments')
  assert.equal(await button('Agent').count(), 0)
  await click('Share')
  const sheet = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Download feedback frames' }).click()
  const sheetFile = join(output, 'feedback-frames.png')
  await (await sheet).saveAs(sheetFile)
  assert.equal((await probe(sheetFile)).streams[0].codec_name, 'png')
  await click('Close')
  await click('Project menu')
  await click('MCP…')
  const field = page.getByLabel('Project URL')
  const url = new URL(await field.inputValue())
  assert.equal(url.origin, new URL(app.url).origin)
  await page.evaluate(() => {
    let text = ''
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        async writeText(value: string) {
          text = value
        },
        async readText() {
          return text
        },
      },
    })
  })
  await click('Copy URL')
  await button('Copied').waitFor()
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), url.href)
  await click('Close')
  const client = new Client({ name: 'ui-test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(url))
  async function call(name: string, args: Record<string, unknown>) {
    const response = await client.callTool({ name, arguments: args })
    assert(!response.isError, JSON.stringify(response.content).slice(0, 300))
    return response.content as { data?: string }[]
  }
  await call('inspect_clip', { id: 'title-0' })
  await page.locator('.clip.agent-focus').waitFor()
  assert.equal(await page.locator('.time-now').innerText(), '00:00:00')
  await click('Follow agent')
  await call('preview_frame', { frame: 90, height: 90 })
  await page.getByText('Previewing frame 90', { exact: true }).waitFor()
  assert.equal(await page.locator('.time-now').innerText(), '00:00:00')
  await click('Follow agent')
  await call('preview_frame', { frame: 112, height: 180 })
  await page.getByText('Previewing frame 112', { exact: true }).waitFor()
  await shot('mcp-live')
  const animation = {
    revision: version.revision,
    note: 'Animate the opening title',
    operations: [{ op: 'clip.set', id: 'title-0', changes: { enter: 'pop', fadeIn: 21 } }],
  }
  const frame = await call('preview_frame', { batch: animation, frame: 15, height: 180 })
  const draft = page.getByAltText('Unsaved agent preview')
  await draft.waitFor()
  const image = await draft.evaluate(async (el: HTMLImageElement) => {
    await el.decode()
    return Array.from(new Uint8Array(await (await fetch(el.src)).arrayBuffer()))
  })
  assert.equal(Buffer.from(image).toString('base64'), frame[1].data)
  assert.equal((await projectNow()).revision, version.revision)
  await click('Next frame (→)')
  await draft.waitFor({ state: 'detached' })
  await call('propose_edits', { batch: animation })
  const proposals = page.getByRole('button', { name: /^Proposals.*1$/ })
  await proposals.click()
  await click('Review proposal')
  await shot('agent-preview')
  assert.equal((await projectNow()).version, 3)
  await click('Apply edits')
  const agent = await saved((p) => p.version === 4)
  assert.equal(agent.tracks[1].clips[0].enter, 'pop')
  await click('Undo (Ctrl Z)')
  const undo = await saved((p) => p.version === 5)
  assert.equal(undo.tracks[1].clips[0].enter, 'slide-up')
  await click('Redo (Ctrl Shift Z)')
  await saved((p) => p.version === 6)
  await page.locator('.version-chip').click()
  await page.locator('.version-button').last().click()
  await page.getByText('Restore version', { exact: true }).waitFor()
  await shot('history')
  await click('Compare with current')
  await page.getByLabel('Compare versions').waitFor()
  await click('End comparison')
  await click('Return to current')
  await click('Back to comments')
  console.log('✓ preview, apply, undo, redo, history')
  const revision = (await projectNow()).revision
  await propose(project, {
    revision,
    note: 'Tighten the opening title',
    author: 'Studio agent',
    operations: [{ op: 'clip.set', id: 'title-0', changes: { text: 'Welcome to Horizon' } }],
  })
  await proposals.click()
  await click('Review proposal')
  await click('Before')
  await page.getByText('Original cut', { exact: false }).first().waitFor()
  await click('After')
  await shot('proposal')
  await click('Split view')
  const divider = page.getByRole('slider', { name: 'Compare versions' })
  await divider.waitFor()
  await divider.press('Shift+ArrowRight')
  assert.equal(await divider.getAttribute('aria-valuenow'), '60')
  await delay(300)
  await page.locator('.toast').waitFor({ state: 'detached' })
  await shot('comparison')
  const beforeCompare = await page.locator('.time-now').innerText()
  await click('Play (Space)')
  await delay(320)
  await click('Pause (Space)')
  assert.notEqual(beforeCompare, await page.locator('.time-now').innerText())
  await click('After')
  await divider.waitFor({ state: 'detached' })
  assert.equal((await projectNow()).revision, revision)
  await click('Apply edits')
  await saved((p) => p.revision === revision + 1)
  await proposals.waitFor({ state: 'detached' })
  assert.equal((await listProposals(project, true))[0].state, 'accepted')
  await propose(project, {
    revision: revision + 1,
    note: 'Remove the music',
    operations: [{ op: 'track.remove', id: 'music' }],
  })
  await proposals.click()
  await click('Decline')
  await page.getByLabel('Feedback for agent').fill('Please keep the music and lower the volume.')
  await click('Decline proposal')
  await page.getByText('Decision saved for the agent', { exact: true }).waitFor()
  assert.equal((await listProposals(project, true))[0].message, 'Please keep the music and lower the volume.')
  assert.equal((await projectNow()).revision, revision + 1)
  console.log('✓ live proposal queue, before/after, acceptance and decline with feedback')
  await click('Edit')
  await page.locator('.asset').first().waitFor()
  await shot('media')
  const music = (p: Project) => p.tracks.find((t) => t.kind === 'music')!.clips[0]
  const original = music(await projectNow()).keyframes
  await click('Afterglow clip')
  await page.locator('summary').filter({ hasText: 'Auto ducking' }).click()
  await click('Apply ducking')
  await saved((p) => (music(p).keyframes?.volume?.length ?? 0) > 6)
  await shot('duck')
  await click('Undo (Ctrl Z)')
  await saved((p) => JSON.stringify(music(p).keyframes) === JSON.stringify(original))
  await click('Meet Horizon clip')
  await page.getByLabel('Clip text').waitFor()
  await shot('inspector')
  await page.getByLabel('Clip text').fill('One place to work.')
  await page.getByLabel('Clip text').press('Tab')
  await saved((p) => p.tracks[1].clips[0].text === 'One place to work.')
  await page.getByRole('spinbutton', { name: 'Size', exact: true }).fill('110')
  await page.getByRole('spinbutton', { name: 'Size', exact: true }).press('Enter')
  await saved((p) => p.tracks[1].clips[0].size === 110)
  await click('Add Scale keyframe')
  await saved((p) => p.tracks[1].clips[0].keyframes?.scale?.length === 1)
  await click('Next frame (→)')
  await page.getByRole('spinbutton', { name: 'Scale', exact: true }).fill('125')
  await page.getByRole('spinbutton', { name: 'Scale', exact: true }).press('Enter')
  await saved((p) => p.tracks[1].clips[0].keyframes?.scale?.length === 2)
  await click('Split at playhead (S)')
  await saved((p) => p.tracks[1].clips.length === 7)
  await click('Delete selected clip')
  await saved((p) => p.tracks[1].clips.length === 6)
  await click('Undo (Ctrl Z)')
  await saved((p) => p.tracks[1].clips.length === 7)
  await click('Add')
  await shot('add')
  await page.getByRole('button', { name: /^Spotlight/ }).click()
  const withSpot = await saved((p) => p.tracks[0].kind === 'overlay')
  assert.equal(withSpot.tracks[0].clips[0].kind, 'spotlight')
  await shot('spotlight')
  await click('Captions')
  await page.locator('.caption-row').first().waitFor()
  await shot('captions')
  await page.locator('.caption-row textarea').first().fill('Welcome to Horizon.')
  await page.locator('.caption-row textarea').first().press('Tab')
  await saved((p) => p.tracks.find((t) => t.kind === 'captions')?.clips[0].text === 'Welcome to Horizon.')
  console.log('✓ text, keyframes, splitting, deletion, graphics, caption editing')
  await click('Share')
  await shot('share')
  await page.getByLabel('Review status').selectOption('Approved')
  await saved((p) => p.status === 'Approved')
  const archive = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Download ZIP' }).click()
  const dl = await archive
  await dl.saveAs(join(output, 'project.zip'))
  await click('Close')
  const before = await projectNow()
  await call('apply_edits', {
    batch: {
      revision: before.revision,
      note: 'Live agent',
      operations: [
        { op: 'project.set', changes: { name: 'Externally edited' } },
        { op: 'marker.add', marker: { id: 'agent-marker', name: 'Check opening', frame: 90 } },
      ],
    },
  })
  await page.getByText('Applied · Live agent', { exact: true }).waitFor()
  await page.locator('.timeline-marker[title^="Check opening"]').waitFor()
  assert.equal(await page.locator('.time-now').innerText(), '00:03:00')
  await client.close()
  await page.getByText('Externally edited', { exact: true }).waitFor()
  assert.equal((await projectNow()).status, 'In review')
  console.log('✓ project ZIP, review approval, live external changes')
  await click('Project menu')
  assert.equal(await page.getByText('Check for Updates…').count(), 0)
  await page
    .getByRole('button', { name: /New project/ })
    .first()
    .click()
  await shot('create')
  await page.getByLabel('Project name').fill('Training')
  await page.getByLabel('Duration in seconds').fill('2')
  await click('Create project')
  await page.getByText('Start your first scene').waitFor()
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles(join(demo, 'media', 'alpenglow.png'))
  await page.locator('.asset').first().waitFor()
  await click('Add alpenglow.png')
  await seeViewer()
  await click('Add')
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Title/ })
    .click()
  await page.getByLabel('Clip text').waitFor()
  await click('Add or edit marker (K)')
  await page
    .getByRole('dialog')
    .getByRole('textbox', { name: /^Name at/ })
    .fill('Intro')
  await click('Add marker')
  await page.locator('.timeline-marker').first().waitFor()
  await page.locator('.timeline-marker').first().click({ button: 'right' })
  await page
    .getByRole('dialog')
    .getByRole('textbox', { name: /^Name at/ })
    .fill('Introduction')
  await click('Save marker')
  await click('Chapters')
  await page
    .getByRole('button', { name: /Introduction/ })
    .first()
    .click()
  await click('Export')
  await page.getByRole('switch', { name: 'Markers as chapters' }).click()
  await page.getByLabel('Export resolution').selectOption('360')
  await page.locator('.flight summary').click()
  await page.getByText('No unmuted sound source in this range.').waitFor()
  await shot('preflight')
  await page.locator('.flight summary').click()
  await shot('export')
  await click('Start export')
  await page.getByText('Export ready', { exact: true }).first().waitFor({ timeout: 30000 })
  const download = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Download', exact: true }).click()
  await (await download).saveAs(join(output, 'ui.mp4'))
  const media = await probe(join(output, 'ui.mp4'))
  assert.equal(media.streams[0].height, 360)
  assert(media.streams.some((s) => s.codec_type === 'data'))
  await click('Close')
  console.log('✓ created project, file import and asynchronous video export')
  await click('Review')
  await page
    .getByLabel('Add a comment', { exact: true })
    .fill('Check the intro </script><script>throw new Error("unsafe")</script> $&')
  await click('Send comment (Enter)')
  await page.locator('.comment-card').first().waitFor()
  await click('Share')
  await click('Create review file')
  await page.getByText('Export ready', { exact: true }).first().waitFor({ timeout: 30000 })
  const reviewDownload = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Download', exact: true }).click()
  const reviewPath = join(output, 'ui-review.html')
  await (await reviewDownload).saveAs(reviewPath)
  await click('Close')
  const copy = await tab()
  const feedback = await offlineReviewTest(copy, output, reviewPath)
  await copy.close()
  await click('Share')
  await page.getByRole('dialog').locator('input[type=file]').setInputFiles(feedback)
  await click('Import feedback')
  await page.getByText('Move the title here.', { exact: false }).first().waitFor()
  await page.getByRole('button', { name: 'Changes requested' }).first().waitFor()
  console.log('✓ self-contained review, drawings, replies, status and safe import')
  if (speechReady()) {
    await click('Edit')
    await click('Media')
    await click('Generate voiceover')
    await page.getByLabel('Narration script').fill('Open the dashboard and select a project.')
    await page.getByRole('switch', { name: 'Add script captions' }).click()
    await click('Generate narration')
    await button('Transcribe clip').waitFor({ timeout: 60000 })
    await page.locator('summary').filter({ hasText: 'Levels & pauses' }).click()
    await click('Analyze audio')
    await page.getByText('Active RMS').waitFor()
    await shot('audio')
    await click('Transcribe clip')
    await click('Add transcript')
    await page.locator('.caption-row').first().waitFor({ timeout: 60000 })
    await shot('transcribed')
    await click('Export')
    await click('Recent exports')
    await page.getByRole('link', { name: /Download .*\.mp4/ }).waitFor()
    await shot('recent-exports')
    await click('Export settings')
    await page.getByLabel('Caption mode').selectOption('stream')
    await page.getByLabel('Export resolution').selectOption('360')
    await page.getByLabel('Loudness').selectOption('-16')
    await click('Start export')
    await page.getByText('Export ready', { exact: true }).first().waitFor({ timeout: 30000 })
    await click('Check file')
    await page.getByText('File checked', { exact: true }).waitFor()
    await page.getByText('1 subtitle stream', { exact: true }).waitFor()
    await shot('file-check')
    const mastered = page.waitForEvent('download')
    await page.getByRole('link', { name: 'Download', exact: true }).click()
    const masteredFile = join(output, 'ui-mix.mp4')
    await (await mastered).saveAs(masteredFile)
    assert((await probe(masteredFile)).streams.some((s) => s.codec_type === 'subtitle'))
    await click('Close')
    console.log('✓ generated narration, level analysis and transcription')
  }
  const recorder = await tab()
  await captureTest(recorder, app.url, project, output)
  await recorder.close()
  console.log('✓ authorized four-source recording and agent control')
  const offline = await tab()
  const take = await offlineCaptureTest(offline, output)
  await offline.close()
  await click('Project menu')
  await click('Open project')
  await page.getByRole('dialog').locator('input[type=file]').setInputFiles(take)
  await page.waitForURL(/project=project-.*&?/, { waitUntil: 'load' })
  await page.locator('.track-label').filter({ hasText: 'Microphone' }).waitFor()
  await page.locator('.timeline-marker[title^="Review invoices"]').waitFor()
  await shot('reopened')
  assert.equal(
    await page
      .locator('.track-label')
      .filter({ hasText: /Screen|Camera|Microphone|System audio/ })
      .count(),
    4,
  )
  console.log('✓ offline recorder ZIP reopens as four aligned tracks')
  await click('Edit')
  await click('Training – Screen.webm clip')
  await page.getByRole('switch', { name: 'Step labels' }).click()
  await page.getByRole('switch', { name: 'Spotlights' }).click()
  await shot('screen-targets')
  await click('Create focus steps')
  await button('Click 1 clip').waitFor()
  await button('Review invoices clip').waitFor()
  await shot('focused-recording')
  console.log('✓ capture targets become editable motion, click rings, labels and spotlights')
  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
    [1024, 768],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height })
    await page.goto(app.url)
    await seeViewer()
    await shot('screen-' + width)
    const check = await page.evaluate(() => ({
      w: document.documentElement.scrollWidth,
      width: innerWidth,
      broken: [...document.images].some((img) => img.complete && !img.naturalWidth),
    }))
    assert.equal(check.w, check.width)
    assert.equal(check.broken, false)
  }
  const large = await tab()
  const playback = await tab()
  await playbackTest(playback, project, app.url)
  await playback.close()
  const desktop = await tab()
  await desktop.route('**/api/config', (route) =>
    route.fulfill({
      json: { project: 'current', desktop: { version: '1.2.0', platform: 'darwin', nativeDisplay: true } },
    }),
  )
  await desktop.route('**/api/desktop/**', (route) => route.fulfill({ status: 204 }))
  await desktop.goto(app.url)
  await desktop.getByRole('button', { name: 'Project menu' }).click()
  const update = desktop.getByRole('button', { name: /Check for Updates/ })
  assert.match((await update.textContent()) ?? '', /v1\.2\.0/)
  const sent = desktop.waitForRequest('**/api/desktop/check-updates')
  await update.click()
  const check = await sent
  assert.equal(check.method(), 'POST')
  assert.deepEqual(check.postDataJSON(), {})
  await desktop.evaluate(() =>
    window.dispatchEvent(new CustomEvent('cutline-update', { detail: 'Downloading Cutline… 45%' })),
  )
  await desktop.getByRole('status').filter({ hasText: '45%' }).waitFor()
  await desktop.evaluate(() => window.dispatchEvent(new CustomEvent('cutline-update', { detail: '' })))
  assert.equal(await desktop.locator('.desktop-update').count(), 0)
  await desktop.evaluate(() => window.dispatchEvent(new CustomEvent('cutline-menu', { detail: 'mcp' })))
  assert.equal(await desktop.getByLabel('Project URL').inputValue(), url.href)
  await desktop.getByRole('switch', { name: 'Proposals only' }).click()
  await desktop.getByRole('switch', { name: 'Proposals only', checked: true }).waitFor()
  assert.notEqual(await desktop.getByLabel('Project URL').inputValue(), url.href)
  await desktop.getByRole('button', { name: 'Revoke URL' }).click()
  await desktop.getByText('MCP URL revoked').waitFor()
  await desktop.close()
  await largeTimelineTest(large, project, app.url, output)
  await transcriptTest(large, project, app.url, output)
  await large.close()
  assert.deepEqual(errors, [])
  console.log('✓ layout checks with no page or API errors')
}
let success = false
try {
  await run()
  success = true
} finally {
  if (!success) await shot('failed').catch(() => {})
  await browser.close()
  app.server.closeAllConnections()
  app.server.close()
  if (success) await rm(project, { recursive: true, force: true })
}
