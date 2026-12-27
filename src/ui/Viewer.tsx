import { InkOverlay } from './InkOverlay'
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import {
  Activity,
  Copy,
  MoveHorizontal,
  ListVideo,
  Captions,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Maximize,
  Minimize,
  Play,
  Pause,
  Repeat2,
  Settings2,
  SkipBack,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import { type Clip, clamp, timecode } from '../core/model'
import { evaluate, localFrame } from '../core/animation'
import { upsertKey } from '../core/edits'
import { usePlayback, useTime } from './transport'
import { useStudio } from './session'
import { IconButton, MenuItem, Pop, RangeInput } from './common'
import { copyText } from './api'

function Comparison() {
  const s = useStudio()
  const reference = useRef<HTMLCanvasElement>(null)
  const [position, setPosition] = useState(50)
  const history = s.panel === 'versions'
  useEffect(() => s.player.compare(reference.current!, s.p), [s.player, s.p])
  function move(e: PointerEvent<HTMLButtonElement>) {
    const parent = e.currentTarget.parentElement!.getBoundingClientRect()
    setPosition(clamp(((e.clientX - parent.left) * 100) / parent.width, 0, 100))
  }
  return (
    <div className="comparison" style={{ '--divider': position + '%' } as CSSProperties}>
      <canvas
        ref={reference}
        aria-label="Current version"
        className={history ? 'compare-right' : 'compare-left'}
      />
      {position > 15 && <span className="compare-label left">{history ? 'v' + s.view.version : 'Before'}</span>}
      {position < 85 && (
        <span className="compare-label right">{history ? 'Current · v' + s.p.version : 'After'}</span>
      )}
      <button
        className="compare-divider"
        role="slider"
        aria-label="Compare versions"
        aria-valuenow={Math.round(position)}
        aria-valuemin={0}
        aria-valuemax={100}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          move(e)
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) move(e)
        }}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => {
          e.stopPropagation()
          setPosition(50)
        }}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 10 : 1
          const next: Record<string, number> = {
            ArrowLeft: position - step,
            ArrowRight: position + step,
            Home: 0,
            End: 100,
          }
          if (e.key in next) {
            e.preventDefault()
            e.stopPropagation()
            setPosition(clamp(next[e.key], 0, 100))
          }
        }}
      >
        <span>
          <MoveHorizontal size={18} />
        </span>
      </button>
    </div>
  )
}
function Annotations() {
  const {
    view,
    player,
    draw,
    toggleDraw,
    annotations,
    setAnnotations,
    ink,
    setInk,
    inkFrame,
    setInkFrame,
    noteId,
    p,
    composer,
    clearAnnotations,
  } = useStudio()
  const frame = useTime(player)
  const note = p.comments.find((c) => c.id === noteId)
  const saved = note && frame >= note.frame && frame <= (note.end ?? note.frame) ? note.annotations : undefined
  return (
    <InkOverlay
      {...{
        view,
        frame,
        saved,
        draw,
        toggleDraw,
        annotations,
        setAnnotations,
        ink,
        setInk,
        inkFrame,
        setInkFrame,
        clearAnnotations,
      }}
      pause={player.pause}
      focus={() => composer.current?.focus({ preventScroll: true })}
    />
  )
}
function Selection() {
  const s = useStudio(),
    c = s.active
  const frame = useTime(s.player)
  const playing = usePlayback(s.player).playing
  if (
    !c ||
    s.mode !== 'edit' ||
    c.kind === 'audio' ||
    s.activeTrack?.locked ||
    s.activeTrack?.hidden ||
    playing ||
    frame < c.start ||
    frame >= c.start + c.duration
  )
    return null
  const w = s.view.width,
    h = s.view.height
  const pose = evaluate(c, s.view, frame)
  const width =
    c.kind === 'text' || c.kind === 'caption'
      ? Math.min(pose.width, Math.max(pose.size, (c.text ?? '').length * pose.size * 0.59))
      : pose.width
  const height =
    c.kind === 'text' || c.kind === 'caption'
      ? pose.size * (c.text?.split('\n').length ?? 1) * (c.lineHeight ?? 1.18)
      : pose.height
  const left =
    pose.x +
    (c.align === 'left' ? (width - pose.width) / 2 : c.align === 'right' ? (pose.width - width) / 2 : 0)
  function drag(e: PointerEvent<HTMLDivElement>, scale = false) {
    if (!c) return
    e.preventDefault()
    e.stopPropagation()
    const stage = e.currentTarget.closest('.display')!.getBoundingClientRect()
    const x = e.clientX,
      y = e.clientY
    const center = [stage.left + (pose.x * stage.width) / w, stage.top + (pose.y * stage.height) / h]
    const initial = Math.max(5, Math.hypot(x - center[0], y - center[1]))
    let change: Partial<Clip> | null = null
    const move = (ev: globalThis.PointerEvent) => {
      const updated: Partial<Clip> = {}
      function set(k: 'x' | 'y' | 'scale', v: number) {
        if (!c) return
        if (c.keyframes?.[k]?.length)
          updated.keyframes = upsertKey({ ...c, keyframes: updated.keyframes ?? c.keyframes }, k, {
            frame: localFrame(c, frame),
            value: v,
            ease: 'ease',
          })
        else updated[k] = v
      }
      if (scale)
        set(
          'scale',
          clamp((pose.scale * Math.hypot(ev.clientX - center[0], ev.clientY - center[1])) / initial, 0.01, 100),
        )
      else {
        const px = Math.round(pose.x + ((ev.clientX - x) * w) / stage.width),
          py = Math.round(pose.y + ((ev.clientY - y) * h) / stage.height)
        set('x', s.snapping && Math.abs(px - w / 2) < w * 0.008 ? w / 2 : px)
        set('y', s.snapping && Math.abs(py - h / 2) < h * 0.008 ? h / 2 : py)
      }
      change = updated
      s.preview(c.id, updated)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      if (change) void s.changeClip(c.id, change, 'Transformed ' + c.name.slice(0, 120))
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }
  return (
    <div
      className="bounds"
      style={{
        width: ((width * pose.scale) / w) * 100 + '%',
        height: ((height * pose.scale) / h) * 100 + '%',
        left: (left / w) * 100 + '%',
        top: (pose.y / h) * 100 + '%',
        transform: 'translate(-50%,-50%) rotate(' + pose.rotation + 'deg)',
      }}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => drag(e)}
    >
      {[0, 1, 2, 3].map((i) => (
        <div className={'grab corner' + i} key={i} onPointerDown={(e) => drag(e, true)} />
      ))}
    </div>
  )
}
function TimeDisplay() {
  const { view, player, toast } = useStudio()
  const frame = useTime(player)
  const [changing, setChanging] = useState(false)
  const [value, setValue] = useState('')
  const now = timecode(frame, view.fps)
  return (
    <div className="time-readout">
      {changing ? (
        <input
          type="text"
          inputMode="numeric"
          className="seek-input"
          aria-label="Go to timecode"
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onFocus={(e) => e.target.select()}
          onBlur={() => setChanging(false)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              const parts = value.split(':').map(Number)
              if (parts.some((n) => !Number.isFinite(n) || n < 0) || parts.length > 4)
                toast('Use mm:ss:ff or seconds', true)
              else {
                const frames = parts.length >= 3 ? parts.pop()! : 0
                player.seek(parts.reduce((s, n) => s * 60 + n, 0) * view.fps + frames)
              }
              setChanging(false)
            }
            if (e.key === 'Escape') setChanging(false)
          }}
        />
      ) : (
        <button
          className="time-now"
          title="Go to timecode"
          onClick={() => {
            player.pause()
            setValue(now)
            setChanging(true)
          }}
        >
          {now}
        </button>
      )}
      <span className="time-sep">/</span>
      <span className="total">{timecode(view.duration, view.fps)}</span>
      {!!view.markers.length && (
        <Pop
          label="Chapters"
          side="top"
          className="icon-btn tiny chapters-btn"
          trigger={<ListVideo size={16} />}
          menuClass="chapter-menu"
        >
          {(close) => (
            <>
              <span className="menu-caption">Chapters</span>
              {[...view.markers]
                .sort((a, b) => a.frame - b.frame)
                .map((m) => (
                  <MenuItem
                    key={m.id}
                    onClick={() => {
                      player.pause()
                      player.seek(m.frame)
                      close()
                    }}
                    hotkey={timecode(m.frame, view.fps, true)}
                  >
                    {m.name}
                  </MenuItem>
                ))}
            </>
          )}
        </Pop>
      )}
    </div>
  )
}
function PlaybackControls({ fullscreen, onFullscreen }: { fullscreen: boolean; onFullscreen: () => void }) {
  const { player, view, show } = useStudio()
  const state = usePlayback(player)
  const hasCaptions = view.tracks.some((t) => t.clips.some((c) => c.kind === 'caption'))
  const mute = state.muted || state.volume === 0
  return (
    <div className="playback-controls">
      <TimeDisplay />
      <div className="transport-buttons">
        <IconButton
          icon={SkipBack}
          label="Previous cut (↑)"
          className="jump-cut"
          size={17}
          onClick={() => player.cut(-1)}
        />
        <IconButton icon={ChevronLeft} size={20} label="Previous frame (←)" onClick={() => player.step(-1)} />
        <IconButton
          className="play-btn"
          label={state.playing ? 'Pause (Space)' : 'Play (Space)'}
          onClick={player.toggle}
        >
          {state.playing ? <Pause fill="currentColor" size={20} /> : <Play fill="currentColor" size={20} />}
        </IconButton>
        <IconButton icon={ChevronRight} size={20} label="Next frame (→)" onClick={() => player.step(1)} />
        <IconButton
          icon={SkipForward}
          label="Next cut (↓)"
          className="jump-cut"
          size={17}
          onClick={() => player.cut(1)}
        />
      </div>
      <div className="viewer-tools">
        <div className="volume-control">
          <IconButton
            label={mute ? 'Unmute (M)' : 'Mute (M)'}
            icon={mute ? VolumeX : state.volume > 0.4 ? Volume2 : Volume1}
            size={18}
            onClick={() => player.set({ muted: !mute, volume: state.volume || 0.85 })}
          />
          <div className="volume-float">
            <RangeInput
              min={0}
              max={1}
              step={0.01}
              value={mute ? 0 : state.volume}
              label="Volume"
              onChange={(v) => player.set({ volume: v, muted: false })}
            />
          </div>
        </div>
        <Pop
          label="Playback speed"
          className="speed-btn"
          menuClass="tiny-menu"
          side="top"
          align="center"
          trigger={
            <>
              {state.rate}x<ChevronDown size={12} />
            </>
          }
        >
          {(close) => (
            <>
              {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => (
                <MenuItem
                  key={r}
                  selected={state.rate === r}
                  onClick={() => {
                    player.set({ rate: r })
                    close()
                  }}
                >
                  {r}x
                </MenuItem>
              ))}
            </>
          )}
        </Pop>
        <IconButton
          label={hasCaptions ? (state.captions ? 'Hide captions (C)' : 'Show captions (C)') : 'Add captions'}
          icon={Captions}
          active={hasCaptions && state.captions}
          size={19}
          className="cc"
          onClick={() => (hasCaptions ? player.set({ captions: !state.captions }) : show('captions'))}
        />
        <Pop
          label="Playback settings"
          align="right"
          trigger={<Settings2 size={17} />}
          side="top"
          className="icon-btn viewer-settings"
        >
          {(close) => (
            <>
              <MenuItem
                icon={Repeat2}
                selected={state.loop}
                onClick={() => {
                  player.set({ loop: !state.loop })
                  close()
                }}
              >
                Loop playback
              </MenuItem>
              <MenuItem
                icon={Activity}
                selected={state.diagnostics}
                onClick={() => {
                  player.set({ diagnostics: !state.diagnostics })
                  close()
                }}
              >
                Playback diagnostics
              </MenuItem>
              <hr />
              <div className="menu-caption">Preview resolution</div>
              {(['auto', 'full', 'half', 'quarter'] as const).map((q) => (
                <MenuItem
                  key={q}
                  selected={q === state.quality}
                  onClick={() => {
                    player.set({ quality: q })
                    close()
                  }}
                >
                  {q === 'auto' ? 'Fit display' : q === 'full' ? 'Full' : q === 'half' ? 'Half' : 'Quarter'}
                </MenuItem>
              ))}
            </>
          )}
        </Pop>
        <IconButton
          label={fullscreen ? 'Exit fullscreen (F)' : 'Fullscreen (F)'}
          icon={fullscreen ? Minimize : Maximize}
          size={17}
          onClick={onFullscreen}
        />
      </div>
    </div>
  )
}
function PlaybackDiagnostics() {
  const { player, toast } = useStudio()
  const [stats, setStats] = useState(() => player.diagnostics.read())
  useEffect(() => {
    const timer = window.setInterval(() => setStats(player.diagnostics.read()), 250)
    return () => clearInterval(timer)
  }, [player])
  const ms = (value?: number) => (value === undefined ? '—' : value.toFixed(1) + ' ms')
  const copy = () => {
    const data = {
      ...stats,
      projectFps: player.project.fps,
      playbackRate: player.state.rate,
      resolution: player.state.quality,
    }
    void copyText(JSON.stringify(data, null, 2)).then(
      () => toast('Playback diagnostics copied'),
      () => toast('Could not copy playback diagnostics', true),
    )
  }
  return (
    <aside className="playback-diagnostics" aria-label="Playback diagnostics">
      <header>
        <Activity size={15} /> Playback
        <IconButton icon={Copy} label="Copy playback diagnostics" size={14} onClick={copy} />
        <IconButton
          icon={X}
          label="Close playback diagnostics"
          size={15}
          onClick={() => player.set({ diagnostics: false })}
        />
      </header>
      <dl>
        <dt>Rendered</dt>
        <dd>{stats.fps} fps</dd>
        <dt>Mean draw time</dt>
        <dd>{ms(stats.renderMs)}</dd>
        <dt>Skipped frames</dt>
        <dd>{stats.dropped}</dd>
        <dt>Clock to frame</dt>
        <dd>{ms(stats.clockLagMs)}</dd>
        <dt>Audio drift</dt>
        <dd>{ms(stats.audioDriftMs)}</dd>
        <dt>Video drift</dt>
        <dd>{ms(stats.videoDriftMs)}</dd>
        <dt>Peak A/V difference</dt>
        <dd>{ms(stats.peakAVDriftMs)}</dd>
        <dt>Scheduled clips</dt>
        <dd>{stats.buffered}</dd>
        <dt>Audio seeks</dt>
        <dd>
          {stats.audioSeeks}/s · {stats.totalAudioSeeks} total
        </dd>
        <dt>Video seeks</dt>
        <dd>
          {stats.videoSeeks}/s · {stats.totalVideoSeeks} total
        </dd>
        <dt>Audio waits / stalls</dt>
        <dd>
          {stats.waiting} / {stats.stalled}
        </dd>
        <dt>Output underruns</dt>
        <dd>{stats.underruns ?? 'Unavailable'}</dd>
      </dl>
    </aside>
  )
}

function AgentPreview() {
  const s = useStudio()
  const frame = useTime(s.player)
  const activity = s.activity
  if (
    !activity?.draft ||
    activity.revision !== s.p.revision ||
    activity.frame === undefined ||
    frame !== Math.min(activity.frame, s.p.duration - 1)
  )
    return null
  return (
    <img
      className="agent-preview"
      alt="Unsaved agent preview"
      src={s.path + '/mcp/preview/' + activity.draft}
    />
  )
}

export function Viewer() {
  const s = useStudio()
  const canvas = useRef<HTMLCanvasElement>(null),
    shell = useRef<HTMLDivElement>(null)
  const [fullscreen, setFullscreen] = useState(false)
  const state = usePlayback(s.player)
  const toggleScreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else if (shell.current?.requestFullscreen) await shell.current.requestFullscreen()
      else setFullscreen(!fullscreen)
    } catch {
      setFullscreen(!fullscreen)
    }
  }
  useEffect(() => s.player.attach(canvas.current!), [s.player])
  useEffect(() => {
    const listen = () => setFullscreen(document.fullscreenElement === shell.current)
    document.addEventListener('fullscreenchange', listen)
    return () => document.removeEventListener('fullscreenchange', listen)
  }, [])
  return (
    <div className={'viewer' + (fullscreen ? ' maximized' : '')} ref={shell} data-viewer>
      <div className="stage">
        <div
          className="display"
          style={{ '--ratio': s.view.width / s.view.height } as CSSProperties}
          onClick={() => {
            if (!s.draw) s.player.toggle()
          }}
          onDoubleClick={() => void toggleScreen()}
        >
          <canvas ref={canvas} aria-label="Video preview" />
          {s.peek && s.compare ? (
            <Comparison />
          ) : (
            <>
              <Selection />
              <Annotations />
            </>
          )}
          {!s.view.tracks.some((t) => t.clips.length) && (
            <div className="blank" onClick={(e) => e.stopPropagation()}>
              <strong>Start your first scene</strong>
              <span>Drop footage here, import a file, or record a take.</span>
              <div className="row">
                <button className="secondary" onClick={() => s.input.current?.click()}>
                  Import media
                </button>
                <button className="primary" onClick={() => s.open('recorder')}>
                  Record
                </button>
              </div>
            </div>
          )}
          {s.activity?.draft &&
            s.follow &&
            !s.peek &&
            !s.draw &&
            !s.dialog &&
            !s.draft &&
            !state.playing &&
            !state.error && <AgentPreview />}
        </div>
      </div>
      {state.diagnostics && <PlaybackDiagnostics />}
      {s.activity && !s.peek && !s.draw && !state.error && (
        <div className="peek-strip mcp-activity">
          <Activity size={15} className="accent" />
          <strong>Agent</strong>
          <span role="status" className="ellip" title={s.activity.label}>
            {s.activity.label}
          </span>
          <button
            className="small-link"
            aria-pressed={s.follow}
            aria-label="Follow agent"
            onClick={() => s.setFollow(!s.follow)}
          >
            {s.follow ? 'Following' : 'Follow'}
          </button>
        </div>
      )}
      {s.peek && (
        <div className="peek-strip">
          {s.compare
            ? 'Split view'
            : s.panel === 'proposals'
              ? s.peek === s.p
                ? 'Original cut'
                : 'Proposed cut'
              : 'Previewing v' + s.peek.version}
          <button className="small-link" onClick={() => s.peekVersion(null)}>
            Return to current
          </button>
        </div>
      )}
      {state.error && (
        <button className="playback-error" onClick={() => s.player.set({ error: '' })}>
          <CircleAlert size={14} />
          {state.error}
          <X size={14} />
        </button>
      )}
      <PlaybackControls fullscreen={fullscreen} onFullscreen={toggleScreen} />
    </div>
  )
}
