import { z } from 'zod'
import { id, label, frameNumber, AnnotationSchema, ReplySchema, type Project, invariant, uid } from './model'
import type { Batch, Operation } from './edits'

const body = ReplySchema.shape.body
export const ReviewFile = z.strictObject({
  format: z.literal('cutline-feedback-1'),
  project: id,
  version: z.int().positive(),
  fps: z.number().positive(),
  versionAt: z.iso.datetime().optional(),
  notes: z
    .array(
      z.strictObject({
        author: label,
        frame: frameNumber,
        body,
        annotations: z.array(AnnotationSchema).max(64).optional(),
      }),
    )
    .max(5000),
  replies: z
    .array(z.strictObject({ thread: id, author: label, body }))
    .max(5000)
    .optional(),
  decision: z.strictObject({ author: label, status: z.enum(['Approved', 'Changes requested']) }).optional(),
})
export type ReviewFile = z.infer<typeof ReviewFile>
export type ReviewData = Pick<
  Project,
  'name' | 'version' | 'versionAt' | 'width' | 'height' | 'duration' | 'fps' | 'comments' | 'poster' | 'markers'
> & { project: string }
export function importFeedback(p: Project, raw: unknown): Batch {
  const file = ReviewFile.parse(raw)
  invariant(p.id === file.project, 'This feedback belongs to a different project.')
  invariant(
    p.version === file.version && p.fps === file.fps && (!file.versionAt || file.versionAt === p.versionAt),
    'These comments refer to a different cut (version ' +
      file.version +
      '). Compare the timing before transferring these notes.',
  )
  const operations: Operation[] = []
  const unique = new Set<string>()
  for (const note of file.notes) {
    const key = JSON.stringify([note.frame, note.author, note.body, note.annotations ?? []])
    if (
      unique.has(key) ||
      p.comments.some(
        (c) =>
          c.frame === note.frame &&
          c.body === note.body &&
          c.author === note.author &&
          JSON.stringify(note.annotations ?? []) === JSON.stringify(c.annotations ?? []),
      )
    )
      continue
    operations.push({ op: 'comment.add', comment: { id: uid('comment'), ...note } })
    unique.add(key)
  }
  for (const { thread, author, body } of file.replies ?? []) {
    const comment = p.comments.find((c) => c.id === thread)
    invariant(
      comment,
      'A comment that received a reply was removed. Restore the thread before importing this feedback.',
    )
    const key = JSON.stringify([thread, author, body])
    if (unique.has(key) || comment.replies.some((r) => r.author === author && r.body === body)) continue
    operations.push({ op: 'comment.reply', id: thread, reply: { author, body } })
    unique.add(key)
  }
  if (file.decision) {
    const { author, status } = file.decision
    const body = status + ' · v' + p.version
    if (!p.comments.some((c) => c.version === p.version && c.body === body && c.author === author)) {
      operations.push({ op: 'comment.add', comment: { author, body, frame: 0 } })
      if (status !== p.status) operations.push({ op: 'review.set', status })
    }
  }
  invariant(operations.length, 'All of these comments have already been imported.')
  invariant(operations.length <= 5000, 'Import a maximum of 5,000 feedback changes at a time.')
  return { revision: p.revision, note: 'Imported offline review', operations }
}
