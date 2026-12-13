import { durationBytes, timedWebm, webmHeader, type WebmHeader } from './liveWebm'
import type { RecordingRequest, Source } from '../core/capture'

// The media is already compressed. A stored ZIP can reference the browser's
// existing files directly, without copying an entire take into JS memory.
const table = Uint32Array.from({ length: 256 }, (_, v) => {
  for (let i = 0; i < 8; i++) v = v & 1 ? 0xedb88320 ^ (v >>> 1) : v >>> 1
  return v
})
function crc(bytes: Uint8Array, prior = 0) {
  let value = prior ^ 0xffffffff
  for (let i = 0; i < bytes.length; i++) value = table[(value ^ bytes[i]) & 255] ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}
const u16 = (n: number) => [n & 255, (n >>> 8) & 255]
const u32 = (n: number) => [...u16(n), ...u16(n >>> 16)]
type Entry = { name: string; blob: Blob; crc: number }
function bundle(files: Entry[]) {
  let offset = 0
  const body: BlobPart[] = [],
    index: number[] = []
  for (const file of files) {
    const name = new TextEncoder().encode(file.name)
    const header = [
      ...u16(20),
      ...u16(0x800),
      ...u16(0),
      ...u16(0),
      ...u16(33),
      ...u32(file.crc),
      ...u32(file.blob.size),
      ...u32(file.blob.size),
      ...u16(name.length),
      ...u16(0),
    ]
    const start = new Uint8Array([0x50, 0x4b, 3, 4, ...header, ...name])
    body.push(start, file.blob)
    index.push(
      0x50,
      0x4b,
      1,
      2,
      ...u16(20),
      ...header,
      ...u16(0),
      ...u16(0),
      ...u16(0),
      ...u32(0),
      ...u32(offset),
      ...name,
    )
    offset += start.length + file.blob.size
    if (offset + 65536 >= 2 ** 32) return undefined
  }
  const end = new Uint8Array([
    0x50,
    0x4b,
    5,
    6,
    ...u32(0),
    ...u16(files.length),
    ...u16(files.length),
    ...u32(index.length),
    ...u32(offset),
    ...u16(0),
  ])
  return new Blob([...body, new Uint8Array(index), end], { type: 'application/zip' })
}
export type LocalFile = { name: string; url: string; size: number; source?: Source }
type Sink = {
  name: string
  source: Source
  stream?: FileSystemWritableFileStream
  handle?: FileSystemFileHandle
  parts: Blob[]
  started?: boolean
  field?: Pick<WebmHeader, 'offset' | 'ticks'>
  crc: number
}
type DirectoryPicker = (options: { mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>
export const pickFolder = (window as unknown as { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker
export class LocalTake {
  private files = new Map<Source, Sink>()
  private temporary?: FileSystemDirectoryHandle
  private disposed = false
  private bytes = 0
  private name = ''
  folderName = ''
  archiveRequested = false
  output: LocalFile[] = []
  archive?: LocalFile
  constructor(
    private request: RecordingRequest,
    private destination?: FileSystemDirectoryHandle,
  ) {}
  async prepare() {
    this.name =
      this.request.name
        .replace(/[\\/:*?"<>|.\x00-\x1f]/g, '-')
        .trim()
        .slice(0, 70) || 'Recording'
    const key = crypto.randomUUID().slice(0, 10)
    let dir: FileSystemDirectoryHandle | undefined
    if (this.destination) {
      this.folderName = this.name + ' ' + key
      dir = await this.destination.getDirectoryHandle(this.folderName, { create: true })
    } else {
      // File URLs and private windows do not always have an origin-private file system.
      try {
        this.temporary = await navigator.storage.getDirectory()
        this.folderName = 'cutline-' + key
        dir = await this.temporary.getDirectoryHandle(this.folderName, { create: true })
      } catch {
        this.temporary = undefined
        this.folderName = ''
      }
    }
    try {
      for (const item of this.request.sources) {
        const name = item.source + '.' + item.container
        const handle = await dir?.getFileHandle(name, { create: true })
        const stream = await handle?.createWritable()
        this.files.set(item.source, { source: item.source, name, handle, stream, parts: [], crc: 0 })
      }
      if (this.destination && dir) {
        const file = await dir.getFileHandle('take.json', { create: true })
        const stream = await file.createWritable()
        await stream.write(this.metadata())
        await stream.close()
      }
      if (this.disposed) await this.clear()
    } catch (error) {
      await this.clear()
      throw error
    }
  }
  private metadata() {
    return new TextEncoder().encode(JSON.stringify(this.request, null, 2))
  }
  async write(source: Source, blob: Blob) {
    const sink = this.files.get(source)!
    this.bytes += blob.size
    if (sink.stream) {
      if (this.destination && !sink.started && sink.name.endsWith('.webm')) {
        const header = await webmHeader(blob)
        if (header) {
          sink.field = { offset: header.offset, ticks: header.ticks }
          blob = header.blob
        }
      }
      sink.started = true
      await sink.stream.write(blob)
    } else sink.parts.push(blob)
    if (!this.destination && this.bytes < 2 ** 32)
      sink.crc = crc(new Uint8Array(await blob.arrayBuffer()), sink.crc)
    return !sink.stream && this.bytes > 512 * 1024 ** 2
  }
  private file(name: string, blob: Blob, source?: Source) {
    return { name, url: URL.createObjectURL(blob), size: blob.size, source }
  }
  get combined() {
    return !!this.request.combined
  }
  get direct() {
    return !!this.destination
  }
  async finish(marks: RecordingRequest['marks'] = [], elapsed?: number) {
    this.request.elapsed = elapsed
    if (marks.length) this.request.marks = marks
    const bytes = this.metadata()
    const files: Entry[] = [{ name: 'take.json', blob: new Blob([bytes]), crc: crc(bytes) }]
    for (const sink of this.files.values()) {
      if (sink.field && elapsed && sink.stream) {
        await sink.stream.write({
          type: 'write',
          position: sink.field.offset,
          data: durationBytes(sink.field, elapsed),
        })
      }
      await sink.stream?.close()
      sink.stream = undefined
      const blob = sink.handle
        ? await sink.handle.getFile()
        : new Blob(sink.parts, { type: sink.parts[0]?.type })
      if (!blob.size) throw new Error('No data from ' + sink.source + '.')
      files.push({ name: sink.name, crc: sink.crc, blob })
      const filename = this.combined
        ? this.name + sink.name.slice(sink.name.lastIndexOf('.'))
        : this.name + ' - ' + sink.name
      // ZIP checksums cover the original stream, which Studio indexes on
      // import. Direct downloads can carry a duration independently.
      const direct =
        !this.destination && elapsed && sink.name.endsWith('.webm') ? await timedWebm(blob, elapsed) : blob
      this.output.push(this.file(filename, direct, sink.source))
    }
    if (this.destination) {
      const folder = await this.destination.getDirectoryHandle(this.folderName)
      const file = await folder.getFileHandle('take.json')
      const stream = await file.createWritable()
      await stream.write(bytes)
      await stream.close()
    }
    if (!this.destination) {
      const archive = bundle(files)
      if (archive) this.archive = this.file(this.name + '.take.zip', archive)
    }
  }
  async clear() {
    this.disposed = true
    for (const file of this.output) URL.revokeObjectURL(file.url)
    if (this.archive) URL.revokeObjectURL(this.archive.url)
    for (const sink of this.files.values()) await sink.stream?.abort().catch(() => {})
    if (this.temporary && this.folderName)
      await this.temporary.removeEntry(this.folderName, { recursive: true }).catch(() => {})
    this.files.clear()
  }
}
