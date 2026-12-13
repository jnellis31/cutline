// Sign only completed, reviewed desktop packages. The CI build never needs
// the signing key. The public release contains only artifacts and latest.json.
import { execFileSync } from 'node:child_process'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const cli = join(dirname(require.resolve('@tauri-apps/cli/package.json')), 'tauri.js')
export const packages = {
  'darwin-aarch64-app': 'Cutline-macOS-arm64.app.tar.gz',
  'darwin-x86_64-app': 'Cutline-macOS-x64.app.tar.gz',
  'windows-x86_64-nsis': 'Cutline-windows-x64-setup.exe',
  'linux-x86_64-deb': 'Cutline-linux-x64.deb',
  'linux-aarch64-deb': 'Cutline-linux-arm64.deb',
  'linux-x86_64-rpm': 'Cutline-linux-x64.rpm',
  'linux-aarch64-rpm': 'Cutline-linux-arm64.rpm',
}
const releaseUrl = (version, name) =>
  'https://github.com/jnellis31/cutline/releases/download/v' + version + '/' + name
const lines = (s) => Buffer.from(s, 'base64').toString('utf8').trim().split(/\r?\n/)

// Cross-check the Tauri CLI output against the embedded public key, including
// minisign's signature over the trusted filename and version comment.
async function verifyPackage(file, signature, pubkey, version) {
  const raw = Buffer.from(lines(pubkey)[1], 'base64')
  const [, packet, comment, global] = lines(signature)
  const sig = Buffer.from(packet, 'base64')
  const prefix = 'trusted comment: '
  if (
    raw.length !== 42 ||
    sig.length !== 74 ||
    sig.toString('ascii', 0, 2) !== 'ED' ||
    !sig.subarray(2, 10).equals(raw.subarray(2, 10)) ||
    !comment.startsWith(prefix)
  )
    throw new Error('Wrong update signing key or signature format')
  const trusted = comment.slice(prefix.length)
  const fields = trusted.split('\t')
  const key = createPublicKey({
    format: 'der',
    type: 'spki',
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw.subarray(10)]),
  })
  const proof = Buffer.concat([sig.subarray(10), Buffer.from(trusted)])
  if (
    !verify(null, proof, key, Buffer.from(global, 'base64')) ||
    !fields.includes('version:' + version) ||
    !fields.includes('file:' + basename(file))
  )
    throw new Error('Incorrect signed version or filename for ' + basename(file))
  const hash = createHash('blake2b512')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  if (!verify(null, hash.digest(), key, sig.subarray(10)))
    throw new Error('Package signature failed for ' + basename(file))
}

export async function updateFeed(directory, config, key) {
  const {
    version,
    plugins: { updater },
  } = config
  if (!/^\d+\.\d+\.\d+$/.test(version) || !updater.requireSignedVersion)
    throw new Error('Expected a stable version and requireSignedVersion')
  const path = join(directory, 'latest.json')
  const feed = key ? { version, platforms: {} } : JSON.parse(await readFile(path, 'utf8'))
  if (!key && (feed.version !== version || Object.keys(feed.platforms).length !== Object.keys(packages).length))
    throw new Error('Incorrect release version or platform list')
  for (const [target, name] of Object.entries(packages)) {
    const file = join(directory, name)
    const info = await lstat(file)
    if (!info.isFile() || !info.size) throw new Error('Missing package ' + name)
    const url = releaseUrl(version, name)
    if (key) {
      const args = [cli, 'signer', 'sign', '--private-key-path', key, '--app-version', version]
      if (!process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD) args.push('--password', '')
      const proof = file + '.sig'
      if (await lstat(proof).catch(() => null))
        throw new Error('Remove the existing signature file before signing ' + name)
      try {
        execFileSync(process.execPath, [...args, file], { stdio: 'ignore' })
        feed.platforms[target] = { url, signature: (await readFile(proof, 'utf8')).trim() }
      } finally {
        await rm(proof, { force: true })
      }
    }
    const entry = feed.platforms[target]
    if (entry?.url !== url) throw new Error('Incorrect download URL for ' + target)
    await verifyPackage(file, entry.signature, updater.pubkey, version)
  }
  if (key) {
    const tmp = path + '.part'
    await writeFile(tmp, JSON.stringify(feed, null, 2) + '\n', { flag: 'wx' })
    await rename(tmp, path)
  }
  return feed
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [, , mode, directory = 'releases'] = process.argv
  const config = require('../src-tauri/tauri.conf.json')
  if (!['sign', 'verify'].includes(mode)) throw new Error('Choose sign or verify')
  if (config.version !== require('../package.json').version) throw new Error('Version mismatch')
  const key =
    mode === 'sign'
      ? process.env.TAURI_SIGNING_PRIVATE_KEY_PATH || join(homedir(), '.tauri', 'cutline.key')
      : undefined
  const feed = await updateFeed(resolve(directory), config, key)
  console.log(
    'Verified all ' + Object.keys(feed.platforms).length + ' updater packages for Cutline ' + feed.version,
  )
}
