import { useEffect, useRef, useState } from 'react'
import { AudioLines, ChevronDown, Scissors, WandSparkles } from 'lucide-react'
import { timecode, type Clip } from '../core/model'
import type { AudioReport } from '../node/analyze'
import { useStudio } from './session'
import { api, errorText } from './api'
import { Spinner } from './common'

function PauseEditor({ clip }: { clip: Clip }) {
  const s = useStudio()
  const [report, setReport] = useState<AudioReport>()
  const [threshold, setThreshold] = useState(-42)
  const [minimum, setMinimum] = useState(0.65)
  const [padding, setPadding] = useState(0.12)
  const [removed, setRemoved] = useState<Set<number>>(new Set())
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const stale = !!report && report.revision !== s.p.revision
  const selection = report?.pauses.filter((_, i) => !removed.has(i)) ?? []
  const frames = selection.reduce((sum, range) => sum + range.end - range.start, 0)
  useEffect(() => () => controller.current?.abort(), [])
  async function analyze() {
    s.player.pause()
    setBusy(true)
    setError('')
    setReport(undefined)
    controller.current = new AbortController()
    try {
      const data = await api<AudioReport>(
        s.path + '/analyze/' + clip.id,
        { threshold, minimum, padding },
        { signal: controller.current.signal },
      )
      setRemoved(new Set())
      setReport(data)
    } catch (e) {
      if (!controller.current.signal.aborted) setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  async function cut() {
    if (!report || stale || !selection.length) return
    s.player.pause()
    const result = await s.edit(
      [...selection].reverse().map(({ start, end }) => ({ op: 'timeline.splice' as const, start, end })),
      'Removed ' + selection.length + ' pauses',
      s.author,
      report.revision,
    )
    if (result) {
      s.player.set({ selection: null })
      s.player.seek(Math.max(0, selection[0].start - Math.round(s.p.fps * 0.5)))
      setReport(undefined)
      s.toast('Removed ' + (frames / s.p.fps).toFixed(2) + ' seconds across all tracks')
    }
  }
  const show = (value: number | null) => (value === null ? 'Silent' : value.toFixed(1) + ' dBFS')
  return (
    <div className="sound-tool">
      <details
        onToggle={(e) => {
          if (!e.currentTarget.open && busy) controller.current?.abort()
        }}
      >
        <summary>
          <AudioLines size={15} />
          Levels &amp; pauses
          <ChevronDown size={14} />
        </summary>
        <div className="sound-body">
          <p className="subtext">Analyze the original audio in this clip, before volume changes.</p>
          <label>
            Threshold (dBFS)
            <input
              aria-label="Silence threshold"
              type="number"
              min="-90"
              max="-5"
              value={threshold}
              onChange={(e) => {
                setThreshold(+e.target.value)
                setReport(undefined)
              }}
            />
          </label>
          <label>
            Minimum pause (s)
            <input
              aria-label="Minimum pause"
              type="number"
              min=".1"
              max="120"
              step=".05"
              value={minimum}
              onChange={(e) => {
                setMinimum(+e.target.value)
                setReport(undefined)
              }}
            />
          </label>
          <label>
            Padding per side (s)
            <input
              aria-label="Pause padding"
              type="number"
              min="0"
              max="10"
              step=".01"
              value={padding}
              onChange={(e) => {
                setPadding(+e.target.value)
                setReport(undefined)
              }}
            />
          </label>
          {busy ? (
            <button className="secondary compact" onClick={() => controller.current?.abort()}>
              <Spinner size={14} />
              Cancel analysis
            </button>
          ) : (
            <button className="secondary compact" onClick={() => void analyze()}>
              Analyze audio
            </button>
          )}
          {error && <p className="alert">{error}</p>}
          {stale ? (
            <p className="subtext">The timeline changed. Analyze again to refresh the results.</p>
          ) : (
            report && (
              <>
                <div className="level-results">
                  <span>Peak</span>
                  <strong>{show(report.peakDb)}</strong>
                  <span>Active RMS</span>
                  <strong>{show(report.activeRmsDb)}</strong>
                </div>
                {report.activeRmsDb !== null && !clip.keyframes?.volume?.length && (
                  <button
                    className="secondary compact"
                    title="Target −18 dBFS active RMS, capped at −1 dBFS peak"
                    onClick={() =>
                      void s.changeClip(clip.id, { volume: report.suggestedVolume }, 'Leveled source audio')
                    }
                  >
                    Set volume to {+(report.suggestedVolume * 100).toFixed(1)}%
                  </button>
                )}
                {!report.pauses.length ? (
                  <p className="subtext">No pauses found at this threshold.</p>
                ) : (
                  <>
                    <p className="subtext">
                      Check each proposed cut. The selected time will be removed from every track.
                    </p>
                    <div className="pause-list">
                      {report.pauses.map((range, i) => (
                        <div key={range.start} className="row">
                          <input
                            type="checkbox"
                            aria-label={'Include pause ' + (i + 1)}
                            checked={!removed.has(i)}
                            onChange={(e) => {
                              const next = new Set(removed)
                              if (e.target.checked) next.delete(i)
                              else next.add(i)
                              setRemoved(next)
                            }}
                          />
                          <button
                            title="Select pause on timeline"
                            onClick={() => {
                              s.player.pause()
                              s.player.set({ selection: range })
                              s.player.seek(range.start)
                            }}
                            className="time-tag"
                          >
                            {timecode(range.start, s.p.fps)}
                          </button>
                          <span className="grow" />
                          {((range.end - range.start) / s.p.fps).toFixed(2)}s
                        </div>
                      ))}
                    </div>
                    <button
                      className="secondary compact"
                      disabled={!frames || frames >= s.p.duration || s.saving || selection.length > 5000}
                      onClick={() => void cut()}
                    >
                      <Scissors size={14} />
                      Cut {(frames / s.p.fps).toFixed(2)}s across tracks
                    </button>
                  </>
                )}
              </>
            )
          )}
        </div>
      </details>
    </div>
  )
}
export default function AudioTools({ clip }: { clip: Clip }) {
  const s = useStudio()
  const tracks = s.p.tracks.filter(
    (t) =>
      t.id !== s.activeTrack?.id &&
      !t.muted &&
      t.clips.some(
        (c) =>
          c.kind === 'audio' || (c.kind === 'video' && s.p.assets.find((a) => a.id === c.assetId)?.hasAudio),
      ),
  )
  const [source, setSource] = useState('')
  const [amount, setAmount] = useState(30)
  const active = tracks.find((t) => t.id === source) ?? tracks.find((t) => t.kind === 'audio') ?? tracks[0]
  return (
    <>
      <PauseEditor clip={clip} />
      {active && (
        <div className="sound-tool">
          <details>
            <summary>
              <WandSparkles size={15} />
              Auto ducking
              <ChevronDown size={14} />
            </summary>
            <div className="sound-body">
              <p className="subtext">
                Lower this clip during narration. This replaces volume keyframes with an editable curve.
              </p>
              <label>
                Speech track
                <select aria-label="Speech track" value={active.id} onChange={(e) => setSource(e.target.value)}>
                  {tracks.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Reduce to (%)
                <input
                  type="number"
                  min="0"
                  max="100"
                  value={amount}
                  onChange={(e) => setAmount(+e.target.value)}
                />
              </label>
              <button
                className="secondary compact"
                onClick={() =>
                  void s.edit(
                    { op: 'audio.duck', id: clip.id, sourceTrack: active.id, level: amount / 100 },
                    'Ducked audio under ' + active.name.slice(0, 100),
                  )
                }
              >
                Apply ducking
              </button>
            </div>
          </details>
        </div>
      )}
    </>
  )
}
