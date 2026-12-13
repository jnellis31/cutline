// Run outside the source tree so a missing dependency cannot fall back to
// the checkout. Use the packaged runtime for the CLI, HTTP worker and MCP.
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { setTimeout as delay } from 'node:timers/promises'
const run = promisify(execFile)
const stage = await mkdtemp(join(tmpdir(), 'Cutline external smoke '))
const zip =
  'Cutline-' +
  process.platform.replace('win32', 'windows').replace('darwin', 'macOS') +
  '-' +
  process.arch +
  '.zip'
const app = join(stage, 'Cutline'),
  win = process.platform === 'win32'
const node = join(app, 'runtime', win ? 'node.exe' : 'node')
const script = join(app, 'bin', 'cutline.mjs')
const env = {
  ...process.env,
  CUTLINE_WORKSPACE: join(stage, 'Studio workspaces'),
  CUTLINE_FFMPEG: '',
  CUTLINE_FFPROBE: '',
  NODE_PATH: '',
  NODE_OPTIONS: '',
  PATH: win ? process.env.SYSTEMROOT + '\\System32' : '/usr/bin:/bin',
}
const options = { cwd: stage, env, timeout: 90000 }
const command = async (...args) => JSON.parse((await run(node, [script, ...args], options)).stdout)
let server
try {
  const extract = async (name, dir) =>
    win
      ? run('tar', ['-xf', resolve('releases', name), '-C', dir])
      : run('unzip', ['-qo', resolve('releases', name), '-d', dir])
  await extract(zip, stage)
  for (const name of ['LICENSE', 'NOTICE']) {
    assert.equal(await readFile(join(app, name), 'utf8'), await readFile(name, 'utf8'))
  }
  const recorderHTML = await readFile(join(app, 'dist/recorder/Cutline Recorder.html'), 'utf8')
  assert(recorderHTML.includes('Apache License') && recorderHTML.includes('Cutline contributors'))
  if (!win) {
    const result = await run(join(app, 'cutline'), ['doctor'], options)
    assert.match(result.stdout, /ffmpeg version/)
  }
  const doctor = await command('doctor')
  assert.equal(doctor.node, 'v22.22.1')
  assert.equal(doctor.speechPack, false)
  const { directory } = await command('demo')
  assert.equal(directory, join(env.CUTLINE_WORKSPACE, 'horizon'))
  assert.equal((await command('-p', directory, 'validate', '--probe')).valid, true)
  const frame = await command('-p', directory, 'frame', '112f', 'opening.png', '--height', '180')
  assert.equal((await readFile(frame.file)).subarray(1, 4).toString(), 'PNG')
  assert.equal((await command('render', 'cut.mp4', '--height', '180', '--start', '7', '--end', '8')).frames, 30)
  assert.equal((await command('audit', 'cut.mp4', '--frames', '30')).video.frames, 30)
  assert.equal((await command('preflight')).counts.threads, 3)
  const lesson = await command('produce', join(app, 'examples', 'training.json'), join(stage, 'New lesson'))
  assert.equal(lesson.frames, 600)
  const board = await command(
    '-p',
    join(stage, 'New lesson'),
    'sheet',
    'board.png',
    '--count',
    '3',
    '--width',
    '180',
  )
  assert.equal(board.frames.length, 3)
  console.log(
    '✓ runtime, fonts, media tools, CLI, production brief, contact sheets, rendering and file checks outside the checkout',
  )
  const client = new Client({ name: 'portable-smoke', version: '1' })
  try {
    await client.connect(
      new StdioClientTransport({
        command: node,
        args: [script, '-p', directory, 'mcp'],
        env,
        cwd: stage,
        stderr: 'inherit',
      }),
    )
    assert((await client.listTools()).tools.some((t) => t.name === 'preview_frame'))
    assert(!(await client.callTool({ name: 'inspect_project', arguments: {} })).isError)
  } finally {
    await client.close()
  }
  server = spawn(node, [script, 'serve', '--port', '0'], {
    cwd: stage,
    env,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const url = await new Promise((ok, no) => {
    const timeout = setTimeout(() => no(new Error('Studio failed to listen')), 15000)
    server.once('exit', (code) => {
      clearTimeout(timeout)
      no(new Error('Studio exited ' + code))
    })
    server.stdout.on('data', (chunk) => {
      const url = chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]
      if (url) {
        clearTimeout(timeout)
        ok(url)
      }
    })
  })
  for (const path of [
    '',
    'record',
    'api/config',
    'api/projects/horizon',
    'api/projects/horizon/media/alpenglow.png',
  ])
    assert.equal((await fetch(url + path)).status, 200, path)
  const api = url + 'api/projects/horizon/'
  const project = await (await fetch(api)).json()
  const res = await fetch(api + 'export', {
    method: 'POST',
    headers: { 'x-cutline': '1', 'content-type': 'application/json' },
    body: JSON.stringify({ revision: project.revision, options: { height: 180, start: 0, end: 18 } }),
  })
  let job = await res.json()
  const end = Date.now() + 30000
  while (['queued', 'running'].includes(job.state) && Date.now() < end) {
    await delay(100)
    job = await (await fetch(api + 'jobs/' + job.id)).json()
  }
  assert.equal(job.state, 'done', job.error)
  const data = await (await fetch(api + 'jobs/' + job.id + '/download')).arrayBuffer()
  assert(data.byteLength > 1000)
  console.log('✓ packaged MCP, editor and recorder routes, worker and download')
  if (process.argv.includes('--speech')) {
    await extract('Cutline-speech.zip', app)
    for (const notice of [
      'Apache-2.0.txt',
      'ONNX-Runtime-LICENSE.txt',
      'ONNX-Runtime-ThirdPartyNotices.txt',
      'LGPL-3.0.txt',
      'GPL-3.0.txt',
    ])
      assert((await readFile(join(app, 'speech/licenses', notice))).length > 500)
    assert.equal((await command('voices')).installed, true)
    await command('transcribe', 'voice-1', '-o', 'auto.vtt')
    const cue = await readFile(join(stage, 'auto.vtt'), 'utf8')
    assert.match(cue, /morning/i)
    console.log('✓ optional speech pack transcribed bundled speech offline')
  }
} finally {
  if (server && server.exitCode === null) {
    server.kill()
    await new Promise((ok) => server.once('exit', ok))
  }
  await rm(stage, { force: true, recursive: true })
}
