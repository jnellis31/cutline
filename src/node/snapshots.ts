import { lstat, readFile, readdir } from 'node:fs/promises'
import type { Stats } from 'node:fs'
import { join, resolve } from 'node:path'
import { gzip, gunzip } from 'node:zlib'
import { promisify } from 'node:util'
import { z } from 'zod'
import { invariant, ProjectSchema, validate, versionOf, type Project, type Version } from '../core/model'
import { atomic } from './platform'

export const projectPath = (dir: string) => join(dir, 'project.json')
const versionPath = (dir: string, n: number) => join(dir, 'versions', n + '.json')
const compress = promisify(gzip)
const decompress = promisify(gunzip)
export const projectLimit = 64 * 1024 * 1024
const maxGzipBytes = projectLimit + 128 * 1024

// Keep small documents readable, and ensure every committed document is also
// readable through our import and reload paths (including multibyte names).
export function encodeProject(p: Project, compact = false) {
  const content = JSON.stringify(p)
  const size = Buffer.byteLength(content)
  invariant(
    size <= projectLimit,
    'Project metadata exceeds 64 MiB. Split this production into smaller projects.',
  )
  return compact || size > 256 * 1024 ? content : JSON.stringify(p, null, 2) + '\n'
}

const Info = ProjectSchema.pick({
  id: true,
  name: true,
  version: true,
  versionNote: true,
  versionAt: true,
  versionAuthor: true,
  revision: true,
  duration: true,
  fps: true,
  updatedAt: true,
  status: true,
})
type Info = z.infer<typeof Info>
function summary(p: Project): Info {
  const { id, name, revision, updatedAt, status } = p
  return { id, name, revision, updatedAt, status, ...versionOf(p) }
}
// Only small, descriptive fields are cached. All edits, reads for rendering,
// restores and project archives always use a fully validated document.
const recent = new Map<string, Info>()
function remember(key: string, info: Info) {
  if (recent.size >= 512) recent.delete(recent.keys().next().value!)
  recent.set(key, info)
}
function metadataKey(file: string, info: Stats) {
  return [resolve(file), info.ino, info.size, info.mtimeMs, info.ctimeMs].join('|')
}
const indexSchema = z.strictObject({ size: z.int().positive(), modified: z.number(), data: Info })
async function locate(dir: string, version?: number) {
  let file = projectPath(dir)
  if (version !== undefined) {
    invariant(Number.isSafeInteger(version) && version > 0, 'Invalid version number')
    file = versionPath(dir, version)
    const gz = await lstat(file + '.gz').catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') throw err
      return undefined
    })
    if (gz) {
      invariant(gz.isFile() && gz.size <= maxGzipBytes, 'Invalid compressed project file')
      return { file: file + '.gz', stat: gz, version, compressed: true }
    }
  }
  const stat = await lstat(file)
  invariant(stat.isFile() && stat.size <= projectLimit, 'Invalid project file')
  return { file, stat, version, compressed: false }
}
type FileRef = Awaited<ReturnType<typeof locate>>
async function loadFile({ file, stat, version, compressed }: FileRef) {
  const bytes = await readFile(file)
  const raw = compressed ? await decompress(bytes, { maxOutputLength: projectLimit }) : bytes
  invariant(raw.length <= projectLimit, 'Project metadata too large')
  const p = validate(JSON.parse(raw.toString('utf8')))
  invariant(version === undefined || p.version === version, 'Version does not match its filename')
  remember(metadataKey(file, stat), summary(p))
  return p
}
export async function readProject(dir: string, version?: number) {
  return loadFile(await locate(dir, version))
}
export async function projectInfo(dir: string) {
  const ref = await locate(dir)
  return recent.get(metadataKey(ref.file, ref.stat)) ?? summary(await loadFile(ref))
}
export async function saveProject(dir: string, p: Project, content: string) {
  const path = projectPath(dir)
  await atomic(path, content)
  // A read error in this optional optimization must never reject a committed edit.
  const info = await lstat(path).catch(() => null)
  if (info) remember(metadataKey(path, info), summary(p))
}

export async function archiveVersion(dir: string, p: Project) {
  const file = versionPath(dir, p.version) + '.gz'
  await atomic(file, await compress(encodeProject(p, true), { level: 1 }))
  try {
    const info = await lstat(file)
    const data = summary(p)
    remember(metadataKey(file, info), data)
    await atomic(file + '.info', JSON.stringify({ size: info.size, modified: info.mtimeMs, data }))
  } catch {
    // The .info file is optional. A missing index falls back to the snapshot.
  }
}
export async function versionNumbers(dir: string) {
  const files = await readdir(join(dir, 'versions')).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err
    return [] as string[]
  })
  const numbers = new Set<number>()
  for (const file of files) {
    const match = /^([1-9]\d*)\.json(?:\.gz)?$/.exec(file)
    if (match && Number.isSafeInteger(Number(match[1]))) numbers.add(Number(match[1]))
  }
  return [...numbers].sort((a, b) => b - a)
}
async function cachedInfo(ref: FileRef, id: string) {
  const key = metadataKey(ref.file, ref.stat)
  const existing = recent.get(key)
  if (existing) return existing
  if (!ref.compressed) return
  try {
    const path = ref.file + '.info'
    const meta = await lstat(path)
    if (!meta.isFile() || meta.size > 8192) return
    const { size, modified, data } = indexSchema.parse(JSON.parse(await readFile(path, 'utf8')))
    if (
      size === ref.stat.size &&
      modified === ref.stat.mtimeMs &&
      data.version === ref.version &&
      data.id === id
    ) {
      remember(key, data)
      return data
    }
  } catch {
    // Ignore stale, absent or invalid sidecars, including in copied workspaces.
  }
}
export async function versions(dir: string) {
  const current = await projectInfo(dir)
  const list: Version[] = [versionOf(current)]
  const numbers = (await versionNumbers(dir)).filter((n) => n < current.version)
  for (let i = 0; i < numbers.length; i += 16) {
    const group = await Promise.all(
      numbers.slice(i, i + 16).map(async (n) => {
        const ref = await locate(dir, n)
        return { ref, info: await cachedInfo(ref, current.id) }
      }),
    )
    // Only tiny index files are read concurrently. A fallback can be 64 MiB.
    for (const { ref, info } of group) {
      const data = info ?? (await loadFile(ref))
      invariant(data.id === current.id, 'Version belongs to another project')
      list.push(versionOf(data))
    }
  }
  return list
}
