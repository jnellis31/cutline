import { build } from 'esbuild'
import { join } from 'node:path'
import { rm } from 'node:fs/promises'
import type { Page } from 'playwright-core'
import { ffmpeg, run, quiet } from '../src/node/platform'

export async function playbackTest(page: Page, project: string, origin: string) {
  const file = join(project, 'media', 'tone.wav')
  await run(ffmpeg, [...quiet, '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=6', file])
  try {
    const { outputFiles } = await build({
      entryPoints: ['test/playback-browser.ts'],
      platform: 'browser',
      format: 'iife',
      globalName: 'probe',
      bundle: true,
      write: false,
    })
    const url = origin + 'playback-test'
    await page.route(url, (route) => route.fulfill({ contentType: 'text/html', body: '<canvas></canvas>' }))
    await page.goto(url)
    await page.addScriptTag({ content: outputFiles[0].text })
    const results = await page.evaluate('probe.run()')
    console.log('✓ real-time playback under load', results)
  } finally {
    await rm(file, { force: true })
  }
}
