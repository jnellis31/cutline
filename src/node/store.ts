import { Readable } from 'node:stream'
import { createWriteStream, existsSync } from 'node:fs'
import { cp, lstat, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { finished, pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { ZipFile } from 'yazl'
import * as unzip from 'yauzl'
import { applyBatch, checkRevision, Conflict, revise, type Batch } from '../core/edits'
import {
  id,
  invariant,
  mediaFile,
  newProject,
  timelineOf,
  uid,
  type Project,
  type Timeline,
  type Asset,
} from '../core/model'
import { anchorsOf } from '../core/timing'
import { demo, publishExclusive, workspaces } from './platform'
import {
  archiveVersion,
  encodeProject,
  projectInfo,
  projectLimit,
  projectPath,
  readProject,
  saveProject,
  versionNumbers,
} from './snapshots'
export { projectPath, readProject, versions } from './snapshots'

export function projectDir(value: string) {
  return resolve(basename(value) === 'project.json' ? dirname(value) : value)
}
export function assetFiles(p: Project) {
  return new Set(
    p.assets.flatMap((a) => [a.file, ...(a.proxy ? [a.proxy] : []), ...(a.thumbnail ? [a.thumbnail] : [])]),
  )
}
export async function mediaPath(dir: string, relative: string) {
  invariant(mediaFile.safeParse(relative).success, 'Invalid asset path')
  const path = join(dir, relative)
  invariant(
    (await lstat(join(dir, 'media'))).isDirectory() && (await lstat(path)).isFile(),
    'Media must be a regular file in this project',
  )
  return path
}
export async function verifyFiles(dir: string, p: Project) {
  const list = [...assetFiles(p)]
  for (let i = 0; i < list.length; i += 32)
    await Promise.all(list.slice(i, i + 32).map((file) => mediaPath(dir, file)))
}
export async function createProject(dir: string, name: string, options: Partial<Timeline> = {}, key?: string) {
  const p = newProject(name, options, key)
  await mkdir(join(dir, 'media'), { recursive: true })
  await mkdir(join(dir, 'inbox'), { recursive: true })
  await writeFile(projectPath(dir), encodeProject(p), { flag: 'wx' })
  return p
}
export async function acquire(dir: string) {
  const path = join(dir, '.cutline-write')
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const fd = await open(path, 'wx', 0o600)
      try {
        await fd.writeFile(String(process.pid))
      } finally {
        await fd.close()
      }
      return () => rm(path, { force: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const pid = Number(await readFile(path, 'utf8').catch(() => ''))
      if (attempt > 2 && pid > 0) {
        try {
          process.kill(pid, 0)
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'ESRCH') await rm(path, { force: true })
        }
      }
      await delay(15 + Math.random() * 25)
    }
  }
  throw new Conflict('Another editor is writing this project. Try again.')
}
type Change = Project | { project: Project; after: () => Promise<void> }
export async function update(dir: string, change: (p: Project) => Change | Promise<Change>) {
  const release = await acquire(dir)
  try {
    const before = await readProject(dir)
    const changeSet = await change(before)
    const next = 'project' in changeSet ? changeSet.project : changeSet
    if (next === before && 'after' in changeSet) {
      await changeSet.after()
      return before
    }
    invariant(next.revision === before.revision + 1, 'Invalid revision')
    invariant(next.id === before.id, 'Cannot change the project identifier')
    const content = encodeProject(next)
    if (next.version !== before.version) {
      await verifyFiles(dir, next)
      await archiveVersion(dir, before)
    }
    await saveProject(dir, next, content)
    if ('after' in changeSet) await changeSet.after()
    return next
  } finally {
    await release()
  }
}
export async function apply(dir: string, batch: Batch, dryRun = false) {
  if (dryRun) return applyBatch(await readProject(dir), batch)
  return update(dir, (p) => applyBatch(p, batch))
}
export async function appendAssets(dir: string, assets: Asset[], author = 'Editor') {
  return update(dir, (p) =>
    revise(
      p,
      { assets: [...p.assets, ...assets] },
      'Imported ' + (assets.length === 1 ? assets[0].name.slice(0, 140) : assets.length + ' assets'),
      author,
    ),
  )
}
export async function restore(
  dir: string,
  version: number,
  revision: number,
  author = 'Editor',
  history?: 'undo' | 'redo',
) {
  const snapshot = await readProject(dir, version)
  return update(dir, (p) => {
    checkRevision(p, revision)
    invariant(snapshot.id === p.id && version < p.version, 'Invalid project snapshot')
    return revise(
      p,
      timelineOf(snapshot),
      history === 'undo' ? 'Undo edit' : history === 'redo' ? 'Redo edit' : 'Restored version ' + version,
      author,
      undefined,
      anchorsOf(snapshot),
    )
  })
}
export type Summary = {
  key: string
  name: string
  version: number
  duration: number
  fps: number
  updatedAt: string
  status: Project['status']
}
export async function createLibrary(initial?: string) {
  const main = initial ? projectDir(initial) : join(workspaces, 'horizon')
  const library = initial ? join(main, '.projects') : workspaces
  const key = initial ? 'current' : 'horizon'
  if (!initial && !existsSync(projectPath(main))) {
    await mkdir(workspaces, { recursive: true })
    await cp(demo, main, { recursive: true, force: false })
  }
  await readProject(main)
  await mkdir(join(main, 'inbox'), { recursive: true })
  const directory = (value: string) => {
    invariant(id.safeParse(value).success, 'Invalid project key')
    return value === key ? main : join(library, value)
  }
  async function directories() {
    const entries = await readdir(library, { withFileTypes: true }).catch(() => [])
    return new Set([
      key,
      ...entries.filter((e) => e.isDirectory() && id.safeParse(e.name).success).map((e) => e.name),
    ])
  }
  async function list() {
    const keys = await directories()
    const result: Summary[] = []
    for (const value of keys) {
      try {
        const { name, version, duration, fps, updatedAt, status } = await projectInfo(directory(value))
        result.push({ key: value, name, version, duration, fps, updatedAt, status })
      } catch {
        /* Ignore folders that do not contain a readable Cutline project. */
      }
    }
    return result.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }
  return { directory, directories, list, key, library }
}
export type Library = Awaited<ReturnType<typeof createLibrary>>
export function zipProject(dir: string, p: Project, history = true) {
  const zip = new ZipFile()
  const stopper = new AbortController()
  zip.outputStream.once('close', () => stopper.abort())
  // One metadata entry at a time. Slow downloads apply backpressure instead
  // of retaining a buffer per edit. Portable ZIPs always contain plain JSON.
  async function addDocument(name: string, snapshot: Project) {
    const bytes = Buffer.from(encodeProject(snapshot))
    const stream = Readable.from([bytes])
    zip.addReadStream(stream, name, { size: bytes.length })
    await finished(stream, { signal: stopper.signal, cleanup: true })
  }
  const add = async () => {
    const files = assetFiles(p)
    await addDocument('project.json', p)
    if (history) {
      for (const version of await versionNumbers(dir)) {
        if (version >= p.version) continue
        const v = await readProject(dir, version)
        invariant(v.id === p.id, 'Version belongs to another project')
        for (const asset of assetFiles(v)) files.add(asset)
        await addDocument('versions/' + version + '.json', v)
      }
    }
    for (const relative of files) zip.addFile(await mediaPath(dir, relative), relative, { compress: false })
    zip.end()
  }
  zip.on('error', (e) => (zip.outputStream as Readable).destroy(e))
  void add().catch((e) => (zip.outputStream as Readable).destroy(e))
  return zip.outputStream
}
export async function pack(dir: string, out: string, history = true) {
  const p = await readProject(dir)
  await mkdir(dirname(out), { recursive: true })
  const temp = out + '.' + uid('packing')
  try {
    invariant(!existsSync(out), 'A file already exists at the destination')
    await pipeline(zipProject(dir, p, history), createWriteStream(temp, { flags: 'wx' }))
    await publishExclusive(temp, out)
    return { file: resolve(out), size: (await stat(out)).size }
  } finally {
    await rm(temp, { force: true })
  }
}
export async function extract(file: string, target: string, kind: 'project' | 'recording' = 'project') {
  const zip = await new Promise<unzip.ZipFile>((res, rej) =>
    unzip.open(file, { lazyEntries: true, strictFileNames: true }, (err, z) => (err ? rej(err) : res(z!))),
  )
  let total = 0
  try {
    invariant(zip.entryCount <= 50000, 'Archive contains too many files')
    await new Promise<void>((res, rej) => {
      zip.on('error', rej)
      zip.on('end', res)
      zip.on('entry', (entry: unzip.Entry) => {
        async function read() {
          const name = entry.fileName
          const json = name === 'project.json' || /^versions\/[1-9][0-9]{0,14}\.json$/.test(name)
          if (kind === 'recording') {
            invariant(
              zip.entryCount <= 5 &&
                /^(take\.json|(screen|camera|microphone|system)\.(webm|ogg|mp4))$/.test(name),
              'Unexpected recording entry ' + name,
            )
            if (name === 'take.json')
              invariant(entry.uncompressedSize < 4 * 1024 ** 2, 'Take description too large')
          } else {
            invariant(json || mediaFile.safeParse(name).success, 'Unexpected archive entry ' + name)
            if (json) invariant(entry.uncompressedSize <= projectLimit, 'Project metadata too large')
          }
          total += entry.uncompressedSize
          invariant(total < 100 * 1024 ** 3, 'Archive exceeds 100 GiB')
          const stream = await new Promise<NodeJS.ReadableStream>((ok, fail) =>
            zip.openReadStream(entry, (err, s) => (err ? fail(err) : ok(s!))),
          )
          await pipeline(stream, createWriteStream(join(target, name), { flags: 'wx' }))
          zip.readEntry()
        }
        void read().catch(rej)
      })
      zip.readEntry()
    })
  } finally {
    zip.close()
  }
}
export async function unpack(input: string, dir: string) {
  invariant(!existsSync(dir), 'Choose a new directory to open the archive')
  const temp = dir + '-' + uid('opening')
  await mkdir(join(temp, 'versions'), { recursive: true })
  await mkdir(join(temp, 'media'))
  await mkdir(join(temp, 'inbox'))
  try {
    await extract(input, temp)
    const p = await readProject(temp)
    await verifyFiles(temp, p)
    for (const version of await versionNumbers(temp)) {
      const snapshot = await readProject(temp, version)
      invariant(snapshot.id === p.id && version < p.version, 'Invalid project snapshot')
      await verifyFiles(temp, snapshot)
      await archiveVersion(temp, snapshot)
      await rm(join(temp, 'versions', version + '.json'))
    }
    await rename(temp, dir)
    return p
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
