import { build } from 'esbuild'
import { readFile, writeFile, mkdir } from 'node:fs/promises'

const logo = 'data:image/svg+xml;base64,' + (await readFile('public/brand/cutline.svg')).toString('base64')
const font = await readFile('node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2')
const licenses = [await readFile('NOTICE', 'utf8'), await readFile('LICENSE', 'utf8')]
for (const dep of ['@fontsource-variable/inter', 'react', 'react-dom', 'scheduler', 'lucide-react', 'zod'])
  licenses.push(dep + '\n' + (await readFile('node_modules/' + dep + '/LICENSE', 'utf8')))

async function page(entry, title, body = '') {
  const { outputFiles } = await build({
    entryPoints: ['src/ui/' + entry + '.tsx'],
    bundle: true,
    write: false,
    outdir: 'dist/recorder',
    minify: true,
    format: 'iife',
    target: 'es2022',
    jsx: 'automatic',
    legalComments: 'inline',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [
      {
        name: 'embedded-css',
        setup(builder) {
          builder.onLoad({ filter: /theme\.css$/ }, async ({ path }) => {
            const css = await readFile(path, 'utf8')
            return {
              loader: 'css',
              contents:
                '@font-face{font-family:"Inter Variable";font-weight:100 900;font-display:swap;src:url(data:font/woff2;base64,' +
                font.toString('base64') +
                ') format("woff2")}' +
                css.replace(/^@import.*$/gm, '').replace(/url\([^)]*team.png[^)]*\)/g, 'none'),
            }
          })
        },
      },
    ],
  })
  const js = outputFiles.find((f) => f.path.endsWith('.js')).text
  const css = outputFiles.find((f) => f.path.endsWith('.css')).text
  const policy =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob: mediastream:; base-uri 'none'; form-action 'none';"
  return (
    '<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="' +
    policy +
    '"><title>' +
    title +
    '</title><link rel="icon" href="' +
    logo +
    '"><style>' +
    css +
    '</style></head><body>' +
    body +
    '<div id="root"></div><script>' +
    js.replaceAll('/brand/cutline.svg', logo).replace(/<\/script/gi, '<\\/script') +
    '</script></body></html>\n<!--' +
    licenses.join('\n').replaceAll('--', '- -') +
    '-->'
  )
}
await mkdir('dist/recorder', { recursive: true })
await mkdir('releases', { recursive: true })
const recorder = await page('offline', 'Cutline Recorder')
await writeFile('dist/recorder/Cutline Recorder.html', recorder)
await writeFile('releases/Cutline Recorder.html', recorder)
console.log('Offline recorder • ' + Math.round(Buffer.byteLength(recorder) / 1024) + ' KiB')
const review = await page(
  'review-main',
  'Cutline review',
  '<script type="application/json" id="cutline-info">___CUTLINE_INFO___</script><video hidden playsinline preload="metadata" src="data:video/mp4;base64,___CUTLINE_VIDEO___"></video>',
)
await writeFile('dist/recorder/review-template.html', review)
console.log('Review template • ' + Math.round(Buffer.byteLength(review) / 1024) + ' KiB')
