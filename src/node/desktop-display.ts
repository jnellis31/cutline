import { constants, createWriteStream, openSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { join } from 'node:path'
import type { Response } from 'express'
import { z } from 'zod'
import { invariant } from '../core/model'
import { completion, ffmpeg, launch } from './platform'

export const displayAvailable =
  process.platform === 'darwin' ||
  (process.platform === 'linux' &&
    !!process.env.DISPLAY &&
    !process.env.WAYLAND_DISPLAY &&
    process.env.XDG_SESSION_TYPE !== 'wayland')
export const displayOptions = z.strictObject({
  fps: z.literal([30, 60]),
  height: z.literal([720, 1080, 1440, 2160]),
})
const actions = z.enum(['start', 'pause', 'resume', 'stop'])

// The share is scoped to a single, user-approved preview connection. No device
// or path comes from the webview. End the encoder even on a dropped connection.
export class DisplayShare {
  private folder?: string
  private encoder?: { stop: () => Promise<void> }
  private ended = false
  private changing = false
  private error = ''
  private cancelPreview?: () => void
  constructor(readonly settings: z.infer<typeof displayOptions>) {}

  private input(fps: number) {
    const rate = ['-framerate', String(fps)]
    const capture =
      process.platform === 'darwin'
        ? ['-f', 'avfoundation', ...rate, '-capture_cursor', '1', '-i', 'Capture screen 0:none']
        : ['-f', 'x11grab', ...rate, '-draw_mouse', '1', '-i', process.env.DISPLAY!]
    return [
      '-hide_banner',
      '-loglevel',
      'error',
      ...capture,
      '-an',
      '-filter_threads',
      '2',
      '-vf',
      `scale=-2:'2*trunc(min(ih,${this.settings.height})/2)':flags=fast_bilinear`,
    ]
  }
  get busy() {
    return !!this.folder && !this.ended
  }
  owns(folder: string) {
    return !this.ended && this.folder === folder
  }
  async command(folder: string, value: unknown) {
    const action = actions.parse(value)
    invariant(!this.changing, 'Wait for the current screen capture command.')
    invariant(
      !this.ended && (action === 'start' ? !this.folder : this.folder === folder),
      'Share the screen again for this take.',
    )
    this.changing = true
    try {
      if (action === 'start' || action === 'resume') {
        invariant(!this.encoder, 'Screen capture is already running.')
        this.folder = folder
        await this.record(folder, action === 'start')
      } else {
        invariant(action === 'stop' || this.encoder, 'Screen capture is paused.')
        await this.encoder?.stop()
        this.encoder = undefined
        if (action === 'stop') this.ended = true
      }
    } finally {
      this.changing = false
    }
  }

  // Encode the main display directly to disk, independently of the webview's
  // paint frequency. Each restart begins with a new H.264 keyframe. The raw
  // bitstream can be joined without re-encoding or retaining any paused frames.
  private async record(folder: string, first: boolean) {
    const fps = String(this.settings.fps)
    const codec =
      process.platform === 'darwin'
        ? ['-c:v', 'h264_videotoolbox', '-allow_sw', '1', '-q:v', '70']
        : ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '17', '-tune', 'zerolatency', '-threads', '3']
    // Keep the file descriptor in the engine. If it exits unexpectedly,
    // the encoder loses its only output pipe and cannot keep recording.
    const file = join(folder, 'screen.h264')
    const flags =
      constants.O_WRONLY |
      constants.O_NOFOLLOW |
      (first ? constants.O_CREAT | constants.O_EXCL : constants.O_APPEND)
    const output = createWriteStream(file, { fd: openSync(file, flags, 0o600) })
    const child = launch(
      ffmpeg,
      [
        '-nostdin',
        ...this.input(this.settings.fps),
        '-r',
        fps,
        '-fps_mode',
        'cfr',
        '-pix_fmt',
        'yuv420p',
        ...codec,
        '-g',
        fps,
        '-bf',
        '0',
        '-flush_packets',
        '1',
        '-f',
        'h264',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let stopping = false
    const encoding = completion(child, 'Screen recording').catch((error) => {
      if (!stopping || (child.exitCode !== 255 && child.signalCode !== 'SIGINT')) throw error
    })
    const writing = pipeline(child.stdout!, output).catch((error) => {
      child.kill('SIGKILL')
      throw error
    })
    const done = Promise.all([encoding, writing])
    const stop = async () => {
      if (!stopping) {
        stopping = true
        child.kill('SIGINT')
      }
      const timer = setTimeout(() => child.kill('SIGKILL'), 3000).unref()
      try {
        await done
      } finally {
        clearTimeout(timer)
      }
    }
    this.encoder = { stop }
    const fail = () => {
      if (stopping) return
      this.error = 'Screen recording stopped. Check device permissions and free disk space.'
      this.cancelPreview?.()
    }
    void done.then(fail, fail)
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve)
      child.once('error', reject)
    })
  }

  // The preview is deliberately cheaper than the saved video. A live stream
  // is also the lease for the native encoder, including while the UI is hidden.
  async preview(res: Response) {
    const child = launch(
      ffmpeg,
      [
        '-nostdin',
        ...this.input(8),
        '-c:v',
        'mjpeg',
        '-q:v',
        '4',
        '-threads',
        '2',
        '-pix_fmt',
        'yuvj420p',
        '-f',
        'mpjpeg',
        '-boundary_tag',
        'cutline',
        '-flush_packets',
        '1',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    const stop = () => {
      child.kill('SIGKILL')
    }
    this.cancelPreview = stop
    res.once('close', stop)
    const done = completion(child, 'Screen sharing')
    const timeout = setTimeout(stop, 60_000).unref()
    try {
      const stream = child.stdout!
      res.type('application/octet-stream')
      stream.once('data', () => clearTimeout(timeout))
      stream.pipe(res, { end: false })
      await done
      res.end()
    } catch {
      if (res.destroyed) return
      if (res.headersSent) return void res.end()
      res
        .status(400)
        .type('application/json')
        .json({
          error:
            this.error ||
            (process.platform === 'darwin'
              ? 'Could not share the display. Check System Settings → Privacy & Security → Screen & System Audio Recording, then reopen Cutline. You can also use the browser recorder.'
              : 'Could not share this X11 display. Use the system picker or the browser recorder.'),
        })
    } finally {
      this.ended = true
      clearTimeout(timeout)
      res.off('close', stop)
      await this.encoder?.stop().catch(() => {})
    }
  }
}
