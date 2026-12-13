import { useState, type PointerEvent } from 'react'
import { ArrowUpRight, Check, CornerUpLeft, Pencil, Pin, Square, X } from 'lucide-react'
import type { Annotation } from '../core/model'
import { clamp } from '../core/primitives'
import { Divider, IconButton } from './common'
import './ink.css'
type InkProps = {
  view: { width: number; height: number }
  frame: number
  saved?: Annotation[]
  draw: Annotation['type'] | null
  toggleDraw: (type: Annotation['type'] | null) => void
  annotations: Annotation[]
  setAnnotations: (items: Annotation[]) => void
  ink: string
  setInk: (color: string) => void
  inkFrame: number | null
  setInkFrame: (frame: number) => void
  clearAnnotations: () => void
  pause: () => void
  focus: () => void
}
function Drawing({ value, width, height }: { value: Annotation; width: number; height: number }) {
  const pts = value.points.map(([x, y]) => [x * width, y * height])
  const [[x1, y1]] = pts,
    [x2, y2] = pts.at(-1)!
  const thickness = (value.width ?? 0.005) * height
  const attributes = { fill: 'none', stroke: value.color, strokeWidth: thickness }
  if (value.type === 'pin')
    return (
      <g transform={'translate(' + x1 + ' ' + y1 + ') scale(' + height / 720 + ')'}>
        <path
          d="M0 0 C-4 -6 -15 -16 -15 -26 a15 15 0 1 1 30 0 C15 -16 4 -6 0 0Z"
          fill={value.color}
          stroke="#fff"
          strokeWidth="2"
        />
        <circle cx="0" cy="-26" r="5.5" fill="white" />
      </g>
    )
  if (value.type === 'rectangle')
    return (
      <rect
        x={Math.min(x1, x2)}
        y={Math.min(y1, y2)}
        width={Math.abs(x1 - x2)}
        height={Math.abs(y1 - y2)}
        rx={thickness * 1.5}
        {...attributes}
      />
    )
  if (value.type === 'arrow') {
    const angle = Math.atan2(y2 - y1, x2 - x1),
      length = thickness * 6.5
    return (
      <g {...attributes}>
        <line x1={x1} y1={y1} x2={x2} y2={y2} />
        <path
          d={
            'M ' +
            (x2 - length * Math.cos(angle - 0.55)) +
            ' ' +
            (y2 - length * Math.sin(angle - 0.55)) +
            ' L ' +
            x2 +
            ' ' +
            y2 +
            ' L ' +
            (x2 - length * Math.cos(angle + 0.55)) +
            ' ' +
            (y2 - length * Math.sin(angle + 0.55))
          }
        />
      </g>
    )
  }
  return pts.length === 1 ? (
    <circle cx={x1} cy={y1} r={thickness} fill={value.color} />
  ) : (
    <polyline points={pts.map((p) => p.join(',')).join(' ')} {...attributes} />
  )
}
export function InkOverlay({
  view,
  frame,
  saved,
  draw,
  toggleDraw,
  annotations,
  setAnnotations,
  ink,
  setInk,
  inkFrame,
  setInkFrame,
  clearAnnotations,
  pause,
  focus,
}: InkProps) {
  const [stroke, setStroke] = useState<Annotation | null>(null)
  if (!draw && !saved?.length && (!annotations.length || frame !== inkFrame)) return null
  function point(e: PointerEvent<SVGSVGElement>): [number, number] {
    const rect = e.currentTarget.getBoundingClientRect()
    return [
      clamp((e.clientX - rect.left) / rect.width, 0, 1),
      clamp((e.clientY - rect.top) / rect.height, 0, 1),
    ]
  }
  return (
    <>
      <svg
        className={'draw-layer' + (draw ? ' drawing' : '')}
        viewBox={'0 0 ' + view.width + ' ' + view.height}
        strokeLinecap="round"
        strokeLinejoin="round"
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => {
          if (!draw || annotations.length >= 64) return
          e.stopPropagation()
          e.currentTarget.setPointerCapture(e.pointerId)
          pause()
          if (!annotations.length) setInkFrame(frame)
          setStroke({ type: draw, color: ink, points: [point(e)] })
        }}
        onPointerMove={(e) => {
          if (!stroke || !e.currentTarget.hasPointerCapture(e.pointerId)) return
          const pt = point(e)
          setStroke({
            ...stroke,
            points:
              stroke.type === 'pin'
                ? [pt]
                : stroke.type === 'pen'
                  ? stroke.points.length < 4096
                    ? [...stroke.points, pt]
                    : stroke.points
                  : [stroke.points[0], pt],
          })
        }}
        onPointerUp={(_e) => {
          if (stroke) {
            setAnnotations([...annotations, stroke])
            setStroke(null)
            focus()
          }
        }}
        onPointerCancel={() => setStroke(null)}
      >
        {[...(saved ?? []), ...(frame === inkFrame ? annotations : []), ...(stroke ? [stroke] : [])].map(
          (v, i) => (
            <Drawing key={i} value={v} width={view.width} height={view.height} />
          ),
        )}
      </svg>
      {draw && (
        <div className="ink-tools" onClick={(e) => e.stopPropagation()}>
          {(
            [
              ['pen', Pencil, 'Draw'],
              ['arrow', ArrowUpRight, 'Arrow'],
              ['rectangle', Square, 'Rectangle'],
              ['pin', Pin, 'Pin'],
            ] as const
          ).map(([value, Icon, label]) => (
            <IconButton
              label={label}
              icon={Icon}
              size={16}
              active={draw === value}
              key={value}
              onClick={() => toggleDraw(value)}
            />
          ))}
          <Divider />
          {['#ff7857', '#ffcf53', '#75deb2', '#8bafff', '#ffffff'].map((color) => (
            <button
              key={color}
              aria-label={'Ink ' + color}
              className={'ink' + (color === ink ? ' chosen' : '')}
              style={{ background: color }}
              onClick={() => setInk(color)}
            />
          ))}
          <Divider />
          <IconButton
            label="Undo stroke"
            icon={CornerUpLeft}
            size={16}
            disabled={!annotations.length}
            onClick={() => setAnnotations(annotations.slice(0, -1))}
          />
          <IconButton label="Discard drawing" icon={X} size={16} onClick={clearAnnotations} />
          <IconButton
            className="complete-draw"
            label="Finish drawing"
            icon={Check}
            size={16}
            onClick={() => {
              toggleDraw(null)
              focus()
            }}
          />
        </div>
      )}
    </>
  )
}
