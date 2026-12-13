export function uid(prefix = 'id') {
  return prefix + '-' + crypto.randomUUID().slice(0, 12)
}
export function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value))
}
export function timecode(f: number, fps: number, short = false) {
  const rate = Math.round(fps),
    frame = Math.max(0, Math.round(f)),
    seconds = Math.floor(frame / rate)
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60, frame % rate]
  if (!parts[0]) parts.shift()
  if (short) parts.pop()
  return parts.map((v) => String(v).padStart(2, '0')).join(':')
}
