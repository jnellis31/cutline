// Build relocatable distributions. Only the packaging machine needs npm and tar.
// Runtime downloads are cached locally and checked against pinned digests on each run.
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { copyFile, chmod, readFile, mkdir, readdir, rm, rename, stat, writeFile } from 'node:fs/promises'
import { join, resolve, basename } from 'node:path'
import { createHash } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { execFileSync } from 'node:child_process'
import { ZipFile } from 'yazl'
import { open } from 'yauzl'

const nodeVersion = 'v22.22.1'
const targets = {
  'linux-x64': '07c8aafa60644fb81adefa1ee7da860eb1920851ffdc9a37020ab0be47fbc10e',
  'linux-arm64': '1d1690e9aba47e887a275abc6d8f7317e571a0700deaef493f768377e99155f5',
  'win32-x64': '877cb93829e14fffbbc7903e7d8037336c9a79f3ea43c5d0b8c2379b79da56de',
  'darwin-arm64': '679ad4966339e4ef4900f57996714864e4211b898825bb840c3086c419fbcef2',
  'darwin-x64': '07b13722d558790fca20bb1ecf61bde24b7a4863111f7be77fc57251a407359a',
}
const args = process.argv.slice(2)
const desktop = args.includes('--desktop-engine')
const requested = args.filter((x) => !x.startsWith('--'))
const buildFor = args.includes('--all')
  ? Object.keys(targets)
  : requested.length
    ? requested
    : [process.platform + '-' + process.arch]
const cache = resolve('tmp', 'portable-cache')
const releases = resolve('releases')
const lock = JSON.parse(await readFile('package-lock.json', 'utf8')).packages
for (const path of [cache, releases]) await mkdir(path, { recursive: true })
async function digest(file, algorithm = 'sha256', encoding = 'hex') {
  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest(encoding)
}
async function download(url, hash, algorithm = 'sha256', encoding = 'hex') {
  const file = join(cache, basename(url))
  if (existsSync(file) && (await digest(file, algorithm, encoding)) === hash) return file
  for (let n = 0; n < 3; n++) {
    try {
      console.log('Fetching ' + basename(url))
      const response = await fetch(url, { signal: AbortSignal.timeout(240000) })
      if (!response.ok || !response.body)
        throw new Error('Download failed (' + response.status + ') for ' + url)
      await pipeline(response.body, createWriteStream(file + '.part'))
      if ((await digest(file + '.part', algorithm, encoding)) !== hash)
        throw new Error('Checksum mismatch for ' + url)
      await rename(file + '.part', file)
      return file
    } catch (e) {
      await rm(file + '.part', { force: true })
      if (n === 2) throw e
    }
  }
}
async function extractWindows(archive, folder, prefix) {
  const z = await new Promise((ok, no) =>
    open(archive, { lazyEntries: true }, (err, file) => (err ? no(err) : ok(file))),
  )
  await new Promise((ok, no) => {
    z.once('error', no)
    z.once('end', ok)
    z.on('entry', (entry) => {
      if ([prefix + '/node.exe', prefix + '/LICENSE'].includes(entry.fileName)) {
        z.openReadStream(entry, (err, stream) => {
          if (err) return no(err)
          pipeline(stream, createWriteStream(join(folder, basename(entry.fileName)))).then(
            () => z.readEntry(),
            no,
          )
        })
      } else z.readEntry()
    })
    z.readEntry()
  })
}
async function prepare(target) {
  if (!targets[target]) throw new Error('Supported targets are ' + Object.keys(targets).join(', '))
  const win = target.startsWith('win32')
  const dest = join(cache, 'extracted-' + target)
  await rm(dest, { force: true, recursive: true })
  await mkdir(join(dest, 'runtime'), { recursive: true })
  const prefix = 'node-' + nodeVersion + '-' + target.replace('win32', 'win')
  const nodeFile = await download(
    'https://nodejs.org/dist/' + nodeVersion + '/' + prefix + (win ? '.zip' : '.tar.gz'),
    targets[target],
  )
  if (win) await extractWindows(nodeFile, join(dest, 'runtime'), prefix)
  else {
    execFileSync('tar', [
      '-xzf',
      nodeFile,
      '--strip-components=1',
      '-C',
      join(dest, 'runtime'),
      prefix + '/bin/node',
      prefix + '/LICENSE',
    ])
    await rename(join(dest, 'runtime', 'bin', 'node'), join(dest, 'runtime', 'node'))
  }
  const binaryPackages = [
    '@napi-rs/canvas-' + target + (win ? '-msvc' : target.startsWith('linux') ? '-gnu' : ''),
    '@seankit/ffmpeg-' + target,
    '@seankit/ffprobe-' + target,
  ]
  for (const pkg of binaryPackages) {
    const folder = 'node_modules/' + pkg
    const { resolved, integrity } = lock[folder]
    const [algorithm, hash] = integrity.split('-')
    const file = await download(resolved, hash, algorithm, 'base64')
    await mkdir(join(dest, folder), { recursive: true })
    execFileSync('tar', ['-xzf', file, '--strip-components=1', '-C', join(dest, folder)])
  }
  return dest
}
async function zip(name, produce) {
  const file = join(releases, 'Cutline-' + name + '.zip')
  const z = new ZipFile()
  const out = pipeline(z.outputStream, createWriteStream(file + '.part'))
  z.on('error', (e) => z.outputStream.destroy(e))
  out.catch(() => {})
  const opts = (exec = false) => ({ mode: exec ? 0o100755 : 0o100644, mtime: new Date('2026-12-01T00:00:00Z') })
  const put = (name, data, exec) => z.addBuffer(Buffer.from(data), 'Cutline/' + name, opts(exec))
  async function add(src, path = src, filter = () => true) {
    if (!filter(path)) return
    const info = await stat(src)
    if (info.isDirectory()) {
      for (const item of (await readdir(src)).sort())
        await add(join(src, item), path ? path + '/' + item : item, filter)
    } else {
      const exec = /(^|\/)(node|node.exe|ffmpeg|ffprobe|cutline.mjs)$/.test(path)
      z.addFile(src, 'Cutline/' + path, {
        ...opts(exec),
        compress: !/[.](mp4|jpg|png|woff2|zip|gz|xz)$/.test(path),
      })
    }
  }
  try {
    await produce({ add, put })
    z.end()
    await out
    await rename(file + '.part', file)
  } catch (error) {
    z.outputStream.destroy(error)
    await rm(file + '.part', { force: true })
    throw error
  }
  console.log(basename(file) + '  ' + ((await stat(file)).size / 2 ** 20).toFixed(1) + ' MiB')
}
const common = [
  'examples',
  'docs',
  'README.md',
  'LICENSE',
  'NOTICE',
  'bin',
  'package.json',
  'package-lock.json',
]
// Use the same verified package selection and pinned runtime on desktop. The
// writable workspace and optional speech pack live outside these resources.
async function stageEngine(_target, produce) {
  const base = resolve('src-tauri/engine')
  await rm(base, { recursive: true, force: true })
  await mkdir(base, { recursive: true })
  async function add(src, path = src, filter = () => true) {
    if (!filter(path)) return
    if ((await stat(src)).isDirectory()) {
      await mkdir(join(base, path), { recursive: true })
      for (const item of (await readdir(src)).sort())
        await add(join(src, item), path ? path + '/' + item : item, filter)
    } else {
      const output = join(base, path)
      await mkdir(resolve(output, '..'), { recursive: true })
      await copyFile(src, output)
      await chmod(output, /(^|\/)(node|node.exe|ffmpeg|ffprobe|cutline.mjs)$/.test(path) ? 0o755 : 0o644)
    }
  }
  await produce({ add })
  console.log('Prepared Cutline desktop engine for ' + _target)
}

async function bundleTarget(target, dest) {
  const win = target.startsWith('win32'),
    mac = target.startsWith('darwin')
  const bundle = desktop ? stageEngine : zip
  await bundle(target.replace('win32', 'windows').replace('darwin', 'macOS'), async ({ put, add }) => {
    for (const f of [...common, 'dist']) await add(f, f, (p) => !p.endsWith('.map'))
    await add(dest, '')
    for (const [key, entry] of Object.entries(lock)) {
      if (!key || entry.dev || entry.os || key.includes('/@types/')) continue
      const browserOnly =
        /^node_modules\/(?:@fontsource-variable\/inter|react(?:-dom)?|lucide-react|scheduler|csstype)$/.test(
          key,
        )
      await add(key, key, (path) => {
        const rel = path.slice(key.length + 1)
        if (!rel) return true
        if (browserOnly) return /^(?:LICENSE\S*|package.json)$/i.test(rel)
        if (key === 'node_modules/@fontsource/inter')
          return /^(?:LICENSE\S*|package.json|files|files\/inter-latin-[45678]00-normal.woff2)$/i.test(rel)
        return !/^(node_modules|tests?|__tests__|\.github)(\/|$)/.test(rel) && !/[.](map|ts|mts|cts)$/.test(rel)
      })
    }
    if (desktop) return
    if (win) {
      put('cutline.cmd', '@echo off\r\n"%~dp0runtime\\node.exe" "%~dp0bin\\cutline.mjs" %*\r\n')
      for (const [label, cmd] of [
        ['Studio', 'serve'],
        ['Recorder', 'recorder'],
      ])
        put(
          'Open ' + label + '.cmd',
          '@echo off\r\ncall "%~dp0cutline.cmd" ' + cmd + ' --open --port 0\r\nif errorlevel 1 pause\r\n',
        )
    } else {
      const header = '#!/bin/sh\nset -eu\nbase="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"\n'
      put('cutline', header + 'exec "$base/runtime/node" "$base/bin/cutline.mjs" "$@"\n', true)
      for (const [label, cmd] of [
        ['Studio', 'serve'],
        ['Recorder', 'recorder'],
      ])
        put(
          'Open ' + label + (mac ? '.command' : '.sh'),
          header + 'exec "$base/cutline" ' + cmd + ' --open --port 0\n',
          true,
        )
    }
    put(
      'START HERE.txt',
      'CUTLINE     /     Local studio and recorder\n\nExtract the whole Cutline folder to a writable location. Open Studio or Open Recorder starts the app in your default browser. Keep the terminal open during use. Press Ctrl+C there to exit.\n\nLocal editing and exports work offline. A current desktop Chrome or Edge browser is recommended for screen sharing. No recording begins until you choose sources and start it or authorize a local agent.\n\nProjects live in workspaces beside this file. Keep a separate backup and move that folder before replacing this installation.\n\nCommand line    ' +
        (win ? 'cutline.cmd' : './cutline') +
        ' --help\nRead README.md for first steps, agent setup, media engines and limitations.\n',
    )
  })
}
if (desktop && buildFor.length !== 1) throw new Error('Choose one desktop target')
if (!args.includes('--source-only')) {
  // Keep downloads and compression bounded on small machines.
  for (const target of buildFor) {
    const dest = await prepare(target)
    if (!args.includes('--fetch')) await bundleTarget(target, dest)
  }
}
if (!desktop && !args.includes('--fetch')) {
  if (args.includes('--media-sources')) {
    const { mediaSources } = await import('./media-sources.mjs')
    await mediaSources({ zip, download, digest, cache, targets: Object.keys(targets) })
  }
  await zip('source', async ({ add }) => {
    for (const f of [
      ...common,
      '.gitignore',
      '.prettierrc',
      '.github/workflows/desktop.yml',
      'src',
      'scripts',
      'src-tauri/Cargo.toml',
      'src-tauri/Cargo.lock',
      'src-tauri/build.rs',
      'src-tauri/tauri.conf.json',
      'src-tauri/Info.plist',
      'src-tauri/Entitlements.plist',
      'src-tauri/src',
      'src-tauri/shell',
      'src-tauri/icon.svg',
      'src-tauri/icons',
      'test',
      'addons',
      'public',
      'index.html',
      'record.html',
      'tsconfig.json',
      'vite.config.ts',
    ])
      await add(f)
  })
  const lines = []
  for (const name of (await readdir(releases)).sort())
    if (name !== 'SHA256SUMS.txt' && !name.endsWith('.part') && (await stat(join(releases, name))).isFile())
      lines.push((await digest(join(releases, name))) + '  ' + name)
  await writeFile(join(releases, 'SHA256SUMS.txt'), lines.join('\n') + '\n')
}
