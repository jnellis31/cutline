import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { displayFrames } from '../src/ui/desktopDisplay'
import { ffmpeg, ffprobe, run } from '../src/node/platform'

type Message = { type: string; id: string; port: number; path: string; name: string; value: boolean }
async function launch(t: TestContext, dir?: string) {
  const root = dir ?? (await mkdtemp(join(tmpdir(), 'Cutline test profile ')))
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/node/desktop-main.ts'], {
    stdio: 'pipe',
    env: {
      ...process.env,
      CUTLINE_WORKSPACE: join(root, 'workspaces'),
      CUTLINE_SPEECH: join(root, 'speech'),
      DISPLAY: process.env.CUTLINE_TEST_DISPLAY || ':unused',
      WAYLAND_DISPLAY: '',
      XDG_SESSION_TYPE: 'x11',
    },
  })
  const exit = once(child, 'exit')
  let log = ''
  child.stderr.on('data', (chunk) => {
    log += chunk.toString()
  })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const reply = (id: string, value: string | null) => child.stdin.write(JSON.stringify({ id, value }) + '\n')
  async function message(type: string) {
    for (;;) {
      const line = await lines.next()
      assert(!line.done, 'Engine stopped before ' + type + ' ' + log)
      const data = JSON.parse(line.value) as Message
      if (data.type === type) return data
      assert.equal(data.type, 'busy')
    }
  }
  t.after(async () => {
    if (child.exitCode === null) child.kill()
    await exit
    if (!dir) await rm(root, { recursive: true, force: true })
  })
  const ready = await message('ready')
  const origin = 'http://127.0.0.1:' + ready.port
  const ticket = await fetch(origin + ready.path, { redirect: 'manual' })
  assert.equal(ticket.status, 303)
  const set = ticket.headers.get('set-cookie')!
  assert.match(set, /HttpOnly/)
  assert.match(set, /SameSite=Strict/)
  const cookie = set.split(';')[0]
  const request = (path: string, data?: unknown, headers: Record<string, string> = {}) =>
    fetch(origin + path, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { cookie, 'x-cutline': '1', 'content-type': 'application/json', ...headers },
      body: data === undefined ? undefined : JSON.stringify(data),
    })
  const post = (path: string, data: unknown) => request('/api/desktop/' + path, data)
  const update = (update: 'reserve' | 'release', id: number) =>
    child.stdin.write(JSON.stringify({ update, id }) + '\n')
  async function close() {
    child.stdin.end()
    assert.deepEqual(await exit, [0, null], log)
  }
  return { root, origin, ready, cookie, request, post, message, reply, update, close }
}

test(
  'one-time launches, recorder handoff, browser and native sessions are separate',
  { timeout: 20000 },
  async (t) => {
    const app = await launch(t)
    const { origin, request, post, ready, cookie } = app
    assert.equal((await fetch(origin + ready.path)).status, 403)
    assert.equal((await fetch(origin + '/api/config')).status, 403)
    assert.equal((await request('/api/config', undefined, { origin: 'http://localhost:2345' })).status, 403)
    assert.equal((await request('/api/config', undefined, { 'sec-fetch-site': 'cross-site' })).status, 403)
    assert.equal(
      (await fetch(origin + '/api/desktop/preferences', { method: 'POST', headers: { cookie } })).status,
      403,
    )
    const cfg = await (await request('/api/config')).json()
    assert.equal(cfg.project, 'horizon')
    assert.equal(cfg.desktop.platform, process.platform)
    const path = '/api/projects/horizon/mcp'
    assert.equal((await request(path, {}, { cookie: '' })).status, 403)
    const { url: mcp } = await (await request(path, {})).json()
    assert.equal(new URL(mcp).origin, origin)
    const response = await fetch(mcp, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    })
    assert.equal(response.status, 200)
    assert(
      (await response.json()).result.tools.some((tool: { name: string }) => tool.name === 'inspect_project'),
    )
    for (const path of ['https://example.org/edit', '/api/config', '/launch/fake']) {
      assert.equal((await post('link', { path })).status, 400)
    }
    const { url } = await (await post('link', { path: '/edit?project=horizon&frame=20' })).json()
    const link = await fetch(url, { redirect: 'manual' })
    assert.equal(link.headers.get('location'), '/edit?project=horizon&frame=20')
    assert.equal((await fetch(url)).status, 403)
    const browser = { cookie: link.headers.get('set-cookie')!.split(';')[0] }
    assert.notEqual(browser.cookie, cookie)
    const shared = await (await request('/api/config', undefined, browser)).json()
    assert.equal(shared.desktop, undefined)
    assert.equal(shared.recordingActivity, true)
    for (const path of [
      '/api/desktop/save',
      '/api/desktop/preferences',
      '/api/desktop/display',
      '/api/desktop/check-updates',
      '/API/Desktop/recorder',
    ]) {
      assert(!(await request(path, {}, browser)).ok)
    }
    assert.equal((await post('recorder', { project: 'horizon' })).status, 204)
    const route = await app.message('recorder')
    const open = await fetch(origin + route.path, { redirect: 'manual' })
    assert.equal(open.headers.get('location'), '/record?project=horizon')
    assert.equal(open.headers.get('set-cookie')!.split(';')[0], cookie)
    assert.equal((await post('recorder', { project: 'horizon', external: true })).status, 204)
    const external = await fetch(origin + (await app.message('browser')).path, { redirect: 'manual' })
    assert.equal(external.headers.get('set-cookie')!.split(';')[0], browser.cookie)
    const tab = await request('/api/recording-activity', undefined, browser)
    app.update('reserve', 1)
    assert.equal((await app.message('updateReady')).value, false)
    await tab.body!.cancel()
    const control = await request(
      '/api/projects/horizon/control/command',
      { token: 'invalid', command: 'status' },
      { cookie: '', 'x-cutline': 'recorder' },
    )
    assert.equal(control.status, 400)
    await app.close()
  },
)

test('only the shell can reserve a quiet engine for an update', { timeout: 20000 }, async (t) => {
  const app = await launch(t)
  const { request, post, message, update } = app
  assert.match((await (await request('/api/config')).json()).desktop.version, /^\d+\.\d+\.\d+$/)
  assert.equal((await post('check-updates', { url: 'https://example.com/download' })).status, 400)
  assert.equal((await post('check-updates', {})).status, 204)
  assert.deepEqual(await message('checkUpdates'), { type: 'checkUpdates' })
  const recording = await request('/api/recording-activity')
  assert.equal(recording.status, 200)
  update('reserve', 1)
  assert.deepEqual(await message('updateReady'), { type: 'updateReady', id: 1, value: false })
  await recording.body!.cancel()
  assert.equal((await message('busy')).value, false)
  const save = post('save', { url: '/api/projects/horizon/file' })
  const dialog = await message('save')
  update('reserve', 2)
  assert.equal((await message('updateReady')).value, false)
  app.reply(dialog.id, null)
  await save
  update('reserve', 3)
  assert.deepEqual(await message('updateReady'), { type: 'updateReady', id: 3, value: true })
  update('release', 2)
  assert.equal((await post('preferences', { author: 'Somebody' })).status, 503)
  assert.equal((await request('/api/recording-activity')).status, 503)
  assert.equal((await request('/api/projects/horizon/recordings', {})).status, 503)
  assert.equal((await request('/api/projects/horizon/export', {})).status, 503)
  update('release', 3)
  assert.equal((await post('preferences', { author: 'Riley' })).status, 204)
  await app.close()
})

test('an export started during an update download prevents installation', { timeout: 20000 }, async (t) => {
  const app = await launch(t)
  const path = '/api/projects/horizon'
  const { revision } = await (await app.request(path)).json()
  assert.equal((await app.post('check-updates', {})).status, 204)
  await app.message('checkUpdates')
  const response = await app.request(path + '/export', { revision, options: { format: 'mp4' } })
  assert.equal(response.status, 200)
  const { id } = await response.json()
  assert(id)
  app.update('reserve', 1)
  assert.equal((await app.message('updateReady')).value, false)
  const cancel = await fetch(app.origin + path + '/jobs/' + id, {
    method: 'DELETE',
    headers: { cookie: app.cookie, 'X-Cutline': '1' },
  })
  assert.equal(cancel.status, 200)
  await app.close()
})

test(
  'the desktop keeps preferences and saves only to the file selected in the native dialog',
  { timeout: 20000 },
  async (t) => {
    const app = await launch(t)
    const { root, post, request, message, reply } = app
    assert.equal((await post('preferences', { project: 'missing' })).status, 400)
    const created = await request('/api/projects', {
      name: 'Brief',
      width: 1280,
      height: 720,
      fps: 30,
      duration: 300,
      background: '#000000',
    })
    const { key } = await created.json()
    assert(key)
    assert.equal((await post('preferences', { author: 'Riley', project: key })).status, 204)
    for (const url of [
      'file:///private',
      'https://example.org/file',
      '/api/projects/horizon/agent',
      '/api/desktop/save',
      '/api/projects/horizon/media/../../file',
    ])
      assert.equal((await post('save', { url, name: 'local.zip' })).status, 400)
    const target = join(root, 'selected.json')
    const blocked = join(root, 'unselected.json')
    const save = post('save', {
      url: '/api/projects/horizon/file',
      name: 'download.json',
      destination: blocked,
    })
    const confirmation = await message('save')
    assert.equal(confirmation.name, 'project.json')
    assert.equal((await post('save', { url: '/api/projects/horizon/file' })).status, 400)
    reply(confirmation.id, target)
    assert.deepEqual(await (await save).json(), { saved: true })
    assert.deepEqual(await readFile(target), await readFile(join(root, 'workspaces/horizon/project.json')))
    await assert.rejects(stat(blocked), /ENOENT/)
    const blob = (name: string) =>
      fetch(app.origin + '/api/desktop/blob?name=' + encodeURIComponent(name), {
        method: 'POST',
        body: 'some new content',
        headers: { cookie: app.cookie, 'X-Cutline': '1', 'Content-Type': 'application/octet-stream' },
      })
    assert.equal((await blob('test.command')).status, 400)
    const canceled = blob('notes.json')
    reply((await message('save')).id, null)
    assert.deepEqual(await (await canceled).json(), { saved: false })
    const replace = blob('notes.json')
    reply((await message('save')).id, target)
    assert((await replace).ok)
    assert.equal(await readFile(target, 'utf8'), 'some new content')
    assert(!(await readdir(root)).some((p) => p.startsWith('.cutline-save-')))
    await app.close()
    const next = await launch(t, root)
    const cfg = await (await next.request('/api/config')).json()
    assert.equal(cfg.project, key)
    assert.equal(cfg.desktop.author, 'Riley')
    await next.close()
  },
)

test(
  'native display permission can be declined and arbitrary FFmpeg options are rejected',
  { timeout: 15000, skip: process.platform === 'win32' },
  async (t) => {
    const app = await launch(t)
    assert.equal((await app.post('display', { height: 1080, fps: 30, device: 'any' })).status, 400)
    const denied = app.post('display', { height: 1080, fps: 30 })
    app.reply((await app.message('confirmDisplay')).id, null)
    assert.equal((await denied).status, 403)
    await app.close()
  },
)

test('the display preview parser handles split headers, split frames and malformed data', async () => {
  const pack = (body: string) =>
    '--cutline\r\nContent-Type: image/jpeg\r\nContent-length: ' + body.length + '\r\n\r\n' + body + '\r\n'
  async function parse(content: string, size: number) {
    const read = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < content.length; i += size)
          controller.enqueue(Buffer.from(content.slice(i, i + size)))
        controller.close()
      },
    })
    const values = []
    for await (const frame of displayFrames(read)) values.push(Buffer.from(frame).toString())
    return values
  }
  for (const size of [1, 8, 35, 129, 2048])
    assert.deepEqual(await parse(pack('abc') + pack('defg'), size), ['abc', 'defg'])
  await assert.rejects(parse(pack('A').replace('length: 1', 'length: 1000000000'), 5), /size/)
  await assert.rejects(parse('a'.repeat(1100), 1), /header/)
})

// Only the explicitly supplied synthetic X server is eligible for this test.
test(
  'full display capture authorizes one take, pauses, resumes and produces decodable H.264',
  { timeout: 30000, skip: !process.env.CUTLINE_TEST_DISPLAY || process.platform !== 'linux' },
  async (t) => {
    const app = await launch(t)
    const preview = app.post('display', { height: 720, fps: 30 })
    app.reply((await app.message('confirmDisplay')).id, 'allow')
    const stream = await preview
    assert(stream.ok)
    const display = stream.headers.get('x-cutline-display')!
    assert(display)
    const recording = '/api/projects/horizon/recordings'
    const { id, token } = await (
      await app.request(recording, {
        name: 'Training',
        position: 'append',
        fps: 30,
        sources: [{ source: 'screen', container: 'mp4' }],
      })
    ).json()
    const take = recording + '/' + id
    const headers = { 'X-Cutline-Take': token, 'X-Cutline-Display': display }
    const act = async (action: string) => app.request(take + '/display', { action }, headers)
    assert.equal(
      (await app.request(take + '/display', { action: 'start' }, { ...headers, 'X-Cutline-Take': 'invalid' }))
        .status,
      400,
    )
    assert((await act('start')).ok)
    assert.equal((await app.request(take + '/finish', {}, headers)).status, 400)
    await wait(950)
    assert((await act('pause')).ok)
    const file = join(app.root, 'workspaces/horizon/.takes', id, 'screen.h264')
    const bytes = (await stat(file)).size
    assert(bytes > 0)
    await wait(400)
    assert.equal((await stat(file)).size, bytes)
    assert((await act('resume')).ok)
    await wait(900)
    assert((await act('stop')).ok)
    assert(!(await act('start')).ok)
    await stream.body?.cancel()
    const saved = await app.request(take + '/finish', { marks: [{ seconds: 0.2, name: 'Step 1' }] }, headers)
    const { project, ids } = await saved.json()
    assert(saved.ok)
    const asset = project.assets.find((a: { id: string }) => a.id === ids[0])
    assert(asset.duration > 1 && asset.duration < 2.5, asset.duration + 's including recording overhead')
    const media = join(app.root, 'workspaces/horizon', asset.file)
    const frames = await run(ffprobe, [
      '-v',
      'error',
      '-count_frames',
      '-select_streams',
      'v',
      '-show_entries',
      'stream=nb_read_frames',
      '-of',
      'csv=p=0',
      media,
    ])
    assert(Number(frames.toString()) > 30)
    await run(ffmpeg, ['-v', 'error', '-xerror', '-i', media, '-f', 'null', '-'])
    await app.close()
  },
)
