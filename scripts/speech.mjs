// Make an optional offline CPU pack. No npm post-installers, CUDA downloads or
// language models are needed to run the studio or recorder on their own.
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { cp, mkdir, readFile, readdir, rm, rename, writeFile, stat } from 'node:fs/promises'
import { join, resolve, dirname, basename } from 'node:path'
import { createHash } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { execFileSync } from 'node:child_process'
import { ZipFile } from 'yazl'
const lock = JSON.parse(await readFile('addons/speech/package-lock.json', 'utf8')).packages
const models = JSON.parse(await readFile('addons/speech/models.json', 'utf8'))
const tmp = resolve('tmp/speech-pack')
const dest = resolve('speech')
const cache = resolve('tmp/speech-cache')
const packages = [
  '@huggingface/transformers',
  '@huggingface/jinja',
  'kokoro-js',
  'phonemizer',
  'onnxruntime-common',
  'onnxruntime-node',
  'sharp',
  'detect-libc',
  'semver',
  '@img/colour',
]
for (const key of Object.keys(lock))
  if (/^node_modules\/@img\/sharp-(libvips-)?(darwin-(x64|arm64)|linux-(x64|arm64)|win32-x64)$/.test(key))
    packages.push(key.slice('node_modules/'.length))
async function digest(file, algorithm = 'sha256', encoding = 'hex') {
  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest(encoding)
}
async function download(urls, file, expected, algorithm = 'sha256', encoding = 'hex') {
  if (existsSync(file) && (await digest(file, algorithm, encoding)) === expected) return
  await mkdir(dirname(file), { recursive: true })
  console.log('Fetching ' + basename(file))
  for (const url of [...urls, ...urls]) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(240000) })
      if (!response.ok || !response.body) throw new Error('HTTP ' + response.status)
      await pipeline(response.body, createWriteStream(file + '.part'))
      if ((await digest(file + '.part', algorithm, encoding)) !== expected)
        throw new Error('Unexpected file digest')
      await rename(file + '.part', file)
      return
    } catch (e) {
      console.error(e.message)
      await rm(file + '.part', { force: true })
    }
  }
  throw new Error('Could not fetch a verified copy of ' + basename(file))
}
async function install() {
  await rm(tmp, { recursive: true, force: true })
  await mkdir(tmp, { recursive: true })
  for (const { key, model, rev, path, sha256 } of models) {
    const url = 'https://huggingface.co/' + model + '/resolve/'
    const file = join(cache, key, path)
    await download([url + rev + '/' + path, url + 'main/' + path], file, sha256)
    await cp(file, join(tmp, key, path))
  }
  for (const key of packages) {
    const def = lock['node_modules/' + key]
    const folder = join(tmp, 'node_modules', key),
      file = join(cache, basename(def.resolved))
    const [algorithm, hash] = def.integrity.split('-')
    await download([def.resolved], file, hash, algorithm, 'base64')
    await mkdir(folder, { recursive: true })
    execFileSync('tar', ['-xzf', file, '--strip-components=1', '-C', folder])
    if (key === '@huggingface/transformers') {
      // The Node build imports ONNX Runtime natively. The WebAssembly and
      // browser builds are not used by the speech worker.
      for (const item of await readdir(join(folder, 'dist'))) {
        if (!['transformers.node.mjs', 'transformers.node.cjs'].includes(item))
          await rm(join(folder, 'dist', item), { force: true })
      }
    }
  }
  await writeFile(
    join(tmp, 'cutline-speech.json'),
    JSON.stringify({ version: 1, models, packages }, null, 2) + '\n',
  )
  if (existsSync(dest) && !existsSync(join(dest, 'cutline-speech.json')))
    throw new Error('The speech directory already contains other files')
  const backup = tmp + '-old'
  if (existsSync(dest)) await rename(dest, backup)
  try {
    await rename(tmp, dest)
  } catch (err) {
    if (existsSync(backup)) await rename(backup, dest)
    throw err
  }
  await rm(backup, { recursive: true, force: true })
}
async function bundle() {
  const z = new ZipFile()
  await mkdir('releases', { recursive: true })
  const file = 'releases/Cutline-speech.zip'
  z.on('error', (err) => z.outputStream.destroy(err))
  const done = pipeline(z.outputStream, createWriteStream(file + '.part'))
  async function add(folder) {
    for (const item of (await readdir(folder, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const path = folder + '/' + item.name
      if (item.isDirectory()) await add(path)
      else if (item.isFile() && !path.endsWith('.map'))
        z.addFile(path, path, { mode: 0o100644, mtime: new Date('2026-12-01T00:00:00Z') })
    }
  }
  await add('speech')
  z.end()
  await done
  await rename(file + '.part', file)
  console.log(file + '  ' + ((await stat(file)).size / 2 ** 20).toFixed(1) + ' MiB')
}
if (!process.argv.includes('--pack-only')) await install()
if (!process.argv.includes('--prepare')) await bundle()
