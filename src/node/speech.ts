import { existsSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fork } from 'node:child_process'
import { z } from 'zod'
import { cueTrack, NarrationSchema, type Cue } from '../core/speech'
import { contentEnd, findClip, uid, invariant, type Project, type Track, type Clip } from '../core/model'
import { checkRevision, revise } from '../core/edits'
import { ingest } from './media'
import { mediaPath, update } from './store'
import { root, speechPack } from './platform'
import type { SpeechTask } from './speech-worker'

export function speechReady() {
  return [
    'cutline-speech.json',
    'kokoro/onnx/model_quantized.onnx',
    'whisper/onnx/decoder_model_merged_quantized.onnx',
    'whisper/onnx/encoder_model_quantized.onnx',
  ].every((file) => existsSync(join(speechPack, file)))
}
export type SpeechControl = { progress?: (percent: number) => void; signal?: AbortSignal }
function processSpeech(task: SpeechTask, control: SpeechControl) {
  invariant(speechReady(), 'Install the optional Cutline speech pack in the application folder first.')
  invariant(!control.signal?.aborted, 'Cancelled')
  const dev = import.meta.url.endsWith('.ts')
  const child = fork(join(root, dev ? 'src/node/speech-worker.ts' : 'dist/speech-worker.mjs'), [], {
    execArgv: dev ? ['--import', 'tsx'] : [],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    windowsHide: true,
  })
  return new Promise<Cue[]>((resolve, reject) => {
    let log = '',
      cues: Cue[] | undefined,
      error = ''
    const abort = () => child.kill('SIGKILL')
    control.signal?.addEventListener('abort', abort, { once: true })
    child.stderr?.on('data', (buf) => {
      log = (log + buf.toString()).slice(-1100)
    })
    child.on('message', (message: { progress?: number; error?: string; cues?: Cue[] }) => {
      if (message.progress !== undefined) control.progress?.(message.progress)
      if (message.error) error = message.error
      if (message.cues) cues = message.cues
    })
    child.once('error', reject)
    child.once('close', () => {
      control.signal?.removeEventListener('abort', abort)
      if (control.signal?.aborted) reject(new Error('Cancelled'))
      else if (cues) resolve(cues)
      else reject(new Error(error || log || 'The speech worker stopped unexpectedly.'))
    })
    child.send(task)
  })
}
export async function narrationAsset(
  dir: string,
  input: z.input<typeof NarrationSchema>,
  control: SpeechControl = {},
) {
  const data = NarrationSchema.parse(input)
  const temp = join(dir, '.uploads', uid('voice') + '.wav')
  await mkdir(join(dir, '.uploads'), { recursive: true })
  try {
    const cues = await processSpeech({ action: 'narrate', data, file: temp }, control)
    const asset = await ingest(dir, temp, data.name.slice(0, 145) + '.wav', { signal: control.signal })
    return { asset, cues, data }
  } finally {
    await rm(temp, { force: true })
  }
}
export async function synthesize(
  dir: string,
  p: Project,
  input: z.input<typeof NarrationSchema>,
  control: SpeechControl = {},
) {
  const { asset, cues, data } = await narrationAsset(dir, input, control)
  try {
    const has = p.tracks.some((t) => t.clips.length)
    const start = data.position === 'append' ? (has ? contentEnd(p) : 0) : data.position
    const clip: Clip = {
      id: uid('voice'),
      assetId: asset.id,
      kind: 'audio',
      start,
      duration: Math.max(1, Math.round(asset.duration! * p.fps)),
      name: data.name,
    }
    const timeline = structuredClone(p.tracks)
    const fits = (t: Track) =>
      !t.locked &&
      !t.hidden &&
      !t.muted &&
      !t.clips.some((c) => c.start + c.duration > clip.start && c.start < clip.start + clip.duration)
    const voice = timeline.find((t) => t.kind === 'audio' && fits(t))
    if (voice) voice.clips.push(clip)
    else timeline.push({ id: uid('audio'), name: 'Voiceover', kind: 'audio', clips: [clip] })
    let captions: Track | undefined
    if (data.captions) {
      captions = cueTrack(cues, start, clip.duration, p.fps)
      const available = timeline.find((t) => t.kind === 'captions' && fits(t))
      if (available) {
        available.clips.push(...captions.clips)
        captions = available
      } else timeline.unshift(captions)
    }
    const project = await update(dir, (current) => {
      checkRevision(current, p.revision)
      invariant(!control.signal?.aborted, 'Cancelled')
      return revise(
        current,
        {
          tracks: timeline,
          assets: [...current.assets, asset],
          duration: Math.max(has ? p.duration : 1, start + clip.duration),
        },
        'Generated voiceover',
        'Speech',
      )
    })
    return { project, clip, captions: captions?.id }
  } catch (e) {
    await rm(join(dir, asset.file), { force: true })
    throw e
  }
}
export async function transcribe(dir: string, p: Project, id: string, control: SpeechControl = {}) {
  const c = findClip(p, id)?.clip
  invariant(c && (c.kind === 'video' || c.kind === 'audio'), 'Choose an audio or video clip')
  const asset = p.assets.find((a) => a.id === c.assetId)
  invariant(asset && (asset.kind === 'audio' || asset.hasAudio), 'This clip has no audio')
  const speed = c.speed ?? 1
  const cues = await processSpeech(
    {
      action: 'transcribe',
      file: await mediaPath(dir, asset.file),
      start: c.sourceStart ?? 0,
      length: (c.duration / p.fps) * speed,
    },
    control,
  )
  const track = cueTrack(cues, c.start, c.duration, p.fps, speed)
  invariant(track.clips.length, 'No speech was recognized in this clip.')
  return track
}
export async function addTranscription(dir: string, p: Project, id: string, control: SpeechControl = {}) {
  const track = await transcribe(dir, p, id, control)
  const project = await update(dir, (current) => {
    checkRevision(current, p.revision)
    invariant(!control.signal?.aborted, 'Cancelled')
    return revise(current, { tracks: [track, ...current.tracks] }, 'Transcribed a clip', 'Speech')
  })
  return { project, track }
}
