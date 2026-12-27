import {
  startTransition,
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { type Project, type Clip, type Annotation, findClip, uid } from '../core/model'
import type { Batch, Operation } from '../core/edits'
import {
  api,
  ApiError,
  base,
  errorText,
  frameFromUrl,
  preferredTrack,
  profile,
  trackNames,
  fromAsset,
} from './api'
import { Transport } from './transport'
import type { ProposalSummary } from '../node/proposals'
import type { McpActivity } from '../node/mcp'
import type { Job } from '../node/jobs'

export type Mode = 'review' | 'edit'
export type Panel = 'comments' | 'proposals' | 'assets' | 'inspector' | 'captions' | 'versions'
export type Dialog =
  | 'narrate'
  | 'transcribe'
  | 'new'
  | 'projects'
  | 'settings'
  | 'share'
  | 'export'
  | 'shortcuts'
  | 'recorder'
  | 'history'
  | 'profile'
  | 'add'
  | 'mcp'
  | 'marker'
  | null
export type Tool = 'select' | 'split' | 'hand'
export type Draw = Annotation['type'] | null
type Message = { text: string; error?: boolean }
export type Initial = { key: string; p: Project }
export function useCreateSession({ key, p: initial }: Initial) {
  const [p, setProject] = useState(initial)
  const current = useRef(initial)
  const [proposals, setProposals] = useState<ProposalSummary[]>([])
  const [activity, setActivity] = useState<McpActivity>()
  const [follow, setFollow] = useState(true)
  const pendingFocus = useRef<McpActivity | undefined>(undefined)
  const [peek, setPeek] = useState<Project | null>(null)
  const [compare, setCompare] = useState(false)
  const [draft, setDraft] = useState<{ id: string; changes: Partial<Clip> } | null>(null)
  const [panel, setPanel] = useState<Panel>('comments')
  const [panelOpen, setPanelOpen] = useState(
    () => window.innerWidth > 780 || matchMedia('(orientation:portrait) and (min-height:640px)').matches,
  )
  const [mode, setMode] = useState<Mode>('review')
  const [tool, setTool] = useState<Tool>('select')
  const [dialog, setDialog] = useState<Dialog>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [noteId, setNoteId] = useState<string | null>(null)
  const [message, setMessage] = useState<Message | null>(null)
  const [author, setAuthor] = useState(profile)
  const [draw, setDraw] = useState<Draw>(null)
  const [ink, setInk] = useState('#ff7857')
  const [annotations, setAnnotations] = useState<Annotation[]>([])
  const [inkFrame, setInkFrame] = useState<number | null>(null)
  const [snapping, setSnapping] = useState(true)
  const [saving, setSaving] = useState(false)
  const [importing, setImporting] = useState('')
  const [job, setJob] = useState<Job | null>(null)
  const [timelineOpen, setTimelineOpen] = useState(true)
  const [timelineHeight, setTimelineHeight] = useState<number | null>(null)
  // The server already keeps an immutable snapshot of every cut. Never retain
  // large clip graphs or waveform arrays just to support undo.
  const undo = useRef<number[]>([]),
    redo = useRef<number[]>([])
  const input = useRef<HTMLInputElement>(null),
    composer = useRef<HTMLTextAreaElement>(null)
  const [queue] = useState(() => ({ pending: 0, promise: Promise.resolve() as Promise<unknown> }))
  const staged = peek ?? p
  const view = useMemo(() => {
    if (!draft) return staged
    return {
      ...staged,
      tracks: staged.tracks.map((t) => ({
        ...t,
        clips: t.clips.map((c) => (c.id === draft.id ? { ...c, ...draft.changes } : c)),
      })),
    }
  }, [staged, draft])
  const [player] = useState(() => new Transport(key, initial, frameFromUrl(initial)))
  const path = base(key)
  const found = selected ? findClip(view, selected) : undefined
  const active = found?.clip
  const activeTrack = found?.track
  const toast = (text: string, error = false) => setMessage({ text, error })
  const fail = (error: unknown) => toast(errorText(error), true)
  const show = (tab: Panel) => {
    if (peek && panel !== tab) {
      player.pause()
      setPeek(null)
    }
    const isEdit = ['assets', 'inspector', 'captions'].includes(tab)
    setMode(isEdit ? 'edit' : 'review')
    setPanel(tab)
    setPanelOpen(true)
    if (!isEdit) {
      setSelected(null)
      setTool('select')
    } else {
      setDraw(null)
      setNoteId(null)
    }
  }
  const modeTo = (next: Mode) => show(next === 'review' ? 'comments' : selected ? 'inspector' : 'assets')
  const select = (id: string | null, inspect = false) => {
    setSelected(id)
    setNoteId(null)
    if (id && inspect) show('inspector')
  }
  const comment = (id?: string) => {
    player.pause()
    show('comments')
    setNoteId(id ?? null)
    if (!id) setTimeout(() => composer.current?.focus(), 30)
  }
  const open = (d: Dialog) => {
    if (d) player.pause()
    if (d) startTransition(() => setDialog(d))
    else setDialog(null)
  }
  useLayoutEffect(() => player.change(view), [player, view])
  useEffect(() => {
    if (!message) return
    const timer = setTimeout(() => setMessage(null), message.error ? 6500 : 3000)
    return () => clearTimeout(timer)
  }, [message])
  useEffect(() => {
    document.title = p.name + ' • Cutline'
  }, [p.name])
  useEffect(() => {
    if (!job || !['queued', 'running'].includes(job.state)) return
    const timer = setTimeout(async () => {
      try {
        const next = await api<Job>(path + '/jobs/' + job.id)
        setJob(next)
        if (next.state === 'done') toast('Export ready')
        if (next.error) fail(next.error)
      } catch (e) {
        fail(e)
        setJob(null)
      }
    }, 500)
    return () => clearTimeout(timer)
  }, [job, path])
  function adopt(next: Project, history: 'normal' | 'skip' | 'reset' = 'normal') {
    const before = current.current
    if (next.version !== before.version && history === 'normal') {
      undo.current = [...undo.current.slice(-39), before.version]
      redo.current = []
    }
    if (history === 'reset') {
      undo.current = []
      redo.current = []
    }
    current.current = next
    setProject(next)
    setDraft(null)
    if (selected && !findClip(next, selected)) setSelected(null)
  }
  const refresh = async (silent = false) => {
    const next = await api<Project>(path)
    if (next.revision > current.current.revision) {
      adopt(next, 'reset')
      if (!silent) toast('Project updated externally · v' + next.version)
    }
    return next
  }
  const syncProposals = async () => setProposals(await api<ProposalSummary[]>(path + '/proposals'))
  useEffect(() => {
    const events = new EventSource(path + '/events')
    events.addEventListener('proposals', () => void syncProposals().catch(fail))
    const sync = (revision: number, silent = false) => {
      if (revision <= current.current.revision) return
      queue.promise = queue.promise
        .then(async () => {
          if (revision > current.current.revision) await refresh(silent)
        })
        .catch(fail)
    }
    events.onmessage = (e) => sync(JSON.parse(e.data).revision)
    events.addEventListener('mcp', (e) => {
      const event: McpActivity = JSON.parse(e.data)
      if (event.frame !== undefined) pendingFocus.current = event
      setActivity(event)
      if (event.revision !== undefined) sync(event.revision, true)
      if (event.proposals) void syncProposals().catch(fail)
    })
    return () => events.close()
  }, [path])
  useEffect(() => {
    if (!activity) return
    const timer = setTimeout(() => setActivity(undefined), 6000)
    return () => clearTimeout(timer)
  }, [activity])
  useEffect(() => {
    if (panel === 'proposals' && !proposals.length) show('comments')
  }, [panel, proposals])
  // Another tool may start before the committed cut has finished loading.
  useLayoutEffect(() => {
    const target = pendingFocus.current
    if (!target || (target.revision ?? 0) > p.revision) return
    pendingFocus.current = undefined
    if (!follow || dialog || peek || draw || draft || player.state.playing) return
    if (target.revision !== undefined && target.revision < p.revision) return
    if (target.frame !== undefined) player.seek(target.frame)
  }, [activity, p.revision, player, follow, dialog, peek, draw, draft])
  async function transact<T>(fn: (p: Project) => Promise<T>): Promise<T | undefined> {
    queue.pending++
    setSaving(true)
    const work = queue.promise.then(() => fn(current.current))
    queue.promise = work.catch(() => {})
    try {
      return await work
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) await refresh().catch(() => {})
      setDraft(null)
      fail(error)
    } finally {
      if (--queue.pending === 0) setSaving(false)
    }
  }
  const edit = async (operations: Operation | Operation[], note: string, by = author, revision?: number) => {
    if (peek) {
      toast('Return to the current version to edit', true)
      return
    }
    return transact(async (p) => {
      const batch: Batch = {
        operations: Array.isArray(operations) ? operations : [operations],
        note,
        author: by,
        revision: revision ?? p.revision,
      }
      const next = await api<Project>(path + '/edit', batch)
      adopt(next)
      return next
    })
  }
  const travel = async (direction: 'undo' | 'redo') => {
    if (peek) return
    const from = direction === 'undo' ? undo : redo,
      to = direction === 'undo' ? redo : undo
    await transact(async (p) => {
      const saved = from.current.at(-1)
      if (!saved) return
      const next = await api<Project>(path + '/versions/' + saved + '/restore', {
        revision: p.revision,
        author,
        history: direction,
      })
      to.current.push(p.version)
      from.current.pop()
      adopt(next, 'skip')
    })
  }
  const rippleRange = async (insert = false) => {
    const range = player.state.selection
    if (!range) return
    const { start, end } = range
    player.pause()
    if (
      await edit(
        { op: 'timeline.splice', start, end: insert ? start : end, insert: insert ? end - start : 0 },
        insert ? 'Inserted gap' : 'Ripple cut across tracks',
      )
    ) {
      player.set({ selection: null })
      player.seek(start)
      select(null)
    }
  }
  const changeClip = (id: string, changes: Partial<Clip>, note = 'Updated clip') =>
    edit({ op: 'clip.set', id, changes }, note)
  function preview(id: string, changes: Partial<Clip>) {
    setDraft({ id, changes })
  }
  const duplicate = async (id = selected) => {
    const data = id && findClip(p, id)
    if (!data) return
    const key = uid('clip')
    const next = await edit(
      { op: 'clip.duplicate', id: data.clip.id, newId: key, start: data.clip.start + data.clip.duration },
      'Duplicated clip',
    )
    if (next) {
      select(key, mode === 'edit')
      player.seek(data.clip.start + data.clip.duration)
    }
  }
  const remove = async (id = selected, ripple = false) => {
    if (id && (await edit({ op: 'clip.remove', id, ripple }, ripple ? 'Ripple deleted clip' : 'Deleted clip')))
      select(null)
  }
  const split = async (id = selected, frame = player.frame) => {
    const hit = id
      ? findClip(p, id)?.clip
      : p.tracks
          .filter((t) => !t.hidden && !t.locked)
          .flatMap((t) => t.clips)
          .find((c) => c.start < frame && c.start + c.duration > frame && c.kind === 'video')
    if (!hit || hit.start >= frame || frame >= hit.start + hit.duration) {
      toast('Choose a clip with the playhead inside it')
      return
    }
    const rightId = uid('clip')
    if (await edit({ op: 'clip.split', id: hit.id, frame, rightId }, 'Split ' + hit.name.slice(0, 120)))
      select(rightId, mode === 'edit')
  }
  async function addClip(c: Clip, trackId?: string) {
    player.pause()
    const kind = preferredTrack(c)
    const chosen = trackId
      ? p.tracks.find((t) => t.id === trackId)
      : p.tracks.find(
          (t) =>
            t.kind === kind &&
            !t.locked &&
            !t.hidden &&
            !t.clips.some((x) => x.start < c.start + c.duration && x.start + x.duration > c.start),
        )
    const ops: Operation[] = []
    if (chosen) ops.push({ op: 'clip.add', clip: c, track: chosen.id })
    else {
      const idx =
        kind === 'video'
          ? p.tracks.findIndex((t) => t.kind === 'video')
          : kind === 'audio'
            ? p.tracks.length
            : 0
      ops.push({
        op: 'track.add',
        index: Math.max(0, idx),
        track: { id: uid('track'), kind, name: trackNames[kind], clips: [c] },
      })
    }
    if (!p.tracks.some((t) => t.clips.length) && c.start === 0 && ['audio', 'video'].includes(c.kind))
      ops.push({ op: 'project.set', changes: { duration: c.duration } })
    const next = await edit(ops, 'Added ' + c.name.slice(0, 120))
    if (next) {
      setDialog(null)
      select(c.id, true)
      player.seek(c.start + Math.min(c.duration - 1, c.fadeIn ?? 0))
    }
  }
  async function addAsset(id: string, frame = player.frame, trackId?: string) {
    const asset = p.assets.find((a) => a.id === id)
    if (asset) await addClip(fromAsset(asset, frame, p), trackId)
  }
  async function importFiles(files: FileList | File[]) {
    if (!files.length || peek) return
    player.pause()
    show('assets')
    const items = Array.from(files)
    await transact(async () => {
      for (const file of items) {
        setImporting(file.name)
        const data = await api<{ project: Project; assetId?: string }>(
          path + '/import?name=' + encodeURIComponent(file.name),
          file,
        )
        adopt(data.project)
        if (/\.(srt|vtt)$/i.test(file.name)) show('captions')
        if (/\.take\.zip$/i.test(file.name)) {
          const clip = data.project.tracks
            .flatMap((t) => t.clips)
            .find((c) => c.assetId === data.project.assets.at(-1)?.id)
          if (clip) player.seek(clip.start)
        }
      }
      toast('Imported ' + (items.length === 1 ? items[0].name : items.length + ' files'))
    })
    setImporting('')
    if (input.current) input.current.value = ''
  }
  function mark() {
    if (peek) return
    player.pause()
    open('marker')
  }
  function clearAnnotations() {
    setAnnotations([])
    setDraw(null)
    setInkFrame(null)
  }
  const reviewNote = (id: string) => {
    const c = p.comments.find((n) => n.id === id)
    if (c) {
      player.pause()
      player.seek(c.frame)
      comment(c.id)
    }
  }
  const toggleDraw = (type: Draw) => {
    if (type) {
      comment()
      setInkFrame(inkFrame ?? player.frame)
      if (inkFrame !== null) player.seek(inkFrame)
    }
    setDraw(draw === type ? null : type)
  }
  const peekVersion = (v: Project | null, split = false) => {
    setCompare(!!v && split)
    player.pause()
    setPeek(v)
    setSelected(null)
    setDraft(null)
    if (v) player.seek(Math.min(v.duration - 1, player.frame))
  }
  return {
    p,
    view,
    key,
    path,
    player,
    proposals,
    syncProposals,
    activity,
    follow,
    setFollow,
    mode,
    panel,
    panelOpen,
    setPanelOpen,
    modeTo,
    show,
    dialog,
    open,
    selected,
    select,
    active,
    activeTrack,
    noteId,
    setNoteId,
    comment,
    reviewNote,
    composer,
    edit,
    toast,
    fail,
    message,
    setMessage,
    saving,
    changeClip,
    preview,
    draft,
    setDraft,
    addClip,
    addAsset,
    adopt,
    refresh,
    transact,
    travel,
    canUndo: !!undo.current.length,
    canRedo: !!redo.current.length,
    duplicate,
    remove,
    rippleRange,
    split,
    mark,
    importFiles,
    importing,
    input,
    tool,
    setTool,
    snapping,
    setSnapping,
    author,
    setAuthor,
    job,
    setJob,
    peek,
    compare,
    peekVersion,
    draw,
    toggleDraw,
    annotations,
    setAnnotations,
    clearAnnotations,
    ink,
    setInk,
    inkFrame,
    setInkFrame,
    timelineOpen,
    setTimelineOpen,
    timelineHeight,
    setTimelineHeight,
  }
}
export type Studio = ReturnType<typeof useCreateSession>
export const StudioContext = createContext<Studio | null>(null)
export function useStudio() {
  const studio = useContext(StudioContext)
  if (!studio) throw new Error('Open a project first.')
  return studio
}
