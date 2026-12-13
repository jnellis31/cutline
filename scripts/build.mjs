import { build as bundle } from 'esbuild'
import { build } from 'vite'
import { rm, mkdir, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
await rm('dist', { force: true, recursive: true })
await bundle({
  entryPoints: [
    'src/node/cli.ts',
    'src/node/desktop-main.ts',
    'src/node/worker.ts',
    'src/node/speech-worker.ts',
  ],
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  packages: 'external',
  splitting: true,
  chunkNames: 'module-[hash]',
  sourcemap: true,
})
await build()
await mkdir('dist/schemas', { recursive: true })
for (const name of ['project', 'batch', 'brief', 'render', 'record']) {
  const data = execFileSync(process.execPath, ['dist/cli.mjs', 'schema', name])
  await writeFile('dist/schemas/' + name + '.json', data)
}
await import('./recorder.mjs')
