import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, CircleCheck, Download, FileCheck2, FileVideo, TriangleAlert, X } from 'lucide-react'
import type { Audit, ExportFile } from '../node/audit'
import { ago, api, bytes, errorText } from './api'
import { Spinner } from './common'
import { useStudio } from './session'

export function FileCheck({ name }: { name: string }) {
  const s = useStudio()
  const controller = useRef<AbortController | null>(null)
  const [report, setReport] = useState<Audit>()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  useEffect(() => () => controller.current?.abort(), [])
  async function run() {
    const c = new AbortController()
    controller.current = c
    setBusy(true)
    setFailure('')
    try {
      setReport(
        await api<Audit>(s.path + '/exports/' + encodeURIComponent(name) + '/audit', {}, { signal: c.signal }),
      )
    } catch (e) {
      if (!c.signal.aborted) setFailure(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  if (busy)
    return (
      <button className="ghost compact" onClick={() => controller.current?.abort()}>
        <Spinner size={14} />
        Checking file…
        <X size={15} />
      </button>
    )
  if (!report)
    return (
      <div>
        {failure && <div className="alert">{failure}</div>}
        <button className="secondary compact" onClick={() => void run()}>
          <FileCheck2 size={15} />
          Check file
        </button>
      </div>
    )
  const { video, audio } = report
  return (
    <div className="file-check">
      <div className="row">
        {report.count ? <TriangleAlert className="accent" size={15} /> : <CircleCheck size={15} />}
        <strong>
          {report.count
            ? report.count + (report.count === 1 ? ' interval or issue' : ' intervals or issues') + ' to check'
            : 'File checked'}
        </strong>
        <span className="grow" />
        <span>{report.seconds.toFixed(2)} s</span>
      </div>
      {video && (
        <div className="row">
          {video.width} × {video.height} · {video.codec.toUpperCase()}
          <span className="grow" />
          {video.frames} frames
        </div>
      )}
      {audio ? (
        <div className="row">
          {audio.codec.toUpperCase()}
          <span className="grow" />
          {audio.integratedLUFS !== undefined ? audio.integratedLUFS.toFixed(1) + ' LUFS' : ''}
          {audio.truePeakDBTP !== undefined ? ' · ' + audio.truePeakDBTP.toFixed(1) + ' dBTP' : ''}
        </div>
      ) : (
        <div>No audio stream</div>
      )}
      {!!report.subtitles.length && (
        <div>
          {report.subtitles.length} subtitle {report.subtitles.length === 1 ? 'stream' : 'streams'}
        </div>
      )}
      {report.alerts.map((a, i) => (
        <div className="file-alert" key={i}>
          {a.start !== undefined ? <code>{a.start.toFixed(2)} s</code> : null}
          {a.message}
        </div>
      ))}
      {report.count > report.alerts.length && <div>Showing the first {report.alerts.length} findings.</div>}
    </div>
  )
}

export function RecentExports({ back }: { back: () => void }) {
  const s = useStudio()
  const [files, setFiles] = useState<ExportFile[]>()
  const [failure, setFailure] = useState('')
  useEffect(() => {
    const c = new AbortController()
    api<ExportFile[]>(s.path + '/exports', undefined, { signal: c.signal }).then(setFiles, (e) => {
      if (!c.signal.aborted) setFailure(errorText(e))
    })
    return () => c.abort()
  }, [s.path])
  return (
    <>
      <div className="modal-body recent-exports">
        {failure ? (
          <div className="alert">{failure}</div>
        ) : !files ? (
          <Spinner size={20} />
        ) : !files.length ? (
          <p>No exports yet. Render a video or create a review file to see it here.</p>
        ) : (
          <>
            <p>
              The last 50 files in this project's exports folder. Check a rendered file to measure audio, count
              decoded frames and find black or quiet sections.
            </p>
            {files.map((f) => (
              <div className="recent-file" key={f.name}>
                <div className="row">
                  <FileVideo size={18} />
                  <div className="grow">
                    <div className="ellip" title={f.name}>
                      {f.name}
                    </div>
                    <small className="muted">
                      {bytes(f.bytes)} · {ago(f.at)}
                    </small>
                  </div>
                  <a
                    className="icon"
                    aria-label={'Download ' + f.name}
                    download={f.name}
                    href={s.path + '/exports/' + encodeURIComponent(f.name)}
                  >
                    <Download size={16} />
                  </a>
                </div>
                {f.media && <FileCheck name={f.name} />}
              </div>
            ))}
          </>
        )}
      </div>
      <div className="modal-footer">
        <button className="secondary" onClick={back}>
          <ArrowLeft size={15} />
          Export settings
        </button>
      </div>
    </>
  )
}
