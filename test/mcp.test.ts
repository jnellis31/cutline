import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { serve } from '../src/node/server'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createProject, readProject } from '../src/node/store'
import { root, demo } from '../src/node/platform'
import { probe } from '../src/node/media'
import { speechReady } from '../src/node/speech'
const edits = {
  revision: 0,
  note: 'Add opening card',
  operations: [
    {
      op: 'clip.add',
      track: 'titles',
      clip: {
        id: 'title',
        name: 'Welcome',
        kind: 'text',
        text: 'Open your project',
        start: 0,
        duration: 30,
        size: 24,
      },
    },
  ],
}
async function connect(t: TestContext, opts: string[] = []) {
  const dir = await mkdtemp(join(tmpdir(), 'Cutline MCP '))
  await createProject(dir, 'MCP', { width: 320, height: 180, duration: 30 })
  const client = new Client({ name: 'cutline-test', version: '1.0.0' })
  t.after(async () => {
    await client.close()
    await rm(dir, { recursive: true, force: true })
  })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', join(root, 'src/node/cli.ts'), '-p', dir, 'mcp', ...opts],
      stderr: 'pipe',
    }),
  )
  const { tools } = await client.listTools()
  async function call(name: string, args: Record<string, unknown> = {}, error = false) {
    const response = await client.callTool({ name, arguments: args })
    const content = response.content as { type: string; text?: string; data?: string }[]
    assert.equal(!!response.isError, error, name + ' ' + content[0]?.text?.slice(0, 500))
    return { value: JSON.parse(content[0].text ?? '{}'), content }
  }
  return { dir, client, tools, call }
}
test('project MCP links support live tools, access changes and revocation', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'Cutline HTTP MCP '))
  await createProject(dir, 'Main')
  const app = await serve({ project: dir, port: 0 })
  const clients: Client[] = []
  t.after(async () => {
    for (const client of clients) await client.close()
    app.server.closeAllConnections()
    app.server.close()
    await rm(dir, { recursive: true, force: true })
  })
  const base = app.url + 'api/projects/'
  const headers = { 'X-Cutline': '1', 'Content-Type': 'application/json' }
  async function link(key: string, proposalsOnly?: boolean) {
    const response = await fetch(base + key + '/mcp', {
      method: 'POST',
      headers,
      body: JSON.stringify({ proposalsOnly }),
    })
    assert.equal(response.status, 200)
    return (await response.json()).url as string
  }
  async function connectUrl(url: string) {
    const client = new Client({ name: 'cutline-http-test', version: '1' })
    clients.push(client)
    await client.connect(new StreamableHTTPClientTransport(new URL(url)))
    return client
  }
  const url = await link('current')
  assert.equal(url, await link('current'))
  assert.equal(new URL(url).origin, new URL(app.url).origin)
  assert.equal((await fetch(url)).status, 405)
  for (const origin of ['null', 'https://untrusted.invalid']) {
    assert.equal((await fetch(url, { method: 'POST', headers: { origin } })).status, 403)
  }
  const direct = await connectUrl(url)
  assert((await direct.listTools()).tools.some((t) => t.name === 'apply_edits'))
  const other = await createProject(join(dir, '.projects', 'other'), 'Second')
  const second = await connectUrl(await link('other'))
  const result = await direct.callTool({ name: 'apply_edits', arguments: { batch: edits } })
  assert(!result.isError)
  assert.equal((await readProject(dir)).revision, 1)
  const inspect = await second.callTool({ name: 'inspect_project', arguments: { full: true } })
  assert.equal(JSON.parse((inspect.content as { text: string }[])[0].text).id, other.id)
  assert.equal((await readProject(join(dir, '.projects', 'other'))).revision, 0)
  const limited = await link('current', true)
  assert.notEqual(limited, url)
  assert.equal(await link('current'), limited)
  assert.equal((await fetch(url, { method: 'POST' })).status, 404)
  const review = await connectUrl(limited)
  assert(!(await review.listTools()).tools.some((t) => t.name === 'apply_edits'))
  const batch = { revision: 1, note: 'Rename', operations: [{ op: 'project.set', changes: { name: 'New' } }] }
  assert((await review.callTool({ name: 'apply_edits', arguments: { batch } })).isError)
  assert(!(await review.callTool({ name: 'propose_edits', arguments: { batch } })).isError)
  assert.equal((await readProject(dir)).revision, 1)
  assert.equal((await fetch(base + 'current/mcp', { headers, method: 'DELETE' })).status, 204)
  assert.equal((await fetch(limited, { method: 'POST' })).status, 404)
  assert.notEqual(await link('current'), limited)
})

test('MCP discovers compact schemas, previews an uncommitted edit and exports the committed revision', async (t) => {
  const { dir, tools, call } = await connect(t)
  assert(JSON.stringify(tools).length < 20000)
  const scan = await call('preflight', { batch: edits, audio: false })
  assert.equal(scan.value.counts.total, 0)
  assert.equal((await call('preflight')).value.counts.warnings, 2)
  assert(!tools.some((t) => t.name === 'record_display'))
  assert(tools.some((t) => t.name === 'recorder'))
  assert.equal((await call('recorder', { command: 'status' })).value.enabled, false)
  assert.equal((await call('inspect_project')).value.revision, 0)
  assert.equal((await call('edit_schema', { operation: 'clip.add' })).value.properties.op.const, 'clip.add')
  const preview = await call('preview_frame', { frame: 12, batch: edits, height: 90 })
  assert.equal(preview.content[1].type, 'image')
  assert.equal(Buffer.from(preview.content[1].data!, 'base64').subarray(1, 4).toString(), 'PNG')
  assert.deepEqual(preview.value.clips, ['title'])
  assert.equal((await call('apply_edits', { batch: edits, dryRun: true })).value.version, 2)
  assert.equal((await readProject(dir)).revision, 0)
  assert.equal((await call('apply_edits', { batch: edits })).value.revision, 1)
  assert.equal((await call('inspect_clip', { id: 'title' })).value.clip.text, 'Open your project')
  const range = await call('inspect_range', { start: 0, end: 5, limit: 1 })
  assert.equal(range.value.clips[0].id, 'title')
  assert.equal(range.value.total, 1)
  const sheet = await call('contact_sheet', { frames: [0, 10, 20], width: 240, columns: 2 })
  assert.equal(sheet.content[1].type, 'image')
  assert.deepEqual(
    sheet.value.frames.map((a: { frame: number }) => a.frame),
    [0, 10, 20],
  )
  assert.equal(sheet.value.rows, 2)
  await call('contact_sheet', { frames: [30] }, true)
  await call('apply_edits', { batch: edits }, true)
  const file = (
    await call('render_video', { revision: 1, options: { start: 6, end: 15, format: 'mp4', quality: 'draft' } })
  ).value.path
  assert.equal((await probe(file)).streams[0].width, 320)
  const list = await call('check_export')
  assert.equal(list.value[0].name, basename(file))
  const check = await call('check_export', { name: basename(file), options: { frames: 9 } })
  assert.equal(check.value.video.frames, 9)
  await call('check_export', { name: '../outside.mp4' }, true)
  await call('render_video', { revision: 0 }, true)
  assert.equal((await call('restore_version', { version: 1, revision: 1 })).value.version, 3)
})
test('agent imports are scoped to the configured input directory and support caption sidecars', async (t) => {
  const { dir, call } = await connect(t)
  await copyFile(join(demo, 'media', 'horizon.png'), join(dir, 'inbox', 'logo.png'))
  await writeFile(join(dir, 'inbox', 'help.srt'), '1\n00:00:00,000 --> 00:00:01,000\nClick here.\n')
  assert.deepEqual((await call('list_inbox')).value.files.sort(), ['help.srt', 'logo.png'])
  await call('import_media', { path: '../project.json' }, true)
  assert.equal((await call('import_media', { path: 'logo.png' })).value.asset.kind, 'image')
  assert.equal((await call('import_media', { path: 'help.srt' })).value.cues, 1)
  assert.match((await call('get_subtitles', { format: 'vtt' })).value.subtitles, /Click here/)
  assert.deepEqual((await call('read_feedback')).value.comments, [])
})
test('proposal-only MCP excludes direct mutation and device tools even when a screen is specified', async (t) => {
  const { dir, tools, call } = await connect(t, ['--proposals-only', '--native-screen', ':0'])
  const names = tools.map((t) => t.name)
  for (const name of [
    'apply_edits',
    'restore_version',
    'recorder',
    'record_display',
    'display_session',
    'narrate',
    'import_media',
  ])
    assert(!names.includes(name), name)
  const sent = (await call('propose_edits', { batch: edits })).value
  assert.equal(sent.state, 'pending')
  assert.equal((await call('list_proposals', { id: sent.id })).value.batch.note, edits.note)
  assert.equal((await readProject(dir)).revision, 0)
})
test('optional speech pack works end-to-end over MCP', { skip: !speechReady(), timeout: 90000 }, async (t) => {
  const { call, dir } = await connect(t)
  const { clip } = (
    await call('narrate', {
      revision: 0,
      script: { text: 'Open the project and click the blue button to save your work.' },
    })
  ).value
  assert.equal(clip.kind, 'audio')
  const data = (await call('transcribe', { clip: clip.id })).value
  assert.equal(data.operation.op, 'track.add')
  const text = data.operation.track.clips.map((c: { text: string }) => c.text).join(' ')
  assert.match(text, /project/i)
  assert.match(text, /button/i)
  assert.equal((await readProject(dir)).revision, 1)
  assert((await call('analyze_audio', { id: clip.id })).value.peakDb < 0)
})

test(
  'MCP can start, mark and stop a native recording on an explicitly provided test display',
  { skip: !process.env.CUTLINE_TEST_DISPLAY, timeout: 25000 },
  async (t) => {
    const { dir, call } = await connect(t, [
      '--native-screen',
      process.env.CUTLINE_TEST_DISPLAY!,
      '--size',
      '800x600',
    ])
    const session = (command: string, details: Record<string, unknown> = {}, error = false) =>
      call('display_session', { command, ...details }, error)
    assert.equal((await session('status')).value.state, 'idle')
    await session('start', { name: 'Unbounded' }, true)
    assert.equal((await session('start', { seconds: 10, fps: 20, name: 'Desktop' })).value.state, 'recording')
    await session('start', { name: 'Clash', seconds: 1 }, true)
    await new Promise((resolve) => setTimeout(resolve, 730))
    const { mark } = (await session('mark', { name: 'Choose project', target: { x: 0.4, y: 0.82 } })).value
    assert(mark.seconds > 0 && mark.seconds < 5)
    const status = (await session('status')).value
    assert.equal(status.markers.length, 1)
    assert(status.frame > 0)
    const stopped = (await session('stop')).value
    assert.equal(stopped.state, 'done')
    assert.equal(stopped.result.clipIds.length, 1)
    const p = await readProject(dir)
    assert.equal(p.markers.at(-1)?.name, 'Choose project')
    assert.equal(p.markers.at(-1)?.target?.x, 0.4)
    assert.equal(p.markers.at(-1)?.target?.assetId, p.assets[0].id)
    assert.equal(p.markers.at(-1)?.frame, Math.min(p.duration - 1, Math.round(p.fps * mark.seconds)))
    assert(p.assets[0].duration! < 5)
    await session('mark', {}, true)
    const blocking = (await call('record_display', { name: 'Second take', seconds: 0.8 })).value
    assert.equal(blocking.assetIds.length, 1)
    assert.equal((await readProject(dir)).assets.length, 2)
  },
)
