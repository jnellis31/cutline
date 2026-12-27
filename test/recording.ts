import { type Page } from 'playwright-core'
import { strict as assert } from 'node:assert'
import { controlRecorder } from '../src/node/record'
import { readProject } from '../src/node/store'
import { setTimeout as delay } from 'node:timers/promises'
import { probe } from '../src/node/media'
import { join } from 'node:path'

export async function fakeSources(page: Page) {
  const setup = () => {
    function videoSource(color: string, subtitle: string) {
      const canvas = document.createElement('canvas')
      canvas.width = 640
      canvas.height = 360
      const c = canvas.getContext('2d')!
      function draw() {
        c.fillStyle = color
        c.fillRect(0, 0, 640, 360)
        c.fillStyle = '#fff'
        c.font = '600 35px sans-serif'
        c.fillText(subtitle, 60, 170)
        c.fillStyle = '#ff9678'
        c.fillRect(60, 225, 80 + Math.sin(performance.now() / 150) * 60, 14)
      }
      draw()
      setInterval(draw, 33)
      return canvas.captureStream(30)
    }
    function audioSource(freq: number) {
      const context = new AudioContext(),
        osc = context.createOscillator(),
        output = context.createMediaStreamDestination()
      const gain = context.createGain()
      gain.gain.value = 0.075
      osc.frequency.value = freq
      osc.connect(gain)
      gain.connect(output)
      osc.start()
      return output.stream
    }
    navigator.mediaDevices.getDisplayMedia = async (config) => {
      const stream = videoSource('#252242', 'Isolated test display')
      if (config?.audio) stream.addTrack(audioSource(440).getAudioTracks()[0])
      return stream
    }
    navigator.mediaDevices.getUserMedia = async (config) =>
      config?.video ? videoSource('#325358', 'Test camera') : audioSource(260)
  }
  await page.addInitScript({ content: 'globalThis.__name=v=>v;(' + setup.toString() + ')()' })
}
export async function captureTest(page: Page, url: string, dir: string, output: string) {
  const shot = async (name: string) => page.screenshot({ path: join(output, name + '.png') })
  await fakeSources(page)
  await page.goto(url + 'record')
  await page.getByRole('switch', { name: 'Capture Camera' }).click()
  await page.getByRole('switch', { name: 'Capture Microphone' }).click()
  await page.getByRole('switch', { name: 'Capture System audio' }).click()
  await page.getByRole('combobox', { name: 'Save to' }).selectOption('append')
  await page.getByRole('combobox', { name: 'Countdown' }).selectOption('0')
  const previous = page.viewportSize()
  const preview = page.getByRole('button', { name: 'Preview sources' })
  for (const [width, height] of [
    [1080, 704],
    [820, 550],
    [390, 640],
  ]) {
    await page.setViewportSize({ width, height })
    const bounds = await preview.boundingBox()
    assert(
      bounds &&
        bounds.y >= 0 &&
        bounds.y + bounds.height <= height &&
        bounds.x >= 0 &&
        bounds.x + bounds.width <= width,
      'Capture controls must be visible at ' + width + ' × ' + height,
    )
  }
  if (previous) await page.setViewportSize(previous)
  await shot('recorder')
  await preview.click()
  await page.getByRole('button', { name: 'Start recording' }).waitFor()
  await page.getByRole('switch', { name: 'Allow agent control' }).click()
  await page.getByText('Enabled for this take.', { exact: false }).waitFor()
  await delay(150)
  const status = (await controlRecorder(dir, 'status')) as { state: string }
  assert.equal(status.state, 'armed')
  await controlRecorder(dir, 'start')
  await delay(1450)
  assert.deepEqual(await (await fetch(url + 'api/unfinished')).json(), [])
  const mark = (await controlRecorder(dir, 'mark', 'Open dashboard', { x: 0.6, y: 0.32 })) as {
    lastMark: { name: string; seconds: number }
  }
  assert.equal(mark.lastMark.name, 'Open dashboard')
  await shot('recording')
  const pause = (await controlRecorder(dir, 'pause')) as { seconds: number }
  await delay(650)
  await page.getByRole('button', { name: 'Mark a screen target' }).click()
  await controlRecorder(dir, 'resume')
  await delay(1000)
  const result = (await controlRecorder(dir, 'stop')) as {
    result: { assetIds: string[]; clipIds: string[] }
    sources: string[]
    seconds: number
  }
  assert(result.seconds >= 2.35 && result.seconds >= pause.seconds + 0.95)
  assert.equal(result.result.clipIds.length, 4)
  assert.equal(result.result.assetIds.length, 4)
  assert.equal(result.sources.length, 4)
  await page.getByText('Recording saved', { exact: true }).waitFor()
  await shot('recorded')
  const p = await readProject(dir)
  const take = p.assets.slice(-4)
  assert.equal(take.length, 4)
  const step = p.markers.find((m) => m.name === 'Open dashboard')
  assert.equal(step?.frame, p.tracks[0].clips[0].start + Math.round(mark.lastMark.seconds * p.fps))
  assert.equal(p.markers.at(-1)?.name, 'Step 2')
  const pausedFrame = p.tracks[0].clips[0].start + Math.round(pause.seconds * p.fps)
  assert(Math.abs(p.markers.at(-1)!.frame - pausedFrame) <= 1, 'The playhead must stay put while paused')
  assert.equal(step?.target?.x, 0.6)
  assert.equal(step?.target?.y, 0.32)
  assert(Math.abs((p.markers.at(-1)?.target?.x ?? 0) - 0.5) < 0.02)
  for (const a of take) {
    const info = await probe(join(dir, a.file))
    assert.equal(info.streams.length, 1)
    console.log(a.name, info.streams[0].codec_name, a.duration)
    // Taking the test screenshot can keep the recording live for longer on a busy machine.
    // Compare to the actual active duration. Including the paused interval must fail.
    assert(
      Math.abs(a.duration! - result.seconds) < 0.35,
      a.name + ' has ' + a.duration + 's for ' + result.seconds + 's of active capture',
    )
  }
  assert.equal(p.tracks[0].clips[0].mask, 'ellipse')
  await page.getByRole('button', { name: 'Open in editor', exact: true }).click()
  await page.locator('.display canvas').waitFor()
}

export async function offlineCaptureTest(page: Page, output: string) {
  const { pathToFileURL } = await import('node:url')
  const { root } = await import('../src/node/platform')
  await fakeSources(page)
  const traffic: string[] = []
  page.on('request', (r) => {
    if (/^https?:/.test(r.url())) traffic.push(r.url())
  })
  await page.goto(pathToFileURL(join(root, 'releases', 'Cutline Recorder.html')).href)
  await page.getByRole('switch', { name: 'Capture Camera' }).click()
  await page.getByRole('switch', { name: 'Capture Microphone' }).click()
  await page.getByRole('switch', { name: 'Capture System audio' }).click()
  await page.getByRole('combobox', { name: 'Countdown' }).selectOption('0')
  await page.getByLabel('Take name').fill('Training')
  await page.screenshot({ path: join(output, 'offline-recorder.png') })
  await page.getByRole('button', { name: 'Preview sources' }).click()
  await page.getByRole('button', { name: 'Start recording' }).waitFor()
  assert.equal(await page.evaluate(() => !!window.cutlineRecorder), false)
  await page.getByRole('button', { name: 'Mute microphone' }).click()
  await page.getByRole('button', { name: 'Unmute microphone' }).click()
  await page.getByRole('button', { name: 'Speaker notes' }).click()
  await page.getByLabel('Presenter script').fill('Local presenter text for testing. '.repeat(30))
  await page.getByRole('button', { name: 'Use script' }).click()
  await page.getByRole('switch', { name: 'Allow agent control' }).click()
  assert.equal((await page.evaluate(() => window.cutlineRecorder!.start())).state, 'recording')
  await delay(1300)
  assert.equal((await page.evaluate(() => window.cutlineRecorder!.pause())).state, 'paused')
  const offset = await page.locator('.cue-text').evaluate((node) => node.scrollTop)
  assert(offset > 0)
  await page.screenshot({ path: join(output, 'speaker.png'), fullPage: true })
  const marked = await page.evaluate(() =>
    window.cutlineRecorder!.mark('Review invoices', { x: 0.35, y: 0.65 }),
  )
  assert.equal(marked.marks, 1)
  assert.equal(marked.lastMark?.name, 'Review invoices')
  await delay(450)
  assert.equal(await page.locator('.cue-text').evaluate((node) => node.scrollTop), offset)
  await page.evaluate(() => window.cutlineRecorder!.resume())
  await delay(850)
  assert.equal((await page.evaluate(() => window.cutlineRecorder!.stop())).state, 'done')
  assert.equal(await page.evaluate(() => !!window.cutlineRecorder), false)
  await page.getByText('Recording ready', { exact: true }).waitFor()
  await page.screenshot({ path: join(output, 'offline-finished.png') })
  const download = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Download take' }).click()
  const file = join(output, 'Training.take.zip')
  await (await download).saveAs(file)
  const { readFile } = await import('node:fs/promises')
  assert.equal((await readFile(file)).includes(Buffer.from('Local presenter text')), false)
  const raw = page.waitForEvent('download')
  await page.getByRole('link', { name: /Training - screen/ }).click()
  await (await raw).saveAs(join(output, 'raw.webm'))
  await page.getByRole('button', { name: 'Record another' }).click()
  await page.getByRole('button', { name: 'Preview sources' }).waitFor()
  await singleVideo(page, output)
  assert.deepEqual(traffic, [])
  return file
}

// A presenter can also leave the session with one finished, watchable movie.
async function singleVideo(page: Page, output: string) {
  const { ffmpeg, quiet, run } = await import('../src/node/platform')
  const { importTake } = await import('../src/node/record')
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const btn = (name: string) => page.getByRole('button', { name, exact: true })
  await btn('Single video').click()
  await page.getByLabel('Take name').fill('Combined')
  await btn('Preview sources').click()
  await btn('Start recording').click()
  await page.getByRole('button', { name: 'Mark a screen target' }).waitFor()
  await delay(1100)
  await page.getByRole('button', { name: 'Mark a screen target' }).click()
  await btn('Pause').click()
  await delay(700)
  await btn('Resume').click()
  await delay(1180)
  await btn('Stop & save').click()
  const player = page.getByLabel('Recorded video')
  await player.waitFor()
  await player.evaluate((el: HTMLVideoElement) => el.play())
  await page.waitForFunction(
    () => document.querySelector<HTMLVideoElement>('.single-review')!.currentTime > 0.15,
  )
  await player.evaluate((el: HTMLVideoElement) => el.pause())
  await page.screenshot({ path: join(output, 'single-video.png') })
  const download = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Download video', exact: true }).click()
  const movie = await download
  const file = join(output, movie.suggestedFilename())
  await movie.saveAs(file)
  const meta = await probe(file)
  assert(
    Number(meta.format.duration) > 1.35 && Number(meta.format.duration) < 3.4,
    'Expected playback duration on the direct video download',
  )
  assert.equal(meta.streams.filter((s) => s.codec_type === 'video').length, 1)
  assert.equal(meta.streams.filter((s) => s.codec_type === 'audio').length, 1)
  const picture = await run(ffmpeg, [
    ...quiet,
    '-i',
    file,
    '-vf',
    // Chrome can encode the canvas with either full or limited range.
    'scale=in_range=auto:in_color_matrix=bt709',
    '-frames:v',
    '1',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    'pipe:1',
  ])
  const rgb = (x: number, y: number) => [...picture.subarray((y * 640 + x) * 3, (y * 640 + x) * 3 + 3)]
  const display = rgb(45, 43),
    camera = rgb(580, 315)
  assert(
    Math.abs(display[1] - 34) < 8 && Math.abs(camera[1] - 83) < 8,
    'Missing screen or presenter ' + display + ' / ' + camera,
  )
  const decoded = await run(ffmpeg, [
    ...quiet,
    '-i',
    file,
    '-vn',
    '-ac',
    '1',
    '-ar',
    '48000',
    '-f',
    'f32le',
    'pipe:1',
  ])
  const samples = new Float32Array(decoded.buffer, decoded.byteOffset, decoded.length / 4)
  function tone(f: number) {
    let re = 0,
      im = 0
    for (let i = 4800; i < 24000; i++) {
      re += Math.cos((2 * Math.PI * i * f) / 48000) * samples[i]
      im += Math.sin((2 * Math.PI * i * f) / 48000) * samples[i]
    }
    return Math.hypot(re, im) / 9600
  }
  assert(tone(440) > 0.004 && tone(260) > 0.004, 'Both independent audio sources must be present')
  const archive = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Download take', exact: true }).click()
  const zip = join(output, 'Combined.take.zip')
  await (await archive).saveAs(zip)
  const temp = await mkdtemp(join(tmpdir(), 'Combined recording '))
  try {
    const { project: p } = await importTake(join(temp, 'opened'), zip, 0, true)
    assert.equal(p.assets.length, 1)
    assert.equal(p.assets[0].hasAudio, true)
    assert(!p.assets[0].fps || p.assets[0].fps <= 31)
    assert.equal(p.assets[0].proxy, undefined)
    assert.equal(p.markers.length, 1)
    assert(p.assets[0].duration! > 1.4 && p.assets[0].duration! < 3.4)
    console.log(
      '✓ single video with presenter inset, mic and system tones, playback, download, and marker import',
      p.assets[0].duration,
    )
  } finally {
    await rm(temp, { force: true, recursive: true })
  }
}
