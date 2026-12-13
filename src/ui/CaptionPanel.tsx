import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  ArrowLeftRight,
  AudioLines,
  Captions,
  Download,
  LocateFixed,
  Pencil,
  Play,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { clamp, timecode, type Clip } from '../core/model'
import { makeClip } from '../core/presets'
import { useStudio } from './session'
import { usePlayback } from './transport'
import { Empty, IconButton, Toggle } from './common'

const rowHeight = 110
const overscan = 5

function CueRow({ clip: c, index, focus }: { clip: Clip; index: number; focus: (id: string) => void }) {
  const s = useStudio()
  const { player } = s
  const end = c.start + c.duration
  // Playback changes a row's React snapshot only when the cue starts or ends.
  const active = useSyncExternalStore(player.subscribeTime, () => player.frame >= c.start && player.frame < end)
  function jump() {
    player.pause()
    player.seek(c.start)
    player.set({ captions: true })
  }
  return (
    <div
      className={'caption-row' + (active ? ' current' : '')}
      style={{ top: index * rowHeight, height: rowHeight }}
      onFocusCapture={() => focus(c.id)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) focus('')
      }}
    >
      <div className="row">
        <button onClick={jump}>
          <Play size={12} />
          {timecode(c.start, s.p.fps)}
        </button>
        <span className="grow" />
        <IconButton
          icon={ArrowLeftRight}
          size={14}
          className="tiny"
          label="Select cue range"
          title="Select cue range · Shift-click to extend selection"
          onClick={(e) => {
            const old = e.shiftKey && player.state.selection
            const selection = old
              ? { start: Math.min(old.start, c.start), end: Math.max(old.end, end) }
              : { start: c.start, end }
            player.pause()
            player.set({ captions: true, selection })
            player.seek(selection.start)
          }}
        />
        <IconButton
          icon={Pencil}
          size={13}
          label="Edit cue"
          className="tiny"
          onClick={() => {
            player.seek(c.start)
            s.select(c.id, true)
          }}
        />
        <IconButton
          icon={Trash2}
          size={13}
          className="tiny"
          label="Delete cue"
          onClick={() => void s.remove(c.id)}
        />
      </div>
      <textarea
        key={c.text}
        aria-label={'Caption ' + c.name}
        rows={2}
        defaultValue={c.text}
        onFocus={jump}
        onBlur={(e) => {
          if (e.target.value !== c.text)
            void s.changeClip(
              c.id,
              { text: e.target.value, name: e.target.value.trim().slice(0, 80) || 'Caption' },
              'Edited caption',
            )
        }}
      />
    </div>
  )
}

export default function CaptionPanel() {
  const s = useStudio()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('')
  const [focused, setFocused] = useState('')
  const viewport = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLDivElement>(null)
  const [visible, show] = useState({ first: 0, last: 16 })
  const captions = usePlayback(s.player).captions
  const tracks = useMemo(
    () => s.p.tracks.filter((t) => t.clips.some((c) => c.kind === 'caption')),
    [s.p.tracks],
  )
  const track = tracks.find((t) => t.id === filter)
  const download = track ? '?track=' + encodeURIComponent(track.id) : ''
  const hasAudio = useMemo(() => {
    const sources = new Set(s.p.assets.filter((a) => a.hasAudio).map((a) => a.id))
    return s.p.tracks.some((t) =>
      t.clips.some((c) => c.kind === 'audio' || (c.kind === 'video' && !!c.assetId && sources.has(c.assetId))),
    )
  }, [s.p.tracks, s.p.assets])
  const clips = useMemo(
    () =>
      (track ? [track] : tracks)
        .flatMap((t) => t.clips.filter((c) => c.kind === 'caption'))
        .sort((a, b) => a.start - b.start),
    [tracks, track],
  )
  const cues = useMemo(() => {
    const term = query.trim().toLowerCase()
    return term ? clips.filter((c) => c.text?.toLowerCase().includes(term)) : clips
  }, [clips, query])
  const focusedIndex = useMemo(() => (focused ? cues.findIndex((c) => c.id === focused) : -1), [focused, cues])

  useLayoutEffect(() => {
    const panel = viewport.current,
      rows = list.current
    if (!panel || !rows) return
    const measure = () => {
      const offset = panel.getBoundingClientRect().top - rows.getBoundingClientRect().top
      const first = clamp(Math.floor(offset / rowHeight) - overscan, 0, cues.length)
      const last = clamp(Math.ceil((offset + panel.clientHeight) / rowHeight) + overscan, first, cues.length)
      show((prev) => (prev.first === first && prev.last === last ? prev : { first, last }))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(panel)
    if (panel.firstElementChild) observer.observe(panel.firstElementChild)
    if (search.current) observer.observe(search.current)
    panel.addEventListener('scroll', measure, { passive: true })
    return () => {
      observer.disconnect()
      panel.removeEventListener('scroll', measure)
    }
  }, [cues])

  function searchCues(value: string) {
    setQuery(value)
    const panel = viewport.current,
      rows = list.current
    // Keep the search control visible even on a short landscape viewport.
    if (panel && rows) {
      const inset = search.current?.offsetHeight ?? 0
      const offset = rows.getBoundingClientRect().top - panel.getBoundingClientRect().top - inset
      if (offset < 0) panel.scrollTop += offset
    }
  }

  function scrollToCue(index: number) {
    const panel = viewport.current,
      rows = list.current
    if (!panel || !rows) return
    const inset = search.current?.offsetHeight ?? 0
    const spare = Math.max(0, (panel.clientHeight - rowHeight - inset) / 2)
    const top = rows.getBoundingClientRect().top - panel.getBoundingClientRect().top
    panel.scrollTop += top + index * rowHeight - inset - spare
  }
  function locate() {
    const frame = s.player.frame
    let lo = 0,
      hi = cues.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (cues[mid].start <= frame) lo = mid + 1
      else hi = mid
    }
    const previous = cues[lo - 1]
    if (previous && frame < previous.start + previous.duration) lo--
    scrollToCue(clamp(lo, 0, cues.length - 1))
  }
  // Keep the focused editor alive when a user scrolls away mid-typing.
  const indices: number[] = []
  for (let i = visible.first; i < Math.min(visible.last, cues.length); i++) indices.push(i)
  if (focusedIndex >= 0 && focusedIndex < visible.first) indices.unshift(focusedIndex)
  if (focusedIndex >= visible.last && focusedIndex >= 0) indices.push(focusedIndex)
  return (
    <div className="panel-scroll transcript" ref={viewport}>
      <section className="section">
        <div className="row">
          <button className="secondary grow" onClick={() => s.input.current?.click()}>
            <Upload size={15} />
            SRT or VTT
          </button>
          <button
            className="primary grow"
            onClick={() => void s.addClip(makeClip('caption', s.p, s.player.frame), track?.id)}
          >
            <Plus size={15} />
            New cue
          </button>
        </div>
        {hasAudio && (
          <button className="secondary" onClick={() => s.open('transcribe')}>
            <AudioLines size={15} />
            Transcribe a clip
          </button>
        )}
        {clips.length > 0 && (
          <>
            <div className="row">
              Show captions
              <span className="grow" />
              <Toggle on={captions} label="Show captions" onChange={(on) => s.player.set({ captions: on })} />
            </div>
            {tracks.length > 1 && (
              <select
                aria-label="Transcript track"
                value={track?.id ?? ''}
                onChange={(e) => {
                  setFilter(e.target.value)
                  if (viewport.current) viewport.current.scrollTop = 0
                }}
              >
                <option value="">All caption tracks</option>
                {tracks.map((t) => (
                  <option value={t.id} key={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            )}
            <div className="row">
              <span className="grow muted">
                {query.trim() ? cues.length + ' of ' : ''}
                {clips.length} {clips.length === 1 ? 'cue' : 'cues'}
              </span>
              <a className="small-link" href={s.path + '/captions/srt' + download}>
                SRT <Download size={12} />
              </a>
              <a className="small-link" href={s.path + '/captions/vtt' + download}>
                VTT <Download size={12} />
              </a>
            </div>
          </>
        )}
      </section>
      {clips.length === 0 ? (
        <Empty title="No captions yet" icon={Captions}>
          Import subtitles or create a cue at the playhead.
        </Empty>
      ) : (
        <>
          <div className="row transcript-search" ref={search}>
            <div className="search-field grow">
              <Search size={15} />
              <input
                aria-label="Find in transcript"
                placeholder="Find in transcript…"
                value={query}
                onChange={(e) => searchCues(e.target.value)}
              />
              {query && (
                <IconButton
                  className="tiny"
                  size={14}
                  icon={X}
                  label="Clear transcript search"
                  onClick={() => searchCues('')}
                />
              )}
            </div>
            <IconButton
              icon={LocateFixed}
              label="Find cue at playhead"
              disabled={!cues.length}
              onClick={locate}
            />
          </div>
          <div ref={list} className="caption-list" style={{ height: cues.length * rowHeight }}>
            {indices.map((i) => (
              <CueRow key={cues[i].id} clip={cues[i]} index={i} focus={setFocused} />
            ))}
          </div>
          {!cues.length && (
            <Empty title="No matching cues" icon={Search}>
              Try a different phrase or clear your search.
            </Empty>
          )}
        </>
      )}
    </div>
  )
}
