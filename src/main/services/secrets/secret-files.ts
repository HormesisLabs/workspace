import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, constants as fsc, type Dir, existsSync, lstatSync, mkdirSync, promises as fsp, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import {
  ASC_ISSUER_ID_RE, ASC_KEY_ID_RE, ascKeyIdFromFileName, SECRET_FILE_MAX_BYTES,
  type SecretFileCandidate, type SecretFileType,
} from '../../../shared/secrets'
import { addSecretsForRedaction } from './redactor'

/**
 * 587: secrets that are FILES. No Electron here (host.ts wires the dialog and the IPC), so every rule is testable:
 *
 * - the stored value is an ENVELOPE (`ENVELOPE` + JSON with the bytes in base64) encrypted like any value, so the store,
 *   its lock, its audit and its ciphertext moves are 306's own. A typed value can never start with the envelope: it
 *   starts with a newline, and secretValueProblem refuses leading whitespace;
 * - the human's Save hands main a PATH; `readSecretFile` reads it then, bounded (1 MB), from a regular file only;
 * - a command gets a private copy: `<root>/run-XXXX/<NAME>/<file name>`, 0600 in 0700 folders, removed when the command
 *   ends (exec.ts, and the IPC watchdog when Workspace dies first); `prepareSecretFilesRoot` sweeps copies a crash left;
 * - the redactor learns the file as PIECES (`redactionPiecesOf`), never one megabyte-long form. Every piece, never a
 *   silent subset (r2, Codex P1): a file that would need more than FILE_PIECES_MAX is refused at Save
 *   (`fileCoverageProblem`), and the fields (the Issuer ID) are always taught.
 */

const ENVELOPE = '\n#hw-secret-file:1\n'
/** The redactor's bound on one value (SECRET_MAX_LENGTH): a longer line or run is taught as chunks that tile it. */
const PIECE_MAX = 4096
/** The redactor's minimum for any value (a typed secret is at least 8 too): a shorter line is not taught. */
const LINE_MIN = 8
const RUN_MIN = 16
const RUN_RE = new RegExp(`[A-Za-z0-9+/=_-]{${RUN_MIN},}`, 'g')
/** A binary file's base64 is taught in chunks this long (the last one takes the remainder). */
const B64_CHUNK = 1024
/**
 * At most this many pieces per file. Each piece costs every redaction call (logs, toasts, API bodies, journals) about
 * 0.3 µs per 2 KB of text (r2 measure: 256 pieces 73 µs, 1024 pieces 328 µs). Measured pieces: a .p8 with its Issuer
 * ID 5, a service-account JSON 45, a GoogleService-Info.plist 37; a binary up to ~150 KB fits. A file that needs more
 * is refused at Save, never taught in part (r2).
 */
export const FILE_PIECES_MAX = 256
/** PEM armour is format, not content: taught, it would hide every other key's armour in output. */
const PEM_ARMOUR = /^-----(BEGIN|END) [A-Z0-9 ]+-----$/

export interface FileSecret {
  type: SecretFileType
  /** The chosen file's base name, made safe for a path (it names the temporary copy: altool wants AuthKey_<ID>.p8). */
  fileName: string
  bytes: Buffer
  /** An App Store Connect key's KEY_ID and ISSUER_ID; empty for a plain file. */
  fields: Record<string, string>
}

export type SecretPayload = { kind: 'text'; value: string } | ({ kind: 'file' } & FileSecret)

export function encodeFileSecret(f: FileSecret): string {
  return ENVELOPE + JSON.stringify({ type: f.type, fileName: f.fileName, b64: f.bytes.toString('base64'), fields: f.fields })
}

/** A decrypted stored value: text, or a file. Throws (with no content in the message) on a malformed envelope. */
export function decodeSecretPayload(plain: string): SecretPayload {
  if (!plain.startsWith(ENVELOPE)) return { kind: 'text', value: plain }
  let o: { type?: unknown; fileName?: unknown; b64?: unknown; fields?: unknown }
  try { o = JSON.parse(plain.slice(ENVELOPE.length)) } catch { throw new Error('a stored file secret is malformed') }
  const fields = o.fields && typeof o.fields === 'object' ? o.fields as Record<string, unknown> : {}
  if ((o.type !== 'file' && o.type !== 'app-store-connect') || typeof o.fileName !== 'string' || typeof o.b64 !== 'string' || !Object.values(fields).every((v) => typeof v === 'string')) {
    throw new Error('a stored file secret is malformed')
  }
  // r2 (Codex note): Buffer.from(…, 'base64') skips what is not base64, so check the text and what it decodes to.
  const bytes = /^[A-Za-z0-9+/]*={0,2}$/.test(o.b64) && o.b64.length % 4 === 0 ? Buffer.from(o.b64, 'base64') : null
  const f = fields as Record<string, string>
  if (!bytes || !bytes.length || bytes.length > SECRET_FILE_MAX_BYTES || bytes.toString('base64') !== o.b64
    || (o.type === 'app-store-connect' && (!ASC_KEY_ID_RE.test(f.KEY_ID ?? '') || !ASC_ISSUER_ID_RE.test(f.ISSUER_ID ?? '')))) {
    throw new Error('a stored file secret is malformed')
  }
  return { kind: 'file', type: o.type, fileName: o.fileName, bytes, fields: f }
}

/** Teach the redactor a stored value: text as itself (306), a file as its pieces. */
export function learnSecretForRedaction(name: string, payload: SecretPayload): void {
  addSecretsForRedaction(name, payload.kind === 'text' ? [payload.value] : redactionPiecesOf(payload))
}

function utf8(bytes: Buffer): string | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return text.includes('\0') ? null : text
  } catch { return null }
}

/** `s` as equal, adjacent chunks of at most PIECE_MAX (each ≥ 2048 when `s` is longer), so a print of `s` is all caught. */
function tile(s: string): string[] {
  if (s.length <= PIECE_MAX) return [s]
  const n = Math.ceil(s.length / PIECE_MAX)
  const size = Math.ceil(s.length / n)
  const out: string[] = []
  for (let i = 0; i < s.length; i += size) out.push(s.slice(i, i + size))
  return out
}

/** Each line of `text`, trimmed, of LINE_MIN or more, PEM armour aside, tiled. */
function linePieces(text: string, into: Set<string>): void {
  for (const raw of text.split(/[\n\r]/)) {
    const line = raw.trim()
    if (line.length >= LINE_MIN && !PEM_ARMOUR.test(line)) for (const p of tile(line)) into.add(p)
  }
}

/**
 * What the redactor learns from a file: ALL of it, with no cap (r2, Codex P1: r1 kept the longest 128 and dropped the
 * rest, line 129 and the Issuer ID included). The fields come first: the Issuer ID; not the Key ID, which is in the file
 * name and every path to the copy and is no secret. Text: the whole file when it fits a value (≤ 4096), every line of 8
 * or more characters as printed, and every run of 16+ key characters with `\n` escapes decoded (a JSON key's lines,
 * so a decoded print is caught). Binary: every printable stretch of 8+ (its embedded text) and its base64 in chunks.
 * Not taught: lines under 8 characters (the minimum for any value) and PEM armour. `fileCoverageProblem` refuses a file
 * whose pieces exceed FILE_PIECES_MAX before it is stored.
 */
export function redactionPiecesOf(f: { bytes: Buffer; fields: Record<string, string> }): string[] {
  const out = new Set<string>()
  for (const [k, v] of Object.entries(f.fields)) if (k !== 'KEY_ID' && v.length >= LINE_MIN) out.add(v)
  const text = utf8(f.bytes)
  if (text !== null) {
    const whole = text.trim()
    if (whole.length >= LINE_MIN && whole.length <= PIECE_MAX) out.add(whole)
    linePieces(text, out)
    for (const m of text.replace(/\\[nrt]/g, '\n').matchAll(RUN_RE)) for (const p of tile(m[0])) out.add(p)
  } else {
    linePieces(f.bytes.toString('latin1').replace(/[^\x20-\x7e]+/g, '\n'), out)
    const b64 = f.bytes.toString('base64')
    const chunks: string[] = []
    for (let i = 0; i < b64.length; i += B64_CHUNK) chunks.push(b64.slice(i, i + B64_CHUNK))
    const tail = chunks.pop() ?? ''
    if (chunks.length && tail.length < LINE_MIN) chunks[chunks.length - 1] += tail   // too short alone: joins the last chunk
    else chunks.push(tail)
    for (const c of chunks) if (c.length >= LINE_MIN) out.add(c)
  }
  return [...out]
}

/** Why this file cannot be kept out of output, or null. Every piece is taught, so too many (or none) is a refusal (r2). */
export function fileCoverageProblem(f: { bytes: Buffer; fields: Record<string, string> }): string | null {
  const n = redactionPiecesOf(f).length
  if (n > FILE_PIECES_MAX) {
    return `Workspace cannot keep this file out of command output: it has ${n} distinct lines or parts to hide, and the limit is ${FILE_PIECES_MAX}. A key file is usually far smaller. Nothing was saved.`
  }
  if (!redactionPiecesOf({ bytes: f.bytes, fields: {} }).length) {
    return 'This file is too short for Workspace to recognise in command output (under 8 characters). Nothing was saved.'
  }
  return null
}

/** The base name made safe for the copy's path: letters, digits, `.`, `_`, `-`; no leading dot; at most 100. */
export function safeFileName(name: string): string {
  return basename(name.replace(/\\/g, '/')).replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 100) || 'file'
}

const err = (error: string) => ({ ok: false as const, error })

/**
 * The human's Save: read the file at `path` NOW (never before), from a regular file only, at most 1 MB. A FIFO or a
 * device cannot hang it (opened non-blocking, then refused). No message quotes the file.
 */
export async function readSecretFile(path: string, type: SecretFileType, given: { KEY_ID?: string; ISSUER_ID?: string } = {}): Promise<{ ok: true; file: FileSecret } | { ok: false; error: string }> {
  if (typeof path !== 'string' || !isAbsolute(path)) return err('Choose a file first.')
  let fh: fsp.FileHandle
  try { fh = await fsp.open(path, fsc.O_RDONLY | (fsc.O_NONBLOCK ?? 0)) } catch { return err('That file could not be opened. Nothing was saved.') }
  let bytes: Buffer
  try {
    const st = await fh.stat()
    if (!st.isFile()) return err('That is not a file. Nothing was saved.')
    if (st.size > SECRET_FILE_MAX_BYTES) return err('The file is larger than 1 MB, so it is not a key file. Nothing was saved.')
    const buf = Buffer.alloc(SECRET_FILE_MAX_BYTES + 1)
    let n = 0
    for (;;) {
      const { bytesRead } = await fh.read(buf, n, buf.length - n, n)
      if (!bytesRead) break
      n += bytesRead
      if (n >= buf.length) break
    }
    if (n > SECRET_FILE_MAX_BYTES) return err('The file is larger than 1 MB, so it is not a key file. Nothing was saved.')
    if (n === 0) return err('The file is empty. Nothing was saved.')
    bytes = Buffer.from(buf.subarray(0, n))
    buf.fill(0)
  } catch { return err('That file could not be read. Nothing was saved.') } finally { await fh.close().catch(() => undefined) }
  const fileName = safeFileName(path)
  if (type === 'file') return { ok: true, file: { type, fileName, bytes, fields: {} } }
  if (!/-----BEGIN PRIVATE KEY-----[\s\S]+-----END PRIVATE KEY-----/.test(bytes.toString('latin1'))) {
    return err('That is not an App Store Connect key: a .p8 holds a private key (BEGIN PRIVATE KEY). Nothing was saved.')
  }
  const keyId = given.KEY_ID?.trim() || ascKeyIdFromFileName(fileName) || ''
  if (!ASC_KEY_ID_RE.test(keyId)) return err('The Key ID must be 10 capital letters or digits: it is in the file name, AuthKey_<Key ID>.p8.')
  const issuer = given.ISSUER_ID?.trim() ?? ''
  if (!ASC_ISSUER_ID_RE.test(issuer)) return err('The Issuer ID looks like 69a6de7e-…-…: copy it from App Store Connect → Users and Access → Integrations → App Store Connect API.')
  return { ok: true, file: { type, fileName, bytes, fields: { KEY_ID: keyId, ISSUER_ID: issuer } } }
}

/** This instance's private root for the copies. In the OS temp folder (the per-user, 0700 one on macOS, and a path
 *  without spaces, so an unquoted `$NAME` still works), keyed by the userData folder so two instances never sweep each
 *  other's runs. */
export function secretFilesRootFor(userData: string): string {
  return join(tmpdir(), `hw-secret-files-${createHash('sha256').update(userData).digest('hex').slice(0, 12)}`)
}

/** A plain 0700 folder this user owns, or a throw (a symlink, another owner, not a folder). */
function ensureRoot(root: string): void {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const st = lstatSync(root)
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('the private folder for secret files is not a plain folder')
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new Error('the private folder for secret files belongs to another user')
  if ((st.mode & 0o777) !== 0o700) chmodSync(root, 0o700)
}

/** Remove every copy under `root` (a crash's leftovers). Returns how many runs were removed. */
export function sweepSecretFiles(root: string): number {
  let n = 0
  let entries: string[]
  try { entries = readdirSync(root) } catch { return 0 }
  for (const e of entries) {
    try { rmSync(join(root, e), { recursive: true, force: true }); n++ } catch { /* the next start tries again */ }
  }
  return n
}

const prepared = new Set<string>()
/**
 * The root, made private; the FIRST call for a root in this process sweeps what an earlier process left (Workspace and
 * its watchdog both killed, a power cut). Later calls only re-check it, so a run of this process is never swept.
 */
export function prepareSecretFilesRoot(root: string, log?: (line: string) => void): string {
  ensureRoot(root)
  if (!prepared.has(root)) {
    prepared.add(root)
    const n = sweepSecretFiles(root)
    if (n) log?.(`start-up: removed ${n} secret file cop${n === 1 ? 'y' : 'ies'} left by an earlier run`)
  }
  return root
}

export type SecretFilesInput = Record<string, { fileName: string; bytes: Buffer }>
export interface SecretFileRun { dir: string; env: Record<string, string> }

/**
 * One run's copies, NAMED but not made: `<root>/run-<random>/<NAME>/<file name>` and each NAME → its path. Nothing is
 * written, so the paths can go into the command's env and the folder to its cleanup owner first (r2, Codex P1: r1
 * wrote the key before the watchdog knew the folder, and a SIGKILL in between left it on disk).
 */
export function planSecretFiles(root: string, files: SecretFilesInput): SecretFileRun {
  ensureRoot(root)
  const dir = join(root, `run-${randomBytes(9).toString('hex')}`)
  const env: Record<string, string> = {}
  for (const [name, f] of Object.entries(files)) {
    const path = join(dir, name, safeFileName(f.fileName))
    env[name] = path
  }
  return { dir, env }
}

/** Write a planned run: the folder is made here (exclusive: never an existing one), folders 0700, files 0600 (`wx`:
 *  never through an existing path). On any failure nothing is left behind. */
export function writeSecretFiles(run: SecretFileRun, files: SecretFilesInput): void {
  mkdirSync(run.dir, { mode: 0o700 })
  try {
    chmodSync(run.dir, 0o700)
    for (const [name, f] of Object.entries(files)) {
      const path = run.env[name]
      mkdirSync(dirname(path), { mode: 0o700 })
      chmodSync(dirname(path), 0o700)
      writeFileSync(path, f.bytes, { mode: 0o600, flag: 'wx' })
      chmodSync(path, 0o600)
    }
  } catch {
    rmSync(run.dir, { recursive: true, force: true })
    throw new Error('could not write the temporary secret files')
  }
}

/** Plan and write at once: only where no other process must own the cleanup first (unsupervised runs, tests). */
export function materialiseSecretFiles(root: string, files: SecretFilesInput): SecretFileRun {
  const run = planSecretFiles(root, files)
  try { writeSecretFiles(run, files) } catch { throw new Error('could not write the temporary secret files') }
  return run
}

/** Remove one run's copies. True when the folder is gone. */
export function removeSecretFiles(dir: string): boolean {
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* reported below */ }
  return !existsSync(dir)
}

/** NAME's fields as env vars of the command: NAME_KEY_ID, NAME_ISSUER_ID. */
export function fileSecretFieldEnv(name: string, fields: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(fields)) out[`${name}_${k}`] = v
  return out
}

/**
 * A speed bump for the ACCIDENTAL print of a file secret (as exec.ts obviousPrint for values): a command that just
 * prints, pages or encodes `$NAME`. Tools that read the key themselves (xcodebuild, altool, gcloud) pass.
 */
export function obviousFilePrint(command: string, names: string[]): string | null {
  const c = command.replace(/\s+/g, ' ')
  for (const name of names) {
    const ref = `\\$(\\{${name}[}:#%/]|${name}\\b)`
    if (new RegExp(`(^|[;&|(]\\s*|\\b(sudo|exec|command)\\s+)(cat|head|tail|less|more|xxd|od|hexdump|strings|base64|nl|tac|bat|pbcopy)\\b[^;&|]*${ref}`).test(c)) {
      return `it prints the file $${name}`
    }
  }
  return null
}

/** A last segment longer than any file name (NAME_MAX) cannot name one. */
const MAX_NAME_PATTERN = 255
/** Character comparisons one fileCandidates call may spend matching names: it runs on main's thread (r2). */
export const CANDIDATE_MATCH_BUDGET = 2_000_000
/** Folder entries one fileCandidates call looks at, at most (r2: the scan is capped, not only the matching). */
export const CANDIDATE_SCAN_MAX = 10_000

/** Does `piece` (`?` = any one character) sit in `name` at `at`? Spends one budget unit per comparison. */
function pieceAt(piece: string, name: string, at: number, budget: { left: number }): boolean {
  for (let k = 0; k < piece.length; k++) {
    budget.left--
    if (piece[k] !== '?' && piece[k] !== name[at + k]) return false
  }
  return true
}

/**
 * One name against a `*` / `?` glob, with no RegExp and no backtracking (587 r2: r1 built a backtracking RegExp from the
 * agent's glob, and 9 stars against a 40-character name held main's thread 3.6 s; Opus read). The pieces between stars
 * are found leftmost, in order: for `*` that is exact (a later find never leaves more room for the rest). The first
 * piece is anchored at the start, the last at the end. At most name × pattern comparisons, all counted in `budget`;
 * an empty budget answers false.
 */
export function globMatch(pattern: string, name: string, budget = { left: Number.POSITIVE_INFINITY }): boolean {
  const pieces = pattern.split('*')
  if (pieces.length === 1) return pattern.length === name.length && pieceAt(pattern, name, 0, budget) && budget.left >= 0
  const first = pieces[0]
  const last = pieces[pieces.length - 1]
  if (first.length + last.length > name.length) return false
  if (!pieceAt(first, name, 0, budget) || !pieceAt(last, name, name.length - last.length, budget)) return false
  let pos = first.length
  const end = name.length - last.length
  for (const piece of pieces.slice(1, -1)) {
    if (!piece) continue
    let at = pos
    while (at + piece.length <= end && !pieceAt(piece, name, at, budget)) {
      if (budget.left <= 0) return false
      at++
    }
    if (at + piece.length > end) return false
    pos = at + piece.length
  }
  return budget.left >= 0
}

/**
 * The files an agent's proposed path matches, for the dialog: `~` is home, and `*` / `?` may appear in the last segment
 * only. Regular files only (followed links included: the dialog shows each full path), newest first, at most 20. Names,
 * sizes and dates only: nothing here opens a file. Matching is `globMatch` under one budget for the whole folder, so an
 * agent's pattern and a folder of long names cannot stall main (r2); a spent budget lists what matched so far.
 */
export async function fileCandidates(proposed: string, home = homedir()): Promise<SecretFileCandidate[]> {
  let p = proposed.trim()
  if (p === '~' || p.startsWith('~/')) p = join(home, p.slice(2))
  if (!isAbsolute(p)) return []
  const dir = dirname(p)
  const pattern = basename(p)
  if (/[*?[\]]/.test(dir) || pattern.length > MAX_NAME_PATTERN) return []
  let names: string[]
  if (/[*?]/.test(pattern)) {
    // The folder is streamed and the scan capped (r2, PM): a folder of a million names is never listed whole.
    const budget = { left: CANDIDATE_MATCH_BUDGET }
    names = []
    let folder: Dir | undefined
    try {
      folder = await fsp.opendir(dir, { bufferSize: 256 })
      let seen = 0
      for await (const e of folder) {
        if (++seen > CANDIDATE_SCAN_MAX || budget.left <= 0 || names.length >= 500) break
        if ((pattern.startsWith('.') || !e.name.startsWith('.')) && globMatch(pattern, e.name, budget)) names.push(e.name)
      }
    } catch { return [] } finally { await folder?.close().catch(() => undefined) }
  } else names = [pattern]
  const out: SecretFileCandidate[] = []
  for (const name of names.slice(0, 500)) {
    try {
      const st = await fsp.stat(join(dir, name))
      if (!st.isFile()) continue
      out.push({ path: join(dir, name), name, size: st.size, modifiedAt: st.mtime.toISOString(), ...(st.size > SECRET_FILE_MAX_BYTES ? { tooLarge: true as const } : {}) })
    } catch { /* gone or unreadable: not a candidate */ }
  }
  return out.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt)).slice(0, 20)
}
