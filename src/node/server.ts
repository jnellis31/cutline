import express, { type Request, type Response, type NextFunction } from 'express'
import { createServer } from 'node:http'
import { projectInfo } from './snapshots'
import { watchFile, unwatchFile, createWriteStream, existsSync } from 'node:fs'
import { readFile, rm, stat, mkdir } from 'node:fs/promises'
import { join, extname, basename, dirname } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import { z } from 'zod'
import { id, frameNumber, type Project, TimelineSchema, label, invariant, uid } from '../core/model'
import { BatchSchema, Conflict, checkRevision, revise } from '../core/edits'
import { parseCaptions, subtitleFile } from '../core/captions'
import { captureCommands, sources, RecordingSchema, CaptureMarks, CaptureMarkSchema } from '../core/capture'
import { importFeedback } from '../core/review'
import {
  apply,
  update,
  createLibrary,
  createProject,
  readProject,
  versions,
  restore,
  appendAssets,
  unpack,
  zipProject,
  projectPath,
  mediaPath,
} from './store'
import { ingest } from './media'
import {
  importTake,
  startBrowserTake,
  recordingPath,
  ownedTake,
  checkpoint,
  finishTake,
  discardTake,
  recoverable,
  RecorderControl,
} from './record'
import { proposalDir, listProposals, getProposal, propose, decideProposal } from './proposals'
import { NarrationSchema, TranscriptionSchema } from '../core/speech'
import { speechReady, synthesize, addTranscription } from './speech'
import { audit, recentExports, exportFile } from './audit'
import type { Desktop } from './desktop'
import { ExportQueue } from './jobs'
import { errorText, root } from './platform'

function limited(limit: number) {
  let read = 0
  return new Transform({
    transform(chunk, _encoding, next) {
      read += chunk.length
      if (read > limit) next(new Error('File exceeds size limit'))
      else next(null, chunk)
    },
  })
}
async function uploaded<T>(req: Request, folder: string, callback: (file: string) => Promise<T>) {
  const temp = join(folder, '.uploads')
  await mkdir(temp, { recursive: true })
  const file = join(temp, uid('input'))
  try {
    await pipeline(req, limited(100 * 1024 ** 3), createWriteStream(file, { flags: 'wx' }))
    return await callback(file)
  } finally {
    await rm(file, { force: true })
  }
}
function sendJson(res: Response, p: Project) {
  res.set('ETag', '"' + p.id + '-' + p.revision + '"').json(p)
}
export type ServerOptions = {
  dev?: boolean
  project?: string
  host?: string
  port?: number
  recorder?: boolean
  desktop?: Desktop
}
export async function serve(options: ServerOptions = {}) {
  const library = await createLibrary(options.project)
  const app = express(),
    server = createServer(app)
  const control = new RecorderControl(0),
    jobs = new ExportQueue()
  const host = options.host ?? '127.0.0.1'
  const port = options.port ?? (options.dev ? 5173 : 4317)
  app.disable('x-powered-by')
  if (options.desktop) app.enable('case sensitive routing')
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff')
    res.set('Referrer-Policy', 'no-referrer')
    res.set('X-Frame-Options', 'SAMEORIGIN')
    const origin = req.headers.origin
    if (origin && origin !== 'null' && new URL(origin).host !== req.headers.host) {
      res.status(403).send('Local requests only')
      return
    }
    if (
      ['127.0.0.1', 'localhost', '::1'].includes(host) &&
      !['127.0.0.1', 'localhost', '[::1]', '::1'].includes(req.hostname)
    ) {
      res.status(403).send('Invalid host')
      return
    }
    if (req.path.startsWith('/api/')) {
      if (req.headers['sec-fetch-site'] === 'cross-site' || origin === 'null') {
        res.status(403).json({ error: 'Local requests only' })
        return
      }
      if (!['GET', 'HEAD'].includes(req.method) && !req.headers['x-cutline']) {
        res.status(403).json({ error: 'Missing X-Cutline header' })
        return
      }
      res.set('Cache-Control', 'no-store')
    }
    next()
  })
  if (options.desktop) app.use(options.desktop.guard)
  app.use(express.json({ limit: '64mb' }))
  await options.desktop?.mount(app, library, jobs)
  app.get('/api/config', (_req, res) => {
    const config = res.locals.desktop && options.desktop ? options.desktop.config() : undefined
    res.json({
      project: config?.project ?? library.key,
      recorder: !!options.recorder,
      desktop: config?.desktop,
      recordingActivity: !!options.desktop,
    })
  })
  app.get('/api/schema', (_req, res) => res.json(z.toJSONSchema(BatchSchema, { reused: 'ref' })))
  app.get('/api/projects', async (_req, res) => res.json(await library.list()))
  app.post('/api/projects', async (req, res) => {
    const key = uid('project')
    const input = TimelineSchema.pick({
      name: true,
      width: true,
      height: true,
      fps: true,
      duration: true,
      background: true,
    }).parse(req.body)
    const project = await createProject(library.directory(key), input.name, input, key)
    res.json({ key, project })
  })
  app.post('/api/open', async (req, res) => {
    const key = uid('project')
    const project = await uploaded(req, library.library, async (file) =>
      req.query.take === 'true'
        ? (await importTake(library.directory(key), file, 0, true)).project
        : unpack(file, library.directory(key)),
    )
    res.json({ key, project })
  })
  app.get('/api/unfinished', async (_req, res) => {
    const list = []
    for (const key of await library.directories()) {
      const folder = library.directory(key)
      if (!existsSync(join(folder, '.takes'))) continue
      const entries = await recoverable(folder)
      for (const entry of entries) list.push({ ...entry, key })
    }
    res.json(list.sort((a, b) => b.createdAt.localeCompare(a.createdAt)))
  })
  const router = express.Router({ mergeParams: true })
  app.use('/api/projects/:project', router)
  router.use((req, res, next) => {
    res.locals.key = req.params.project
    res.locals.dir = library.directory(String(req.params.project))
    next()
  })
  const dir = (res: Response): string => res.locals.dir
  const version = z.coerce.number().int().positive()
  router.get('/', async (_req, res) => sendJson(res, await readProject(dir(res))))
  router.get('/file', async (_req, res) => res.download('project.json', 'project.json', { root: dir(res) }))
  router.get('/events', (_req, res) => {
    res.set('Content-Type', 'text/event-stream')
    res.set('Cache-Control', 'no-cache, no-transform')
    res.set('X-Accel-Buffering', 'no')
    const path = projectPath(dir(res))
    let previous = -1
    const notify = async () => {
      try {
        const p = await projectInfo(dir(res))
        if (p.revision !== previous) {
          previous = p.revision
          res.write('data: ' + JSON.stringify({ revision: p.revision }) + '\n\n')
        }
      } catch {
        /* Atomically replaced project will trigger another event. */
      }
    }
    const proposals = proposalDir(dir(res))
    const alert = () => {
      res.write('event: proposals\ndata: {}\n\n')
    }
    watchFile(proposals, { interval: 900, persistent: false }, alert)
    alert()
    const listener = () => void notify()
    watchFile(path, { interval: 650, persistent: false }, listener)
    listener()
    const heartbeat = setInterval(() => res.write(': open\n\n'), 15000)
    res.on('close', () => {
      unwatchFile(path, listener)
      unwatchFile(proposals, alert)
      clearInterval(heartbeat)
    })
  })
  router.get('/agent', (_req, res) => {
    const command = process.execPath,
      args = [join(root, 'bin', 'cutline.mjs'), '-p', dir(res), 'mcp']
    const env = process.env.CUTLINE_SPEECH ? { CUTLINE_SPEECH: process.env.CUTLINE_SPEECH } : undefined
    res.json({ mcpServers: { cutline: { command, args, env } } })
  })
  router.get('/proposals', async (req, res) =>
    res.json(await listProposals(dir(res), req.query.all === 'true')),
  )
  router.post('/proposals', async (req, res) => res.json(await propose(dir(res), req.body)))
  router.get('/proposals/:id', async (req, res) => res.json(await getProposal(dir(res), String(req.params.id))))
  router.post('/proposals/:id/decision', async (req, res) =>
    sendJson(res, await decideProposal(dir(res), String(req.params.id), req.body)),
  )
  router.get('/media/:name', async (req, res) => {
    const file = await mediaPath(dir(res), 'media/' + req.params.name)
    res.set('Cache-Control', 'private, max-age=31536000, immutable')
    res.set('Content-Security-Policy', "default-src 'none'; sandbox")
    res.sendFile(basename(file), { root: dirname(file) })
  })
  router.get('/captions/:format', async (req, res) => {
    const format = z.enum(['vtt', 'srt']).parse(req.params.format)
    const query = z
      .object({
        track: z.string().optional(),
        start: z.coerce.number().int().optional(),
        end: z.coerce.number().int().optional(),
      })
      .parse(req.query)
    res.attachment('captions.' + format).send(subtitleFile(await readProject(dir(res)), format, query))
  })
  router.get('/sheet', async (req, res) => {
    const controller = new AbortController()
    res.on('close', () => controller.abort())
    const p = await readProject(dir(res))
    checkRevision(p, z.coerce.number().int().parse(req.query.revision))
    const { contactSheet } = await import('./sheet')
    const feedback = p.comments.some((c) => !c.resolved && c.frame < p.duration)
    const { png } = await contactSheet(
      dir(res),
      p,
      { mode: feedback ? 'feedback' : 'even', width: 480, count: feedback ? 24 : 9 },
      controller.signal,
    )
    res.attachment('cutline-frames-v' + p.version + '.png').send(png)
  })
  router.get('/versions', async (_req, res) => res.json(await versions(dir(res))))
  router.get('/versions/:v', async (req, res) =>
    sendJson(res, await readProject(dir(res), version.parse(req.params.v))),
  )
  router.post('/versions/:v/restore', async (req, res) =>
    sendJson(
      res,
      await restore(
        dir(res),
        version.parse(req.params.v),
        z.int().parse(req.body.revision),
        label.parse(req.body.author),
        z.enum(['undo', 'redo']).optional().parse(req.body.history),
      ),
    ),
  )
  router.post('/edit', async (req, res) =>
    sendJson(res, await apply(dir(res), req.body, req.query.preview === 'true')),
  )
  router.post('/timeline', async (req, res) => {
    const input = z
      .strictObject({
        revision: z.int(),
        timeline: TimelineSchema,
        anchors: z
          .array(z.strictObject({ id, frame: frameNumber, end: frameNumber.optional() }))
          .max(50000)
          .optional(),
        author: label,
        note: label,
      })
      .parse(req.body)
    const project = await update(dir(res), (p) => {
      checkRevision(p, input.revision)
      return revise(p, input.timeline, input.note, input.author, undefined, input.anchors)
    })
    sendJson(res, project)
  })
  router.post('/feedback', async (req, res) => {
    const p = await readProject(dir(res))
    sendJson(res, await apply(dir(res), importFeedback(p, req.body)))
  })
  router.get('/archive', async (req, res) => {
    const p = await readProject(dir(res))
    res.attachment(p.id + '-v' + p.version + '.cutline.zip')
    await pipeline(zipProject(dir(res), p, req.query.history !== 'false'), res)
  })
  router.post('/import', async (req, res) => {
    const name = label.parse(req.query.name)
    const result = await uploaded(req, dir(res), async (file) => {
      if (name.toLowerCase().endsWith('.take.zip')) return importTake(dir(res), file)
      if (['.vtt', '.srt'].includes(extname(name).toLowerCase())) {
        invariant((await stat(file)).size <= 8 * 1024 * 1024, 'Subtitle file is too large')
        const contents = await readFile(file, 'utf8')
        return {
          project: await update(dir(res), (p) => {
            const captions = parseCaptions(contents, p.fps)
            const duration = captions.clips.reduce((m, c) => Math.max(m, c.start + c.duration), p.duration)
            return revise(p, { duration, tracks: [captions, ...p.tracks] }, 'Imported captions')
          }),
        }
      }
      const asset = await ingest(dir(res), file, name)
      return { project: await appendAssets(dir(res), [asset]), assetId: asset.id }
    })
    res.json(result)
  })
  router.get('/speech', (_req, res) => res.json({ installed: speechReady() }))
  let speechBusy = false
  router.post('/speech', async (req, res) => {
    invariant(!speechBusy, 'A local speech job is in progress. Please try again shortly.')
    const task = z
      .discriminatedUnion('action', [
        z.strictObject({ action: z.literal('narrate'), revision: z.int(), data: NarrationSchema }),
        z.strictObject({ action: z.literal('transcribe'), revision: z.int(), data: TranscriptionSchema }),
      ])
      .parse(req.body)
    const controller = new AbortController()
    res.on('close', () => controller.abort())
    speechBusy = true
    try {
      const p = await readProject(dir(res))
      checkRevision(p, task.revision)
      const control = { signal: controller.signal }
      if (task.action === 'narrate') {
        const { project, clip } = await synthesize(dir(res), p, task.data, control)
        res.json({ project, clip })
      } else {
        const { project, track } = await addTranscription(dir(res), p, task.data.clip, control)
        res.json({ project, clip: track.clips[0], count: track.clips.length })
      }
    } finally {
      speechBusy = false
    }
  })
  router.post('/analyze/:id', async (req, res) => {
    const { analyzeAudio } = await import('./analyze')
    const controller = new AbortController()
    res.on('close', () => controller.abort())
    res.json(
      await analyzeAudio(
        dir(res),
        await readProject(dir(res)),
        String(req.params.id),
        req.body,
        controller.signal,
      ),
    )
  })
  router.post('/export', async (req, res) => {
    const { RenderSchema, renderRange } = await import('./render')
    const config = z
      .strictObject({ revision: z.int(), options: RenderSchema, review: z.boolean().optional() })
      .parse(req.body)
    const p = await readProject(dir(res))
    checkRevision(p, config.revision)
    renderRange(p, config.options)
    res.json(await jobs.submit(dir(res), p, config.options, config.review))
  })
  router.get('/frame/:frame', async (req, res) => {
    const p = await readProject(dir(res)),
      f = z.coerce
        .number()
        .int()
        .min(0)
        .max(p.duration - 1)
        .parse(req.params.frame)
    const { still } = await import('./render')
    res.attachment(p.id + '-frame-' + f + '.png').send(
      await still(dir(res), p, f, {
        captions: req.query.captions === undefined ? undefined : req.query.captions !== 'false',
        captionTrack: z.string().optional().parse(req.query.track),
      }),
    )
  })
  router.get('/exports', async (_req, res) => res.json(await recentExports(dir(res))))
  router.get('/exports/:file', async (req, res) => {
    const path = await exportFile(dir(res), String(req.params.file), false)
    res.download(basename(path), basename(path), { root: dirname(path) })
  })
  let auditing = false
  router.post('/exports/:file/audit', async (req, res) => {
    const path = await exportFile(dir(res), String(req.params.file))
    invariant(!auditing, 'An export check is already running.')
    const controller = new AbortController()
    res.once('close', () => controller.abort())
    auditing = true
    try {
      res.json(await audit(path, {}, controller.signal))
    } finally {
      auditing = false
    }
  })
  router.all('/jobs/:job{/:action}', async (req, res) => {
    const entry = jobs.jobs.get(String(req.params.job))
    invariant(entry && entry.dir === dir(res), 'Export not found')
    if (req.method === 'DELETE') jobs.cancel(entry.job.id)
    if (req.params.action === 'download') {
      invariant(entry.job.state === 'done', 'Export is not ready')
      res.download(entry.job.name, entry.job.name, { root: dirname(entry.file) })
    } else res.json(entry.job)
  })
  const active = new Set<string>()
  const busy = (res: Response, key: string) =>
    active.has(key) ||
    [...active].some((k) => k.startsWith(recordingPath(dir(res), key))) ||
    !!options.desktop?.recording(recordingPath(dir(res), key))
  router.get('/recording-info', async (_req, res) => res.json({ name: (await readProject(dir(res))).name }))
  router.post('/recordings', async (req, res) => {
    const request = RecordingSchema.parse(req.body)
    res.json(await startBrowserTake(dir(res), request))
  })
  router.get('/recordings', async (_req, res) => res.json(await recoverable(dir(res))))
  router.post('/recordings/:key/checkpoint', async (req, res) => {
    const key = String(req.params.key)
    invariant(!active.has(key), 'Recording is saving')
    await checkpoint(
      dir(res),
      key,
      req.get('X-Cutline-Take'),
      CaptureMarks.optional().parse(req.body.marks),
      req.body.release === true,
    )
    res.status(204).end()
  })
  if (options.desktop)
    router.post('/recordings/:key/display', async (req, res) => {
      if (!res.locals.desktop) return void res.sendStatus(403)
      const key = String(req.params.key)
      const display = options.desktop!.screen(req.get('X-Cutline-Display') ?? '')
      const info = await ownedTake(dir(res), key, req.get('X-Cutline-Take'))
      const folder = recordingPath(dir(res), key)
      invariant(!busy(res, key) || display.owns(folder), 'The recording is busy')
      invariant(
        info.request.fps === display.settings.fps &&
          !info.request.combined &&
          info.request.sources.some((s) => s.source === 'screen' && s.container === 'mp4'),
        'Invalid desktop recording',
      )
      await display.command(folder, req.body.action)
      res.status(204).end()
    })
  router.put('/recordings/:key/:source', async (req, res) => {
    const key = String(req.params.key),
      source = z.enum(sources).parse(req.params.source)
    const info = await ownedTake(dir(res), key, req.get('X-Cutline-Take'))
    const input = info.request.sources.find((f) => f.source === source)
    invariant(input, 'Unknown source')
    if (source === 'screen')
      invariant(!options.desktop?.recording(recordingPath(dir(res), key)), 'The display is being recorded.')
    const path = join(recordingPath(dir(res), key), source + '.' + input.container)
    const offset = z.coerce.number().int().min(0).parse(req.query.offset)
    invariant(!active.has(key) && !active.has(path), 'This recording is busy')
    active.add(path)
    try {
      const size = existsSync(path) ? (await stat(path)).size : 0
      if (size !== offset) {
        res.status(409).json({ offset: size, error: 'Upload offset changed' })
        return
      }
      await pipeline(req, limited(128 * 1024 * 1024), createWriteStream(path, { flags: 'a' }))
      res.json({ offset: (await stat(path)).size })
    } finally {
      active.delete(path)
    }
  })
  router.post('/recordings/:key/finish', async (req, res) => {
    const key = String(req.params.key)
    invariant(!busy(res, key), 'This recording is busy')
    active.add(key)
    try {
      res.json(
        await finishTake(
          dir(res),
          key,
          req.get('X-Cutline-Take'),
          CaptureMarks.optional().parse(req.body?.marks),
          RecordingSchema.shape.elapsed.parse(req.body?.elapsed),
        ),
      )
    } finally {
      active.delete(key)
    }
  })
  router.delete('/recordings/:key', async (req, res) => {
    const key = String(req.params.key)
    invariant(!busy(res, key), 'This recording is busy')
    active.add(key)
    try {
      await discardTake(dir(res), key, req.get('X-Cutline-Take'))
      res.status(204).end()
    } finally {
      active.delete(key)
    }
  })
  router.get('/control/connect', async (_req, res) => control.connect(dir(res), res.locals.key, res))
  router.post('/control/status', (req, res) => {
    const data = z
      .object({
        token: z.string(),
        status: z.object({
          state: z.enum(['idle', 'armed', 'countdown', 'recording', 'paused', 'saving', 'done', 'error']),
          enabled: z.boolean(),
          seconds: z.number(),
          marks: z.int().min(0).max(2000).optional(),
          lastMark: CaptureMarkSchema.optional(),
          sources: z.array(z.enum(sources)),
          project: id.optional(),
          result: z
            .object({
              version: z.int().positive(),
              revision: z.int().nonnegative(),
              assetIds: z.array(id).max(4),
              clipIds: z.array(id).max(4),
            })
            .optional(),
        }),
      })
      .parse(req.body)
    control.status(dir(res), data.token, data.status)
    res.json({ ok: true })
  })
  router.post('/control/command', async (req, res) => {
    invariant(
      ['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(req.ip ?? ''),
      'Agent controls require a local connection',
    )
    res.json(
      await control.send(
        dir(res),
        z.string().parse(req.body.token),
        z.enum(captureCommands).parse(req.body.command),
        CaptureMarkSchema.shape.name.optional().parse(req.body.name),
        CaptureMarkSchema.shape.target.parse(req.body.target),
      ),
    )
  })
  app.use('/api', (_, res) => res.status(404).json({ error: 'Unknown endpoint' }))
  app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(error)
      return
    }
    const message =
      error instanceof z.ZodError
        ? error.issues
            .map((i) => i.path.join('.') + ' ' + i.message)
            .slice(0, 4)
            .join('\n')
        : errorText(error)
    res.status(error instanceof Conflict ? 409 : 400).json({ error: message })
  })
  app.use((req, _res, next) => {
    if (req.path === '/record' || req.path === '/recorder' || (req.path === '/' && options.recorder))
      req.url = '/record.html' + (req.url.includes('?') ? '?' + req.url.split('?')[1] : '')
    if (req.path === '/edit') req.url = '/index.html'
    next()
  })
  if (options.dev) {
    const { createServer } = await import('vite')
    const vite = await createServer({
      root,
      server: {
        middlewareMode: true,
        hmr: { server },
        watch: { ignored: ['**/workspaces/**', '**/tmp/**', '**/releases/**', '**/test-results/**'] },
      },
    })
    app.use(vite.middlewares)
    server.once('close', () => void vite.close())
  } else app.use(express.static(join(root, 'dist/client')))
  server.on('close', () => jobs.close())
  server.requestTimeout = 0
  await new Promise<void>((done, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => done())
  })
  const address = server.address()
  invariant(address && typeof address !== 'string', 'Unable to bind to local port')
  control.port = address.port
  return {
    server,
    port: address.port,
    jobs,
    url:
      'http://' +
      (host === '0.0.0.0' ? '127.0.0.1' : host) +
      ':' +
      address.port +
      (options.recorder ? '/record' : '/'),
  }
}
