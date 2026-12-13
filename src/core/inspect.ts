import { z } from 'zod'
import { type Project, frameNumber, id, invariant } from './model'
import { indexTimeline } from './animation'
import { describeProject } from './edits'

export const RangeSchema = z.strictObject({
  start: frameNumber.optional(),
  end: frameNumber.optional(),
  track: id.optional(),
  offset: z.int().nonnegative().optional(),
  limit: z.int().min(1).max(250).optional(),
})
export function inspectRange(p: Project, input: z.infer<typeof RangeSchema>) {
  const { start = 0, end = p.duration, offset = 0, limit = 50, track } = RangeSchema.parse(input)
  invariant(start < end && end <= p.duration, 'Choose a range inside the timeline.')
  if (track)
    invariant(
      p.tracks.some((t) => t.id === track),
      'Unknown track ' + track,
    )
  const layers = indexTimeline(p)
    .between(start, end)
    .filter((l) => !track || l.track.id === track)
  layers.sort((a, b) => a.clip.start - b.clip.start || b.order - a.order)
  const clips = layers.slice(offset, offset + limit).map(({ track, clip }) => {
    const { id, name, kind, assetId, start, duration, sourceStart, speed, text } = clip
    return {
      track: track.id,
      id,
      name,
      kind,
      assetId,
      start,
      duration,
      sourceStart,
      speed,
      text: text?.slice(0, 500),
    }
  })
  return {
    revision: p.revision,
    version: p.version,
    fps: p.fps,
    start,
    end,
    total: layers.length,
    offset,
    nextOffset: offset + limit < layers.length ? offset + limit : undefined,
    clips,
  }
}
export function projectOverview(p: Project) {
  const count = p.tracks.reduce((sum, t) => sum + t.clips.length, 0)
  if (count <= 250 && p.assets.length <= 200 && p.markers.length <= 200 && p.comments.length <= 25)
    return describeProject(p)
  const open = p.comments.filter((c) => !c.resolved)
  const { assets, tracks, markers, comments, ...project } = p
  return {
    ...project,
    clipCount: count,
    assetCount: assets.length,
    markerCount: markers.length,
    openCommentCount: open.length,
    tracks: tracks.map(({ clips, ...t }) => ({ ...t, clipCount: clips.length })),
    assets: assets.slice(0, 200).map(({ peaks, ...a }) => a),
    markers: markers.slice(0, 200),
    openComments: open
      .slice(0, 25)
      .map(({ id, frame, end, author, body }) => ({ id, frame, end, author, body: body.slice(0, 500) })),
    truncated: true,
    hint: 'Use inspect_range for paginated clip IDs, inspect_clip for details and read_feedback for full notes. Use full only if the whole graph fits.',
  }
}
