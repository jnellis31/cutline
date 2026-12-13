// Loaded only by the browser regression test, in a fresh page on Studio's
// loopback origin. The real transport and media decoders run unmodified.
import { newProject } from '../src/core/model'
import { Transport } from '../src/ui/transport'

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message)
}
async function until(test: () => boolean, message: string) {
  const deadline = performance.now() + 4500
  while (!test()) {
    check(performance.now() < deadline, message)
    await wait(20)
  }
}
const meter = `
registerProcessor('continuity', class extends AudioWorkletProcessor {
  process(inputs) {
    const samples = inputs[0]?.[0]
    const sound = samples && samples.some(x => Math.abs(x) > 0.001)
    if (!!sound !== !!this.sound) {
      this.sound = !!sound
      this.port.postMessage([currentTime, !!sound])
    }
    return true
  }
})`

export async function run() {
  const project = newProject('Playback', {
    width: 640,
    height: 360,
    duration: 120,
    assets: [
      {
        id: 'source',
        name: 'Demo',
        kind: 'video',
        file: 'media/walkthrough-0.mp4',
        width: 1600,
        height: 900,
        duration: 7,
        hasAudio: false,
      },
      { id: 'tone', name: 'Tone', kind: 'audio', file: 'media/tone.wav', duration: 6, hasAudio: true },
    ],
  })
  project.tracks[1].clips.push({
    id: 'demo',
    name: 'Demo',
    kind: 'video',
    assetId: 'source',
    start: 0,
    duration: 120,
  })
  project.tracks[3].clips.push({
    id: 'sound',
    name: 'Sound',
    kind: 'audio',
    assetId: 'tone',
    sourceStart: 0.5,
    start: 0,
    duration: 120,
  })
  const player = new Transport('current', project)
  const canvas = document.querySelector('canvas')!
  let context!: AudioContext, master!: GainNode
  let writes = 0
  const starts: [number, number][] = []
  const descriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')!
  Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
    ...descriptor,
    set(value) {
      if (this instanceof HTMLAudioElement && !this.paused) writes++
      descriptor.set!.call(this, value)
    },
  })
  const createGain = AudioContext.prototype.createGain
  AudioContext.prototype.createGain = function () {
    const gain = createGain.call(this)
    context ??= this
    master ??= gain
    return gain
  }
  const start = AudioBufferSourceNode.prototype.start
  AudioBufferSourceNode.prototype.start = function (when = 0, offset = 0, duration?: number) {
    if (when > 0) starts.push([when, offset])
    start.call(this, when, offset, duration)
  }
  let stress = false
  const raf = window.requestAnimationFrame.bind(window)
  window.requestAnimationFrame = (fn) =>
    raf((stamp) => {
      if (stress) {
        // Deliberately deliver a stale animation timestamp. A clock tied to
        // this callback would stutter and seek repeatedly on recovery.
        const end = performance.now() + 73
        while (performance.now() < end) {
          /* simulate an expensive draw */
        }
      }
      fn(stamp)
    })
  const detach = player.attach(canvas)
  try {
    player.play()
    player.pause()
    await wait(220)
    check(!starts.length && player.frame === 0, 'Cancelled decode started playing')
    const url = URL.createObjectURL(new Blob([meter], { type: 'text/javascript' }))
    await context.audioWorklet.addModule(url)
    URL.revokeObjectURL(url)
    const monitor = new AudioWorkletNode(context, 'continuity')
    const edges: [number, boolean][] = []
    monitor.port.onmessage = (e) => edges.push(e.data)
    master.connect(monitor)
    monitor.connect(context.destination)
    player.play()
    await until(() => player.frame >= 12 && edges.length > 0, 'No sound after play')
    const feedback = structuredClone(project)
    feedback.revision++
    feedback.status = 'Approved'
    player.change(feedback)
    const compare = player.compare(document.createElement('canvas'), project)
    stress = true
    await until(() => player.frame >= 72, 'Clock stopped under load')
    stress = false
    compare()
    const live = player.diagnostics.read()
    check(live.buffered === 1 && !writes && !live.totalAudioSeeks, 'Soundtrack was re-seeked')
    check(live.dropped >= 15 && live.fps <= 16 && live.fps > 0, 'Test did not throttle rendering')
    check(starts.length === 1 && starts[0][1] === 0.5, 'Trim, feedback or comparison started extra audio')
    check(edges.length === 1 && edges[0][1], 'Audio worklet detected a gap')
    await until(() => !player.state.playing && edges.length >= 2, 'Did not reach end')
    check(
      !edges[1][1] && Math.abs(edges[1][0] - edges[0][0] - 4) < 0.01,
      'Unexpected duration of audible samples',
    )
    check(player.current() === 119, 'Missed the last frame')
    player.seek(15)
    player.play()
    await until(() => player.frame >= 20, 'Seek did not resume')
    player.pause()
    const paused = player.frame
    await wait(120)
    check(player.frame === paused, 'Frame advanced while paused')
    player.play()
    await until(() => player.frame > paused, 'Resume failed')
    player.seek(60)
    await until(() => player.frame > 60, 'Playing seek failed')
    check(Math.abs(starts.at(-1)![1] - 2.5) < 0.001, 'Scrub used wrong audio offset')
    player.set({ muted: true })
    await wait(100)
    check(!edges.at(-1)?.[1], 'Mute failed')
    player.set({ muted: false, volume: 0.3 })
    await until(() => !!edges.at(-1)?.[1], 'Unmute failed')
    player.pause()
    player.seek(15)
    const before = starts.length
    player.set({ selection: { start: 15, end: 24 }, loop: true })
    player.play()
    await wait(750)
    check(player.state.playing && player.frame >= 15 && player.frame < 24, 'Did not loop inside selected range')
    check(starts.length >= before + 3, 'Missing future loop voices')
    for (let i = before + 1; i < starts.length; i++)
      check(Math.abs(starts[i][0] - starts[i - 1][0] - 0.3) < 1e-6, 'Accumulated loop error')
    player.set({ loop: false, selection: null, rate: 2 })
    await until(() => player.frame > 35, 'Double speed stalled')
    const from = player.frame
    const then = context.currentTime
    await wait(500)
    check(Math.abs(player.frame - from - (context.currentTime - then) * 60) < 4, 'Wrong playback rate')
    player.set({ rate: 0.5 })
    await until(() => player.frame > from + 34, 'Half speed stalled')
    player.set({ rate: 1 })
    await until(() => player.diagnostics.read().buffered === 1, 'Did not return to scheduled playback')
    check(!player.state.error, player.state.error)
    player.pause()

    // Hold the buffer request past its deadline. The native audio player
    // must already be at the trim when it starts, even on a cold load.
    const fallback = new Transport('current', project)
    const close = fallback.attach(document.createElement('canvas'))
    const fetch = window.fetch
    const play = HTMLMediaElement.prototype.play
    const prior = starts.length
    const priorWrites = writes
    let primed = false
    try {
      window.fetch = async (...args) => {
        const response = await fetch(...args)
        if (response.url.endsWith('/tone.wav')) await wait(1400)
        return response
      }
      HTMLMediaElement.prototype.play = function () {
        if (this instanceof HTMLAudioElement)
          primed = this.readyState >= 2 && !this.seeking && Math.abs(this.currentTime - 0.5) < 0.01
        return play.call(this)
      }
      fallback.play()
      await until(() => fallback.frame > 21, 'Streaming fallback stalled')
      check(primed && writes === priorWrites, 'Cold stream started before its trim was ready')
      check(starts.length === prior, 'Late decode doubled the soundtrack')
    } finally {
      window.fetch = fetch
      HTMLMediaElement.prototype.play = play
      close()
    }
    return {
      fps: live.fps,
      skipped: live.dropped,
      audioSeeks: live.totalAudioSeeks,
      seconds: edges[1][0] - edges[0][0],
    }
  } finally {
    detach()
  }
}
