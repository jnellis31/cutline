// Chromium records live WebM with an unknown segment length and no Duration.
// Add one 11-byte field to Segment Info for direct playback in other players.
// Parse only the first few KiB, leave indexed / unfamiliar containers untouched,
// and reuse Blob slices so even a long recording needs no full-file copy.
type ElementHead = { id: number; sizePos: number; data: number; end: number }
function head(bytes: Uint8Array, start: number): ElementHead | undefined {
  const length = (b: number) => (b ? Math.clz32(b) - 23 : 0)
  const idLength = length(bytes[start])
  if (!idLength || idLength > 4) return
  const sizePos = start + idLength
  const sizeLength = length(bytes[sizePos])
  const data = sizePos + sizeLength
  if (!sizeLength || data > bytes.length) return
  let id = 0
  for (let i = start; i < sizePos; i++) id = id * 256 + bytes[i]
  const mask = 0xff >> sizeLength
  let size = bytes[sizePos] & mask,
    unknown = size === mask
  for (let i = sizePos + 1; i < data; i++) {
    size = size * 256 + bytes[i]
    unknown = unknown && bytes[i] === 255
  }
  if (!unknown && !Number.isSafeInteger(size + data)) return
  return { id, sizePos, data, end: unknown ? Infinity : data + size }
}
type DurationField = { offset: number; ticks: number }
export type WebmHeader = DurationField & { blob: Blob }
export async function webmHeader(blob: Blob): Promise<WebmHeader | undefined> {
  const bytes = new Uint8Array(await blob.slice(0, 8192).arrayBuffer())
  const ebml = head(bytes, 0)
  if (ebml?.id !== 0x1a45dfa3 || ebml.end >= bytes.length) return
  const segment = head(bytes, ebml.end)
  if (segment?.id !== 0x18538067 || segment.end !== Infinity) return
  const info = head(bytes, segment.data)
  if (info?.id !== 0x1549a966 || info.end > bytes.length) return
  const length = info.data - info.sizePos
  const size = info.end - info.data + 11
  if (length > 4 || size >= 2 ** (length * 7) - 1) return
  let nanos = 1000000
  for (let at = info.data; at < info.end;) {
    const child = head(bytes, at)
    if (!child || child.end > info.end || child.id === 0x4489 || child.id === 0xbf) return
    if (child.id === 0x2ad7b1) {
      nanos = 0
      for (let i = child.data; i < child.end; i++) nanos = nanos * 256 + bytes[i]
      if (!Number.isSafeInteger(nanos) || !nanos) return
    }
    at = child.end
  }
  let encoded = size + 2 ** (7 * length)
  for (let i = info.data - 1; i >= info.sizePos; i--) {
    bytes[i] = encoded & 255
    encoded = Math.floor(encoded / 256)
  }
  // A valid Void occupies the field until the last packet is saved.
  const slot = new Uint8Array(11)
  slot.set([0xec, 0x89])
  const next = new Blob([bytes.subarray(0, info.end), slot, blob.slice(info.end)], { type: blob.type })
  return { blob: next, offset: info.end, ticks: 1e9 / nanos }
}
export function durationBytes(field: DurationField, seconds: number) {
  const bytes = new Uint8Array(11)
  bytes.set([0x44, 0x89, 0x88])
  new DataView(bytes.buffer).setFloat64(3, seconds * field.ticks, false)
  return bytes
}
export async function timedWebm(blob: Blob, seconds: number) {
  const header = await webmHeader(blob)
  if (!header) return blob
  const { offset, blob: reserved } = header
  return new Blob([reserved.slice(0, offset), durationBytes(header, seconds), reserved.slice(offset + 11)], {
    type: blob.type,
  })
}
