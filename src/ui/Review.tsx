import { useEffect, useRef, useState } from 'react'
import {
  ArrowDownWideNarrow,
  ArrowUp,
  AtSign,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleCheck,
  Clock3,
  Copy,
  Download,
  Images,
  Ellipsis,
  Columns2,
  FileJson2,
  MessageSquareText,
  Pencil,
  PencilLine,
  Play,
  Reply,
  RotateCcw,
  Smile,
  Sparkles,
  Terminal,
  ThumbsUp,
  Trash2,
  X,
} from 'lucide-react'
import { type Comment as Note, type Project, type Version, timecode, uid } from '../core/model'
import { BatchSchema, applyBatch, handoff, type Batch } from '../core/edits'
import { changeSummary } from '../core/changes'
import type { Proposal } from '../node/proposals'
import { api, ago, copyText, copyLocalLink, download, errorText } from './api'
import { Toggle, Avatar, Empty, IconButton, MenuItem, Pop, Spinner } from './common'
import { useStudio } from './session'
import { usePlayback, useTime } from './transport'

function CommentCard({ note: c }: { note: Note }) {
  const s = useStudio()
  const selected = s.noteId === c.id
  const [expanded, expand] = useState(false)
  const [editing, setEditing] = useState(false)
  const [replying, reply] = useState(false)
  const [value, setValue] = useState('')
  const [body, setBody] = useState(c.body)
  const text = useRef<HTMLTextAreaElement>(null)
  const card = useRef<HTMLElement>(null)
  const like = c.reactions?.includes(s.author)
  const hasReplies = c.replies.length > 0
  useEffect(() => {
    if (selected) card.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [selected])
  useEffect(() => {
    if (replying) text.current?.focus()
  }, [replying])
  const answer = async () => {
    if (!value.trim()) return
    if (
      await s.edit(
        { op: 'comment.reply', id: c.id, reply: { body: value, author: s.author } },
        'Replied to a comment',
      )
    ) {
      setValue('')
      reply(false)
      expand(true)
    }
  }
  const save = async () => {
    if (body.trim() && (await s.edit({ op: 'comment.edit', id: c.id, body }, 'Edited comment')))
      setEditing(false)
  }
  function begin() {
    s.reviewNote(c.id)
    expand(true)
    reply(true)
  }
  return (
    <article
      ref={card}
      className={'comment-card' + (selected ? ' focused' : '') + (c.resolved ? ' resolved' : '')}
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest('button,textarea,input,form,a')) s.reviewNote(c.id)
      }}
    >
      <div className="comment-head">
        <Avatar name={c.author} size={31} />
        <strong className="ellip">{c.author}</strong>
        <span className="comment-ago" title={new Date(c.createdAt).toLocaleString()}>
          {ago(c.createdAt)}
        </span>
        <span className="grow" />
        <IconButton
          label={c.resolved ? 'Reopen comment' : 'Resolve comment'}
          size={17}
          className={'tiny resolve-btn' + (c.resolved ? ' success' : '')}
          icon={CircleCheck}
          disabled={!!s.peek}
          onClick={() =>
            void s.edit(
              { op: 'comment.resolve', id: c.id, resolved: !c.resolved },
              c.resolved ? 'Reopened comment' : 'Resolved comment',
            )
          }
        />
        <Pop
          label="Comment options"
          trigger={<Ellipsis size={16} />}
          className="icon-btn tiny dim note-more"
          align="right"
        >
          {(close) => (
            <>
              <MenuItem
                icon={Reply}
                disabled={!!s.peek}
                onClick={() => {
                  begin()
                  close()
                }}
              >
                Reply
              </MenuItem>
              <MenuItem
                icon={Copy}
                onClick={() => {
                  void copyLocalLink(
                    location.origin + '/edit?project=' + s.key + '&frame=' + c.frame + '&comment=' + c.id,
                  )
                    .then(() => s.toast('Local comment link copied'))
                    .catch(s.fail)
                  close()
                }}
              >
                Copy local link
              </MenuItem>
              <MenuItem
                icon={PencilLine}
                disabled={!!s.peek}
                onClick={() => {
                  setBody(c.body)
                  setEditing(true)
                  close()
                }}
              >
                Edit comment
              </MenuItem>
              <hr />
              <MenuItem
                icon={Trash2}
                disabled={!!s.peek}
                destructive
                onClick={() => {
                  void s.edit({ op: 'comment.remove', id: c.id }, 'Removed comment')
                  close()
                }}
              >
                Delete thread
              </MenuItem>
            </>
          )}
        </Pop>
      </div>
      <div className="comment-copy">
        {editing ? (
          <div className="inline-reply">
            <textarea
              value={body}
              autoFocus
              rows={3}
              onChange={(e) => setBody(e.target.value)}
              aria-label="Edit comment"
            />
            <div className="row">
              <button className="ghost compact" onClick={() => setEditing(false)}>
                Cancel
              </button>
              <button className="primary compact" disabled={!body.trim()} onClick={() => void save()}>
                Save
              </button>
            </div>
          </div>
        ) : (
          <p>
            <button className="time-tag" title="Jump to frame" onClick={() => s.reviewNote(c.id)}>
              {timecode(c.frame, s.p.fps, true)}
              {c.end !== undefined ? '–' + timecode(c.end, s.p.fps, true) : ''}
            </button>
            {c.body}
          </p>
        )}
        <div className="comment-actions">
          {hasReplies ? (
            <button
              className="reply-link"
              onClick={() => {
                expand(!expanded)
                reply(false)
              }}
            >
              {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              {c.replies.length} {c.replies.length === 1 ? 'reply' : 'replies'}
            </button>
          ) : null}
          {!replying && (!hasReplies || expanded) && (
            <button className="reply-btn" onClick={begin} disabled={!!s.peek}>
              <Reply size={14} />
              Reply
            </button>
          )}
          <button
            aria-label={like ? 'Remove like' : 'Like comment'}
            className={'like' + (like ? ' accent' : '')}
            onClick={() =>
              void s.edit({ op: 'comment.react', id: c.id, author: s.author }, 'Reacted to comment')
            }
            disabled={!!s.peek}
          >
            <ThumbsUp size={13} fill={like ? 'currentColor' : 'none'} />
            {c.reactions?.length || ''}
          </button>
          {c.annotations?.length ? (
            <button className="annot-link" onClick={() => s.reviewNote(c.id)}>
              <Pencil size={12} />
              Drawing
            </button>
          ) : null}
          {c.version !== s.p.version && (
            <span title="Posted on an earlier version" className="v-ref">
              v{c.version}
            </span>
          )}
        </div>
        {expanded && (
          <div className="replies">
            {c.replies.map((r) => (
              <div className="reply-item" key={r.id}>
                <Avatar size={24} name={r.author} />
                <div>
                  <div className="row">
                    <strong>{r.author}</strong>
                    <span className="comment-ago">{ago(r.createdAt)}</span>
                  </div>
                  <p>{r.body}</p>
                </div>
              </div>
            ))}
          </div>
        )}
        {replying && (
          <div className="inline-reply">
            <textarea
              ref={text}
              aria-label="Reply"
              placeholder={'Reply to ' + c.author.split(' ')[0] + '…'}
              rows={2}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') reply(false)
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void answer()
                }
              }}
            />
            <div className="row">
              <button className="ghost compact" onClick={() => reply(false)}>
                Cancel
              </button>
              <button className="primary compact" disabled={!value.trim()} onClick={() => void answer()}>
                Reply
              </button>
            </div>
          </div>
        )}
      </div>
    </article>
  )
}
function Composer({ reset }: { reset: () => void }) {
  const s = useStudio()
  const [body, setBody] = useState('')
  const [range, setRange] = useState(false)
  const [attached, attach] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const now = useTime(s.player)
  const { selection } = usePlayback(s.player)
  const isRange = !!selection && range
  const frame = s.inkFrame ?? (isRange ? selection.start : (attached ?? now))
  const hasDrawing = !!s.annotations.length
  const send = async () => {
    if ((!body.trim() && !hasDrawing) || busy) return
    const id = uid('note')
    setBusy(true)
    const saved = await s.edit(
      {
        op: 'comment.add',
        comment: {
          id,
          author: s.author,
          body: body.trim() || 'See the drawing on this frame.',
          frame,
          end: isRange ? selection.end - 1 : undefined,
          annotations: hasDrawing ? s.annotations : undefined,
        },
      },
      'Added a comment',
    )
    setBusy(false)
    if (saved) {
      setBody('')
      s.clearAnnotations()
      attach(null)
      setRange(false)
      s.setNoteId(id)
      reset()
      s.player.seek(frame)
      s.composer.current?.blur()
    }
  }
  const insert = (value: string) => {
    const el = s.composer.current
    setBody(
      body.slice(0, el?.selectionStart ?? body.length) + value + body.slice(el?.selectionEnd ?? body.length),
    )
    el?.focus()
  }
  const people = [...new Set(s.p.comments.flatMap((c) => [c.author, ...c.replies.map((r) => r.author)]))]
  return (
    <div className="composer-section">
      <div className="composer">
        {hasDrawing && (
          <button className="drawing-tag" onClick={s.clearAnnotations}>
            <Pencil size={13} />
            Drawing attached
            <X size={13} />
          </button>
        )}
        <textarea
          rows={2}
          ref={s.composer}
          aria-label="Add a comment"
          placeholder="Leave a comment…"
          value={body}
          maxLength={20000}
          onFocus={() => {
            s.player.pause()
            if (!body.trim()) attach(null)
          }}
          onChange={(e) => {
            if (!body) attach(now)
            if (!e.target.value) attach(null)
            setBody(e.target.value)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void send()
            }
            if (e.key === 'Escape') e.currentTarget.blur()
          }}
        />
        <div className="composer-tools">
          <Pop
            label="Comment timestamp"
            side="top"
            className="composer-time"
            trigger={
              <>
                <Clock3 size={13} />
                {timecode(frame, s.p.fps)}
                {isRange ? ' – ' + timecode(selection.end - 1, s.p.fps, true) : ''}
              </>
            }
          >
            {(close) => (
              <>
                <MenuItem
                  icon={Clock3}
                  onClick={() => {
                    setRange(false)
                    attach(now)
                    if (hasDrawing) s.setInkFrame(now)
                    close()
                  }}
                >
                  Use current frame
                </MenuItem>
                <MenuItem
                  icon={Play}
                  onClick={() => {
                    s.player.seek(frame)
                    close()
                  }}
                >
                  Go to attached frame
                </MenuItem>
                <MenuItem
                  disabled={!selection || hasDrawing}
                  onClick={() => {
                    setRange(true)
                    close()
                  }}
                >
                  Attach playback range
                </MenuItem>
              </>
            )}
          </Pop>
          <div className="grow" />
          <IconButton
            className="tiny dim"
            icon={Pencil}
            size={15}
            label="Draw on frame"
            active={!!s.draw}
            onClick={() => {
              setRange(false)
              s.toggleDraw('pen')
            }}
          />
          <Pop
            label="Mention a reviewer"
            className="icon-btn tiny dim mention"
            trigger={<AtSign size={16} />}
            align="right"
            side="top"
          >
            {(close) => (
              <>
                {people.length === 0 && <div className="menu-caption">No other reviewers yet</div>}
                {people.map((name) => (
                  <button
                    className="menu-item"
                    key={name}
                    onClick={() => {
                      insert('@' + name + ' ')
                      close()
                    }}
                  >
                    <Avatar name={name} size={22} />
                    {name}
                  </button>
                ))}
              </>
            )}
          </Pop>
          <Pop
            label="Add emoji"
            menuClass="emojis"
            className="icon-btn tiny dim emoji"
            trigger={<Smile size={16} />}
            align="right"
            side="top"
          >
            {(close) => (
              <>
                {['👍', '🙌', '👏', '💡', '❤️', '👀', '✨', '🎬', '✅', '😊'].map((icon) => (
                  <button
                    key={icon}
                    onClick={() => {
                      insert(icon)
                      close()
                    }}
                  >
                    {icon}
                  </button>
                ))}
              </>
            )}
          </Pop>
          <IconButton
            label="Send comment (Enter)"
            className="send-comment"
            disabled={(!body.trim() && !hasDrawing) || busy}
            onClick={() => void send()}
          >
            {busy ? <Spinner /> : <ArrowUp size={18} />}
          </IconButton>
        </div>
      </div>
    </div>
  )
}
export function Comments() {
  const s = useStudio()
  const [filter, setFilter] = useState('All comments')
  const [sort, setSort] = useState('Timecode')
  let notes = s.p.comments.filter(
    (c) =>
      filter === 'All comments' ||
      (filter === 'Resolved' ? c.resolved : filter === 'Unresolved' ? !c.resolved : c.author === s.author),
  )
  notes = notes.sort((a, b) =>
    sort === 'Timecode'
      ? a.frame - b.frame
      : sort === 'Newest first'
        ? b.createdAt.localeCompare(a.createdAt)
        : a.createdAt.localeCompare(b.createdAt),
  )
  useEffect(() => {
    if (s.noteId && !notes.some((c) => c.id === s.noteId)) setFilter('All comments')
  }, [s.noteId])
  return (
    <>
      <div className="comment-filters">
        <Pop
          label="Filter comments"
          className="filter-btn"
          trigger={
            <>
              {filter}
              <ChevronDown size={13} />
            </>
          }
        >
          {(close) => (
            <>
              {['All comments', 'Unresolved', 'Resolved', 'My comments'].map((item) => (
                <MenuItem
                  key={item}
                  selected={filter === item}
                  onClick={() => {
                    setFilter(item)
                    close()
                  }}
                >
                  {item}
                </MenuItem>
              ))}
            </>
          )}
        </Pop>
        <Pop
          label="Sort comments"
          align="right"
          trigger={<ArrowDownWideNarrow size={16} />}
          className="icon-btn tiny dim"
        >
          {(close) => (
            <>
              <div className="menu-caption">Sort by</div>
              {['Timecode', 'Newest first', 'Oldest first'].map((item) => (
                <MenuItem
                  key={item}
                  selected={sort === item}
                  onClick={() => {
                    setSort(item)
                    close()
                  }}
                >
                  {item}
                </MenuItem>
              ))}
            </>
          )}
        </Pop>
      </div>
      <div className="panel-scroll comment-list">
        {notes.length ? (
          notes.map((note) => <CommentCard key={note.id} note={note} />)
        ) : (
          <Empty title="No comments here" icon={MessageSquareText}>
            Pause on a frame and leave a comment below.
          </Empty>
        )}
      </div>
      <Composer reset={() => setFilter('All comments')} />
    </>
  )
}
export function AgentPanel() {
  const s = useStudio()
  const [value, setValue] = useState('')
  const [checked, setChecked] = useState<{ batch: Batch; preview: Project; id?: string } | null>(null)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [limited, limit] = useState(false)
  const [connection, setConnection] = useState<{
    mcpServers: { cutline: { command: string; args: string[] } }
  }>()
  const [declining, decline] = useState('')
  const [message, setMessage] = useState('')
  useEffect(() => {
    void api<typeof connection>(s.path + '/agent')
      .then(setConnection)
      .catch(s.fail)
  }, [s.path])
  useEffect(() => {
    if (!s.peek && checked) setChecked(null)
  }, [s.peek])
  const changes = checked?.batch.operations.map((op) => changeSummary(s.p, checked.preview, op))
  const stale = !!checked && checked.batch.revision !== s.p.revision
  const connected = connection
    ? {
        ...connection.mcpServers.cutline,
        args: [...connection.mcpServers.cutline.args, ...(limited ? ['--proposals-only'] : [])],
      }
    : undefined
  const command = connected
    ? [connected.command, ...connected.args]
        .map((item) => (/^[a-zA-Z0-9._/-]+$/.test(item) ? item : JSON.stringify(item)))
        .join(' ')
    : ''
  const open = s.p.comments.filter((c) => !c.resolved)
  const context = () => JSON.stringify(handoff(s.p), null, 2)
  const [sampling, setSampling] = useState(false)
  const markedFrames = new Set(open.filter((c) => c.frame < s.p.duration).map((c) => c.frame)).size
  async function saveSheet() {
    setSampling(true)
    try {
      const response = await fetch(s.path + '/sheet?revision=' + s.p.revision)
      if (!response.ok) throw new Error((await response.json()).error || 'Could not generate frames.')
      download('cutline-frames-v' + s.p.version + '.png', await response.blob())
    } catch (e) {
      s.fail(e)
    } finally {
      setSampling(false)
    }
  }
  async function copy() {
    try {
      await copyText(context())
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch (e) {
      s.fail(e)
    }
  }
  const stop = () => {
    setChecked(null)
    s.peekVersion(null)
  }
  function check(batch: Batch, id?: string) {
    const preview = applyBatch(s.p, batch)
    setChecked({ batch, preview, id })
    setError('')
    s.peekVersion(preview)
    const first = batch.operations
      .map((op) => changeSummary(s.p, preview, op))
      .find((change) => change.frame !== undefined)
    if (first?.frame !== undefined) s.player.seek(first.frame)
  }
  async function reviewProposal(id: string) {
    try {
      const proposal = await api<Proposal>(s.path + '/proposals/' + id)
      check(proposal.batch, id)
    } catch (e) {
      s.fail(e)
    }
  }
  async function decide(id: string, decision: 'accept' | 'decline') {
    await s.transact(async () => {
      const p = await api<Project>(s.path + '/proposals/' + id + '/decision', {
        reviewer: s.author,
        decision,
        message,
      })
      stop()
      if (decision === 'accept') s.adopt(p)
      decline('')
      setMessage('')
      await s.syncProposals()
      s.toast(decision === 'accept' ? 'Applied proposal to v' + p.version : 'Decision saved for the agent')
    })
  }
  function preview() {
    try {
      const batch = BatchSchema.parse(JSON.parse(value))
      check(batch)
    } catch (e) {
      setError(errorText(e).slice(0, 400))
    }
  }
  async function commit() {
    if (!checked) return
    if (checked.id) {
      await decide(checked.id, 'accept')
      return
    }
    const { batch } = checked
    await s.transact(async () => {
      const p = await api<Project>(s.path + '/edit', batch)
      s.peekVersion(null)
      s.adopt(p)
      setChecked(null)
      setValue('')
      s.toast('Applied ' + batch.operations.length + (batch.operations.length === 1 ? ' edit' : ' edits'))
    })
  }
  const example = () => {
    const clip = s.p.tracks.flatMap((t) => t.clips).find((c) => c.kind === 'text')
    setValue(
      JSON.stringify(
        {
          revision: s.p.revision,
          note: 'Try a new title animation',
          author: 'Agent',
          operations: [
            clip
              ? {
                  op: 'clip.set',
                  id: clip.id,
                  changes: { enter: 'pop', fadeIn: Math.min(clip.duration, Math.round(s.p.fps * 0.7)) },
                }
              : {
                  op: 'clip.add',
                  track: s.p.tracks[0]?.id,
                  clip: {
                    id: uid('title'),
                    kind: 'text',
                    name: 'Introduction',
                    text: 'Welcome',
                    start: 0,
                    duration: Math.round(s.p.fps * 4),
                    enter: 'pop',
                    fadeIn: 15,
                  },
                },
          ],
        },
        null,
        2,
      ),
    )
  }
  return (
    <div className="panel-scroll inspector-scroll">
      {checked ? (
        <section className="section">
          <div className="row">
            <h3>Review changes</h3>
            <span className="grow" />
            <span className="tiny-badge">{checked.batch.author ?? 'Agent'}</span>
          </div>
          <strong className="proposal-name">{checked.batch.note}</strong>
          <div className="compare-switch">
            <button aria-pressed={s.peek === s.p} onClick={() => s.peekVersion(s.p)}>
              Before
            </button>
            <button
              aria-pressed={s.peek === checked.preview && !s.compare}
              onClick={() => s.peekVersion(checked.preview)}
            >
              After
            </button>
            <button aria-pressed={s.compare} onClick={() => s.peekVersion(checked.preview, true)}>
              <Columns2 size={14} />
              Split view
            </button>
          </div>
          <p className="subtext">
            {changes!.length} {changes!.length === 1 ? 'change' : 'changes'} · Select a timed change to jump to
            it.
          </p>
          <div className="changes-list">
            {changes!.map((v, i) => (
              <button key={i} disabled={v.frame === undefined} onClick={() => s.player.seek(v.frame!)}>
                <span className="grow">
                  <strong className="ellip">{v.title}</strong>
                  <span>{v.detail}</span>
                </span>
                {v.frame !== undefined && (
                  <span className="time-tag">{timecode(v.frame, s.view.fps, true)}</span>
                )}
              </button>
            ))}
          </div>
          {stale && <p className="alert">The project changed. Ask the agent to submit a new batch.</p>}
          <div className="row">
            <button onClick={stop} className="secondary">
              {checked.id ? 'Back' : 'Discard'}
            </button>
            <button className="primary grow" disabled={s.saving || stale} onClick={() => void commit()}>
              Apply edits
            </button>
          </div>
          <details>
            <summary className="small-link">See batch JSON</summary>
            <pre className="code-block">{JSON.stringify(checked.batch, null, 2)}</pre>
          </details>
        </section>
      ) : (
        <>
          {s.proposals.length > 0 && (
            <section className="section">
              <div className="row">
                <Sparkles size={16} className="accent" />
                <h3>Proposals</h3>
                <span className="grow" />
                <span className="tiny-badge">{s.proposals.length} pending</span>
              </div>
              {s.proposals.map((p) => (
                <div key={p.id} className="proposal-card">
                  <strong>{p.note}</strong>
                  <p className="subtext">
                    {p.author} · {ago(p.createdAt)} · {p.operations} {p.operations === 1 ? 'change' : 'changes'}
                  </p>
                  {s.p.revision !== p.revision && (
                    <p className="subtext">Based on an earlier revision. Request an updated proposal.</p>
                  )}
                  {declining === p.id ? (
                    <>
                      <textarea
                        rows={3}
                        aria-label="Feedback for agent"
                        value={message}
                        maxLength={5000}
                        onChange={(e) => setMessage(e.target.value)}
                        placeholder="What should change?"
                      />
                      <div className="row">
                        <button className="ghost compact" onClick={() => decline('')}>
                          Cancel
                        </button>
                        <button
                          className="secondary grow compact"
                          disabled={s.saving}
                          onClick={() => void decide(p.id, 'decline')}
                        >
                          Decline proposal
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="row">
                      <button
                        className="secondary compact"
                        onClick={() => {
                          decline(p.id)
                          setMessage('')
                        }}
                      >
                        Decline
                      </button>
                      <button
                        className="primary grow compact"
                        disabled={s.p.revision !== p.revision}
                        onClick={() => void reviewProposal(p.id)}
                      >
                        <Play size={13} />
                        Review proposal
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </section>
          )}
          <section className="section">
            <div className="row">
              <h3>Agent handoff</h3>
              <span className="grow" />
              <span className="tiny-badge">Rev {s.p.revision}</span>
            </div>
            <p className="subtext">
              Give your AI editor the timeline, clip IDs and {open.length} open{' '}
              {open.length === 1 ? 'comment' : 'comments'}. The handoff contains no media files.
            </p>
            <div className="row">
              <button className="secondary grow" onClick={() => void copy()}>
                {copied ? <Check size={15} /> : <Copy size={15} />}
                {copied ? 'Copied' : 'Copy context'}
              </button>
              <IconButton
                icon={Download}
                label="Download agent handoff"
                onClick={() => download('review-context.json', context())}
              />
            </div>
            <button className="secondary" disabled={sampling} onClick={() => void saveSheet()}>
              {sampling ? <Spinner /> : <Images size={15} />}
              {sampling
                ? 'Preparing frames…'
                : markedFrames
                  ? 'Download feedback frames'
                  : 'Download contact sheet'}
            </button>
            {markedFrames > 24 && <p className="subtext">Includes the first 24 frames with open comments.</p>}
          </section>
          <section className="section">
            <div className="row">
              <h3>Apply edit batch</h3>
              <span className="grow" />
              <button className="small-link" onClick={example}>
                Load example
              </button>
            </div>
            <textarea
              className="code-input"
              aria-label="Edit batch JSON"
              rows={7}
              spellCheck={false}
              value={value}
              placeholder="Paste Cutline batch JSON…"
              onChange={(e) => {
                setError('')
                setValue(e.target.value)
              }}
            />
            {error && (
              <div role="alert" className="alert">
                {error}
              </div>
            )}
            <button disabled={!value.trim()} onClick={preview} className="primary">
              <Play size={15} />
              Preview changes
            </button>
          </section>
          <section className="section">
            <div className="row">
              <Terminal size={16} />
              <h3>Connect an agent</h3>
            </div>
            <p className="subtext">
              Use the local MCP server to inspect frames, propose edits, render and control the armed recorder.
            </p>
            {connected && (
              <>
                <div className="row">
                  <span className="subtext">Require review · disable recording</span>
                  <span className="grow" />
                  <Toggle label="Proposals only" on={limited} onChange={limit} />
                </div>
                <button
                  className="secondary"
                  onClick={() =>
                    void copyText(JSON.stringify({ mcpServers: { cutline: connected } }, null, 2))
                      .then(() => s.toast('MCP configuration copied'))
                      .catch(s.fail)
                  }
                >
                  <Copy size={15} />
                  Copy MCP configuration
                </button>
                <details>
                  <summary className="small-link">Show command</summary>
                  <pre className="code-block">{command}</pre>
                </details>
              </>
            )}
            <a href="/api/schema" download="batch.schema.json" className="small-link">
              <FileJson2 size={15} />
              Download batch schema
            </a>
          </section>
        </>
      )}
    </div>
  )
}
export function VersionsPanel() {
  const s = useStudio()
  const [list, setList] = useState<Version[]>([])
  useEffect(() => {
    void api<Version[]>(s.path + '/versions')
      .then(setList)
      .catch(s.fail)
  }, [s.p.version])
  async function load(v: number) {
    try {
      s.peekVersion(v === s.p.version ? null : await api<Project>(s.path + '/versions/' + v))
    } catch (error) {
      s.fail(error)
    }
  }
  async function restore(v: number) {
    await s.transact(async (p) => {
      const next = await api<Project>(s.path + '/versions/' + v + '/restore', {
        author: s.author,
        revision: p.revision,
      })
      s.adopt(next)
      s.peekVersion(null)
      s.toast('Restored v' + v + ' as v' + next.version)
    })
  }
  return (
    <div className="panel-scroll history-list">
      {list.length ? (
        list.map((v) => (
          <div
            key={v.version}
            className={'version-item' + ((s.peek ?? s.p).version === v.version ? ' current' : '')}
          >
            <button className="version-button" onClick={() => void load(v.version)}>
              <span className="v-badge">v{v.version}</span>
              <div className="grow">
                <strong>{v.versionNote}</strong>
                <span className="subtext">
                  {v.versionAuthor} · {ago(v.versionAt)}
                </span>
              </div>
              {s.p.version === v.version ? (
                <span className="tiny-badge">Current</span>
              ) : (
                <ChevronRight size={14} />
              )}
            </button>
            {s.peek?.version === v.version && (
              <>
                <button className="secondary compact" onClick={() => s.peekVersion(s.peek, !s.compare)}>
                  <Columns2 size={14} />
                  {s.compare ? 'End comparison' : 'Compare with current'}
                </button>
                <div className="row">
                  <button className="secondary compact" onClick={() => s.peekVersion(null)}>
                    Back
                  </button>
                  <button onClick={() => void restore(v.version)} className="primary compact grow">
                    <RotateCcw size={13} />
                    Restore version
                  </button>
                </div>
              </>
            )}
          </div>
        ))
      ) : (
        <div className="empty">
          <Spinner />
        </div>
      )}
    </div>
  )
}
