import AudioTools from './AudioTools'
import { clipTargets } from '../core/targets'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  AudioLines,
  Captions,
  ChevronDown,
  ChevronRight,
  Copy,
  Diamond,
  Download,
  Film,
  FlipHorizontal2,
  FlipVertical2,
  FolderOpen,
  Layers,
  MousePointer2,
  Plus,
  Search,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react'
import {
  type Asset,
  type AnimProp,
  type Clip,
  type Key,
  clamp,
  easingNames,
  findClip,
  timecode,
  transitions,
  uid,
} from '../core/model'
import { upsertKey } from '../core/edits'
import { evaluate, localFrame, prop } from '../core/animation'
import CaptionPanel from './CaptionPanel'
import { useStudio } from './session'
import { useTime } from './transport'
import { humanize, urlFor } from './api'
import { Empty, IconButton, Modal, RangeInput, Spinner, Toggle } from './common'

function Assets() {
  const s = useStudio()
  const [filter, setFilter] = useState('All')
  const [search, setSearch] = useState('')
  const [preview, setPreview] = useState<Asset | null>(null)
  const list = s.p.assets
    .filter(
      (a) =>
        (filter === 'All' || a.kind === filter.toLowerCase()) &&
        a.name.toLowerCase().includes(search.toLowerCase()),
    )
    .reverse()
  const previewUrl = preview ? urlFor(s.key, preview.proxy ?? preview.file) : ''
  function replace(a: Asset) {
    const c = s.active
    if (!c) return
    const duration = Math.min(
      a.duration ? Math.max(1, Math.floor((a.duration * s.p.fps) / (c.speed ?? 1))) : c.duration,
      c.duration,
    )
    void s.changeClip(c.id, { name: a.name, assetId: a.id, sourceStart: 0, duration }, 'Replaced source')
    setPreview(null)
    s.show('inspector')
  }
  return (
    <div className="panel-scroll">
      <section className="section asset-top">
        <div className="row">
          <button className="primary grow" onClick={() => s.input.current?.click()} disabled={!!s.importing}>
            {s.importing ? <Spinner /> : <Upload size={15} />}
            {s.importing ? 'Importing…' : 'Import media'}
          </button>
          <button className="secondary" onClick={() => s.open('recorder')}>
            <Video size={16} />
            Record
          </button>
        </div>
        {s.importing && <span className="ellip subtext">{s.importing}</span>}
        <button className="asset-graphics" onClick={() => s.open('narrate')}>
          <span className="folder-box">
            <AudioLines size={16} />
          </span>
          <span className="grow">Generate voiceover</span>
          <ChevronRight size={15} />
        </button>
        <button className="asset-graphics" onClick={() => s.open('add')}>
          <span className="folder-box">
            <Layers size={16} />
          </span>
          <span className="grow">Add titles &amp; graphics</span>
          <ChevronRight size={15} />
        </button>
      </section>
      <section className="section assets-section">
        <div className="row">
          <h3>Project media</h3>
          <span className="tiny-badge">{s.p.assets.length}</span>
        </div>
        {s.p.assets.length > 0 && (
          <>
            <label className="search-field">
              <Search size={15} />
              <input placeholder="Search media…" value={search} onChange={(e) => setSearch(e.target.value)} />
            </label>
            <div className="filters">
              {['All', 'Video', 'Image', 'Audio'].map((option) => (
                <button key={option} aria-pressed={filter === option} onClick={() => setFilter(option)}>
                  {option}
                </button>
              ))}
            </div>
          </>
        )}
        <div className="assets">
          {list.map((asset) => {
            const image = asset.thumbnail ?? (asset.kind === 'image' ? (asset.proxy ?? asset.file) : undefined)
            return (
              <div
                className="asset"
                key={asset.id}
                draggable={true}
                onDragStart={(e) => {
                  e.dataTransfer.setData('application/x-cutline', asset.id)
                  e.dataTransfer.effectAllowed = 'copy'
                }}
              >
                <div className={'asset-image ' + asset.kind}>
                  <button
                    className="asset-preview"
                    title={'Preview ' + asset.name}
                    onClick={() => {
                      s.player.pause()
                      setPreview(asset)
                    }}
                    style={image ? { backgroundImage: 'url("' + urlFor(s.key, image) + '")' } : undefined}
                  >
                    {asset.kind === 'audio' && <AudioLines size={31} />}
                    {asset.duration && (
                      <span>{timecode(Math.round(asset.duration * s.p.fps), s.p.fps, true)}</span>
                    )}
                  </button>
                  <IconButton
                    label={'Add ' + asset.name}
                    icon={Plus}
                    size={15}
                    className="asset-add tiny"
                    onClick={() => void s.addAsset(asset.id)}
                  />
                </div>
                <span className="asset-name ellip" title={asset.name}>
                  {asset.name}
                </span>
              </div>
            )
          })}
        </div>
        {!list.length && (
          <Empty icon={FolderOpen} title={s.p.assets.length ? 'No matches' : 'Your library is empty'}>
            {s.p.assets.length
              ? 'Change the filter or search terms.'
              : 'Import video, image, audio or subtitle files. You can also drop them into the editor.'}
          </Empty>
        )}
      </section>
      {preview && (
        <Modal
          title="Source preview"
          icon={preview.kind === 'audio' ? AudioLines : Film}
          width={604}
          close={() => setPreview(null)}
        >
          <div className="modal-body">
            <h3 className="ellip">{preview.name}</h3>
            {preview.kind === 'image' ? (
              <img className="media-preview" alt={preview.name} src={previewUrl} />
            ) : preview.kind === 'audio' ? (
              <audio controls className="full" src={previewUrl} />
            ) : (
              <video controls playsInline className="media-preview" src={previewUrl} />
            )}
            <div className="row subtext">
              {preview.width && (
                <span>
                  {preview.width} × {preview.height}
                </span>
              )}
              {preview.fps && <span>· {+preview.fps.toFixed(2)} fps</span>}
              {preview.duration && <span>· {preview.duration.toFixed(2)} s</span>}
              <span className="grow" />
              <a className="small-link" href={urlFor(s.key, preview.file)} download={preview.name}>
                <Download size={14} />
                Original
              </a>
            </div>
          </div>
          <div className="modal-footer">
            {s.active && s.active.kind === preview.kind && (
              <button className="secondary" onClick={() => replace(preview)}>
                Replace clip
              </button>
            )}
            <button
              className="secondary"
              onClick={() => {
                setPreview(null)
                void s.addAsset(preview.id, s.p.duration)
              }}
            >
              Append
            </button>
            <button
              className="primary"
              onClick={() => {
                setPreview(null)
                void s.addAsset(preview.id)
              }}
            >
              Add at playhead
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
function Part({ name, children, fold = true }: { name: string; children: ReactNode; fold?: boolean }) {
  const [open, setOpen] = useState(fold)
  return (
    <section className="section inspect-part">
      <button type="button" aria-expanded={open} className="part-heading" onClick={() => setOpen(!open)}>
        {name}
        <ChevronDown size={15} />
      </button>
      {open && children}
    </section>
  )
}
type ValueProps = {
  label: string
  value: number
  min?: number
  max?: number
  step?: number
  unit?: string
  preview?: (v: number) => void
  commit: (v: number) => void
  slider?: boolean
  keyButton?: ReactNode
  disabled?: boolean
}
function Value({
  label,
  value,
  min = -32768,
  max = 32768,
  step = 1,
  unit,
  preview,
  commit,
  slider = false,
  keyButton,
  disabled,
}: ValueProps) {
  const [temp, setTemp] = useState<string | null>(null)
  const { setDraft } = useStudio()
  const pending = useRef<number | null>(null)
  function change(n: number) {
    if (!Number.isFinite(n)) return
    const v = clamp(n, min, max)
    if (pending.current === v) return
    pending.current = v
    preview?.(v)
  }
  function save() {
    if (pending.current !== null) commit(pending.current)
    pending.current = null
    setTemp(null)
  }
  return (
    <div className={'value-field' + (slider ? ' with-slider' : '') + (disabled ? ' disabled' : '')}>
      <span title={label}>{label}</span>
      {slider && (
        <RangeInput
          label={label + ' slider'}
          min={min}
          max={max}
          step={step}
          value={clamp(value, min, max)}
          onChange={(v) => {
            change(v)
            setTemp(String(v))
          }}
          onPointerUp={save}
          onKeyUp={save}
          onBlur={save}
        />
      )}
      <label>
        <input
          aria-label={label}
          type="number"
          inputMode="decimal"
          disabled={disabled}
          min={min}
          max={max}
          step={step}
          value={temp ?? +value.toFixed(3)}
          onFocus={(e) => e.target.select()}
          onChange={(e) => {
            setTemp(e.target.value)
            if (e.target.value !== '') change(+e.target.value)
          }}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') {
              pending.current = null
              setDraft(null)
              setTemp(null)
              e.currentTarget.blur()
            }
          }}
        />
        {unit && <small>{unit}</small>}
      </label>
      {keyButton}
    </div>
  )
}
function ColorField({
  title,
  value,
  update,
  toggle,
}: {
  title: string
  value: string
  update: (color: string) => void
  toggle?: boolean
}) {
  const hex = value.slice(0, 7)
  const alpha = value.length === 9 ? value.slice(7) : 'ff'
  const [temp, setTemp] = useState<string | null>(null)
  return (
    <div className="color-field">
      <span>{title}</span>
      <label>
        <input
          aria-label={title + ' color'}
          type="color"
          value={temp ?? hex}
          onChange={(e) => setTemp(e.target.value)}
          onBlur={() => {
            if (temp) {
              update(temp + alpha)
              setTemp(null)
            }
          }}
        />
        <input
          aria-label={title + ' hex'}
          className="hex"
          defaultValue={hex.toUpperCase()}
          key={hex}
          onBlur={(e) => {
            const raw = e.target.value.replace('#', '')
            if (/^[a-fA-F0-9]{6}$/.test(raw) && ('#' + raw).toLowerCase() !== hex.toLowerCase())
              update('#' + raw + alpha)
            else e.target.value = hex.toUpperCase()
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
          }}
        />
      </label>
      {toggle && (
        <Toggle
          label={'Enable ' + title}
          on={alpha !== '00'}
          onChange={(on) => update(hex + (on ? 'e0' : '00'))}
        />
      )}
    </div>
  )
}
function TextArea({ c }: { c: Clip }) {
  const s = useStudio()
  const [value, setValue] = useState(c.text ?? '')
  const dirty = useRef(false)
  useEffect(() => {
    if (!dirty.current) setValue(c.text ?? '')
  }, [c.text])
  const save = () => {
    if (!dirty.current) return
    dirty.current = false
    void s.changeClip(
      c.id,
      {
        text: value,
        ...(c.kind === 'caption' || c.name === findClip(s.p, c.id)?.clip.text
          ? { name: value.trim().slice(0, 80) || 'Text' }
          : {}),
      },
      'Edited text',
    )
  }
  return (
    <textarea
      value={value}
      aria-label="Clip text"
      rows={3}
      onChange={(e) => {
        dirty.current = true
        setValue(e.target.value)
        s.preview(c.id, { text: e.target.value })
      }}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.blur()
      }}
    />
  )
}
function KeyEditor({ c, frame }: { c: Clip; frame: number }) {
  const s = useStudio()
  const [selected, setSelected] = useState<AnimProp>('scale')
  const local = localFrame(c, frame)
  const props = Object.entries(c.keyframes ?? {})
    .filter(([, k]) => k?.length)
    .map(([k]) => k as AnimProp)
  const chosen = props.includes(selected) ? selected : props[0]
  const list = c.keyframes?.[chosen] ?? []
  if (!props.length)
    return (
      <p className="subtext">
        Click a diamond beside any property, move the playhead, then change the value to animate it.
      </p>
    )
  return (
    <>
      <label className="inline-label">
        Property
        <select value={chosen} onChange={(e) => setSelected(e.target.value as AnimProp)}>
          {props.map((k) => (
            <option key={k} value={k}>
              {humanize(k)}
            </option>
          ))}
        </select>
      </label>
      <div className="keys-list">
        {list.map((k) => {
          const f = k.frame + c.start - (c.animationOffset ?? 0)
          return (
            <div key={k.frame} className={'key-row' + (k.frame === local ? ' current' : '')}>
              <button onClick={() => s.player.seek(f)} title="Jump to keyframe">
                <Diamond fill="currentColor" size={11} />
                {timecode(f, s.p.fps)}
              </button>
              <span className="grow ellip">{+k.value.toFixed(2)}</span>
              <select
                aria-label="Keyframe easing"
                title="Easing to next keyframe"
                value={typeof k.ease === 'string' ? k.ease : k.ease ? 'curve' : 'linear'}
                onChange={(e) =>
                  void s.edit(
                    {
                      op: 'keyframe.set',
                      id: c.id,
                      property: chosen,
                      key: { ...k, ease: e.target.value as Key['ease'] },
                    },
                    'Changed easing',
                  )
                }
              >
                {easingNames.map((e) => (
                  <option value={e} key={e}>
                    {humanize(e)}
                  </option>
                ))}
                {Array.isArray(k.ease) && <option value="curve">Bézier</option>}
              </select>
              <IconButton
                icon={X}
                className="tiny dim"
                label="Remove keyframe"
                size={12}
                onClick={() =>
                  void s.edit(
                    { op: 'keyframe.remove', id: c.id, property: chosen, frame: k.frame },
                    'Removed keyframe',
                  )
                }
              />
            </div>
          )
        })}
      </div>
      <button
        className="small-link"
        onClick={() =>
          void s.changeClip(c.id, { keyframes: { ...c.keyframes, [chosen]: [] } }, 'Removed automation')
        }
      >
        Clear {humanize(chosen)} keys
      </button>
    </>
  )
}
function TargetEditor({ clip }: { clip: Clip }) {
  const s = useStudio()
  const targets = useMemo(() => clipTargets(s.p, clip), [s.p, clip])
  const [omit, setOmit] = useState<string[]>([])
  const [zoom, setZoom] = useState('1.5')
  const [labels, setLabels] = useState(false)
  const [highlight, setHighlight] = useState(false)
  const [cursor, setCursor] = useState(false)
  const [pending, setPending] = useState(false)
  if (!targets.length) return null
  const chosen = targets.filter((t) => !omit.includes(t.id))
  const applied = !!clip.keyframes?.scale?.length || !!clip.keyframes?.x?.length || !!clip.keyframes?.y?.length
  async function create() {
    setPending(true)
    try {
      const id = uid('steps')
      const done = await s.edit(
        {
          op: 'walkthrough.fromMarkers',
          clip: clip.id,
          id,
          markers: chosen.map((m) => m.id),
          zoom: Number(zoom),
          labels,
          highlight,
          cursor,
        },
        'Focused on ' + chosen.length + ' screen targets',
      )
      if (done) {
        const first = findClip(done, id + '-1-click')?.clip
        s.player.seek(first ? first.start + Math.floor(first.duration / 3) : chosen[0].frame)
        s.toast('Added editable steps')
      }
    } finally {
      setPending(false)
    }
  }
  return (
    <Part name="Screen targets" fold={!applied}>
      <p className="subtext">
        Select marked steps to add a focus animation and click ring. Use K at a marker to rename it.
      </p>
      <div className="capture-targets">
        {targets.map((m) => (
          <div className="row" key={m.id}>
            <input
              type="checkbox"
              checked={!omit.includes(m.id)}
              aria-label={'Include ' + m.name}
              onChange={(e) => setOmit(e.target.checked ? omit.filter((id) => id !== m.id) : [...omit, m.id])}
            />
            <button className="row grow" onClick={() => s.player.seek(m.frame)}>
              <code>{timecode(m.frame, s.p.fps)}</code>
              <span className="ellip">{m.name}</span>
            </button>
          </div>
        ))}
      </div>
      {applied ? (
        <p className="subtext">
          This clip has motion. Edit the keyframes below, or undo the change before creating new steps.
        </p>
      ) : (
        <>
          <label className="inline-label">
            Zoom
            <select value={zoom} onChange={(e) => setZoom(e.target.value)}>
              {['1', '1.25', '1.5', '1.75', '2', '2.5', '3'].map((v) => (
                <option key={v} value={v}>
                  {v}×
                </option>
              ))}
            </select>
          </label>
          <div className="row">
            Step labels
            <span className="grow" />
            <Toggle label="Step labels" on={labels} onChange={setLabels} />
          </div>
          <div className="row">
            Spotlights
            <span className="grow" />
            <Toggle label="Spotlights" on={highlight} onChange={setHighlight} />
          </div>
          <div className="row">
            Animated cursor
            <span className="grow" />
            <Toggle label="Animated cursor" on={cursor} onChange={setCursor} />
          </div>
          <button
            className="primary compact"
            disabled={!chosen.length || pending}
            onClick={() => void create()}
          >
            <MousePointer2 size={14} />
            Create focus steps
          </button>
        </>
      )}
    </Part>
  )
}
function Inspector() {
  const s = useStudio()
  const frame = useTime(s.player)
  const c = s.active
  if (!c)
    return (
      <div className="panel-scroll inspector-scroll">
        <Empty icon={MousePointer2} title="Select a clip">
          Click a clip in the timeline to edit its timing, style, sound or animation.
        </Empty>
        <section className="section">
          <button className="secondary" onClick={() => s.open('add')}>
            <Plus size={16} />
            Add to timeline
          </button>
        </section>
      </div>
    )
  const t = s.activeTrack!
  const locked = !!t.locked || !!s.peek
  const visual = c.kind !== 'audio'
  const asset = s.p.assets.find((a) => a.id === c.assetId)
  const hasAudio = c.kind === 'audio' || asset?.hasAudio
  const text = c.kind === 'text' || c.kind === 'caption'
  const source = c.kind === 'image' || c.kind === 'video'
  const w = s.p.width,
    h = s.p.height,
    fps = s.p.fps
  const start = c.start,
    end = c.start + c.duration
  const at = clamp(frame, start, end - 1)
  const local = localFrame(c, at)
  const pose = evaluate({ ...c, fadeIn: 0, fadeOut: 0 }, s.p, at)
  const outside = frame < start || frame >= end
  const set = (changes: Partial<Clip>, name = 'Changed ' + c.name) =>
    void s.changeClip(c.id, changes, name.slice(0, 152))
  function anim(
    k: AnimProp,
    title: string,
    min: number,
    max: number,
    step: number,
    slider: boolean,
    unit = '',
    factor = 1,
  ) {
    const clip = c!
    const keys = clip.keyframes?.[k]
    const now = keys?.find((key) => key.frame === local)
    const value = k === 'volume' ? clamp(prop(clip, k, local, 1), 0, 8) : pose[k]
    const pushed = (n: number): Partial<Clip> =>
      keys?.length
        ? { keyframes: upsertKey(clip, k, { frame: local, value: n / factor, ease: now?.ease ?? 'ease' }) }
        : { [k]: n / factor }
    const toggle = () => {
      if (outside) {
        s.player.seek(at)
        return
      }
      if (now)
        void s.edit(
          { op: 'keyframe.remove', id: clip.id, property: k, frame: local },
          'Removed ' + title + ' keyframe',
        )
      else
        void s.edit(
          { op: 'keyframe.set', id: clip.id, property: k, key: { frame: local, value, ease: 'ease' } },
          'Added ' + title + ' keyframe',
        )
    }
    return (
      <Value
        label={title}
        min={min}
        max={max}
        step={step}
        slider={slider}
        unit={unit}
        value={value * factor}
        preview={(v) => s.preview(clip.id, pushed(v))}
        commit={(v) => set(pushed(v), 'Changed ' + title)}
        keyButton={
          <IconButton
            label={(now ? 'Remove ' : 'Add ') + title + ' keyframe'}
            className={'tiny key-btn' + (now ? ' set' : keys?.length ? ' exists' : '')}
            onClick={toggle}
          >
            <Diamond size={12} fill={now ? 'currentColor' : 'none'} />
          </IconButton>
        }
      />
    )
  }
  function transition(start: boolean) {
    const key = start ? 'enter' : 'exit',
      dur = start ? 'fadeIn' : 'fadeOut'
    const count = c![dur] ?? 0
    const title = start ? 'In' : 'Out'
    return (
      <div className="anim-row">
        <label className="inline-label">
          {title}
          <select
            aria-label={start ? 'Entrance animation' : 'Exit animation'}
            value={!count ? 'none' : (c![key] ?? 'fade')}
            onChange={(e) => {
              const v = e.target.value
              set(
                v === 'none'
                  ? { [dur]: 0 }
                  : {
                      [key]: v,
                      [dur]: count || Math.min(Math.round(fps * 0.4), Math.max(1, Math.floor(c!.duration / 2))),
                    },
              )
            }}
          >
            <option value="none">None</option>
            {transitions
              .filter((x) => x !== 'typewriter' || text)
              .map((item) => (
                <option key={item} value={item}>
                  {humanize(item)}
                </option>
              ))}
          </select>
        </label>
        <Value
          label={title + ' time'}
          step={0.05}
          value={count / fps}
          min={0}
          max={c!.duration / fps}
          unit="s"
          commit={(n) => set({ [dur]: Math.round(n * fps) })}
        />
      </div>
    )
  }
  function changeSpeed(value: number) {
    void s.edit({ op: 'clip.retime', id: c!.id, speed: value }, 'Changed playback speed')
  }
  function detach() {
    const name = 'Audio · ' + c!.name.slice(0, 120)
    const audio: Clip = {
      id: uid('sound'),
      assetId: c!.assetId,
      name,
      kind: 'audio',
      start,
      duration: c!.duration,
      speed: c!.speed,
      sourceStart: c!.sourceStart,
      volume: c!.volume,
      keyframes: { volume: c!.keyframes?.volume ?? [] },
      audioFadeIn: c!.audioFadeIn,
      audioFadeOut: c!.audioFadeOut,
      animationOffset: c!.animationOffset,
      animationLength: c!.animationLength,
    }
    void s.edit(
      [
        { op: 'clip.set', id: c!.id, changes: { muted: true } },
        {
          op: 'track.add',
          index: s.p.tracks.indexOf(t) + 1,
          track: { id: uid('track'), name: 'Audio', kind: 'audio', clips: [audio] },
        },
      ],
      'Detached audio',
    )
  }
  function motion(type: 'zoom' | 'drift' | 'punch' | 'reset') {
    const last = (c!.animationOffset ?? 0) + c!.duration - 1,
      first = c!.animationOffset ?? 0
    const start = clamp(local, first, Math.max(first, last - 2))
    const keys = c!.keyframes
    if (type === 'reset') {
      set(
        { keyframes: { ...keys, scale: [], x: [], y: [] }, scale: 1, x: w / 2, y: h / 2, rotation: 0 },
        'Reset movement',
      )
      return
    }
    if (last - first < 3) return s.toast('Lengthen this clip to animate it')
    if (type === 'zoom')
      set(
        {
          keyframes: {
            ...keys,
            scale: [
              { frame: first, value: 1, ease: 'ease-in-out' },
              { frame: last, value: 1.14 },
            ],
          },
        },
        'Applied slow zoom',
      )
    if (type === 'drift')
      set(
        {
          scale: 1.18,
          keyframes: {
            ...keys,
            scale: [],
            x: [
              { frame: first, value: w * 0.44, ease: 'ease' },
              { frame: last, value: w * 0.56 },
            ],
          },
        },
        'Applied horizontal pan',
      )
    if (type === 'punch') {
      const target = Math.min(last - 1, start + Math.max(1, Math.round(fps * 0.34)))
      set(
        {
          keyframes: {
            ...keys,
            scale: [
              { frame: start, value: 1, ease: 'ease-in-out' },
              { frame: target, value: 1.45, ease: 'hold' },
              { frame: last, value: 1.45 },
            ],
          },
        },
        'Applied focus zoom',
      )
    }
  }
  return (
    <div className="panel-scroll inspector-scroll" key={c.id}>
      <div className="inspector-top">
        <div className="row">
          <input
            defaultValue={c.name}
            key={c.name}
            className="clip-name"
            aria-label="Clip name"
            disabled={locked}
            onBlur={(e) => {
              const v = e.target.value.trim()
              if (v && v !== c.name) set({ name: v })
              else e.target.value = c.name
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
          />
          <span className="grow" />
          <IconButton
            label="Duplicate selected clip"
            icon={Copy}
            size={15}
            className="tiny dim"
            disabled={locked}
            onClick={() => void s.duplicate()}
          />
          <IconButton
            label="Delete selected clip"
            icon={Trash2}
            size={15}
            className="tiny dim"
            disabled={locked}
            onClick={() => void s.remove()}
          />
        </div>
        <div className="row subtext">
          <span>{humanize(c.kind)}</span>·
          <button className="clip-time" onClick={() => s.player.seek(start)}>
            {timecode(start, fps)}
          </button>
          –
          <button className="clip-time" onClick={() => s.player.seek(end - 1)}>
            {timecode(end, fps)}
          </button>
        </div>
        {locked && <p className="subtext">Unlock this track to edit its clips.</p>}
        {outside && (
          <button className="small-link" onClick={() => s.player.seek(at)}>
            Go to this clip <ArrowRightSmall />
          </button>
        )}
      </div>
      <fieldset disabled={locked} className="inspector-fields">
        {source && <TargetEditor clip={c} />}
        {text && (
          <Part name="Text">
            <TextArea c={c} />
            <div className="row text-options">
              <select
                aria-label="Font"
                value={c.font ?? 'Inter'}
                onChange={(e) => set({ font: e.target.value as Clip['font'] })}
              >
                {['Inter', 'serif', 'sans-serif', 'monospace'].map((font) => (
                  <option key={font} value={font}>
                    {humanize(font)}
                  </option>
                ))}
              </select>
              <select
                aria-label="Font weight"
                value={c.weight ?? 600}
                onChange={(e) => set({ weight: +e.target.value as Clip['weight'] })}
              >
                {['Regular', 'Medium', 'Semibold', 'Bold', 'Extra bold'].map((name, i) => (
                  <option value={400 + i * 100} key={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
            {anim('size', 'Size', 1, 2048, 1, false, 'px')}
            {anim('spacing', 'Tracking', -100, 500, 0.5, false, 'px')}
            <div className="row align-options">
              <span className="grow">Alignment</span>
              {(['left', 'center', 'right'] as const).map((align, i) => (
                <IconButton
                  label={'Align ' + align}
                  key={align}
                  size={16}
                  icon={[AlignLeft, AlignCenter, AlignRight][i]}
                  active={(c.align ?? 'center') === align}
                  onClick={() => set({ align })}
                />
              ))}
            </div>
            <ColorField title="Text" value={c.color ?? '#ffffff'} update={(v) => set({ color: v })} />
            <ColorField
              title="Background"
              value={c.background ?? (c.kind === 'caption' ? '#08090bdf' : '#16161b00')}
              update={(v) => set({ background: v })}
              toggle
            />
            {c.emblem && (
              <Value
                label="Logo width"
                value={c.emblemWidth ?? pose.size}
                min={1}
                commit={(v) => set({ emblemWidth: v })}
                unit="px"
              />
            )}
          </Part>
        )}
        {['shape', 'spotlight', 'cursor'].includes(c.kind) && (
          <Part name="Appearance">
            {c.kind === 'shape' && (
              <label className="inline-label">
                Shape
                <select
                  value={c.shape ?? 'rectangle'}
                  onChange={(e) => set({ shape: e.target.value as Clip['shape'] })}
                >
                  {['rectangle', 'ellipse', 'line', 'arrow', 'triangle', 'ring', 'star'].map((kind) => (
                    <option key={kind} value={kind}>
                      {humanize(kind)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <ColorField title="Fill" value={c.color ?? '#ffffff'} update={(v) => set({ color: v })} />
            {c.gradient && (
              <ColorField title="Gradient" value={c.gradient} update={(v) => set({ gradient: v })} />
            )}
            {c.gradient && (
              <Value
                label="Angle"
                value={c.gradientAngle ?? 90}
                min={-360}
                max={360}
                commit={(v) => set({ gradientAngle: v })}
                unit="°"
              />
            )}
            <ColorField
              title="Stroke"
              value={c.stroke ?? c.color ?? '#ffffff'}
              update={(v) => set({ stroke: v })}
            />
            <Value
              label="Stroke width"
              value={c.strokeWidth ?? 0}
              min={0}
              max={300}
              commit={(v) => set({ strokeWidth: v })}
              unit="px"
            />
          </Part>
        )}
        {visual && (
          <Part name="Transform">
            <div className="field-pair">
              {anim('x', 'X', -100000, 100000, 1, false)}
              {anim('y', 'Y', -100000, 100000, 1, false)}
            </div>
            <div className="field-pair">
              {anim('width', 'W', 1, 32768, 1, false)}
              {anim('height', 'H', 1, 32768, 1, false)}
            </div>
            {anim('scale', 'Scale', 1, 400, 1, true, '%', 100)}
            {anim('rotation', 'Rotation', -360, 360, 1, true, '°')}
            {anim('opacity', 'Opacity', 0, 100, 1, true, '%', 100)}
            <div className="row align-options">
              <span className="grow">Flip</span>
              <IconButton
                label="Flip horizontally"
                icon={FlipHorizontal2}
                active={c.flipX}
                onClick={() => set({ flipX: !c.flipX })}
              />
              <IconButton
                label="Flip vertically"
                icon={FlipVertical2}
                active={c.flipY}
                onClick={() => set({ flipY: !c.flipY })}
              />
            </div>
            {(source || c.kind === 'spotlight' || c.kind === 'obscure') && (
              <div className="row text-options">
                {source && (
                  <select
                    aria-label="Media fit"
                    value={c.fit ?? 'cover'}
                    onChange={(e) => set({ fit: e.target.value as Clip['fit'] })}
                  >
                    <option value="contain">Fit inside</option>
                    <option value="cover">Fill</option>
                    <option value="stretch">Stretch</option>
                  </select>
                )}
                <select
                  aria-label="Mask"
                  value={c.mask ?? 'rectangle'}
                  onChange={(e) => set({ mask: e.target.value as Clip['mask'] })}
                >
                  <option value="rectangle">Rectangle</option>
                  <option value="ellipse">Ellipse</option>
                </select>
              </div>
            )}
            {anim('radius', 'Corners', 0, Math.round(Math.min(w, h) / 2), 1, true, 'px')}
            {anim('shadow', 'Shadow', 0, 160, 1, true)}
            <label className="inline-label">
              Blend
              <select
                value={c.blend ?? 'source-over'}
                onChange={(e) => set({ blend: e.target.value as Clip['blend'] })}
              >
                {[
                  'source-over',
                  'screen',
                  'multiply',
                  'darken',
                  'lighten',
                  'overlay',
                  'difference',
                  'luminosity',
                  'color-dodge',
                ].map((v) => (
                  <option key={v} value={v}>
                    {v === 'source-over' ? 'Normal' : humanize(v)}
                  </option>
                ))}
              </select>
            </label>
          </Part>
        )}
        {visual && (
          <Part name="Animation">
            {transition(true)}
            {transition(false)}
            {source && (
              <div className="motion-buttons">
                <button onClick={() => motion('zoom')}>Slow zoom</button>
                <button onClick={() => motion('drift')}>Pan right</button>
                <button onClick={() => motion('punch')}>Focus here</button>
                <button onClick={() => motion('reset')}>Reset motion</button>
              </div>
            )}
          </Part>
        )}
        {source && (
          <Part name="Crop" fold={false}>
            {(['top', 'right', 'bottom', 'left'] as const).map((side) => (
              <Value
                key={side}
                label={humanize(side)}
                value={(c.crop?.[side] ?? 0) * 100}
                min={0}
                max={99}
                unit="%"
                commit={(n) =>
                  set({ crop: { top: 0, bottom: 0, left: 0, right: 0, ...c.crop, [side]: n / 100 } })
                }
              />
            ))}
            {anim('panX', 'Pan X', 0, 100, 1, true, '%', 100)}
            {anim('panY', 'Pan Y', 0, 100, 1, true, '%', 100)}
          </Part>
        )}
        {visual && (
          <Part name="Color & effects" fold={c.kind === 'obscure'}>
            {anim('blur', 'Blur', 0, 120, 1, true, 'px')}
            {anim('brightness', 'Brightness', 0, 250, 1, true, '%', 100)}
            {anim('contrast', 'Contrast', 0, 250, 1, true, '%', 100)}
            {anim('saturation', 'Saturation', 0, 300, 1, true, '%', 100)}
            {anim('hue', 'Hue', -180, 180, 1, true, '°')}
          </Part>
        )}
        {hasAudio && (
          <Part name="Audio">
            <div className="row align-options">
              <span className="grow">Mute clip</span>
              <Toggle label="Mute clip" on={!!c.muted} onChange={(muted) => set({ muted })} />
            </div>
            {anim('volume', 'Volume', 0, 300, 1, true, '%', 100)}
            <Value
              label="Fade in"
              step={0.05}
              value={(c.audioFadeIn ?? c.fadeIn ?? 0) / fps}
              unit="s"
              min={0}
              max={c.duration / fps}
              commit={(n) => set({ audioFadeIn: Math.round(n * fps) })}
            />
            <Value
              label="Fade out"
              step={0.05}
              value={(c.audioFadeOut ?? c.fadeOut ?? 0) / fps}
              unit="s"
              min={0}
              max={c.duration / fps}
              commit={(n) => set({ audioFadeOut: Math.round(n * fps) })}
            />
            {c.kind === 'video' && (
              <button className="secondary compact" disabled={c.muted} onClick={detach}>
                <AudioLines size={15} />
                Detach audio
              </button>
            )}
            <button className="secondary compact" onClick={() => s.open('transcribe')}>
              <Captions size={15} />
              Transcribe clip
            </button>
            <AudioTools clip={c} key={c.id} />
          </Part>
        )}
        <Part name="Keyframes">
          <KeyEditor c={c} frame={frame} />
        </Part>
        <Part name="Timing">
          <Value
            label="Start"
            min={0}
            max={50_000_000}
            step={1 / fps}
            unit="s"
            value={start / fps}
            commit={(v) => set({ start: Math.round(v * fps) })}
          />
          <Value
            label="Duration"
            min={1 / fps}
            max={50_000_000}
            step={1 / fps}
            unit="s"
            value={c.duration / fps}
            commit={(v) => set({ duration: Math.round(v * fps) })}
          />
          {!!asset?.duration && (
            <>
              <Value
                label="Source in"
                min={0}
                max={asset.duration}
                value={c.sourceStart ?? 0}
                unit="s"
                step={1 / fps}
                commit={(v) => set({ sourceStart: v })}
              />
              <Value
                label="Speed"
                min={0.125}
                max={8}
                step={0.125}
                unit="×"
                value={c.speed ?? 1}
                commit={changeSpeed}
              />
              <a className="small-link" href={urlFor(s.key, asset.file)} download={asset.name}>
                <Download size={14} />
                Download source
              </a>
            </>
          )}
        </Part>
      </fieldset>
    </div>
  )
}
function ArrowRightSmall() {
  return <ChevronRight size={14} />
}
export default function EditTools() {
  const s = useStudio()
  return s.panel === 'assets' ? (
    <Assets />
  ) : s.panel === 'captions' ? (
    <CaptionPanel />
  ) : (
    <Inspector key={s.selected} />
  )
}
