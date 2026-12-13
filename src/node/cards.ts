import { createCanvas } from '@napi-rs/canvas'
import { type Asset, type Clip, type Project } from '../core/model'
import type { Scene } from '../core/brief'
import { registerFonts } from './render'

type Card = Extract<Scene, { type: 'card' }>
function layout(
  text: string,
  size: number,
  maxWidth: number,
  maxHeight: number,
  weight: number,
  spacing: number,
) {
  const ctx = createCanvas(2, 2).getContext('2d')
  for (;;) {
    ctx.font = weight + ' ' + size + 'px Inter' + weight
    ctx.letterSpacing = spacing * size + 'px'
    const lines: string[] = []
    for (const paragraph of text.split('\n')) {
      let line = ''
      for (const word of paragraph.split(/\s+/)) {
        const next = line ? line + ' ' + word : word
        if (line && ctx.measureText(next).width > maxWidth) {
          lines.push(line)
          line = word
        } else line = next
      }
      lines.push(line)
    }
    const height = lines.length * size * 1.12
    if (size <= 2 || (height <= maxHeight && lines.every((l) => ctx.measureText(l).width <= maxWidth))) {
      return {
        text: lines.join('\n'),
        size,
        spacing: spacing * size,
        lineHeight: 1.12,
        wrap: false,
        block: height,
      }
    }
    size = Math.max(2, Math.floor(size * 0.95))
  }
}
export function cardClips(
  p: Project,
  scene: Card,
  prefix: string,
  start: number,
  duration: number,
  accent: string,
  logo?: Asset,
  backdrop?: Asset,
) {
  registerFonts()
  const { width: w, height: h, fps } = p
  const u = Math.min(w / 1400, h / 1080)
  const px = (v: number) => Math.max(1, Math.round(v * u))
  const range = { start, duration }
  const clips: Clip[] = []
  if (backdrop) {
    clips.push({
      ...range,
      id: prefix + 'backdrop',
      kind: 'image',
      name: 'Backdrop',
      assetId: backdrop.id,
      fit: 'cover',
      keyframes: {
        scale: [
          { frame: 0, value: 1, ease: 'ease' },
          { frame: duration - 1, value: 1.07 },
        ],
      },
    })
    clips.push({
      ...range,
      id: prefix + 'shade',
      kind: 'shape',
      name: 'Contrast',
      shape: 'rectangle',
      color: '#03041925',
      gradient: '#090d21cd',
      gradientAngle: 90,
    })
  } else {
    clips.push({
      ...range,
      id: prefix + 'tint',
      kind: 'shape',
      name: 'Brand glow',
      shape: 'rectangle',
      color: accent.slice(0, 7) + '00',
      gradient: accent.slice(0, 7) + '50',
      gradientAngle: 39,
    })
  }
  const { block: headlineHeight, ...headline } = layout(scene.title, px(119), w * 0.83, h * 0.32, 700, -0.048)
  const { block: subHeight, ...sub } = layout(scene.subtitle ?? '', px(44), w * 0.76, h * 0.18, 500, -0.018)
  const footer = scene.subtitle ? subHeight + px(30) : 0
  const cap = logo ? px(136) : px(53)
  const y = h * 0.495 - (headlineHeight + footer + cap) / 2
  const fadeIn = Math.min(Math.floor(duration / 3), Math.round(fps * 0.53))
  const fadeOut = Math.min(Math.floor(duration / 4), Math.round(fps * 0.25))
  const motion = { fadeIn, fadeOut }
  if (logo) {
    clips.push({
      ...range,
      ...motion,
      id: prefix + 'logo',
      kind: 'image',
      name: 'Logo',
      assetId: logo.id,
      fit: 'contain',
      width: w * 0.4,
      height: px(94),
      x: w / 2,
      y: y + px(50),
      enter: 'zoom',
    })
  } else {
    clips.push({
      ...range,
      ...motion,
      id: prefix + 'accent',
      kind: 'shape',
      name: 'Accent',
      shape: 'rectangle',
      x: w / 2,
      y,
      width: px(96),
      height: px(8),
      color: accent,
      radius: px(4),
      enter: 'wipe',
    })
  }
  clips.push({
    ...range,
    ...motion,
    id: prefix + 'title',
    name: scene.title,
    kind: 'text',
    ...headline,
    width: w * 0.86,
    x: w / 2,
    y: y + cap + headlineHeight / 2,
    enter: 'slide-up',
    weight: 700,
    color: '#ffffff',
    shadow: px(14),
  })
  if (scene.subtitle) {
    const offset = Math.floor(fadeIn * 0.45)
    clips.push({
      ...motion,
      id: prefix + 'subtitle',
      name: scene.subtitle,
      kind: 'text',
      ...sub,
      start: start + offset,
      duration: duration - offset,
      width: w * 0.8,
      x: w / 2,
      y: y + cap + headlineHeight + px(30) + subHeight / 2,
      enter: 'slide-up',
      weight: 500,
      color: '#f3f6ff',
      shadow: px(9),
    })
  }
  return clips
}
