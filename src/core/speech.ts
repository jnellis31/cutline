import { z } from 'zod'
import { frameNumber, id, label, clamp, uid, type Clip, type Track } from './model'
export const voices = {
  af_heart: 'Heart · US',
  af_bella: 'Bella · US',
  af_kore: 'Kore · US',
  af_river: 'River · US',
  af_sarah: 'Sarah · US',
  am_adam: 'Adam · US',
  am_liam: 'Liam · US',
  am_michael: 'Michael · US',
  am_onyx: 'Onyx · US',
  bf_alice: 'Alice · UK',
  bf_emma: 'Emma · UK',
  bf_lily: 'Lily · UK',
  bm_daniel: 'Daniel · UK',
  bm_george: 'George · UK',
} as const
export const NarrationSchema = z.strictObject({
  text: z.string().trim().min(1).max(30000),
  name: label.default('Narration'),
  voice: z.enum(Object.keys(voices) as (keyof typeof voices)[]).default('af_heart'),
  speed: z.number().min(0.6).max(1.8).default(1),
  position: z.union([frameNumber, z.literal('append')]).default('append'),
  captions: z.boolean().default(true),
})
export const TranscriptionSchema = z.strictObject({ clip: id })
export type Narration = z.infer<typeof NarrationSchema>
export type Cue = { text: string; start: number; end: number }
export function cueTrack(
  cues: Cue[],
  start: number,
  duration: number,
  fps: number,
  rate = 1,
  name = 'Captions',
): Track {
  const clips: Clip[] = []
  for (const cue of cues) {
    const text = cue.text.trim()
    if (!text) continue
    const a = clamp(Math.round((cue.start * fps) / rate), 0, duration - 1)
    const b = clamp(Math.round((cue.end * fps) / rate), a + 1, duration)
    const previous = clips.at(-1)
    if (previous && previous.start >= start + a) {
      previous.text = (previous.text ?? '') + ' ' + text
      previous.name = previous.text.slice(0, 80)
      previous.duration = Math.max(previous.duration, start + b - previous.start)
      continue
    }
    if (previous && previous.start + previous.duration > start + a)
      previous.duration = start + a - previous.start
    clips.push({
      id: uid('cue'),
      name: text.slice(0, 80),
      kind: 'caption',
      text,
      start: start + a,
      duration: b - a,
    })
  }
  return { id: uid('captions'), name, kind: 'captions', clips }
}
// Break at speech gaps and punctuation before falling back to a reading-length limit.
export function groupWords(words: Cue[], end: number) {
  const out: Cue[] = []
  let current: Cue | undefined
  function flush() {
    if (!current) return
    out.push(current)
    current = undefined
  }
  for (const word of words) {
    if (!word.text.trim()) continue
    const token = word.text.trim()
    if (
      current &&
      (word.start - current.end > 0.55 ||
        current.text.length + token.length > 52 ||
        word.end - current.start > 4.8)
    )
      flush()
    if (!current) current = { ...word, text: token }
    else {
      current.text += (/^[,.?!:;]/.test(token) ? '' : ' ') + token
      current.end = word.end
    }
    if (
      (/[.!?]$/.test(token) && current.text.length >= 12) ||
      (/[,;:]$/.test(token) && current.text.length >= 30)
    )
      flush()
  }
  flush()
  for (const [i, c] of out.entries())
    c.end = Math.min(out[i + 1]?.start ?? end, Math.max(c.end + 0.15, c.start + 0.65))
  return out
}
