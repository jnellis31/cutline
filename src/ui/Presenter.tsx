import { desktop } from './api'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ChevronDown,
  Flag,
  Mic,
  MicOff,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  ScrollText,
  Square,
  X,
} from 'lucide-react'
import { IconButton } from './common'
import type { CaptureEngine } from './captureEngine'
import { errorText } from './api'

type Floating = Window & {
  documentPictureInPicture?: { requestWindow: (size: { width: number; height: number }) => Promise<Window> }
}
type Notes = { text: string; update: (text: string) => void }
type Props = Notes & { engine: CaptureEngine }

// Scroll against the recorder clock. Pausing a take freezes the script, and
// background tab timer throttling won't accumulate drift.
function Prompter({ engine, text, update }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const [speed, setSpeed] = useState(130)
  const [following, follow] = useState(true)
  const [editing, edit] = useState(!text)
  const words = text.trim().split(/\s+/).filter(Boolean).length
  const seconds = Math.round((words * 60) / speed)
  const recording = engine.state === 'recording'
  const [reset, rewind] = useState(0)
  useEffect(() => {
    const viewport = box.current
    if (!viewport || !following || editing || !recording || !words) return
    const owner = viewport.ownerDocument.defaultView!
    const start = engine.elapsed(),
      top = viewport.scrollTop
    function move() {
      if (!viewport) return
      const lines = viewport.firstElementChild!.clientHeight
      const travel = ((engine.elapsed() - start) * speed * lines) / (60 * words)
      viewport.scrollTop = top + travel
      if (viewport.scrollTop >= viewport.scrollHeight - viewport.clientHeight - 1) follow(false)
    }
    const timer = owner.setInterval(move, 45)
    return () => owner.clearInterval(timer)
  }, [engine, following, editing, words, speed, recording, reset])
  return (
    <div className="cue-card">
      <div className="row">
        <span className="cue-title">Speaker notes</span>
        <span className="grow" />
        <span className="muted">
          {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
        </span>
        <select value={speed} aria-label="Reading speed" onChange={(e) => setSpeed(Number(e.target.value))}>
          {[80, 100, 115, 130, 145, 160, 180, 200].map((v) => (
            <option key={v} value={v}>
              {v} wpm
            </option>
          ))}
        </select>
      </div>
      {editing ? (
        <textarea
          rows={5}
          value={text}
          placeholder="Paste a script to read as you record…"
          maxLength={100000}
          aria-label="Presenter script"
          onChange={(e) => update(e.target.value)}
        />
      ) : (
        <div
          ref={box}
          className="cue-text"
          aria-label="Script preview"
          tabIndex={0}
          onWheel={() => follow(false)}
          onTouchStart={() => follow(false)}
          onKeyDown={() => follow(false)}
        >
          <div>{text}</div>
        </div>
      )}
      <div className="row">
        {!editing && (
          <>
            <button className="ghost compact" onClick={() => follow(!following)}>
              {following ? <Pause size={14} /> : <Play size={14} />}
              {following ? 'Hold script' : 'Auto scroll'}
            </button>
            <IconButton
              label="Restart script"
              icon={RotateCcw}
              size={14}
              onClick={() => {
                if (box.current) box.current.scrollTop = 0
                rewind((v) => v + 1)
                follow(true)
              }}
            />
          </>
        )}
        <span className="grow" />
        {editing && (
          <span className="muted">
            {words} {words === 1 ? 'word' : 'words'}
          </span>
        )}
        <button className="secondary compact" disabled={editing && !words} onClick={() => edit(!editing)}>
          {editing ? 'Use script' : 'Edit script'}
        </button>
      </div>
    </div>
  )
}

function MicToggle({ engine }: { engine: CaptureEngine }) {
  const track = engine.streams.microphone?.getAudioTracks()[0]
  if (!track) return null
  return (
    <IconButton
      label={track.enabled ? 'Mute microphone' : 'Unmute microphone'}
      active={!track.enabled}
      icon={track.enabled ? Mic : MicOff}
      onClick={() => {
        track.enabled = !track.enabled
        engine.changed()
      }}
    />
  )
}

function MiniClock({ engine }: { engine: CaptureEngine }) {
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const el = ref.current!,
      owner = el.ownerDocument.defaultView!
    function time() {
      const seconds = engine.elapsed()
      el.textContent =
        engine.state === 'armed'
          ? 'Ready'
          : engine.state === 'countdown'
            ? 'Starting in ' + engine.remaining
            : engine.state === 'saving'
              ? 'Saving…'
              : Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0')
    }
    time()
    const handle = owner.setInterval(time, 300)
    return () => owner.clearInterval(handle)
  }, [engine, engine.state, engine.remaining])
  return (
    <span className="mini-clock">
      <span className={'capture-light ' + engine.state} />
      <span ref={ref} />
    </span>
  )
}

export default function Presenter(props: Props) {
  const { engine } = props
  const [notes, setNotes] = useState(false)
  const [external, setExternal] = useState<Window>()
  const [failure, setFailure] = useState('')
  const activeWindow = useRef<Window | undefined>(undefined)
  const mounted = useRef(true)
  const state = engine.state
  const paused = state === 'paused'
  const ready = paused || state === 'recording'
  const screen = engine.streams.screen?.getVideoTracks()[0].getSettings().displaySurface
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      activeWindow.current?.close()
    }
  }, [])
  const float = async () => {
    if (external) {
      external.close()
      return
    }
    setFailure('')
    try {
      const host = (window as Floating).documentPictureInPicture
      const height = notes ? 375 : 125
      const child = host
        ? await host.requestWindow({ width: 440, height })
        : window.open('', '_blank', 'popup,width=440,height=' + height)
      if (!child) throw new Error('Allow the recorder to open a small window, or use the controls here.')
      if (!mounted.current) {
        child.close()
        return
      }
      if (!host) child.opener = null
      activeWindow.current = child
      child.document.title = 'Cutline • Recording controls'
      for (const node of document.querySelectorAll('style,link[rel="stylesheet"]')) {
        const copy = node.cloneNode(true) as HTMLElement
        if (node instanceof HTMLLinkElement) copy.setAttribute('href', node.href)
        child.document.head.appendChild(copy)
      }
      child.document.body.className = 'presenter-body'
      child.addEventListener(
        'pagehide',
        () => {
          if (activeWindow.current !== child) return
          activeWindow.current = undefined
          if (mounted.current) setExternal(undefined)
        },
        { once: true },
      )
      setExternal(child)
    } catch (e) {
      setFailure(errorText(e))
    }
  }
  const controls = ['armed', 'countdown', 'recording', 'paused'].includes(state)
  return (
    <>
      <div className="presenter-row">
        <button
          className={'ghost compact' + (notes ? ' enabled' : '')}
          aria-expanded={notes}
          onClick={() => setNotes(!notes)}
        >
          <ScrollText size={15} />
          Speaker notes
          <ChevronDown size={13} />
        </button>
        <span className="grow" />
        {controls && (
          <>
            <MicToggle engine={engine} />
            {!desktop && (
              <button className="secondary compact" onClick={() => void float()}>
                <PictureInPicture2 size={15} />
                {external ? 'Bring back' : 'Pop out'}
              </button>
            )}
          </>
        )}
      </div>
      {(notes || external) && screen === 'monitor' && (
        <p className="rec-alert">
          An entire display can include the script and controls. Share a tab or move these to a different
          display.
        </p>
      )}
      {failure && <p className="rec-alert">{failure}</p>}
      {notes && !external && <Prompter {...props} />}
      {external &&
        createPortal(
          <div className="mini-panel">
            <div className="row mini-actions">
              <MiniClock engine={engine} />
              <span className="grow" />
              <IconButton
                label={notes ? 'Hide notes' : 'Show notes'}
                icon={ScrollText}
                active={notes}
                onClick={() => setNotes(!notes)}
              />
              <MicToggle engine={engine} />
              {state === 'armed' && (
                <button className="primary compact" onClick={() => void engine.run('start')}>
                  <Play size={14} />
                  Start
                </button>
              )}
              {ready && (
                <>
                  <IconButton label="Mark step" icon={Flag} onClick={() => engine.mark()} />
                  <IconButton
                    label={paused ? 'Resume' : 'Pause'}
                    icon={paused ? Play : Pause}
                    onClick={() => void engine.run(paused ? 'resume' : 'pause')}
                  />
                  <button className="primary compact" onClick={() => void engine.run('stop')}>
                    <Square size={13} fill="currentColor" />
                    Stop
                  </button>
                </>
              )}
              <IconButton label="Return controls" icon={X} size={15} onClick={() => external.close()} />
            </div>
            {notes && <Prompter {...props} />}
            {!notes && (
              <small className="muted">
                Cutline Recorder · {paused ? 'Paused' : engine.marks.length + ' marked steps'}
              </small>
            )}
          </div>,
          external.document.body,
        )}
    </>
  )
}
