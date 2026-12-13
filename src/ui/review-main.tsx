import { createRoot } from 'react-dom/client'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import {
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Download,
  Maximize,
  MessageSquare,
  Minimize,
  Pause,
  Pencil,
  Play,
  Reply,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import type { ReviewData, ReviewFile } from '../core/review'
import type { Annotation, Comment } from '../core/model'
import { clamp, timecode, uid } from '../core/primitives'
import { IconButton, Logo, RangeInput } from './common'
import { InkOverlay } from './InkOverlay'
import { download } from './api'
import './theme.css'
import './review.css'

const data = JSON.parse(document.getElementById('cutline-info')!.textContent!) as ReviewData
const video = document.querySelector('video')!
document.title = data.name + ' · Cutline review'
type DraftReply = { thread: string; body: string; author: string }
function ReviewCopy() {
  const display = useRef<HTMLDivElement>(null),
    screen = useRef<HTMLDivElement>(null),
    note = useRef<HTMLTextAreaElement>(null)
  const [frame, setFrame] = useState(0)
  const [author, setAuthor] = useState('')
  const [decision, decide] = useState<'Approved' | 'Changes requested' | ''>('')
  const [body, setBody] = useState('')
  const [reply, toReply] = useState<Comment | null>(null)
  const [items, update] = useState<Comment[]>([])
  const [replies, answer] = useState<DraftReply[]>([])
  const [selected, select] = useState('')
  const [playing, setPlaying] = useState(false)
  const [muted, mute] = useState(false)
  const [rate, setRate] = useState(1)
  const [full, maximize] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const [draw, drawing] = useState<Annotation['type'] | null>(null)
  const [annotations, setAnnotations] = useState<Annotation[]>([])
  const [ink, setInk] = useState('#ff7857')
  const [inkFrame, setInkFrame] = useState<number | null>(null)
  const [anchor, attach] = useState<number | null>(null)
  const comments = [...data.comments, ...items].sort((a, b) => a.frame - b.frame)
  const active = comments.find((c) => c.id === selected)
  const count = items.length + replies.length + (decision ? 1 : 0)
  const pending = !!body.trim() || !!annotations.length
  const attached = inkFrame ?? anchor ?? frame
  const pause = () => video.pause()
  const clearAnnotations = () => {
    drawing(null)
    setAnnotations([])
    setInkFrame(null)
  }
  function seek(target: number) {
    pause()
    const n = clamp(Math.round(target), 0, data.duration - 1)
    video.currentTime = (n + 0.01) / data.fps
    setFrame(n)
  }
  function jump(c: Comment) {
    seek(c.frame)
    select(c.id)
    document.getElementById('thread-' + c.id)?.scrollIntoView({ block: 'nearest' })
  }
  function toggle() {
    if (video.paused) {
      drawing(null)
      if (video.ended || frame === data.duration - 1) video.currentTime = 0
      void video
        .play()
        .catch(() =>
          setError('This browser could not play the review copy. Open the file in a current desktop browser.'),
        )
    } else pause()
  }
  function toggleDraw(next: typeof draw) {
    if (next) {
      seek(attached)
      setInkFrame(attached)
      toReply(null)
    }
    drawing(next === draw ? null : next)
  }
  useLayoutEffect(() => {
    const el = display.current!
    el.appendChild(video)
    video.hidden = false
    let focus = 0
    const update = () => setFrame(clamp(Math.floor(video.currentTime * data.fps + 0.001), 0, data.duration - 1))
    const tick = () => {
      update()
      if (!video.paused) focus = requestAnimationFrame(tick)
    }
    video.onplay = () => {
      setPlaying(true)
      cancelAnimationFrame(focus)
      tick()
    }
    video.onpause = () => {
      setPlaying(false)
      cancelAnimationFrame(focus)
      update()
    }
    video.onseeked = update
    video.ontimeupdate = update
    video.onerror = () => setError('The video could not be opened. Check that the full review file was copied.')
    const start = () => seek(data.poster ?? 0)
    if (video.readyState > 0) start()
    else video.onloadedmetadata = start
    const resized = () => maximize(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', resized)
    return () => {
      cancelAnimationFrame(focus)
      document.removeEventListener('fullscreenchange', resized)
    }
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || (e.target as HTMLElement).closest('input,textarea,select,button')) return
      if (e.code === 'Space') toggle()
      else if (e.code === 'ArrowLeft') seek(frame - (e.shiftKey ? 10 : 1))
      else if (e.code === 'ArrowRight') seek(frame + (e.shiftKey ? 10 : 1))
      else if (e.code === 'KeyN') {
        pause()
        note.current?.focus()
      } else return
      e.preventDefault()
    }
    const leave = (e: BeforeUnloadEvent) => {
      if (pending || (count && !saved)) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('beforeunload', leave)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('beforeunload', leave)
    }
  })
  const name = author.trim()
  function submit() {
    if (!name) {
      document.getElementById('author')?.focus()
      setError('Enter your name before leaving feedback.')
      return
    }
    if (!pending) return
    const text = body.trim() || 'See drawing on this frame.'
    if (reply) answer([...replies, { thread: reply.id, author: name, body: text }])
    else {
      const c: Comment = {
        id: uid('draft'),
        createdAt: new Date().toISOString(),
        resolved: false,
        frame: attached,
        version: data.version,
        replies: [],
        author: name,
        body: text,
        annotations,
      }
      update([...items, c])
      requestAnimationFrame(() => jump(c))
    }
    setError('')
    toReply(null)
    setBody('')
    clearAnnotations()
    attach(null)
    setSaved(false)
  }
  function save() {
    if (decision && !name) {
      setError('Add your name to sign the review decision.')
      return
    }
    if (pending) {
      setError('Post or clear your current draft before saving.')
      return
    }
    const payload: ReviewFile = {
      format: 'cutline-feedback-1',
      project: data.project,
      version: data.version,
      versionAt: data.versionAt,
      fps: data.fps,
      notes: items.map(({ frame, author, body, annotations }) => ({ frame, author, body, annotations })),
      replies,
      decision: decision ? { author: name, status: decision } : undefined,
    }
    download('v' + data.version + '-feedback.json', JSON.stringify(payload, null, 2))
    setError('')
    setSaved(true)
  }
  return (
    <div className="copy">
      <header>
        <Logo />
        <span className="divider" />
        <strong className="ellip">{data.name}</strong>
        <span className="copy-chip">v{data.version}</span>
        <span className="grow" />
        <button id="download" className="primary" disabled={!count} onClick={save}>
          <Download size={16} />
          Save feedback{count ? ' (' + count + ')' : ''}
        </button>
      </header>
      <main>
        <section className="screen" ref={screen}>
          <div className="theater">
            <div
              className="picture"
              style={{ '--aspect': data.width / data.height } as CSSProperties}
              onClick={toggle}
            >
              <div className="player" ref={display} />
              <InkOverlay
                {...{
                  view: data,
                  frame,
                  saved: active && active.frame === frame ? active.annotations : undefined,
                  draw,
                  toggleDraw,
                  annotations,
                  setAnnotations,
                  ink,
                  setInk,
                  inkFrame,
                  setInkFrame,
                  clearAnnotations,
                  pause,
                }}
                focus={() => note.current?.focus({ preventScroll: true })}
              />
            </div>
          </div>
          <div className="copy-scrub">
            <RangeInput label="Seek" min={0} max={data.duration - 1} value={frame} onChange={seek} />
            {comments.map((c) => (
              <button
                className="copy-pin"
                key={c.id}
                title={c.author + ' · ' + c.body}
                style={{ left: (c.frame / data.duration) * 100 + '%' }}
                onClick={() => jump(c)}
              >
                <MessageSquare size={12} fill="currentColor" />
              </button>
            ))}
          </div>
          <div className="copy-controls">
            <div className="row copy-time-nav">
              <span id="time">
                {timecode(frame, data.fps)}
                <small> / {timecode(data.duration, data.fps)}</small>
              </span>
              {data.markers.length > 0 && (
                <select
                  aria-label="Jump to chapter"
                  value=""
                  onChange={(e) => {
                    if (e.target.value) seek(Number(e.target.value))
                  }}
                >
                  <option value="">Chapters</option>
                  {[...data.markers]
                    .sort((a, b) => a.frame - b.frame)
                    .map((m) => (
                      <option key={m.id} value={m.frame}>
                        {timecode(m.frame, data.fps, true)} · {m.name}
                      </option>
                    ))}
                </select>
              )}
            </div>
            <div className="row">
              <IconButton label="Previous frame" icon={ChevronLeft} onClick={() => seek(frame - 1)} />
              <IconButton label={playing ? 'Pause' : 'Play'} className="copy-play" onClick={toggle}>
                {playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
              </IconButton>
              <IconButton label="Next frame" icon={ChevronRight} onClick={() => seek(frame + 1)} />
            </div>
            <div className="row">
              <IconButton
                label={muted ? 'Unmute' : 'Mute'}
                icon={muted ? VolumeX : Volume2}
                onClick={() => {
                  video.muted = !muted
                  mute(!muted)
                }}
              />
              <select
                aria-label="Speed"
                value={rate}
                onChange={(e) => {
                  video.playbackRate = +e.target.value
                  setRate(video.playbackRate)
                }}
              >
                {[0.5, 0.75, 1, 1.25, 1.5, 2].map((n) => (
                  <option value={n} key={n}>
                    {n}×
                  </option>
                ))}
              </select>
              {document.fullscreenEnabled && (
                <IconButton
                  icon={full ? Minimize : Maximize}
                  label="Fullscreen"
                  onClick={() => void (full ? document.exitFullscreen() : screen.current?.requestFullscreen())}
                />
              )}
            </div>
          </div>
        </section>
        <aside>
          <div className="copy-settings">
            <div className="row">
              <h2>Review</h2>
              <span className="copy-chip">{comments.length}</span>
              <span className="grow" />
              <span className="copy-local">Offline copy</span>
            </div>
            <div className="row">
              <input
                id="author"
                value={author}
                maxLength={120}
                onChange={(e) => {
                  setAuthor(e.target.value)
                  setError('')
                  if (decision) setSaved(false)
                }}
                aria-label="Your name"
                placeholder="Your name"
              />
              <select
                aria-label="Review decision"
                value={decision}
                onChange={(e) => {
                  decide(e.target.value as typeof decision)
                  setSaved(false)
                }}
              >
                <option value="">Comments only</option>
                <option value="Changes requested">Request changes</option>
                <option value="Approved">Approve version</option>
              </select>
            </div>
            <p>
              {saved
                ? 'Feedback file saved. Send it to the editor to import your review.'
                : 'Save feedback and send the JSON file to the editor. Your notes stay in this window until you save.'}
            </p>
          </div>
          <div id="list">
            {!comments.length && (
              <div className="copy-empty">
                <MessageSquare size={25} />
                <strong>No comments yet</strong>
                <p>Pause on a frame and leave feedback below.</p>
              </div>
            )}
            {comments.map((c) => {
              const mine = items.includes(c)
              return (
                <article key={c.id} id={'thread-' + c.id} className={selected === c.id ? 'highlight' : ''}>
                  <div className="row">
                    <button className="copy-time" onClick={() => jump(c)}>
                      {timecode(c.frame, data.fps)}
                    </button>
                    <strong className="ellip">{c.author}</strong>
                    {!!c.annotations?.length && <Pencil size={14} />}
                    <span className="grow" />
                    {mine ? (
                      <IconButton
                        label="Remove comment"
                        className="tiny"
                        size={14}
                        icon={Trash2}
                        onClick={() => {
                          update(items.filter((item) => item !== c))
                          setSaved(false)
                        }}
                      />
                    ) : (
                      <button
                        className="copy-reply"
                        disabled={pending}
                        onClick={() => {
                          jump(c)
                          toReply(c)
                          clearAnnotations()
                          attach(c.frame)
                          note.current?.focus()
                        }}
                      >
                        <Reply size={14} />
                        Reply
                      </button>
                    )}
                  </div>
                  <p onClick={() => jump(c)}>{c.body}</p>
                  {c.replies.map((r) => (
                    <p className="copy-answer" key={r.id}>
                      <strong>{r.author}</strong>
                      {r.body}
                    </p>
                  ))}
                  {replies
                    .filter((r) => r.thread === c.id)
                    .map((r, i) => (
                      <p className="copy-answer" key={i}>
                        <button
                          aria-label="Remove reply"
                          onClick={() => {
                            answer(replies.filter((v) => v !== r))
                            setSaved(false)
                          }}
                        >
                          <X size={13} />
                        </button>
                        <strong>{r.author}</strong>
                        {r.body}
                      </p>
                    ))}
                </article>
              )
            })}
          </div>
          <div className="copy-draft">
            {error && <p role="alert">{error}</p>}
            {reply && (
              <button
                onClick={() => {
                  toReply(null)
                  attach(null)
                }}
              >
                Replying to {reply.author}
                <X size={14} />
              </button>
            )}
            {!!annotations.length && (
              <button onClick={clearAnnotations}>
                Drawing attached
                <X size={14} />
              </button>
            )}
            <textarea
              ref={note}
              id="note"
              aria-label="Feedback"
              placeholder={reply ? 'Write a reply…' : 'Comment on this frame…'}
              value={body}
              rows={3}
              maxLength={20000}
              onFocus={pause}
              onChange={(e) => {
                if (!body && !reply) attach(frame)
                if (!e.target.value && !reply) attach(null)
                setBody(e.target.value)
                setError('')
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  submit()
                }
              }}
            />
            <div className="row">
              <button className="copy-time" onClick={() => seek(attached)}>
                <Clock3 size={13} />
                {timecode(attached, data.fps)}
              </button>
              <span className="grow" />
              <IconButton
                label="Draw on frame"
                icon={Pencil}
                active={!!draw}
                disabled={!!reply}
                onClick={() => toggleDraw('pen')}
              />
              <button className="primary compact" onClick={submit} disabled={!pending}>
                <ArrowUp size={15} />
                {reply ? 'Add reply' : 'Add comment'}
              </button>
            </div>
          </div>
        </aside>
      </main>
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<ReviewCopy />)
