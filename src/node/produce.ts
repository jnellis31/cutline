import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { type Asset, type Project, type Clip, type Track, validate, invariant, parse } from '../core/model'
import { BriefSchema, type Brief, type Scene } from '../core/brief'
import { markerGuide } from '../core/targets'
import { recordedTracks, type CaptureMark } from '../core/capture'
import { parseCaptions, subtitleFile } from '../core/captions'
import { cueTrack, type Cue } from '../core/speech'
import { addWalkthrough } from '../core/walkthrough'
import { duckVolume } from '../core/timing'
import { makeClip } from '../core/presets'
import { createProject, pack, projectPath, verifyFiles } from './store'
import { encodeProject } from './snapshots'
import { atomic, errorText } from './platform'
import { cardClips } from './cards'
import { ingest } from './media'
import { importTake } from './record'
import { type Progress, render, type RenderOptions } from './render'
import { renderReview } from './share'
import { narrationAsset, transcribe } from './speech'

type Options = {
  render?: boolean
  review?: boolean
  pack?: boolean
  quality?: RenderOptions['quality']
  signal?: AbortSignal
  progress?: (value: { stage: string; scene?: number; scenes?: number; progress?: Progress }) => void
}
const track = (id: string, name: string, kind: Track['kind']): Track => ({ id, name, kind, clips: [] })
function programTracks() {
  return {
    captions: track('captions', 'Captions', 'captions'),
    labels: track('labels', 'Instructions', 'titles'),
    pointer: track('pointer', 'Pointer', 'overlay'),
    focus: track('focus', 'Screen focus', 'overlay'),
    brand: track('brand', 'Logo', 'overlay'),
    titles: track('titles', 'Titles', 'titles'),
    camera: track('camera', 'Camera', 'overlay'),
    screen: track('screen', 'Footage', 'video'),
    voice: track('voice', 'Voiceover', 'audio'),
    microphone: track('microphone', 'Microphone', 'audio'),
    system: track('system', 'System audio', 'audio'),
    music: track('music', 'Music', 'music'),
  }
}

async function assemble(dir: string, base: string, brief: Brief, options: Options) {
  const { signal, progress } = options
  const { name, width = 1920, height = 1080, fps = 30, background = '#10121d' } = brief
  const p = await createProject(dir, name, { width, height, fps, background })
  const lanes = programTracks()
  p.tracks = Object.values(lanes)
  const accent = brief.brand?.accent ?? '#ff8665'
  const frames = (seconds: number) => Math.round(seconds * fps)
  const sources = new Map<string, Asset>()
  const takes = new Map<string, Awaited<ReturnType<typeof importTake>>>()
  const media = async (file: string, kind: Asset['kind']) => {
    const path = resolve(base, file)
    let a = sources.get(path)
    if (!a) {
      a = await ingest(dir, path, undefined, { signal, assetId: 'source-' + (sources.size + 1) })
      p.assets.push(a)
      sources.set(path, a)
    }
    invariant(a.kind === kind, 'Expected ' + kind + ' media for ' + file + '.')
    return a
  }
  const logo = brief.brand?.logo ? await media(brief.brand.logo, 'image') : undefined
  invariant(!brief.brand?.watermark || logo, 'A watermark needs brand.logo.')
  async function footage(
    scene: Extract<Scene, { type: 'take' | 'clip' }>,
    prefix: string,
    start: number,
    voiceFrames: number,
  ) {
    let primary: Asset,
      items: Track[] = []
    let marks: CaptureMark[] = []
    if (scene.type === 'take') {
      const path = resolve(base, scene.file)
      let imported = takes.get(path)
      if (!imported) {
        imported = await importTake(dir, path, 'library')
        p.assets.push(...Object.values(imported.take))
        takes.set(path, imported)
      }
      const { request, take } = imported
      const screen = take.screen ?? take.camera
      invariant(screen, 'A take scene needs screen or camera footage.')
      primary = screen
      marks = request.marks ?? []
      items = recordedTracks({ ...p, assets: [], tracks: [], markers: [] }, take, {
        ...request,
        position: 0,
        corner: scene.corner ?? request.corner,
        circle: scene.circle ?? request.circle,
      }).tracks
    } else {
      primary = await media(scene.file, 'video')
      items = [
        {
          ...lanes.screen,
          captureRole: 'screen',
          clips: [
            {
              id: prefix + 'screen',
              kind: 'video',
              assetId: primary.id,
              name: primary.name,
              fit: scene.fit ?? 'contain',
              start,
              duration: 1,
            },
          ],
        },
      ]
    }
    const from = scene.in ?? 0,
      to = scene.out ?? primary.duration!
    invariant(
      from < to && to <= primary.duration! + 0.002,
      'Check the source in and out points. Source length is ' + primary.duration!.toFixed(3) + 's.',
    )
    const natural = Math.max(1, frames(to - from))
    const duration = scene.duration === undefined ? Math.max(natural, voiceFrames) : frames(scene.duration)
    const speed = duration === natural ? 1 : ((to - from) * fps) / duration
    invariant(
      speed >= 0.125 && speed <= 8,
      'A scene may be retimed between 0.125× and 8×. Adjust duration or its in and out points.',
    )
    let screen: Clip | undefined, microphone: Clip | undefined
    for (const item of items) {
      const role = item.captureRole!
      const source = item.clips[0]
      const asset = p.assets.find((a) => a.id === source.assetId)!
      const length = Math.min(duration, frames((asset.duration! - from) / speed))
      if (length < 1) continue
      const volume = scene.volume ?? (voiceFrames ? 0 : 1)
      const clip: Clip = {
        ...source,
        id: prefix + role,
        start,
        duration: length,
        sourceStart: from,
        speed,
        volume,
        muted: volume === 0,
      }
      const lane = role === 'camera' && asset === primary ? lanes.screen : lanes[role]
      lane.clips.push(clip)
      if (asset === primary) screen = clip
      if (role === 'microphone') microphone = clip
    }
    invariant(screen, 'No video at this source time.')
    for (const [i, m] of marks.entries()) {
      if (m.seconds >= from && m.seconds < to) {
        const frame = start + Math.min(duration - 1, frames((m.seconds - from) / speed))
        const target = m.target ? { ...m.target, assetId: primary.id } : undefined
        if (frame !== start || !scene.chapter)
          p.markers.push({
            id: prefix + 'mark-' + i,
            frame,
            name: m.name,
            color: accent,
            ...(target ? { target } : {}),
          })
        else if (target) {
          const chapter = p.markers.find((m) => m.id === prefix + 'chapter')
          if (chapter) chapter.target = target
        }
      }
    }
    return { screen, duration, microphone }
  }

  let cursor = 0
  async function addScene(scene: Scene, index: number) {
    const prefix = 's' + (index + 1) + '-',
      start = cursor
    const chapter = scene.chapter ?? (scene.type === 'card' ? scene.title : undefined)
    if (chapter) p.markers.push({ id: prefix + 'chapter', name: chapter, frame: start, color: accent })
    let voice: Clip | undefined, cues: Cue[] | undefined
    if (scene.voiceover) {
      let audio: Asset
      if ('file' in scene.voiceover) audio = await media(scene.voiceover.file, 'audio')
      else {
        const result = await narrationAsset(
          dir,
          { ...scene.voiceover, name: 'Narration ' + (index + 1) },
          { signal },
        )
        cues = result.cues
        audio = result.asset
        p.assets.push(audio)
      }
      voice = {
        id: prefix + 'voice',
        name: 'Narration ' + (index + 1),
        assetId: audio.id,
        kind: 'audio',
        start,
        duration: Math.max(1, frames(audio.duration!)),
      }
      lanes.voice.clips.push(voice)
    }
    const voiceFrames = voice?.duration ?? 0
    let duration =
      scene.duration === undefined ? Math.max(frames(4), voiceFrames + frames(0.35)) : frames(scene.duration)
    let screen: Clip | undefined, microphone: Clip | undefined
    if (scene.type === 'card') {
      const backdrop = scene.backdrop ? await media(scene.backdrop, 'image') : undefined
      lanes.titles.clips.push(...cardClips(p, scene, prefix, start, duration, accent, logo, backdrop))
    } else if (scene.type === 'image') {
      const a = await media(scene.file, 'image')
      screen = {
        id: prefix + 'image',
        name: a.name,
        kind: 'image',
        start,
        duration,
        assetId: a.id,
        fit: scene.fit ?? 'contain',
      }
      lanes.screen.clips.push(screen)
    } else {
      const shot = await footage(scene, prefix, start, voiceFrames)
      screen = shot.screen
      duration = shot.duration
      microphone = shot.microphone
    }
    invariant(duration >= 2, 'A scene must last at least two frames.')
    invariant(
      voiceFrames <= duration,
      'Narration lasts ' + (voiceFrames / fps).toFixed(2) + 's. Increase duration or shorten the script.',
    )
    cursor += duration
    p.duration = cursor
    if (index === 0) p.poster = Math.min(duration - 1, frames(1.5), Math.floor(duration / 2))
    if (scene.type !== 'card' && screen) {
      if (scene.lowerThird) {
        const lower = makeClip('lower', p, start)
        lanes.titles.clips.push({
          ...lower,
          id: prefix + 'lower',
          name: scene.lowerThird,
          text: scene.lowerThird,
          duration: Math.min(duration, lower.duration),
          y: height * 0.75,
        })
      }
      if (logo && brief.brand?.watermark) {
        lanes.brand.clips.push({
          id: prefix + 'brand',
          kind: 'image',
          name: 'Watermark',
          assetId: logo.id,
          start,
          duration,
          opacity: 0.85,
          x: width * 0.912,
          y: height * 0.08,
          width: width * 0.104,
          height: height * 0.075,
          fit: 'contain',
        })
      }
      const automatic = scene.type === 'take' && scene.guide
      if (scene.steps?.length || automatic) {
        invariant(
          !scene.steps?.length || !automatic,
          'Choose either recorded targets or manual steps for a scene.',
        )
        const stepCaptions = scene.steps?.some((step) => step.caption)
        invariant(
          !stepCaptions || !(scene.captions || (cues && scene.captions !== false)),
          'Choose a single caption source for this scene.',
        )
        const guide: Project = { ...p, tracks: [] }
        const settings = { id: prefix + 'guide', clip: screen.id, cursor: scene.cursor, accent }
        addWalkthrough(
          guide,
          screen,
          automatic
            ? markerGuide(p, screen, { op: 'walkthrough.fromMarkers', ...settings, ...automatic })
            : {
                op: 'walkthrough.add',
                ...settings,
                steps: scene.steps!.map((step) => ({
                  ...step,
                  start: start + frames(step.start),
                  end: start + frames(step.end),
                })),
              },
        )
        for (const guideTrack of guide.tracks) {
          const role = guideTrack.id.split('-').at(-1) as 'captions' | 'labels' | 'pointer' | 'focus'
          lanes[role].clips.push(...guideTrack.clips)
        }
      }
    }
    let captions: Track | undefined
    if (scene.captions === 'auto') {
      const speech = voice ?? microphone ?? screen
      invariant(speech, 'Transcription needs a voiceover, microphone or video with audio.')
      captions = await transcribe(dir, p, speech.id, { signal })
    } else if (scene.captions) {
      captions = parseCaptions(await readFile(resolve(base, scene.captions), 'utf8'), fps)
      for (const c of captions.clips) {
        invariant(
          c.start < duration && c.start + c.duration <= duration + 1,
          'A caption is outside this scene.',
        )
        c.duration = Math.min(c.duration, duration - c.start)
        c.start += start
      }
    } else if (cues && scene.captions !== false) captions = cueTrack(cues, start, voiceFrames, fps)
    if (captions) lanes.captions.clips.push(...captions.clips)
  }

  for (const [index, scene] of brief.scenes.entries()) {
    signal?.throwIfAborted()
    progress?.({ stage: 'assemble', scene: index + 1, scenes: brief.scenes.length })
    try {
      await addScene(scene, index)
    } catch (error) {
      throw new Error('Scene ' + (index + 1) + '. ' + errorText(error), { cause: error })
    }
  }
  if (brief.music) {
    const { volume = 0.12, duck = 0.45 } = brief.music
    const a = await media(brief.music.file, 'audio')
    const length = frames(a.duration!)
    invariant(length > 0 && Math.ceil(cursor / length) <= 1000, 'Choose a longer music track.')
    const speakers = [...lanes.voice.clips, ...lanes.microphone.clips].filter((c) => !c.muted)
    for (let start = 0; start < cursor; start += length) {
      const duration = Math.min(length, cursor - start)
      const c: Clip = {
        id: 'bed-' + start,
        name: a.name,
        kind: 'audio',
        assetId: a.id,
        volume,
        start,
        duration,
        audioFadeIn: Math.min(duration, frames(start ? 0.04 : 0.4)),
        audioFadeOut: Math.min(duration, frames(start + duration === cursor ? 0.6 : 0.04)),
      }
      const speaking = speakers.filter((v) => v.start < start + duration && v.start + v.duration > start)
      if (duck < 1 && speaking.length)
        c.keyframes = {
          volume: duckVolume(c, { ...lanes.voice, clips: speaking }, duck, frames(0.25), frames(0.5)),
        }
      lanes.music.clips.push(c)
    }
  }
  p.tracks = p.tracks.filter((t) => t.clips.length || t.kind === 'titles' || t.kind === 'video')
  p.markers.sort((a, b) => a.frame - b.frame)
  p.versionNote = 'Assembled from production brief'
  p.versionAuthor = 'Cutline'
  p.versionAt = p.updatedAt = new Date().toISOString()
  return validate(p)
}

// Stage beside the destination. A failed brief, missing model or cancelled
// export must never replace an existing project or leave a half-built one.
export async function produce(input: unknown, base: string, destination: string, options: Options = {}) {
  const brief = parse(BriefSchema, input)
  const final = resolve(destination),
    parent = dirname(final)
  invariant(!existsSync(final), 'Choose a new directory for this production.')
  await mkdir(parent, { recursive: true })
  const dir = await mkdtemp(join(parent, '.cutline-building-'))
  try {
    const p = await assemble(dir, base, brief, options)
    const files: Record<string, string> = { project: projectPath(final) }
    await verifyFiles(dir, p)
    // Take imports use the staging project's transaction machinery. Publish
    // only the finished initial cut, without the temporary ingestion snapshots.
    for (const item of ['versions', '.takes', '.uploads'])
      await rm(join(dir, item), { recursive: true, force: true })
    await atomic(projectPath(dir), encodeProject(p))
    const present = p.tracks.some((t) => t.clips.some((c) => c.kind === 'caption'))
    const audible = p.tracks.some(
      (t) =>
        !t.muted &&
        t.clips.some(
          (c) =>
            !c.muted &&
            (c.kind === 'audio' || (c.kind === 'video' && p.assets.find((a) => a.id === c.assetId)?.hasAudio)),
        ),
    )
    function file(key: string, name: string) {
      files[key] = join(final, 'exports', name)
      return join(dir, 'exports', name)
    }
    if (options.render || options.review || options.pack) await mkdir(join(dir, 'exports'))
    if (options.render) {
      const result = await render(
        dir,
        p,
        file('movie', 'video.mp4'),
        {
          format: 'mp4',
          quality: options.quality ?? 'high',
          embedCaptions: present,
          chapters: !!p.markers.length,
          loudness: audible ? -16 : undefined,
        },
        (progress) => options.progress?.({ stage: 'master', progress }),
        options.signal,
      )
      invariant(result.frames === p.duration, 'Incomplete export.')
      if (present) await writeFile(file('subtitles', 'captions.vtt'), subtitleFile(p, 'vtt'))
    }
    if (options.review)
      await renderReview(
        dir,
        p,
        file('review', 'review.html'),
        (progress) => options.progress?.({ stage: 'review', progress }),
        options.signal,
      )
    if (options.pack) await pack(dir, file('archive', 'project.zip'))
    options.signal?.throwIfAborted()
    invariant(!existsSync(final), 'Another job created this project during production.')
    await rename(dir, final)
    return {
      id: p.id,
      name: p.name,
      version: p.version,
      revision: p.revision,
      frames: p.duration,
      fps: p.fps,
      seconds: p.duration / p.fps,
      scenes: brief.scenes.length,
      files,
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
