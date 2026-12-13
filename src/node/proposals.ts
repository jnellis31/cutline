import { join } from 'node:path'
import { readFile, readdir, mkdir } from 'node:fs/promises'
import { z } from 'zod'
import { type Batch, BatchSchema, applyBatch } from '../core/edits'
import { uid, label } from '../core/model'
import { atomic } from './platform'
import { readProject, update } from './store'

const proposalId = z.string().regex(/^proposal-[0-9a-f-]{12}$/)
const Metadata = z.strictObject({
  id: proposalId,
  createdAt: z.iso.datetime(),
  version: z.int().positive(),
  batch: BatchSchema,
  state: z.enum(['pending', 'accepted', 'declined']),
  reviewer: label.optional(),
  message: z.string().max(5000).optional(),
  decidedAt: z.iso.datetime().optional(),
  appliedVersion: z.int().positive().optional(),
})
const Decision = z.strictObject({
  reviewer: label,
  decision: z.enum(['accept', 'decline']),
  message: z.string().max(5000).optional(),
})
export type Proposal = z.infer<typeof Metadata>
export const proposalDir = (dir: string) => join(dir, '.proposals')
const path = (dir: string, id: string) => join(proposalDir(dir), proposalId.parse(id) + '.json')
const save = (dir: string, proposal: Proposal) =>
  atomic(path(dir, proposal.id), JSON.stringify(proposal, null, 2) + '\n')
function summary({ batch, ...rest }: Proposal) {
  return {
    ...rest,
    revision: batch.revision,
    author: batch.author ?? 'Agent',
    note: batch.note,
    operations: batch.operations.length,
  }
}
export type ProposalSummary = ReturnType<typeof summary>
export async function propose(dir: string, raw: Batch) {
  const p = await readProject(dir)
  const batch = BatchSchema.parse(raw)
  // All the same validation as a commit. IDs for new notes are stable across previews.
  for (const op of batch.operations) {
    if (op.op === 'comment.add') op.comment.id ??= uid('note')
    if (op.op === 'comment.reply') op.reply.id ??= uid('reply')
  }
  applyBatch(p, batch)
  const data: Proposal = {
    id: uid('proposal'),
    state: 'pending',
    version: p.version,
    createdAt: new Date().toISOString(),
    batch,
  }
  await mkdir(proposalDir(dir), { recursive: true })
  await save(dir, data)
  return summary(data)
}
export async function getProposal(dir: string, id: string) {
  return Metadata.parse(JSON.parse(await readFile(path(dir, id), 'utf8')))
}
export async function listProposals(dir: string, all = false) {
  const files = await readdir(proposalDir(dir)).catch(() => [] as string[])
  const result: ProposalSummary[] = []
  for (const file of files) {
    if (!file.endsWith('.json') || !proposalId.safeParse(file.slice(0, -5)).success) continue
    const proposal = await getProposal(dir, file.slice(0, -5))
    if (all || proposal.state === 'pending') result.push(summary(proposal))
  }
  return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}
export async function decideProposal(dir: string, id: string, raw: z.infer<typeof Decision>) {
  const decision = Decision.parse(raw)
  return update(dir, async (before) => {
    const entry = await getProposal(dir, id)
    if (entry.state !== 'pending') throw new Error('This proposal was already reviewed.')
    const accept = decision.decision === 'accept'
    // Never replay a stale proposal, even if only the comments changed.
    const next = accept ? applyBatch(before, entry.batch) : before
    return {
      project: next,
      after: () =>
        save(dir, {
          ...entry,
          state: accept ? 'accepted' : 'declined',
          reviewer: decision.reviewer,
          decidedAt: new Date().toISOString(),
          message: decision.message || undefined,
          appliedVersion: accept ? next.version : undefined,
        }),
    }
  })
}
