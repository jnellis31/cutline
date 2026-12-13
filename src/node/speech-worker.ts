import { createRequire } from 'node:module'
import { join } from 'node:path'
import { open } from 'node:fs/promises'
import { groupWords, type Cue, type Narration } from '../core/speech'
import { root, run, ffmpeg, inputOptions, quiet, errorText } from './platform'

// A short-lived process releases the entire model and its native thread pool
// after each job. Only application-installed modules can be loaded here.
const pack = join(root, 'speech')
const requirePack = createRequire(join(pack, 'cutline-speech.json'))
type Recognizer = (
  input: Float32Array,
  opts: Record<string, unknown>,
) => Promise<{ chunks: { text: string; timestamp: [number | null, number | null] }[] }>
type Tts = {
  generate: (
    text: string,
    opts: Pick<Narration, 'voice' | 'speed'>,
  ) => Promise<{ audio: Float32Array; sampling_rate: number }>
}
export type SpeechTask =
  | { action: 'narrate'; data: Narration; file: string }
  | { action: 'transcribe'; file: string; start: number; length: number }
const progress = (n: number) => process.send?.({ progress: Math.round(n * 100) })

function sentences(text: string) {
  const lines: string[] = []
  for (const paragraph of text.split(/\n+/)) {
    for (const { segment } of new Intl.Segmenter('en', { granularity: 'sentence' }).segment(paragraph)) {
      let line = ''
      for (const token of segment.trim().split(/\s+/)) {
        if (token.length > 200) throw new Error('Break long words and URLs into pronounceable phrases.')
        if (line && (line.length + token.length > 210 || (line.length > 120 && /[,;:]$/.test(line)))) {
          lines.push(line)
          line = ''
        }
        line += (line ? ' ' : '') + token
      }
      if (line) lines.push(line)
    }
  }
  return lines
}
function header(length: number) {
  const b = Buffer.alloc(44)
  b.write('RIFF')
  b.writeUInt32LE(36 + length, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(24000, 24)
  b.writeUInt32LE(48000, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(length, 40)
  return b
}
async function narrate(file: string, data: Narration) {
  const { KokoroTTS } = requirePack('kokoro-js') as {
    KokoroTTS: { from_pretrained: (path: string, opts: object) => Promise<Tts> }
  }
  const model = await KokoroTTS.from_pretrained(join(pack, 'kokoro'), { dtype: 'q8', device: 'cpu' })
  const output = await open(file, 'wx')
  let count = 0
  const cues: Cue[] = []
  try {
    await output.writeFile(header(0))
    const lines = sentences(data.text)
    for (const [i, line] of lines.entries()) {
      const { audio, sampling_rate } = await model.generate(line, { voice: data.voice, speed: data.speed })
      if (sampling_rate !== 24000 || !audio.length)
        throw new Error('Unexpected audio output from the speech model.')
      const buffer = Buffer.allocUnsafe(audio.length * 2)
      for (let j = 0; j < audio.length; j++)
        buffer.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(audio[j] * 32767))), j * 2)
      await output.writeFile(buffer)
      // Timings use the generated sentence duration. Split long sentences
      // on word boundaries, proportionately to the script's character count.
      const words: Cue[] = []
      for (const match of line.matchAll(/\S+/g)) {
        const start = (count + (audio.length * match.index) / line.length) / 24000
        const end = (count + (audio.length * (match.index + match[0].length)) / line.length) / 24000
        words.push({ text: match[0], start, end })
      }
      count += audio.length
      cues.push(...groupWords(words, count / 24000))
      if (i < lines.length - 1) {
        await output.writeFile(Buffer.alloc(4800))
        count += 2400
      }
      progress((i + 1) / lines.length)
    }
    await output.write(header(count * 2), 0, 44, 0)
  } finally {
    await output.close()
  }
  return cues
}
async function transcribe(
  file: string,
  start: number,
  length: number,
  pipeline: (task: string, path: string, opts: object) => Promise<Recognizer>,
) {
  const model = await pipeline('automatic-speech-recognition', join(pack, 'whisper'), {
    dtype: 'q8',
    device: 'cpu',
    local_files_only: true,
    session_options: { intraOpNumThreads: 4, interOpNumThreads: 1 },
  })
  const words: Cue[] = []
  // Bounded windows avoid loading an hour of waveform or encoder states at once.
  const block = 90
  for (let a = 0; a < length; a += block) {
    const from = Math.max(0, a - 2),
      to = Math.min(length, a + block + 2)
    const bytes = await run(
      ffmpeg,
      [
        ...quiet,
        '-ss',
        String(start + from),
        '-t',
        String(to - from),
        '-threads',
        '2',
        ...inputOptions,
        '-i',
        file,
        '-map',
        '0:a:0',
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-f',
        'f32le',
        'pipe:1',
      ],
      undefined,
      8 * 1024 ** 2,
    )
    const samples = new Float32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 4))
    if (samples.length && samples.some((v) => Math.abs(v) > 0.002)) {
      const result = await model(samples, { return_timestamps: 'word', chunk_length_s: 25, stride_length_s: 4 })
      for (const word of result.chunks) {
        const t = from + (word.timestamp[0] ?? 0),
          end = Math.min(to, from + (word.timestamp[1] ?? t - from + 0.3))
        const center = (t + end) / 2
        if (center < a || center >= a + block || t >= length || !word.text.trim()) continue
        words.push({ text: word.text, start: t, end: Math.max(t, end) })
      }
    }
    progress(Math.min(1, (a + block) / length))
  }
  return groupWords(words, length)
}
async function perform(task: SpeechTask) {
  const transformers = requirePack('@huggingface/transformers')
  transformers.env.allowRemoteModels = false
  transformers.env.useFSCache = false
  if (task.action === 'narrate') return narrate(task.file, task.data)
  return transcribe(task.file, task.start, task.length, transformers.pipeline)
}
process.once('disconnect', () => process.exit(0))
process.once('message', (task: SpeechTask) => {
  perform(task).then(
    (cues) => process.send?.({ cues }, () => process.exit(0)),
    (error) => process.send?.({ error: errorText(error) }, () => process.exit(1)),
  )
})
