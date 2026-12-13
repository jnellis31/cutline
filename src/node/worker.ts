import type { Project } from '../core/model'
import { render, type RenderOptions, type Progress } from './render'
import { renderReview } from './share'
import { errorText } from './platform'

export type ExportTask = {
  dir: string
  project: Project
  file: string
  options: RenderOptions
  review: boolean
}
const controller = new AbortController()
let started = false
async function run(task: ExportTask) {
  const progress = (progress: Progress) => process.send?.({ progress })
  const { dir, project, file, options, review } = task
  if (review) await renderReview(dir, project, file, progress, controller.signal)
  else await render(dir, project, file, options, progress, controller.signal)
}
process.on('disconnect', () => controller.abort())
process.on('message', (data: ExportTask | 'cancel') => {
  if (data === 'cancel') {
    controller.abort()
    return
  }
  if (started) return
  started = true
  run(data)
    .then(
      () => process.send?.({ done: true }),
      (error) => process.send?.({ error: errorText(error) }),
    )
    .finally(() => {
      if (process.connected) process.disconnect()
    })
})
