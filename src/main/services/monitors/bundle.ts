import { createHash } from 'crypto'
import { accessSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'fs'
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'path'
import { canonicalManifest, MONITOR_LIMITS, type MonitorManifest } from '../../../shared/monitors'
import { SYSTEM_INTERPRETERS } from '../../../shared/monitor-interpreter'

/**
 * Approval-bound execution (lane 338 v2, CODEX-REVIEW-v2 #2). What the founder
 * approves is a BUNDLE: the canonical manifest (schedule, limits, rules,
 * credential names) + the script + every project file it lists in `bundle`.
 * Workspace hashes those exact bytes and runs a read-only SNAPSHOT of them, so
 * editing a file after approval can't change what runs — the live tree is
 * re-hashed on discovery and a difference stops the monitor and asks again.
 *
 * Paths are confined with realpath: a bundle file (or a symlink on its way)
 * that resolves outside the project is refused. What the script reaches outside
 * the project (CLIs, absolute paths) can't be pinned: it is declared in
 * `external` and scanned for, and the approval card lists it as "not pinned".
 */

export const MONITORS_DIR = join('.hormesis', 'monitors')

export interface BundleFile { rel: string; bytes: Buffer }
export type BundleResult =
  | { ok: true; hash: string; files: BundleFile[]; notPinned: string[]; totalBytes: number }
  | { ok: false; errors: string[] }

function inside(root: string, p: string): boolean {
  const r = relative(root, p)
  return r === '' || (!r.startsWith('..') && !isAbsolute(r))
}

export type InterpreterResult = { ok: true; path: string; target: string | null; system?: true } | { ok: false; error: string }

const executable = (p: string): boolean => { try { accessSync(p, constants.X_OK); return true } catch { return false } }

/**
 * 509: the command a run spawns. The extension's default (`python3`, `node`, `sh`) is looked up on PATH as before. A
 * project-relative path (`backend/.venv/bin/python`) is confined like a bundle file, with one difference: every
 * DIRECTORY on its way must resolve inside the project, but the file itself may be a symlink out of it, because that is
 * what a venv is (`bin/python` → the base interpreter, and Python finds the venv by the path it was started from, so the
 * run spawns the in-project path, not the target). `target` is where it really leads when that is outside the project.
 * r2 (the agent): an absolute path is a system interpreter: directly in one of `system.dirs`, and its realpath an
 * executable file under one of `system.roots`; anything else absolute (`/tmp/x/python`) is refused.
 */
export function resolveInterpreter(projectRoot: string, interpreter: string, system: { dirs: string[]; roots: string[] } = SYSTEM_INTERPRETERS): InterpreterResult {
  if (!interpreter.includes('/')) return { ok: true, path: interpreter, target: null }
  if (isAbsolute(interpreter)) {
    if (!system.dirs.includes(dirname(interpreter)) || normalize(interpreter) !== interpreter) return { ok: false, error: `${interpreter}: not a system interpreter (directly in ${system.dirs.join(', ')})` }
    let target: string
    try { target = realpathSync(interpreter) } catch { return { ok: false, error: `${interpreter}: not found` } }
    const roots = system.roots.map((r) => { try { return realpathSync(r) } catch { return r } })
    if (!roots.some((r) => inside(r, target))) return { ok: false, error: `${interpreter}: leads outside the system prefixes (→ ${target})` }
    if (!statSync(target).isFile()) return { ok: false, error: `${interpreter}: not found (not a file)` }
    if (!executable(interpreter)) return { ok: false, error: `${interpreter}: not executable` }
    return { ok: true, path: interpreter, target: target === interpreter ? null : target, system: true }
  }
  let realRoot: string
  try { realRoot = realpathSync(projectRoot) } catch { return { ok: false, error: `project root not readable: ${projectRoot}` } }
  const abs = resolve(realRoot, interpreter)
  if (!inside(realRoot, abs)) return { ok: false, error: `${interpreter}: outside the project` }
  let dir: string
  try { dir = realpathSync(dirname(abs)) } catch { return { ok: false, error: `${interpreter}: not found` } }
  if (!inside(realRoot, dir)) return { ok: false, error: `${interpreter}: a directory on its way leaves the project (→ ${dir})` }
  const path = join(dir, basename(abs))
  let target: string
  try { target = realpathSync(path) } catch { return { ok: false, error: `${interpreter}: not found` } }
  if (!statSync(target).isFile()) return { ok: false, error: `${interpreter}: not found (not a file)` }
  if (!executable(path)) return { ok: false, error: `${interpreter}: not executable` }
  return { ok: true, path, target: inside(realRoot, target) ? null : target }
}

/** Read and confine every bundle file under the project root. */
export function readBundle(projectRoot: string, m: MonitorManifest): BundleResult {
  const errors: string[] = []
  let realRoot: string
  try { realRoot = realpathSync(projectRoot) } catch { return { ok: false, errors: [`project root not readable: ${projectRoot}`] } }
  const interp = resolveInterpreter(realRoot, m.interpreter)
  if (!interp.ok) errors.push(`interpreter: ${interp.error}`)
  const rels = [join(MONITORS_DIR, `${m.name}.json`), join(MONITORS_DIR, m.script), ...m.bundle.map((b) => normalize(b))]
  const files: BundleFile[] = []
  let total = 0
  for (const rel of [...new Set(rels)]) {
    const abs = resolve(realRoot, rel)
    if (!inside(realRoot, abs)) { errors.push(`${rel}: outside the project`); continue }
    let real: string
    try { real = realpathSync(abs) } catch { errors.push(`${rel}: not found`); continue }
    if (!inside(realRoot, real)) { errors.push(`${rel}: a symlink that leaves the project (→ ${real}); move the file into the repo`); continue }
    const st = lstatSync(real)
    if (!st.isFile()) { errors.push(`${rel}: not a regular file`); continue }
    total += st.size
    if (total > MONITOR_LIMITS.maxBundleBytes) { errors.push(`bundle: over ${MONITOR_LIMITS.maxBundleBytes / 1024} KB — the approval card shows every line`); break }
    files.push({ rel: rel.split(sep).join('/'), bytes: readFileSync(real) })
  }
  if (errors.length) return { ok: false, errors }
  // 509: the interpreter's bytes are never in the bundle. r2 (review FAIL r1): a project-relative one runs from the LIVE
  // tree, so it can change under the same hash: it is always listed, in-project file or not (and where it leads, if out).
  const interpreterNote = interp.ok && !interp.system && m.interpreter.includes('/')
    ? [`interpreter ${m.interpreter}${interp.target ? ` → ${interp.target}` : ''} (runs from the live project; its bytes are not in this approval)`] : []
  return { ok: true, hash: bundleHash(m, files), files, notPinned: [...notPinned(realRoot, m, files), ...interpreterNote], totalBytes: total }
}

/** sha256 over the canonical manifest + each file's path and exact bytes, in path order. */
export function bundleHash(m: MonitorManifest, files: BundleFile[]): string {
  const h = createHash('sha256')
  h.update(`monitor-bundle-v1\0${canonicalManifest(m)}\0`)
  for (const f of [...files].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))) {
    h.update(`${f.rel}\0${f.bytes.length}\0`)
    h.update(f.bytes)
  }
  return h.digest('hex')
}

/** Declared externals + absolute/home paths in the bundle text that point outside the project. Best effort; shown, never trusted. */
export function notPinned(realRoot: string, m: Pick<MonitorManifest, 'external'>, files: BundleFile[]): string[] {
  const out = new Set(m.external)
  for (const f of files) {
    const text = f.bytes.toString('utf8')
    for (const hit of text.matchAll(/(?:^|[\s"'=(:])((?:\/(?:Users|home|opt|private|tmp|var|usr\/local)|~)\/[^\s"'`;)|&<>]+)/g)) {
      const p = hit[1].replace(/[.,]+$/, '')
      if (p.startsWith('~') || !inside(realRoot, p)) out.add(p)
    }
  }
  return [...out].sort()
}

/**
 * Write the approved bytes to `<snapshotsDir>/<hash>/` (read-only files) once;
 * returns the snapshot root. The run's cwd is this root, so relative paths in
 * the script resolve to approved bytes, not the live tree.
 */
export function snapshotBundle(snapshotsDir: string, hash: string, files: BundleFile[]): string {
  const root = join(snapshotsDir, hash)
  if (existsSync(join(root, '.complete'))) return root
  const tmp = `${root}.tmp-${process.pid}-${Date.now()}`
  for (const f of files) {
    const dest = join(tmp, f.rel)
    if (!inside(tmp, dest)) throw new Error(`snapshot path escapes: ${f.rel}`)
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, f.bytes, { mode: 0o444 })
  }
  writeFileSync(join(tmp, '.complete'), hash, { mode: 0o444 })
  mkdirSync(snapshotsDir, { recursive: true })
  try { renameSync(tmp, root) } catch (err) { if (!existsSync(join(root, '.complete'))) throw err }
  return root
}

/** Verify a snapshot still holds exactly the approved bytes before each run. */
export function verifySnapshot(root: string, m: MonitorManifest, expectedHash: string, rels: string[]): boolean {
  try {
    const files = rels.map((rel) => ({ rel, bytes: readFileSync(join(root, rel)) }))
    return bundleHash(m, files) === expectedHash
  } catch { return false }
}
