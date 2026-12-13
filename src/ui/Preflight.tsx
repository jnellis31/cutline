import { useMemo, useState } from 'react'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  MessageSquareText,
  TriangleAlert,
} from 'lucide-react'
import { preflight, type Finding } from '../core/preflight'
import { timecode } from '../core/model'
import { useStudio } from './session'

export function Preflight({
  start,
  end,
  audio,
  picture,
  captions,
  captionTrack,
  requireCaptions,
}: NonNullable<Parameters<typeof preflight>[1]>) {
  const s = useStudio()
  const [page, setPage] = useState(0)
  const limit = 10
  const report = useMemo(
    () =>
      preflight(s.p, {
        start,
        end,
        audio,
        picture,
        captions,
        captionTrack,
        requireCaptions,
        offset: page * limit,
        limit,
      }),
    [s.p, start, end, audio, picture, captions, captionTrack, requireCaptions, page],
  )
  const { total, warnings, threads } = report.counts
  function jump(finding: Finding) {
    s.open(null)
    if (finding.comment) s.reviewNote(finding.comment)
    else {
      s.player.seek(finding.frame)
      if (finding.clip) s.select(finding.clip, true)
      else s.modeTo('edit')
    }
  }
  if (!total)
    return (
      <div className="flight-clear">
        <CircleCheck size={15} />
        No timeline issues found
      </div>
    )
  return (
    <details className="flight">
      <summary>
        {warnings ? <TriangleAlert size={16} /> : <MessageSquareText size={16} />}
        <span className="grow">
          {[
            warnings ? warnings + (warnings === 1 ? ' timeline warning' : ' timeline warnings') : '',
            threads ? threads + (threads === 1 ? ' open comment' : ' open comments') : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        <ChevronDown size={15} />
      </summary>
      <div className="flight-list">
        {report.findings.map((f, i) => (
          <button key={i} onClick={() => jump(f)}>
            <span>{timecode(f.frame, s.p.fps)}</span>
            <span className="grow">{f.message}</span>
            <ChevronRight size={14} />
          </button>
        ))}
        {total > limit && (
          <div className="row">
            <button
              className="icon"
              aria-label="Previous checks"
              disabled={!page}
              onClick={() => setPage(page - 1)}
            >
              <ChevronLeft size={15} />
            </button>
            <span>
              {page * limit + 1}–{Math.min(page * limit + limit, total)} of {total}
            </span>
            <button
              className="icon"
              aria-label="Next checks"
              disabled={!report.nextOffset}
              onClick={() => setPage(page + 1)}
            >
              <ChevronRight size={15} />
            </button>
          </div>
        )}
      </div>
    </details>
  )
}
