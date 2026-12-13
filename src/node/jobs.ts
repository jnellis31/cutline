import { fork, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { type Project, uid } from '../core/model'
import type { Progress, RenderOptions } from './render'
import type { ExportTask } from './worker'
import { root } from './platform'
export type Job = {
  id: string
  name: string
  state: 'queued' | 'running' | 'done' | 'cancelled' | 'error'
  error?: string
  progress?: Progress
  version: number
}
type Entry = { job: Job; dir: string; file: string; task?: ExportTask; child?: ChildProcess }
export class ExportQueue {
  jobs = new Map<string, Entry>()
  running?: Entry
  async submit(dir: string, p: Project, options: RenderOptions, review = false) {
    const id = uid('export')
    const name =
      (p.name
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .replace(/-+$/g, '')
        .slice(0, 70) || 'Cutline') +
      '-v' +
      p.version +
      '-' +
      id.slice(-5) +
      (review ? '-review.html' : '.' + (options.format ?? 'mp4'))
    const file = join(dir, 'exports', name)
    await mkdir(join(dir, 'exports'), { recursive: true })
    const job: Job = { id, state: 'queued', version: p.version, name }
    this.jobs.set(id, { job, dir, file, task: { dir, project: p, file, options, review } })
    this.next()
    return job
  }
  cancel(id: string) {
    const entry = this.jobs.get(id)
    if (!entry || !['queued', 'running'].includes(entry.job.state)) return
    entry.job.state = 'cancelled'
    if (entry !== this.running) this.retire(entry)
    else if (entry.child?.connected) entry.child.send('cancel', () => {})
  }
  close() {
    for (const id of this.jobs.keys()) this.cancel(id)
  }
  // Keep download metadata for an hour. Large project snapshots should live
  // only while queued. The running worker owns its own copy after IPC.
  private retire(entry: Entry) {
    entry.task = undefined
    entry.child = undefined
    setTimeout(() => this.jobs.delete(entry.job.id), 3600000).unref()
  }
  private next() {
    if (this.running) return
    const entry = [...this.jobs.values()].find((e) => e.job.state === 'queued')
    if (!entry) return
    this.running = entry
    const { job } = entry
    job.state = 'running'
    const dev = import.meta.url.endsWith('.ts')
    const worker = join(root, dev ? 'src/node/worker.ts' : 'dist/worker.mjs')
    if (!existsSync(worker) || !entry.task) {
      job.error = 'Missing render worker'
      job.state = 'error'
      this.retire(entry)
      this.running = undefined
      queueMicrotask(() => this.next())
      return
    }
    const child = (entry.child = fork(worker, [], {
      windowsHide: true,
      execArgv: dev ? ['--import', 'tsx'] : [],
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    }))
    let log = ''
    child.stderr!.on('data', (buf) => {
      log = (log + buf.toString()).slice(-1400)
    })
    child.on('message', (m: { done?: boolean; error?: string; progress?: Progress }) => {
      if (job.state === 'cancelled') return
      if (m.done) job.state = 'done'
      if (m.progress) job.progress = m.progress
      if (m.error) {
        job.error = m.error
        job.state = 'error'
      }
    })
    child.once('error', (e) => {
      if (job.state !== 'cancelled') {
        job.error = e.message
        job.state = 'error'
      }
    })
    child.once('close', () => {
      if (job.state === 'running') {
        job.state = 'error'
        job.error = log || 'Renderer stopped unexpectedly.'
      }
      this.running = undefined
      this.retire(entry)
      this.next()
    })
    child.send(entry.task, (error) => {
      if (!error) return
      if (job.state === 'running') {
        job.error = error.message
        job.state = 'error'
      }
      child.kill()
    })
    entry.task = undefined
  }
}
