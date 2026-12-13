import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { invariant, type Project } from '../core/model'
import { subtitleFile } from '../core/captions'
import type { RenderOptions } from './render'

// Escape metadata separators and keep all user content on a single line.
function metadata(text: string) {
  return text.replace(/[\r\n\0]/g, ' ').replace(/[\\;#=]/g, (c) => '\\' + c)
}
function chapters(p: Project, start: number, end: number) {
  const markers = [...p.markers].sort((a, b) => a.frame - b.frame)
  const rows = new Map<number, string>()
  for (const marker of markers) {
    if (marker.frame >= end) break
    rows.set(Math.max(start, marker.frame), marker.name)
  }
  invariant(rows.size, 'There are no chapters in this range.')
  const titles = [...rows.entries()]
  const us = (frame: number) => Math.round(((frame - start) * 1e6) / p.fps)
  return (
    ';FFMETADATA1\n' +
    titles
      .map(([frame, name], i) => {
        return (
          '[CHAPTER]\nTIMEBASE=1/1000000\nSTART=' +
          us(frame) +
          '\nEND=' +
          us(titles[i + 1]?.[0] ?? end) +
          '\ntitle=' +
          metadata(name) +
          '\n'
        )
      })
      .join('')
  )
}
export function selectCaptionTrack(p: Project, id?: string): Project {
  if (!id) return p
  invariant(
    p.tracks.some((t) => t.id === id && t.clips.some((c) => c.kind === 'caption')),
    'Unknown caption track ' + id,
  )
  return {
    ...p,
    tracks: p.tracks.map((t) =>
      t.id === id ? t : { ...t, clips: t.clips.filter((c) => c.kind !== 'caption') },
    ),
  }
}

export async function attachments(
  p: Project,
  o: RenderOptions,
  start: number,
  end: number,
  dir: string,
  index: number,
) {
  const inputs: string[] = [],
    maps: string[] = ['-map_metadata', '-1']
  if (o.chapters || o.embedCaptions) {
    invariant(
      ['mp4', 'webm', 'mov'].includes(o.format ?? 'mp4'),
      'Chapters and subtitle streams are available in MP4, MOV and WebM.',
    )
    await mkdir(dir, { recursive: true })
  }
  if (o.chapters) {
    const file = join(dir, 'chapters.ffmeta')
    await writeFile(file, chapters(p, start, end))
    inputs.push('-f', 'ffmetadata', '-i', file)
    maps[1] = String(index)
    maps.push('-map_chapters', String(index++))
  } else maps.push('-map_chapters', '-1')
  if (o.embedCaptions) {
    let n = 0
    for (const t of p.tracks) {
      if (!t.clips.some((c) => c.kind === 'caption')) continue
      const content = subtitleFile(p, 'srt', { track: t.id, start, end })
      if (!content) continue
      const file = join(dir, 'subtitles-' + n + '.srt')
      await writeFile(file, content)
      inputs.push('-f', 'srt', '-i', file)
      const stream = ':s:' + n
      const name = t.name.replace(/[\r\n\0]/g, ' ')
      maps.push(
        '-map',
        String(index++) + ':s:0',
        '-disposition' + stream,
        '0',
        '-metadata:s' + stream,
        'title=' + name,
        '-metadata:s' + stream,
        'handler_name=' + name,
      )
      n++
    }
    invariant(n > 0, 'There are no captions in this export range.')
    maps.push('-c:s', o.format === 'webm' ? 'webvtt' : 'mov_text')
  }
  return { inputs, maps }
}
