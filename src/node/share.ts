import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { invariant, uid, type Project } from '../core/model'
import type { ReviewData } from '../core/review'
import { publishExclusive, root } from './platform'
import { render, type Progress } from './render'

export async function reviewPage(video: string, file: string, p: Project, signal?: AbortSignal) {
  const template = await readFile(join(root, 'dist', 'recorder', 'review-template.html'), 'utf8')
  const [head, tail] = template.split('___CUTLINE_VIDEO___')
  invariant(head.includes('___CUTLINE_INFO___') && tail, 'Rebuild the offline review template.')
  const { name, id: project, version, versionAt, width, height, fps, duration, poster, markers } = p
  const data: ReviewData = {
    name,
    project,
    version,
    versionAt,
    width,
    height,
    fps,
    duration,
    poster,
    markers,
    comments: p.comments.filter((c) => !c.resolved),
  }
  // Only inert JSON appears before the player. Escape the HTML parser's end-tag sentinel.
  const info = JSON.stringify(data).replaceAll('<', '\\u003c')
  async function* html() {
    yield head.replace('___CUTLINE_INFO___', () => info)
    let rest: Buffer = Buffer.alloc(0)
    for await (const block of createReadStream(video, { signal })) {
      const bytes = rest.length ? Buffer.concat([rest, block]) : block
      const end = bytes.length - (bytes.length % 3)
      yield bytes.toString('base64', 0, end)
      rest = bytes.subarray(end)
    }
    yield rest.toString('base64')
    yield tail
  }
  await mkdir(dirname(file), { recursive: true })
  const temp = file + '.' + uid('review') + '.tmp'
  try {
    await pipeline(Readable.from(html()), createWriteStream(temp, { flags: 'wx' }), { signal })
    signal?.throwIfAborted()
    await publishExclusive(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}

export async function renderReview(
  dir: string,
  p: Project,
  path: string,
  progress?: (p: Progress) => void,
  signal?: AbortSignal,
) {
  invariant(!existsSync(path), 'Choose a new name for the review file.')
  const video = path + '.' + uid('review') + '.mp4'
  try {
    await render(
      dir,
      p,
      video,
      { height: Math.min(p.height, p.height > p.width ? 1280 : 720), format: 'mp4', quality: 'standard' },
      progress,
      signal,
    )
    await reviewPage(video, path, p, signal)
  } finally {
    await rm(video, { force: true })
  }
}
