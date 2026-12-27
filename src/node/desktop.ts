import { randomBytes } from 'node:crypto'
import application from '../../package.json' with { type: 'json' }
import { createWriteStream } from 'node:fs'
import { appendFile, lstat, readFile, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { pipeline } from 'node:stream/promises'
import type { Readable, Writable } from 'node:stream'
import type { Express, Request, Response, NextFunction } from 'express'
import { z } from 'zod'
import { parse as disposition } from 'content-disposition'
import { id, invariant } from '../core/model'
import { atomic, workspaces } from './platform'
import { displayAvailable, DisplayShare, displayOptions } from './desktop-display'
import type { Library } from './store'
import type { ExportQueue } from './jobs'

const nonce = () => randomBytes(24).toString('hex')
const preferences = z.strictObject({
  project: id.optional(),
  author: z.string().trim().min(1).max(128).optional(),
})
const answer = z.strictObject({ id: z.string(), value: z.string().nullable() })
const installation = z.strictObject({ update: z.enum(['reserve', 'release']), id: z.int().positive() })
const downloadRoute =
  /^\/api\/(schema|projects\/[\w-]+\/(archive|file|sheet|frame\/\d+|captions\/(vtt|srt)|(?:exports|media)\/[^/]+|jobs\/[\w-]+\/download))$/
const editorRoute = /^\/(?:record|edit)$/
const allowedFile =
  /\.(?:mp4|mov|webm|gif|mp3|wav|aac|m4a|ogg|opus|flac|jpg|jpeg|png|webp|avif|srt|vtt|json|zip|html|avi|mkv|m4v|mxf|aiff|mpg|mpeg)$/i
function safeName(raw: string) {
  const name = raw.replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, '_').replace(/^[. ]+|[. ]+$/g, '')
  invariant(name.length && name.length <= 240 && allowedFile.test(name), 'Unsupported download name')
  return name
}

// Only the shell has the two pipe endpoints. Paths chosen by the native Save
// dialog never come from a web request and are never returned to the webview.
export class Desktop {
  private port = 0
  private session = nonce()
  private browser = nonce()
  private tickets = new Map<string, { to: string; expires: number; native: boolean }>()
  private waiting = new Map<string, (value: string | null) => void>()
  private settings: z.infer<typeof preferences> = {}
  private file = join(dirname(workspaces), 'preferences.json')
  private write = Promise.resolve()
  private active = new Set<string>()
  private closed = false
  private jobs?: ExportQueue
  private timer?: NodeJS.Timeout
  private busy = false
  private installing?: number
  private displays = new Map<string, DisplayShare>()
  recording(folder: string) {
    return Array.from(this.displays.values()).some((display) => display.owns(folder))
  }
  screen(id: string) {
    const display = this.displays.get(id)
    invariant(display, 'The preview has ended. Share the screen again.')
    return display
  }
  constructor(
    private output: Writable,
    input: Readable,
    onClose: () => void,
  ) {
    const lines = createInterface({ input })
    lines.on('line', (line) => {
      if (line === 'quit') return lines.close()
      try {
        const data = JSON.parse(line)
        const request = installation.safeParse(data)
        if (request.success) {
          const { update, id } = request.data
          if (update === 'release') {
            if (this.installing === id) this.installing = undefined
          } else {
            // Check and reserve in one event-loop turn. A render or a take
            // may have started while the shell downloaded the package.
            const value = this.installing === undefined && !this.working() && this.waiting.size === 0
            if (value) this.installing = id
            this.send({ type: 'updateReady', id, value })
          }
          return
        }
        const reply = answer.parse(data)
        this.waiting.get(reply.id)?.(reply.value)
      } catch {
        /* Ignore incomplete responses on shutdown. */
      }
    })
    lines.once('close', () => {
      this.closed = true
      clearInterval(this.timer)
      for (const resolve of this.waiting.values()) resolve(null)
      onClose()
    })
  }
  private send(data: object) {
    if (!this.closed) this.output.write(JSON.stringify(data) + '\n')
  }
  ask(type: 'save' | 'confirmDisplay', name: string) {
    invariant(!this.closed && this.waiting.size === 0, 'Finish the open system dialog first.')
    const id = nonce()
    return new Promise<string | null>((resolve) => {
      this.waiting.set(id, (value) => {
        this.waiting.delete(id)
        resolve(value)
      })
      this.send({ type, id, name })
    })
  }
  private ticket(to: string, native: boolean) {
    const now = Date.now()
    for (const [k, t] of this.tickets) if (now >= t.expires) this.tickets.delete(k)
    invariant(this.tickets.size < 96, 'Too many pending links')
    const token = nonce()
    this.tickets.set(token, { to, native, expires: now + (native ? 60_000 : 600_000) })
    return '/launch/' + token
  }
  private get cookie() {
    return 'cl_' + this.port + '='
  }
  private get origin() {
    return 'http://127.0.0.1:' + this.port
  }
  ready(port: number) {
    this.port = port
    this.send({ type: 'ready', port, path: this.ticket('/', true) })
    this.timer = setInterval(() => this.report(), 250).unref()
  }
  private working() {
    return (
      this.active.size > 0 ||
      !!this.jobs?.running ||
      Array.from(this.displays.values()).some((display) => display.busy)
    )
  }
  private report() {
    const busy = this.working()
    if (busy !== this.busy) {
      this.busy = busy
      this.send({ type: 'busy', value: busy })
    }
  }
  activity(key: string, state: boolean) {
    if (state) this.active.add(key)
    else this.active.delete(key)
    this.report()
  }

  guard = (req: Request, res: Response, next: NextFunction) => {
    if (process.env.CUTLINE_LAUNCH_DIAGNOSTICS) {
      // Never write the ticket, credentials or project names to the log.
      const page = req.path.startsWith('/launch/')
        ? 'launch'
        : req.path === '/api/config'
          ? 'config'
          : req.path === '/api/desktop/preferences'
            ? 'preferences'
            : req.path === '/'
              ? 'index'
              : 'resource'
      res.once('finish', () => {
        if (page !== 'resource' || res.statusCode >= 400)
          void appendFile(join(dirname(workspaces), 'launch.log'), page + ' ' + res.statusCode + '\n').catch(
            () => {},
          )
      })
    }
    res.set('Cache-Control', 'no-store')
    if (
      req.headers.host !== '127.0.0.1:' + this.port ||
      (req.headers.origin && req.headers.origin !== this.origin)
    )
      return void res.sendStatus(403)
    if (req.method === 'GET' && req.path.startsWith('/launch/')) {
      const token = req.path.slice(8)
      const ticket = this.tickets.get(token)
      this.tickets.delete(token)
      if (!ticket || Date.now() >= ticket.expires)
        return void res.status(403).send('This one-time link has expired. Copy a fresh link from Cutline.')
      res.cookie('cl_' + this.port, ticket.native ? this.session : this.browser, {
        httpOnly: true,
        sameSite: 'strict',
        path: '/',
      })
      res.redirect(303, ticket.to)
      return
    }
    const write = req.method !== 'GET' && req.method !== 'HEAD'
    if (this.installing !== undefined && (write || req.path.startsWith('/api/recording-activity')))
      return void res.status(503).json({ error: 'Cutline is restarting to finish an update.' })
    // The local recording controller also requires the per-take token in
    // .cutline-recorder.json. It never receives webview session credentials.
    if (
      req.method === 'POST' &&
      /^\/api\/projects\/[\w-]+\/control\/command$/.test(req.path) &&
      req.get('X-Cutline') === 'recorder' &&
      !req.headers.origin
    )
      return next()
    const cookies = req.headers.cookie?.split(/;\s*/) ?? []
    res.locals.desktop = cookies.includes(this.cookie + this.session)
    if (
      !res.locals.mcp &&
      !res.locals.desktop &&
      (!cookies.includes(this.cookie + this.browser) || req.path.startsWith('/api/desktop/'))
    )
      return void res.sendStatus(403)
    res.set(
      'Content-Security-Policy',
      "default-src 'self'; object-src 'none'; base-uri 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: data: mediastream:; worker-src 'self' blob:; frame-ancestors 'none'; frame-src 'none'; form-action 'self'",
    )
    if (write && req.path !== '/api/desktop/display' && req.path !== '/api/desktop/check-updates') {
      const job = nonce()
      this.activity(job, true)
      res.once('close', () => this.activity(job, false))
    }
    next()
  }

  async mount(app: Express, library: Library, jobs: ExportQueue) {
    this.jobs = jobs
    try {
      this.settings = preferences.parse(JSON.parse(await readFile(this.file, 'utf8')))
      if (this.settings.project && !(await library.directories()).has(this.settings.project))
        delete this.settings.project
    } catch {
      /* First launch, or malformed local preferences. */
    }
    app.post('/api/desktop/check-updates', (req, res) => {
      z.strictObject({}).parse(req.body)
      this.send({ type: 'checkUpdates' })
      res.status(204).end()
    })
    app.post('/api/desktop/display', async (req, res) => {
      invariant(displayAvailable, 'Use the system screen picker on this device.')
      const display = new DisplayShare(displayOptions.parse(req.body))
      const allowed = await this.ask(
        'confirmDisplay',
        'The preview will show your entire main display, including notifications, until you stop sharing or close Recorder. Start recording separately to save a take.',
      )
      if (res.destroyed) return
      if (allowed !== 'allow') return void res.status(403).json({ error: 'Screen sharing cancelled.' })
      const share = nonce()
      this.displays.set(share, display)
      res.set('X-Cutline-Display', share)
      try {
        await display.preview(res)
      } finally {
        this.displays.delete(share)
      }
    })
    // Both the WebView and authenticated browser recorder can report an
    // active take, without granting browser clients any native controls.
    app.get('/api/recording-activity', (_req, res) => {
      const recording = nonce()
      this.activity(recording, true)
      res.setHeader('Content-Type', 'text/event-stream')
      res.write(': recording\n\n')
      const timer = setInterval(() => res.write(': recording\n\n'), 15000)
      res.once('close', () => {
        clearInterval(timer)
        this.activity(recording, false)
      })
    })
    app.post('/api/desktop/preferences', async (req, res) => {
      const changes = preferences.parse(req.body)
      if (changes.project) invariant((await library.directories()).has(changes.project), 'No such project')
      this.settings = { ...this.settings, ...changes }
      this.write = this.write
        .catch(() => {})
        .then(() => atomic(this.file, JSON.stringify(this.settings), 0o600))
      await this.write
      res.status(204).end()
    })
    app.post('/api/desktop/link', (req, res) => {
      const uri = new URL(z.string().max(1024).parse(req.body.path), this.origin)
      invariant(uri.origin === this.origin && editorRoute.test(uri.pathname), 'Invalid project link')
      const path = this.ticket(uri.pathname + uri.search, false)
      res.json({ url: this.origin + path })
    })
    app.post('/api/desktop/recorder', (req, res) => {
      const project = id.parse(req.body.project)
      const external = req.body.external === true
      this.send({
        type: external ? 'browser' : 'recorder',
        path: this.ticket('/record?project=' + project, !external),
      })
      res.status(204).end()
    })
    app.post('/api/desktop/save', async (req, res) => {
      const url = new URL(z.string().max(4096).parse(req.body.url), this.origin)
      invariant(
        url.origin === this.origin &&
          downloadRoute.test(url.pathname) &&
          !url.hash &&
          !url.username &&
          !url.password,
        'Choose a project download',
      )
      const response = await fetch(url, {
        redirect: 'error',
        headers: { cookie: this.cookie + this.session, 'x-cutline': '1' },
        signal: AbortSignal.timeout(3600_000),
      })
      try {
        invariant(response.ok && response.body, 'Unable to prepare the selected file.')
        const header = response.headers.get('content-disposition')
        const suggested = header && disposition(header).parameters.filename
        const name = safeName(suggested || z.string().parse(req.body.name))
        res.json({ saved: await this.save(name, response.body) })
      } finally {
        await response.body?.cancel().catch(() => {})
      }
    })
    app.post('/api/desktop/blob', async (req, res) => {
      const name = safeName(z.string().parse(req.query.name))
      invariant(req.is('application/octet-stream'), 'Expected file data')
      res.json({ saved: await this.save(name, req) })
    })
  }
  config() {
    return {
      project: this.settings.project,
      desktop: {
        version: application.version,
        author: this.settings.author,
        platform: process.platform,
        nativeDisplay: displayAvailable,
      },
    }
  }
  private async save(name: string, source: AsyncIterable<Uint8Array>) {
    const destination = await this.ask('save', name)
    if (!destination) return false
    const info = await lstat(destination).catch((error) => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    invariant(!info || info.isFile(), 'Choose a regular file')
    const tmp = join(dirname(destination), '.cutline-save-' + nonce())
    try {
      await pipeline(source, createWriteStream(tmp, { flags: 'wx', mode: 0o600 }))
      await rename(tmp, destination)
      return true
    } finally {
      await rm(tmp, { force: true }).catch(() => {})
    }
  }
}
