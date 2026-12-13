import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { type Page } from 'playwright-core'
import { ReviewFile } from '../src/core/review'

export async function offlineReviewTest(page: Page, output: string, copy: string) {
  const external: string[] = []
  page.on('request', (r) => {
    if (/^https?:/i.test(r.url())) external.push(r.url())
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true }).first()
  await page.goto(pathToFileURL(copy).href)
  await page.waitForFunction(() => {
    const v = document.querySelector('video')
    return v && v.videoWidth > 0 && v.readyState >= 2
  })
  await page.getByLabel('Jump to chapter').selectOption({ index: 1 })
  await page.getByLabel('Your name').fill('Test reviewer')
  await page.getByText('Check the intro </script>', { exact: false }).waitFor()
  await button('Reply').click()
  await page.getByLabel('Feedback', { exact: true }).fill('Good to go.')
  await button('Add reply').click()
  await page.getByText('Good to go.').waitFor()
  const reference = Number(await page.getByLabel('Seek', { exact: true }).inputValue())
  await button('Next frame').click()
  await button('Draw on frame').click()
  await button('Rectangle').click()
  const surface = await page.locator('.draw-layer').boundingBox()
  assert(surface)
  await page.mouse.move(surface.x + 120, surface.y + 110)
  await page.mouse.down()
  await page.mouse.move(surface.x + 285, surface.y + 213, { steps: 8 })
  await page.mouse.up()
  await button('Finish drawing').click()
  await page.getByLabel('Feedback', { exact: true }).fill('Move the title here.')
  await button('Add comment').click()
  await page.getByLabel('Review decision').selectOption('Changes requested')
  await page.getByText('Move the title here.', { exact: true }).waitFor()
  await page.screenshot({ path: join(output, 'offline-review.png') })
  const downloaded = page.waitForEvent('download')
  await page.getByRole('button', { name: /Save feedback/ }).click()
  const feedback = join(output, 'feedback.json')
  await (await downloaded).saveAs(feedback)
  const data = ReviewFile.parse(JSON.parse(await readFile(feedback, 'utf8')))
  assert.equal(data.notes[0].frame, reference + 1)
  assert.equal(data.notes[0].annotations?.[0].type, 'rectangle')
  assert.equal(data.replies?.length, 1)
  assert.equal(data.decision?.status, 'Changes requested')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: join(output, 'offline-mobile.png'), fullPage: true })
  assert(await page.evaluate(() => document.documentElement.scrollWidth === window.innerWidth))
  assert.deepEqual(external, [])
  return feedback
}
