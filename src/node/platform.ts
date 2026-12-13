import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { constants, existsSync } from 'node:fs'
import { copyFile, link, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { path as ffmpegBin } from '@seankit/ffmpeg'
import { path as probeBin } from '@seankit/ffprobe'
import { uid } from '../core/model'

const here = dirname(fileURLToPath(import.meta.url))
export const root = resolve(
  here,
  existsSync(join(here, '../src/core')) || here.endsWith('dist') ? '..' : '../..',
)
export const ffmpeg = process.env.CUTLINE_FFMPEG || ffmpegBin || 'ffmpeg'
export const ffprobe = process.env.CUTLINE_FFPROBE || probeBin || 'ffprobe'
export const workspaces = resolve(process.env.CUTLINE_WORKSPACE || join(root, 'workspaces'))
export const speechPack = resolve(process.env.CUTLINE_SPEECH || join(root, 'speech'))
export const demo = join(root, 'examples', 'horizon')
export const fonts = join(root, 'node_modules', '@fontsource', 'inter', 'files')
export const inputOptions = [
  '-protocol_whitelist',
  'file,pipe',
  '-format_whitelist',
  'mov,matroska,webm,avi,mpeg,mpegts,mpegvideo,flv,ogg,mp3,flac,wav,aac,aiff,asf,ape,amr,ac3,caf,wv,opus,mp4,m4a,3gp,3g2,mj2,mxf,gif,apng,png_pipe,webp_pipe,jpeg_pipe,bmp_pipe,tiff_pipe,image2',
]
export const quiet = ['-nostdin', '-hide_banner', '-loglevel', 'error']
export function launch(command: string, args: string[], options: SpawnOptions = {}) {
  return spawn(command, args, { windowsHide: true, ...options })
}
export function completion(child: ChildProcess, task: string, signal?: AbortSignal) {
  let error = ''
  child.stderr?.on('data', (chunk) => {
    error = (error + chunk.toString()).slice(-3000)
  })
  const cancel = () => {
    child.kill('SIGKILL')
  }
  if (signal?.aborted) cancel()
  signal?.addEventListener('abort', cancel, { once: true })
  const done = new Promise<void>((res, rej) => {
    child.once('error', rej)
    child.once('close', (code) => {
      signal?.removeEventListener('abort', cancel)
      if (signal?.aborted) rej(new Error('Cancelled'))
      else if (code !== 0) rej(new Error(task + ' failed (' + code + '). ' + error.trim()))
      else res()
    })
  })
  // A stream may close before the caller has consumed its last bytes.
  done.catch(() => {})
  return done
}
export async function run(command: string, args: string[], signal?: AbortSignal, limit = 4 * 1024 * 1024) {
  const child = launch(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  const done = completion(child, command === ffprobe ? 'Media analysis' : 'Media processing', signal)
  const chunks: Buffer[] = []
  let bytes = 0
  child.stdout!.on('data', (chunk: Buffer) => {
    bytes += chunk.length
    if (bytes > limit) child.kill()
    else chunks.push(chunk)
  })
  await done
  return Buffer.concat(chunks)
}
export async function atomic(path: string, contents: string | Buffer, mode = 0o644) {
  await mkdir(dirname(path), { recursive: true })
  const temp = path + '.' + uid('writing')
  try {
    await writeFile(temp, contents, { mode, flag: 'wx' })
    await rename(temp, path)
  } finally {
    await rm(temp, { force: true })
  }
}
export function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

// Create the final name without replacing a previous export, even with concurrent jobs.
export async function publishExclusive(temp: string, path: string) {
  try {
    await link(temp, path)
  } catch (e) {
    if (
      !['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes((e as NodeJS.ErrnoException).code ?? '')
    )
      throw e
    await copyFile(temp, path, constants.COPYFILE_EXCL)
  }
}
