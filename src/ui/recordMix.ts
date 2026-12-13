import type { CaptureOptions, Source } from '../core/capture'
import { cameraInset } from '../core/camera'

type Streams = Partial<Record<Source, MediaStream>>
type Processor = new (opts: { track: MediaStreamTrack; maxBufferSize: number }) => {
  readable: ReadableStream<VideoFrame>
}
type Generator = new (opts: { kind: 'video' }) => MediaStreamTrack & { writable: WritableStream<VideoFrame> }
const { MediaStreamTrackProcessor: Processor, MediaStreamTrackGenerator: Generator } =
  globalThis as unknown as {
    MediaStreamTrackProcessor?: Processor
    MediaStreamTrackGenerator?: Generator
  }
export const canMixVideo = !!(
  Processor &&
  Generator &&
  typeof OffscreenCanvas !== 'undefined' &&
  typeof VideoFrame !== 'undefined'
)

// Driven by captured frames, including when the recorder is in a background tab.
// Hold only the latest frame from each input. Drop stale frames on backpressure.
function insetVideo(
  screen: MediaStreamTrack,
  camera: MediaStreamTrack,
  options: CaptureOptions,
  fps: number,
  onError: (e: unknown) => void,
) {
  if (!Generator || !Processor || !canMixVideo)
    throw new Error('Use separate tracks to capture both screens and cameras in this browser.')
  const circle = options.circle !== false
  const corner = options.corner ?? 'bottom-right'
  if (corner === 'full') throw new Error('Choose a camera corner or disable screen capture for a single video.')
  const generated = new Generator({ kind: 'video' })
  const writer = generated.writable.getWriter()
  const settings = screen.getSettings()
  const screenReader = new Processor({ track: screen, maxBufferSize: 1 }).readable.getReader()
  const cameraReader = new Processor({ track: camera, maxBufferSize: 1 }).readable.getReader()
  const latest: Partial<Record<'screen' | 'camera', VideoFrame>> = {}
  let closed = false,
    sending = false,
    active = true
  let previous = -Infinity
  let context: OffscreenCanvasRenderingContext2D | null = null
  function paint() {
    const s = latest.screen,
      c = latest.camera
    if (closed || sending || !active || !s || !c) return
    const now = performance.now()
    if (now - previous < 800 / fps) return
    if (!context) {
      const height = Math.ceil((settings.height || s.displayHeight) / 2) * 2
      const width = Math.ceil((settings.width || s.displayWidth) / 2) * 2
      context = new OffscreenCanvas(width, height).getContext('2d', { alpha: false })
      if (!context) throw new Error('Frame compositing is unavailable. Use editable tracks.')
    }
    const ctx = context
    const { width, height } = ctx.canvas
    const r = Math.min(width / s.displayWidth, height / s.displayHeight)
    const sw = s.displayWidth * r,
      sh = s.displayHeight * r
    if (sw < width || sh < height) {
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, width, height)
    }
    ctx.drawImage(s, (width - sw) / 2, (height - sh) / 2, sw, sh)
    const box = cameraInset(width, height, corner, circle)
    const scale = Math.max(box.width / c.displayWidth, box.height / c.displayHeight)
    const clipW = box.width / scale,
      clipH = box.height / scale
    ctx.save()
    ctx.beginPath()
    ctx.roundRect(
      box.left,
      box.top,
      box.width,
      box.height,
      circle ? box.height / 2 : Math.min(20, box.height / 5),
    )
    ctx.clip()
    ctx.drawImage(
      c,
      (c.displayWidth - clipW) / 2,
      (c.displayHeight - clipH) / 2,
      clipW,
      clipH,
      box.left,
      box.top,
      box.width,
      box.height,
    )
    ctx.restore()
    ctx.strokeStyle = '#fff'
    ctx.lineWidth = Math.max(1, Math.min(width, height) / 360)
    ctx.stroke()
    const frame = new VideoFrame(ctx.canvas, { timestamp: Math.round(now * 1000) })
    previous = now
    sending = true
    void writer
      .write(frame)
      .catch((e) => {
        if (!closed) onError(e)
      })
      .finally(() => {
        frame.close()
        sending = false
      })
  }
  async function read(key: 'camera' | 'screen', reader: ReadableStreamDefaultReader<VideoFrame>) {
    try {
      while (!closed) {
        const { done, value } = await reader.read()
        if (done) break
        if (closed || !active) {
          value.close()
          continue
        }
        latest[key]?.close()
        latest[key] = value
        paint()
      }
    } catch (e) {
      if (!closed) onError(e)
    }
  }
  void read('screen', screenReader)
  void read('camera', cameraReader)
  function clear() {
    latest.screen?.close()
    latest.camera?.close()
    delete latest.screen
    delete latest.camera
  }
  return {
    generated,
    enable(value: boolean) {
      active = value
      if (!active) clear()
    },
    close() {
      if (closed) return
      closed = true
      clear()
      void screenReader.cancel().catch(() => {})
      void cameraReader.cancel().catch(() => {})
      void writer.close().catch(() => {})
      generated.stop()
    },
  }
}

// Single-camera and screen-only recordings use the original track directly.
// There is no second encode. Mix audio only when two audio inputs are present.
export function recordMix(
  streams: Streams,
  options: CaptureOptions,
  fps: number,
  onError: (e: unknown) => void,
) {
  const screen = streams.screen?.getVideoTracks()[0],
    camera = streams.camera?.getVideoTracks()[0]
  const source = screen ? 'screen' : 'camera'
  const audio = [streams.microphone, streams.system].filter((v): v is MediaStream => !!v)
  const stream = new MediaStream()
  let overlay: ReturnType<typeof insetVideo> | undefined
  let context: AudioContext | undefined
  function close() {
    overlay?.close()
    if (context) void context.close().catch(() => {})
  }
  try {
    if (screen && camera) overlay = insetVideo(screen, camera, options, fps, onError)
    const video = overlay?.generated ?? screen ?? camera
    if (!video) throw new Error('Select a screen or camera to make a single video.')
    stream.addTrack(video)
    if (audio.length === 1) stream.addTrack(audio[0].getAudioTracks()[0])
    else if (audio.length > 1) {
      context = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' })
      const output = context.createMediaStreamDestination()
      const mix = context.createGain()
      mix.gain.value = 1 / audio.length
      for (const input of audio) context.createMediaStreamSource(input).connect(mix)
      mix.connect(output)
      stream.addTrack(output.stream.getAudioTracks()[0])
      void context.resume().catch(onError)
    }
    return {
      stream,
      source: source as 'screen' | 'camera',
      enable: (active: boolean) => overlay?.enable(active),
      close,
    }
  } catch (error) {
    close()
    throw error
  }
}
