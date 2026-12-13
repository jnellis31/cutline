import { invariant, uid } from '../core/model'
import type { CaptureMark } from '../core/capture'
import { nativeRecord } from './record'
import { errorText } from './platform'

type Start = { name: string; seconds: number; fps?: number; pointer?: boolean }
type DisplayState = {
  id: string
  name: string
  maxSeconds: number
  state: 'starting' | 'recording' | 'saving' | 'done' | 'error'
  frame: number
  seconds: number
  markers: CaptureMark[]
  error?: string
  result?: { assetIds: string[]; clipIds: string[]; revision: number; version: number }
}
type Session = { info: DisplayState; controller: AbortController; done: Promise<void> }

// One live native display per MCP connection. The operator fixes its display and
// geometry on the command line. The model may only choose timing and labels.
export class DisplaySession {
  private current?: Session
  constructor(
    private dir: string,
    private screen: string,
    private size?: string,
  ) {}
  status() {
    return this.current?.info ?? { state: 'idle' }
  }
  close = () => {
    this.current?.controller.abort()
  }
  async start({ name, seconds, fps, pointer }: Start, signal: AbortSignal, wait = false) {
    const last = this.current?.info.state
    invariant(!last || last === 'done' || last === 'error', 'A native display session is already active.')
    invariant(!signal.aborted, 'Cancelled')
    let release!: () => void
    const ready = new Promise<void>((resolve) => {
      release = resolve
    })
    const controller = new AbortController()
    const info: DisplayState = {
      id: uid('display'),
      name,
      maxSeconds: seconds,
      state: 'starting',
      frame: 0,
      seconds: 0,
      markers: [],
    }
    const timeout = setTimeout(() => controller.abort(), 12000)
    const done = nativeRecord(
      this.dir,
      {
        screen: this.screen,
        size: this.size,
        position: 'append',
        name,
        seconds,
        fps,
        pointer,
        marks: info.markers,
      },
      controller.signal,
      undefined,
      (event) => {
        info.frame = event.frame
        info.seconds = +event.seconds.toFixed(4)
        if (event.finished) {
          info.state = 'saving'
          return
        }
        if (info.state === 'starting' && event.frame > 0) {
          info.state = 'recording'
          clearTimeout(timeout)
          release()
        }
      },
    )
      .then(
        ({ project, ids }) => {
          const clipIds = project.tracks
            .flatMap((t) => t.clips)
            .filter((c) => ids.includes(c.assetId ?? ''))
            .map((c) => c.id)
          info.result = { assetIds: ids, clipIds, revision: project.revision, version: project.version }
          info.state = 'done'
        },
        (error) => {
          info.state = 'error'
          info.error = errorText(error)
        },
      )
      .finally(() => {
        clearTimeout(timeout)
        release()
      })
    this.current = { info, controller, done }
    const cancel = () => controller.abort()
    signal.addEventListener('abort', cancel, { once: true })
    try {
      await (wait ? done : ready)
      invariant(!info.error, info.error ?? 'Recording failed.')
      return info
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }
  mark(label?: string, target?: CaptureMark['target']) {
    const info = this.current?.info
    invariant(info?.state === 'recording', 'Start a display session first.')
    invariant(info.markers.length < 2000, 'Marker limit reached.')
    const mark = {
      name: label ?? 'Step ' + (info.markers.length + 1),
      seconds: info.seconds,
      ...(target ? { target } : {}),
    }
    info.markers.push(mark)
    return { id: info.id, mark }
  }
  async stop() {
    const session = this.current
    invariant(session, 'No native session in this connection.')
    if (['starting', 'recording'].includes(session.info.state)) {
      session.info.state = 'saving'
      session.controller.abort()
    }
    await session.done
    invariant(!session.info.error, session.info.error ?? 'Recording failed.')
    return session.info
  }
}
