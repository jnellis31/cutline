#!/usr/bin/env node
import application from '../../package.json' with { type: 'json' }
import { Command } from 'commander'
import { z } from 'zod'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { atFrame, invariant, ProjectSchema, versionOf, type Project } from '../core/model'
import { applyBatch, BatchSchema, describeProject, handoff } from '../core/edits'
import { inspectRange } from '../core/inspect'
import { captureCommands, CaptureMarkSchema } from '../core/capture'
import { parseCaptions, subtitleFile } from '../core/captions'
import { importFeedback } from '../core/review'
import {
  readProject,
  projectDir,
  apply,
  verifyFiles,
  appendAssets,
  createProject,
  pack,
  unpack,
  restore,
  versions,
  createLibrary,
} from './store'
import { errorText, workspaces, ffmpeg, ffprobe, run } from './platform'

const program = new Command()
program
  .name('cutline')
  .description('Cutline • local video editor, recorder, and review tools')
  .version(application.version)
  .option('-p, --project <directory>', 'project directory or project.json')
  .option('--compact', 'emit one-line JSON')
const directory = () => projectDir(program.opts().project ?? join(workspaces, 'horizon'))
const output = (data: unknown) =>
  process.stdout.write(JSON.stringify(data, null, program.opts().compact ? 0 : 2) + '\n')
const summary = (p: Project) => ({
  id: p.id,
  name: p.name,
  revision: p.revision,
  ...versionOf(p),
  status: p.status,
})
async function textFile(path: string) {
  if (path !== '-') return readFile(path, 'utf8')
  process.stdin.setEncoding('utf8')
  let value = ''
  for await (const chunk of process.stdin) value += chunk
  return value
}
async function save(path: string, contents: string | Buffer) {
  await mkdir(dirname(resolve(path)), { recursive: true })
  await writeFile(path, contents, { flag: 'wx' })
  output({ file: resolve(path) })
}
async function readWithEdits(file?: string) {
  const p = await readProject(directory())
  return file ? applyBatch(p, JSON.parse(await textFile(file))) : p
}
function cancelOnSignal() {
  const c = new AbortController()
  process.once('SIGINT', () => c.abort())
  process.once('SIGTERM', () => c.abort())
  return c.signal
}
for (const mode of ['serve', 'recorder']) {
  program
    .command(mode)
    .description(mode === 'serve' ? 'Launch the editor' : 'Launch the lightweight recorder')
    .option('--port <number>', 'local port', Number)
    .option('--host [host]', 'bind address', '127.0.0.1')
    .option('--dev', 'use the live development server')
    .option('--open', 'open the local application in the default browser')
    .action(async (o) => {
      const { serve } = await import('./server')
      const { url } = await serve({
        ...o,
        host: o.host === true ? '0.0.0.0' : o.host,
        recorder: mode === 'recorder',
        project: program.opts().project,
      })
      console.log(
        '\n  Cutline ' +
          (mode === 'serve' ? 'Studio' : 'Recorder') +
          '\n\n  Local    ' +
          url +
          '\n  Project  ' +
          directory() +
          '\n',
      )
      if (o.open) {
        const { spawn } = await import('node:child_process')
        const bin =
          process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer.exe' : 'xdg-open'
        spawn(bin, [url], { stdio: 'ignore', detached: true })
          .on('error', () => console.log('Open ' + url + ' in your browser.'))
          .unref()
      }
    })
}
program
  .command('init <directory>')
  .description('Create an empty portable project')
  .option('-n, --name <name>')
  .option('--size <WxH>', 'even pixel dimensions', '1920x1080')
  .option('--fps <rate>', 'frames per second', Number, 30)
  .option('--seconds <seconds>', 'initial length', Number, 10)
  .action(async (path, o) => {
    const [width, height] = o.size.split('x').map(Number)
    const dir = resolve(path)
    const p = await createProject(dir, o.name ?? basename(dir), {
      width,
      height,
      fps: o.fps,
      duration: Math.round(o.fps * o.seconds),
    })
    await mkdir(join(dir, 'inbox'), { recursive: true })
    output({ project: dir, ...summary(p) })
  })
program
  .command('produce <brief> <directory>')
  .description('Assemble a fresh editable project from a local JSON brief or stdin')
  .option('--render', 'also export an MP4 with available captions, chapters and measured audio')
  .option('--quality <quality>', 'draft, standard or high', 'high')
  .option('--review', 'also create a self-contained offline review')
  .option('--pack', 'also create a portable project ZIP')
  .option('--progress', 'write NDJSON progress to stderr')
  .action(async (file, destination, o) => {
    const { produce } = await import('./produce')
    const input = JSON.parse(await textFile(file))
    const base = file === '-' ? process.cwd() : dirname(resolve(file))
    output(
      await produce(input, base, destination, {
        ...o,
        quality: z.enum(['draft', 'standard', 'high']).parse(o.quality),
        signal: cancelOnSignal(),
        progress: o.progress ? (value) => console.error(JSON.stringify(value)) : undefined,
      }),
    )
  })
program
  .command('demo')
  .description('Prepare the editable demo in the local workspace')
  .action(async () => {
    const { key, directory } = await createLibrary()
    output({ directory: directory(key), ...summary(await readProject(directory(key))) })
  })
program
  .command('doctor')
  .description('Check the local media engines')
  .action(async () => {
    const first = async (path: string) => (await run(path, ['-version'])).toString().split('\n')[0]
    const { speechReady } = await import('./speech')
    const { registerFonts } = await import('./render')
    registerFonts()
    output({
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      ffmpeg: await first(ffmpeg),
      ffprobe: await first(ffprobe),
      fonts: 'Inter',
      speechPack: speechReady(),
      devices: (await run(ffmpeg, ['-hide_banner', '-devices'])).toString().trim().split('\n'),
    })
  })
program
  .command('schema [which]')
  .description('Print JSON Schema for batch, project, brief, render or record')
  .action(async (which = 'batch') => {
    const schema =
      which === 'batch'
        ? BatchSchema
        : which === 'project'
          ? ProjectSchema
          : which === 'brief'
            ? (await import('../core/brief')).BriefSchema
            : which === 'render'
              ? (await import('./render')).RenderSchema
              : which === 'record'
                ? (await import('./record')).NativeCaptureSchema
                : null
    invariant(schema, 'Choose batch, project, brief, render or record')
    output(z.toJSONSchema(schema, { reused: 'ref' }))
  })
program
  .command('validate')
  .description('Check project graph, schema, references and media files')
  .option('--probe', 'also open all source files')
  .action(async (o) => {
    const p = await readProject(directory())
    await verifyFiles(directory(), p)
    if (o.probe) {
      const { probe } = await import('./media')
      for (const a of p.assets) await probe(join(directory(), a.file))
    }
    output({ valid: true, ...summary(p), assets: p.assets.length, tracks: p.tracks.length })
  })
program
  .command('inspect')
  .description('Read the timeline and outstanding feedback')
  .option('--full', 'complete graph')
  .option('--version <number>', 'read a snapshot', Number)
  .option('--start <time>')
  .option('--end <time>')
  .option('--track <id>')
  .option('--offset <n>', 'first match', Number)
  .option('--limit <n>', 'clips per page, up to 250', Number)
  .action(async (o) => {
    const p = await readProject(directory(), o.version)
    if ([o.start, o.end, o.track, o.offset, o.limit].some((v) => v !== undefined)) {
      invariant(!o.full, 'Use either a range or --full.')
      output(
        inspectRange(p, {
          start: o.start ? atFrame(o.start, p.fps) : undefined,
          end: o.end ? atFrame(o.end, p.fps) : undefined,
          track: o.track,
          offset: o.offset,
          limit: o.limit,
        }),
      )
    } else output(o.full ? p : describeProject(p))
  })
program
  .command('feedback')
  .description('Print frame-accurate reviewer notes')
  .option('--all', 'include resolved threads')
  .option('--handoff', 'include context and a batch template')
  .option('--import <file>', 'accept offline feedback')
  .action(async (o) => {
    const p = await readProject(directory())
    if (o.import) {
      output(summary(await apply(directory(), importFeedback(p, JSON.parse(await textFile(o.import))))))
      return
    }
    output(o.handoff ? handoff(p) : { ...summary(p), comments: p.comments.filter((c) => !c.resolved || o.all) })
  })
program
  .command('import <files...>')
  .description('Copy media into the project or add SRT/VTT captions')
  .option('--proxy <mode>', 'auto, always or never', 'auto')
  .action(async (files: string[], o) => {
    const { ingest } = await import('./media')
    const dir = directory()
    const imported = []
    let p = await readProject(dir)
    for (const file of files) {
      if (['.vtt', '.srt'].includes(extname(file).toLowerCase())) {
        const track = parseCaptions(await textFile(file), p.fps)
        p = await apply(dir, {
          revision: p.revision,
          author: 'CLI',
          note: 'Imported captions',
          operations: [{ op: 'track.add', track, index: 0 }],
        })
        imported.push({ id: track.id, kind: 'captions', cues: track.clips.length })
      } else {
        const a = await ingest(dir, file, basename(file), {
          proxy: z.enum(['auto', 'always', 'never']).parse(o.proxy),
        })
        p = await appendAssets(dir, [a], 'CLI')
        imported.push({ ...a, peaks: undefined })
      }
    }
    output({ ...summary(p), imported })
  })
program
  .command('apply <batch>')
  .description('Commit one validated JSON edit batch. Use - for stdin.')
  .option('--dry-run', 'check all operations without writing')
  .option('--full', 'return the proposed graph')
  .action(async (path, o) => {
    const p = await apply(directory(), JSON.parse(await textFile(path)), o.dryRun)
    output(o.full ? p : { dryRun: !!o.dryRun, ...summary(p) })
  })
program
  .command('propose <batch>')
  .description('Submit a validated batch for review without changing the cut')
  .action(async (file) => {
    const { propose } = await import('./proposals')
    output(await propose(directory(), JSON.parse(await textFile(file))))
  })
program
  .command('proposals [id]')
  .description('List proposals and reviewer decisions, or read one batch')
  .option('--pending', 'pending only')
  .action(async (id, o) => {
    const { getProposal, listProposals } = await import('./proposals')
    output(id ? await getProposal(directory(), id) : await listProposals(directory(), !o.pending))
  })
program
  .command('versions')
  .description('List saved versions')
  .action(async () => {
    output(await versions(directory()))
  })
program
  .command('restore <number>')
  .description('Recover an earlier timeline as a new version')
  .requiredOption('--revision <number>', 'current revision', Number)
  .action(async (value, o) => {
    output(
      summary(await restore(directory(), z.coerce.number().int().positive().parse(value), o.revision, 'CLI')),
    )
  })
program
  .command('audit <file>')
  .description(
    'Decode a delivery file and report frame count, black, quiet audio, true peak and integrated loudness',
  )
  .option('--black <seconds>', 'minimum black interval, 0 to disable', Number)
  .option('--silence <seconds>', 'minimum quiet interval, 0 to disable', Number)
  .option('--freeze <seconds>', 'flag still pictures lasting this long', Number)
  .option('--loudness <LUFS>', 'check integrated loudness within one LU', Number)
  .option('--frames <number>', 'expected count of decoded frames', Number)
  .option('--require-audio')
  .option('--require-captions', 'require a subtitle stream')
  .option('--strict', 'exit with code 2 for findings')
  .action(async (path, { strict, ...options }) => {
    const { audit } = await import('./audit')
    const report = await audit(path, options, cancelOnSignal())
    output(report)
    if (strict && report.count) process.exitCode = 2
  })
program
  .command('preflight')
  .description('Find picture gaps, caption issues, muted output and open review notes')
  .option('--start <time>')
  .option('--end <time>')
  .option('--edits <file>', 'check a batch without committing it')
  .option('--captions <mode>', 'streams, all, visible or off')
  .option('--caption-track <id>')
  .option('--max-cps <n>', 'caption reading speed in characters per second', Number)
  .option('--no-picture')
  .option('--no-audio')
  .option('--require-captions')
  .option('--require-approval')
  .option('--offset <n>', 'first finding', Number)
  .option('--limit <n>', 'page size', Number)
  .option('--strict', 'exit with code 2 for warnings or open threads')
  .action(async ({ strict, edits, start, end, ...options }) => {
    const { preflight } = await import('../core/preflight')
    const p = await readWithEdits(edits)
    const report = preflight(p, {
      ...options,
      start: start ? atFrame(start, p.fps) : undefined,
      end: end ? atFrame(end, p.fps) : undefined,
    })
    output(report)
    if (strict && report.counts.total) process.exitCode = 2
  })
program
  .command('sheet <png>')
  .description('Save a labelled contact sheet of frames or review notes')
  .option('--mode <selection>', 'even, feedback, chapters or cuts')
  .option('--times <list>', 'up to 24 comma-separated seconds or frame times')
  .option('--start <time>')
  .option('--end <time>')
  .option('--count <n>', 'number of samples (1 to 24)', Number)
  .option('--columns <n>', 'images per row (1 to 6)', Number)
  .option('--width <pixels>', 'tile width (160 to 800)', Number)
  .option('--captions')
  .option('--no-captions')
  .option('--annotations')
  .option('--no-annotations')
  .option('--edits <file>', 'preview an uncommitted batch')
  .action(async (path, o) => {
    const { contactSheet } = await import('./sheet')
    const p = await readWithEdits(o.edits)
    const { png, info } = await contactSheet(
      directory(),
      p,
      {
        mode: o.mode,
        frames: o.times?.split(',').map((v: string) => atFrame(v.trim(), p.fps)),
        count: o.count,
        width: o.width,
        columns: o.columns,
        start: o.start ? atFrame(o.start, p.fps) : undefined,
        end: o.end ? atFrame(o.end, p.fps) : undefined,
        captions: o.captions,
        annotations: o.annotations,
      },
      cancelOnSignal(),
    )
    await mkdir(dirname(resolve(path)), { recursive: true })
    await writeFile(path, png, { flag: 'wx' })
    output({ file: resolve(path), ...info })
  })
program
  .command('frame <time> <png>')
  .description('Render a still at seconds, hh:mm:ss:ff or a frame such as 120f')
  .option('--height <pixels>', 'output height', Number)
  .option('--edits <file>', 'preview a batch without saving')
  .option('--captions', 'include captions even on hidden caption tracks')
  .option('--no-captions', 'exclude all captions')
  .option('--caption-track <id>', 'restrict captions to a specific track')
  .action(async (time, path, o) => {
    const { still, RenderSchema } = await import('./render')
    const p = await readWithEdits(o.edits)
    await save(
      path,
      await still(
        directory(),
        p,
        atFrame(time, p.fps),
        RenderSchema.parse({ height: o.height, captions: o.captions, captionTrack: o.captionTrack }),
      ),
    )
  })
program
  .command('voices')
  .description('List the English voices and check the local speech pack')
  .action(async () => {
    const { speechReady } = await import('./speech')
    const { voices } = await import('../core/speech')
    output({ installed: speechReady(), voices })
  })
program
  .command('narrate <script>')
  .description('Make local English voiceover from a text file or stdin and add it to the cut')
  .option('--voice <voice>', 'voice identifier, see voices', 'af_heart')
  .option('--name <name>', 'clip label', 'Narration')
  .option('--speed <rate>', 'speech rate, 0.6 to 1.8', Number, 1)
  .option('--at <time>', 'timeline position or append', 'append')
  .option('--no-captions')
  .action(async (file, o) => {
    const { synthesize } = await import('./speech')
    const p = await readProject(directory())
    const { at, ...options } = o
    const result = await synthesize(
      directory(),
      p,
      { ...options, text: await textFile(file), position: at === 'append' ? at : atFrame(at, p.fps) },
      { signal: cancelOnSignal() },
    )
    output({ ...summary(result.project), clip: result.clip, captions: result.captions })
  })
program
  .command('transcribe <clip>')
  .description('Transcribe a clip in English to timed captions')
  .option('-o, --output <file>', 'save .srt or .vtt without modifying the project')
  .action(async (id, o) => {
    const { transcribe, addTranscription } = await import('./speech')
    const p = await readProject(directory()),
      control = { signal: cancelOnSignal() }
    if (o.output) {
      const format = z.enum(['srt', 'vtt']).parse(extname(o.output).slice(1))
      const track = await transcribe(directory(), p, id, control)
      await save(o.output, subtitleFile({ ...p, tracks: [track] }, format))
    } else {
      const { project, track } = await addTranscription(directory(), p, id, control)
      output({ ...summary(project), track: track.id, cues: track.clips.length })
    }
  })
program
  .command('analyze-audio <clip>')
  .description('Measure source audio and find removable pauses in timeline frames')
  .option('--threshold <db>', 'silence threshold in dBFS', Number)
  .option('--minimum <seconds>', 'minimum silence duration', Number)
  .option('--padding <seconds>', 'speech padding on each side', Number)
  .action(async (id, o) => {
    const { analyzeAudio } = await import('./analyze')
    output(await analyzeAudio(directory(), await readProject(directory()), id, o, cancelOnSignal()))
  })
program
  .command('captions <file>')
  .description('Export .srt or .vtt')
  .option('--track <id>', 'one caption track')
  .option('--start <time>')
  .option('--end <time>')
  .action(async (file, o) => {
    const p = await readProject(directory())
    await save(
      file,
      subtitleFile(p, z.enum(['vtt', 'srt']).parse(extname(file).slice(1)), {
        track: o.track,
        start: o.start ? atFrame(o.start, p.fps) : undefined,
        end: o.end ? atFrame(o.end, p.fps) : undefined,
      }),
    )
  })
program
  .command('render <file>')
  .description('Export MP4, ProRes MOV, WebM, GIF, WAV or MP3')
  .option('--start <time>')
  .option('--end <time>')
  .option('--height <pixels>', 'output height', Number)
  .option('--quality <quality>', 'draft, standard or high', 'standard')
  .option('--engine <engine>', 'auto or canvas')
  .option('--hardware <mode>', 'cpu, nvenc, videotoolbox or qsv')
  .option('--no-audio')
  .option('--captions', 'include captions even on hidden caption tracks')
  .option('--no-captions', 'exclude all captions')
  .option('--loudness <LUFS>', 'two-pass loudness target (-36 to -10)', Number)
  .option('--embed-captions', 'add switchable subtitles to MP4, WebM or MOV')
  .option('--caption-track <id>', 'restrict captions to a specific track')
  .option('--chapters', 'include timeline markers as chapters')
  .option('--edits <file>', 'render a proposed batch without committing')
  .option('--progress', 'write NDJSON progress to stderr')
  .action(async (file, o) => {
    const { render } = await import('./render')
    const p = await readWithEdits(o.edits)
    const config = {
      height: o.height,
      start: o.start ? atFrame(o.start, p.fps) : undefined,
      end: o.end ? atFrame(o.end, p.fps) : undefined,
      loudness: o.loudness,
      captions: o.captions,
      captionTrack: o.captionTrack,
      embedCaptions: o.embedCaptions,
      chapters: o.chapters,
      audio: o.audio,
      quality: o.quality,
      engine: o.engine,
      hardware: o.hardware,
      format: extname(file).slice(1).toLowerCase() as 'mp4',
    }
    output(
      await render(
        directory(),
        p,
        file,
        config,
        o.progress ? (progress) => console.error(JSON.stringify(progress)) : undefined,
        cancelOnSignal(),
      ),
    )
  })
program
  .command('review <file>')
  .description('Create an offline, self-contained HTML review copy')
  .action(async (file) => {
    const p = await readProject(directory())
    const { renderReview } = await import('./share')
    await renderReview(directory(), p, resolve(file), undefined, cancelOnSignal())
    output({ file: resolve(file), version: p.version })
  })
program
  .command('pack <archive>')
  .description('Save a portable project including source media and comments')
  .option('--no-history', 'include the current cut only')
  .action(async (file, o) => {
    output(await pack(directory(), file, o.history))
  })
program
  .command('unpack <archive> <directory>')
  .description('Open an archive in a fresh directory')
  .action(async (file, dir) => {
    output(summary(await unpack(file, resolve(dir))))
  })
program
  .command('import-take <file>')
  .description('Add a recording from a .take.zip or take folder')
  .option('--at <time>', 'append, library, or a time', 'append')
  .action(async (file, o) => {
    const { importTake } = await import('./record')
    const p = await readProject(directory())
    const result = await importTake(
      directory(),
      file,
      ['append', 'library'].includes(o.at) ? o.at : atFrame(o.at, p.fps),
    )
    output({ ...summary(result.project), assetIds: result.ids })
  })
program
  .command('capture <command>')
  .description('Control an armed browser recorder. status, start, mark, pause, resume, stop')
  .option('--name <label>', 'marker label')
  .option('--x <fraction>', 'screen target from left', Number)
  .option('--y <fraction>', 'screen target from top', Number)
  .action(async (command, o) => {
    const { controlRecorder } = await import('./record')
    output(
      await controlRecorder(
        directory(),
        z.enum(captureCommands).parse(command),
        o.name,
        o.x === undefined && o.y === undefined
          ? undefined
          : CaptureMarkSchema.shape.target.parse({ x: o.x, y: o.y }),
      ),
    )
  })
program
  .command('record')
  .description('Record directly from specified native devices into this project')
  .option('--screen <display>', 'X11 display, macOS device index, or Windows desktop/title')
  .option('--camera <device>')
  .option('--microphone <device>')
  .option('--system <monitor>', 'loopback input')
  .option('--size <WxH>')
  .option('--fps <fps>', 'capture rate', Number, 30)
  .option('--name <name>', 'take name', 'Recording')
  .option('--at <time>', 'append, library, or a time', 'append')
  .option('--corner <corner>', 'camera position', 'bottom-right')
  .option('--no-pointer')
  .option('--rectangle', 'use rectangular camera inset')
  .requiredOption('--seconds <seconds>', 'maximum duration', Number)
  .action(async (o) => {
    const p = await readProject(directory())
    const { nativeRecord } = await import('./record')
    const { at, rectangle, ...rest } = o
    const { project, ids } = await nativeRecord(
      directory(),
      { ...rest, position: ['append', 'library'].includes(at) ? at : atFrame(at, p.fps), circle: !rectangle },
      cancelOnSignal(),
      (s) => console.error(s),
    )
    output({ ...summary(project), assetIds: ids })
  })
program
  .command('recover [id]')
  .description('List or finish interrupted browser recordings')
  .action(async (key) => {
    const { recoverable, finishTake } = await import('./record')
    if (!key) {
      output(await recoverable(directory()))
      return
    }
    const { project, ids } = await finishTake(directory(), key)
    output({ ...summary(project), assetIds: ids })
  })
program
  .command('mcp')
  .description('Serve local tools over MCP stdio')
  .option('--proposals-only', 'expose read tools and proposals, without direct timeline writes or recording')
  .option('--media-root <directory>', 'allowed import root')
  .option('--native-screen <display>', 'explicitly allow bounded capture of this configured native device')
  .option('--size <WxH>', 'native screen size')
  .action(async (o) => {
    await readProject(directory())
    const { startMcp } = await import('./mcp')
    await startMcp(directory(), o)
  })

try {
  await program.parseAsync(process.argv)
} catch (error) {
  console.error(JSON.stringify({ error: error instanceof z.ZodError ? error.issues : errorText(error) }))
  process.exitCode = 1
}
