import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { mkdir, writeFile, readFile, mkdtemp, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { type Locator } from 'playwright-core'
import { setTimeout as delay } from 'node:timers/promises'
import { createProject, readProject } from '../../src/node/store'
import { invariant } from '../../src/core/model'
import type { Batch } from '../../src/core/edits'
import { root } from '../../src/node/platform'
import { desktop } from './desktop'
import { fps, narration, tourDir } from './story'

export type Motion = { frame: number; x: number; y: number }
export type TourLog = {
  start: number
  cursor: Motion[]
  clicks: Motion[]
  anchors: Record<string, Motion>
  duration: number
}
async function connect(dir: string, args: string[]) {
  const client = new Client({ name: 'cutline-training', version: '1' })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(root, 'dist/cli.mjs'), '-p', dir, 'mcp', ...args],
      stderr: 'inherit',
    }),
  )
  return {
    close: () => client.close(),
    call: async (name: string, data: Record<string, unknown>) => {
      const response = await client.callTool({ name, arguments: data })
      const first = (response.content as { text: string }[])[0].text
      invariant(!response.isError, first)
      return JSON.parse(first)
    },
  }
}

export async function capture() {
  await mkdir(tourDir, { recursive: true })
  const output = join(tourDir, 'take')
  invariant(!existsSync(output), 'Move the previous tmp/tour/take directory before recording again.')
  const { lines, duration } = await narration()
  const base = lines[1].start - 24
  const dir = await mkdtemp(join(tourDir, 'take-'))
  await createProject(dir, 'Review in Cutline', { width: 1600, height: 900, fps, duration: 30 })
  await desktop(async (page, screen, project) => {
    const recorder = await connect(dir, ['--native-screen', screen, '--size', '1600x900'])
    const agent = await connect(project, ['--proposals-only'])
    const session = (command: string, params: Record<string, unknown> = {}) =>
      recorder.call('display_session', { command, ...params })
    const log: TourLog = {
      start: base,
      cursor: [{ frame: base, x: 940, y: 526 }],
      clicks: [],
      anchors: {},
      duration,
    }
    const button = (name: string) => page.getByRole('button', { name, exact: true }).first()
    const shot = async (label: string) => page.screenshot({ path: join(tourDir, label + '.png') })
    try {
      // Preload these views before recording. Neither action opens a device.
      for (const label of ['Record', 'Share']) {
        await button(label).click()
        await button('Close').click()
        await page.getByRole('dialog').waitFor({ state: 'hidden' })
      }
      await page.mouse.move(940, 526)
      await delay(600)
      const result = await session('start', { seconds: 84, fps, name: 'Studio review', pointer: false })
      invariant(result.state === 'recording', 'Native capture failed to start.')
      const clock = performance.now() - result.seconds * 1000
      const current = () => base + Math.round(((performance.now() - clock) * fps) / 1000)
      let line = 0
      const wait = async (offset: number) => {
        const target = lines[line].start + offset * fps
        const ms = ((target - base) * 1000) / fps - (performance.now() - clock)
        if (ms > 0) await delay(ms)
      }
      const chapter = async (index: number) => {
        line = index
        await wait(0)
        const res = await session('mark', { name: lines[line].title })
        console.log(lines[line].title, current(), Math.round(res.mark.seconds * fps) + base)
      }
      const pointer = (x: number, y: number, secs = 0.43, click = false, name?: string) => {
        const frame = current()
        const previous = log.cursor.at(-1)!
        const start = Math.max(previous.frame, frame - Math.round(secs * fps))
        if (start > previous.frame) log.cursor.push({ ...previous, frame: start })
        const pos = { frame, x: Math.round(x), y: Math.round(y) }
        log.cursor.push(pos)
        if (name) log.anchors[name] = pos
        if (click) log.clicks.push(pos)
        return pos
      }
      async function hit(locator: Locator, offset: number, name: string, click = true) {
        await locator.waitFor()
        await locator.scrollIntoViewIfNeeded()
        const box = await locator.boundingBox()
        invariant(box, 'Missing control ' + name)
        const x = box.x + box.width / 2,
          y = box.y + box.height / 2
        await wait(offset)
        if (click) await page.mouse.click(x, y)
        else await page.mouse.move(x, y)
        pointer(x, y, 0.44, click, name)
        // Clear native hover tooltips when the illustrative pointer stays still.
        await page.mouse.move(5, 5)
      }
      await chapter(1)
      await hit(button('Record'), 0.8, 'record')
      await hit(page.getByRole('switch', { name: 'Capture Microphone' }), 2.9, 'microphone')
      await hit(page.getByRole('switch', { name: 'Capture Camera' }), 3.82, 'camera')
      await hit(button('Preview sources'), 5.31, 'preview', false)
      await shot('recorder')
      await hit(button('Close'), 6.98, 'close')
      await chapter(2)
      await wait(0.84)
      pointer(215, 782, 0.65, false, 'track')
      await page.mouse.move(5, 5)
      await hit(page.locator('.comment-copy .time-tag').nth(1), 4.1, 'timecode')
      await chapter(3)
      await hit(button('Draw on frame'), 0.65, 'pencil')
      await hit(button('Arrow'), 1.76, 'arrow')
      const surface = await page.locator('.draw-layer').boundingBox()
      invariant(surface, 'Missing drawing layer')
      await wait(2.81)
      const x1 = surface.x + 0.69 * surface.width,
        y1 = surface.y + 0.71 * surface.height
      const x2 = surface.x + 0.59 * surface.width,
        y2 = surface.y + 0.528 * surface.height
      pointer(x1, y1, 0.47, false, 'draw')
      await page.mouse.move(x1, y1)
      await page.mouse.down()
      for (let i = 1; i <= 16; i++) {
        await wait(2.81 + i * 0.035)
        const x = x1 + ((x2 - x1) * i) / 16,
          y = y1 + ((y2 - y1) * i) / 16
        await page.mouse.move(x, y)
        pointer(x, y, 0)
      }
      await page.mouse.up()
      await hit(button('Finish drawing'), 4.35, 'finish')
      await chapter(4)
      const input = page.getByLabel('Add a comment', { exact: true })
      await hit(input, 0.36, 'input', false)
      await input.pressSequentially('Keep all three metrics in view.', { delay: 55 })
      await hit(button('Send comment (Enter)'), 2.96, 'send')
      await page.getByText('Keep all three metrics in view.', { exact: false }).first().waitFor()
      await shot('annotation')
      const example: Batch = JSON.parse(await readFile(join(root, 'examples', 'address-feedback.json'), 'utf8'))
      const info = await agent.call('inspect_project', {})
      const request = info.openComments.find((c: { body: string }) => c.body.startsWith('Keep all three'))
      invariant(request, 'Reviewer feedback was not delivered.')
      example.revision = info.revision
      example.operations.push({
        op: 'comment.reply',
        id: request.id,
        reply: { author: 'Studio agent', body: 'All three metrics remain in the frame at 1.37×.' },
      })
      await chapter(5)
      await wait(2.13)
      await agent.call('propose_edits', { batch: example })
      await hit(page.getByRole('button', { name: /^Proposals.*1$/ }), 4.79, 'agent')
      await hit(button('Review proposal'), 6.93, 'proposal')
      await shot('proposal')
      await chapter(6)
      await hit(
        page.locator('.changes-list button').filter({ hasText: 'Software walkthrough' }),
        0.79,
        'change',
      )
      await hit(button('Before'), 2.7, 'before')
      await hit(button('After'), 3.83, 'after')
      await wait(4.4)
      await shot('compared')
      await hit(button('Split view'), 5.05, 'split')
      await wait(5.67)
      await shot('split')
      await chapter(7)
      await hit(button('Apply edits'), 0.88, 'apply')
      await page.getByRole('button', { name: /^Proposals/ }).waitFor({ state: 'detached' })
      await hit(page.locator('.version-chip'), 3.55, 'versions')
      await page.locator('.version-button').first().waitFor()
      await shot('versions')
      await chapter(8)
      await hit(button('Share'), 2.03, 'share')
      await hit(button('Create review file'), 3.82, 'offline', false)
      await shot('share')
      await hit(button('Close'), 7.38, 'return')
      await chapter(9)
      await hit(button('Export'), 1.09, 'export')
      await hit(button('Start export'), 2.65, 'startExport', false)
      await shot('export')
      await wait((duration - lines[line].start) / fps + 0.45)
      const { result: saved } = await session('stop')
      invariant(saved.clipIds.length === 1, 'No screen track saved.')
      const cut = await readProject(dir)
      invariant(cut.duration > duration - base, 'Short recording. Check the capture frame rate.')
      console.log('Screen saved', cut.duration, 'frames,', cut.markers.length, 'chapter marks.')
      await writeFile(join(dir, 'tour-log.json'), JSON.stringify(log, null, 2))
    } catch (error) {
      await shot('last-frame').catch(() => {})
      throw error
    } finally {
      await recorder.close()
      await agent.close()
    }
  })
  await rename(dir, output)
}
