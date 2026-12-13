import { useEffect, useRef, useState } from 'react'
import { Captions, Mic, Package, AudioLines } from 'lucide-react'
import { voices } from '../core/speech'
import { timecode, type Clip, type Project } from '../core/model'
import { api, desktop, errorText } from './api'
import { Modal, Spinner, Toggle } from './common'
import { useStudio } from './session'

export default function SpeechDialog({ narrate }: { narrate: boolean }) {
  const s = useStudio()
  const clips = s.p.tracks
    .flatMap((t) => t.clips)
    .filter(
      (c) => c.kind === 'audio' || (c.kind === 'video' && s.p.assets.find((a) => a.id === c.assetId)?.hasAudio),
    )
  const initial =
    clips.find((c) => c.id === s.selected) ??
    clips.find(
      (c) => c.kind === 'audio' && c.start <= s.player.frame && c.start + c.duration > s.player.frame,
    ) ??
    clips[0]
  const [clipId, setClipId] = useState(initial?.id ?? '')
  const [ready, setReady] = useState<boolean>()
  const [voice, setVoice] = useState('af_heart')
  const [speed, setSpeed] = useState(1)
  const [text, setText] = useState('')
  const [captions, setCaptions] = useState(true)
  const [position, setPosition] = useState('playhead')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const controller = useRef<AbortController | null>(null)
  const [seconds, elapsed] = useState(0)
  useEffect(() => {
    void api<{ installed: boolean }>(s.path + '/speech')
      .then((r) => setReady(r.installed))
      .catch((e) => setError(errorText(e)))
    return () => controller.current?.abort()
  }, [s.path])
  useEffect(() => {
    if (!busy) return
    const start = performance.now()
    const timer = setInterval(() => elapsed(Math.round((performance.now() - start) / 1000)), 500)
    return () => clearInterval(timer)
  }, [busy])
  async function submit() {
    if (!ready || busy) return
    setBusy(true)
    elapsed(0)
    setError('')
    controller.current = new AbortController()
    try {
      const task = narrate
        ? {
            action: 'narrate',
            data: {
              text,
              voice,
              speed,
              captions,
              position: position === 'playhead' ? s.player.frame : position === 'start' ? 0 : 'append',
            },
          }
        : { action: 'transcribe', data: { clip: clipId } }
      const result = await api<{ project: Project; clip: Clip; count?: number }>(
        s.path + '/speech',
        { ...task, revision: s.p.revision },
        { signal: controller.current.signal },
      )
      s.adopt(result.project)
      s.open(null)
      if (narrate) {
        s.select(result.clip.id, true)
        s.toast('Narration added')
      } else {
        s.show('captions')
        s.toast(result.count + ' cues added. Check product names and timing.')
      }
      s.player.seek(result.clip.start)
      if (!narrate || captions) s.player.set({ captions: true })
    } catch (e) {
      if (!controller.current.signal.aborted) setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const close = () => s.open(null)
  return (
    <Modal
      title={narrate ? 'Generate voiceover' : 'Transcribe a clip'}
      icon={narrate ? Mic : Captions}
      close={busy ? undefined : close}
      width={488}
    >
      <div className="modal-body">
        {!ready ? (
          ready === undefined ? (
            <Spinner />
          ) : (
            <div className="speech-info">
              <Package size={25} className="accent" />
              <h3>Install the local speech pack</h3>
              {desktop ? (
                <p>
                  Choose File → Show Cutline Data Folder and place the extracted speech folder beside
                  workspaces. Then reopen this window.
                </p>
              ) : (
                <>
                  <p>
                    Extract Cutline-speech.zip into the application folder so the speech folder sits beside bin.
                    Then reopen this window.
                  </p>
                  <p>
                    For a source checkout, run <code>npm run speech:build</code> once. Audio stays on this
                    machine.
                  </p>
                </>
              )}
            </div>
          )
        ) : busy ? (
          <div className="speech-info">
            <Spinner size={25} />
            <h3>
              {narrate ? 'Generating voiceover' : 'Listening for speech'} · {seconds}s
            </h3>
            <p>Working locally. Keep this window open.</p>
          </div>
        ) : narrate ? (
          <>
            <label className="field">
              Script
              <textarea
                aria-label="Narration script"
                rows={6}
                maxLength={30000}
                autoFocus
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Open your dashboard and select a project…"
              />
            </label>
            <div className="field-row">
              <label className="field">
                English voice
                <select aria-label="English voice" value={voice} onChange={(e) => setVoice(e.target.value)}>
                  {Object.entries(voices).map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                Speed
                <select value={speed} onChange={(e) => setSpeed(+e.target.value)}>
                  {[0.75, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.2, 1.4].map((x) => (
                    <option key={x} value={x}>
                      {x}×
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="field">
              Insert at
              <select
                aria-label="Voiceover position"
                value={position}
                onChange={(e) => setPosition(e.target.value)}
              >
                <option value="playhead">Playhead · {timecode(s.player.frame, s.p.fps)}</option>
                <option value="start">Start of project</option>
                <option value="append">End of content</option>
              </select>
            </label>
            <div className="row">
              <Captions size={16} />
              Add script captions
              <span className="grow" />
              <Toggle label="Add script captions" on={captions} onChange={setCaptions} />
            </div>
            <p className="subtext">
              Kokoro generates speech locally. Caption timing follows the generated sentences. Preview the
              result before sharing.
            </p>
          </>
        ) : (
          <>
            <label className="field">
              Audio source
              <select aria-label="Audio source" value={clipId} onChange={(e) => setClipId(e.target.value)}>
                {clips.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} · {timecode(c.start, s.p.fps)}
                  </option>
                ))}
              </select>
            </label>
            <p className="subtext">
              Whisper will add an English caption track for the selected clip. Existing captions are retained.
              Review product terms, names and timing before publishing.
            </p>
          </>
        )}
        {error && (
          <p role="alert" className="alert">
            {error}
          </p>
        )}
      </div>
      <div className="modal-footer">
        <button className="secondary" onClick={() => (busy ? controller.current?.abort() : close())}>
          {ready ? 'Cancel' : 'Close'}
        </button>
        {ready && !busy && (
          <button className="primary" disabled={narrate ? !text.trim() : !clipId} onClick={() => void submit()}>
            <AudioLines size={15} />
            {narrate ? 'Generate narration' : 'Add transcript'}
          </button>
        )}
      </div>
    </Modal>
  )
}
