// Smoke test the installed files in an isolated user profile. Wait for the
// React client to read Horizon and remember it, not just for a running PID.
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
const root = resolve(process.argv[2])
const mac = process.platform === 'darwin'
const windows = process.platform === 'win32'
const bundle = mac ? join(root, 'Contents') : root
const engine = join(bundle, mac ? 'Resources' : windows ? '.' : 'usr/lib/Cutline', 'engine')
const executable = join(bundle, mac ? 'MacOS/cutline' : windows ? 'cutline.exe' : 'usr/bin/cutline')
const node = join(engine, 'runtime', windows ? 'node.exe' : 'node')
const cli = join(engine, 'bin/cutline.mjs')
const home = await mkdtemp(join(tmpdir(), 'Cutline Desktop '))
const data = windows
  ? process.env.LOCALAPPDATA
  : mac
    ? join(home, 'Library/Application Support')
    : join(home, 'data')
const profile = join(data, 'com.jnellis31.cutline')
if (windows && process.env.GITHUB_ACTIONS !== 'true')
  throw new Error('Run Windows installer smoke tests in a clean CI runner.')
if (existsSync(profile)) throw new Error('Refusing to test against existing app data.')
const env = {
  ...process.env,
  HOME: home,
  CUTLINE_LAUNCH_DIAGNOSTICS: '1',
  XDG_DATA_HOME: data,
  XDG_CONFIG_HOME: join(home, 'config'),
  XDG_CACHE_HOME: join(home, 'cache'),
  WEBKIT_DISABLE_DMABUF_RENDERER: '1',
  CUTLINE_WORKSPACE: join(home, 'cli'),
}
const command = (...args) =>
  JSON.parse(execFileSync(node, [cli, ...args], { env, cwd: home, encoding: 'utf8', timeout: 60000 }))
try {
  for (const file of [
    executable,
    node,
    cli,
    join(engine, 'dist/desktop-main.mjs'),
    join(engine, 'DESKTOP-NOTICES.txt'),
  ])
    assert((await stat(file)).size > 0, file)
  assert(!existsSync(join(engine, 'workspaces')))
  const doctor = command('doctor')
  assert.equal(doctor.node, 'v22.22.1')
  console.log('Verified runtime and media tools on ' + process.platform + ' ' + process.arch)
  const child = spawn(executable, [], { env, cwd: home, stdio: ['ignore', 'inherit', 'inherit'] })
  const exit = once(child, 'exit')
  try {
    for (let i = 0; i < 240; i++) {
      assert.equal(child.exitCode, null, 'Cutline exited during launch')
      if (existsSync(join(profile, 'preferences.json'))) break
      await wait(250)
    }
    const prefs = JSON.parse(await readFile(join(profile, 'preferences.json'), 'utf8'))
    assert.equal(prefs.project, 'horizon')
    const project = join(profile, 'workspaces/horizon')
    assert(existsSync(join(project, 'project.json')))
    console.log('Studio loaded Horizon from its own user data directory.')
    const frame = command('-p', project, 'frame', '112f', join(home, 'test.png'), '--height', '180')
    assert.equal((await readFile(frame.file)).subarray(1, 4).toString(), 'PNG')
    console.log('Rendered an actual frame using the installed binaries.')
  } catch (error) {
    console.error(
      'Profile created:',
      existsSync(profile),
      'Project copied:',
      existsSync(join(profile, 'workspaces/horizon/project.json')),
    )
    if (existsSync(join(profile, 'launch.log')))
      console.error((await readFile(join(profile, 'launch.log'), 'utf8')).slice(-2400))
    if (windows) {
      const diagnostic =
        'Get-Process cutline,msedgewebview2,node -ErrorAction SilentlyContinue | Select-Object Id,ProcessName,MainWindowTitle | Format-Table'
      try {
        execFileSync('powershell.exe', ['-NoProfile', '-Command', diagnostic], { stdio: 'inherit' })
      } catch {
        /* no processes left */
      }
    }
    throw error
  } finally {
    child.kill()
    const timer = setTimeout(() => child.kill('SIGKILL'), 4000)
    await exit
    clearTimeout(timer)
    // Workers exit on pipe closure. Windows has a kill-on-close job.
    await wait(750)
  }
} finally {
  await rm(home, { recursive: true, force: true, maxRetries: 3 })
}
