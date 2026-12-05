#!/usr/bin/env node
// 466: metadata + SHA-256 only. No transcript parsing, no credential access.
import { constants, openSync, closeSync, readSync, fstatSync, lstatSync, readdirSync, realpathSync, mkdtempSync, renameSync, rmSync, chmodSync, utimesSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve, relative, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'

const stamp = s => ({ dev: s.dev, ino: s.ino, size: s.size, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, mode: s.mode, nlink: s.nlink })
const same = (a, b) => Object.keys(a).every(k => a[k] === b[k])
function regular(path) {
  const s = lstatSync(path)
  if (!s.isFile() || s.nlink !== 1 || realpathSync(path) !== path) throw new Error(`not an independent regular file: ${path}`)
  return s
}
export function hashFile(path) {
  const before = regular(path)
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    if (!same(stamp(before), stamp(fstatSync(fd)))) throw new Error(`changed before hashing: ${path}`)
    const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(1024 * 1024)
    let n
    while ((n = readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, n))
    if (!same(stamp(before), stamp(fstatSync(fd))) || !same(stamp(before), stamp(regular(path)))) throw new Error(`changed while hashing: ${path}`)
    return { path, ...stamp(before), sha256: hash.digest('hex') }
  } finally { closeSync(fd) }
}

/** roots must be account projects directories. Symlinks and non-jsonl files are never opened. */
export function planDedupe(roots, sourcePaths = []) {
  roots = [...new Set(roots.map(r => realpathSync(r)))].sort()
  const candidates = new Map(), skipped = []
  function walk(root, dir) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name)
      if (e.isDirectory()) walk(root, path)
      else if (e.isFile() && e.name.endsWith('.jsonl')) {
        try {
          const s = regular(path)
          if (!s.size) continue
          // Only corresponding resume paths across accounts, never merge sessions.
          const key = `${relative(root, path)}:${s.size}`
          const rows = candidates.get(key) ?? []; rows.push({ path, root }); candidates.set(key, rows)
        } catch (e) { skipped.push(String(e.message)) }
      }
    }
  }
  for (const root of roots) walk(root, root)
  const groups = []
  for (const rows of candidates.values()) {
    if (new Set(rows.map(r => r.root)).size < 2) continue
    const hashes = new Map()
    for (const row of rows) {
      try {
        const file = { ...hashFile(row.path), root: row.root }
        const equal = hashes.get(file.sha256) ?? []; equal.push(file); hashes.set(file.sha256, equal)
      } catch (e) { skipped.push(String(e.message)) }
    }
    for (const files of hashes.values()) {
      if (files.length < 2) continue
      const selected = files.filter(f => sourcePaths.includes(f.path))
      groups.push({ files, source: selected.length === 1 ? selected[0].path : null, potentialBytes: (files.length - 1) * files[0].size })
    }
  }
  return { version: 1, createdAt: new Date().toISOString(), roots, groups, skipped,
    potentialBytes: groups.reduce((n, g) => n + g.potentialBytes, 0),
    estimate: 'Upper bound on duplicate logical bytes, not measured free-space gain; APFS may already share blocks.' }
}

/** Apply only in a maintenance window with all writers/resumers stopped.
 * The caller supplies the paths each pane resumes from. Never infer that from mtime.
 * Rehash every file, verify the clone, then atomically replace only the duplicate.
 * The live/resume source and every pathname survive. */
export const RECENT_MS = 60 * 60 * 1000

function resolveSources(sourcePaths) {
  const paths = new Set(), errors = []
  for (const path of sourcePaths) {
    try { paths.add(realpathSync(path)) } catch (error) { errors.push({ path, reason: error.message }) }
  }
  return { paths, errors }
}

export function applyDedupe(plan, { quiescent = false, sourcePaths = [], assertQuiescent: checkQuiet = assertQuiescent,
  clone = cloneAPFS, now = Date.now, reportProgress = text => console.error(text) } = {}) {
  if (!quiescent) throw new Error('stop transcript writers and automatic resumes before applying')
  if (plan.version !== 1) throw new Error('unsupported plan')
  checkQuiet()
  const sources = resolveSources(sourcePaths)
  const selections = plan.groups.map(group => group.files.filter(f => sources.paths.has(f.path)))
  const resolvedGroups = selections.filter(files => files.length === 1).length
  reportProgress(`${resolvedGroups} of ${plan.groups.length} groups resolved`)
  const report = { resolvedGroups, totalGroups: plan.groups.length, sourceErrors: sources.errors,
    replaced: [], replacedBytes: 0, skippedUnresolved: 0, skippedRecent: 0, failed: [], outcomes: [] }
  for (const [index, group] of plan.groups.entries()) {
    const outcome = { group: index, path: group.files[0]?.path, status: 'pending', replaced: [], replacedBytes: 0,
      potentialBytes: group.potentialBytes }
    report.outcomes.push(outcome)
    let currentPath = outcome.path
    try {
      const chosen = selections[index]
      if (chosen.length !== 1) { outcome.status = 'skippedUnresolved'; report.skippedUnresolved++; continue }
      // Check all members at apply time, not just the plan's recorded mtimes.
      const recent = group.files.some(f => {
        currentPath = f.path
        if (!plan.roots.includes(f.root) || !f.path.startsWith(f.root + '/') || !f.path.endsWith('.jsonl')) throw new Error('path outside planned transcripts')
        return regular(f.path).mtimeMs >= now() - RECENT_MS
      })
      if (recent) { outcome.status = 'skippedRecent'; report.skippedRecent++; continue }
      checkQuiet()
      const source = chosen[0]
      for (const target of group.files.filter(f => f.path !== source.path)) {
        for (const f of [source, target]) {
          currentPath = f.path
          const current = hashFile(f.path)
          if (!same(stamp(f), stamp(current)) || current.sha256 !== f.sha256 || current.sha256 !== source.sha256) throw new Error(`stale plan: ${f.path}`)
        }
        currentPath = target.path
        const tempDir = mkdtempSync(join(dirname(target.path), '.hw-466-clone-'))
        const temp = join(tempDir, 'transcript')
        try {
          clone(source.path, temp)
          if (hashFile(temp).sha256 !== source.sha256) throw new Error('clone hash mismatch')
          chmodSync(temp, target.mode & 0o777)
          // Preserve target mtime: account-truth uses it to identify the live copy.
          const prior = regular(target.path)
          utimesSync(temp, prior.atime, prior.mtime)
          checkQuiet()
          if (!same(stamp(source), stamp(regular(source.path))) || !same(stamp(target), stamp(regular(target.path)))) throw new Error('file changed before replacement')
          renameSync(temp, target.path)
          report.replaced.push(target.path); report.replacedBytes += target.size
          outcome.replaced.push(target.path); outcome.replacedBytes += target.size
        } finally { rmSync(tempDir, { recursive: true, force: true }) }
      }
      outcome.status = 'replaced'
    } catch (error) {
      outcome.status = 'failed'
      outcome.reason = error.message
      report.failed.push({ group: index, path: currentPath, reason: error.message })
      // Earlier replacements in this group remain valid and are included above.
    }
  }
  return report
}

function cloneAPFS(from, to) {
  if (process.platform !== 'darwin') throw new Error('APFS dedupe requires macOS')
  execFileSync('/bin/cp', ['-c', from, to], { stdio: 'pipe' })
}
export function assertQuiescent(run = execFileSync) {
  // Full command catches npm/node Claude as well as the native CLI. No env read.
  // Match conservatively, fail closed; never print process command lines.
  const rows = run('/bin/ps', ['-axo', 'command='], { encoding: 'utf8' })
  if (/claude|Hormesis Workspace/i.test(rows)) throw new Error('Workspace or Claude still running; quit Workspace and stop every Claude process first')
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2)
  if (!args.length || args.includes('--help')) {
    console.log('Dry run: node scripts/transcript-dedupe.mjs <account/projects> ...\nApply (after approval, writers and auto-resumes stopped): --apply <plan.json> --sources <paths.json> --quiescent\npaths.json is an array of canonical resume transcript paths. Unresolved groups are skipped.')
  } else if (args[0] === '--apply') {
    if (args.length !== 5 || args[2] !== '--sources' || args[4] !== '--quiescent') throw new Error('apply requires plan, canonical sources and --quiescent')
    console.log(JSON.stringify(applyDedupe(JSON.parse(readFileSync(args[1], 'utf8')), { quiescent: true, sourcePaths: JSON.parse(readFileSync(args[3], 'utf8')) }), null, 2))
  } else {
    if (args.some(a => a.startsWith('--') || !/[/\\]projects[/\\]?$/.test(a))) throw new Error('pass explicit account projects directories only')
    console.log(JSON.stringify(planDedupe(args), null, 2))
  }
}
