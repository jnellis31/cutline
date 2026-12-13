import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { Check, LoaderCircle, X, type LucideIcon } from 'lucide-react'

export function Logo({ small = false }: { small?: boolean }) {
  return (
    <span className={'wordmark' + (small ? ' small' : '')}>
      <img src="/brand/cutline.svg" alt="" />
      <span>Cutline</span>
    </span>
  )
}
export const avatars: Record<string, string> = {
  'Maya Chen': '0% 0%',
  'Alex Morgan': '100% 0%',
  'Jade Wilson': '0% 100%',
  'Noah Davis': '100% 100%',
}
export function Avatar({
  name,
  size = 30,
  className = '',
  style,
}: {
  name: string
  size?: number
  className?: string
  style?: CSSProperties
}) {
  const photo = avatars[name]
  return (
    <span
      aria-label={name}
      title={name}
      className={'avatar ' + (photo ? 'photo ' : '') + className}
      style={{ width: size, height: size, fontSize: size * 0.38, backgroundPosition: photo, ...style }}
    >
      {!photo &&
        name
          .trim()
          .split(/\s+/)
          .map((s) => s[0])
          .slice(0, 2)
          .join('')
          .toUpperCase()}
    </span>
  )
}
export function Spinner({ size = 16 }: { size?: number }) {
  return <LoaderCircle className="spin" size={size} aria-hidden="true" />
}
type IconProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string
  icon?: LucideIcon
  size?: number
  active?: boolean
}
export function IconButton({
  icon: Icon,
  label,
  className = '',
  size = 17,
  active,
  children,
  ...props
}: IconProps) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className={'icon-btn ' + className + (active ? ' active' : '')}
      {...props}
    >
      {Icon ? <Icon size={size} /> : children}
    </button>
  )
}
export function useDismiss(ref: RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    const onClick = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    document.addEventListener('pointerdown', onClick, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onClick, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [close])
}
type PopProps = {
  label: string
  trigger: ReactNode
  children: ReactNode | ((close: () => void) => ReactNode)
  align?: 'left' | 'right' | 'center'
  side?: 'top' | 'bottom'
  className?: string
  menuClass?: string
  disabled?: boolean
  title?: string
  style?: CSSProperties
}
export function Pop({
  label,
  trigger,
  children,
  align = 'left',
  side = 'bottom',
  className = 'icon-btn',
  menuClass = '',
  disabled,
  title,
  style,
}: PopProps) {
  const [open, setOpen] = useState(false)
  const btn = useRef<HTMLButtonElement>(null),
    menu = useRef<HTMLDivElement>(null)
  const close = () => setOpen(false)
  useLayoutEffect(() => {
    if (!open || !menu.current || !btn.current) return
    const position = () => {
      const a = btn.current?.getBoundingClientRect()
      const b = menu.current?.getBoundingClientRect()
      if (!a || !b) return
      const x =
        align === 'right' ? a.right - b.width : align === 'center' ? a.left + a.width / 2 - b.width / 2 : a.left
      const up =
        side === 'top' ? a.top > b.height + 10 : a.bottom + b.height + 10 > innerHeight && a.top > b.height + 10
      menu.current!.style.left = Math.max(8, Math.min(x, innerWidth - b.width - 8)) + 'px'
      menu.current!.style.top =
        Math.max(8, Math.min(up ? a.top - b.height - 7 : a.bottom + 7, innerHeight - b.height - 8)) + 'px'
    }
    const onClick = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close()
        btn.current?.focus()
      }
      if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
        const items = Array.from(menu.current?.querySelectorAll<HTMLElement>('button:not([disabled]),a') ?? [])
        if (items.length) {
          e.preventDefault()
          const n = items.indexOf(document.activeElement as HTMLElement)
          items[(n + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus()
        }
      }
    }
    position()
    window.addEventListener('resize', position)
    document.addEventListener('pointerdown', onClick, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('resize', position)
      document.removeEventListener('pointerdown', onClick, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open, side, align])
  const parent = btn.current?.closest('.modal-root') ?? document.fullscreenElement ?? document.body
  return (
    <>
      <button
        ref={btn}
        type="button"
        className={className + (open ? ' popped' : '')}
        aria-expanded={open}
        aria-label={label}
        title={title ?? label}
        disabled={disabled}
        onClick={() => setOpen(!open)}
        style={style}
      >
        {trigger}
      </button>
      {open &&
        createPortal(
          <div className={'menu ' + menuClass} ref={menu} onClick={(e) => e.stopPropagation()}>
            {typeof children === 'function' ? children(close) : children}
          </div>,
          parent,
        )}
    </>
  )
}
export function MenuItem({
  icon: Icon,
  children,
  onClick,
  hotkey,
  selected,
  disabled,
  destructive,
}: {
  icon?: LucideIcon
  children: ReactNode
  onClick?: () => void
  hotkey?: string
  selected?: boolean
  disabled?: boolean
  destructive?: boolean
}) {
  return (
    <button
      type="button"
      className={'menu-item' + (destructive ? ' danger' : '')}
      onClick={onClick}
      disabled={disabled}
    >
      {Icon && <Icon size={16} />}
      <span>{children}</span>
      {hotkey && <kbd>{hotkey}</kbd>}
      {selected && <Check size={15} className="accent" />}
    </button>
  )
}
export function Modal({
  title,
  close,
  children,
  width = 460,
  icon: Icon,
  className = '',
}: {
  title: string
  close?: () => void
  children: ReactNode
  width?: number
  icon?: LucideIcon
  className?: string
}) {
  const panel = useRef<HTMLDivElement>(null)
  const closeRef = useRef(close)
  closeRef.current = close
  useEffect(() => {
    const before = document.activeElement as HTMLElement
    const modal = panel.current
    const app = document.getElementById('root')
    const hide = !!(app && modal && !app.contains(modal) && !app.inert)
    if (hide) app.inert = true
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault()
        closeRef.current?.()
      }
      if (e.key === 'Tab') {
        const choices = Array.from(
          modal?.querySelectorAll<HTMLElement>(
            'button:not([disabled]),input:not([disabled]),select,textarea,a[href],[tabindex="0"]',
          ) ?? [],
        ).filter((el) => el.offsetParent)
        const index = choices.indexOf(document.activeElement as HTMLElement)
        if (
          choices.length &&
          (index < 0 || (!e.shiftKey && index === choices.length - 1) || (e.shiftKey && index === 0))
        ) {
          e.preventDefault()
          choices[e.shiftKey ? choices.length - 1 : 0].focus()
        }
      }
    }
    document.addEventListener('keydown', onKey)
    if (modal && !modal.contains(document.activeElement)) modal.focus()
    return () => {
      document.removeEventListener('keydown', onKey)
      if (hide) app.inert = false
      before?.focus?.()
    }
  }, [])
  return createPortal(
    <div
      className="modal-root"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close?.()
      }}
    >
      <div
        className={'modal ' + className}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        ref={panel}
        tabIndex={-1}
        style={{ width }}
      >
        <div className="modal-header">
          {Icon && <Icon size={19} />}
          <h2>{title}</h2>
          {close && <IconButton label="Close" icon={X} onClick={close} />}
        </div>
        {children}
      </div>
    </div>,
    document.fullscreenElement ?? document.body,
  )
}
export function Toggle({
  on,
  label,
  onChange,
  disabled,
}: {
  on: boolean
  label: string
  onChange: (value: boolean) => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      disabled={disabled}
      aria-label={label}
      aria-checked={on}
      className={'toggle' + (on ? ' on' : '')}
      onClick={() => onChange(!on)}
    >
      <span />
    </button>
  )
}
export function Divider() {
  return <span className="divider" aria-hidden="true" />
}
export function Empty({
  icon: Icon,
  title,
  children,
}: {
  icon: LucideIcon
  title: string
  children: ReactNode
}) {
  return (
    <div className="empty">
      <Icon size={28} strokeWidth={1.4} />
      <strong>{title}</strong>
      <p>{children}</p>
    </div>
  )
}
export function RangeInput({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  className = '',
  ...rest
}: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  onChange: (v: number) => void
  className?: string
  onPointerUp?: () => void
  onKeyUp?: () => void
  onBlur?: () => void
}) {
  return (
    <input
      className={className}
      type="range"
      aria-label={label}
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(+e.target.value)}
      style={{ '--amount': ((value - min) * 100) / (max - min) + '%' } as CSSProperties}
      {...rest}
    />
  )
}
