import type { Project, Track, Clip, Asset } from '../core/model'
import { uid, clamp } from '../core/primitives'

export function base(key: string) {
  return '/api/projects/' + encodeURIComponent(key)
}
export function urlFor(key: string, file: string) {
  return (
    base(key) +
    '/' +
    file
      .split('/')
      .map((s) => encodeURIComponent(s))
      .join('/')
  )
}
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public details: Record<string, unknown> = {},
  ) {
    super(message)
  }
}
export async function api<T>(url: string, body?: unknown, options: RequestInit = {}): Promise<T> {
  const upload = body instanceof Blob
  const headers = new Headers(options.headers)
  headers.set('X-Cutline', '1')
  if (body !== undefined) headers.set('Content-Type', upload ? 'application/octet-stream' : 'application/json')
  const response = await fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    body: upload ? body : body === undefined ? undefined : JSON.stringify(body),
    ...options,
    headers,
  })
  if (response.status === 204) return undefined as T
  const data = await response.json().catch(() => null)
  if (!response.ok) throw new ApiError(data?.error || response.statusText, response.status, data ?? {})
  if (data === null) throw new Error('The local editor service is unavailable.')
  return data
}
export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))
export function navigate(key: string, frame?: number, record = false) {
  const url = new URL(location.origin + (record ? '/record' : '/edit'))
  url.searchParams.set('project', key)
  if (frame !== undefined) url.searchParams.set('frame', String(frame))
  location.assign(url)
}
export function download(name: string, content: string | Blob) {
  const payload = content instanceof Blob ? content : new Blob([content], { type: 'application/json' })
  if (desktop) {
    void nativeDownload('/api/desktop/blob?name=' + encodeURIComponent(name), payload)
    return
  }
  const link = document.createElement('a')
  link.href = URL.createObjectURL(payload)
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 10000)
}
export async function copyText(content: string) {
  try {
    await navigator.clipboard.writeText(content)
  } catch {
    const area = document.createElement('textarea')
    area.value = content
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    if (!ok) throw new Error('Copy is unavailable in this browser')
  }
}
export const accepts =
  'video/*,audio/*,image/png,image/jpeg,image/webp,.mov,.mkv,.avi,.srt,.vtt,.mxf,.flac,.gif,.avif,.aiff,.mpg,.m4v,.take.zip'
export function fromAsset(asset: Asset, start: number, p: Project): Clip {
  const length = asset.duration
    ? Math.max(1, Math.floor(asset.duration * p.fps + 0.001))
    : Math.round(5 * p.fps)
  return {
    id: uid('clip'),
    name: asset.name.replace(/\.[^.]+$/, '') || asset.name,
    kind: asset.kind,
    assetId: asset.id,
    start,
    duration: length,
    ...(asset.kind !== 'audio' ? { fit: 'contain' } : {}),
  }
}
export function preferredTrack(c: Clip): Track['kind'] {
  if (c.kind === 'audio') return 'audio'
  if (c.kind === 'text') return 'titles'
  if (c.kind === 'caption') return 'captions'
  if (c.kind === 'image' || c.kind === 'video') return 'video'
  return 'overlay'
}
export const trackNames: Record<Track['kind'], string> = {
  audio: 'Audio',
  music: 'Music',
  overlay: 'Overlay',
  video: 'Video',
  titles: 'Titles',
  captions: 'Captions',
}
export function ago(iso: string) {
  const seconds = (Date.now() - new Date(iso).getTime()) / 1000
  if (seconds < 60) return 'Just now'
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm ago'
  if (seconds < 86400) return Math.floor(seconds / 3600) + 'h ago'
  if (seconds < 86400 * 7) return Math.floor(seconds / 86400) + 'd ago'
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}
export function bytes(size: number) {
  return size < 1000
    ? size + ' B'
    : size < 100000
      ? (size / 1000).toFixed(1) + ' KB'
      : size > 1e9
        ? (size / 1e9).toFixed(2) + ' GB'
        : (size / 1e6).toFixed(1) + ' MB'
}
export function frameFromUrl(p: Project) {
  const value = new URLSearchParams(location.search).get('frame')
  if (value !== null && Number.isFinite(Number(value)))
    return clamp(Math.round(Number(value)), 0, p.duration - 1)
  return p.poster ?? 0
}
export function profile() {
  if (desktop) return desktop.author || 'You'
  return localStorage.getItem('cutline.author') || 'You'
}
export function setProfile(name: string) {
  if (desktop) {
    desktop.author = name
    void api('/api/desktop/preferences', { author: name }).catch((e) => notifySave(errorText(e), true))
  } else localStorage.setItem('cutline.author', name)
}
export function humanize(text: string) {
  return text.slice(0, 1).toUpperCase() + text.slice(1).replaceAll('-', ' ')
}

type Desktop = {
  version: string
  nativeDisplay: boolean
  author?: string
  platform: 'linux' | 'win32' | 'darwin'
}
export let desktop: Desktop | undefined
export let recordingActivity = false
export async function clientConfig() {
  const config = await api<{ project: string; desktop?: Desktop; recordingActivity?: boolean }>('/api/config')
  recordingActivity = !!config.recordingActivity
  if (config.desktop && !desktop) {
    desktop = config.desktop
    let status: HTMLDivElement | undefined
    window.addEventListener('cutline-update', (event) => {
      const message = (event as CustomEvent<string>).detail
      if (!message) {
        status?.remove()
        status = undefined
        return
      }
      if (!status) {
        status = document.createElement('div')
        status.className = 'desktop-toast desktop-update'
        status.setAttribute('role', 'status')
        document.body.appendChild(status)
      }
      status.textContent = message
    })
    // WebViews disagree on how to handle downloads from loopback URLs.
    // Stream them using the engine and the operating system's save dialog.
    document.addEventListener(
      'click',
      (event) => {
        const link = event.target instanceof Element ? event.target.closest('a') : null
        if (!link || link.origin !== location.origin || !link.pathname.startsWith('/api/')) return
        event.preventDefault()
        void nativeDownload('/api/desktop/save', { url: link.pathname + link.search, name: link.download })
      },
      true,
    )
  }
  return config
}
export async function rememberProject(project: string) {
  if (desktop) await api('/api/desktop/preferences', { project })
}
export async function copyLocalLink(path: string) {
  const url = desktop ? (await api<{ url: string }>('/api/desktop/link', { path })).url : path
  return copyText(url)
}
async function nativeDownload(path: string, body: unknown) {
  try {
    const { saved } = await api<{ saved: boolean }>(path, body)
    if (saved) notifySave('File saved')
  } catch (error) {
    notifySave(errorText(error), true)
  }
}
function notifySave(text: string, error = false) {
  const box = document.createElement('div')
  box.className = 'desktop-toast'
  box.setAttribute('role', error ? 'alert' : 'status')
  box.textContent = text
  document.body.appendChild(box)
  setTimeout(() => box.remove(), error ? 7500 : 2700)
}
