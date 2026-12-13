import { invariant, uid, type Track, type Timeline } from './model'

function seconds(value: string) {
  const parts = value.replace(',', '.').split(':').map(Number)
  invariant(parts.length >= 2 && parts.every((n) => Number.isFinite(n) && n >= 0), 'Invalid subtitle timestamp')
  return parts.reduce((v, n) => v * 60 + n, 0)
}
export function parseCaptions(input: string, fps: number, name = 'Captions'): Track {
  const clips = []
  for (const block of input
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n[\t ]*\n+/)) {
    const lines = block.split('\n')
    const i = lines.findIndex((l) => l.includes('-->'))
    if (i < 0) continue
    const [a, b] = lines[i].split('-->').map((s) => s.trim().split(/\s+/)[0])
    const start = Math.round(seconds(a) * fps)
    const duration = Math.round(seconds(b) * fps) - start
    const text = lines
      .slice(i + 1)
      .join('\n')
      .replace(/<[^>]*>/g, '')
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&amp;', '&')
      .trim()
    if (text && duration > 0)
      clips.push({
        id: uid('cue'),
        kind: 'caption' as const,
        name: text.replaceAll('\n', ' ').slice(0, 80),
        text,
        start,
        duration,
      })
  }
  invariant(clips.length, 'No timed cues found. Choose a WebVTT or SRT file.')
  return { id: uid('captions'), name, kind: 'captions', clips }
}
function stamp(second: number, vtt: boolean) {
  const ms = Math.round(second * 1000)
  return (
    [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
      .map((n) => String(n).padStart(2, '0'))
      .join(':') +
    (vtt ? '.' : ',') +
    String(ms % 1000).padStart(3, '0')
  )
}
export function subtitleFile(
  p: Timeline,
  format: 'srt' | 'vtt',
  options: { start?: number; end?: number; track?: string } = {},
) {
  const vtt = format === 'vtt'
  const { start = 0, end = p.duration, track } = options
  invariant(
    Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end && end <= p.duration,
    'Invalid caption range.',
  )
  const tracks = track ? p.tracks.filter((t) => t.id === track) : p.tracks
  if (track)
    invariant(
      tracks.some((t) => t.clips.some((c) => c.kind === 'caption')),
      'Unknown caption track ' + track,
    )
  const clips = tracks
    .flatMap((t) =>
      t.clips.filter(
        (c) => c.kind === 'caption' && c.text?.trim() && c.start < end && c.start + c.duration > start,
      ),
    )
    .sort((a, b) => a.start - b.start)
  return (
    (vtt ? 'WEBVTT\n\n' : '') +
    clips
      .map((c, i) => {
        const a = stamp((Math.max(c.start, start) - start) / p.fps, vtt)
        const b = stamp((Math.min(c.start + c.duration, end) - start) / p.fps, vtt)
        const text = c
          .text!.replace(/\r\n?/g, '\n')
          .replace(/\n\s*\n/g, '\n')
          .trim()
          .replaceAll('&', '&amp;')
          .replaceAll('<', '&lt;')
          .replaceAll('>', '&gt;')
        return (vtt ? '' : i + 1 + '\n') + a + ' --> ' + b + '\n' + text + '\n'
      })
      .join('\n')
  )
}
