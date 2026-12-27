import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import type { Request, Response, NextFunction } from 'express'
import { z } from 'zod'
import { projectInfo } from './snapshots'
import type { McpActivity } from './mcp'

type Link = { token: string; proposalsOnly: boolean }
const settings = z.strictObject({ proposalsOnly: z.boolean().optional() })
function local(req: Request) {
  return (
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.ip ?? '') &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(req.hostname) &&
    (!req.headers.origin || req.headers.origin === 'http://' + req.headers.host) &&
    req.headers['sec-fetch-site'] !== 'cross-site'
  )
}

// One unguessable URL per project for the lifetime of this editor process.
// The URL never contains a directory, desktop cookie or client-selected access mode.
export class McpLinks {
  private links = new Map<string, Link>()
  private events = new EventEmitter()
  private previews = new Map<string, { id: string; png: Buffer }>()

  preview = (req: Request, res: Response) => {
    const preview = this.previews.get(res.locals.dir)
    if (!preview || preview.id !== req.params.id) return void res.sendStatus(204)
    res.type('png').send(preview.png)
  }

  configure = async (req: Request, res: Response) => {
    if (!local(req)) return void res.status(403).json({ error: 'Open Cutline on this computer to use MCP.' })
    const dir: string = res.locals.dir
    if (req.method === 'DELETE') {
      this.links.delete(dir)
      return void res.sendStatus(204)
    }
    const { proposalsOnly } = settings.parse(req.body)
    await projectInfo(dir)
    let link = this.links.get(dir)
    if (!link || (proposalsOnly !== undefined && proposalsOnly !== link.proposalsOnly)) {
      link = { token: randomBytes(24).toString('base64url'), proposalsOnly: proposalsOnly ?? false }
      this.links.set(dir, link)
    }
    const host = req.socket.localAddress === '::1' ? '[::1]' : '127.0.0.1'
    res.json({
      url: 'http://' + host + ':' + req.socket.localPort + '/mcp/' + link.token,
      proposalsOnly: link.proposalsOnly,
    })
  }

  authorize = (req: Request, res: Response, next: NextFunction) => {
    res.set('Cache-Control', 'no-store')
    if (!local(req)) return void res.sendStatus(403)
    for (const [dir, link] of this.links) {
      if (link.token !== req.params.token) continue
      if (req.method !== 'POST') return void res.set('Allow', 'POST').sendStatus(405)
      res.locals.mcp = { dir, link }
      return next()
    }
    res.sendStatus(404)
  }

  handle = async (req: Request, res: Response) => {
    const { dir, link } = res.locals.mcp as { dir: string; link: Link }
    const [{ StreamableHTTPServerTransport }, { createMcp }] = await Promise.all([
      import('@modelcontextprotocol/sdk/server/streamableHttp.js'),
      import('./mcp'),
    ])
    if (this.links.get(dir) !== link) return void res.sendStatus(404)
    // Stateless requests can run concurrently, even when clients reuse JSON-RPC IDs.
    const server = createMcp(dir, { proposalsOnly: link.proposalsOnly }, (event, png) => {
      // Keep images off the event stream. Only the latest draft is available, briefly.
      if (event.draft && png && this.events.listenerCount(dir)) {
        const id = event.draft
        this.previews.set(dir, { id, png })
        setTimeout(() => {
          if (this.previews.get(dir)?.id === id) this.previews.delete(dir)
        }, 10000).unref()
      }
      this.events.emit(dir, event)
    })
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    })
    res.once('close', () => void server.close())
    await server.connect(transport)
    await transport.handleRequest(req, res, req.body)
  }

  subscribe(dir: string, res: Response) {
    const send = (event: McpActivity) => res.write('event: mcp\ndata: ' + JSON.stringify(event) + '\n\n')
    this.events.on(dir, send)
    res.once('close', () => this.events.off(dir, send))
  }
}
