import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { updateFeed, packages } from '../scripts/updates.mjs'
const require = createRequire(import.meta.url)
const cli = join(dirname(require.resolve('@tauri-apps/cli/package.json')), 'tauri.js')

test('desktop release signatures bind the version, platform file and package bytes', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'Cutline update test '))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const key = join(folder, 'temporary.key')
  execFileSync(process.execPath, [cli, 'signer', 'generate', '--ci', '--password', '', '--write-keys', key], {
    stdio: 'ignore',
  })
  const pubkey = (await readFile(key + '.pub', 'utf8')).trim()
  const config = { version: '2.0.0', plugins: { updater: { requireSignedVersion: true, pubkey } } }
  const names = Object.values(packages)
  for (const name of names) await writeFile(join(folder, name), 'fixture ' + name)
  const saved = await updateFeed(folder, config, key)
  assert.equal(Object.keys(saved.platforms).length, 7)
  assert.deepEqual(await updateFeed(folder, config), saved)
  const path = join(folder, 'latest.json')
  const entry = saved.platforms['darwin-aarch64-app']
  const url = entry.url
  entry.url = 'https://example.org/' + names[0]
  await writeFile(path, JSON.stringify(saved))
  await assert.rejects(updateFeed(folder, config), /Incorrect download URL/)
  entry.url = url
  saved.version = '2.1.0'
  for (const target of Object.values(saved.platforms)) target.url = target.url.replace('/v2.0.0/', '/v2.1.0/')
  await writeFile(path, JSON.stringify(saved))
  await assert.rejects(updateFeed(folder, { ...config, version: '2.1.0' }), /signed version/)
  saved.version = '2.0.0'
  for (const target of Object.values(saved.platforms)) target.url = target.url.replace('/v2.1.0/', '/v2.0.0/')
  await writeFile(path, JSON.stringify(saved))
  await writeFile(join(folder, names[0]), 'corrupted')
  await assert.rejects(updateFeed(folder, config), /Package signature failed/)
  entry.signature = saved.platforms['darwin-x86_64-app'].signature
  await writeFile(path, JSON.stringify(saved))
  await assert.rejects(updateFeed(folder, config), /filename/)
})
