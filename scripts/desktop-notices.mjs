// Collect the actual license and attribution files of the crates linked into
// the shell. Some workspaces only publish license files at their repo root.
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export function desktopNotices(target) {
  const text = (path) => readFileSync(path, 'utf8').trim()
  const cargo = (...args) =>
    execFileSync('cargo', args, { cwd: 'src-tauri', encoding: 'utf8', maxBuffer: 48 * 1024 ** 2 })
  target ??= execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).match(/^host: (.+)$/m)?.[1]
  const data = JSON.parse(cargo('metadata', '--locked', '--format-version', '1', '--filter-platform', target))
  const nodes = new Map(data.resolve.nodes.map((n) => [n.id, n]))
  const used = new Set()
  function visit(id) {
    if (used.has(id)) return
    used.add(id)
    for (const dep of nodes.get(id).deps) if (dep.dep_kinds.some((k) => k.kind === null)) visit(dep.pkg)
  }
  visit(data.resolve.root)
  const licenses = new Map()
  function number(body) {
    if (!licenses.has(body)) licenses.set(body, licenses.size + 1)
    return licenses.get(body)
  }
  const output = [
    'Cutline desktop dependencies for ' + target,
    'Unmodified source for each crate is available at the listed link.',
    'The license text and notices follow the numbered references.',
    '',
  ]
  for (const pkg of data.packages) {
    if (!used.has(pkg.id) || pkg.id === data.resolve.root) continue
    const folder = dirname(pkg.manifest_path)
    const notices = []
    for (const item of readdirSync(folder, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (!/^(licen[cs]e|copying|notice|copyright|unlicense)/i.test(item.name) || !item.isFile()) continue
      notices.push(number(text(join(folder, item.name))))
    }
    if (!notices.length) {
      const group = pkg.name
        .replace(/^dlopen2_derive$/, 'dlopen2')
        .replace(/^webview2-com-.*/, 'webview2-com')
        .replace(/^(block2|objc2(-.*)?|dispatch2)$/, 'objc2')
      if (pkg.license?.includes('Apache-2.0')) notices.push(number(text('LICENSE')))
      else {
        notices.push(number(text('docs/licenses/' + group + '.txt')))
      }
    }
    output.push(
      pkg.name +
        ' ' +
        pkg.version +
        ' · ' +
        (pkg.license || 'See license') +
        ' · ' +
        notices.map((i) => '[' + i + ']').join(' '),
      'https://crates.io/crates/' + pkg.name + '/' + pkg.version,
    )
    if (pkg.authors.length) output.push(pkg.authors.join(', '))
    output.push('')
  }
  for (const [body, key] of licenses) output.push('--- [' + key + '] ---', body, '')
  writeFileSync('src-tauri/engine/DESKTOP-NOTICES.txt', output.join('\n'))
}
