import { createCanvas, loadImage, type SKRSContext2D, type Image } from '@napi-rs/canvas'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { ease } from '../src/core/animation'
import { completion, ffmpeg, launch, quiet, root } from '../src/node/platform'

type Ctx = SKRSContext2D
const tau = 2 * Math.PI
function rect(c: Ctx, x: number, y: number, w: number, h: number, color: string, r = 0, stroke?: string) {
  c.beginPath()
  c.roundRect(x, y, w, h, r)
  c.fillStyle = color
  c.fill()
  if (stroke) {
    c.strokeStyle = stroke
    c.lineWidth = 1.5
    c.stroke()
  }
}
function text(
  c: Ctx,
  value: string,
  x: number,
  y: number,
  size: number,
  color: string,
  weight = 500,
  spacing = -0.4,
) {
  c.font = weight + ' ' + size + 'px Inter' + weight
  c.fillStyle = color
  c.textBaseline = 'middle'
  c.letterSpacing = spacing + 'px'
  c.fillText(value, x, y)
}
function line(c: Ctx, x: number, y: number, x2: number, y2: number, color: string, w = 1.6) {
  c.beginPath()
  c.moveTo(x, y)
  c.lineTo(x2, y2)
  c.strokeStyle = color
  c.lineWidth = w
  c.stroke()
}
function dot(c: Ctx, x: number, y: number, r: number, color: string) {
  c.beginPath()
  c.arc(x, y, r, 0, tau)
  c.fillStyle = color
  c.fill()
}
function avatar(c: Ctx, faces: Image, x: number, y: number, i: number, size = 42) {
  c.save()
  c.beginPath()
  c.arc(x, y, size / 2, 0, tau)
  c.clip()
  c.drawImage(
    faces,
    ((i % 2) * faces.width) / 2,
    ((Math.floor(i / 2) % 2) * faces.height) / 2,
    faces.width / 2,
    faces.height / 2,
    x - size / 2,
    y - size / 2,
    size,
    size,
  )
  c.restore()
}
export function logo(c: Ctx, x: number, y: number, w: number, color: string) {
  c.save()
  c.translate(x, y)
  c.scale(w / 160, w / 160)
  // A rising sun made of eleven individually tapered rays.
  c.fillStyle = color
  for (let i = 0; i < 13; i++) {
    const angle = (Math.PI * i) / 12
    c.save()
    c.translate(80, 81)
    c.rotate(-angle)
    c.beginPath()
    c.roundRect(23, -5, 56, 10, 5)
    c.fill()
    c.restore()
  }
  c.beginPath()
  c.arc(80, 81, 12, Math.PI, tau)
  c.fill()
  c.restore()
}
export async function brand(file: string) {
  const canvas = createCanvas(640, 348)
  logo(canvas.getContext('2d'), 0, 0, 640, '#ffffff')
  await writeFile(file, await canvas.encode('png'))
}
const members = ['Sofia Bennett', 'Leo Chen', 'Jade Ellis', 'Adam Klein']
const work = ['Product launch', 'Design system', 'Spring campaign', 'User research', 'Release notes']
const tasks = [
  'Plan launch sequence',
  'Write campaign brief',
  'Review prototypes',
  'Finalize illustrations',
  'Publish launch page',
  'Test the onboarding flow',
  'Prepare demo',
  'Record walkthrough',
]
const colors = ['#8373ed', '#eda06a', '#3dbfa9', '#549cef', '#e48da6']
function interfaceFrame(c: Ctx, faces: Image, scene: number, time: number) {
  const dark = scene === 1 || scene === 3
  const bg = dark ? '#171820' : '#ffffff',
    side = dark ? '#20212b' : '#fafafc',
    fg = dark ? '#f7f7fc' : '#252637',
    muted = dark ? '#a3a5ba' : '#7b7f90',
    divider = dark ? '#343442' : '#e7e8ee',
    card = dark ? '#272833' : '#ffffff',
    accent = dark ? '#ac9bff' : '#735fe1'
  const W = 1610,
    H = 777
  c.save()
  const t = ease(time / 0.75, 'ease-out')
  const zoom = 0.97 + 0.03 * t + (0.018 * time) / 7
  c.translate(960, 610 + (1 - t) * 116)
  c.scale(zoom, zoom)
  c.translate(-W / 2, -H / 2)
  c.shadowBlur = 75
  c.shadowOffsetY = 32
  c.shadowColor = '#16122742'
  rect(c, 0, 0, W, H, bg, 28)
  c.shadowColor = 'transparent'
  c.beginPath()
  c.roundRect(0, 0, W, H, 28)
  c.clip()
  rect(c, 0, 0, 290, H, side)
  line(c, 290, 0, 290, H, divider)
  logo(c, 29, 29, 51, accent)
  text(c, 'Horizon', 91, 46, 30, fg, 700, -1.2)
  rect(c, 25, 100, 238, 43, bg, 10, divider)
  text(c, 'Search', 76, 123, 18, muted)
  c.beginPath()
  c.arc(50, 120, 7, 0, tau)
  c.strokeStyle = muted
  c.lineWidth = 2.4
  c.stroke()
  line(c, 55, 125, 61, 131, muted, 2.4)
  const tabs = ['Overview', 'My tasks', 'Inbox', 'Projects', 'Timeline', 'Updates']
  for (const [i, item] of tabs.entries()) {
    const y = 193 + i * 54
    const active = [0, 3, 4, 5][scene] === i
    if (active) rect(c, 21, y - 22, 244, 46, dark ? '#383453' : '#eeebff', 10)
    rect(c, 41, y - 9, 18, 18, active ? accent : divider, 5)
    text(c, item, 77, y + 1, 21, active ? accent : muted, active ? 600 : 500)
  }
  text(c, 'FAVORITES', 38, 555, 15, muted, 600, 1.4)
  for (let i = 0; i < 3; i++) {
    dot(c, 50, 603 + i * 48, 7, colors[i])
    text(c, work[i], 77, 603 + i * 48, 19, fg)
  }
  const x0 = 339
  text(c, ['Workspace', 'Projects', 'Projects', 'Workspace'][scene], x0, 46, 19, muted)
  text(c, '/', 474, 46, 19, divider)
  text(c, ['Overview', 'Product launch', 'Timeline', 'Team updates'][scene], 495, 46, 19, fg)
  for (let i = 3; i >= 0; i--) avatar(c, faces, 1390 + 32 * i, 46, i, 39)
  rect(c, 1515, 26, 48, 40, dark ? '#35364a' : '#efeff7', 12)
  text(c, '+', 1531, 47, 24, accent, 600)
  line(c, 290, 88, W, 88, divider)
  const title = ['Good morning, Sofia', 'Product launch', 'Project timeline', 'Team updates'][scene]
  text(c, title, x0, 157, 43, fg, 600, -1.65)
  rect(c, 1393, 130, 166, 52, accent, 13)
  text(c, scene === 3 ? 'New update' : '+   New task', 1415, 158, 21, dark ? '#24213e' : '#ffffff', 600)
  if (scene === 0) {
    for (let i = 0; i < 3; i++) {
      const x = x0 + i * 414,
        y = 229
      rect(c, x, y, 393, 157, i === 0 ? '#f3efff' : i === 1 ? '#fff2e7' : '#e5f8f4', 20)
      text(c, ['Open tasks', 'In progress', 'Completed'][i], x + 25, y + 39, 22, fg)
      text(c, ['24', '12', '86'][i], x + 24, y + 101, 51, fg, 600, -2)
      for (let j = 0; j < 12; j++) {
        const h =
          (28 + 42 * Math.abs(Math.cos(j * 2.52 + i * 0.9)) + j * 2.25) *
          ease((time - 0.2 - j * 0.055) / 0.9, 'ease-out')
        rect(c, x + 146 + j * 18, y + 130 - h, 12, h, colors[i], 6)
      }
    }
    text(c, 'Active projects', x0, 451, 29, fg, 600, -0.8)
    for (let i = 0; i < 4; i++) {
      const y = 520 + i * 71
      line(c, x0, y - 36, 1552, y - 36, divider)
      rect(c, x0, y - 19, 38, 38, colors[i], 11)
      text(c, work[i], x0 + 59, y, 21, fg, 600)
      text(c, ['Jun 12', 'Jun 24', 'Jul 08', 'Jul 18'][i], 827, y, 20, muted)
      for (let j = 0; j < 3; j++) avatar(c, faces, 1010 + j * 26, y, j + i, 36)
      rect(c, 1195, y - 6, 260, 12, divider, 6)
      rect(
        c,
        1195,
        y - 6,
        260 * [0.78, 0.44, 0.62, 0.35][i] * ease((time - 0.55 - i * 0.15) / 1.25, 'ease-out'),
        12,
        colors[i],
        6,
      )
      text(c, ['78%', '44%', '62%', '35%'][i], 1487, y, 20, fg)
    }
  }
  if (scene === 1) {
    const move = ease((time - 2.4) / 1.05, 'ease-in-out')
    function taskCard(x: number, y: number, i: number) {
      rect(c, x, y, 376, 171, card, 19, divider)
      rect(c, x + 20, y + 20, 107, 30, colors[i % 5] + '36', 8)
      text(
        c,
        ['Design', 'Marketing', 'Product', 'Design', 'Product'][i % 5],
        x + 31,
        y + 35,
        17,
        colors[i % 5],
        600,
      )
      text(c, tasks[i], x + 20, y + 82, 23, fg, 600, -0.65)
      avatar(c, faces, x + 40, y + 133, i, 38)
      text(c, 'Jun ' + (10 + i * 2), x + 72, y + 134, 18, muted)
      dot(c, x + 325, y + 132, 3, muted)
      dot(c, x + 335, y + 132, 3, muted)
      dot(c, x + 345, y + 132, 3, muted)
    }
    for (let i = 0; i < 3; i++) {
      const x = x0 + 418 * i
      dot(c, x + 10, 240, 8, colors[1 + i])
      text(c, ['To do', 'In progress', 'Complete'][i], x + 32, 240, 23, fg, 600)
      text(c, '+', x + 345, 240, 29, muted)
      for (let j = 0; j < 3; j++) {
        if (i === 0 && j === 0) continue
        taskCard(x, 285 + j * 190 + (i === 0 ? -1 : i === 1 ? 1 : 0) * 190 * move, Math.min(7, i * 3 + j))
      }
    }
    c.shadowBlur = 32
    c.shadowColor = '#08091a70'
    taskCard(x0 + 418 * move, 285 - Math.sin(Math.PI * move) * 35, 0)
    c.shadowColor = 'transparent'
  }
  if (scene === 2) {
    const days = ['Mon 10', 'Tue 11', 'Wed 12', 'Thu 13', 'Fri 14', 'Sat 15', 'Sun 16']
    for (let i = 0; i < 7; i++) {
      const x = x0 + i * 175
      text(c, days[i], x + 48, 250, 19, i === 2 ? accent : muted)
      if (i > 0) line(c, x, 285, x, 777, divider)
      if (i > 4) rect(c, x + 1, 286, 174, 500, '#f7f8fc')
      line(c, x0, 286 + 84 * i, 1563, 286 + 84 * i, divider)
    }
    for (let i = 0; i < 5; i++) {
      const x = x0 + [0, 99, 302, 378, 571][i],
        y = 316 + 86 * i
      const w = [374, 470, 381, 456, 400][i] + (i === 2 ? 284 * ease((time - 2.6) / 1.26, 'ease-in-out') : 0)
      rect(c, x, y, w, 56, colors[i] + '26', 10)
      rect(c, x, y, 7, 56, colors[i], 4)
      text(c, tasks[i], x + 20, y + 29, 20, fg, 500)
      avatar(c, faces, x + w - 33, y + 28, i + 1, 34)
    }
    const cursorX = 778 + time * 26
    line(c, cursorX, 281, cursorX, 790, accent, 2)
    dot(c, cursorX, 281, 6, accent)
  }
  if (scene === 3) {
    const post = ease((time - 2.3) / 0.8, 'ease-in-out')
    const messages = [
      'The launch page is ready for review.',
      'Just shared the final walkthrough with the team.',
      'All illustrations are approved. Nice work!',
      'Our release is on track for Thursday.',
    ]
    for (let i = 3; i >= 0; i--) {
      if (i === 0 && !post) continue
      c.globalAlpha = i === 0 ? post : 1
      const y = 229 + (i - 1 + post) * 166
      rect(c, x0, y, 1214, 147, card, 18, divider)
      avatar(c, faces, x0 + 58, y + 52, i, 62)
      text(c, members[i], x0 + 110, y + 42, 23, fg, 600)
      text(c, messages[i], x0 + 110, y + 91, 25, fg, 400)
      text(c, ['Just now', '12 min', '23 min', '1 hr'][i], 1420, y + 42, 18, muted)
      rect(c, 1415, y + 77, 94, 36, '#41385a', 13)
      text(c, '+  ' + (i + 2), 1443, y + 96, 18, '#cbb9fa')
      c.globalAlpha = 1
    }
  }
  const movement = ease((time - 2.4) / 1.05, 'ease-in-out'),
    into = ease((time - 0.9) / 0.9, 'ease-in-out')
  const target = [
    [1240, 521],
    [582 + 418 * movement, 383 - Math.sin(Math.PI * movement) * 35],
    [1020 + 284 * ease((time - 2.6) / 1.26, 'ease-in-out'), 523],
    [1497, 171],
  ][scene]
  c.translate(825 + (target[0] - 825) * into, 651 + (target[1] - 651) * into)
  const pulse = (time - 2.18) / 0.53
  if (pulse > 0 && pulse < 1) {
    c.globalAlpha = 1 - pulse
    c.lineWidth = 4
    c.beginPath()
    c.arc(0, 0, 8 + 42 * pulse, 0, tau)
    c.strokeStyle = accent
    c.stroke()
    c.globalAlpha = 1
  }
  c.beginPath()
  c.moveTo(0, 0)
  c.lineTo(4, 39)
  c.lineTo(13, 29)
  c.lineTo(21, 44)
  c.lineTo(28, 40)
  c.lineTo(20, 26)
  c.lineTo(34, 25)
  c.closePath()
  c.lineJoin = 'round'
  c.strokeStyle = '#fff'
  c.lineWidth = 4
  c.stroke()
  c.fillStyle = '#181626'
  c.fill()
  c.restore()
}
export async function product(scene: number, duration: number, output: string) {
  const faces = await loadImage(join(root, 'public', 'brand', 'team.png'))
  const canvas = createCanvas(1600, 900)
  const c = canvas.getContext('2d')
  const child = launch(
    ffmpeg,
    [
      ...quiet,
      '-y',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-s',
      '1600x900',
      '-r',
      '30',
      '-i',
      'pipe:0',
      '-c:v',
      'libx264',
      '-crf',
      '15',
      '-g',
      '30',
      '-preset',
      'veryfast',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      output,
    ],
    { stdio: ['pipe', 'ignore', 'pipe'] },
  )
  const done = completion(child, 'Generating sample footage')
  const bg = [
    ['#e3dcfb', '#f5e4e7', '#f6c5a8'],
    ['#25223e', '#554480', '#b28eaf'],
    ['#b1d1f0', '#d5def8', '#f8e2dc'],
    ['#482d53', '#806798', '#d28c78'],
  ][scene]
  for (let frame = 0; frame < duration * 30; frame++) {
    c.setTransform(1600 / 1920, 0, 0, 1600 / 1920, 0, 0)
    const gradient = c.createLinearGradient(300, 0, 1480, 1100)
    bg.forEach((color, i) => gradient.addColorStop(i / 2, color))
    c.fillStyle = gradient
    c.fillRect(0, 0, 1920, 1080)
    interfaceFrame(c, faces, scene, frame / 30)
    if (!child.stdin!.write(canvas.data())) await once(child.stdin!, 'drain')
  }
  child.stdin!.end()
  await done
}
