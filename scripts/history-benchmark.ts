import { strict as assert } from 'node:assert'
import { mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { newProject, type Clip } from '../src/core/model'
import { archiveVersion, encodeProject, projectPath, readProject, versions } from '../src/node/snapshots'

const root = await mkdtemp(join(tmpdir(), 'Cutline history '))
const titles = 18000,
  snapshots = 12,
  seconds = 7200
const clips = Array.from({ length: titles }, (_, i): Clip => ({
  id: 't' + i,
  name: 'Step ' + i,
  kind: 'text',
  text: 'Step ' + i,
  size: 80,
  color: '#ffffff',
  start: i * 12,
  duration: 12,
}))
const p = newProject('Long training project', {
  duration: seconds * 30,
  fps: 30,
  tracks: [{ id: 'steps', kind: 'titles', name: 'Steps', clips }],
})
async function bytes(dir: string) {
  let total = 0
  for (const file of await readdir(join(dir, 'versions')))
    total += (await stat(join(dir, 'versions', file))).size
  return total
}
async function time(dir: string) {
  const start = performance.now()
  const data = await versions(dir)
  return { data, ms: +(performance.now() - start).toFixed(3) }
}
try {
  const plain = join(root, 'plain'),
    staging = join(root, 'staging'),
    compressed = join(root, 'indexed')
  await mkdir(join(plain, 'versions'), { recursive: true })
  for (let i = 1; i <= snapshots + 1; i++) {
    p.revision = i - 1
    p.version = i
    p.versionNote = 'Polish step ' + i
    p.tracks[0].clips[i].text = 'Updated step ' + i
    if (i <= snapshots) {
      await writeFile(join(plain, 'versions', i + '.json'), encodeProject(p, true))
      await archiveVersion(staging, p)
    }
  }
  for (const path of [plain, staging]) await writeFile(projectPath(path), encodeProject(p))
  // Move to a fresh path to ensure the first read cannot hit an index in memory.
  await rename(staging, compressed)
  // The browser has already loaded the current project when it opens history.
  await readProject(plain)
  await readProject(compressed)
  const baseline = await time(plain)
  const indexed = await time(compressed)
  const warm = await time(compressed)
  assert.deepEqual(indexed.data, baseline.data)
  assert.deepEqual(warm.data, baseline.data)
  assert.equal(warm.data.length, snapshots + 1)
  const plainBytes = await bytes(plain),
    indexedBytes = await bytes(compressed)
  console.log(
    JSON.stringify(
      {
        os: process.platform,
        arch: process.arch,
        node: process.version,
        seconds,
        titles,
        snapshots,
        jsonBytes: plainBytes,
        compressedBytesIncludingIndexes: indexedBytes,
        savedPercent: +(100 - (100 * indexedBytes) / plainBytes).toFixed(2),
        listMs: { json: baseline.ms, fromDiskIndexes: indexed.ms, fromMemoryIndexes: warm.ms },
      },
      null,
      2,
    ),
  )
} finally {
  await rm(root, { recursive: true, force: true })
}
