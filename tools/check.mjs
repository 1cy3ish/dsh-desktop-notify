// Pre-install guard for this bundle.
//
// A UTF-8 BOM in package.json makes the DSH loader skip the WHOLE bundle with one
// line in the desktop crash log and nothing on screen — the plugin simply stops
// existing. Windows PowerShell's `Set-Content -Encoding UTF8` writes that BOM, so
// any edit made with it can reintroduce the bug. Run this before installing:
//
//   node tools/check.mjs

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const failures = []

const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git') continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path)
    else check(path)
  }
}

const check = (path) => {
  const bytes = readFileSync(path)
  const relative = path.slice(root.length + 1), normalized = relative.replace(/\\/g, '/')
  const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
  const text = bytes.toString('utf8')

  // A BOM is fatal for JSON and the YAML patch; PowerShell scripts need it to read
  // their own Chinese literals correctly under Windows PowerShell 5.1.
  if (hasBom && !normalized.endsWith('.ps1')) {
    failures.push(`${relative}: UTF-8 BOM present — the loader will reject it`)
  }
  if (normalized.endsWith('.json')) {
    try {
      JSON.parse(text.replace(/^\uFEFF/, ''))
    } catch (error) {
      failures.push(`${relative}: invalid JSON — ${error.message}`)
    }
  }
  if (normalized === 'cordis.patch.yml' && !text.trimStart().startsWith('-')) {
    failures.push('cordis.patch.yml: does not start with a list entry')
  }
}

walk(root)

for (const name of ['index.js', 'client.js', 'package.json', 'cordis.patch.yml', 'icon.png']) {
  try {
    readFileSync(join(root, name))
  } catch {
    failures.push(`${name}: missing`)
  }
}

if (failures.length > 0) {
  console.error('check failed:')
  for (const line of failures) console.error('  - ' + line)
  process.exit(1)
}
console.log('ok: manifest, locales, patch and scripts are installable')
