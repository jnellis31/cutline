import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { mkdir, readFile, rm, stat, lstat, copyFile, rename } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import type { Response } from 'express'
import { z } from 'zod'
import { invariant, uid, type ScreenPoint } from '../core/model'
import { revise } from '../core/edits'
import {
  RecordingSchema,
  CaptureOptions,
  recordedTracks,
  devices,
  sources,
  type ControlStatus,
  type Command,
  type Take,
  type RecordingRequest,
} from '../core/capture'
import { acquire, update, createProject, extract } from './store'
import { ingest, probe } from './media'
import { atomic, completion, ffmpeg, launch, quiet, run, inputOptions } from './platform'

export function recordingPath(dir: string, key: string) {
  invariant(/^rec-[a-f\d-]+$/.test(key), 'Invalid recording id')
  return join(dir, '.takes', key)
}
const LeaseSchema = z.strictObject({
  token: z.string(),
  pid: z.int().positive(),
  updated: z.number().optional(),
})
type Lease = z.infer<typeof LeaseSchema>
export type RecordingMeta = { request: RecordingRequest; createdAt: string; lease?: Lease }
function owner(browser = false): Lease {
  return { token: randomBytes(24).toString('hex'), pid: process.pid, updated: browser ? Date.now() : undefined }
}
function alive(lease?: Lease) {
  // Browser clients checkpoint while recording and paused. Native captures share
  // their owner's lifetime. A crashed service leaves recoverable files behind.
  if (!lease || (lease.updated !== undefined && Date.now() - lease.updated > 120_000)) return false
  try {
    process.kill(lease.pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}
export async function beginTake(dir: string, request: RecordingRequest, lease?: Lease) {
  if (request.combined)
    invariant(
      request.sources.length === 1 && ['camera', 'screen'].includes(request.sources[0].source),
      'A combined take must contain one video.',
    )
  invariant(new Set(request.sources.map((s) => s.source)).size === request.sources.length, 'Duplicate input')
  const key = uid('rec'),
    folder = recordingPath(dir, key)
  await mkdir(folder, { recursive: true })
  await atomic(
    join(folder, 'take.json'),
    JSON.stringify({ request, createdAt: new Date().toISOString(), lease } satisfies RecordingMeta),
    0o600,
  )
  return key
}
export async function startBrowserTake(dir: string, request: RecordingRequest) {
  const lease = owner(true)
  return { id: await beginTake(dir, request, lease), token: lease.token }
}
export async function takeInfo(dir: string, key: string): Promise<RecordingMeta> {
  const data = JSON.parse(await readFile(join(recordingPath(dir, key), 'take.json'), 'utf8'))
  return {
    request: RecordingSchema.parse(data.request),
    createdAt: z.iso.datetime().parse(data.createdAt),
    lease: LeaseSchema.optional().parse(data.lease),
  }
}
export async function ownedTake(dir: string, key: string, token?: string) {
  const data = await takeInfo(dir, key)
  invariant(data.lease && token === data.lease.token, 'This take belongs to a different recording session.')
  return data
}
export async function checkpoint(
  dir: string,
  key: string,
  token?: string,
  marks?: CaptureOptions['marks'],
  release = false,
) {
  const folder = recordingPath(dir, key)
  const unlock = await acquire(folder)
  try {
    const data = await ownedTake(dir, key, token)
    if (marks) data.request.marks = marks
    data.lease = release ? undefined : { ...data.lease!, pid: process.pid, updated: Date.now() }
    await atomic(join(folder, 'take.json'), JSON.stringify(data), 0o600)
  } finally {
    await unlock()
  }
}
async function claimTake(dir: string, key: string, token?: string) {
  const folder = recordingPath(dir, key)
  const unlock = await acquire(folder)
  try {
    const data = await takeInfo(dir, key)
    if (token) invariant(data.lease?.token === token, 'Another session owns this take.')
    else invariant(!alive(data.lease), 'This recording is still active.')
    return { unlock, data }
  } catch (e) {
    await unlock()
    throw e
  }
}
export async function discardTake(dir: string, key: string, token?: string) {
  const { unlock } = await claimTake(dir, key, token)
  try {
    await rm(recordingPath(dir, key), { recursive: true, force: true })
  } finally {
    await unlock()
  }
}
// Import the self-contained recorder's take ZIP or an explicitly chosen take folder.
// Only a validated source name can become a path, and originals are never moved.
export async function importTake(
  dir: string,
  file: string,
  position: CaptureOptions['position'] = 'append',
  create = false,
) {
  const target = create ? dir + '-' + uid('importing') : dir
  const temp = target + '-' + uid('take')
  if (create) invariant(!existsSync(dir), 'Choose a new directory to open a recording')
  let recording = ''
  try {
    const fromFolder = (await lstat(file)).isDirectory()
    const folder = fromFolder ? file : temp
    if (!fromFolder) {
      await mkdir(folder, { recursive: true })
      await extract(file, folder, 'recording')
    }
    const json = join(folder, 'take.json')
    const info = await lstat(json)
    invariant(info.isFile() && info.size < 4 * 1024 ** 2, 'Invalid take description')
    const request = RecordingSchema.parse(JSON.parse(await readFile(json, 'utf8')))
    request.position = position
    const sourceFile = (item: RecordingRequest['sources'][number]) => item.source + '.' + item.container
    for (const item of request.sources)
      invariant(
        (await lstat(join(folder, sourceFile(item)))).isFile(),
        'Expected a regular file for ' + item.source,
      )
    if (create) {
      const visual =
        request.sources.find((s) => s.source === 'screen') ?? request.sources.find((s) => s.source === 'camera')
      const video = visual
        ? (await probe(join(folder, sourceFile(visual)))).streams.find((s) => s.codec_type === 'video')
        : undefined
      const width = Math.ceil((video?.width ?? 1920) / 2) * 2,
        height = Math.ceil((video?.height ?? 1080) / 2) * 2
      await createProject(target, request.name, { width, height, fps: request.fps ?? 30 })
    }
    const lease = owner()
    recording = await beginTake(target, request, lease)
    for (const item of request.sources) {
      const name = sourceFile(item)
      const dest = join(recordingPath(target, recording), name)
      if (fromFolder) await copyFile(join(folder, name), dest)
      else await rename(join(folder, name), dest)
    }
    const results = await finishTake(target, recording, lease.token)
    if (create) await rename(target, dir)
    return { ...results, request }
  } finally {
    await rm(temp, { force: true, recursive: true })
    if (create) await rm(target, { force: true, recursive: true })
    else if (recording) await rm(recordingPath(target, recording), { force: true, recursive: true })
  }
}
export async function finishTake(
  dir: string,
  key: string,
  token?: string,
  marks?: CaptureOptions['marks'],
  elapsed?: number,
) {
  const root = recordingPath(dir, key)
  const { unlock, data } = await claimTake(dir, key, token)
  const { request } = data
  const take: Take = {}
  const created: string[] = []
  try {
    if (marks) request.marks = marks
    if (elapsed !== undefined) request.elapsed = RecordingSchema.shape.elapsed.parse(elapsed)
    // The filesystem lock now protects the take. Clearing the recording lease
    // makes a failed encode immediately recoverable by either CLI or Studio.
    if (data.lease || marks || elapsed !== undefined)
      await atomic(join(root, 'take.json'), JSON.stringify({ ...data, lease: undefined }), 0o600)
    for (const { source, container } of request.sources) {
      let path = join(root, source + '.' + container)
      const native = source === 'screen' && container === 'mp4' && existsSync(join(root, 'screen.h264'))
      if (native) {
        path = join(root, 'screen.h264')
        invariant((await lstat(path)).isFile(), 'Invalid screen recording')
      }
      invariant(
        existsSync(path) && (await stat(path)).size > 0,
        devices[source] + ' did not produce a recording.',
      )
      const audio = source === 'microphone' || source === 'system'
      // Browser recording fragments may lack duration and cues. Rebuild the index by stream-copy.
      const ready = join(root, source + '-ready.' + container)
      await rm(ready, { force: true })
      await run(ffmpeg, [
        ...quiet,
        '-y',
        '-fflags',
        '+genpts',
        ...(native
          ? ['-protocol_whitelist', 'file', '-f', 'h264', '-framerate', String(request.fps ?? 30)]
          : inputOptions),
        '-i',
        path,
        '-map',
        audio ? '0:a:0' : '0:v:0',
        ...(request.combined ? ['-map', '0:a:0?'] : []),
        '-c',
        'copy',
        '-avoid_negative_ts',
        'make_zero',
        ready,
      ])
      const asset = await ingest(
        dir,
        ready,
        request.name.slice(0, 110) + (request.combined ? '' : ' – ' + devices[source]) + '.' + container,
        { staged: true, captureFps: request.fps },
      )
      created.push(...[asset.file, asset.proxy, asset.thumbnail].filter((s): s is string => !!s))
      take[source] = asset
    }
    // Display capture is variable frame rate. A stationary browser tab may
    // deliver its last packet up to a second before stop. Extend only short,
    // known tails, never alter the playback speed or re-encode a long take.
    const screen = take.screen
    if (screen?.duration && !screen.hasAudio) {
      const clock =
        request.elapsed ??
        (request.sources.some((s) => s.source === 'screen' && s.container === 'webm')
          ? Math.max(...Object.values(take).map((a) => a.duration ?? 0))
          : 0)
      if (clock > screen.duration && clock - screen.duration <= 3) {
        screen.videoDuration = screen.duration
        screen.duration = clock
      }
    }
    const p = await update(dir, (p) =>
      revise(p, recordedTracks(p, take, request), 'Recorded ' + request.name.slice(0, 130), 'Recorder'),
    )
    await rm(root, { recursive: true, force: true }).catch(() => {})
    return { project: p, ids: Object.values(take).map((a) => a.id), take }
  } catch (e) {
    await Promise.all(created.map((file) => rm(join(dir, file), { force: true })))
    throw e
  } finally {
    await unlock()
  }
}
export async function recoverable(dir: string) {
  const { readdir } = await import('node:fs/promises')
  const entries = await readdir(join(dir, '.takes')).catch(() => [] as string[])
  const results = []
  for (const key of entries) {
    try {
      const { request, createdAt, lease } = await takeInfo(dir, key)
      if (alive(lease)) continue
      const lock = join(recordingPath(dir, key), '.cutline-write')
      if (existsSync(lock)) {
        const pid = Number(await readFile(lock, 'utf8'))
        if (!pid || alive({ pid, token: '' })) continue
      }
      results.push({ id: key, createdAt, name: request.name })
    } catch {
      /* Skip incomplete metadata. */
    }
  }
  return results
}

export const NativeCaptureSchema = CaptureOptions.extend({
  screen: z.string().min(1).max(256).optional(),
  camera: z.string().min(1).max(256).optional(),
  microphone: z.string().min(1).max(256).optional(),
  system: z.string().min(1).max(256).optional(),
  size: z
    .string()
    .regex(/^\d{2,5}x\d{2,5}$/)
    .optional(),
  fps: z.int().min(1).max(120).optional(),
  seconds: z.number().min(0.1).max(86400),
  pointer: z.boolean().optional(),
})
export type NativeCapture = z.infer<typeof NativeCaptureSchema>
export function nativeArgs(o: NativeCapture, folder: string, platform: NodeJS.Platform = process.platform) {
  const inputs: string[] = [],
    outputs: string[] = []
  const fps = String(o.fps ?? 30)
  let n = 0
  for (const source of sources) {
    const device = o[source]
    if (!device) continue
    const display = source === 'screen',
      video = display || source === 'camera'
    const size = display && o.size ? ['-video_size', o.size] : []
    const pointer = o.pointer === false ? '0' : '1'
    const rate = video ? ['-framerate', fps] : []
    inputs.push('-thread_queue_size', video ? '16' : '256')
    if (platform === 'linux') {
      if (display) inputs.push('-f', 'x11grab', ...rate, ...size, '-draw_mouse', pointer, '-i', device)
      else if (video) inputs.push('-f', 'v4l2', ...rate, '-i', device)
      else inputs.push('-f', 'pulse', '-i', device)
    } else if (platform === 'darwin') {
      inputs.push(
        '-f',
        'avfoundation',
        ...rate,
        ...size,
        ...(display ? ['-capture_cursor', pointer] : []),
        '-i',
        video ? device + ':none' : 'none:' + device,
      )
    } else if (platform === 'win32') {
      if (display) inputs.push('-f', 'gdigrab', ...rate, ...size, '-draw_mouse', pointer, '-i', device)
      else inputs.push('-f', 'dshow', ...rate, '-i', (video ? 'video=' : 'audio=') + device)
    } else throw new Error('Use the browser recorder on this platform.')
    outputs.push('-map', String(n++) + (video ? ':v:0' : ':a:0'), '-t', String(o.seconds))
    if (video)
      outputs.push(
        '-an',
        '-vf',
        'pad=ceil(iw/2)*2:ceil(ih/2)*2',
        '-pix_fmt',
        'yuv420p',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-tune',
        'zerolatency',
        '-crf',
        '18',
        '-threads',
        '3',
        '-g',
        fps,
      )
    else outputs.push('-vn', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000')
    outputs.push('-movflags', 'frag_keyframe+empty_moov+default_base_moof', join(folder, source + '.mp4'))
  }
  invariant(n, 'Specify a screen, camera, microphone or system audio source.')
  return ['-hide_banner', '-loglevel', 'error', '-y', ...inputs, ...outputs]
}
export type NativeProgress = { seconds: number; frame: number; finished: boolean }
export async function nativeRecord(
  dir: string,
  raw: NativeCapture,
  signal?: AbortSignal,
  onStart?: (message: string) => void,
  progress?: (event: NativeProgress) => void,
) {
  invariant(!signal?.aborted, 'Cancelled')
  const opts = NativeCaptureSchema.parse(raw)
  const chosen = sources.filter((source) => opts[source])
  invariant(chosen.length, 'Choose at least one device.')
  const request: RecordingRequest = {
    name: opts.name,
    position: opts.position,
    corner: opts.corner,
    circle: opts.circle,
    sources: chosen.map((source) => ({ source, container: 'mp4' })),
  }
  const lease = owner()
  const key = await beginTake(dir, request, lease)
  const root = recordingPath(dir, key)
  const args = nativeArgs(opts, root)
  if (progress) args.unshift('-progress', 'pipe:1', '-stats_period', '0.1')
  onStart?.(
    'Recording ' + chosen.map((source) => devices[source]).join(', ') + ' for up to ' + opts.seconds + 's',
  )
  const child = launch(ffmpeg, args, { stdio: ['pipe', progress ? 'pipe' : 'ignore', 'pipe'] })
  const done = completion(child, 'Native capture')
  let text = '',
    frame = 0,
    seconds = 0
  if (progress)
    child.stdout!.on('data', (chunk) => {
      text += chunk.toString()
      const lines = text.split(/\r?\n/)
      text = lines.pop()!
      for (const line of lines) {
        const [name, value] = line.split('=')
        if (name === 'frame' && Number.isFinite(+value)) frame = +value
        if (name === 'out_time_us' && Number.isFinite(+value)) seconds = Math.max(0, +value / 1e6)
        if (name === 'progress') progress({ frame, seconds, finished: value === 'end' })
      }
    })
  child.stdin!.on('error', () => {})
  let killTimer: NodeJS.Timeout | undefined
  const stop = () => {
    child.stdin?.write('q')
    if (!killTimer) killTimer = setTimeout(() => child.kill('SIGKILL'), 5000)
  }
  const timer = setTimeout(stop, (opts.seconds + 10) * 1000)
  if (signal?.aborted) stop()
  else signal?.addEventListener('abort', stop, { once: true })
  try {
    await done
  } catch (error) {
    if (!chosen.some((s) => existsSync(join(root, s + '.mp4'))))
      await rm(root, { recursive: true, force: true })
    else await checkpoint(dir, key, lease.token, raw.marks, true)
    throw error
  } finally {
    clearTimeout(timer)
    clearTimeout(killTimer)
    signal?.removeEventListener('abort', stop)
  }
  return finishTake(dir, key, lease.token, raw.marks)
}

const sessionFile = (dir: string) => join(dir, '.cutline-recorder.json')
type Session = {
  res: Response
  dir: string
  token: string
  status: ControlStatus
  pending?: {
    command: Command
    previous?: number
    finish: (status: ControlStatus) => void
    fail: (error: Error) => void
  }
}
const target: Record<string, string> = {
  start: 'recording',
  pause: 'paused',
  resume: 'recording',
  stop: 'done',
}
const allowed: Record<string, string[]> = {
  start: ['armed'],
  pause: ['recording'],
  resume: ['paused'],
  stop: ['recording', 'paused'],
  mark: ['recording', 'paused'],
}
export class RecorderControl {
  sessions = new Map<string, Session>()
  constructor(public port: number) {}
  async connect(dir: string, project: string, res: Response) {
    invariant(!this.sessions.has(dir), 'Another recorder is already armed for this project')
    const token = randomBytes(24).toString('hex')
    const session: Session = {
      res,
      dir,
      token,
      status: { state: 'armed', enabled: true, sources: [], seconds: 0, project },
    }
    this.sessions.set(dir, session)
    res.setHeader('Content-Type', 'text/event-stream')
    res.setHeader('Cache-Control', 'no-cache, no-transform')
    res.setHeader('X-Accel-Buffering', 'no')
    res.write('data: ' + JSON.stringify({ command: 'connected', token }) + '\n\n')
    const keepAlive = setInterval(() => res.write(': heartbeat\n\n'), 12000)
    res.once('close', () => {
      clearInterval(keepAlive)
      if (this.sessions.get(dir) !== session) return
      session.pending?.fail(new Error('Recorder disconnected'))
      this.sessions.delete(dir)
      void rm(sessionFile(dir), { force: true }).catch(() => {})
    })
    await atomic(sessionFile(dir), JSON.stringify({ port: this.port, project, token }), 0o600)
  }
  status(dir: string, token: string, status: ControlStatus) {
    const session = this.sessions.get(dir)
    invariant(session && session.token === token, 'Recorder is not armed')
    session.status = status
    if (status.state === 'error')
      session.pending?.fail(new Error('The recorder reported an error. See its window for details.'))
    else if (
      session.pending &&
      (session.pending.command === 'mark'
        ? (status.marks ?? 0) > (session.pending.previous ?? 0)
        : status.state === target[session.pending.command])
    )
      session.pending.finish(status)
  }
  async send(dir: string, token: string, command: Command, name?: string, point?: ScreenPoint) {
    const s = this.sessions.get(dir)
    invariant(s && s.token === token, 'Connect the recorder and allow agent control first.')
    if (command === 'status') return s.status
    invariant(!s.pending, 'A recorder action is still in progress')
    if (point)
      invariant(
        command === 'mark' && s.status.sources.includes('screen'),
        'A target needs an active screen recording and a mark command.',
      )
    if (command === 'mark') invariant((s.status.marks ?? 0) < 2000, 'Marker limit reached')
    invariant(allowed[command]?.includes(s.status.state), 'Cannot ' + command + ' while ' + s.status.state)
    const result = await new Promise<ControlStatus>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('No response from the recorder')),
        command === 'stop' ? 600000 : 20000,
      )
      s.pending = {
        command,
        previous: s.status.marks,
        finish: (status) => {
          clearTimeout(timer)
          resolve(status)
        },
        fail: (e) => {
          clearTimeout(timer)
          reject(e)
        },
      }
      s.res.write('data: ' + JSON.stringify({ command, name, target: point }) + '\n\n')
    }).finally(() => {
      s.pending = undefined
    })
    return result
  }
}
export async function controlRecorder(dir: string, command: Command, name?: string, point?: ScreenPoint) {
  const path = sessionFile(dir)
  if (!existsSync(path) && command === 'status') return { enabled: false, state: 'idle' }
  invariant(existsSync(path), 'Open Record, select sources, and enable agent control in the recorder.')
  const { port, project, token } = z
    .strictObject({
      port: z.int().min(1).max(65535),
      project: z.string().regex(/^[\w-]+$/),
      token: z.string().regex(/^[\da-f]{48}$/),
    })
    .parse(JSON.parse(await readFile(path, 'utf8')))
  const response = await fetch('http://127.0.0.1:' + port + '/api/projects/' + project + '/control/command', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-cutline': 'recorder' },
    body: JSON.stringify({ token, command, name, target: point }),
    redirect: 'error',
  })
  const result = (await response.json()) as { error?: string }
  invariant(response.ok, result.error || 'Recorder unavailable')
  return result
}
