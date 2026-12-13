import type { Operation } from './edits'
import { findClip, type Project } from './model'

// Describe a batch with the names a reviewer sees in the editor. Removed
// objects can only be resolved against the original timeline.
export function changeSummary(
  before: Project,
  after: Project,
  op: Operation,
): { title: string; detail: string; frame?: number } {
  const verb = op.op.split('.')[1]
  const label = (value: string) =>
    value[0].toUpperCase() +
    value
      .slice(1)
      .replace(/([A-Z])/g, ' $1')
      .toLowerCase()
  const props = (o: object) => Object.keys(o).map(label).join(', ')
  switch (op.op) {
    case 'walkthrough.fromMarkers': {
      const clip = findClip(after, op.clip)?.clip
      const first = after.markers
        .filter(
          (m) =>
            m.target &&
            (!op.markers || op.markers.includes(m.id)) &&
            clip &&
            m.frame >= clip.start &&
            m.frame < clip.start + clip.duration &&
            (!m.target.assetId || m.target.assetId === clip.assetId),
        )
        .sort((a, b) => a.frame - b.frame)[0]
      return {
        title: 'Screen targets',
        detail: 'Focus steps at ' + (op.zoom ?? 1.5) + '× zoom',
        frame: first?.frame ?? clip?.start,
      }
    }
    case 'walkthrough.add': {
      const step = op.steps[0]
      return {
        title: 'Software walkthrough',
        detail: op.steps.length + ' guided ' + (op.steps.length === 1 ? 'step' : 'steps'),
        frame: Math.floor((step.start + step.end) / 2),
      }
    }
    case 'project.resize':
      return { title: 'Canvas format', detail: after.width + ' × ' + after.height + ' · ' + after.fps + ' fps' }
    case 'timeline.splice':
      return {
        title: op.start === op.end ? 'Insert gap' : 'Ripple cut',
        detail: 'Remove ' + (op.end - op.start) + ' frames' + (op.insert ? ' and insert ' + op.insert : ''),
        frame: op.start,
      }
    case 'audio.duck':
      return {
        title: 'Lower music under speech',
        detail: 'Reduce to ' + Math.round(op.level * 100) + '% of clip volume',
        frame: after.tracks.find((t) => t.id === op.sourceTrack)?.clips[0]?.start,
      }
    case 'clip.retime':
      return {
        title: findClip(after, op.id)?.clip.name ?? op.id,
        detail: op.speed + '× playback speed',
        frame: findClip(after, op.id)?.clip.start,
      }
    case 'project.set':
      return { title: 'Project settings', detail: props(op.changes) }
    case 'track.add':
      return { title: op.track.name, detail: 'Added a track', frame: op.track.clips[0]?.start }
    case 'track.move':
    case 'track.set':
    case 'track.remove':
      return {
        title:
          after.tracks.find((t) => t.id === op.id)?.name ??
          before.tracks.find((t) => t.id === op.id)?.name ??
          op.id,
        detail:
          op.op === 'track.set'
            ? props(op.changes)
            : op.op === 'track.move'
              ? 'Reordered track'
              : 'Removed track',
      }
    case 'clip.add':
      return {
        title: op.clip.name,
        detail: 'Added ' + op.clip.kind,
        frame: op.clip.start + Math.min(op.clip.duration - 1, op.clip.fadeIn ?? 0),
      }
    case 'clip.move':
    case 'clip.set':
    case 'clip.remove':
    case 'clip.trim':
    case 'clip.split':
    case 'clip.duplicate':
    case 'keyframe.remove':
    case 'keyframe.set': {
      const clip = findClip(after, op.id)?.clip ?? findClip(before, op.id)?.clip
      const title = clip?.name ?? op.id
      if (op.op === 'keyframe.set' || op.op === 'keyframe.remove') {
        const frame =
          (clip?.start ?? 0) +
          (op.op === 'keyframe.set' ? op.key.frame : op.frame) -
          (clip?.animationOffset ?? 0)
        return {
          title,
          detail: label(op.property) + ' keyframe ' + (verb === 'set' ? 'updated' : 'removed'),
          frame,
        }
      }
      const frame =
        op.op === 'clip.split'
          ? op.frame
          : op.op === 'clip.duplicate'
            ? op.start
            : clip
              ? clip.start +
                Math.min(clip.duration - 1, Math.max(0, (clip.fadeIn ?? 0) - (clip.animationOffset ?? 0)))
              : undefined
      const details = {
        'clip.move': 'Moved clip',
        'clip.remove': 'Removed clip',
        'clip.split': 'Split clip',
        'clip.trim': 'Trimmed clip',
        'clip.duplicate': 'Duplicated clip',
      }
      return { title, detail: op.op === 'clip.set' ? props(op.changes) : details[op.op], frame }
    }
    case 'marker.add':
      return { title: op.marker.name, detail: 'Added marker', frame: op.marker.frame }
    case 'marker.set': {
      const marker = after.markers.find((m) => m.id === op.id)
      return { title: marker?.name ?? op.id, detail: 'Edited marker', frame: marker?.frame }
    }
    case 'marker.remove': {
      const marker = before.markers.find((m) => m.id === op.id)
      return { title: marker?.name ?? op.id, detail: 'Removed marker', frame: marker?.frame }
    }
    case 'review.set':
      return { title: 'Review status', detail: op.status }
    case 'comment.add':
      return { title: 'New comment', detail: op.comment.body, frame: op.comment.frame }
    default: {
      const note = before.comments.find((c) => c.id === op.id) ?? after.comments.find((c) => c.id === op.id)
      const action =
        op.op === 'comment.reply'
          ? 'Reply'
          : op.op === 'comment.resolve'
            ? op.resolved
              ? 'Resolve thread'
              : 'Reopen thread'
            : label(verb) + ' comment'
      return {
        title: action,
        detail:
          op.op === 'comment.reply' ? op.reply.body : op.op === 'comment.edit' ? op.body : (note?.body ?? ''),
        frame: note?.frame,
      }
    }
  }
}
