import { useEffect, useReducer, useRef, useState } from 'react'
import {
  Flag,
  ArrowRight,
  ArrowUpRight,
  AudioLines,
  Check,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CircleDot,
  Download,
  FileVideo,
  FolderOpen,
  Mic,
  Monitor,
  MonitorUp,
  Pause,
  Play,
  RefreshCcw,
  Settings2,
  Sparkles,
  Square,
  Video,
  Volume2,
  X,
} from 'lucide-react'
import type { Project } from '../core/model'
import type { CaptureOptions, Command, Source } from '../core/capture'
import { api, base, bytes, desktop, errorText, navigate, recordingActivity, urlFor } from './api'
import { CaptureEngine, defaultCapture, names, type CaptureConfig, type RecordingResult } from './captureEngine'
import { Logo, Modal, IconButton, Spinner, Toggle } from './common'
import { pickFolder, type LocalTake } from './localTake'
import Presenter from './Presenter'
import { canMixVideo } from './recordMix'
import './recorder.css'

export type RecorderProps = {
  projectKey: string
  project: Pick<Project, 'name'> & Partial<Pick<Project, 'tracks'>>
  offline?: boolean
  playhead?: number
  onClose: () => void
  onSaved: (p: Project, ids: string[]) => void
  standalone?: boolean
}
type Recover = { id: string; key: string; name: string; createdAt: string }
const icons = { screen: Monitor, microphone: Mic, camera: Video, system: Volume2 }
function formatTime(s: number) {
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, Math.floor(s) % 60]
    .map((v) => String(v).padStart(2, '0'))
    .join(':')
}
function Meter({ stream }: { stream: MediaStream }) {
  const bar = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (typeof AudioContext === 'undefined') return
    const ctx = new AudioContext()
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 512
    const node = ctx.createMediaStreamSource(stream)
    node.connect(analyser)
    void ctx.resume()
    const samples = new Float32Array(analyser.fftSize)
    let level = 0
    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(samples)
      const power = Math.sqrt(samples.reduce((t, s) => t + s * s, 0) / samples.length)
      level = Math.max(level * 0.72, Math.min(1, power ** 0.5 * 2.3))
      if (bar.current) bar.current.style.width = level * 100 + '%'
    }, 75)
    return () => {
      clearInterval(timer)
      node.disconnect()
      void ctx.close()
    }
  }, [stream])
  return (
    <div className="meter">
      <div ref={bar} />
    </div>
  )
}
function Stream({ stream, className }: { stream: MediaStream; className: string }) {
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const v = video.current!
    v.srcObject = stream
    void v.play().catch(() => {})
    return () => {
      v.srcObject = null
    }
  }, [stream])
  return <video aria-label="Live preview" ref={video} muted autoPlay playsInline className={className} />
}
function ClockDisplay({ engine }: { engine: CaptureEngine }) {
  const [, tick] = useReducer((n) => n + 1, 0)
  useEffect(() => {
    const timer = setInterval(tick, 300)
    return () => clearInterval(timer)
  }, [])
  return (
    <div className="capture-clock">
      <span className={'capture-light ' + engine.state} />
      <span>{formatTime(engine.elapsed())}</span>
      {engine.bytes > 0 && <small>{bytes(engine.bytes)}</small>}
    </div>
  )
}
function MarkPreview({ engine }: { engine: CaptureEngine }) {
  const [point, show] = useState<{ left: number; top: number; id: number }>()
  return (
    <button
      type="button"
      aria-label="Mark a screen target"
      className="mark-preview"
      onClick={(e) => {
        const video = e.currentTarget.parentElement?.querySelector<HTMLVideoElement>('video.screen-feed')
        if (!video?.videoWidth || !video.videoHeight) return
        const box = video.getBoundingClientRect()
        const k = Math.min(box.width / video.videoWidth, box.height / video.videoHeight)
        const w = video.videoWidth * k,
          h = video.videoHeight * k
        const left = e.detail ? e.clientX - box.left : box.width / 2
        const top = e.detail ? e.clientY - box.top : box.height / 2
        const x = (left - (box.width - w) / 2) / w
        const y = (top - (box.height - h) / 2) / h
        if (x < 0 || x > 1 || y < 0 || y > 1) return
        engine.mark(undefined, { x, y })
        show({ left, top, id: engine.marks.length })
      }}
    >
      {point && <span aria-hidden="true" key={point.id} style={{ left: point.left, top: point.top }} />}
    </button>
  )
}
function LocalResults({ data, warning, reset }: { data: LocalTake; warning: string; reset: () => void }) {
  const movie = data.combined ? data.output[0] : undefined
  return (
    <div className="take-results">
      <div className="result-done">
        <CircleCheck size={30} />
        <div>
          <h2>{data.direct ? 'Recording saved' : 'Recording ready'}</h2>
          <p>
            {data.direct ? 'Saved in ' + data.folderName : 'Download your take before closing this window.'}
          </p>
        </div>
      </div>
      {warning && <p className="rec-alert">{warning}</p>}
      {movie && (
        <video
          controls
          playsInline
          preload="metadata"
          aria-label="Recorded video"
          className="single-review"
          src={movie.url}
        />
      )}
      <div className="take-files">
        {data.output.map((a) => (
          <a
            download={a.name}
            href={a.url}
            key={a.name}
            onClick={() => {
              if (movie) data.archiveRequested = true
            }}
          >
            {a.source === 'microphone' || a.source === 'system' ? (
              <AudioLines size={20} />
            ) : (
              <FileVideo size={20} />
            )}
            <div className="grow">
              <strong className="ellip">{a.name}</strong>
              <small>{bytes(a.size)}</small>
            </div>
            <Download size={16} />
          </a>
        ))}
      </div>
      {data.archive && (
        <p className="rec-hint">
          {movie
            ? 'The video includes the selected sources. Download the take ZIP to keep step markers for Studio.'
            : 'Open the take ZIP in Cutline to edit all sources together. You can also download each file above.'}
        </p>
      )}
      <div className="row">
        <button
          className="secondary"
          onClick={() => {
            if (
              data.direct ||
              data.archiveRequested ||
              confirm('Start another take? Download all files you want to keep first.')
            )
              reset()
          }}
        >
          <RefreshCcw size={15} />
          Record another
        </button>
        {data.archive && (
          <a
            className={movie ? 'secondary' : 'primary'}
            download={data.archive.name}
            href={data.archive.url}
            onClick={() => {
              data.archiveRequested = true
            }}
          >
            <Download size={15} />
            Download take
          </a>
        )}
        {movie && (
          <a
            className="primary"
            download={movie.name}
            href={movie.url}
            onClick={() => {
              data.archiveRequested = true
            }}
          >
            <Download size={15} />
            Download video
          </a>
        )}
      </div>
    </div>
  )
}
function Results({ data, reset, open }: { data: RecordingResult; reset: () => void; open: () => void }) {
  const list = data.project.assets.filter((a) => data.ids.includes(a.id))
  return (
    <div className="take-results">
      <div className="result-done">
        <CircleCheck size={30} />
        <div>
          <h2>Recording saved</h2>
          <p>
            {data.project.name} · {list.length} {list.length === 1 ? 'source' : 'separate sources'}
          </p>
        </div>
      </div>
      {list.length === 1 && list[0].kind === 'video' && (
        <video
          controls
          playsInline
          preload="metadata"
          aria-label="Recorded video"
          className="single-review"
          src={urlFor(data.key, list[0].proxy ?? list[0].file)}
        />
      )}
      <div className="take-files">
        {list.map((a) => (
          <a download={a.name} href={urlFor(data.key, a.file)} key={a.id}>
            {a.kind === 'audio' ? <AudioLines size={20} /> : <FileVideo size={20} />}
            <div className="grow">
              <strong className="ellip">{a.name}</strong>
              <small>
                {a.width ? a.width + ' × ' + a.height + ' · ' : ''}
                {a.duration?.toFixed(1)}s
              </small>
            </div>
            <Download size={16} />
          </a>
        ))}
      </div>
      <div className="row">
        <button className="secondary" onClick={reset}>
          <RefreshCcw size={15} />
          Record another
        </button>
        <button className="primary" onClick={open}>
          Open in editor
          <ArrowRight size={15} />
        </button>
      </div>
    </div>
  )
}
export default function Recorder({
  projectKey,
  project,
  playhead = 0,
  onClose,
  onSaved,
  standalone = false,
  offline = false,
}: RecorderProps) {
  const [, rerender] = useReducer((n) => n + 1, 0)
  const [script, setScript] = useState('')
  const [config, setConfig] = useState<CaptureConfig>(() => ({
    ...defaultCapture,
    nativeScreen:
      desktop?.nativeDisplay && (desktop.platform === 'linux' || !navigator.mediaDevices?.getDisplayMedia),
  }))
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [name, setName] = useState(
    'Recording ' +
      new Date().toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      }),
  )
  const [destination, setDestination] = useState(
    standalone ? 'new' : project.tracks?.some((t) => t.clips.length) ? 'append' : 'playhead',
  )
  const [corner, setCorner] = useState<CaptureOptions['corner']>('bottom-right')
  const [circle, setCircle] = useState(true)
  const [single, setSingle] = useState(false)
  const [delay, setDelay] = useState(3)
  const [preparing, prepare] = useState(false)
  const [more, setMore] = useState(false)
  const [unfinished, setUnfinished] = useState<Recover[]>([])
  const [failed, error] = useState('')
  const [recover, recovery] = useState<RecordingResult>()
  const runner = useRef<(cmd: Command) => Promise<void>>(async () => {})
  const [engine] = useState(
    () => new CaptureEngine(projectKey, rerender, (command) => runner.current(command), offline),
  )
  const state = engine.state
  const idle = state === 'idle' || state === 'error'
  const recording = state === 'recording' || state === 'paused'
  const active = engine.active
  useEffect(() => {
    if (!recordingActivity || !active) return
    const controller = new AbortController()
    void fetch('/api/recording-activity', { signal: controller.signal, headers: { 'X-Cutline': '1' } })
      .then(async (r) => r.text())
      .catch(() => {})
    return () => controller.abort()
  }, [active])
  const openRecorder = (external: boolean) => {
    void api('/api/desktop/recorder', { project: projectKey, external }).catch((e) => error(errorText(e)))
  }
  const selected = (['screen', 'microphone', 'camera', 'system'] as Source[]).filter((key) => config[key])
  const showFormat = (config.screen || config.camera) && selected.length > 1
  const twoPictures = config.screen && config.camera
  const singleAvailable = !(config.screen && config.nativeScreen) && (!twoPictures || canMixVideo)
  const combined = showFormat && single && singleAvailable
  const activeCorner = combined && twoPictures && corner === 'full' ? 'bottom-right' : corner
  const streams = engine.streams
  const canClose = !active && !preparing
  const result = engine.result ?? recover
  const deviceList = async () => {
    try {
      if (navigator.mediaDevices) setDevices(await navigator.mediaDevices.enumerateDevices())
    } catch {
      /* Device labels become available after permission. */
    }
  }
  const unfinishedList = async () => {
    if (offline) return
    const list = await api<Recover[]>('/api/unfinished')
    setUnfinished(list)
  }
  useEffect(() => {
    void deviceList()
    void unfinishedList().catch(() => {})
    const leave = (e: BeforeUnloadEvent) => {
      if (
        engine.active ||
        (engine.local?.output.length && !engine.local.direct && !engine.local.archiveRequested)
      ) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    const hide = (event: PageTransitionEvent) => {
      if (!event.persisted) engine.dispose()
    }
    window.addEventListener('pagehide', hide)
    window.addEventListener('beforeunload', leave)
    return () => {
      engine.dispose()
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('beforeunload', leave)
    }
  }, [engine])
  useEffect(() => {
    if (state === 'error') void unfinishedList().catch(() => {})
    if (!standalone) return
    const old = document.title
    document.title =
      (state === 'recording' ? '● Recording' : state === 'paused' ? 'Ⅱ Paused' : 'Recorder') + ' • Cutline'
    return () => {
      document.title = old
    }
  }, [state, standalone])
  const connect = async () => {
    if (preparing || !selected.length) return
    prepare(true)
    error('')
    await engine.prepare(config)
    void deviceList()
    prepare(false)
  }
  const run = async (command: Command) => {
    if (command === 'mark') engine.mark()
    if (command === 'pause') engine.pause()
    if (command === 'resume') await engine.resume()
    if (command === 'stop') await engine.stop()
    if (command === 'start') {
      await engine.start(
        destination === 'new' ? 'new' : projectKey,
        {
          name: name.trim() || 'Recording',
          position: destination === 'append' ? 'append' : destination === 'library' ? 'library' : playhead,
          corner: activeCorner,
          circle,
        },
        delay,
        combined,
      )
    }
  }
  runner.current = run
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input,select,textarea')) return
      if (!(e.ctrlKey || e.metaKey) || !e.shiftKey) return
      if (e.code === 'KeyM' && recording) {
        e.preventDefault()
        engine.mark()
      }
      if (e.code === 'KeyP' && recording) {
        e.preventDefault()
        run(state === 'paused' ? 'resume' : 'pause')
      }
      if (e.code === 'KeyS' && recording) {
        e.preventDefault()
        run('stop')
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  })
  function configure(changes: Partial<CaptureConfig>) {
    if (active || preparing) return
    if (state === 'armed') engine.reset()
    setConfig({ ...config, ...changes })
  }
  function reset() {
    if (result?.key === projectKey && engine.result && !standalone) {
      onSaved(result.project, result.ids)
      return
    }
    engine.reset()
    recovery(undefined)
    error('')
    void unfinishedList().catch(() => {})
  }
  function openResult() {
    if (!result) return
    const clip = result.project.tracks.flatMap((t) => t.clips).find((c) => result.ids.includes(c.assetId ?? ''))
    if (standalone || result.key !== projectKey) navigate(result.key, clip?.start ?? 0)
    else onSaved(result.project, result.ids)
  }
  function close() {
    if (result && result.key === projectKey && !standalone) onSaved(result.project, result.ids)
    else onClose()
  }
  const resumeTake = async (item: Recover, discard = false) => {
    prepare(true)
    error('')
    try {
      if (discard) await api(base(item.key) + '/recordings/' + item.id, undefined, { method: 'DELETE' })
      else {
        const data = await api<RecordingResult>(base(item.key) + '/recordings/' + item.id + '/finish', {})
        recovery({ ...data, key: item.key })
      }
      await unfinishedList()
    } catch (e) {
      error(errorText(e))
    } finally {
      prepare(false)
    }
  }
  async function chooseFolder() {
    if (!pickFolder) return
    try {
      error('')
      engine.folder = await pickFolder.call(window, { mode: 'readwrite' })
      rerender()
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) error(errorText(e))
    }
  }
  const preview = streams.screen ?? streams.camera
  const detail = preview?.getVideoTracks()[0]?.getSettings()
  const title =
    state === 'done'
      ? 'Your take'
      : state === 'armed'
        ? 'Ready to record'
        : recording
          ? state === 'paused'
            ? 'Recording paused'
            : 'Recording'
          : state === 'saving'
            ? 'Saving recording'
            : state === 'countdown'
              ? 'Starting recording'
              : 'Recorder'
  const settings = ['screen', 'microphone', 'camera', 'system'] as const
  const content = (
    <div className="recorder-ui">
      {engine.local && state === 'done' ? (
        <LocalResults data={engine.local} warning={engine.warning} reset={reset} />
      ) : result ? (
        <Results
          data={result}
          reset={() => {
            engine.reset()
            recovery(undefined)
            void unfinishedList().catch(() => {})
          }}
          open={openResult}
        />
      ) : (
        <>
          <div className="record-main">
            <div className="record-left">
              <div className="capture-preview">
                {preview ? (
                  <Stream className="screen-feed" stream={preview} />
                ) : (
                  <div className="record-empty">
                    {idle ? (
                      <div className="rec-symbol">
                        {config.screen ? (
                          <MonitorUp size={34} />
                        ) : config.camera ? (
                          <Video size={34} />
                        ) : (
                          <Mic size={34} />
                        )}
                      </div>
                    ) : (
                      <AudioLines size={48} />
                    )}
                    <strong>
                      {idle ? 'Capture a new take' : state === 'saving' ? 'Saving to disk' : 'Audio only'}
                    </strong>
                    <p>
                      {idle
                        ? 'Choose what to record and preview your inputs.'
                        : state === 'saving'
                          ? offline
                            ? 'Finishing your files.'
                            : 'Building waveforms and preview files.'
                          : 'The microphone is active.'}
                    </p>
                  </div>
                )}
                {streams.screen && recording && (!streams.camera || activeCorner !== 'full') && (
                  <MarkPreview engine={engine} />
                )}
                {streams.screen && streams.camera && (
                  <Stream
                    className={'cam-feed ' + activeCorner + (circle ? ' circle' : '')}
                    stream={streams.camera}
                  />
                )}
                {state === 'countdown' && (
                  <div className="countdown">{engine.remaining || <Spinner size={34} />}</div>
                )}
                {recording && (
                  <div className="status-overlay">
                    <span className={'capture-light ' + state} />
                    {state === 'paused' ? 'Paused' : 'Recording'}
                  </div>
                )}
                {detail && (
                  <div className="feed-size">
                    {detail.width} × {detail.height} · {Math.round(detail.frameRate ?? config.fps)} fps
                  </div>
                )}
              </div>
              <div className="source-settings">
                {settings.map((source) => {
                  const Icon = icons[source]
                  const stream = streams[source]
                  const disabled =
                    active || preparing || (source === 'system' && (!config.screen || config.nativeScreen))
                  return (
                    <div className={'source-row' + (config[source] ? ' chosen' : '')} key={source}>
                      <button
                        className="source-name"
                        disabled={disabled}
                        onClick={() =>
                          configure({
                            [source]: !config[source],
                            ...(source === 'screen' && config.screen ? { system: false } : {}),
                          })
                        }
                      >
                        <Icon size={17} />
                        {names[source]}
                      </button>
                      {stream && ['system', 'microphone'].includes(source) ? (
                        <Meter stream={stream} />
                      ) : (
                        <span className="grow" />
                      )}
                      {stream && <Check size={14} className="success" />}
                      <Toggle
                        label={'Capture ' + names[source]}
                        disabled={disabled}
                        on={config[source]}
                        onChange={(on) =>
                          configure({ [source]: on, ...(source === 'screen' && !on ? { system: false } : {}) })
                        }
                      />
                    </div>
                  )
                })}
              </div>
              {desktop?.nativeDisplay && config.screen && (
                <label className="field screen-mode">
                  Screen source
                  <select
                    aria-label="Screen source"
                    disabled={active || preparing}
                    value={config.nativeScreen ? 'main' : 'picker'}
                    onChange={(event) =>
                      configure({ nativeScreen: event.target.value === 'main', system: false })
                    }
                  >
                    <option value="main">Entire main display</option>
                    {typeof navigator.mediaDevices?.getDisplayMedia === 'function' && (
                      <option value="picker">System picker</option>
                    )}
                  </select>
                </label>
              )}
              {showFormat && (
                <div role="group" aria-label="Recording format" className="rec-format">
                  <button
                    type="button"
                    aria-pressed={!combined}
                    disabled={active || preparing}
                    onClick={() => setSingle(false)}
                  >
                    Editable tracks
                  </button>
                  <button
                    type="button"
                    aria-pressed={combined}
                    disabled={active || preparing || !singleAvailable}
                    onClick={() => setSingle(true)}
                  >
                    Single video
                  </button>
                </div>
              )}
              <p className="rec-hint">
                {recording && streams.screen && (!streams.camera || activeCorner !== 'full')
                  ? 'Click in the preview to mark a screen target. Add zooms and labels in the editor.'
                  : combined
                    ? 'Save one playable video. Picture and sound are combined and cannot be separated later.'
                    : config.screen && config.nativeScreen && showFormat
                      ? 'Record separate tracks here, then export a single video from Studio.'
                      : showFormat && !singleAvailable
                        ? 'This browser supports separate tracks for screen and camera. Use desktop Chrome or Edge to combine them.'
                        : state === 'armed'
                          ? engine.keys.map((k) => names[k]).join(' · ') + ' will be saved separately.'
                          : config.screen && config.nativeScreen
                            ? 'Main display shares video only. For tab audio, open the browser recorder.'
                            : config.system
                              ? 'Enable audio in the screen picker. Availability depends on your browser and operating system.'
                              : 'Sources stay on this device. Each has its own editable track.'}
              </p>
              <Presenter engine={engine} text={script} update={setScript} />
            </div>
            <div className="record-settings">
              <label className="field">
                Take name
                <input
                  aria-label="Take name"
                  maxLength={100}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  disabled={active}
                />
              </label>
              {offline ? (
                <div className="field">
                  Save to
                  <div className="row">
                    {pickFolder ? (
                      <button className="secondary grow" disabled={active} onClick={() => void chooseFolder()}>
                        <FolderOpen size={15} />
                        <span className="ellip">{engine.folder?.name || 'Choose folder'}</span>
                      </button>
                    ) : (
                      <span>Downloads</span>
                    )}
                    {engine.folder && (
                      <IconButton
                        label="Use downloads"
                        icon={X}
                        disabled={active}
                        onClick={() => {
                          engine.folder = undefined
                          rerender()
                        }}
                      />
                    )}
                  </div>
                  <p className="rec-hint">
                    {engine.folder
                      ? combined
                        ? 'Video and step markers go into a new take folder.'
                        : 'Each source goes into a new take folder.'
                      : 'Download after recording.' + (pickFolder ? ' Choose a folder for long takes.' : '')}
                  </p>
                </div>
              ) : (
                <label className="field">
                  Save to
                  <select
                    aria-label="Save to"
                    value={destination}
                    onChange={(e) => setDestination(e.target.value)}
                    disabled={active}
                  >
                    <option value="new">New project</option>
                    <option value="append">End of timeline</option>
                    {!standalone && <option value="playhead">Current playhead</option>}
                    <option value="library">Media library only</option>
                  </select>
                </label>
              )}
              {destination !== 'new' && (
                <div className="rec-project">
                  <FolderOpen size={14} />
                  <span className="ellip">{project.name}</span>
                </div>
              )}
              {config.screen && config.camera && (
                <div className="field-row">
                  <label className="field">
                    Camera position
                    <select
                      aria-label="Camera position"
                      disabled={active}
                      value={activeCorner}
                      onChange={(e) => setCorner(e.target.value as CaptureOptions['corner'])}
                    >
                      <option value="top-left">Top left</option>
                      <option value="top-right">Top right</option>
                      <option value="bottom-left">Bottom left</option>
                      <option value="bottom-right">Bottom right</option>
                      {!combined && <option value="full">Full screen</option>}
                    </select>
                  </label>
                  <label className="field">
                    Shape
                    <select
                      disabled={active || corner === 'full'}
                      value={circle ? 'round' : 'square'}
                      onChange={(e) => setCircle(e.target.value === 'round')}
                    >
                      <option value="round">Circle</option>
                      <option value="square">Wide</option>
                    </select>
                  </label>
                </div>
              )}
              <div className="field-row">
                <label className="field">
                  Countdown
                  <select
                    aria-label="Countdown"
                    disabled={active}
                    value={delay}
                    onChange={(e) => setDelay(+e.target.value)}
                  >
                    <option value="0">Off</option>
                    <option value="3">3 seconds</option>
                    <option value="5">5 seconds</option>
                  </select>
                </label>
                {(config.camera || config.screen) && (
                  <label className="field">
                    Quality
                    <select
                      aria-label="Capture quality"
                      disabled={active || !idle}
                      value={config.height + ':' + config.fps}
                      onChange={(e) => {
                        const [height, fps] = e.target.value.split(':').map(Number)
                        configure({ height, fps })
                      }}
                    >
                      {[720, 1080, 1440, 2160].flatMap((h) =>
                        [30, 60].map((f) => (
                          <option key={h + ':' + f} value={h + ':' + f}>
                            {h}p · {f} fps
                          </option>
                        )),
                      )}
                    </select>
                  </label>
                )}
              </div>
              {(config.microphone || config.camera) && (
                <>
                  <button className="more-rec" onClick={() => setMore(!more)}>
                    <Settings2 size={15} />
                    Device settings
                    <ChevronDown size={14} />
                  </button>
                  {more && (
                    <div className="device-config">
                      {(['microphone', 'camera'] as const)
                        .filter((k) => config[k])
                        .map((k) => (
                          <label key={k} className="field">
                            {names[k]}
                            <select
                              aria-label={names[k] + ' device'}
                              value={config[k === 'camera' ? 'cameraId' : 'microphoneId']}
                              disabled={active}
                              onChange={(e) =>
                                configure({ [k === 'camera' ? 'cameraId' : 'microphoneId']: e.target.value })
                              }
                            >
                              <option value="">Default device</option>
                              {devices
                                .filter(
                                  (d) =>
                                    d.kind === (k === 'camera' ? 'videoinput' : 'audioinput') &&
                                    d.deviceId &&
                                    d.deviceId !== 'default',
                                )
                                .map((device, i) => (
                                  <option key={device.deviceId} value={device.deviceId}>
                                    {device.label || names[k] + ' ' + (i + 1)}
                                  </option>
                                ))}
                            </select>
                          </label>
                        ))}
                      {config.microphone && (
                        <div className="row">
                          Voice processing
                          <span className="grow" />
                          <Toggle
                            label="Noise suppression"
                            disabled={active}
                            on={config.noiseSuppression}
                            onChange={(value) => configure({ noiseSuppression: value })}
                          />
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
              <div className="agent-box">
                <div className="row">
                  <Sparkles size={15} />
                  <strong>Agent control</strong>
                  <span className="grow" />
                  <Toggle
                    on={engine.agent}
                    disabled={state !== 'armed' && !engine.agent}
                    label="Allow agent control"
                    onChange={(v) => (v ? engine.enable() : engine.disconnect())}
                  />
                </div>
                <p>
                  {engine.agent
                    ? offline
                      ? 'Enabled for this take. Use window.cutlineRecorder in this page to control recording.'
                      : 'Enabled for this take. A local agent can start, mark, pause, resume and stop recording.'
                    : state === 'armed'
                      ? 'Enable for this take to accept local commands.'
                      : 'Preview your sources to enable control from a local AI agent.'}
                </p>
              </div>
              {desktop && idle && !standalone && (
                <button
                  type="button"
                  className="standalone-link"
                  onClick={() => {
                    openRecorder(false)
                    onClose()
                  }}
                >
                  Open Recorder window <ArrowUpRight size={14} />
                </button>
              )}
              {desktop && idle && (
                <button type="button" className="standalone-link" onClick={() => openRecorder(true)}>
                  Record a browser tab instead <ArrowUpRight size={14} />
                </button>
              )}
              {!desktop && !standalone && idle && (
                <a
                  className="standalone-link"
                  href={'/record?project=' + projectKey}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Open standalone recorder
                  <ArrowUpRight size={14} />
                </a>
              )}
            </div>
          </div>
          {(engine.warning || engine.error || failed) && (
            <div className="rec-alert">
              <CircleAlert size={17} />
              <span>{failed || engine.error || engine.warning}</span>
            </div>
          )}
          {idle && unfinished.length > 0 && (
            <details className="unfinished">
              <summary>
                {unfinished.length} unfinished {unfinished.length === 1 ? 'take' : 'takes'}
              </summary>
              {unfinished.map((item) => (
                <div className="row" key={item.id}>
                  <span className="ellip grow">{item.name}</span>
                  <button
                    className="secondary compact"
                    disabled={preparing}
                    onClick={() => void resumeTake(item)}
                  >
                    Recover
                  </button>
                  <button
                    className="ghost compact"
                    disabled={preparing}
                    onClick={() => {
                      if (window.confirm('Permanently discard this unfinished recording?'))
                        void resumeTake(item, true)
                    }}
                  >
                    Discard
                  </button>
                </div>
              ))}
            </details>
          )}
          <footer className="rec-footer">
            <ClockDisplay engine={engine} />
            <span className="grow" />
            {idle && (
              <button
                className="primary"
                disabled={preparing || !selected.length}
                onClick={() => void connect()}
              >
                {preparing ? <Spinner /> : <Video size={17} />}{' '}
                {preparing ? 'Waiting for permission…' : 'Preview sources'}
              </button>
            )}
            {state === 'armed' && (
              <>
                <button className="secondary" onClick={reset}>
                  Change sources
                </button>
                <button className="primary" onClick={() => run('start')}>
                  <CircleDot size={16} />
                  Start recording
                </button>
              </>
            )}
            {state === 'countdown' && (
              <button className="secondary" onClick={reset}>
                Cancel countdown
              </button>
            )}
            {recording && (
              <>
                <button
                  className="secondary rec-mark"
                  title="Add a timeline marker (Ctrl Shift M)"
                  aria-label="Add recording marker"
                  disabled={engine.marks.length >= 2000}
                  onClick={() => engine.mark()}
                >
                  <Flag size={15} />
                  <span>Mark</span>
                  {engine.marks.length > 0 && engine.marks.length}
                </button>
                <button
                  className="secondary"
                  title="Ctrl Shift P"
                  onClick={() => run(state === 'paused' ? 'resume' : 'pause')}
                >
                  {state === 'paused' ? <Play size={15} /> : <Pause size={15} />}
                  {state === 'paused' ? 'Resume' : 'Pause'}
                </button>
                <button className="primary stop" title="Ctrl Shift S" onClick={() => run('stop')}>
                  <Square size={14} fill="currentColor" />
                  Stop &amp; save
                </button>
              </>
            )}
            {state === 'saving' && (
              <button className="secondary" disabled>
                <Spinner />
                Saving…
              </button>
            )}
          </footer>
        </>
      )}
    </div>
  )
  if (standalone)
    return (
      <main className="standalone">
        <div className="rec-top">
          <Logo />
          <span className="rec-line" />
          <span>Recorder</span>
          <span className="grow" />
          {offline ? (
            <span className="offline-badge">
              <Check size={14} />
              Offline
            </span>
          ) : (
            <button className="secondary compact" disabled={!canClose} onClick={onClose}>
              Open editor
              <ArrowUpRight size={14} />
            </button>
          )}
        </div>
        <div className="rec-desktop">
          <div className="rec-card">
            <div className="rec-card-title">
              <CircleDot size={18} />
              <h2>{title}</h2>
            </div>
            {content}
          </div>
        </div>
      </main>
    )
  return (
    <Modal
      title={title}
      width={854}
      icon={CircleDot}
      close={canClose ? close : undefined}
      className="rec-modal"
    >
      {content}
    </Modal>
  )
}
