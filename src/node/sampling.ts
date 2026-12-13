import { sourceTime } from '../core/animation'
import type { Clip } from '../core/model'

// Keep the previous keyframe in the decoder. It may be the only image visible at
// the requested time, e.g. the final 1/30 s of a 10 fps screen recording.
// PTS is relative to -ss. Dropping negative timestamps before sampling would
// select the next image on fractional seeks, and break cut vs still equivalence.
export function videoTiming(c: Clip, first: number, fps: number, path: string, videoDuration?: number) {
  const target = sourceTime(c, first, fps)
  const time = videoDuration === undefined ? target : Math.min(target, Math.max(0, videoDuration - 0.001))
  const input = ['-noaccurate_seek', '-ss', time.toFixed(8)]
  // Normalize to microseconds with a small tolerance for integer time bases.
  const tolerance = /\.(?:webm|mkv)$/i.test(path) ? 550 : 100
  const filter =
    'settb=AVTB,setpts=(PTS-' +
    tolerance +
    ')/' +
    (c.speed ?? 1) +
    ',tpad=stop_mode=clone:stop_duration=1,fps=' +
    fps +
    ':start_time=0:round=up'
  // Both consumers trim to an explicit frame count. When the last frame
  // has a known hold, continue to supply it past the source's EOF.
  return {
    input,
    filter: videoDuration === undefined ? filter : filter + ',tpad=stop_mode=clone:stop=-1',
    time,
  }
}
