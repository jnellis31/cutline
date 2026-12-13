import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright-core'
import { invariant } from '../../src/core/model'
import { serve } from '../../src/node/server'
import { demo, run, ffmpeg, quiet } from '../../src/node/platform'
import { tourDir } from './story'

/** This demo only ever records a new, isolated display created for the tutorial. */
export async function desktop(fn: (page: Page, screen: string, project: string) => Promise<void>) {
  const tmp = await mkdtemp(join(tourDir, 'desktop-'))
  const project = join(tmp, 'product')
  await cp(demo, project, { recursive: true })
  const app = await serve({ project, port: 0 })
  const x = spawn(
    process.env.XVFB_PATH ?? 'Xvfb',
    ['-displayfd', '3', '-screen', '0', '1920x1200x24', '-nolisten', 'tcp', '-noreset'],
    { stdio: ['ignore', 'ignore', 'inherit', 'pipe'] },
  )
  try {
    const pipe = x.stdio[3]!
    const number = await Promise.race([
      once(pipe, 'data').then(([chunk]) => chunk.toString().trim()),
      once(x, 'exit').then(() => {
        throw new Error('Isolated display did not start')
      }),
    ])
    invariant(/^\d+$/.test(number), 'Could not reserve a virtual display.')
    const display = ':' + number
    const executablePath = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium'].find(
      (path) => path && existsSync(path),
    )
    const browser = await chromium.launch({
      executablePath,
      env: { ...process.env, DISPLAY: display, XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: '' },
      headless: false,
      ignoreDefaultArgs: ['--enable-automation'],
      args: [
        '--ozone-platform=x11',
        '--display=' + display,
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--window-position=25,30',
        '--disable-infobars',
        '--disable-notifications',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--autoplay-policy=no-user-gesture-required',
      ],
    })
    try {
      const context = await browser.newContext({ viewport: { width: 1600, height: 900 } })
      const page = await context.newPage()
      page.setDefaultTimeout(8000)
      await page.goto(app.url)
      await page.locator('.comment-card').first().waitFor()
      await page.evaluate(() => document.fonts.ready)
      const bounds = await page.evaluate(() => ({
        x: window.screenX,
        y: window.screenY,
        w: innerWidth,
        h: innerHeight,
        outerWidth,
        outerHeight,
        scale: devicePixelRatio,
      }))
      console.log('Browser geometry', bounds)
      invariant(bounds.w === 1600 && bounds.h === 900 && bounds.scale === 1, 'Unexpected browser geometry.')
      // Window decorations differ across Chromium versions and X servers.
      // Locate the top-left corner of the charcoal app header on this clean display.
      const rgb = await run(
        ffmpeg,
        [
          ...quiet,
          '-f',
          'x11grab',
          '-video_size',
          '1920x1200',
          '-draw_mouse',
          '0',
          '-i',
          display + '.0',
          '-frames:v',
          '1',
          '-pix_fmt',
          'rgb24',
          '-f',
          'rawvideo',
          'pipe:1',
        ],
        undefined,
        8 * 1024 ** 2,
      )
      const header = (x: number, y: number) => {
        const i = (y * 1920 + x) * 3
        return rgb[i] === 25 && rgb[i + 1] === 26 && rgb[i + 2] === 29
      }
      let offsetX = 0,
        offsetY = 0
      for (; offsetY < 260; offsetY++) {
        if (header(180, offsetY) && header(550, offsetY) && header(1100, offsetY) && header(180, offsetY + 1))
          break
      }
      for (; offsetX < 280 && !header(offsetX, offsetY); offsetX++) {}
      invariant(offsetX < 280 && offsetY < 260, 'Could not locate the studio window on the isolated screen.')
      await fn(page, display + '.0+' + offsetX + ',' + offsetY, project)
    } finally {
      await browser.close()
    }
  } finally {
    x.kill()
    app.server.closeAllConnections()
    app.server.close()
    await rm(tmp, { force: true, recursive: true })
  }
}
