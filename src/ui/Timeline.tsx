import {
  memo,
  useEffect,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointer,
  type RefObject,
} from 'react'
import {
  ArrowLeftRight,
  ArrowUp,
  ArrowDown,
  AudioLines,
  Captions,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  Flag,
  Frame,
  Hand,
  Image,
  Layers,
  LockKeyhole,
  LockKeyholeOpen,
  Magnet,
  Maximize2,
  MessageSquare,
  MessageSquarePlus,
  Mic,
  MousePointer2,
  Music2,
  Plus,
  Redo2,
  Scissors,
  Square,
  Trash2,
  Type,
  Undo2,
  Video,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { type Asset, type Clip, type Track, type Project, uid, timecode, clamp } from '../core/model'
import { trimClip, type Operation } from '../core/edits'
import { useStudio } from './session'
import { timelineIndex, usePlayback, useTime, type Transport } from './transport'
import { urlFor, trackNames } from './api'
import { IconButton, MenuItem, Pop, Divider, RangeInput } from './common'

const trackIcons = {
  video: Video,
  music: Music2,
  audio: Mic,
  titles: Type,
  captions: Captions,
  overlay: Layers,
}
const iconFor = (c: Clip) =>
  c.kind === 'caption'
    ? Captions
    : c.kind === 'text'
      ? Type
      : c.kind === 'image'
        ? Image
        : c.kind === 'video'
          ? Video
          : c.kind === 'audio'
            ? AudioLines
            : c.kind === 'cursor'
              ? MousePointer2
              : Square
function events(move: (e: PointerEvent) => void, up: (e: PointerEvent) => void) {
  const stop = (event: PointerEvent) => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', stop)
    window.removeEventListener('pointercancel', stop)
    up(event)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', stop)
  window.addEventListener('pointercancel', stop)
}
// Canvas strips only cover the visible interval plus a scroll buffer. A two-hour
// screen recording can be millions of CSS pixels wide at frame-level zoom.
type Strip = { asset: Asset; c: Clip; fps: number; before: number; after: number }
function stripStyle(before: number, after: number, wave = false) {
  if (!before && !after) return
  const inset = wave ? 2 : 0
  return {
    left: before + inset,
    right: 'auto',
    width: 'calc(100% - ' + (before + after + 2 * inset) + 'px)',
  } as CSSProperties
}
function sameStrip(a: Strip, b: Strip) {
  return (
    a.before === b.before &&
    a.after === b.after &&
    a.asset.id === b.asset.id &&
    a.c.duration === b.c.duration &&
    a.c.sourceStart === b.c.sourceStart &&
    a.c.speed === b.c.speed &&
    a.fps === b.fps
  )
}
const Wave = memo(function Wave({ asset, c, fps, before, after }: Strip) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const el = canvas.current!
    const draw = () => {
      const ctx = el.getContext('2d')!
      const w = el.clientWidth,
        h = el.clientHeight
      if (!w || !h) return
      const dpr = Math.min(2, devicePixelRatio, 8192 / w)
      el.width = Math.round(w * dpr)
      el.height = Math.round(h * dpr)
      ctx.scale(dpr, dpr)
      const peaks = asset.peaks ?? []
      const start = ((c.sourceStart ?? 0) / (asset.duration ?? 1)) * peaks.length
      const count = (((c.duration / fps) * (c.speed ?? 1)) / (asset.duration ?? 1)) * peaks.length
      ctx.fillStyle = getComputedStyle(el).color
      const full = w + before + after
      const step = full > 1200 ? 1.7 : 1.5
      for (let x = -(before % step); x < w; x += step) {
        const pos = start + ((before + x) / full) * count
        const end = Math.min(peaks.length, Math.ceil(pos + (count * step) / full))
        let peak = 0
        for (let i = Math.floor(pos); i < end; i++) peak = Math.max(peak, peaks[i] ?? 0)
        const level = Math.max(1.2, Math.pow(peak, full > 450 ? 1.2 : 0.83) * (h - 4))
        ctx.fillRect(x, (h - level) * 0.5, Math.min(step, 1.2), level)
      }
    }
    const ro = new ResizeObserver(draw)
    draw()
    ro.observe(el)
    return () => ro.disconnect()
  }, [asset.peaks, asset.duration, c.duration, c.sourceStart, c.speed, fps, before, after])
  return <canvas className="waveform" style={stripStyle(before, after, true)} ref={canvas} />
}, sameStrip)
const strips = new Map<string, HTMLImageElement>()
const Film = memo(
  function Film({ asset, c, fps, projectKey, before, after }: Strip & { projectKey: string }) {
    const canvas = useRef<HTMLCanvasElement>(null)
    const src = urlFor(projectKey, asset.thumbnail ?? asset.proxy ?? asset.file)
    useEffect(() => {
      const el = canvas.current!
      let image = strips.get(src)
      if (!image) {
        image = new window.Image()
        image.src = src
        if (strips.size > 48) strips.delete(strips.keys().next().value!)
        strips.set(src, image)
      }
      const draw = () => {
        if (!image?.complete || !image.naturalWidth) return
        const ctx = el.getContext('2d')!
        const w = el.clientWidth,
          h = el.clientHeight
        if (!w || !h) return
        const dpr = Math.min(devicePixelRatio, 2, 8192 / w)
        el.width = Math.round(w * dpr)
        el.height = Math.round(h * dpr)
        ctx.scale(dpr, dpr)
        const tile = asset.thumbnail ? image.naturalWidth / 12 : image.naturalWidth
        const full = w + before + after
        const n = Math.max(1, Math.round(full / (h * 1.72)))
        const step = full / n
        const ratio = Math.max(step / tile, h / image.naturalHeight)
        const sx = step / ratio,
          sy = h / ratio
        for (let i = Math.floor(before / step); i < n && i * step < before + w; i++) {
          const time = (c.sourceStart ?? 0) + ((((i + 0.5) / n) * c.duration) / fps) * (c.speed ?? 1)
          const index = asset.thumbnail ? clamp(Math.floor((time / asset.duration!) * 12), 0, 11) : 0
          ctx.drawImage(
            image,
            index * tile + (tile - sx) / 2,
            (image.naturalHeight - sy) / 2,
            sx,
            sy,
            step * i - before,
            0,
            step + 0.6,
            h,
          )
        }
      }
      const ro = new ResizeObserver(draw)
      ro.observe(el)
      image.addEventListener('load', draw)
      draw()
      return () => {
        ro.disconnect()
        image?.removeEventListener('load', draw)
      }
    }, [src, c.duration, c.sourceStart, c.speed, asset.duration, asset.thumbnail, fps, before, after])
    return <canvas ref={canvas} style={stripStyle(before, after)} className="filmstrip" />
  },
  (a, b) => a.projectKey === b.projectKey && sameStrip(a, b),
)
function Playhead({
  player,
  width,
  scroll,
  label,
}: {
  player: Transport
  width: number
  scroll: RefObject<HTMLDivElement | null>
  label: number
}) {
  const { activity, follow, peek } = useStudio()
  const frame = useTime(player)
  const following = follow && !peek && activity?.frame === frame
  const x = (frame / player.project.duration) * width
  useEffect(() => {
    const el = scroll.current
    if (!el || (!player.state.playing && !following) || width <= el.clientWidth - label) return
    if (x < el.scrollLeft || x + label >= el.scrollLeft + el.clientWidth - 8)
      el.scrollLeft = Math.max(0, x - 15)
  }, [x, width, label, player, scroll, following])
  return (
    <div className="playhead" style={{ transform: 'translateX(' + Math.round(x) + 'px)' }}>
      <span />
    </div>
  )
}
function Ruler({ width, p, from, to }: { width: number; p: Project; from: number; to: number }) {
  const { player, reviewNote, open, peek } = useStudio()
  const state = usePlayback(player)
  const spacing = ((p.duration / p.fps) * 80) / width
  const interval =
    [
      1 / p.fps,
      2 / p.fps,
      5 / p.fps,
      10 / p.fps,
      0.5,
      1,
      2,
      5,
      10,
      15,
      20,
      30,
      60,
      120,
      300,
      600,
      1200,
      1800,
      3600,
    ].find((n) => n >= spacing) ?? Math.max(1, Math.round(spacing))
  const major = Math.max(1, Math.round(interval * p.fps))
  const first = Math.floor(from / major),
    ticks = Math.ceil(to / major) - first
  const notes = p.comments.filter((c) => !c.resolved && c.frame >= from && c.frame < to)
  const percent = (v: number) => (v / p.duration) * 100 + '%'
  return (
    <div className="ruler">
      {state.selection && (
        <div
          className="range-bar"
          style={{
            left: percent(state.selection.start),
            width: percent(state.selection.end - state.selection.start),
          }}
        />
      )}
      {Array.from({ length: Math.max(0, ticks + 1) }, (_, offset) => {
        const i = first + offset,
          x = i * major
        if (x > p.duration) return null
        return (
          <div
            className={'tick major' + (!i ? ' first' : '') + (x === p.duration ? ' last' : '')}
            key={i}
            style={{ left: percent(x) }}
          >
            <span>{timecode(x, p.fps, interval >= 1)}</span>
            {x < p.duration &&
              Array.from({ length: Math.min(9, major - 1) }, (_, j) => {
                const delta = ((j + 1) * major) / Math.min(10, major)
                if (x + delta >= p.duration) return null
                return (
                  <i
                    key={j}
                    className={j === 4 ? 'midpoint' : ''}
                    style={{ left: (delta * width) / p.duration }}
                  />
                )
              })}
          </div>
        )
      })}
      {notes.map((c) => (
        <button
          className="timeline-note"
          aria-label={'Go to ' + c.author + ' comment at ' + timecode(c.frame, p.fps)}
          title={c.author + ' · ' + c.body}
          key={c.id}
          style={{ left: percent(c.frame) }}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            reviewNote(c.id)
          }}
        >
          <MessageSquare size={13} fill="currentColor" />
        </button>
      ))}
      {p.markers
        .filter((m) => m.frame >= from && m.frame < to)
        .map((m) => (
          <button
            key={m.id}
            className="timeline-marker"
            title={m.name + ' · Right-click to edit'}
            onPointerDown={(e) => e.stopPropagation()}
            style={{ left: percent(m.frame), color: m.color ?? '#f2c267' }}
            onClick={() => {
              player.pause()
              player.seek(m.frame)
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              if (!peek) {
                player.pause()
                player.seek(m.frame)
                open('marker')
              }
            }}
          >
            <Flag size={15} fill="currentColor" />
          </button>
        ))}
    </div>
  )
}
function TrackLabel({ track: t }: { track: Track }) {
  const s = useStudio(),
    audio = ['audio', 'music'].includes(t.kind),
    Icon = trackIcons[t.kind]
  const [rename, setRename] = useState(false)
  const set = (changes: Partial<Track>, note: string) => s.edit({ op: 'track.set', id: t.id, changes }, note)
  function endRename(value: string) {
    const name = value.trim()
    if (name && name !== t.name) void set({ name }, 'Renamed track')
    setRename(false)
  }
  return (
    <div
      className={'track-label ' + t.kind}
      onDoubleClick={() => {
        if (!s.peek) setRename(true)
      }}
    >
      <Pop
        label={t.name + ' track options'}
        trigger={<Icon size={16} />}
        className="track-type"
        side="top"
        disabled={!!s.peek}
      >
        {(close) => {
          const i = s.p.tracks.indexOf(t)
          return (
            <>
              <MenuItem
                icon={Type}
                onClick={() => {
                  setRename(true)
                  close()
                }}
              >
                Rename track
              </MenuItem>
              <MenuItem
                icon={ArrowUp}
                disabled={i <= 0 || t.locked}
                onClick={() => {
                  void s.edit({ op: 'track.move', id: t.id, index: i - 1 }, 'Raised track')
                  close()
                }}
              >
                Move up
              </MenuItem>
              <MenuItem
                icon={ArrowDown}
                disabled={i >= s.p.tracks.length - 1 || t.locked}
                onClick={() => {
                  void s.edit({ op: 'track.move', id: t.id, index: i + 1 }, 'Lowered track')
                  close()
                }}
              >
                Move down
              </MenuItem>
              {!audio && (
                <MenuItem
                  icon={t.muted ? Volume2 : VolumeX}
                  onClick={() => {
                    void set({ muted: !t.muted }, 'Changed track audio')
                    close()
                  }}
                >
                  {t.muted ? 'Unmute audio' : 'Mute audio'}
                </MenuItem>
              )}
              <hr />
              <MenuItem
                icon={Trash2}
                destructive
                disabled={!!t.locked}
                onClick={() => {
                  void s.edit({ op: 'track.remove', id: t.id }, 'Removed track')
                  close()
                }}
              >
                Remove track
              </MenuItem>
            </>
          )
        }}
      </Pop>
      {rename ? (
        <input
          className="rename"
          aria-label="Track name"
          autoFocus
          defaultValue={t.name}
          onFocus={(e) => e.target.select()}
          onBlur={(e) => endRename(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') {
              e.currentTarget.value = t.name
              e.currentTarget.blur()
            }
          }}
        />
      ) : (
        <span className="ellip grow" title={t.name}>
          {t.name}
        </span>
      )}
      <IconButton
        label={(audio ? (t.muted ? 'Unmute ' : 'Mute ') : t.hidden ? 'Show ' : 'Hide ') + t.name}
        icon={audio ? (t.muted ? VolumeX : Volume2) : t.hidden ? EyeOff : Eye}
        size={14}
        className="tiny dim"
        disabled={!!s.peek}
        active={audio ? t.muted : t.hidden}
        onClick={() =>
          void set(audio ? { muted: !t.muted } : { hidden: !t.hidden }, 'Toggled ' + t.name.slice(0, 120))
        }
      />
      <IconButton
        label={(t.locked ? 'Unlock ' : 'Lock ') + t.name}
        icon={t.locked ? LockKeyhole : LockKeyholeOpen}
        size={13}
        className="tiny dim lock-btn"
        active={t.locked}
        disabled={!!s.peek}
        onClick={() => void set({ locked: !t.locked }, t.locked ? 'Unlocked track' : 'Locked track')}
      />
    </div>
  )
}
function HeaderTools({
  zoom,
  setZoom,
  fit,
  maxZoom,
}: {
  zoom: number
  maxZoom: number
  setZoom: (n: number) => void
  fit: () => void
}) {
  const s = useStudio()
  const state = usePlayback(s.player)
  const can = !!s.active && !s.activeTrack?.locked && !s.peek
  return (
    <div className="timeline-tools">
      <div className="row left-tools">
        <IconButton
          label="Undo (Ctrl Z)"
          icon={Undo2}
          disabled={!s.canUndo || !!s.peek}
          onClick={() => void s.travel('undo')}
        />
        <IconButton
          label="Redo (Ctrl Shift Z)"
          icon={Redo2}
          disabled={!s.canRedo || !!s.peek}
          onClick={() => void s.travel('redo')}
        />
        <Divider />
        <Pop
          label="Select tool"
          trigger={
            <>
              {s.tool === 'hand' ? (
                <Hand size={16} />
              ) : s.tool === 'split' ? (
                <Scissors size={16} />
              ) : (
                <MousePointer2 size={16} fill="currentColor" />
              )}
              <ChevronDown size={11} />
            </>
          }
          className="select-tool"
        >
          {(close) => (
            <>
              <MenuItem
                icon={MousePointer2}
                selected={s.tool === 'select'}
                onClick={() => {
                  s.setTool('select')
                  close()
                }}
                hotkey="V"
              >
                Select
              </MenuItem>
              <MenuItem
                icon={Scissors}
                selected={s.tool === 'split'}
                onClick={() => {
                  s.modeTo('edit')
                  s.setTool('split')
                  close()
                }}
                hotkey="B"
              >
                Blade
              </MenuItem>
              <MenuItem
                icon={Hand}
                selected={s.tool === 'hand'}
                onClick={() => {
                  s.setTool('hand')
                  close()
                }}
                hotkey="H"
              >
                Pan
              </MenuItem>
            </>
          )}
        </Pop>
        <IconButton
          icon={Scissors}
          label="Split at playhead (S)"
          onClick={() => void s.split()}
          disabled={!!s.peek}
        />
        <IconButton
          icon={Copy}
          size={16}
          label="Duplicate clip (Ctrl D)"
          onClick={() => void s.duplicate()}
          disabled={!can}
          className="extra-tool"
        />
        <IconButton
          icon={Trash2}
          size={16}
          label="Delete clip (Delete)"
          onClick={() => void s.remove()}
          disabled={!can}
        />
        <Divider />
        <IconButton
          icon={Flag}
          label="Add or edit marker (K)"
          onClick={s.mark}
          disabled={!!s.peek}
          className="extra-tool"
        />
        <IconButton icon={MessageSquarePlus} label="Comment at playhead (N)" onClick={() => s.comment()} />
        <button
          className="add-btn"
          title="Add media, title or graphic"
          onClick={() => s.open('add')}
          disabled={!!s.peek}
        >
          <Plus size={15} />
          <span>Add</span>
        </button>
      </div>
      <div className="row right-tools">
        {state.selection && (
          <Pop
            label="Selection options"
            side="top"
            align="right"
            className="range-label"
            trigger={
              <>
                <ArrowLeftRight size={13} />
                Range
                <ChevronDown size={12} />
              </>
            }
          >
            {(close) => (
              <>
                <div className="menu-caption">
                  {timecode(state.selection!.start, s.view.fps)} – {timecode(state.selection!.end, s.view.fps)}
                </div>
                <MenuItem
                  icon={Scissors}
                  disabled={!!s.peek}
                  onClick={() => {
                    void s.rippleRange()
                    close()
                  }}
                >
                  Ripple cut all tracks
                </MenuItem>
                <MenuItem
                  icon={Plus}
                  disabled={!!s.peek}
                  onClick={() => {
                    void s.rippleRange(true)
                    close()
                  }}
                >
                  Insert gap of same length
                </MenuItem>
                <MenuItem
                  icon={MessageSquarePlus}
                  onClick={() => {
                    s.comment()
                    close()
                  }}
                >
                  Add a comment
                </MenuItem>
                <MenuItem
                  onClick={() => {
                    s.player.set({ selection: null })
                    close()
                  }}
                >
                  Clear playback range
                </MenuItem>
              </>
            )}
          </Pop>
        )}
        <IconButton
          icon={Magnet}
          label="Toggle snapping (Shift S)"
          className={'snap-btn' + (s.snapping ? ' enabled' : '')}
          active={s.snapping}
          onClick={() => s.setSnapping(!s.snapping)}
        />
        <Divider />
        <IconButton
          icon={ZoomOut}
          label="Zoom out (−)"
          size={16}
          onClick={() => setZoom(Math.max(1, zoom / 1.5))}
        />
        <RangeInput
          min={0}
          max={Math.log2(maxZoom)}
          step={0.01}
          label="Timeline zoom"
          value={Math.log2(zoom)}
          onChange={(n) => setZoom(2 ** n)}
          className="timeline-zoom"
        />
        <IconButton
          icon={ZoomIn}
          label="Zoom in (+)"
          size={16}
          onClick={() => setZoom(Math.min(maxZoom, zoom * 1.5))}
        />
        <IconButton icon={Maximize2} label="Fit timeline (0)" className="extra-tool" size={15} onClick={fit} />
        <IconButton
          icon={s.timelineOpen ? ChevronDown : ChevronUp}
          size={16}
          label={s.timelineOpen ? 'Collapse timeline' : 'Expand timeline'}
          onClick={() => s.setTimelineOpen(!s.timelineOpen)}
        />
      </div>
    </div>
  )
}
// When a series of cuts is narrower than a pointer, paint a single overview
// strip. Hit-testing still uses exact frame positions in the interval tree.
const Overview = memo(function Overview({
  clips,
  left,
  right,
  scale,
  track,
}: {
  clips: Clip[]
  left: number
  right: number
  scale: number
  track: Track
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const el = canvas.current!
    const width = Math.max(1, Math.ceil(right - left))
    const dpr = Math.min(2, devicePixelRatio, 8192 / width)
    el.width = Math.ceil(width * dpr)
    el.height = 24
    const ctx = el.getContext('2d')!
    ctx.scale(dpr, 1)
    ctx.fillStyle = {
      captions: '#886142',
      audio: '#2d765f',
      music: '#32638e',
      titles: '#68528d',
      overlay: '#68528d',
      video: '#546ea4',
    }[track.kind]
    for (const clip of clips) {
      const w = clip.duration * scale
      ctx.fillRect(clip.start * scale - left, 0, Math.max(1, w - (w > 2 ? 1 : 0)), 24)
    }
  }, [clips, scale, left, right, track.kind])
  return (
    <canvas
      className="track-overview"
      ref={canvas}
      style={{ position: 'absolute', left, width: right - left, height: '100%', top: 0, pointerEvents: 'none' }}
    />
  )
})
export function Timeline() {
  const s = useStudio()
  const p = s.view
  const [requestedZoom, zoomTo] = useState(1)
  const [offset, scrollTo] = useState(0)
  const [size, setSize] = useState({ width: 750, label: 166 })
  const [dropTrack, setDropTrack] = useState('')
  const scroll = useRef<HTMLDivElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const timeline = useRef<HTMLElement>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null)
  const maxZoom = Math.max(32, Math.ceil(Math.min(12_000_000, p.duration * 7) / Math.max(1, size.width)))
  const zoom = Math.min(requestedZoom, maxZoom)
  const width = Math.max(64, Math.floor(size.width * zoom))
  const scale = width / p.duration
  const left = Math.max(0, Math.min(offset, width - size.width) - 512)
  const right = Math.min(width, left + size.width + 1536)
  const from = Math.floor(left / scale),
    to = Math.ceil(right / scale)
  const assets = useMemo(() => new Map(p.assets.map((a) => [a.id, a])), [p.assets])
  const index = timelineIndex(p)
  const rows = useMemo(() => {
    const list = new Map(p.tracks.map((t) => [t.id, { large: [] as Clip[], small: [] as Clip[] }]))
    const layers = from === 0 && to >= p.duration ? index.layers : index.between(from, to)
    for (const { clip: c, track } of layers) {
      const row = list.get(track.id)!
      if (c.duration * scale < 6 && track.clips.length > 400 && c.id !== s.selected) row.small.push(c)
      else row.large.push(c)
    }
    return list
  }, [p, index, from, to, scale, s.selected])
  const tracks = p.tracks.filter((t) => s.mode === 'edit' || t.kind !== 'captions' || !t.hidden)
  const autoZoom = (z: number) => {
    const el = scroll.current
    const newZoom = clamp(z, 1, maxZoom)
    if (el) {
      const cursor = s.player.frame * scale
      const point = clamp(cursor - el.scrollLeft, 0, Math.max(0, size.width))
      requestAnimationFrame(() => {
        el.scrollLeft = Math.max(0, cursor * (newZoom / zoom) - point)
      })
    }
    zoomTo(newZoom)
  }
  useLayoutEffect(() => {
    const el = scroll.current
    if (!el) return
    function measure() {
      const label = parseInt(getComputedStyle(el!).getPropertyValue('--label'))
      setSize({ width: Math.max(64, el!.clientWidth - label - 19), label })
      scrollTo(Math.floor(el!.scrollLeft / 512) * 512)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    measure()
    return () => observer.disconnect()
  }, [s.timelineOpen, s.mode, s.panelOpen])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        s.dialog ||
        e.metaKey ||
        e.ctrlKey ||
        (e.target as HTMLElement).closest('input,textarea,select,[contenteditable]')
      )
        return
      if (e.key === '=' || e.key === '+') autoZoom(zoom * 1.5)
      if (e.key === '-') autoZoom(zoom / 1.5)
      if (e.key === '0') autoZoom(1)
    }
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      autoZoom(zoom * Math.exp(-e.deltaY / 300))
    }
    const el = scroll.current
    window.addEventListener('keydown', key)
    el?.addEventListener('wheel', wheel, { passive: false })
    return () => {
      window.removeEventListener('keydown', key)
      el?.removeEventListener('wheel', wheel)
    }
  })
  const toFrame = (x: number) =>
    clamp(
      Math.round((x - (grid.current?.getBoundingClientRect().left ?? 0) - size.label) / scale),
      0,
      p.duration - 1,
    )
  function scrub(e: ReactPointer) {
    if (e.button !== 0) return
    e.preventDefault()
    s.player.pause()
    if (s.tool === 'hand' && scroll.current) {
      const el = scroll.current,
        x = e.clientX,
        y = e.clientY,
        left = el.scrollLeft,
        top = el.scrollTop
      events(
        (ev) => {
          el.scrollLeft = left + x - ev.clientX
          el.scrollTop = top + y - ev.clientY
        },
        () => {},
      )
      return
    }
    const start = toFrame(e.clientX)
    s.player.seek(start)
    const move = (ev: PointerEvent) => {
      const f = toFrame(ev.clientX)
      if (e.altKey) s.player.set({ selection: { start: Math.min(start, f), end: Math.max(start, f) + 1 } })
      else s.player.seek(f)
    }
    events(move, () => {})
  }
  function clipPress(e: ReactPointer, c: Clip, track: Track, edge?: 'left' | 'right') {
    if (e.button !== 0) return
    e.stopPropagation()
    if (s.tool === 'hand') {
      scrub(e)
      return
    }
    s.player.pause()
    const at = clamp(toFrame(e.clientX), c.start, c.start + c.duration - 1)
    if (s.tool === 'split' && !track.locked && !s.peek) {
      s.player.seek(at)
      void s.split(c.id, at)
      return
    }
    s.select(c.id, s.mode === 'edit')
    if (s.mode !== 'edit' || track.locked || s.peek) {
      scrub(e)
      return
    }
    const x = e.clientX
    const snapTargets = [
      0,
      s.player.frame,
      p.duration,
      ...p.markers.map((m) => m.frame),
      ...index
        .between(from, to)
        .filter((l) => l.clip.id !== c.id)
        .flatMap(({ clip: v }) => [v.start, v.start + v.duration]),
    ].sort((a, b) => a - b)
    const snap = (target: number, nosnap: boolean) => {
      if (!s.snapping || nosnap) return target
      let nearest = target,
        distance = 7 / scale
      let low = 0,
        high = snapTargets.length
      while (low < high) {
        const mid = (low + high) >>> 1
        if (snapTargets[mid] < target) low = mid + 1
        else high = mid
      }
      for (const point of [snapTargets[low - 1], snapTargets[low]])
        if (Math.abs(point - target) < distance) {
          nearest = point
          distance = Math.abs(point - target)
        }
      return nearest
    }
    let next: Operation | undefined
    const move = (ev: PointerEvent) => {
      if (Math.abs(ev.clientX - x) < 3 && Math.abs(ev.clientY - e.clientY) < 4 && !next) return
      const diff = Math.round((ev.clientX - x) / scale)
      if (edge) {
        const a = c.assetId ? assets.get(c.assetId) : undefined
        const end = c.start + c.duration
        const minStart = Math.max(
          0,
          a?.duration ? c.start - Math.floor(((c.sourceStart ?? 0) * p.fps) / (c.speed ?? 1)) : 0,
        )
        const maxEnd = a?.duration
          ? c.start + Math.floor(((a.duration - (c.sourceStart ?? 0)) * p.fps) / (c.speed ?? 1) + 0.001)
          : 50_000_000
        const from = edge === 'left' ? clamp(snap(c.start + diff, ev.altKey), minStart, end - 1) : c.start
        const to =
          edge === 'right' ? clamp(snap(end + diff, ev.altKey), from + 1, Math.max(from + 1, maxEnd)) : end
        const change = trimClip(c, from, to, p.fps)
        s.preview(c.id, change)
        next = { op: 'clip.trim', id: c.id, start: from, end: to }
      } else {
        const raw = c.start + diff
        const left = snap(raw, ev.altKey)
        const start = Math.max(0, left !== raw ? left : snap(raw + c.duration, ev.altKey) - c.duration)
        const target = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>('[data-track]')
          ?.dataset.track
        const hit = p.tracks.find((t) => t.id === target)
        const key =
          hit && !hit.locked && ['audio', 'music'].includes(hit.kind) === (c.kind === 'audio')
            ? hit.id
            : track.id
        setDropTrack(key === track.id ? '' : key)
        s.preview(c.id, { start })
        next = { op: 'clip.move', id: c.id, start, track: key }
      }
    }
    const up = () => {
      setDropTrack('')
      if (next) void s.edit(next, edge ? 'Trimmed clip' : 'Moved clip')
      else s.player.seek(at)
    }
    events(move, up)
  }
  function resize(e: ReactPointer) {
    const start = timeline.current!.offsetHeight
    const y = e.clientY
    e.preventDefault()
    events(
      (ev) => s.setTimelineHeight(clamp(start + y - ev.clientY, 144, innerHeight * 0.62)),
      () => {},
    )
  }
  function addTrack(kind: Track['kind']) {
    const t = { id: uid('track'), kind, name: trackNames[kind], clips: [] }
    void s.edit(
      { op: 'track.add', index: ['audio', 'music'].includes(kind) ? p.tracks.length : 0, track: t },
      'Added ' + t.name,
    )
  }
  return (
    <section
      aria-label="Timeline"
      className={
        'timeline' + (!s.timelineOpen ? ' collapsed' : '') + (tracks.length === 5 ? ' five-tracks' : '')
      }
      ref={timeline}
      style={s.timelineOpen && s.timelineHeight ? { height: s.timelineHeight } : undefined}
    >
      <div className="time-resizer" onDoubleClick={() => s.setTimelineHeight(null)} onPointerDown={resize} />
      <HeaderTools maxZoom={maxZoom} zoom={zoom} setZoom={autoZoom} fit={() => autoZoom(1)} />
      {s.timelineOpen && (
        <div
          className={'timeline-scroll tool-' + s.tool}
          ref={scroll}
          onScroll={(e) => scrollTo(Math.floor(e.currentTarget.scrollLeft / 512) * 512)}
        >
          <div
            className="timeline-grid"
            ref={grid}
            style={{ width: width + size.label + 18, '--rail-width': width + 'px' } as CSSProperties}
          >
            <div className="track-row time-row">
              <div className="time-head">
                <Pop
                  label="Add track"
                  disabled={!!s.peek}
                  className="tracks-add"
                  trigger={
                    <>
                      <Layers size={14} />
                      Tracks
                      <Plus size={14} />
                    </>
                  }
                >
                  {(close) => (
                    <>
                      {(Object.keys(trackIcons) as Track['kind'][]).map((kind) => (
                        <MenuItem
                          icon={trackIcons[kind]}
                          key={kind}
                          onClick={() => {
                            addTrack(kind)
                            close()
                          }}
                        >
                          {trackNames[kind]} track
                        </MenuItem>
                      ))}
                    </>
                  )}
                </Pop>
              </div>
              <div onPointerDown={scrub} className="ruler-rail">
                <Ruler width={width} p={p} from={from} to={to} />
              </div>
            </div>
            <div className="all-tracks">
              {tracks.map((t) => (
                <div key={t.id} className={'track-row track-' + t.kind} data-track={t.id}>
                  <TrackLabel track={t} />
                  <div
                    className={
                      'rail' +
                      (t.hidden || (t.muted && ['audio', 'music'].includes(t.kind)) ? ' inactive' : '') +
                      (dropTrack === t.id ? ' dropping' : '')
                    }
                    onPointerDown={(e) => {
                      if (rows.get(t.id)!.small.length) {
                        const item = index
                          .at(toFrame(e.clientX))
                          .reverse()
                          .find((layer) => layer.track.id === t.id)
                        if (item) {
                          clipPress(e, item.clip, t)
                          return
                        }
                      }
                      s.select(null)
                      scrub(e)
                    }}
                    onDragOver={(e) => {
                      if (e.dataTransfer.types.includes('application/x-cutline')) {
                        e.preventDefault()
                        setDropTrack(t.id)
                      }
                    }}
                    onDragLeave={() => setDropTrack('')}
                    onDrop={(e) => {
                      const key = e.dataTransfer.getData('application/x-cutline')
                      if (!key) return
                      e.preventDefault()
                      e.stopPropagation()
                      setDropTrack('')
                      void s.addAsset(key, toFrame(e.clientX), t.id)
                    }}
                  >
                    {!!rows.get(t.id)!.small.length && (
                      <Overview
                        track={t}
                        clips={rows.get(t.id)!.small}
                        scale={scale}
                        left={left}
                        right={right}
                      />
                    )}
                    {rows.get(t.id)!.large.map((c) => {
                      const Icon = iconFor(c),
                        asset = c.assetId ? assets.get(c.assetId) : undefined
                      const selected = s.selected === c.id
                      const type =
                        c.kind === 'audio'
                          ? t.kind === 'music'
                            ? 'music'
                            : 'audio'
                          : c.kind === 'video' || c.kind === 'image'
                            ? 'video'
                            : c.kind === 'caption'
                              ? 'caption'
                              : 'graphic'
                      const size = Math.max(2, c.duration * scale - 3)
                      const before = Math.max(0, Math.floor(left - c.start * scale)),
                        after = Math.max(0, Math.floor(c.start * scale + size - right))
                      const strip = { c, fps: p.fps, before, after }
                      return (
                        <div
                          key={c.id}
                          role="button"
                          aria-label={c.name + ' clip'}
                          title={
                            c.name +
                            ' · ' +
                            timecode(c.start, p.fps) +
                            ' – ' +
                            timecode(c.start + c.duration, p.fps)
                          }
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              s.select(c.id, true)
                              s.player.seek(c.start)
                            }
                          }}
                          className={
                            'clip ' +
                            type +
                            (s.follow && !s.peek && s.activity?.clip === c.id ? ' agent-focus' : '') +
                            (selected ? ' selected' : '') +
                            (t.locked ? ' locked' : '')
                          }
                          style={{ left: c.start * scale + 'px', width: size + 'px' }}
                          onPointerDown={(e) => clipPress(e, c, t)}
                          onDoubleClick={() => {
                            s.select(c.id, true)
                            s.player.pause()
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault()
                            s.select(c.id)
                            setMenu({
                              x: Math.min(innerWidth - 220, e.clientX),
                              y: Math.min(innerHeight - 222, e.clientY),
                              id: c.id,
                            })
                          }}
                        >
                          {asset && type === 'video' ? (
                            <Film asset={asset} {...strip} projectKey={s.key} />
                          ) : asset && c.kind === 'audio' ? (
                            <Wave asset={asset} {...strip} />
                          ) : (
                            <span className="clip-title">
                              {size > 103 && <Icon size={13} />}
                              <span className="ellip">{c.name}</span>
                            </span>
                          )}
                          {selected &&
                            s.mode === 'edit' &&
                            Object.entries(c.keyframes ?? {}).flatMap(([k, keys]) =>
                              keys!
                                .filter(
                                  (key) =>
                                    key.frame >= (c.animationOffset ?? 0) &&
                                    key.frame - (c.animationOffset ?? 0) < c.duration &&
                                    key.frame - (c.animationOffset ?? 0) + c.start >= from &&
                                    key.frame - (c.animationOffset ?? 0) + c.start < to,
                                )
                                .map((key) => (
                                  <i
                                    key={k + key.frame}
                                    className="key-dot"
                                    style={{ left: (key.frame - (c.animationOffset ?? 0)) * scale }}
                                  />
                                )),
                            )}
                          {s.mode === 'edit' &&
                            !t.locked &&
                            !s.peek &&
                            (['left', 'right'] as const).map((edge) => (
                              <i
                                key={edge}
                                className={'trim ' + edge}
                                onPointerDown={(e) => clipPress(e, c, t, edge)}
                              />
                            ))}
                        </div>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
            <div className="playhead-wrap" style={{ left: size.label, width }}>
              <Playhead player={s.player} width={width} label={size.label} scroll={scroll} />
            </div>
          </div>
        </div>
      )}
      {menu && (
        <div
          className="context-scrim"
          onMouseDown={() => setMenu(null)}
          onContextMenu={(e) => {
            e.preventDefault()
            setMenu(null)
          }}
        >
          <div
            className="menu"
            style={{ left: menu.x, top: menu.y }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => setMenu(null)}
          >
            <MenuItem icon={Frame} onClick={() => s.select(menu.id, true)}>
              Inspect clip
            </MenuItem>
            <MenuItem icon={Scissors} hotkey="S" onClick={() => void s.split(menu.id)}>
              Split at playhead
            </MenuItem>
            <MenuItem icon={Copy} onClick={() => void s.duplicate(menu.id)}>
              Duplicate
            </MenuItem>
            <hr />
            <MenuItem icon={Trash2} destructive onClick={() => void s.remove(menu.id)}>
              Delete
            </MenuItem>
            <MenuItem icon={ArrowLeftRight} destructive onClick={() => void s.remove(menu.id, true)}>
              Ripple delete
            </MenuItem>
          </div>
        </div>
      )}
    </section>
  )
}
