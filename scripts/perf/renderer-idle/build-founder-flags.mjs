#!/usr/bin/env node
/**
 * 553 rig: `electron-vite build` of this tree with the founder build's flags (founder-build.mjs: licensing off,
 * founderTools, officialProviderMarks, projectPulse, agentGraphs on), then puts feature-flags.ts back byte for byte.
 * The founder's renderer runs these flags, so a rig measuring his idle CPU must too.
 *   node scripts/perf/renderer-idle/build-founder-flags.mjs [--out <dir to copy dist/ into>]
 */
import { readFileSync, writeFileSync, cpSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const FLAGS = resolve(ROOT, 'src/shared/feature-flags.ts')
const i = process.argv.indexOf('--out')
const out = i >= 0 ? resolve(process.argv[i + 1]) : null
const original = readFileSync(FLAGS, 'utf8')
let next = original.replace(/(\n\s*licensing:\s*)true(,)/, '$1false$2')
for (const f of ['founderTools', 'officialProviderMarks', 'projectPulse', 'agentGraphs']) next = next.replace(new RegExp(`(\\n\\s*${f}:\\s*)false(,)`), '$1true$2')
let status = 1
try {
  writeFileSync(FLAGS, next)
  const r = spawnSync('npx', ['electron-vite', 'build'], { cwd: ROOT, stdio: 'inherit' })
  status = r.status ?? 1
} finally {
  writeFileSync(FLAGS, original)
}
if (status === 0 && out) {
  rmSync(out, { recursive: true, force: true })
  cpSync(resolve(ROOT, 'dist'), out, { recursive: true })
}
process.exit(status)
