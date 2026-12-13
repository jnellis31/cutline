import { z } from 'zod'
import { color, label, TimelineSchema } from './model'
import { CaptureOptions } from './capture'
import { NarrationSchema } from './speech'
import { GuideSettings } from './targets'
import { WalkthroughSchema } from './walkthrough'

// The brief is a production input. Timeline operations always use project frames,
// while a writer can describe each scene in its own local clock, in seconds.
const file = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .describe('A local path relative to this brief, or an absolute path.')
const seconds = z.number().min(0).max(86400)
const gain = z.number().min(0).max(8)
const step = WalkthroughSchema.shape.steps.element.extend({ start: seconds, end: seconds })
const common = {
  chapter: label.optional(),
  duration: seconds
    .positive()
    .optional()
    .describe('Output seconds. On footage this retimes the trimmed source to fit.'),
  voiceover: z
    .union([NarrationSchema.pick({ text: true, voice: true, speed: true }), z.strictObject({ file })])
    .optional(),
  captions: z
    .union([file, z.literal(false)])
    .optional()
    .describe(
      'A scene-relative VTT/SRT path, auto for English transcription, or false. Generated speech includes script captions by default.',
    ),
}
const focus = {
  steps: z
    .array(step)
    .max(1000)
    .optional()
    .describe('Times are seconds after the scene begins, after any retiming.'),
  cursor: z.boolean().optional(),
  lowerThird: label.max(90).optional(),
}
const media = {
  ...common,
  ...focus,
  file,
  in: seconds.optional(),
  out: seconds.optional(),
  volume: gain.optional().describe('Source audio gain. Defaults to zero with voiceover, one otherwise.'),
}
const SceneSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('card'),
    ...common,
    title: label.max(105),
    subtitle: label.max(150).optional(),
    backdrop: file.optional(),
  }),
  z.strictObject({
    type: z.literal('image'),
    ...common,
    ...focus,
    file,
    fit: z.enum(['cover', 'contain']).optional(),
  }),
  z.strictObject({ type: z.literal('clip'), ...media, fit: z.enum(['cover', 'contain']).optional() }),
  z.strictObject({
    type: z.literal('take'),
    ...media,
    guide: GuideSettings.optional(),
    corner: CaptureOptions.shape.corner,
    circle: z.boolean().optional(),
  }),
])
export const BriefSchema = z.strictObject({
  schemaVersion: z.literal(1),
  name: label,
  ...TimelineSchema.pick({ width: true, height: true, fps: true, background: true }).partial().shape,
  brand: z
    .strictObject({ accent: color.optional(), logo: file.optional(), watermark: z.boolean().optional() })
    .optional(),
  music: z
    .strictObject({ file, volume: gain.optional(), duck: z.number().min(0).max(1).optional() })
    .optional(),
  scenes: z.array(SceneSchema).min(1).max(500),
})
export type Brief = z.infer<typeof BriefSchema>
export type Scene = z.infer<typeof SceneSchema>
