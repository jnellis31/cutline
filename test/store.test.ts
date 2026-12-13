import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, writeFile, rm, symlink, stat, readdir } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import { tmpdir } from 'node:os'
import { pipeline } from 'node:stream/promises'
import { join } from 'node:path'
import { ZipFile } from 'yazl'
import {
  createProject,
  readProject,
  apply,
  restore,
  versions,
  pack,
  unpack,
  mediaPath,
  appendAssets,
} from '../src/node/store'
import { propose, listProposals, decideProposal, getProposal } from '../src/node/proposals'
import { Conflict, type Batch } from '../src/core/edits'
import { nativeArgs, controlRecorder } from '../src/node/record'
import { serve } from '../src/node/server'
async function project(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'Cutline storage test '))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await createProject(dir, 'Training')
  return dir
}
const batch: Batch = {
  revision: 0,
  author: 'Agent',
  note: 'A title',
  operations: [
    {
      op: 'clip.add',
      track: 'titles',
      clip: { name: 'Title', kind: 'text', text: 'Save your work', id: 'hero', duration: 67, start: 0 },
    },
  ],
}
test('concurrent writers serialize and stale revisions never silently succeed', async (t) => {
  const dir = await project(t)
  const dry = await apply(dir, batch, true)
  assert.equal(dry.version, 2)
  assert.equal((await readProject(dir)).version, 1)
  const results = await Promise.allSettled(Array.from({ length: 6 }, () => apply(dir, batch)))
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  for (const result of results) if (result.status === 'rejected') assert(result.reason instanceof Conflict)
  assert.deepEqual(
    (await versions(dir)).map((v) => v.version),
    [2, 1],
  )
  assert.equal((await readProject(dir, 1)).tracks[0].clips.length, 0)
  const after = await apply(dir, {
    revision: 1,
    note: 'Note',
    operations: [{ op: 'comment.add', comment: { frame: 32, author: 'Sam', body: 'Excellent' } }],
  })
  const back = await restore(dir, 1, after.revision)
  assert.equal(back.version, 3)
  assert.equal(back.comments.length, 1)
  assert.equal(back.tracks[0].clips.length, 0)
  assert.equal((await restore(dir, 2, back.revision)).tracks[0].clips.length, 1)
})
test('proposal decisions are serialized. Stale proposals can be declined with a reply', async (t) => {
  const dir = await project(t)
  const a = await propose(dir, batch)
  const b = await propose(dir, batch)
  assert.equal((await listProposals(dir)).length, 2)
  assert.equal((await readProject(dir)).revision, 0)
  const accept = () => decideProposal(dir, a.id, { decision: 'accept', reviewer: 'Maya' })
  const result = await Promise.allSettled([accept(), accept()])
  assert.equal(result.filter((r) => r.status === 'fulfilled').length, 1)
  await assert.rejects(decideProposal(dir, b.id, { decision: 'accept', reviewer: 'Maya' }), Conflict)
  assert.equal((await getProposal(dir, b.id)).state, 'pending')
  await decideProposal(dir, b.id, {
    decision: 'decline',
    reviewer: 'Sam',
    message: 'Keep the shorter introduction.',
  })
  assert.equal((await getProposal(dir, b.id)).message, 'Keep the shorter introduction.')
  assert.equal((await listProposals(dir)).length, 0)
  assert.equal((await listProposals(dir, true)).length, 2)
  assert.equal((await readProject(dir)).revision, 1)
  await assert.rejects(getProposal(dir, '../outside'))
})
test('portable archive carries media and optional history, never control state', async (t) => {
  const dir = await project(t)
  await writeFile(join(dir, 'media', 'logo.png'), 'portable media')
  await writeFile(join(dir, '.cutline-recorder.json'), 'redacted')
  await appendAssets(dir, [
    { id: 'img', kind: 'image', width: 20, height: 20, name: 'Logo', file: 'media/logo.png' },
  ])
  await apply(dir, { ...batch, revision: 1 })
  for (const history of [false, true]) {
    const target = join(dir, 'roundtrip-' + history)
    const zip = join(dir, 'copy-' + history + '.zip')
    await pack(dir, zip, history)
    assert.deepEqual(await unpack(zip, target), await readProject(dir))
    assert.equal((await versions(target)).length, history ? 3 : 1)
    assert.equal((await readFile(join(target, 'media', 'logo.png'))).toString(), 'portable media')
    await assert.rejects(stat(join(target, '.cutline-recorder.json')))
    await assert.rejects(unpack(zip, target), /new directory/)
  }
})
test('archives cannot install arbitrary files or follow media symlinks', async (t) => {
  const dir = await project(t)
  const zip = new ZipFile()
  const file = join(dir, 'bad.zip')
  const saved = pipeline(zip.outputStream, createWriteStream(file))
  zip.addBuffer(Buffer.from('not allowed'), '.cutline-recorder.json')
  zip.end()
  await saved
  await assert.rejects(unpack(file, join(dir, 'bad')), /Unexpected archive/)
  assert(!(await readdir(dir)).some((s) => s.startsWith('bad-')))
  if (process.platform !== 'win32') {
    await symlink(join(dir, 'project.json'), join(dir, 'media/linked.mov'))
    await assert.rejects(mediaPath(dir, 'media/linked.mov'), /regular/)
  }
})
test('compressed history works after a move, with no index and with legacy plain JSON', async (t) => {
  const dir = await project(t)
  const first = await readProject(dir)
  await apply(dir, batch)
  const second = await readProject(dir)
  await apply(dir, {
    ...batch,
    revision: 1,
    note: 'Text edit',
    operations: [{ op: 'clip.set', id: 'hero', changes: { text: 'A different title' } }],
  })
  const root = join(dir, 'versions')
  const file = join(root, '1.json.gz')
  const data = await readFile(file)
  assert.deepEqual([...data.subarray(0, 2)], [31, 139])
  assert.deepEqual(await readProject(dir, 1), first)
  const moved = await mkdtemp(join(tmpdir(), 'Cutline moved '))
  t.after(() => rm(moved, { recursive: true, force: true }))
  await cp(dir, moved, { recursive: true, preserveTimestamps: true })
  await writeFile(join(moved, 'versions', '1.json.gz.info'), '{not valid')
  await rm(join(moved, 'versions', '2.json.gz'))
  await writeFile(join(moved, 'versions', '2.json'), JSON.stringify(second))
  assert.deepEqual(await versions(moved), await versions(dir))
  const r = await restore(moved, 2, 2, 'Editor', 'undo')
  assert.equal(r.versionNote, 'Undo edit')
  assert.deepEqual(r.tracks, second.tracks)
  const redo = await restore(moved, 3, 3, 'Editor', 'redo')
  assert.equal(redo.versionNote, 'Redo edit')
  assert.equal(redo.tracks[0].clips[0].text, 'A different title')
  await assert.rejects(restore(moved, 1, 1, 'Editor', 'undo'), Conflict)
})
test('damaged or mismatched histories cannot change the cut or publish partial archives', async (t) => {
  const dir = await project(t)
  const before = await readProject(dir)
  const changed = await apply(dir, batch)
  const file = join(dir, 'versions', '1.json.gz')
  await writeFile(file, 'broken')
  await assert.rejects(restore(dir, 1, 1))
  const out = join(dir, 'broken.zip')
  await assert.rejects(pack(dir, out))
  assert(!(await readdir(dir)).some((s) => s.startsWith('broken.zip')))
  await rm(file)
  await writeFile(join(dir, 'versions', '1.json'), JSON.stringify({ ...before, id: 'other' }))
  await assert.rejects(restore(dir, 1, 1), /snapshot/)
  await assert.rejects(pack(dir, out), /another project/)
  await writeFile(join(dir, 'versions', '1.json'), JSON.stringify({ ...before, version: 2 }))
  await assert.rejects(restore(dir, 1, 1), /filename/)
  assert.deepEqual(await readProject(dir), changed)
  const copy = await pack(dir, out, false)
  assert(copy.size > 0)
  const contents = await readFile(out)
  await assert.rejects(pack(dir, out, false), /already exists/)
  assert.deepEqual(await readFile(out), contents)
})
test('import validates the identity of every archived version before publishing', async (t) => {
  const dir = await project(t)
  const first = await readProject(dir)
  const second = await apply(dir, batch)
  const zip = new ZipFile()
  const out = join(dir, 'invalid.zip')
  const done = pipeline(zip.outputStream, createWriteStream(out))
  zip.addBuffer(Buffer.from(JSON.stringify(second)), 'project.json')
  zip.addBuffer(Buffer.from(JSON.stringify({ ...first, id: 'unrelated' })), 'versions/1.json')
  zip.end()
  await done
  await assert.rejects(unpack(out, join(dir, 'opened')), /snapshot/)
  assert(!(await readdir(dir)).some((s) => s.startsWith('opened')))
})
test('native recording maps all streams independently, and the browser bridge starts disarmed', async (t) => {
  const dir = await project(t)
  const o = {
    position: 'append' as const,
    name: 'Capture',
    screen: ':8.0',
    camera: '/dev/video0',
    microphone: 'default',
    system: 'monitor',
    seconds: 4,
    size: '1280x720',
  }
  for (const [platform, device] of [
    ['linux', 'x11grab'],
    ['darwin', 'avfoundation'],
    ['win32', 'gdigrab'],
  ] as const) {
    const args = nativeArgs(o, dir, platform)
    assert(args.includes(device))
    assert.equal(args.filter((s) => s === '-map').length, 4)
    for (const source of ['camera', 'system', 'microphone', 'screen'])
      assert(args.includes(join(dir, source + '.mp4')))
  }
  assert.throws(() => nativeArgs({ name: 'x', seconds: 1, position: 0 }, dir), /Specify/)
  assert.deepEqual(await controlRecorder(dir, 'status'), { enabled: false, state: 'idle' })
  await assert.rejects(controlRecorder(dir, 'start'), /enable agent/)
})
test('loopback API requires same-origin writes, accepts ranges and rejects stale edits', async (t) => {
  const dir = await project(t)
  const app = await serve({ project: dir, port: 0 })
  t.after(() => {
    app.server.closeAllConnections()
    app.server.close()
  })
  const base = app.url + 'api/projects/current'
  const headers = { 'Content-Type': 'application/json', 'X-Cutline': '1' }
  const post = (endpoint: string, data: unknown, more: Record<string, string> = {}) =>
    fetch(base + endpoint, { method: 'POST', headers: { ...headers, ...more }, body: JSON.stringify(data) })
  const blank = await fetch(base + '/edit', { method: 'POST' })
  assert.equal(blank.status, 403)
  assert.equal((await post('/edit', batch, { Origin: 'https://external.invalid' })).status, 403)
  assert.equal((await post('/edit?preview=true', batch)).status, 200)
  assert.equal((await post('/edit', batch)).status, 200)
  assert.equal((await post('/edit', batch)).status, 409)
  const config = (await (await fetch(base + '/agent')).json()) as {
    mcpServers: { cutline: { args: string[] } }
  }
  assert(config.mcpServers.cutline.args.includes(dir))
  await writeFile(join(dir, 'media', 'video.mp4'), '12345678')
  const partial = await fetch(base + '/media/video.mp4', { headers: { range: 'bytes=2-4' } })
  assert.equal(partial.status, 206)
  assert.equal(await partial.text(), '345')
  // Offset retries can only resume from the actual end of the file.
  const created = await post('/recordings', {
    name: 'Test',
    position: 0,
    sources: [{ source: 'screen', container: 'webm' }],
  })
  const { id, token } = (await created.json()) as { id: string; token: string }
  const ownerHeaders = { ...headers, 'X-Cutline-Take': token }
  const path = base + '/recordings/' + id
  const put = (offset: number) =>
    fetch(path + '/screen?offset=' + offset, {
      method: 'PUT',
      headers: { 'X-Cutline': '1', 'X-Cutline-Take': token },
      body: 'abcdef',
    })
  assert.deepEqual(await (await fetch(base + '/recordings')).json(), [])
  assert.deepEqual(await (await fetch(app.url + 'api/unfinished')).json(), [])
  assert.equal((await post('/recordings/' + id + '/finish', {})).status, 400)
  assert.equal((await fetch(path, { headers, method: 'DELETE' })).status, 400)
  assert.equal(
    (await fetch(path + '/screen?offset=0', { method: 'PUT', headers: { 'X-Cutline': '1' }, body: 'abcdef' }))
      .status,
    400,
  )
  assert.equal((await put(0)).status, 200)
  const retry = await put(0)
  assert.equal(retry.status, 409)
  assert.equal(((await retry.json()) as { offset: number }).offset, 6)
  assert.equal((await put(6)).status, 200)
  const marks = [{ name: 'Setup', seconds: 0 }]
  assert.equal((await post('/recordings/' + id + '/checkpoint', { marks }, ownerHeaders)).status, 204)
  const { takeInfo } = await import('../src/node/record')
  assert.deepEqual((await takeInfo(dir, id)).request.marks, marks)
  assert.equal(
    (await post('/recordings/' + id + '/checkpoint', { marks, release: true }, ownerHeaders)).status,
    204,
  )
  const unfinished = (await (await fetch(app.url + 'api/unfinished')).json()) as { key: string; id: string }[]
  assert.equal(unfinished[0].key, 'current')
  assert.equal(unfinished[0].id, id)
  assert.equal((await fetch(path, { headers, method: 'DELETE' })).status, 204)
  assert.deepEqual(await (await fetch(base + '/recordings')).json(), [])
})
