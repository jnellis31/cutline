import {
  type CaptureMark,
  type CaptureOptions,
  type RecordingRequest,
  type Source,
  type CaptureState,
  type Command,
  type ControlStatus,
} from '../core/capture'
import { LocalTake } from './localTake'
import { recordMix } from './recordMix'
import type { Project } from '../core/model'
import { api, ApiError, base, desktop, errorText } from './api'
import { desktopDisplay } from './desktopDisplay'

export type CaptureConfig = {
  screen: boolean
  nativeScreen?: boolean
  camera: boolean
  microphone: boolean
  system: boolean
  cameraId: string
  microphoneId: string
  fps: number
  height: number
  noiseSuppression: boolean
}
export type RecordingResult = { project: Project; ids: string[]; key: string }
export const defaultCapture: CaptureConfig = {
  screen: true,
  microphone: false,
  camera: false,
  system: false,
  cameraId: '',
  microphoneId: '',
  fps: 30,
  height: 1080,
  noiseSuppression: true,
}
export const names: Record<Source, string> = {
  screen: 'Screen',
  microphone: 'Microphone',
  camera: 'Camera',
  system: 'System audio',
}
type StreamMap = Partial<Record<Source, MediaStream>>
type Writer = {
  recorder: Pick<MediaRecorder, 'state' | 'start' | 'pause' | 'resume' | 'stop'>
  source: Source
  container: 'webm' | 'mp4' | 'ogg'
  flushed: Promise<void>
  pending: Promise<void>
  bytes: number
  buffered: number
}
function mediaError(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'AbortError')
      return 'Capture permission was declined or the picker was closed. Choose sources again to allow access.'
    if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError')
      return 'A selected device is unavailable. Check your camera and microphone selection.'
    if (error.name === 'NotReadableError')
      return 'A source is in use or blocked by your system. Close other capture apps or check recording permissions.'
  }
  return errorText(error)
}
function makeRecorder(stream: MediaStream, source: Source, config: CaptureConfig) {
  const visual = source === 'camera' || source === 'screen'
  const withAudio = visual && stream.getAudioTracks().length > 0
  const types = withAudio
    ? [
        'video/webm;codecs=vp8,opus',
        'video/webm;codecs=vp9,opus',
        'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
        'video/webm',
        'video/mp4',
      ]
    : visual
      ? [
          'video/webm;codecs=vp8',
          'video/webm;codecs=vp9',
          'video/mp4;codecs=avc1.42E01E',
          'video/webm',
          'video/mp4',
        ]
      : [
          'audio/webm;codecs=opus',
          'audio/mp4;codecs=mp4a.40.2',
          'audio/ogg;codecs=opus',
          'audio/webm',
          'audio/mp4',
        ]
  const mimeType = types.find((t) => MediaRecorder.isTypeSupported(t))
  if (!mimeType) throw new Error('No suitable recording codec is available for ' + names[source])
  const bitrate =
    source === 'camera'
      ? 3_500_000
      : Math.round(
          (config.height === 720 ? 4_000_000 : config.height === 1080 ? 8_000_000 : 14_000_000) *
            (config.fps === 60 ? 1.5 : 1),
        )
  const recorder = new MediaRecorder(stream, {
    mimeType,
    ...(visual ? { videoBitsPerSecond: bitrate } : {}),
    ...(!visual || withAudio ? { audioBitsPerSecond: 160000 } : {}),
  })
  return recorder
}
type OfflineControl = Record<Exclude<Command, 'mark'>, () => Promise<ControlStatus>> & {
  mark: (name?: string, target?: CaptureMark['target']) => Promise<ControlStatus>
}
declare global {
  interface Window {
    cutlineRecorder?: OfflineControl
  }
}
export class CaptureEngine {
  folder?: FileSystemDirectoryHandle
  local?: LocalTake
  private control?: OfflineControl
  streams: StreamMap = {}
  state: CaptureState = 'idle'
  error = ''
  warning = ''
  agent = false
  result?: RecordingResult
  marks: CaptureMark[] = []
  remaining = 0
  bytes = 0
  private baseTime = 0
  private runningSince = 0
  private inputs: CaptureConfig = defaultCapture
  private writers: Writer[] = []
  private mix?: ReturnType<typeof recordMix>
  private captured: Source[] = []
  private recordUrl = ''
  private takeToken = ''
  private saveTimer?: number
  private saved = Promise.resolve()
  private checkpoint(release = false) {
    if (!this.takeToken) return this.saved
    const token = this.takeToken,
      url = this.recordUrl + '/checkpoint',
      marks = this.marks.slice()
    this.saved = this.saved
      .then(() => api<void>(url, { marks, release }, { headers: { 'X-Cutline-Take': token } }))
      .catch(() => {
        // The next heartbeat will retry and /finish always carries the complete marker list.
      })
    return this.saved
  }
  private clearTake() {
    clearInterval(this.saveTimer)
    this.takeToken = ''
    this.recordUrl = ''
  }
  private target = ''
  private client?: EventSource
  private token = ''
  private heartbeat?: number
  private epoch = 0
  private failed = ''
  private finalizing = false
  private resuming = false
  private controlUrl: string
  private disposed = false
  private lastStatus = Promise.resolve()
  constructor(
    key: string,
    public changed: () => void,
    public run: (cmd: Command) => Promise<void>,
    public offline = false,
  ) {
    this.controlUrl = base(key) + '/control'
  }
  elapsed() {
    return this.baseTime + (this.runningSince ? (performance.now() - this.runningSince) / 1000 : 0)
  }
  get keys() {
    return Object.keys(this.streams) as Source[]
  }
  get active() {
    return ['recording', 'paused', 'saving', 'countdown'].includes(this.state)
  }
  private notify(state?: CaptureState) {
    if (state) this.state = state
    if (!this.disposed) this.changed()
    if (this.token) void this.report()
  }
  private report() {
    const status: ControlStatus = {
      seconds: this.elapsed(),
      marks: this.marks.length,
      lastMark: this.marks.at(-1),
      sources: this.captured.length ? this.captured : this.keys,
      enabled: this.agent,
      state: this.state,
      project: this.target || undefined,
    }
    if (this.state === 'done' && this.result) {
      const { project, ids } = this.result
      const clipIds = project.tracks.flatMap((t) =>
        t.clips.filter((c) => ids.includes(c.assetId ?? '')).map((c) => c.id),
      )
      status.result = { version: project.version, revision: project.revision, assetIds: ids, clipIds }
    }
    const token = this.token
    this.lastStatus = this.lastStatus.then(async () => {
      if (!token || this.token !== token) return
      try {
        await api(this.controlUrl + '/status', { token, status })
      } catch {
        this.disconnect()
        this.warning = 'Agent connection lost. You can still control this recording here.'
        this.changed()
      }
    })
    return this.lastStatus
  }
  private offlineControl() {
    const command = async (
      cmd: Command,
      name?: string,
      target?: CaptureMark['target'],
    ): Promise<ControlStatus> => {
      if (!this.agent || window.cutlineRecorder !== control)
        throw new Error('Authorize control for this take first.')
      const required: Record<string, CaptureState[]> = {
        start: ['armed'],
        pause: ['recording'],
        resume: ['paused'],
        stop: ['recording', 'paused'],
        mark: ['recording', 'paused'],
      }
      if (cmd !== 'status') {
        if (!required[cmd].includes(this.state)) throw new Error('Cannot ' + cmd + ' while ' + this.state)
        if (cmd === 'mark') this.mark(name, target)
        else await this.run(cmd)
        if (this.error) throw new Error(this.error)
      }
      return {
        seconds: this.elapsed(),
        marks: this.marks.length,
        lastMark: this.marks.at(-1),
        sources: this.captured.length ? this.captured : this.keys,
        enabled: this.agent,
        state: this.state,
      }
    }
    const control: OfflineControl = {
      mark: (name, target) => command('mark', name, target),
      start: () => command('start'),
      stop: () => command('stop'),
      pause: () => command('pause'),
      resume: () => command('resume'),
      status: () => command('status'),
    }
    window.cutlineRecorder = this.control = Object.freeze(control)
    this.agent = true
    this.notify()
  }
  enable() {
    if (this.state !== 'armed' || this.client || this.agent) return
    if (this.offline) return this.offlineControl()
    const events = (this.client = new EventSource(this.controlUrl + '/connect'))
    events.onmessage = (e) => {
      const { command, token, name, target } = JSON.parse(e.data)
      if (command === 'connected') {
        this.token = token
        this.agent = true
        this.heartbeat = window.setInterval(() => void this.report(), 1200)
        this.notify()
      } else if (this.agent && command === 'mark') this.mark(name, target)
      else if (this.agent && ['start', 'pause', 'resume', 'stop'].includes(command)) this.run(command)
    }
    events.onerror = () => {
      this.disconnect()
      this.warning = 'Agent control is unavailable. Make sure only one recorder is armed for this project.'
      this.changed()
    }
  }
  disconnect() {
    if (this.control && window.cutlineRecorder === this.control) delete window.cutlineRecorder
    this.control = undefined
    clearInterval(this.heartbeat)
    this.client?.close()
    this.client = undefined
    this.token = ''
    this.agent = false
    if (!this.disposed) this.changed()
  }
  private displayId?: string
  private share?: AbortController
  private release() {
    this.share?.abort()
    this.share = undefined
    this.displayId = undefined
    this.mix?.close()
    this.mix = undefined
    for (const stream of Object.values(this.streams)) {
      for (const track of stream.getTracks()) {
        track.onended = null
        track.stop()
      }
    }
    this.streams = {}
  }
  reset() {
    this.epoch++
    this.clearTake()
    this.disconnect()
    this.release()
    void this.local?.clear()
    this.local = undefined
    this.error = ''
    this.failed = ''
    this.warning = ''
    this.baseTime = 0
    this.runningSince = 0
    this.bytes = 0
    this.finalizing = false
    this.marks = []
    this.writers = []
    this.captured = []
    this.result = undefined
    this.target = ''
    this.notify('idle')
  }
  dispose() {
    this.disposed = true
    this.epoch++
    this.clearTake()
    for (const w of this.writers) if (w.recorder.state !== 'inactive') w.recorder.stop()
    this.disconnect()
    this.release()
    void this.local?.clear()
    this.local = undefined
  }
  async prepare(config: CaptureConfig) {
    if (this.active) return
    this.reset()
    const epoch = this.epoch
    this.inputs = config
    const add = (key: Source, stream: MediaStream) => {
      if (epoch !== this.epoch) {
        stream.getTracks().forEach((t) => t.stop())
        return false
      }
      this.streams[key] = stream
      return true
    }
    try {
      if (
        (!navigator.mediaDevices && (!config.nativeScreen || config.camera || config.microphone)) ||
        typeof MediaRecorder === 'undefined'
      )
        throw new Error('Recording requires a current browser on localhost or HTTPS.')
      if (config.screen) {
        if (!config.nativeScreen && !navigator.mediaDevices.getDisplayMedia)
          throw new Error(
            'This browser cannot share the display. Select camera or microphone, or open Cutline in desktop Chrome or Edge.',
          )
        const constraints: DisplayMediaStreamOptions & Record<string, unknown> = {
          video: {
            height: { ideal: config.height, max: config.height },
            frameRate: { ideal: config.fps, max: config.fps },
          },
          audio: config.system,
          systemAudio: config.system ? 'include' : 'exclude',
          surfaceSwitching: 'include',
          selfBrowserSurface: 'exclude',
        }
        if (config.nativeScreen) this.share = new AbortController()
        let display: MediaStream
        if (this.share) {
          const screen = await desktopDisplay(config.height, config.fps, this.share.signal)
          if (epoch === this.epoch) this.displayId = screen.id
          display = screen.stream
        } else
          display = await navigator.mediaDevices.getDisplayMedia(
            desktop && desktop.platform !== 'win32' ? { video: true, audio: config.system } : constraints,
          )
        if (!add('screen', new MediaStream(display.getVideoTracks()))) {
          display.getAudioTracks().forEach((t) => t.stop())
          return
        }
        if (config.system && display.getAudioTracks().length)
          add('system', new MediaStream(display.getAudioTracks()))
        else {
          display.getAudioTracks().forEach((t) => t.stop())
          if (config.system)
            this.warning = 'No system audio was shared. Choose a tab with audio sharing enabled to capture it.'
        }
      }
      if (config.camera) {
        const height = config.screen ? 720 : config.height
        const cam = await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: Math.round((height * 16) / 9) },
            height: { ideal: height },
            frameRate: { ideal: config.fps, max: config.fps },
            ...(config.cameraId ? { deviceId: { exact: config.cameraId } } : {}),
          },
        })
        if (!add('camera', cam)) return
      }
      if (config.microphone) {
        const mic = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: config.noiseSuppression,
            noiseSuppression: config.noiseSuppression,
            autoGainControl: config.noiseSuppression,
            ...(config.microphoneId ? { deviceId: { exact: config.microphoneId } } : {}),
          },
        })
        if (!add('microphone', mic)) return
      }
      if (!this.keys.length) throw new Error('Choose a screen, camera or microphone first.')
      for (const stream of Object.values(this.streams))
        for (const t of stream.getTracks()) {
          if (t.readyState === 'ended') throw new Error('One of the selected sources stopped sharing.')
          t.onended = () => {
            if (['recording', 'paused'].includes(this.state)) {
              this.warning = 'A source stopped sharing. Saving the recording.'
              void this.stop()
            } else if (this.state !== 'saving') {
              this.reset()
              this.warning = 'Sharing stopped. Choose sources to start again.'
              this.notify()
            }
          }
        }
      this.notify('armed')
    } catch (e) {
      if (epoch !== this.epoch) return
      this.release()
      this.error = mediaError(e)
      this.notify('error')
    }
  }
  private async write(w: Writer, blob: Blob) {
    if (this.failed) return
    if (this.local) {
      const limit = await this.local.write(w.source, blob)
      this.bytes += blob.size
      w.bytes += blob.size
      if (limit && !this.finalizing) {
        this.warning =
          'This browser only supports temporary memory. The take stopped at 512 MiB. Choose a folder or use the desktop app for longer recordings.'
        void this.stop()
      }
      return
    }
    const start = w.bytes
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const chunk = blob.slice(w.bytes - start)
        if (!chunk.size) return
        const result = await api<{ offset: number }>(
          this.recordUrl + '/' + w.source + '?offset=' + w.bytes,
          chunk,
          { method: 'PUT', headers: { 'X-Cutline-Take': this.takeToken } },
        )
        this.bytes += result.offset - w.bytes
        w.bytes = result.offset
        return
      } catch (error) {
        if (error instanceof ApiError && error.status === 409 && typeof error.details.offset === 'number') {
          const actual = error.details.offset
          if (actual >= start && actual <= start + blob.size) {
            this.bytes += actual - w.bytes
            w.bytes = actual
            continue
          }
        }
        if (attempt === 3) throw error
        await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt))
      }
    }
    if (w.bytes !== start + blob.size) throw new Error('Could not verify recording data on disk.')
  }
  private displayWriter(id: string): Writer {
    let state: RecordingState = 'inactive'
    let changes = Promise.resolve()
    let finish: () => void
    const flushed = new Promise<void>((resolve) => {
      finish = resolve
    })
    const change = (action: 'start' | 'pause' | 'resume' | 'stop') => {
      const endpoint = this.recordUrl + '/display'
      const headers = { 'X-Cutline-Display': id, 'X-Cutline-Take': this.takeToken }
      changes = changes
        .then(() => api<void>(endpoint, { action }, { headers }))
        .catch((error) => {
          this.failed = errorText(error)
          if (!this.finalizing && !this.disposed) void this.stop()
        })
      if (action === 'stop') void changes.then(finish)
    }
    return {
      source: 'screen',
      container: 'mp4',
      flushed,
      bytes: 0,
      buffered: 0,
      pending: Promise.resolve(),
      recorder: {
        get state() {
          return state
        },
        start: () => {
          state = 'recording'
          change('start')
        },
        pause: () => {
          state = 'paused'
          change('pause')
        },
        resume: () => {
          state = 'recording'
          change('resume')
        },
        stop: () => {
          state = 'inactive'
          change('stop')
        },
      },
    }
  }
  private writer(source: Source, stream = this.streams[source]!): Writer {
    if (source === 'screen' && this.displayId) return this.displayWriter(this.displayId)
    const recorder = makeRecorder(stream, source, this.inputs)
    const container = recorder.mimeType.includes('mp4')
      ? 'mp4'
      : recorder.mimeType.includes('ogg')
        ? 'ogg'
        : 'webm'
    const flushed = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve()
    })
    const w: Writer = {
      source,
      recorder,
      container,
      flushed,
      pending: Promise.resolve(),
      bytes: 0,
      buffered: 0,
    }
    recorder.ondataavailable = (e) => {
      if (!e.data.size) return
      w.buffered += e.data.size
      w.pending = w.pending
        .then(() => this.write(w, e.data))
        .catch((error) => {
          this.failed = 'Cannot save ' + names[source] + '. ' + errorText(error)
          void this.stop()
        })
        .finally(() => {
          w.buffered -= e.data.size
        })
      if (w.buffered > 64 * 1024 * 1024 && !this.finalizing) {
        this.warning = 'Storage could not keep up. Saving the captured portion.'
        void this.stop()
      }
    }
    recorder.onerror = () => {
      this.failed = names[source] + ' recording failed.'
      void this.stop()
    }
    return w
  }
  async start(key: string, options: CaptureOptions, delay: number, combined = false) {
    if (this.state !== 'armed') return
    const epoch = this.epoch
    try {
      this.remaining = delay
      this.notify('countdown')
      this.captured = this.keys
      if (combined) {
        if (this.displayId) throw new Error('Choose editable tracks when sharing the main display.')
        this.mix = recordMix(this.streams, options, this.inputs.fps, (err) => {
          if (this.epoch !== epoch || this.finalizing || !this.mix) return
          this.failed = 'Single video recording failed. ' + errorText(err)
          if (this.state === 'recording' || this.state === 'paused') void this.stop()
        })
        this.writers = [this.writer(this.mix.source, this.mix.stream)]
      } else this.writers = this.keys.map((source) => this.writer(source))
      this.target = key
      if (key === 'new' && !this.offline) {
        const settings = (this.streams.screen ?? this.streams.camera)?.getVideoTracks()[0]?.getSettings()
        const width = Math.ceil((settings?.width ?? 1920) / 2) * 2,
          height = Math.ceil((settings?.height ?? 1080) / 2) * 2
        const data = await api<{ key: string }>('/api/projects', {
          name: options.name,
          width,
          height,
          fps: this.inputs.fps,
          duration: this.inputs.fps * 10,
          background: '#101113',
        })
        this.target = data.key
        options = { ...options, position: 0 }
      }
      const request: RecordingRequest = {
        ...options,
        fps: this.inputs.fps,
        ...(combined ? { combined: true } : {}),
        sources: this.writers.map((w) => ({ source: w.source, container: w.container })),
      }
      const url = base(this.target) + '/recordings'
      let id = '',
        token = ''
      if (this.offline) {
        this.local = new LocalTake(request, this.folder)
        await this.local.prepare()
      } else {
        const session = await api<{ id: string; token: string }>(url, request)
        id = session.id
        token = session.token
        if (epoch === this.epoch) {
          this.recordUrl = url + '/' + id
          this.takeToken = token
          this.saveTimer = window.setInterval(() => void this.checkpoint(), 20_000)
        }
      }
      for (let i = delay; i > 0 && epoch === this.epoch; i--) {
        this.remaining = i
        this.notify()
        await new Promise((resolve) => setTimeout(resolve, 1000))
      }
      if (epoch !== this.epoch) {
        if (id) await api(url + '/' + id, undefined, { method: 'DELETE', headers: { 'X-Cutline-Take': token } })
        return
      }
      if (this.failed) throw new Error(this.failed)
      for (const w of this.writers) w.recorder.start(1000)
      this.runningSince = performance.now()
      this.notify('recording')
    } catch (error) {
      if (epoch !== this.epoch) return
      await this.checkpoint(true)
      this.clearTake()
      for (const w of this.writers) if (w.recorder.state !== 'inactive') w.recorder.stop()
      this.error = mediaError(error)
      this.release()
      this.notify('error')
      await this.lastStatus
      this.disconnect()
    }
  }
  mark(label?: string, target?: CaptureMark['target']) {
    if (target) {
      if (!this.streams.screen || ![target.x, target.y].every((v) => Number.isFinite(v) && v >= 0 && v <= 1))
        throw new Error('Use a point on the shared screen with x and y from 0 to 1.')
      target = { x: target.x, y: target.y }
    }
    if (!['recording', 'paused'].includes(this.state) || this.marks.length >= 2000) return
    const name = label?.trim().slice(0, 160) || 'Step ' + (this.marks.length + 1)
    this.marks.push({ name, seconds: +this.elapsed().toFixed(4), ...(target ? { target } : {}) })
    void this.checkpoint()
    this.notify()
  }
  pause() {
    if (this.state !== 'recording') return
    for (const w of this.writers) if (w.recorder.state === 'recording') w.recorder.pause()
    this.baseTime = this.elapsed()
    this.runningSince = 0
    this.mix?.enable(false)
    this.notify('paused')
  }
  async resume() {
    if (this.state !== 'paused' || this.resuming) return
    this.resuming = true
    const epoch = this.epoch
    try {
      // The display capturer can lag behind the app compositor. Keep every
      // writer paused together while freshly painted frames reach the stream.
      this.mix?.enable(true)
      if (this.streams.screen) await new Promise((resolve) => setTimeout(resolve, 180))
      if (epoch !== this.epoch || this.state !== 'paused' || this.finalizing) return
      for (const w of this.writers) if (w.recorder.state === 'paused') w.recorder.resume()
      this.runningSince = performance.now()
      this.notify('recording')
    } finally {
      this.resuming = false
    }
  }
  async stop() {
    if (this.finalizing || !['recording', 'paused'].includes(this.state)) return
    this.finalizing = true
    this.baseTime = this.elapsed()
    this.runningSince = 0
    this.notify('saving')
    try {
      for (const w of this.writers) if (w.recorder.state !== 'inactive') w.recorder.stop()
      await Promise.all(this.writers.map((w) => w.flushed))
      this.release()
      await Promise.all(this.writers.map((w) => w.pending))
      if (this.failed) throw new Error(this.failed)
      if (this.local) await this.local.finish(this.marks, this.elapsed())
      else {
        clearInterval(this.saveTimer)
        await this.saved
        const { project, ids } = await api<RecordingResult>(
          this.recordUrl + '/finish',
          { marks: this.marks, elapsed: this.elapsed() },
          { headers: { 'X-Cutline-Take': this.takeToken } },
        )
        this.result = { project, ids, key: this.target }
      }
      this.notify('done')
    } catch (error) {
      await this.checkpoint(true)
      this.error =
        errorText(error) + (this.offline ? '' : ' Check unfinished takes to recover the files already saved.')
      this.notify('error')
    } finally {
      this.clearTake()
      this.release()
      await this.lastStatus
      this.disconnect()
    }
  }
}
