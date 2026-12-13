import { evaluate, type Pose, type Layer } from './animation'
import { type Clip, type Timeline } from './model'
export type Context = CanvasRenderingContext2D
export type Surface = { image: CanvasImageSource; width: number; height: number }
export type Lookup = (asset: string, clip: Clip) => Surface | undefined
type PaintOptions = { captions?: boolean; quality?: 'low' | 'medium' | 'high' }
const tau = 2 * Math.PI
const rad = Math.PI / 180
function box(ctx: Context, x: number, y: number, w: number, h: number, r: number, ellipse = false) {
  ctx.beginPath()
  if (ellipse) ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, tau)
  else if (r) ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2))
  else ctx.rect(x, y, w, h)
}
function setColor(ctx: Context, c: Clip, p: Pose) {
  if (!c.gradient) {
    ctx.fillStyle = c.color ?? '#ffffff'
    return
  }
  const a = (c.gradientAngle ?? 90) * rad
  const x = (Math.cos(a) * p.width) / 2,
    y = (Math.sin(a) * p.height) / 2
  const gradient = ctx.createLinearGradient(-x, -y, x, y)
  gradient.addColorStop(0, c.color ?? '#ffffff')
  gradient.addColorStop(1, c.gradient)
  ctx.fillStyle = gradient
}
function shape(ctx: Context, c: Clip, p: Pose) {
  const { width: w, height: h, radius: r } = p
  setColor(ctx, c, p)
  ctx.strokeStyle = c.stroke ?? c.color ?? '#ffffff'
  ctx.lineWidth = c.strokeWidth ?? Math.min(w, h) * 0.08
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  ctx.beginPath()
  switch (c.shape) {
    case 'arrow':
    case 'line': {
      ctx.moveTo(-w / 2, 0)
      ctx.lineTo(w / 2, 0)
      if (c.shape === 'arrow') {
        ctx.moveTo(w / 2 - h / 2, -h / 2)
        ctx.lineTo(w / 2, 0)
        ctx.lineTo(w / 2 - h / 2, h / 2)
      }
      ctx.stroke()
      return
    }
    case 'triangle':
      ctx.moveTo(0, -h / 2)
      ctx.lineTo(w / 2, h / 2)
      ctx.lineTo(-w / 2, h / 2)
      ctx.closePath()
      break
    case 'star':
      for (let i = 0; i < 10; i++) {
        const r = i % 2 ? 0.23 : 0.5
        const a = (tau * i) / 10
        ctx.lineTo(w * r * Math.sin(a), -h * r * Math.cos(a))
      }
      ctx.closePath()
      break
    case 'ellipse':
    case 'ring':
      ctx.ellipse(0, 0, w / 2, h / 2, 0, 0, tau)
      break
    default:
      box(ctx, -w / 2, -h / 2, w, h, r)
  }
  if (c.shape !== 'ring') ctx.fill()
  if (c.shape === 'ring' || c.strokeWidth || c.stroke) ctx.stroke()
}
function media(ctx: Context, c: Clip, p: Pose, s: Surface) {
  const { width: w, height: h } = p
  let x = 0,
    y = 0,
    sw = s.width,
    sh = s.height
  if (c.crop) {
    x = sw * c.crop.left
    y = sh * c.crop.top
    sw *= 1 - c.crop.left - c.crop.right
    sh *= 1 - c.crop.top - c.crop.bottom
  }
  let dw = w,
    dh = h
  if (c.fit === 'contain') {
    const scale = Math.min(w / sw, h / sh)
    dw = sw * scale
    dh = sh * scale
  } else if (c.fit !== 'stretch') {
    const scale = Math.max(w / sw, h / sh)
    x += (sw - w / scale) * p.panX
    y += (sh - h / scale) * p.panY
    sw = w / scale
    sh = h / scale
  }
  const dx = -w / 2 + (w - dw) * p.panX,
    dy = -h / 2 + (h - dh) * p.panY
  if (p.radius || c.mask === 'ellipse') {
    box(ctx, dx, dy, dw, dh, p.radius, c.mask === 'ellipse')
    if (p.shadow) {
      ctx.fillStyle = c.background ?? '#111111'
      ctx.fill()
      ctx.shadowColor = 'transparent'
    }
    ctx.clip()
  }
  ctx.drawImage(s.image, x, y, sw, sh, dx, dy, dw, dh)
  if (c.strokeWidth && c.stroke) {
    box(ctx, dx, dy, dw, dh, p.radius, c.mask === 'ellipse')
    ctx.strokeStyle = c.stroke
    ctx.lineWidth = c.strokeWidth * 2
    ctx.stroke()
  }
}
function wrap(ctx: Context, line: string, width: number, allowed: boolean) {
  if (!allowed || ctx.measureText(line).width <= width) return [line]
  const lines: string[] = []
  let current = ''
  for (const word of line.split(/\s+/)) {
    const test = current ? current + ' ' + word : word
    if (current && ctx.measureText(test).width > width) {
      lines.push(current)
      current = word
    } else current = test
  }
  return [...lines, current]
}
function title(ctx: Context, c: Clip, p: Pose, lookup: Lookup) {
  const caption = c.kind === 'caption'
  const font =
    (c.font ?? 'Inter') === 'Inter' && typeof document === 'undefined'
      ? 'Inter' + (c.weight ?? 600)
      : (c.font ?? 'Inter')
  ctx.font = (c.weight ?? 600) + ' ' + p.size + 'px ' + font
  ctx.letterSpacing = p.spacing + 'px'
  ctx.textBaseline = 'middle'
  ctx.textAlign = c.align ?? 'center'
  const text = c.text ?? ''
  const visible =
    p.reveal < 1
      ? Array.from(text)
          .slice(0, Math.round(Array.from(text).length * p.reveal))
          .join('')
      : text
  const lines = visible.split('\n').flatMap((l) => wrap(ctx, l, p.width, c.wrap !== false))
  const line = p.size * (c.lineHeight ?? 1.15)
  const x = c.align === 'left' ? -p.width / 2 : c.align === 'right' ? p.width / 2 : 0
  const pad = c.padding ?? p.size * 0.3
  const bg = c.background ?? (caption ? '#08090bdf' : undefined)
  if (bg) {
    const w = Math.min(p.width, Math.max(...lines.map((t) => ctx.measureText(t).width)))
    const h = line * lines.length
    const left = c.align === 'left' ? x : c.align === 'right' ? x - w : -w / 2
    box(ctx, left - pad, -h / 2 - pad * 0.5, w + pad * 2, h + pad, p.radius || pad * 0.52)
    ctx.fillStyle = bg
    ctx.fill()
  }
  if (c.emblem) {
    const emblem = lookup(c.emblem, c)
    if (emblem) {
      const w = c.emblemWidth ?? p.size,
        h = (w * emblem.height) / emblem.width
      ctx.drawImage(emblem.image, -w / 2, (-lines.length * line) / 2 - (c.emblemGap ?? p.size * 0.1) - h, w, h)
    }
  }
  setColor(ctx, c, p)
  const y = (-(lines.length - 1) * line) / 2
  for (let i = 0; i < lines.length; i++) {
    if (c.stroke && c.strokeWidth) {
      ctx.lineJoin = 'round'
      ctx.strokeStyle = c.stroke
      ctx.lineWidth = c.strokeWidth
      ctx.strokeText(lines[i], x, y + i * line, p.width)
    }
    ctx.fillText(lines[i], x, y + i * line, p.width)
  }
}
function cursor(ctx: Context, c: Clip, p: Pose) {
  ctx.scale(p.width / 60, p.height / 60)
  ctx.beginPath()
  ctx.moveTo(0, 0)
  ctx.lineTo(6, 50)
  ctx.lineTo(18, 38)
  ctx.lineTo(28, 57)
  ctx.lineTo(38, 51)
  ctx.lineTo(28, 33)
  ctx.lineTo(45, 31)
  ctx.closePath()
  ctx.lineJoin = 'round'
  ctx.strokeStyle = c.stroke ?? '#ffffff'
  ctx.lineWidth = c.strokeWidth ?? 5
  ctx.stroke()
  ctx.fillStyle = c.color ?? '#0b0b0f'
  ctx.fill()
}
function spotlight(ctx: Context, c: Clip, p: Pose, t: Timeline) {
  const full = ((Math.max(t.width, t.height) + Math.abs(p.x) + Math.abs(p.y)) * 2) / (p.scale || 1)
  box(ctx, -p.width / 2, -p.height / 2, p.width, p.height, p.radius, c.mask === 'ellipse')
  ctx.rect(-full, -full, full * 2, full * 2)
  ctx.fillStyle = c.color ?? '#05070d9e'
  ctx.fill('evenodd')
  if (c.strokeWidth) {
    box(ctx, -p.width / 2, -p.height / 2, p.width, p.height, p.radius, c.mask === 'ellipse')
    ctx.strokeStyle = c.stroke ?? '#ffffff'
    ctx.lineWidth = c.strokeWidth
    ctx.stroke()
  }
}
export function paint(
  ctx: Context,
  t: Timeline,
  frame: number,
  layers: Layer[],
  lookup: Lookup,
  options: PaintOptions = {},
) {
  const sx = ctx.canvas.width / t.width,
    sy = ctx.canvas.height / t.height
  ctx.setTransform(sx, 0, 0, sy, 0, 0)
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
  if (t.background.length > 7) ctx.clearRect(0, 0, t.width, t.height)
  ctx.fillStyle = t.background
  ctx.fillRect(0, 0, t.width, t.height)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = options.quality ?? 'medium'
  for (const { clip: c, track } of layers) {
    if (c.kind === 'audio' || (c.kind === 'caption' ? !(options.captions ?? !track.hidden) : track.hidden))
      continue
    const p = evaluate(c, t, frame)
    if (p.opacity <= 0 || p.scale <= 0 || p.wipe <= 0) continue
    ctx.save()
    ctx.translate(p.x, p.y)
    ctx.rotate(p.rotation * rad)
    ctx.scale(c.flipX ? -p.scale : p.scale, c.flipY ? -p.scale : p.scale)
    ctx.globalAlpha = p.opacity
    if (c.blend) ctx.globalCompositeOperation = c.blend
    if (p.shadow) {
      ctx.shadowBlur = p.shadow * sx
      ctx.shadowOffsetY = (c.shadowY ?? p.shadow * 0.28) * sy
      ctx.shadowColor = c.shadowColor ?? '#04031080'
    }
    const filters = []
    if (p.blur > 0) filters.push('blur(' + p.blur * sx + 'px)')
    if (p.brightness !== 1) filters.push('brightness(' + p.brightness + ')')
    if (p.contrast !== 1) filters.push('contrast(' + p.contrast + ')')
    if (p.saturation !== 1) filters.push('saturate(' + p.saturation + ')')
    if (p.hue) filters.push('hue-rotate(' + p.hue + 'deg)')
    if (filters.length) ctx.filter = filters.join(' ')
    if (p.wipe < 1) {
      box(ctx, -p.width / 2, -t.height, p.width * p.wipe, t.height * 2, 0)
      ctx.clip()
    }
    switch (c.kind) {
      case 'shape':
        shape(ctx, c, p)
        break
      case 'spotlight':
        spotlight(ctx, c, p, t)
        break
      case 'cursor':
        cursor(ctx, c, p)
        break
      case 'obscure':
        box(ctx, -p.width / 2, -p.height / 2, p.width, p.height, p.radius, c.mask === 'ellipse')
        ctx.clip()
        ctx.resetTransform()
        ctx.drawImage(ctx.canvas, 0, 0)
        break
      case 'caption':
      case 'text':
        title(ctx, c, p, lookup)
        break
      case 'image':
      case 'video': {
        const surface = lookup(c.assetId!, c)
        if (surface) media(ctx, c, p, surface)
        break
      }
    }
    ctx.restore()
  }
  ctx.resetTransform()
}
