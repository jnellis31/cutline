// Opt-in integration test. Always allocate a new X display and an ephemeral
// browser profile. The only shared target is our own synthetic application tab.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { serve } from '../src/node/server'
import { readProject, createProject } from '../src/node/store'
import { ffmpeg, ffprobe, quiet, run } from '../src/node/platform'
import { controlRecorder } from '../src/node/record'
import { audit } from '../src/node/audit'
import { render } from '../src/node/render'

const long = process.argv.includes('--long')
const extraSeconds = long ? 60 : 0
async function exercise(combined: boolean) {
  const temp = await mkdtemp(join(tmpdir(), 'Cutline tab capture '))
  const project = join(temp, 'recording')
  await createProject(project, 'Tab capture', { width: 1280, height: 720, fps: 30 })
  const app = await serve({ port: 0, project })
  const x = spawn(
    process.env.XVFB_PATH ?? 'Xvfb',
    ['-displayfd', '3', '-screen', '0', long ? '2304x1400x24' : '1600x1000x24', '-nolisten', 'tcp', '-noreset'],
    { stdio: ['ignore', 'ignore', 'inherit', 'pipe'] },
  )
  try {
    const number = await Promise.race([
      once(x.stdio[3]!, 'data').then(([chunk]) => chunk.toString().trim()),
      once(x, 'exit').then(() => {
        throw new Error('New virtual display did not start')
      }),
    ])
    assert.match(number, /^\d+$/)
    const display = ':' + number
    const title = 'Software test ' + randomUUID()
    const executablePath = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium'].find(
      (path) => path && existsSync(path),
    )
    const browser = await chromium.launch({
      executablePath,
      headless: false,
      env: { ...process.env, DISPLAY: display, XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: '' },
      args: [
        '--no-sandbox',
        '--ozone-platform=x11',
        '--display=' + display,
        '--disable-gpu',
        '--no-first-run',
        '--disable-dev-shm-usage',
        '--autoplay-policy=no-user-gesture-required',
        '--auto-select-tab-capture-source-by-title=' + title,
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
      ],
    })
    try {
      const context = await browser.newContext({
        viewport: long ? { width: 1912, height: 1138 } : { width: 1280, height: 720 },
      })
      const product = await context.newPage()
      await product.setContent(
        '<title>' +
          title +
          '</title><style>body{background:#194fb7;color:white;padding:84px;font:500 58px sans-serif}main{height:85px;width:85px;border-radius:50%;background:#fed}</style>Start your project<main></main>',
      )
      const recorder = await context.newPage()
      recorder.setDefaultTimeout(8500)
      await recorder.goto(app.url + 'record')
      await recorder.getByRole('combobox', { name: 'Save to' }).selectOption('append')
      await recorder.getByRole('combobox', { name: 'Countdown' }).selectOption('0')
      await recorder.getByRole('switch', { name: 'Capture System audio' }).click()
      if (combined || long) {
        // Use a moving color plate for the optional presenter. The display and
        // its audio always come from the fresh browser tab through getDisplayMedia.
        await recorder.evaluate(() => {
          navigator.mediaDevices.getUserMedia = async (inputs) => {
            if (inputs?.audio) {
              const context = new AudioContext(),
                oscillator = context.createOscillator(),
                gain = context.createGain(),
                output = context.createMediaStreamDestination()
              oscillator.frequency.value = 257
              gain.gain.value = 0.075
              oscillator.connect(gain)
              gain.connect(output)
              oscillator.start()
              return output.stream
            }
            const canvas = document.createElement('canvas')
            canvas.width = 1280
            canvas.height = 720
            const ctx = canvas.getContext('2d')!
            const stream = canvas.captureStream(30)
            window.setInterval(() => {
              ctx.fillStyle = '#ffbf0a'
              ctx.fillRect(0, 0, 1280, 720)
              ctx.fillStyle = '#fff'
              ctx.fillRect(50, 100, Math.floor(performance.now() / 8) % 100, 8)
            }, 33)
            return stream
          }
        })
        await recorder.getByRole('switch', { name: 'Capture Camera' }).click()
        if (long) await recorder.getByRole('switch', { name: 'Capture Microphone' }).click()
        if (combined) await recorder.getByRole('button', { name: 'Single video', exact: true }).click()
      }
      await recorder.getByRole('button', { name: 'Preview sources' }).click()
      await recorder.getByRole('button', { name: 'Start recording' }).waitFor()
      const supportsFloating = await recorder.evaluate(() => !!Reflect.get(window, 'documentPictureInPicture'))
      if (supportsFloating) {
        await recorder.getByRole('button', { name: 'Speaker notes' }).click()
        await recorder
          .getByLabel('Presenter script')
          .fill('Start by opening your first project. Then show the team how to find it later. '.repeat(12))
        await recorder.getByRole('button', { name: 'Use script' }).click()
        await recorder.getByRole('button', { name: 'Pop out' }).click()
        await recorder.getByRole('button', { name: 'Bring back' }).waitFor()
        await recorder.waitForFunction(() =>
          Reflect.get(window, 'documentPictureInPicture').window?.document.querySelector('.mini-actions'),
        )
        console.log('Floating controls loaded.')
      }
      const scroll = () =>
        recorder.evaluate(
          () =>
            Reflect.get(window, 'documentPictureInPicture').window?.document.querySelector('.cue-text')
              ?.scrollTop as number,
        )
      const settings = await recorder
        .locator('video.screen-feed')
        .evaluate((v) => ((v as HTMLVideoElement).srcObject as MediaStream).getVideoTracks()[0].getSettings())
      console.log('Capture settings', settings.displaySurface, settings.width, settings.height)
      assert.equal(settings.displaySurface, 'browser')
      await recorder.getByRole('switch', { name: 'Allow agent control' }).click()
      await recorder.getByText('Enabled for this take.', { exact: false }).waitFor()
      await delay(150)
      await product.bringToFront()
      await product.evaluate(() => {
        const ctx = new AudioContext(),
          tone = ctx.createOscillator(),
          volume = ctx.createGain()
        volume.gain.value = 0.08
        tone.frequency.value = 380
        tone.connect(volume)
        volume.connect(ctx.destination)
        tone.start()
        document
          .querySelector('main')!
          .animate([{ transform: 'translateX(0px)' }, { transform: 'translateX(820px)' }], {
            duration: 1300,
            direction: 'alternate',
            iterations: Infinity,
          })
      })
      await controlRecorder(project, 'start')
      await delay(1700)
      await controlRecorder(project, 'pause')
      await product.evaluate(() => {
        document.body.style.background = '#ff006e'
      })
      await delay(150)
      const paused = supportsFloating ? await scroll() : 0
      await delay(1250)
      if (supportsFloating) {
        assert(paused > 0)
        assert.equal(await scroll(), paused)
        console.log('Notes paused at', paused)
      }
      await product.evaluate(() => {
        document.body.style.background = '#029661'
        document.body.firstChild!.textContent = 'Project created'
      })
      await controlRecorder(project, 'resume')
      const mark = (await controlRecorder(project, 'mark', 'Project created', { x: 0.15, y: 0.23 })) as {
        lastMark: { seconds: number }
      }
      await delay(1200)
      if (supportsFloating) {
        assert((await scroll()) > paused)
        await recorder.evaluate(() =>
          Reflect.get(window, 'documentPictureInPicture')
            .window?.document.querySelector('[aria-label="Mark step"]')
            .click(),
        )
      }
      const stats: { second: number; tabHeapMiB: number; serviceAndTestRssMiB: number }[] = []
      if (long) {
        const samples = await context.newCDPSession(recorder)
        await samples.send('Performance.enable')
        const now = performance.now()
        for (let i = 0; i <= extraSeconds; i += 5) {
          await delay(Math.max(0, now + 1000 * i - performance.now()))
          const values = (await samples.send('Performance.getMetrics')).metrics
          const heap = values.find((m) => m.name === 'JSHeapUsedSize')!.value
          stats.push({
            second: i,
            tabHeapMiB: +(heap / 2 ** 20).toFixed(2),
            serviceAndTestRssMiB: +(process.memoryUsage().rss / 2 ** 20).toFixed(2),
          })
        }
        await samples.detach()
      }
      await product.evaluate(() => document.getAnimations().forEach((a) => a.cancel()))
      await delay(2100)
      const started = performance.now()
      const saved = await controlRecorder(project, 'stop')
      await recorder.getByText('Recording saved', { exact: true }).waitFor()
      const p = await readProject(project)
      const saveMs = Math.round(performance.now() - started)
      console.log('Saved in', saveMs, 'ms', saved)
      if (long) {
        const clips = []
        for (const a of p.assets) {
          const f = join(project, a.file)
          const packets = JSON.parse(
            (
              await run(ffprobe, [
                '-v',
                'error',
                '-count_packets',
                '-show_entries',
                'stream=codec_name,nb_read_packets',
                '-of',
                'json',
                f,
              ])
            ).toString(),
          ).streams
          clips.push({
            kind: a.kind,
            width: a.width,
            height: a.height,
            seconds: a.duration,
            bytes: (await stat(f)).size,
            packets,
            proxy: !!a.proxy,
          })
        }
        console.log('CAPTURE_RESULT ' + JSON.stringify({ combined, saveMs, stats, clips }))
        assert.equal(p.assets.length, combined ? 1 : 4)
      }
      console.log(
        'Sources',
        p.assets.map((a) => [a.name, a.duration, a.fps]),
        'duration',
        p.duration / p.fps,
      )
      assert.equal(p.markers.length, supportsFloating ? 2 : 1)
      assert.equal(p.markers[0].target?.x, 0.15)
      assert.equal(p.markers[0].frame, Math.round(mark.lastMark.seconds * p.fps))
      assert(p.assets.some((a) => a.kind === 'video'))
      if (combined) {
        assert.equal(p.assets.length, 1)
        assert.equal(p.assets[0].hasAudio, true)
        assert(!p.assets[0].fps || p.assets[0].fps <= 31)
        assert.equal(p.assets[0].proxy, undefined)
        await recorder.getByLabel('Recorded video').waitFor()
      }
      const file = join(temp, 'check.mp4')
      await render(project, p, file, { height: 360, quality: 'draft' })
      const report = await audit(file, { frames: p.duration, requireAudio: true })
      console.log('Playback', report)
      const cells = await run(ffmpeg, [
        ...quiet,
        '-i',
        file,
        '-vf',
        'fps=30,scale=1:1',
        '-pix_fmt',
        'rgb24',
        '-f',
        'rawvideo',
        'pipe:1',
      ])
      const colors = Array.from({ length: Math.floor(cells.length / 3) }, (_, i) =>
        cells[i * 3] > 120 ? 'pink' : cells[i * 3 + 1] > cells[i * 3 + 2] ? 'green' : 'blue',
      )
      if (!long) console.log(colors.map((v) => v[0]).join(''))
      assert.equal(colors[4], 'blue')
      assert.equal(colors[78], 'green')
      assert.equal(colors.at(-1), 'green', 'The screen must still be present at the end of the audio')
      assert(!colors.includes('pink'), 'Paused frames must be omitted')
      assert(Math.abs(report.seconds - (5 + extraSeconds)) < 0.55, 'Elapsed time excludes the pause')
      assert(!report.count, 'Encoded picture and tab audio are present')
      assert((report.audio?.integratedLUFS ?? -100) > -55)
      if (combined || long) {
        const inset = await run(ffmpeg, [
          ...quiet,
          '-i',
          file,
          '-vf',
          'crop=20:20:570:290,scale=1:1',
          '-pix_fmt',
          'rgb24',
          '-an',
          '-f',
          'rawvideo',
          'pipe:1',
        ])
        for (const f of [5, 80, p.duration - 2]) {
          const [r, g, b] = inset.subarray(f * 3, f * 3 + 3)
          assert(r > 205 && g > 130 && b < 70, 'Missing presenter at ' + f + ' ' + [r, g, b].join(','))
        }
      }
      console.log(
        '✓ Chrome tab and tab audio',
        combined ? 'combined with simulated presenter' : 'as independent tracks',
      )
    } finally {
      await browser.close()
    }
  } finally {
    x.kill()
    app.server.closeAllConnections()
    app.server.close()
    await rm(temp, { recursive: true, force: true })
  }
}
await exercise(false)
await exercise(true)
