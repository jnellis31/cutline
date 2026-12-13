import { writeFile, rm } from 'node:fs/promises'
import { ffmpeg, run, quiet } from '../src/node/platform'

// Original 16-bar score. All oscillators and ambience are synthesized locally.
export async function writeScore(file: string) {
  const sr = 44100,
    beat = 60 / 96,
    seconds = 40,
    tau = Math.PI * 2
  const output = new Float32Array(seconds * sr * 2)
  let seed = 73337
  function random() {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647
  }
  function voice(time: number, duration: number, pan: number, fn: (t: number) => number) {
    const l = Math.sqrt(1 - pan),
      r = Math.sqrt(1 + pan)
    const first = Math.floor(time * sr),
      last = Math.min(output.length / 2, first + Math.floor(duration * sr))
    for (let i = first; i < last; i++) {
      const v = fn((i - first) / sr)
      output[2 * i] += v * l
      output[2 * i + 1] += v * r
    }
  }
  function hz(key: number) {
    return 440 * 2 ** ((key - 69) / 12)
  }
  function pad(t: number, key: number, pan: number) {
    const pitch = tau * hz(key)
    const length = 2.5 + 1.6
    voice(t, length, pan, (s) => {
      const gain = Math.max(0, Math.min(1, s / 0.78, (length - s) / 1.67))
      return (
        gain *
        gain *
        0.049 *
        (Math.cos(pitch * s) +
          0.53 * Math.sin(1.0032 * pitch * s) +
          0.12 * Math.cos(2 * pitch * s + 0.2 * Math.sin(5 * s)))
      )
    })
  }
  function glint(t: number, key: number, strength: number) {
    const freq = hz(key) * tau
    voice(t, 2.5, 0.18 + random() * 0.66, (s) => {
      const a = freq * s
      return (
        strength *
        Math.min(s * 42, 1) *
        Math.exp(-3 * s) *
        (Math.sin(a) + Math.sin(2 * a) * 0.17 * Math.exp(-6 * s) + Math.sin(3.001 * a) * 0.067)
      )
    })
  }
  const chords = [
    [38, 54, 57, 61, 64],
    [33, 52, 57, 59, 61],
    [42, 52, 56, 57, 61],
    [40, 52, 56, 59, 64],
    [38, 52, 54, 57, 61],
    [37, 52, 56, 57, 61],
    [35, 50, 54, 57, 61],
    [40, 52, 56, 59, 62],
  ]
  for (let bar = 0; bar < 16; bar++) {
    const chord = chords[bar === 15 ? 1 : bar % 8],
      t = bar * 4 * beat
    for (let k = 1; k < chord.length; k++) pad(t, chord[k], k % 2 ? 0.22 : 0.78)
    const bass = hz(chord[0]) * tau
    voice(
      t,
      2.65,
      0.5,
      (s) => Math.min(1, s * 8, (2.65 - s) * 2) * 0.16 * (Math.sin(bass * s) + 0.22 * Math.sin(2 * bass * s)),
    )
    for (let step = 0; step < 8; step++) {
      const at = t + (step * beat) / 2
      if (bar === 15 && step > 1) continue
      if ([0, 3, 6].includes(step) || (bar > 1 && step % 2 === 0))
        glint(
          at,
          chord[[2, 1, 3, 4, 1, 2, 3, 2][step]] + 12,
          (step === 0 ? 0.108 : 0.065) * (0.75 + random() * 0.5),
        )
      if (bar >= 2 && bar !== 13 && bar !== 15) {
        if (step === 0 || step === 4 || (step === 7 && bar % 2 === 1))
          voice(
            at,
            0.35,
            0.5,
            (s) =>
              0.25 *
              Math.sin(2 * Math.PI * (48 * s - 2 * Math.exp(-45 * s))) *
              Math.exp(-16 * s) *
              Math.min(s * 250, 1),
          )
        if (step === 2 || step === 6)
          voice(
            at,
            0.15,
            0.54,
            (s) => Math.exp(-32 * s) * 0.078 * (random() - 0.5 + 0.4 * Math.sin(2 * Math.PI * 205 * s)),
          )
        if (step % 2) voice(at, 0.08, 0.34, (s) => 0.032 * (random() * 2 - 1) * Math.exp(-50 * s))
      }
    }
  }
  for (let i = 0; i < output.length; i++) {
    const left = i - 2 * Math.floor(sr * beat * 0.75)
    if (left > 1) output[i] += 0.225 * output[left + (i % 2 ? -1 : 1)]
    const sec = i / (sr * 2)
    output[i] = Math.tanh(output[i] * 1.55) * Math.min(1, sec / 0.35, (seconds - sec) / 2)
  }
  await writeFile(file + '.pcm', Buffer.from(output.buffer))
  await run(ffmpeg, [
    ...quiet,
    '-y',
    '-f',
    'f32le',
    '-ar',
    String(sr),
    '-ac',
    '2',
    '-i',
    file + '.pcm',
    '-c:a',
    'libmp3lame',
    '-b:a',
    '192k',
    file,
  ])
  await rm(file + '.pcm')
}
