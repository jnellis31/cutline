#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

if (!existsSync(new URL('../dist/cli.mjs', import.meta.url))) {
  const cwd = fileURLToPath(new URL('../', import.meta.url))
  const result = spawnSync(process.execPath, ['scripts/build.mjs'], { cwd, stdio: ['ignore', 2, 2] })
  if (result.status !== 0) process.exit(1)
}
await import('../dist/cli.mjs')
