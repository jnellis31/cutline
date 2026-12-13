// The only inputs are a platform triple and Tauri's explicit build switches.
// Never package the developer's node_modules tree, preferences or workspaces.
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { desktopNotices } from './desktop-notices.mjs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url)
process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const [mode, ...args] = process.argv.slice(2)
if (!['prepare', 'dev', 'build'].includes(mode)) throw new Error('Choose prepare, dev or build')
const flag = args.indexOf('--target')
const triple = flag !== -1 ? args[flag + 1] : null
const targets = {
  'aarch64-apple-darwin': 'darwin-arm64',
  'x86_64-apple-darwin': 'darwin-x64',
  'x86_64-pc-windows-gnu': 'win32-x64',
  'x86_64-pc-windows-msvc': 'win32-x64',
  'aarch64-unknown-linux-gnu': 'linux-arm64',
  'x86_64-unknown-linux-gnu': 'linux-x64',
}
if (
  args.some((a) => a.startsWith('--target=') || a === '-t') ||
  (flag !== -1 && !Object.hasOwn(targets, triple))
)
  throw new Error('Pass --target followed by a supported Rust target triple')
const target = triple ? targets[triple] : process.platform + '-' + process.arch
const config = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'))
if (config.version !== require('../package.json').version) throw new Error('Application versions do not match.')
const run = (...command) => execFileSync(process.execPath, command, { stdio: 'inherit' })
run('scripts/build.mjs')
run('scripts/portable.mjs', '--desktop-engine', target)
desktopNotices(triple)
if (process.platform === 'darwin' && target.startsWith('darwin-')) {
  // Keep valid upstream signatures. Seal any unsigned native helpers locally
  // before Tauri seals the parent app. No Apple account is needed for this.
  const root = 'src-tauri/engine'
  for (const path of readdirSync(root, { recursive: true })) {
    if (!/(^|\/)(node|ffmpeg|ffprobe)$|\.node$/.test(path)) continue
    const file = join(root, path)
    if (!statSync(file).isFile()) continue
    try {
      execFileSync('codesign', ['--verify', '--strict', file], { stdio: 'pipe' })
    } catch {
      execFileSync('codesign', ['--force', '--sign', '-', '--timestamp=none', file], { stdio: 'inherit' })
    }
    execFileSync('codesign', ['--verify', '--strict', file])
  }
}
if (mode !== 'prepare') {
  const cli = join(dirname(require.resolve('@tauri-apps/cli/package.json')), 'tauri.js')
  if (mode === 'build' && !args.includes('--bundles') && !args.includes('--no-bundle'))
    args.push(
      '--bundles',
      target.startsWith('darwin-') ? 'app,dmg' : target === 'win32-x64' ? 'nsis' : 'deb,rpm',
    )
  if (mode === 'dev') args.push('--no-watch')
  run(cli, mode, ...args)
}
