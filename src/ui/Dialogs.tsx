import { FileCheck, RecentExports } from './Exports'
import { Preflight } from './Preflight'
import { ReviewFile } from '../core/review'
import SpeechDialog from './SpeechDialog'
import { useRef, useState, type FormEvent } from 'react'
import {
  ArrowRight,
  ArrowUpFromLine,
  ArrowUpRight,
  AudioLines,
  Captions,
  Check,
  Circle,
  CircleCheck,
  Clapperboard,
  Cable,
  Images,
  Copy,
  Download,
  FilePlus2,
  Flag,
  Folder,
  FolderOpen,
  Keyboard,
  MessageSquareText,
  Mic,
  MonitorPlay,
  MousePointer2,
  Package,
  Plus,
  Settings2,
  Share2,
  Square,
  Type,
  Upload,
  UserRound,
  Video,
  X,
  Focus,
  CircleDot,
  RectangleEllipsis,
  EyeOff,
  Palette,
} from 'lucide-react'
import { useEffect } from 'react'
import { contentEnd, uid, clamp, timecode, statusOptions, type Project } from '../core/model'
import { makeClip, presetInfo, resizeTimeline, type Preset } from '../core/presets'
import { type Job } from '../node/jobs'
import { type RenderOptions } from '../node/render'
import { type Summary } from '../node/store'
import { useStudio } from './session'
import { api, ago, navigate, copyLocalLink, copyText, desktop, setProfile, errorText } from './api'
import { Avatar, Modal, Spinner, Toggle } from './common'

const dimensions = [
  ['HD · 16:9', 1280, 720],
  ['Full HD · 16:9', 1920, 1080],
  ['4K UHD · 16:9', 3840, 2160],
  ['Portrait · 9:16', 1080, 1920],
  ['Square · 1:1', 1080, 1080],
  ['Social · 4:5', 1080, 1350],
] as const
function ProjectForm({ creating }: { creating: boolean }) {
  const s = useStudio(),
    p = s.p
  const [name, setName] = useState(creating ? 'Untitled project' : p.name)
  const [width, setWidth] = useState(creating ? 1920 : p.width)
  const [height, setHeight] = useState(creating ? 1080 : p.height)
  const [fps, setFps] = useState(creating ? 30 : p.fps)
  const [duration, setDuration] = useState(creating ? '10' : String(+(p.duration / p.fps).toFixed(4)))
  const [color, setColor] = useState(creating ? '#101113' : p.background.slice(0, 7))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [poster, setPoster] = useState(p.poster ?? 0)
  const close = () => s.open(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return
    setBusy(true)
    try {
      const data = {
        name: name.trim(),
        width,
        height,
        fps,
        duration: Math.max(1, Math.round(Number(duration) * fps)),
        background: color,
      }
      if (creating) {
        const { key } = await api<{ key: string }>('/api/projects', data)
        navigate(key)
        return
      }
      const timeline = {
        ...resizeTimeline(p, width, height, fps),
        ...data,
        poster: clamp(Math.round((poster * fps) / p.fps), 0, data.duration - 1),
      }
      if (contentEnd(timeline) > data.duration || timeline.markers.some((m) => m.frame >= data.duration))
        throw new Error('This length cuts off a clip or marker. Trim the timeline first or use Fit content.')
      const next = await api<Project>(s.path + '/timeline', {
        timeline,
        author: s.author,
        note: 'Changed project settings',
        revision: p.revision,
      })
      const at = s.player.frame
      s.adopt(next)
      s.player.seek(Math.round((at * fps) / p.fps))
      s.toast('Project settings saved')
      close()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={creating ? 'New project' : 'Project settings'}
      icon={creating ? FilePlus2 : Settings2}
      close={close}
      width={462}
    >
      <form className="dialog-form" onSubmit={submit}>
        <div className="modal-body">
          <label className="field">
            Project name
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              onFocus={(e) => creating && e.target.select()}
              maxLength={160}
              required
            />
          </label>
          <label className="field">
            Canvas format
            <select
              value={dimensions.findIndex((d) => d[1] === width && d[2] === height)}
              onChange={(e) => {
                const d = dimensions[+e.target.value]
                if (d) {
                  setWidth(d[1])
                  setHeight(d[2])
                }
              }}
            >
              {dimensions.map(([label, w, h], i) => (
                <option key={label} value={i}>
                  {label} — {w} × {h}
                </option>
              ))}
              <option value={-1}>Custom size</option>
            </select>
          </label>
          <div className="field-row">
            <label className="field">
              Width
              <input
                type="number"
                value={width || ''}
                step={2}
                min={16}
                max={8192}
                required
                onChange={(e) => setWidth(+e.target.value)}
              />
            </label>
            <label className="field">
              Height
              <input
                type="number"
                step={2}
                value={height || ''}
                min={16}
                max={8192}
                required
                onChange={(e) => setHeight(+e.target.value)}
              />
            </label>
            <label className="field">
              Frame rate
              <select value={fps} onChange={(e) => setFps(+e.target.value)}>
                {[...new Set([23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 120, p.fps])].map((v) => (
                  <option key={v} value={v}>
                    {v} fps
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="field-row">
            <label className="field">
              Duration in seconds
              <input
                type="number"
                step="any"
                min={0.01}
                value={duration}
                required
                onChange={(e) => setDuration(e.target.value)}
              />
            </label>
            {!creating && (
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  setDuration(String(Math.max(contentEnd(p), ...p.markers.map((m) => m.frame + 1)) / p.fps))
                }
              >
                Fit content
              </button>
            )}
            <label className="field bg-color">
              Canvas color
              <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
            </label>
          </div>
          {!creating && (
            <div className="row">
              <span className="muted">Opening frame</span>
              <code>{timecode(poster, p.fps)}</code>
              <span className="grow" />
              <button className="small-link" type="button" onClick={() => setPoster(s.player.frame)}>
                Use playhead
              </button>
            </div>
          )}
          {error && <div className="alert">{error}</div>}
        </div>
        <div className="modal-footer">
          <button type="button" className="ghost" onClick={close}>
            Cancel
          </button>
          <button className="primary" type="submit" disabled={!name.trim() || busy}>
            {busy && <Spinner />}
            {creating ? 'Create project' : 'Save changes'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
function ProjectList() {
  const s = useStudio()
  const [list, setList] = useState<Summary[]>([])
  const [busy, setBusy] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  useEffect(() => {
    void api<Summary[]>('/api/projects').then(setList).catch(s.fail)
  }, [])
  async function upload(f: File) {
    setBusy(true)
    try {
      const { key } = await api<{ key: string }>(
        '/api/open' + (f.name.toLowerCase().endsWith('.take.zip') ? '?take=true' : ''),
        f,
      )
      navigate(key)
    } catch (e) {
      s.fail(e)
      setBusy(false)
    }
  }
  return (
    <Modal title="Open project" icon={FolderOpen} width={520} close={() => s.open(null)}>
      <div className="modal-body">
        <button className="import-drop" onClick={() => file.current?.click()} disabled={busy}>
          {busy ? <Spinner /> : <Package size={21} />}
          <strong>{busy ? 'Opening project…' : 'Open a portable project'}</strong>
          <small>Choose a portable project or recording (.take.zip)</small>
        </button>
        <input
          hidden
          ref={file}
          type="file"
          accept=".zip"
          onChange={(e) => {
            if (e.target.files?.[0]) void upload(e.target.files[0])
          }}
        />
        <h3>Local projects</h3>
        <div className="projects-list">
          {list.map((project) => (
            <button
              key={project.key}
              onClick={() => (project.key === s.key ? s.open(null) : navigate(project.key))}
            >
              <span className="folder-box">
                <Folder size={17} />
              </span>
              <div className="grow">
                <strong className="ellip">{project.name}</strong>
                <small>
                  v{project.version} · {timecode(project.duration, project.fps, true)} ·{' '}
                  {ago(project.updatedAt)}
                </small>
              </div>
              {project.key === s.key ? <span className="tiny-badge">Open</span> : <ArrowRight size={15} />}
            </button>
          ))}
        </div>
      </div>
      <div className="modal-footer">
        <button className="secondary" onClick={() => s.open('new')}>
          <Plus size={16} />
          New project
        </button>
      </div>
    </Modal>
  )
}
function JobStatus({ onReset }: { onReset: () => void }) {
  const s = useStudio(),
    job = s.job!
  const running = ['running', 'queued'].includes(job.state)
  const path = s.path + '/jobs/' + job.id
  const done = job.state === 'done'
  const progress = job.progress?.percent ?? 0
  const cancel = async () => {
    try {
      s.setJob(await api<Job>(path, undefined, { method: 'DELETE' }))
    } catch (e) {
      s.fail(e)
    }
  }
  return (
    <>
      <div className="modal-body job-status">
        <div className={'job-symbol' + (done ? ' success' : '')}>
          {running ? <Spinner size={29} /> : done ? <CircleCheck size={30} /> : <X size={26} />}
        </div>
        <h2>
          {done
            ? 'Export ready'
            : job.state === 'cancelled'
              ? 'Export cancelled'
              : job.state === 'error'
                ? 'Export failed'
                : job.state === 'queued'
                  ? 'Queued'
                  : job.progress?.phase === 'mix'
                    ? 'Mixing audio…'
                    : job.progress?.phase === 'measure'
                      ? 'Measuring loudness…'
                      : 'Rendering v' + job.version + '…'}
        </h2>
        <p>{job.name}</p>
        {running && (
          <>
            <div className="progress">
              <div style={{ width: progress + '%' }} />
            </div>
            <div className="row full">
              <code>{progress}%</code>
              <span className="grow" />
              <code>{job.progress?.fps ?? 0} fps</code>
            </div>
            <p>Keep editing while this version renders. Leave the local service running.</p>
          </>
        )}
        {done && !job.name.endsWith('.html') && <FileCheck name={job.name} />}
        {job.error && <div className="alert">{job.error}</div>}
      </div>
      <div className="modal-footer">
        {running ? (
          <>
            <button className="ghost" onClick={() => void cancel()}>
              Cancel export
            </button>
            <button className="primary" onClick={() => s.open(null)}>
              Continue editing
            </button>
          </>
        ) : (
          <>
            <button className="secondary" onClick={onReset}>
              New export
            </button>
            {done && (
              <a className="primary" href={path + '/download'} download={job.name}>
                <Download size={16} />
                Download
              </a>
            )}
          </>
        )}
      </div>
    </>
  )
}
type McpLink = { url: string; proposalsOnly: boolean }
function McpDialog() {
  const s = useStudio()
  const [link, setLink] = useState<McpLink>()
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const path = s.path + '/mcp'
  async function configure(proposalsOnly?: boolean) {
    setBusy(true)
    setCopied(false)
    setError('')
    try {
      setLink(await api<McpLink>(path, { proposalsOnly }))
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void configure()
  }, [path])
  async function revoke() {
    setBusy(true)
    try {
      await api(path, undefined, { method: 'DELETE' })
      s.open(null)
      s.toast('MCP URL revoked')
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }
  return (
    <Modal title="MCP connection" icon={Cable} close={() => s.open(null)} width={500}>
      <div className="modal-body">
        <p>
          Connect a trusted agent to <strong>{s.p.name}</strong> on this computer. Paste this URL into your MCP
          client using Streamable HTTP.
        </p>
        {link ? (
          <>
            <label className="field">
              Project URL
              <input readOnly spellCheck={false} value={link.url} onFocus={(e) => e.target.select()} />
            </label>
            <div className="share-block">
              <div className="row">
                <h3 className="grow">Proposals only</h3>
                <Toggle
                  label="Proposals only"
                  disabled={busy}
                  on={link.proposalsOnly}
                  onChange={(value) => void configure(value)}
                />
              </div>
              <p className="subtext">
                {link.proposalsOnly
                  ? 'The agent can inspect, render and propose edits. You decide which changes to apply in Review.'
                  : 'The agent can edit the timeline live, import media, render and control an armed recorder.'}
              </p>
              <p className="subtext">Changing access or restarting Cutline invalidates this URL.</p>
            </div>
          </>
        ) : (
          busy && <Spinner />
        )}
        {error && (
          <div className="alert" role="alert">
            {error}
          </div>
        )}
      </div>
      <div className="modal-footer">
        {link ? (
          <>
            <button className="ghost" disabled={busy} onClick={() => void revoke()}>
              Revoke URL
            </button>
            <span className="grow" />
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                void copyText(link.url)
                  .then(() => setCopied(true))
                  .catch((e) => setError(errorText(e)))
              }
            >
              {copied ? <Check size={15} /> : <Copy size={15} />}
              {copied ? 'Copied' : 'Copy URL'}
            </button>
          </>
        ) : (
          <button className="secondary" disabled={busy} onClick={() => void configure()}>
            Retry
          </button>
        )}
      </div>
    </Modal>
  )
}
function Share() {
  const s = useStudio()
  const markedFrames = new Set(
    s.p.comments.filter((c) => !c.resolved && c.frame < s.p.duration).map((c) => c.frame),
  ).size
  const [feedback, setFeedback] = useState<ReviewFile>()
  const [includeDecision, setIncludeDecision] = useState(true)
  const [importing, setImporting] = useState(false)
  const [importError, setImportError] = useState('')
  const [time, includeTime] = useState(true)
  const [copied, setCopied] = useState(false)
  const [history, setHistory] = useState(true)
  const file = useRef<HTMLInputElement>(null)
  const url = location.origin + '/edit?project=' + s.key + (time ? '&frame=' + s.player.frame : '')
  const people = Array.from(new Set([...s.p.comments.map((c) => c.author), s.author]))
  const copy = async () => {
    try {
      await copyLocalLink(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch (e) {
      s.fail(e)
    }
  }
  const review = async () => {
    if (!s.job || !['queued', 'running'].includes(s.job.state)) {
      try {
        s.setJob(await api<Job>(s.path + '/export', { revision: s.p.revision, review: true, options: {} }))
      } catch (error) {
        s.fail(error)
        return
      }
    }
    s.open('export')
  }
  async function incoming(f: File) {
    setImportError('')
    try {
      const data = ReviewFile.parse(JSON.parse(await f.text()))
      if (data.project !== s.p.id) throw new Error('This feedback belongs to a different project.')
      if (
        data.version !== s.p.version ||
        (data.versionAt && data.versionAt !== s.p.versionAt) ||
        data.fps !== s.p.fps
      )
        throw new Error('This feedback belongs to another cut. Compare the timing before transferring notes.')
      setIncludeDecision(true)
      setFeedback(data)
    } catch (e) {
      setImportError(
        e instanceof Error && e.name === 'Error' ? e.message : 'Choose a Cutline feedback JSON file.',
      )
    } finally {
      if (file.current) file.current.value = ''
    }
  }
  async function importNotes(data: ReviewFile) {
    setImporting(true)
    setImportError('')
    try {
      const p = await api<Project>(s.path + '/feedback', {
        ...data,
        decision: includeDecision ? data.decision : undefined,
      })
      s.adopt(p)
      s.open(null)
      s.show('comments')
      s.toast('Review feedback imported')
    } catch (e) {
      setImportError(errorText(e))
    } finally {
      setImporting(false)
    }
  }
  if (feedback) {
    const replies = feedback.replies?.length ?? 0
    const first = feedback.notes[0] ?? feedback.replies?.[0]
    return (
      <Modal
        title="Import feedback"
        close={importing ? undefined : () => setFeedback(undefined)}
        icon={Upload}
        width={440}
      >
        <div className="modal-body">
          <h3>
            {s.p.name} · v{s.p.version}
          </h3>
          <p className="subtext">
            {feedback.notes.length} {feedback.notes.length === 1 ? 'comment' : 'comments'} · {replies}{' '}
            {replies === 1 ? 'reply' : 'replies'}
          </p>
          {first && (
            <div style={{ overflowWrap: 'anywhere' }}>
              <strong>{first.author}</strong>
              <p className="subtext">
                {first.body.slice(0, 250)}
                {first.body.length > 250 ? '…' : ''}
              </p>
            </div>
          )}
          {feedback.decision && (
            <>
              <p className="subtext">
                This file includes a decision from {feedback.decision.author}. Reviewer names in offline files
                are not verified.
              </p>
              <label className="row">
                <input
                  type="checkbox"
                  checked={includeDecision}
                  onChange={(e) => setIncludeDecision(e.target.checked)}
                />
                Set status to {feedback.decision.status}
              </label>
            </>
          )}
          {importError && (
            <p role="alert" className="alert">
              {importError}
            </p>
          )}
        </div>
        <div className="modal-footer">
          <button
            className="secondary"
            disabled={importing}
            onClick={() => {
              setImportError('')
              setFeedback(undefined)
            }}
          >
            Cancel
          </button>
          <button
            className="primary"
            disabled={
              importing || (!feedback.notes.length && !replies && (!feedback.decision || !includeDecision))
            }
            onClick={() => void importNotes(feedback)}
          >
            Import feedback
          </button>
        </div>
      </Modal>
    )
  }
  return (
    <Modal title="Share for review" icon={Share2} close={() => s.open(null)} width={492}>
      <div className="modal-body">
        <div className="row share-meta">
          <div className="avatar-stack row">
            {people.slice(0, 5).map((name) => (
              <Avatar key={name} name={name} size={27} />
            ))}
          </div>
          <button className="small-link" onClick={() => s.open('profile')}>
            Review as {s.author}
          </button>
          <span className="grow" />
          <select
            aria-label="Review status"
            value={s.p.status}
            onChange={(e) =>
              void s.edit(
                { op: 'review.set', status: e.target.value as Project['status'] },
                'Updated approval status',
              )
            }
          >
            {statusOptions.map((status) => (
              <option key={status}>{status}</option>
            ))}
          </select>
        </div>
        <div className="share-block">
          <h3>Link on this computer</h3>
          <div className="row">
            {desktop ? (
              <span className="grow subtext">
                Opens once in a browser on this computer within 10 minutes. Keep Cutline running.
              </span>
            ) : (
              <input
                aria-label="Local review link"
                className="grow"
                value={url}
                readOnly
                onFocus={(e) => e.target.select()}
              />
            )}
            <button className="secondary" onClick={() => void copy()}>
              {copied ? <Check size={15} /> : <Copy size={15} />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <label className="row subtext">
            <input type="checkbox" checked={time} onChange={(e) => includeTime(e.target.checked)} />
            Start at {timecode(s.player.frame, s.p.fps)}
          </label>
        </div>
        <div className="share-block">
          <h3>Offline review</h3>
          <p className="subtext">
            Send a standalone HTML video with open threads. Reviewers can return drawings, replies and a
            decision in a JSON file.
          </p>
          <div className="row">
            <button className="primary grow" onClick={() => void review()}>
              <MonitorPlay size={15} />
              Create review file
            </button>
            <button className="secondary" onClick={() => file.current?.click()}>
              <Upload size={15} />
              Import notes
            </button>
          </div>
          {importError && (
            <p role="alert" className="alert">
              {importError}
            </p>
          )}
          <input
            hidden
            ref={file}
            type="file"
            accept=".json"
            onChange={(e) => {
              if (e.target.files?.[0]) void incoming(e.target.files[0])
            }}
          />
        </div>
        <div className="share-block">
          <h3>Contact sheet</h3>
          <p className="subtext">
            {markedFrames
              ? 'Includes drawings on up to 24 frames with open comments.'
              : 'Save a PNG with frames from across the timeline.'}
          </p>
          <a
            className="secondary"
            href={s.path + '/sheet?revision=' + s.p.revision}
            download={'cutline-frames-v' + s.p.version + '.png'}
          >
            <Images size={15} />
            {markedFrames ? 'Download feedback frames' : 'Download contact sheet'}
          </a>
        </div>
        <div className="share-block">
          <h3>Portable project</h3>
          <p className="subtext">Package the editable timeline, media files and feedback together.</p>
          <div className="row">
            <label className="row subtext">
              <input type="checkbox" checked={history} onChange={(e) => setHistory(e.target.checked)} />
              Include history
            </label>
            <span className="grow" />
            <a className="secondary" href={s.path + '/archive?history=' + history}>
              <Package size={15} />
              Download ZIP
            </a>
          </div>
        </div>
      </div>
    </Modal>
  )
}
const formats = {
  mp4: 'MP4 · H.264',
  webm: 'WebM · VP9',
  mov: 'MOV · ProRes 422 HQ',
  gif: 'Animated GIF',
  wav: 'WAV · 24-bit',
  mp3: 'MP3 · 192 kbps',
  png: 'PNG · Current frame',
  srt: 'SubRip captions',
  vtt: 'WebVTT captions',
} as const
function Export() {
  const s = useStudio()
  const [recent, setRecent] = useState(false)
  const [format, setFormat] = useState<keyof typeof formats>('mp4')
  const [height, setHeight] = useState(s.p.height)
  const [quality, setQuality] = useState<RenderOptions['quality']>('standard')
  const [audio, setAudio] = useState(true)
  const [loudness, normalize] = useState('')
  const [captionMode, setCaptionMode] = useState(s.player.state.captions ? 'burn' : 'off')
  const [captionTrack, setTrack] = useState('')
  const [withChapters, chapters] = useState(false)
  const [hardware, setHardware] = useState<RenderOptions['hardware']>('cpu')
  const [busy, setBusy] = useState(false)
  const selection = s.player.state.selection
  const [useRange, range] = useState(false)
  const captionTracks = s.p.tracks.filter((t) => t.clips.some((c) => c.kind === 'caption'))
  const hasCaptions = captionTracks.length > 0
  const containers = ['mp4', 'mov', 'webm'].includes(format)
  const embedCaptions = containers && captionMode === 'stream'
  const captions =
    captionMode === 'off' || embedCaptions
      ? false
      : captionTrack || !captionTracks.some((t) => !t.hidden)
        ? true
        : undefined
  const sidecar = format === 'srt' || format === 'vtt',
    still = format === 'png',
    audioOnly = format === 'wav' || format === 'mp3'
  const heightOptions = Array.from(new Set([360, 480, 720, 1080, 1440, 2160, s.p.height]))
    .filter((h) => (h * s.p.width) / s.p.height <= 8192)
    .sort((a, b) => b - a)
  const width = Math.round((height * s.p.width) / s.p.height / 2) * 2
  const start = useRange && selection ? selection.start : 0,
    end = useRange && selection ? selection.end : s.p.duration
  const query = new URLSearchParams()
  if (captionTrack) query.set('track', captionTrack)
  if (sidecar && useRange) {
    query.set('start', String(start))
    query.set('end', String(end))
  }
  if (still && captions !== undefined) query.set('captions', String(captions))
  const submit = async () => {
    setBusy(true)
    try {
      const options: RenderOptions = {
        loudness: loudness && format !== 'gif' && (audio || audioOnly) ? Number(loudness) : undefined,
        chapters: containers && withChapters,
        embedCaptions,
        captionTrack: captionTrack || undefined,
        format: format as RenderOptions['format'],
        height,
        quality,
        audio: format === 'gif' ? false : audio || audioOnly,
        captions,
        start,
        end,
        hardware: format === 'mp4' ? hardware : 'cpu',
      }
      s.setJob(await api<Job>(s.path + '/export', { revision: s.p.revision, options }))
    } catch (e) {
      s.fail(e)
    } finally {
      setBusy(false)
    }
  }
  const dismiss = () => {
    if (s.job && !['queued', 'running'].includes(s.job.state)) s.setJob(null)
    s.open(null)
  }
  return (
    <Modal
      title={recent ? 'Recent exports' : s.job?.name.endsWith('.html') ? 'Offline review' : 'Export'}
      icon={ArrowUpFromLine}
      width={456}
      close={dismiss}
    >
      {recent ? (
        <RecentExports back={() => setRecent(false)} />
      ) : s.job ? (
        <JobStatus onReset={() => s.setJob(null)} />
      ) : (
        <>
          <div className="modal-body">
            <div className="row export-name">
              <span className="folder-box">
                {sidecar ? (
                  <Captions size={19} />
                ) : audioOnly ? (
                  <AudioLines size={19} />
                ) : (
                  <Clapperboard size={19} />
                )}
              </span>
              <div className="grow">
                <h3 className="ellip">{s.p.name}</h3>
                <small className="muted">
                  v{s.p.version} · {s.p.width} × {s.p.height} · {s.p.fps} fps ·{' '}
                  {timecode(s.p.duration, s.p.fps)}
                </small>
              </div>
            </div>
            <label className="field">
              Format
              <select
                value={format}
                aria-label="Export format"
                onChange={(e) => {
                  const fmt = e.target.value as keyof typeof formats
                  setFormat(fmt)
                  if (!['mp4', 'webm', 'mov'].includes(fmt) && captionMode === 'stream') setCaptionMode('burn')
                  setHeight(fmt === 'gif' ? Math.min(480, s.p.height) : s.p.height)
                }}
              >
                {Object.entries(formats).map(([k, title]) => (
                  <option key={k} disabled={['vtt', 'srt'].includes(k) && !hasCaptions} value={k}>
                    {title}
                  </option>
                ))}
              </select>
            </label>
            {!sidecar && !still && (
              <>
                {!audioOnly && (
                  <div className="field-row">
                    <label className="field">
                      Resolution
                      <select
                        value={height}
                        aria-label="Export resolution"
                        onChange={(e) => setHeight(+e.target.value)}
                      >
                        {heightOptions.map((h) => (
                          <option key={h} value={h}>
                            {Math.round((s.p.width * h) / s.p.height / 2) * 2} × {h}
                            {h === s.p.height ? ' · Source' : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                    {['mp4', 'webm'].includes(format) && (
                      <label className="field">
                        Quality
                        <select
                          value={quality}
                          onChange={(e) => setQuality(e.target.value as RenderOptions['quality'])}
                        >
                          <option value="draft">Draft · Fast</option>
                          <option value="standard">Standard</option>
                          <option value="high">High</option>
                        </select>
                      </label>
                    )}
                  </div>
                )}
                {format === 'mp4' && (
                  <label className="field">
                    Encoder
                    <select
                      value={hardware}
                      onChange={(e) => setHardware(e.target.value as RenderOptions['hardware'])}
                    >
                      <option value="cpu">Software · x264</option>
                      <option value="nvenc">NVIDIA NVENC</option>
                      <option value="videotoolbox">Apple VideoToolbox</option>
                      <option value="qsv">Intel Quick Sync</option>
                    </select>
                  </label>
                )}
                {hardware !== 'cpu' && format === 'mp4' && (
                  <p>Hardware acceleration requires a matching FFmpeg build, driver and supported device.</p>
                )}
                {!audioOnly && format !== 'gif' && (
                  <div className="row">
                    <VolumeLabel />
                    Include audio
                    <span className="grow" />
                    <Toggle label="Include audio" on={audio} onChange={setAudio} />
                  </div>
                )}
              </>
            )}
            {selection && !still && (
              <label className="field">
                Range
                <select value={String(useRange)} onChange={(e) => range(e.target.value === 'true')}>
                  <option value="false">Entire timeline</option>
                  <option value="true">
                    Selection · {timecode(selection.start, s.p.fps)} – {timecode(selection.end, s.p.fps)}
                  </option>
                </select>
              </label>
            )}
            {!sidecar &&
              !still &&
              format !== 'gif' &&
              (audio || audioOnly) &&
              s.p.tracks.some(
                (t) =>
                  !t.muted &&
                  t.clips.some(
                    (c) =>
                      !c.muted &&
                      (c.kind === 'audio' ||
                        (c.kind === 'video' && s.p.assets.find((a) => a.id === c.assetId)?.hasAudio)),
                  ),
              ) && (
                <label className="field">
                  Loudness
                  <select aria-label="Loudness" value={loudness} onChange={(e) => normalize(e.target.value)}>
                    <option value="">Keep mix levels</option>
                    <option value="-16">Web · −16 LUFS</option>
                    <option value="-14">Social · −14 LUFS</option>
                    <option value="-23">Broadcast · −23 LUFS</option>
                  </select>
                </label>
              )}
            {!audioOnly && hasCaptions && (
              <div className="field-row">
                {!sidecar && (
                  <label className="field">
                    Captions
                    <select
                      aria-label="Caption mode"
                      value={captionMode}
                      onChange={(e) => setCaptionMode(e.target.value)}
                    >
                      <option value="off">Off</option>
                      <option value="burn">Burn into picture</option>
                      {containers && <option value="stream">Switchable subtitles</option>}
                    </select>
                  </label>
                )}
                {(sidecar || captionMode !== 'off') && captionTracks.length > 1 && (
                  <label className="field">
                    Caption track
                    <select
                      aria-label="Caption track"
                      value={captionTrack}
                      onChange={(e) => setTrack(e.target.value)}
                    >
                      <option value="">
                        {sidecar || embedCaptions || !captionTracks.some((t) => !t.hidden)
                          ? 'All tracks'
                          : 'Visible tracks'}
                      </option>
                      {captionTracks.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                          {t.hidden ? ' (hidden)' : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            )}
            {containers && !!s.p.markers.length && (
              <div className="row">
                <Flag size={16} />
                Markers as chapters
                <span className="grow" />
                <Toggle label="Markers as chapters" on={withChapters} onChange={chapters} />
              </div>
            )}
            {embedCaptions && (
              <p>
                Each selected caption track becomes a separate subtitle stream. Viewer support varies by player.
              </p>
            )}
            {still && (
              <p>Save the frame at {timecode(s.player.frame, s.p.fps)} in the full project resolution.</p>
            )}
            {sidecar && (
              <p>Cue times start at zero for the exported range. All tracks includes hidden captions.</p>
            )}
            {!still && (
              <Preflight
                key={[start, end, format, audio, captionTrack, captionMode, s.p.revision].join('-')}
                start={start}
                end={end}
                picture={!audioOnly && !sidecar}
                audio={audioOnly || (containers && audio)}
                captions={
                  sidecar
                    ? 'all'
                    : audioOnly || captionMode === 'off'
                      ? 'off'
                      : embedCaptions
                        ? 'streams'
                        : captions
                          ? 'all'
                          : 'visible'
                }
                captionTrack={captionTrack || undefined}
                requireCaptions={sidecar || (!audioOnly && captionMode !== 'off' && hasCaptions)}
              />
            )}
            {!still && !sidecar && (
              <p className="export-summary">
                {audioOnly
                  ? 'Stereo · 48 kHz'
                  : width + ' × ' + height + ' · ' + (format === 'gif' ? 15 : s.p.fps) + ' fps'}{' '}
                · {((end - start) / s.p.fps).toFixed(2)} s
              </p>
            )}
          </div>
          <div className="modal-footer">
            <button className="ghost compact" onClick={() => setRecent(true)}>
              Recent exports
            </button>
            <span className="grow" />
            <button className="ghost" onClick={dismiss}>
              Cancel
            </button>
            {still || sidecar ? (
              <a
                className="primary"
                href={
                  s.path + (still ? '/frame/' + s.player.frame : '/captions/' + format) + '?' + query.toString()
                }
              >
                <Download size={15} />
                Download {format.toUpperCase()}
              </a>
            ) : (
              <button className="primary" disabled={busy} onClick={() => void submit()}>
                {busy ? <Spinner /> : <ArrowUpFromLine size={16} />}Start export
              </button>
            )}
          </div>
        </>
      )}
    </Modal>
  )
}
function VolumeLabel() {
  return <AudioLines size={16} />
}
export const presetIcons = {
  heading: Type,
  lower: RectangleEllipsis,
  caption: Captions,
  callout: MessageSquareText,
  rectangle: Square,
  circle: Circle,
  arrow: ArrowUpRight,
  cursor: MousePointer2,
  spotlight: Focus,
  obscure: EyeOff,
  ring: CircleDot,
  gradient: Palette,
}
function Add() {
  const s = useStudio()
  return (
    <Modal title="Add to timeline" width={578} icon={Plus} close={() => s.open(null)}>
      <div className="modal-body">
        <div className="row media-actions">
          <button
            className="secondary grow"
            onClick={() => {
              s.open(null)
              s.input.current?.click()
            }}
          >
            <Upload size={16} />
            Import
          </button>
          <button
            className="secondary grow"
            onClick={() => {
              s.open(null)
              s.show('assets')
            }}
          >
            <Folder size={16} />
            Library
          </button>
          <button className="secondary grow" onClick={() => s.open('recorder')}>
            <Video size={16} />
            Record
          </button>
          <button className="secondary grow" onClick={() => s.open('narrate')}>
            <Mic size={16} />
            Voiceover
          </button>
        </div>
        <div className="row">
          <h3>Titles &amp; graphics</h3>
          <span className="grow" />
          <code>{timecode(s.player.frame, s.p.fps)}</code>
        </div>
        <div className="presets">
          {(Object.keys(presetInfo) as Preset[]).map((kind) => {
            const Icon = presetIcons[kind]
            return (
              <button key={kind} onClick={() => void s.addClip(makeClip(kind, s.p, s.player.frame))}>
                <Icon size={19} />
                <span>
                  <strong>{presetInfo[kind][0]}</strong>
                  <small>{presetInfo[kind][1]}</small>
                </span>
              </button>
            )
          })}
        </div>
      </div>
    </Modal>
  )
}
function SmallForm({ marker }: { marker: boolean }) {
  const s = useStudio()
  const existing = marker ? s.p.markers.find((m) => m.frame === s.player.frame) : undefined
  const [value, setValue] = useState(
    existing?.name ?? (marker ? 'Marker ' + (s.p.markers.length + 1) : s.author),
  )
  const [point, setPoint] = useState(!!existing?.target)
  const [x, setX] = useState(String(+((existing?.target?.x ?? 0.5) * 100).toFixed(4)))
  const [y, setY] = useState(String(+((existing?.target?.y ?? 0.5) * 100).toFixed(4)))
  const [color, setColor] = useState(existing?.color?.slice(0, 7) ?? '#f5bd5f')
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!value.trim()) return
    if (marker) {
      const target = point
        ? { x: Number(x) / 100, y: Number(y) / 100, assetId: existing?.target?.assetId }
        : existing?.target
          ? null
          : undefined
      if (existing) {
        if (
          !(await s.edit(
            { op: 'marker.set', id: existing.id, changes: { name: value.trim(), color, target } },
            'Edited marker',
          ))
        )
          return
      } else if (
        !(await s.edit(
          {
            op: 'marker.add',
            marker: { name: value.trim(), frame: s.player.frame, id: uid('mark'), color, target },
          },
          'Added marker',
        ))
      )
        return
    } else {
      s.setAuthor(value.trim())
      setProfile(value.trim())
    }
    s.open(null)
  }
  return (
    <Modal
      title={existing ? 'Edit marker' : marker ? 'Add marker' : 'Reviewer name'}
      width={384}
      icon={marker ? Flag : UserRound}
      close={() => s.open(null)}
    >
      <form className="dialog-form" onSubmit={submit}>
        <div className="modal-body">
          <label className="field">
            {marker ? 'Name at ' + timecode(s.player.frame, s.p.fps) : 'Your display name'}
            <input
              required
              value={value}
              autoFocus
              onFocus={(e) => e.target.select()}
              onChange={(e) => setValue(e.target.value)}
              maxLength={100}
            />
          </label>
          {marker && (
            <div className="row">
              Screen target
              <span className="grow" />
              <Toggle label="Screen target" on={point} onChange={setPoint} />
            </div>
          )}
          {marker && point && (
            <>
              <div className="field-row">
                <label className="field">
                  From left (%)
                  <input
                    type="number"
                    required
                    min={0}
                    max={100}
                    step="any"
                    value={x}
                    onChange={(e) => setX(e.target.value)}
                  />
                </label>
                <label className="field">
                  From top (%)
                  <input
                    type="number"
                    required
                    min={0}
                    max={100}
                    step="any"
                    value={y}
                    onChange={(e) => setY(e.target.value)}
                  />
                </label>
              </div>
              <p>Use the original screen dimensions. Choose the screen clip in Edit to create focus steps.</p>
            </>
          )}
          {marker ? (
            <label className="row">
              Color
              <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
            </label>
          ) : (
            <p>
              This name is saved on this device for future comments and edits. Existing comments keep their
              original names.
            </p>
          )}
        </div>
        <div className="modal-footer">
          {existing && (
            <>
              <button
                type="button"
                className="ghost danger"
                onClick={async () => {
                  if (await s.edit({ op: 'marker.remove', id: existing.id }, 'Removed marker')) s.open(null)
                }}
              >
                Remove
              </button>
              <span className="grow" />
            </>
          )}
          <button type="button" className="ghost" onClick={() => s.open(null)}>
            Cancel
          </button>
          <button className="primary" disabled={!value.trim()}>
            {existing ? 'Save marker' : marker ? 'Add marker' : 'Save name'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
const keys = [
  ['Play or pause', 'Space'],
  ['Step one frame', '←  →'],
  ['Step ten frames', 'Shift  ←  →'],
  ['Jump to cut', '↑  ↓'],
  ['Go to start or end', 'Home / End'],
  ['Mute playback', 'M'],
  ['Toggle captions', 'C'],
  ['Fullscreen', 'F'],
  ['Review or edit', 'E'],
  ['Leave a comment', 'N'],
  ['Recorder', 'R'],
  ['Add or edit marker', 'K'],
  ['Set range in or out', 'I / O'],
  ['Drag playback range', 'Alt + drag ruler'],
  ['Deselect or clear range', 'Esc'],
  ['Selection tool', 'V'],
  ['Blade tool', 'B'],
  ['Hand tool', 'H'],
  ['Split clip', 'S'],
  ['Toggle snapping', 'Shift S'],
  ['Zoom or fit timeline', '+  −  0'],
  ['Duplicate clip', 'Ctrl D'],
  ['Delete or ripple delete', 'Del / Shift Del'],
  ['Undo or redo', 'Ctrl Z / Ctrl Shift Z'],
  ['Import media', 'Ctrl I'],
  ['Export', 'Ctrl E'],
  ['Keyboard shortcuts', '?'],
]
function Shortcuts() {
  const s = useStudio()
  return (
    <Modal title="Keyboard shortcuts" icon={Keyboard} width={480} close={() => s.open(null)}>
      <div className="modal-body short-list">
        {keys.map(([action, key]) => (
          <div className="row" key={action}>
            <span className="grow">{action}</span>
            <kbd>{key.replaceAll('Ctrl', navigator.platform.includes('Mac') ? '⌘' : 'Ctrl')}</kbd>
          </div>
        ))}
      </div>
    </Modal>
  )
}
export default function Dialogs() {
  const s = useStudio()
  switch (s.dialog) {
    case 'new':
    case 'settings':
      return <ProjectForm creating={s.dialog === 'new'} />
    case 'projects':
      return <ProjectList />
    case 'mcp':
      return <McpDialog />
    case 'share':
      return <Share />
    case 'export':
      return <Export />
    case 'add':
      return <Add />
    case 'narrate':
    case 'transcribe':
      return <SpeechDialog narrate={s.dialog === 'narrate'} />
    case 'profile':
    case 'marker':
      return <SmallForm marker={s.dialog === 'marker'} />
    case 'shortcuts':
      return <Shortcuts />
    default:
      return null
  }
}
