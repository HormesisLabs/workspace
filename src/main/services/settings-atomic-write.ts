import { chmodSync, lstatSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'fs'
import { randomBytes } from 'crypto'
import { basename, dirname, join, resolve } from 'path'
import { fsyncDir, fsyncFile } from './durable-fs'
import TOML from '@iarna/toml'

/**
 * 578: replace a settings file in one step. A reader (a Claude starting up) sees the old file or the new one, never half
 * of it, and a failed write leaves the old file whole. An existing file keeps its mode; a new one is 0600. A symlink is
 * written through: the temp file sits beside the real file so the rename stays on one filesystem, and the link survives.
 * Synchronous on purpose: the caller's read, merge and write run in one tick, so no other callback of this process runs
 * between them. Callers own the write gate (assertPrimaryForGlobalWrite).
 */
export function writeSettingsAtomic(path: string, text: string): void {
  const file = writeTarget(path)
  const tmp = exclusiveTemp(file, text, finalModeFor(file, text)) // G2b r2: the PM's temp-file rule
  try {
    renameSync(tmp, file)
  } catch (err) {
    rmSync(tmp, { force: true })
    throw err
  }
  fsyncDir(dirname(file))
}

/** As many links as macOS follows on one path (MAXSYMLINKS). */
const MAX_LINKS = 32

/**
 * G2b r4 (Reviewer r3 1): where a write to `path` goes, so a link is never replaced by a regular file. A file that is there: its
 * real path (written through, the links stay). Nothing there and no link: the path itself (made in place). A link whose
 * end is missing: the file it names, made in the folder its links lead into, and only while that folder is there. A link
 * into a disk that is not connected, or into a folder that is gone, is left as it is: an error that names it.
 */
export function writeTarget(path: string): string {
  try { return realpathSync(path) } catch { /* nothing at the end of the path (yet) */ }
  let at = path
  for (let hops = 0; ; hops++) {
    let link: string
    try {
      if (!lstatSync(at).isSymbolicLink()) break
      link = readlinkSync(at)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') break // nothing here: no link to follow
      throw err
    }
    if (hops >= MAX_LINKS) throw new Error(`${path}: more than ${MAX_LINKS} links lead to it; left as it is`)
    let from = dirname(at)
    try { from = realpathSync(from) } catch { /* resolved as written; the folder check below decides */ }
    at = resolve(from, link)
  }
  if (at === path) return path
  try {
    return join(realpathSync(dirname(at)), basename(at))
  } catch (err) {
    const why = (err as NodeJS.ErrnoException).code ?? (err instanceof Error ? err.message : String(err))
    throw new Error(`${path} is a link to ${at}, which can't be reached now (${why}); left as it is`)
  }
}

/** How often a settings rewrite starts over when the file changed under it, before it gives up (`busy`). */
const REWRITE_TRIES = 3

/** Anything assigned to Workspace's env name, JSON (`"HORMESIS_API_KEY": …`) or TOML (`HORMESIS_API_KEY = …`, a dotted or
 *  quoted key), whatever the value's form: a basic, literal or multi-line string over any lines (G1b r6, REVIEW-G1B-R5-CODEX:
 *  a triple-quoted value was missed). Never `HORMESIS_API_KEY_PATH` (`\b` does not fall between `Y` and `_`), nor the bare
 *  name in an `env_vars` list (no `=` or `:` after it). */
const KEY_ASSIGNED = /["']?HORMESIS_API_KEY\b["']?\s*[:=]/

/** The name of Workspace's MCP entry, in Claude's config (`mcpServers`) and Codex's (`mcp_servers`). */
const WORKSPACE_ENTRY = 'hormesis-workspace'

/** Every API key value Workspace has handed out in this run (`api-auth.ts` getApiKey notes it): found anywhere in the bytes,
 *  in any encoding a writer left it plain, they hold the key. */
const knownKeys = new Set<string>()

/** `api-auth.ts`: this key is Workspace's; a file whose bytes contain it is private (G1b r6, PM rule (b)). */
export function noteWorkspaceKey(value: string): void {
  if (value.length >= 32) knownKeys.add(value)
}

/** A key named HORMESIS_API_KEY anywhere in a parsed document, its name decoded (an escaped name counts). */
function namesKeyField(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(namesKeyField)
  if (value === null || typeof value !== 'object') return false
  return Object.entries(value as Record<string, unknown>).some(([k, v]) => k === 'HORMESIS_API_KEY' || namesKeyField(v))
}

/** The document, as JSON or else TOML; undefined when it is neither. */
function parsed(text: string): unknown {
  try { return JSON.parse(text) } catch { /* not JSON */ }
  try { return TOML.parse(text) } catch { return undefined }
}

/**
 * G2b r2 (PM rule, from the G1b review): a file that holds Workspace's API key is private, whatever mode the file had.
 * G1b r6 (PM rule: when in doubt, 0600). It holds the key when (a) anything is assigned to `HORMESIS_API_KEY`, as written
 * or once parsed; (b) it contains a key value Workspace handed out; or (c) it names Workspace's MCP entry and does not
 * parse as JSON or TOML, so what the entry carries can't be told. A key-free file keeps its mode.
 */
export function holdsWorkspaceKey(bytes: string | Buffer): boolean {
  const text = typeof bytes === 'string' ? bytes : bytes.toString('utf8')
  if (KEY_ASSIGNED.test(text)) return true
  for (const key of knownKeys) if (text.includes(key)) return true
  if (!text.includes(WORKSPACE_ENTRY)) return false
  const doc = parsed(text)
  return doc === undefined || namesKeyField(doc)
}

/** The mode for a file that holds the key: owner read/write at most, so a stricter mode (0400) stays (G1b A15). */
export function ownerOnly(mode: number): number {
  return mode & 0o600
}

/** The mode a replacement gets: the file's own mode, or `newMode` when there is no file (0600 unless the caller knows the
 *  mode it had, as Remove does for a file it puts back, G1b r3); owner-only when the bytes hold the key. */
export function finalModeFor(file: string, bytes: string | Buffer, newMode = 0o600): number {
  let mode = newMode
  try {
    mode = statSync(file).mode & 0o777
  } catch { /* no file: created */ }
  return holdsWorkspaceKey(bytes) ? ownerOnly(mode) : mode
}

/**
 * G2b r2 (PM rule, from the G1b review): the temp file of an atomic replace. A fresh random name beside `file` (never a
 * path another run could be using), created exclusively (O_CREAT|O_EXCL) at 0600, written, flushed, then given its final
 * mode; the caller renames it over the file. Exactly `bytes`, the bytes the caller examined.
 */
export function exclusiveTemp(file: string, bytes: string | Buffer, finalMode: number): string {
  for (;;) {
    const tmp = `${file}.hw-${randomBytes(8).toString('hex')}.tmp`
    try {
      writeFileSync(tmp, bytes, { mode: 0o600, flag: 'wx' })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw err
    }
    try {
      fsyncFile(tmp)
      try { chmodSync(tmp, finalMode) } catch { /* Windows: mode bits are advisory */ }
    } catch (err) {
      rmSync(tmp, { force: true })
      throw err
    }
    return tmp
  }
}

function readBytesOrNull(file: string): Buffer | null {
  try { return readFileSync(file) } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

const sameBytes = (a: Buffer | null, b: Buffer | null): boolean => (a === null || b === null ? a === b : a.equals(b))

/** `out` of a `rewriteFileAtomic` edit that takes the file away. */
export const DELETE_FILE = Symbol('delete the file')

/**
 * A12 (357 G2b), G2b r2 (Codex 2): compare-and-swap around a config file's read-modify-write, in bytes. `edit` gets the
 * file as it is now (null: no file) and returns what goes there (`DELETE_FILE` takes it away), or null to leave it alone.
 * The new bytes go to an exclusive temp beside the real file (`exclusiveTemp`); the file is read again, and the rename (or
 * the delete) happens only if nobody wrote it meanwhile. Otherwise the edit starts over on what they wrote, so a
 * preference saved meanwhile is kept. Nothing waits between that second read and the rename. Links: written through
 * (the real file is replaced, the link stays; `writeTarget`). Synchronous; callers own the write gate. `afterRead`: the test's way in.
 * `newMode` (G1b r3): the mode a file made where there is none gets (`finalModeFor`).
 * `stillBound` (W1 r2, REVIEW-W1-CODEX 4): asked at the final comparison, after the temp is flushed; false (the path the
 * caller resolved no longer leads here: a link moved meanwhile) drops the temp and starts over, so the caller's `edit`
 * sees the change and decides.
 */
export function rewriteFileAtomic<T>(path: string, edit: (raw: Buffer | null) => { out: string | Buffer | typeof DELETE_FILE | null; outcome: T }, afterRead?: () => void, newMode?: number, stillBound?: () => boolean): T | 'busy' {
  let file = path
  try { file = realpathSync(path) } catch { /* no file yet: created in place */ }
  for (let tries = 0; tries < REWRITE_TRIES; tries++) {
    const raw = readBytesOrNull(file)
    const { out, outcome } = edit(raw)
    if (out === null) return outcome
    afterRead?.()
    if (out === DELETE_FILE) {
      if (raw === null) return outcome
      if (!sameBytes(readBytesOrNull(file), raw)) continue
      try { unlinkSync(file) } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue // taken away meanwhile: look again
        throw err
      }
      fsyncDir(dirname(file))
      return outcome
    }
    // G2b r4 (Reviewer r3 1): no file there yet may still be a link (its disk not connected): never replaced, only written
    // through while the folder it leads into is there.
    const target = writeTarget(file)
    const tmp = exclusiveTemp(target, out, finalModeFor(target, out, newMode))
    try {
      if ((stillBound && !stillBound()) || !sameBytes(readBytesOrNull(target), raw)) { rmSync(tmp, { force: true }); continue }
      renameSync(tmp, target)
    } catch (err) {
      rmSync(tmp, { force: true })
      throw err
    }
    fsyncDir(dirname(target))
    return outcome
  }
  return 'busy'
}

/**
 * A12 (357 G2b): `rewriteFileAtomic` for settings.json's text. A preference saved while Workspace merged or removed its
 * hooks is kept. Claude takes no lock on settings.json, so there is none to share.
 */
export function rewriteSettingsAtomic<T>(path: string, edit: (raw: string | null) => { out: string | null; outcome: T }, afterRead?: () => void): T | 'busy' {
  return rewriteFileAtomic(path, (raw) => edit(raw === null ? null : raw.toString('utf8')), afterRead)
}
