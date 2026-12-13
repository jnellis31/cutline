import { type CSSProperties, Suspense, lazy, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowUpFromLine,
  Check,
  ChevronDown,
  CloudCheck,
  Code2,
  Download,
  FolderOpen,
  History,
  Keyboard,
  MessageSquare,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  RefreshCw,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Upload,
  UserRound,
  X,
} from 'lucide-react'
import { Viewer } from './Viewer'
import { Timeline } from './Timeline'
import { Logo, Avatar, Pop, MenuItem, IconButton, Divider, Spinner } from './common'
import { AgentPanel, Comments, VersionsPanel } from './Review'
import { accepts, api, desktop, errorText } from './api'
import { StudioContext, useStudio, useCreateSession, type Initial, type Panel } from './session'

const EditTools = lazy(() => import('./EditTools'))
const Dialogs = lazy(() => import('./Dialogs'))
const Recorder = lazy(() => import('./Recorder'))
function ProjectMenu() {
  const s = useStudio()
  return (
    <Pop
      label="Project menu"
      className="project-name"
      trigger={
        <>
          <span className="ellip">{s.p.name}</span>
          <ChevronDown size={14} />
        </>
      }
      menuClass="project-actions"
    >
      {(close) => (
        <>
          <MenuItem
            icon={Plus}
            onClick={() => {
              s.open('new')
              close()
            }}
            hotkey="Ctrl Alt N"
          >
            New project
          </MenuItem>
          <MenuItem
            icon={FolderOpen}
            onClick={() => {
              s.open('projects')
              close()
            }}
          >
            Open project
          </MenuItem>
          <MenuItem
            icon={SlidersHorizontal}
            onClick={() => {
              s.open('settings')
              close()
            }}
          >
            Project settings
          </MenuItem>
          <hr />
          <MenuItem
            icon={Upload}
            onClick={() => {
              s.input.current?.click()
              close()
            }}
            hotkey="Ctrl I"
          >
            Import media
          </MenuItem>
          <a href={s.path + '/archive'} onClick={close}>
            <Download size={16} />
            <span>Download portable project</span>
          </a>
          <MenuItem
            icon={History}
            onClick={() => {
              s.show('versions')
              close()
            }}
          >
            Version history
          </MenuItem>
          <MenuItem
            icon={Code2}
            onClick={() => {
              s.show('agent')
              close()
            }}
          >
            Agent tools
          </MenuItem>
          <hr />
          <MenuItem
            icon={UserRound}
            onClick={() => {
              s.open('profile')
              close()
            }}
          >
            Reviewer name
          </MenuItem>
          <MenuItem
            icon={Keyboard}
            onClick={() => {
              s.open('shortcuts')
              close()
            }}
            hotkey="?"
          >
            Keyboard shortcuts
          </MenuItem>
          {desktop && (
            <>
              <hr />
              <MenuItem
                icon={RefreshCw}
                hotkey={'v' + desktop.version}
                onClick={() => {
                  close()
                  void api('/api/desktop/check-updates', {}).catch((e) => s.toast(errorText(e), true))
                }}
              >
                Check for Updates…
              </MenuItem>
            </>
          )}
        </>
      )}
    </Pop>
  )
}
function Header() {
  const s = useStudio()
  const people = [...new Set(s.p.comments.map((c) => c.author))].slice(0, 3)
  const running = s.job && ['queued', 'running'].includes(s.job.state)
  return (
    <header className="topbar">
      <div className="project-group">
        <Logo />
        <Divider />
        <ProjectMenu />
        <button
          className={'version-chip' + (s.panel === 'versions' ? ' current' : '')}
          onClick={() => s.show('versions')}
          title="Version history"
        >
          v{s.p.version}
          <ChevronDown size={12} />
        </button>
        {s.p.status !== 'In review' && (
          <button
            onClick={() => s.open('share')}
            className={'review-status' + (s.p.status === 'Approved' ? ' approved' : '')}
          >
            {s.p.status}
          </button>
        )}
        <span title={s.saving ? 'Saving changes' : 'All changes saved locally'} className="saved-icon">
          {s.saving ? <Spinner size={16} /> : <CloudCheck size={17} />}
        </span>
      </div>
      <div className="mode-switch" aria-label="Workspace">
        <button aria-label="Review" aria-pressed={s.mode === 'review'} onClick={() => s.modeTo('review')}>
          <MessageSquare size={15} />
          <span>Review</span>
        </button>
        <button aria-label="Edit" aria-pressed={s.mode === 'edit'} onClick={() => s.modeTo('edit')}>
          <SlidersHorizontal size={15} />
          <span>Edit</span>
        </button>
      </div>
      <div className="team-group">
        <button
          className="record-action"
          aria-label="Record"
          title="Open recorder (R)"
          onClick={() => s.open('recorder')}
        >
          <span className="rec-dot" />
          <span className="button-label">Record</span>
        </button>
        <Divider />
        {people.length > 0 && (
          <button className="avatar-stack" title="Reviewers and sharing" onClick={() => s.open('share')}>
            {people.map((name, i) => (
              <Avatar key={name} name={name} size={28} style={{ zIndex: 4 - i }} />
            ))}
          </button>
        )}
        <button className="secondary share-action" aria-label="Share" onClick={() => s.open('share')}>
          <Share2 size={15} />
          <span className="button-label">Share</span>
        </button>
        <button className="primary export-action" aria-label="Export" onClick={() => s.open('export')}>
          {running ? <Spinner size={16} /> : <ArrowUpFromLine size={16} />}
          <span className="button-label">{running ? (s.job?.progress?.percent ?? 0) + '%' : 'Export'}</span>
        </button>
      </div>
    </header>
  )
}
function SidePanel() {
  const s = useStudio()
  const count = s.p.comments.filter((c) => !c.resolved).length
  const select = (p: Panel) => {
    if (s.peek) s.peekVersion(null)
    s.show(p)
  }
  const tab = (panel: Panel, title: string, extra?: React.ReactNode) => (
    <button
      className={'side-tab' + (s.panel === panel ? ' selected' : '')}
      aria-pressed={s.panel === panel}
      onClick={() => select(panel)}
    >
      {panel === 'agent' && <Sparkles size={15} />}
      {title}
      {extra}
    </button>
  )
  return (
    <aside className="panel">
      <div className="panel-head">
        {s.panel === 'versions' ? (
          <>
            <IconButton
              icon={ArrowLeft}
              className="tiny"
              label="Back to comments"
              onClick={() => select('comments')}
            />
            <h2>Version history</h2>
          </>
        ) : s.mode === 'review' ? (
          <>
            {tab('comments', 'Comments', <span className="count-badge">{count}</span>)}
            {tab(
              'agent',
              'Agent',
              s.proposals.length ? <span className="count-badge ready">{s.proposals.length}</span> : null,
            )}
          </>
        ) : (
          <>
            {tab('assets', 'Media')}
            {tab('inspector', 'Inspector')}
            {tab('captions', 'Captions')}
          </>
        )}
        <div className="grow" />
        <IconButton
          icon={PanelRightClose}
          size={16}
          className="dim tiny close-panel"
          label="Hide side panel"
          onClick={() => s.setPanelOpen(false)}
        />
      </div>
      {s.panel === 'comments' ? (
        <Comments />
      ) : s.panel === 'agent' ? (
        <AgentPanel />
      ) : s.panel === 'versions' ? (
        <VersionsPanel />
      ) : (
        <Suspense
          fallback={
            <div className="empty">
              <Spinner />
            </div>
          }
        >
          <EditTools />
        </Suspense>
      )}
    </aside>
  )
}
function Shortcuts() {
  const s = useStudio()
  useEffect(() => {
    if (!desktop) return
    const menu = (event: Event) => {
      const action = (event as CustomEvent).detail
      if (s.dialog) return
      if (action === 'agent' || action === 'versions') s.show(action)
      if (['new', 'projects', 'recorder', 'export', 'shortcuts'].includes(action)) s.open(action)
    }
    window.addEventListener('cutline-menu', menu)
    return () => window.removeEventListener('cutline-menu', menu)
  }, [s])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (s.dialog || e.defaultPrevented || e.isComposing) return
      const element = e.target as HTMLElement
      if (element.closest('input,textarea,select,[contenteditable]')) return
      const k = e.key.toLowerCase(),
        mod = e.ctrlKey || e.metaKey,
        player = s.player
      if (k === 'escape') {
        if (s.draw) {
          s.toggleDraw(null)
          return
        }
        if (s.peek) {
          s.peekVersion(null)
          return
        }
        if (s.selected) {
          s.select(null)
          return
        }
        player.set({ selection: null })
        s.setTool('select')
        s.setNoteId(null)
        return
      }
      if (mod) {
        if (k === 'z') void s.travel(e.shiftKey ? 'redo' : 'undo')
        else if (k === 'y') void s.travel('redo')
        else if (k === 'd') void s.duplicate()
        else if (k === 'i') s.input.current?.click()
        else if (k === 'e') s.open('export')
        else if (k === 'n' && e.altKey) s.open('new')
        else return
        e.preventDefault()
        return
      }
      if (e.altKey) return
      if (
        k === ' ' &&
        element.closest('button') &&
        element.matches(':focus-visible') &&
        !(element as HTMLButtonElement).classList.contains('play-btn')
      )
        return
      switch (k) {
        case ' ':
          player.toggle()
          break
        case 'arrowleft':
          player.step(e.shiftKey ? -10 : -1)
          break
        case 'arrowright':
          player.step(e.shiftKey ? 10 : 1)
          break
        case 'arrowup':
          player.cut(-1)
          break
        case 'arrowdown':
          player.cut(1)
          break
        case 'home':
          player.seek(0)
          break
        case 'end':
          player.seek(s.view.duration - 1)
          break
        case 'm':
          player.set({ muted: !player.state.muted })
          break
        case 'c':
          if (s.p.tracks.some((t) => t.clips.some((c) => c.kind === 'caption')))
            player.set({ captions: !player.state.captions })
          else s.show('captions')
          break
        case 'r':
          s.open('recorder')
          break
        case 'e':
          s.modeTo(s.mode === 'edit' ? 'review' : 'edit')
          break
        case 'f':
          ;(document.querySelector('.viewer-tools>button:last-child') as HTMLElement)?.click()
          break
        case 'n':
          s.comment()
          break
        case 'k':
          s.mark()
          break
        case 'i':
          player.set({
            selection: {
              start: player.frame,
              end: Math.max(player.frame + 1, player.state.selection?.end ?? s.view.duration),
            },
          })
          break
        case 'o':
          player.set({
            selection: {
              start: Math.min(player.frame, player.state.selection?.start ?? 0),
              end: player.frame + 1,
            },
          })
          break
        case 'v':
          s.setTool('select')
          break
        case 'b':
          s.modeTo('edit')
          s.setTool('split')
          break
        case 'h':
          s.setTool('hand')
          break
        case 's':
          if (e.shiftKey) s.setSnapping(!s.snapping)
          else void s.split()
          break
        case 'delete':
        case 'backspace':
          if (s.selected) void s.remove(s.selected, e.shiftKey)
          break
        case '?':
          s.open('shortcuts')
          break
        default:
          return
      }
      e.preventDefault()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  return null
}
function Editor() {
  const s = useStudio()
  const [drag, setDrag] = useState(false)
  const dragCount = useRef(0)
  useEffect(() => {
    const id = new URLSearchParams(location.search).get('comment')
    if (id) s.reviewNote(id)
  }, [])
  return (
    <div
      className={'studio ' + s.mode + (s.panelOpen ? ' with-panel' : '') + (s.peek ? ' peeking' : '')}
      style={{ '--aspect': s.view.width / s.view.height } as CSSProperties}
      onDragEnter={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          dragCount.current++
          setDrag(true)
        }
      }}
      onDragLeave={(_e) => {
        if (drag && --dragCount.current <= 0) setDrag(false)
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault()
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDrag(false)
        dragCount.current = 0
        if (e.dataTransfer.files.length) void s.importFiles(e.dataTransfer.files)
      }}
    >
      <Header />
      <div className="workspace">
        <main className="suite">
          <Viewer />
          <Timeline />
          {!s.panelOpen && (
            <IconButton
              label="Show side panel"
              className="open-panel"
              onClick={() => s.setPanelOpen(true)}
              icon={PanelRightOpen}
            />
          )}
        </main>
        {s.panelOpen && (
          <>
            <div className="panel-blanket" onClick={() => s.setPanelOpen(false)} />
            <SidePanel />
          </>
        )}
      </div>
      <input
        hidden
        type="file"
        ref={s.input}
        aria-label="Import media files"
        multiple
        accept={accepts}
        onChange={(e) => {
          if (e.target.files) void s.importFiles(e.target.files)
        }}
      />
      {drag && (
        <div className="drop-zone">
          <Upload size={32} />
          Drop to import media
        </div>
      )}
      <Shortcuts />
      <Suspense
        fallback={
          <div className="modal-root">
            <Spinner size={27} />
          </div>
        }
      >
        {!s.dialog ? null : s.dialog === 'recorder' ? (
          <Recorder
            projectKey={s.key}
            project={s.p}
            playhead={s.player.frame}
            onClose={() => s.open(null)}
            onSaved={(project, ids) => {
              s.adopt(project)
              s.open(null)
              s.show('assets')
              const clip = project.tracks.flatMap((t) => t.clips).find((c) => ids.includes(c.assetId ?? ''))
              if (clip) {
                s.player.seek(clip.start)
                s.select(clip.id, true)
              }
              s.toast('Recording saved')
            }}
          />
        ) : (
          <Dialogs />
        )}
      </Suspense>
      {s.message && (
        <div role="status" className={'toast' + (s.message.error ? ' error' : '')}>
          {!s.message.error && <Check size={16} />}
          <span>{s.message.text}</span>
          <IconButton
            className="tiny"
            label="Dismiss message"
            icon={X}
            size={14}
            onClick={() => s.setMessage(null)}
          />
        </div>
      )}
    </div>
  )
}
export default function Workspace({ initial }: { initial: Initial }) {
  const session = useCreateSession(initial)
  return (
    <StudioContext.Provider value={session}>
      <Editor />
    </StudioContext.Provider>
  )
}
