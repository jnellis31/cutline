import { yuvColors, graphicsColors } from './colors'
import { sparseLayers, type SparseOverlay } from './sparse'
import { videoTiming } from './sampling'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type Project, type Clip } from '../core/model'
import { sourceTime, type Layer } from '../core/animation'
import { paint, type Context, type Surface } from '../core/paint'
import { inputOptions } from './platform'

type Size = { width: number; height: number; start: number; end: number }
type Plan = {
  inputs: string[]
  count: number
  graph: string[]
  pipeline: 'native' | 'sparse'
  overlay?: SparseOverlay
}
const num = (n: number) => Number(n.toFixed(9)).toString()
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2)
const dynamic = (c: Clip) =>
  c.fadeIn ||
  c.fadeOut ||
  Object.entries(c.keyframes ?? {}).some(([key, keys]) => key !== 'volume' && keys?.length)
function raw(c: Clip) {
  return (
    c.kind === 'video' &&
    !dynamic(c) &&
    (!c.blend || c.blend === 'source-over') &&
    (c.scale ?? 1) === 1 &&
    (c.opacity ?? 1) === 1 &&
    !c.rotation &&
    !c.flipX &&
    !c.flipY &&
    !c.crop &&
    !c.blur &&
    (c.saturation ?? 1) === 1 &&
    (c.brightness ?? 1) === 1 &&
    (c.contrast ?? 1) === 1 &&
    !c.hue &&
    (c.panX ?? 0.5) === 0.5 &&
    (c.panY ?? 0.5) === 0.5
  )
}
function fullScreen(c: Clip, p: Project) {
  return (
    raw(c) &&
    !c.shadow &&
    !c.radius &&
    !c.strokeWidth &&
    c.mask !== 'ellipse' &&
    (c.width ?? p.width) === p.width &&
    (c.height ?? p.height) === p.height &&
    (c.x ?? p.width / 2) === p.width / 2 &&
    (c.y ?? p.height / 2) === p.height / 2
  )
}
function fit(c: Clip, w: number, h: number, bg: string, colors: string) {
  const to = 'scale=' + w + ':' + h + ':flags=bicubic' + colors
  if (c.fit === 'stretch') return to
  if (c.fit === 'contain')
    return (
      to +
      ':force_original_aspect_ratio=decrease:force_divisible_by=2,pad=' +
      w +
      ':' +
      h +
      ':(ow-iw)/2:(oh-ih)/2:0x' +
      bg.slice(1, 7)
    )
  return to + ':force_original_aspect_ratio=increase:force_divisible_by=2,crop=' + w + ':' + h
}
const eligibleOverlay = (c: Clip, p: Project) => {
  if (dynamic(c) || (c.blend && c.blend !== 'source-over')) return false
  if (c.kind === 'video')
    return (
      raw(c) && c.fit !== 'contain' && !!c.width && !!c.height && c.width <= p.width && c.height <= p.height
    )
  return ['image', 'text', 'caption', 'cursor', 'shape', 'spotlight'].includes(c.kind)
}
type Segment = { lo: number; hi: number }
const sameLayout = (a: Clip, b: Clip) =>
  a.assetId === b.assetId &&
  a.speed === b.speed &&
  a.fit === b.fit &&
  a.mask === b.mask &&
  a.x === b.x &&
  a.y === b.y &&
  a.width === b.width &&
  a.height === b.height &&
  a.radius === b.radius &&
  a.strokeWidth === b.strokeWidth &&
  a.stroke === b.stroke &&
  a.shadow === b.shadow &&
  a.shadowColor === b.shadowColor &&
  a.shadowY === b.shadowY

// A balanced select expression skips the removed pauses in a single decoder.
// Entering a branch guarantees n >= the lower bound of its first interval.
function pick(segments: Segment[], i = 0, end = segments.length): string {
  if (end === i + 1) return 'lt(n,' + segments[i].hi + ')'
  const mid = (i + end) >>> 1
  return 'if(lt(n,' + segments[mid].lo + '),' + pick(segments, i, mid) + ',' + pick(segments, mid, end) + ')'
}
function combineCuts(items: Layer[], fps: number, start: number, end: number) {
  const layers: Layer[] = []
  const windows = new Map<Clip, Segment[]>()
  for (let i = 0; i < items.length; i++) {
    const layer = items[i],
      c = layer.clip
    if (!raw(c)) {
      layers.push(layer)
      continue
    }
    const first = Math.max(c.start, start),
      time = sourceTime(c, first, fps)
    let last = Math.min(c.start + c.duration, end)
    const runs: Segment[] = [{ lo: 0, hi: last - first }]
    while (i + 1 < items.length) {
      const next = items[i + 1],
        v = next.clip
      if (next.track !== layer.track || v.start !== last || !raw(v) || !sameLayout(c, v)) break
      const exact = ((sourceTime(v, v.start, fps) - time) * fps) / (c.speed ?? 1)
      const lo = Math.round(exact),
        prev = runs.at(-1)!
      // Leave off-grid cuts to their own decoder. Also seek across long gaps.
      if (Math.abs(lo - exact) > 0.00001 || lo < prev.hi || lo - prev.hi > fps * 15) break
      last = Math.min(v.start + v.duration, end)
      const hi = lo + last - v.start
      if (lo === prev.hi) prev.hi = hi
      else runs.push({ lo, hi })
      i++
    }
    if (last <= c.start + c.duration) layers.push(layer)
    else {
      const clip = { ...c, start: first, sourceStart: time, duration: last - first }
      windows.set(clip, runs)
      layers.push({ ...layer, clip })
    }
  }
  return { layers, windows }
}

// Keep video frames inside the codec process for straight cuts and presenter overlays.
// All paths involving motion, grading, compositing effects or unusual layouts use the
// shared painter. Static overlays still use that painter for identical fonts and masks.
export async function nativePlan(
  dir: string,
  p: Project,
  layers: Layer[],
  size: Size,
  temp: string,
  captions?: boolean,
): Promise<Plan | undefined> {
  const { width, height, start, end } = size
  const visible = layers.filter(
    ({ clip: c, track }) =>
      c.kind !== 'audio' &&
      c.start < end &&
      c.start + c.duration > start &&
      (c.kind === 'caption' ? (captions ?? !track.hidden) : !track.hidden),
  )
  const simple =
    visible.some((l) => dynamic(l.clip)) || visible[0]?.clip.kind !== 'video'
      ? undefined
      : combineCuts(visible, p.fps, start, end)
  const plain =
    simple &&
    simple.layers.length <= 24 &&
    simple.layers.every((l) =>
      l.track === simple.layers[0].track ? fullScreen(l.clip, p) : eligibleOverlay(l.clip, p),
    )
  let overlay: SparseOverlay | undefined
  let grouped = simple
  if (!plain) {
    const sparse = sparseLayers(p, visible, start, end)
    if (!sparse) return
    overlay = sparse.overlay
    grouped = combineCuts(sparse.movies, p.fps, start, end)
  }
  if (!grouped || grouped.layers.length > 24) return
  const { layers: active, windows } = grouped
  const base = active[0]?.track
  const cuts = active.filter((l) => l.track === base).sort((a, b) => a.clip.start - b.clip.start)
  const overlays = active.filter((l) => l.track !== base)
  const parts: (Clip | number)[] = []
  let cursor = start
  for (const { clip: c } of cuts) {
    if (!fullScreen(c, p) || Math.max(c.start, start) < cursor) return
    if (c.start > cursor) parts.push(c.start - cursor)
    parts.push(c)
    cursor = Math.min(end, c.start + c.duration)
  }
  if (cursor < end) parts.push(end - cursor)
  if (overlays.some((l) => !eligibleOverlay(l.clip, p))) return
  const assets = new Map(p.assets.map((a) => [a.id, a]))
  // Avoid native YUV cropping for sources containing alpha.
  if (
    active.some(({ clip: c }) => c.kind === 'video' && /\.(gif|mov|mxf)$/i.test(assets.get(c.assetId!)!.file))
  )
    return
  const inputs: string[] = [],
    filters: string[] = []
  let count = 0
  function input(path: string, before: string[] = []) {
    inputs.push(...before, '-threads', '2', ...inputOptions, '-i', path)
    return '[' + count++ + ':v:0]'
  }
  async function plate(canvas: { encode: (type: 'png') => Promise<Buffer> }) {
    await mkdir(temp, { recursive: true })
    const path = join(temp, 'layer-' + count + '.png')
    await writeFile(path, await canvas.encode('png'))
    return input(path)
  }
  async function colorPlate(canvas: { encode: (type: 'png') => Promise<Buffer> }) {
    const tag = 'art' + count
    filters.push((await plate(canvas)) + graphicsColors + ',format=yuva420p[' + tag + ']')
    return '[' + tag + ']'
  }
  function video(c: Clip, w: number, h: number) {
    const asset = assets.get(c.assetId!)!
    const first = Math.max(start, c.start),
      last = Math.min(end, c.start + c.duration)
    const timing = videoTiming(c, first, p.fps, asset.file, asset.videoDuration)
    const stream = input(join(dir, asset.file), timing.input)
    const colors = yuvColors(asset)
    const runs = windows.get(c)
    const span = runs?.at(-1)?.hi ?? last - first
    const select = runs && runs.length > 1 ? ",select='" + pick(runs) + "',setpts=N" : ''
    return (
      stream +
      timing.filter +
      ',trim=end_frame=' +
      span +
      select +
      ',' +
      fit(c, w, h, p.background, colors.scale) +
      ',setsar=1,format=yuv420p' +
      colors.tail
    )
  }
  for (const [i, part] of parts.entries()) {
    const input =
      typeof part === 'number'
        ? 'color=c=0x' +
          p.background.slice(1, 7) +
          ':s=' +
          width +
          'x' +
          height +
          ':r=' +
          num(p.fps) +
          ',trim=end_frame=' +
          part +
          ',setsar=1,format=rgba,' +
          graphicsColors +
          ',format=yuv420p'
        : video(part, width, height)
    filters.push(input + '[base' + i + ']')
  }
  let composite = '[base0]'
  if (parts.length > 1) {
    filters.push(
      parts.map((_, i) => '[base' + i + ']').join('') +
        'concat=n=' +
        parts.length +
        ':v=1:a=0,settb=expr=1/' +
        num(p.fps) +
        ',setpts=N[assembled]',
    )
    composite = '[assembled]'
  }
  for (const [idx, layer] of overlays.entries()) {
    const c = layer.clip
    const first = Math.max(start, c.start) - start,
      last = Math.min(end, c.start + c.duration) - start
    const enabled =
      ":enable='between(t," + num((first - 0.49) / p.fps) + ',' + num((last - 0.51) / p.fps) + ")'"
    const board = createCanvas(width, height)
    const ctx = board.getContext('2d')
    const transparent = { ...p, background: '#00000000' }
    const draw = (source?: Surface) =>
      paint(ctx as unknown as Context, transparent, c.start, [layer], () => source, { captions })
    if (c.kind !== 'video') {
      let source: Surface | undefined
      const key = c.kind === 'image' ? c.assetId : c.emblem
      if (key) {
        const asset = assets.get(key)!
        const img = await loadImage(join(dir, asset.proxy ?? asset.file))
        source = { image: img as unknown as CanvasImageSource, width: img.width, height: img.height }
      }
      draw(source)
      filters.push(composite + (await colorPlate(board)) + 'overlay=0:0' + enabled + '[layer' + idx + ']')
    } else {
      const sx = width / p.width,
        sy = height / p.height
      const w = even(c.width! * sx),
        h = even(c.height! * sy)
      const x = Math.round(((c.x ?? p.width / 2) * sx - w / 2) / 2) * 2
      const y = Math.round(((c.y ?? p.height / 2) * sy - h / 2) / 2) * 2
      const prefix = 'overlay' + idx
      if (c.shadow || c.strokeWidth) {
        const dummy = createCanvas(2, 2)
        dummy.getContext('2d').fillRect(0, 0, 2, 2)
        draw({ image: dummy as unknown as CanvasImageSource, width: 2, height: 2 })
        filters.push(composite + (await colorPlate(board)) + 'overlay=0:0' + enabled + '[' + prefix + 'bg]')
        composite = '[' + prefix + 'bg]'
      }
      let stream = video(c, w, h) + ',setpts=PTS+' + num(first / p.fps) + '/TB'
      if (c.mask === 'ellipse' || c.radius || c.strokeWidth) {
        const mask = createCanvas(w, h),
          mc = mask.getContext('2d')
        const stroke = Math.min((c.strokeWidth ?? 0) * sx, Math.min(w, h) / 2 - 0.1)
        mc.fillStyle = '#000000'
        mc.fillRect(0, 0, w, h)
        mc.fillStyle = '#ffffff'
        mc.beginPath()
        if (c.mask === 'ellipse') mc.ellipse(w / 2, h / 2, w / 2 - stroke, h / 2 - stroke, 0, 0, Math.PI * 2)
        else
          mc.roundRect(
            stroke,
            stroke,
            w - stroke * 2,
            h - stroke * 2,
            Math.max(0, (c.radius ?? 0) * sx - stroke),
          )
        mc.fill()
        filters.push((await plate(mask)) + 'format=gray[' + prefix + 'mask]')
        stream += ',format=yuva420p[' + prefix + 'color];[' + prefix + 'color][' + prefix + 'mask]alphamerge'
      }
      filters.push(stream + '[' + prefix + ']')
      filters.push(composite + '[' + prefix + ']overlay=' + x + ':' + y + enabled + '[layer' + idx + ']')
    }
    composite = '[layer' + idx + ']'
  }
  if (overlay) {
    // The pipe carries a new transparent graphic only when a frame changes.
    // For video effects it carries the complete composited frame until the
    // decoder can resume producing the unchanged recording on its own.
    inputs.push(
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-video_size',
      width + 'x' + height,
      '-framerate',
      num(p.fps),
      '-i',
      'pipe:0',
    )
    filters.push(
      '[' + count++ + ":v:0]setpts='" + overlay.pts + "'," + graphicsColors + ',format=yuva420p[graphics]',
    )
    filters.push(composite + '[graphics]overlay=0:0:eof_action=repeat[decorated]')
    composite = '[decorated]'
  }
  filters.push(composite + 'fps=' + num(p.fps) + ',trim=end_frame=' + (end - start) + '[picture]')
  const graph = filters.join(';')
  let filter = ['-filter_complex', graph]
  if (graph.length > 7000) {
    await mkdir(temp, { recursive: true })
    const path = join(temp, 'picture.txt')
    await writeFile(path, graph)
    filter = ['-/filter_complex', path]
  }
  return {
    inputs,
    count,
    graph: ['-filter_complex_threads', '4', ...filter, '-map', '[picture]'],
    pipeline: overlay ? 'sparse' : 'native',
    overlay,
  }
}
