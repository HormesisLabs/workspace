import { readFile, writeFile, rename, unlink, mkdir } from 'fs/promises'
import { dirname } from 'path'
import { assertPrimaryForGlobalWrite } from './instance'
import { DELETE_FILE, rewriteFileAtomic } from './settings-atomic-write'

/**
 * Opt-in install/uninstall of the Workspace statusLine in Claude's
 * settings.json. Paths are always injected: nothing here resolves a home or
 * userData directory, so a test can never reach the real ~/.claude.
 *
 * The file is the USER'S, so this edits text, not objects:
 *  - Only the top-level `statusLine` member is touched. Every other byte —
 *    key order, indentation, line endings, other keys the user or Claude Code
 *    rewrote meanwhile — is left exactly as found.
 *  - The prior member is recorded as its exact source text (or its absence),
 *    so disabling restores it byte-for-byte rather than re-serialising it.
 *  - A prior user statusLine keeps all its fields (padding, refreshInterval,
 *    ...); only `command` becomes ours, and ours runs the original command.
 */

export const STATUSLINE_MARKER = 'hormesis-workspace-statusline'

export interface StatusLinePaths {
  /** Claude Code's user settings.json. */
  settingsPath: string
  /** Workspace-owned record of what was there before (userData). */
  statePath: string
}

type Prior =
  /** settings.json did not exist. */
  | { kind: 'no-file' }
  /** An empty object; `interior` is the exact text between its braces. */
  | { kind: 'absent-empty'; interior: string }
  /** No statusLine among other members. */
  | { kind: 'absent' }
  /** Exact source text of the prior statusLine value. */
  | { kind: 'value'; raw: string }
  /** Our entry was found with no record of what preceded it. */
  | { kind: 'unknown' }

export interface StatusLineState {
  version: 1
  prior: Prior
  /** The user's own statusLine command we chain to, if any. */
  chainCommand: string | null
  /** G2a r4: when Workspace's line displaced a `prior` value (ms). Several such states for one shared settings.json: the
   *  latest holds what the user had live last. Absent in states saved before 1.0.6. */
  displacedAt?: number
}

export type EnableOutcome = 'installed' | 'updated' | 'unchanged' | 'adopted'
export type DisableOutcome = 'restored' | 'not-installed' | 'user-replaced' | 'already-removed'

export class StatusLineError extends Error {}

// ── JSON text scanning ──────────────────────────────────────────────────

interface Member { key: string; keyStart: number; keyEnd: number; valueStart: number; valueEnd: number }
interface Scan { open: number; close: number; members: Member[] }

const WS = new Set([' ', '\t', '\n', '\r'])

function skipWs(t: string, i: number): number {
  while (i < t.length && WS.has(t[i])) i++
  return i
}

function stringEnd(t: string, i: number): number {
  for (i++; i < t.length; i++) {
    if (t[i] === '\\') i++
    else if (t[i] === '"') return i + 1
  }
  throw new StatusLineError('unterminated string')
}

function valueEnd(t: string, i: number): number {
  if (t[i] === '"') return stringEnd(t, i)
  if (t[i] === '{' || t[i] === '[') {
    let depth = 0
    for (; i < t.length; i++) {
      const c = t[i]
      if (c === '"') { i = stringEnd(t, i) - 1; continue }
      if (c === '{' || c === '[') depth++
      else if (c === '}' || c === ']') { if (--depth === 0) return i + 1 }
    }
    throw new StatusLineError('unterminated container')
  }
  while (i < t.length && !WS.has(t[i]) && t[i] !== ',' && t[i] !== '}' && t[i] !== ']') i++
  return i
}

/** Top-level members of a JSON object text, with exact source offsets. */
export function scanTopLevel(text: string): Scan {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  let parsed: unknown
  try { parsed = JSON.parse(body) } catch (err) {
    throw new StatusLineError(`settings.json is not valid JSON: ${err instanceof Error ? err.message : String(err)}`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new StatusLineError('settings.json is not a JSON object')
  let i = skipWs(text, text.length - body.length)
  const open = i++
  const members: Member[] = []
  for (;;) {
    i = skipWs(text, i)
    if (text[i] === '}') return { open, close: i, members }
    const keyStart = i, keyEnd = stringEnd(text, i)
    const key = JSON.parse(text.slice(keyStart, keyEnd)) as string
    i = skipWs(text, keyEnd) + 1 // ':'
    const valueStart = skipWs(text, i)
    const end = valueEnd(text, valueStart)
    members.push({ key, keyStart, keyEnd, valueStart, valueEnd: end })
    i = skipWs(text, end)
    if (text[i] === ',') i++
  }
}

function findStatusLine(scan: Scan): Member | undefined {
  const found = scan.members.filter(m => m.key === 'statusLine')
  // JSON.parse keeps the last duplicate; editing either one silently is a guess.
  if (found.length > 1) throw new StatusLineError('settings.json has duplicate statusLine keys')
  return found[0]
}

function lineIndent(text: string, at: number): string | null {
  const lineStart = text.lastIndexOf('\n', at - 1) + 1
  const indent = text.slice(lineStart, at)
  return lineStart > 0 && /^[ \t]*$/.test(indent) ? indent : null
}

/** Render a value to sit at `indent`, multi-line only if the file is. */
function render(value: unknown, indent: string | null, unit: string, eol: string): string {
  if (indent === null) return JSON.stringify(value)
  return JSON.stringify(value, null, unit).split('\n').join(eol + indent)
}

function commandOf(value: unknown): string | null {
  const v = value as { command?: unknown } | null
  return v && typeof v === 'object' && typeof v.command === 'string' ? v.command : null
}

export function isOurStatusLine(value: unknown): boolean {
  return commandOf(value)?.includes(STATUSLINE_MARKER) ?? false
}

/** The user's statusLine with only `command` swapped; key order is kept. */
function wrap(prior: unknown, command: string): Record<string, unknown> {
  if (!prior || typeof prior !== 'object' || Array.isArray(prior)) return { type: 'command', command }
  const next: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(prior)) next[k] = k === 'command' ? command : v
  if (!('type' in next)) next.type = 'command'
  if (!('command' in next)) next.command = command
  return next
}

// ── Pure text transforms (exported for tests) ───────────────────────────

export function applyStatusLine(text: string | null, command: string): { text: string; state: StatusLineState; outcome: EnableOutcome } {
  if (text === null) {
    const value = { type: 'command', command }
    return { text: `{\n  "statusLine": ${render(value, '  ', '  ', '\n')}\n}\n`, state: { version: 1, prior: { kind: 'no-file' }, chainCommand: null }, outcome: 'installed' }
  }
  const scan = scanTopLevel(text)
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const current = findStatusLine(scan)
  if (current) {
    const raw = text.slice(current.valueStart, current.valueEnd)
    const value = JSON.parse(raw) as unknown
    if (isOurStatusLine(value)) {
      throw new StatusLineError('already-ours') // the caller decides between unchanged/updated/adopted
    }
    const type = (value as { type?: unknown } | null)?.type
    if (!value || typeof value !== 'object' || Array.isArray(value) || (type !== undefined && type !== 'command')) {
      throw new StatusLineError('existing statusLine is not a command statusLine; left untouched')
    }
    const indent = lineIndent(text, current.keyStart)
    const unit = indent ?? '  '
    const next = text.slice(0, current.valueStart) + render(wrap(value, command), indent, unit, eol) + text.slice(current.valueEnd)
    return { text: next, state: { version: 1, prior: { kind: 'value', raw }, chainCommand: commandOf(value)?.trim() ? commandOf(value) : null }, outcome: 'installed' }
  }
  const value = { type: 'command', command }
  if (scan.members.length === 0) {
    const interior = text.slice(scan.open + 1, scan.close)
    const snippet = `${eol}  "statusLine": ${render(value, '  ', '  ', eol)}${eol}`
    return { text: text.slice(0, scan.open + 1) + snippet + text.slice(scan.close), state: { version: 1, prior: { kind: 'absent-empty', interior }, chainCommand: null }, outcome: 'installed' }
  }
  const last = scan.members[scan.members.length - 1]
  const first = scan.members[0]
  // Copy the file's own separators so the inserted member reads like its neighbours.
  const between = scan.members.length > 1
    ? text.slice(scan.members[scan.members.length - 2].valueEnd, last.keyStart)
    : ',' + text.slice(scan.open + 1, first.keyStart)
  const colon = text.slice(last.keyEnd, last.valueStart)
  const indent = lineIndent(text, last.keyStart)
  const snippet = `${between}"statusLine"${colon}${render(value, indent, indent || '  ', eol)}`
  return { text: text.slice(0, last.valueEnd) + snippet + text.slice(last.valueEnd), state: { version: 1, prior: { kind: 'absent' }, chainCommand: null }, outcome: 'installed' }
}

/** Swap only the command inside our existing entry (node path moved). */
export function replaceOurCommand(text: string, command: string): string | null {
  const scan = scanTopLevel(text)
  const current = findStatusLine(scan)
  if (!current) return null
  const value = JSON.parse(text.slice(current.valueStart, current.valueEnd)) as unknown
  if (!isOurStatusLine(value)) return null
  if (commandOf(value) === command) return text
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const indent = lineIndent(text, current.keyStart)
  return text.slice(0, current.valueStart) + render(wrap(value, command), indent, indent || '  ', eol) + text.slice(current.valueEnd)
}

/** Undo applyStatusLine. `null` text result means "delete the file". */
export function restoreStatusLine(text: string | null, state: StatusLineState | null): { text: string | null; outcome: DisableOutcome } {
  if (text === null) return { text: null, outcome: 'already-removed' }
  const scan = scanTopLevel(text)
  const current = findStatusLine(scan)
  if (!current) return { text, outcome: 'already-removed' }
  if (!isOurStatusLine(JSON.parse(text.slice(current.valueStart, current.valueEnd)))) return { text, outcome: 'user-replaced' }
  const prior: Prior = state?.prior ?? { kind: 'unknown' }
  if (prior.kind === 'value') {
    return { text: text.slice(0, current.valueStart) + prior.raw + text.slice(current.valueEnd), outcome: 'restored' }
  }
  const index = scan.members.indexOf(current)
  if (scan.members.length === 1) {
    const interior = prior.kind === 'absent-empty' ? prior.interior : ''
    const next = text.slice(0, scan.open + 1) + interior + text.slice(scan.close)
    // We created the file: remove it only if nothing else was added since.
    if (prior.kind === 'no-file' && next === '{}\n') return { text: null, outcome: 'restored' }
    return { text: next, outcome: 'restored' }
  }
  const next = index > 0
    ? text.slice(0, scan.members[index - 1].valueEnd) + text.slice(current.valueEnd)
    : text.slice(0, current.keyStart) + text.slice(scan.members[1].keyStart)
  return { text: next, outcome: 'restored' }
}

// ── File operations ─────────────────────────────────────────────────────

async function readOrNull(path: string): Promise<string | null> {
  try { return await readFile(path, 'utf8') } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

export async function readState(statePath: string): Promise<StatusLineState | null> {
  const raw = await readOrNull(statePath)
  if (raw === null) return null
  try {
    const s = JSON.parse(raw) as StatusLineState
    const p = s?.prior as Prior | undefined
    const priorOk = !!p && ((p.kind === 'value' && typeof p.raw === 'string') ||
      (p.kind === 'absent-empty' && typeof p.interior === 'string') || ['no-file', 'absent', 'unknown'].includes(p.kind))
    if (s.version !== 1 || !priorOk || !(s.chainCommand === null || typeof s.chainCommand === 'string')) return null
    return s
  } catch { return null }
}

async function writeState(statePath: string, state: StatusLineState): Promise<void> {
  await mkdir(dirname(statePath), { recursive: true })
  await writeFile(statePath + '.tmp', JSON.stringify(state, null, 2), { mode: 0o600 })
  await rename(statePath + '.tmp', statePath)
}

/**
 * Write settings.json only if it still holds what we read. Claude Code (or the
 * user) may rewrite the file between our read and write; clobbering that edit
 * would be worse than retrying. G2b r2 (Codex 2, Sonnet n1): the same
 * compare-and-swap as A12's hooks writes (`rewriteFileAtomic`): the folder is
 * made first, then one synchronous step reads, compares with what we read,
 * writes an exclusive temp and renames it over the file (the delete, likewise,
 * only if the bytes are still the ones we read), so nothing waits between the
 * look and the write. A symlinked settings.json is written through and stays a
 * link. A failed delete or write throws; never reported as done.
 */
async function casWrite(path: string, expected: string | null, next: string | null): Promise<boolean> {
  if (next !== null) await mkdir(dirname(path), { recursive: true })
  // RC F2 r2 (Isaac/Kip): an enable checks consent on entry, then awaits its reads and the state file. A Remove that ran
  // meanwhile and found no status line of Workspace's there (`claude-config.ts` returns early, outside `exclusive`) has
  // taken the answer back: asked again here, in the synchronous step that writes. An undo runs as cleanup and passes.
  assertPrimaryForGlobalWrite(next === null ? 'Claude statusLine (disable)' : 'Claude statusLine (enable)')
  const outcome = rewriteFileAtomic(path, (raw) => (raw === null ? null : raw.toString('utf8')) === expected
    ? { out: next ?? DELETE_FILE, outcome: true }
    : { out: null, outcome: false })
  return outcome === true
}

/** The state file once the undo is done: gone, or an error that says why (never swallowed). */
async function dropState(statePath: string): Promise<void> {
  try { await unlink(statePath) } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
}

let queue: Promise<unknown> = Promise.resolve()
/** Serialise every install/uninstall in this process. */
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn)
  queue = run.catch(() => {})
  return run
}

export function enableStatusLine(paths: StatusLinePaths, command: string): Promise<{ outcome: EnableOutcome; state: StatusLineState }> {
  assertPrimaryForGlobalWrite('Claude statusLine (enable)')
  if (!command.includes(STATUSLINE_MARKER)) return Promise.reject(new StatusLineError('command must carry the statusLine marker'))
  return exclusive(async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const text = await readOrNull(paths.settingsPath)
      const existing = await readState(paths.statePath)
      let result: { text: string; state: StatusLineState; outcome: EnableOutcome }
      try {
        result = applyStatusLine(text, command)
      } catch (err) {
        if (!(err instanceof StatusLineError) || err.message !== 'already-ours') throw err
        const state = existing ?? { version: 1 as const, prior: { kind: 'unknown' as const }, chainCommand: null }
        if (!existing) await writeState(paths.statePath, state)
        const next = replaceOurCommand(text!, command)!
        if (next === text) return { outcome: existing ? 'unchanged' : 'adopted', state }
        if (await casWrite(paths.settingsPath, text, next)) return { outcome: 'updated', state }
        continue
      }
      // Record the prior BEFORE touching settings: a crash in between leaves a
      // harmless state file, never an entry we cannot undo.
      await writeState(paths.statePath, result.state.prior.kind === 'value' ? { ...result.state, displacedAt: Date.now() } : result.state)
      if (await casWrite(paths.settingsPath, text, result.text)) return { outcome: result.outcome, state: result.state }
    }
    throw new StatusLineError('settings.json kept changing; statusLine not installed')
  })
}

export function disableStatusLine(paths: StatusLinePaths): Promise<{ outcome: DisableOutcome }> {
  assertPrimaryForGlobalWrite('Claude statusLine (disable)')
  return exclusive(async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const text = await readOrNull(paths.settingsPath)
      const state = await readState(paths.statePath)
      const hasOurs = text !== null && text.includes(STATUSLINE_MARKER)
      if (!state && !hasOurs) return { outcome: 'not-installed' }
      const result = restoreStatusLine(text, state)
      if (result.outcome === 'restored' && !(await casWrite(paths.settingsPath, text, result.text))) continue
      await dropState(paths.statePath)
      return { outcome: result.outcome }
    }
    throw new StatusLineError('settings.json kept changing; statusLine not removed')
  })
}

/** Current installed command, or null when our entry is absent. Never throws. */
export async function installedStatusLine(settingsPath: string): Promise<{ command: string } | null> {
  try {
    const text = await readOrNull(settingsPath)
    if (text === null || !text.includes(STATUSLINE_MARKER)) return null
    const member = findStatusLine(scanTopLevel(text))
    if (!member) return null
    const value = JSON.parse(text.slice(member.valueStart, member.valueEnd)) as unknown
    return isOurStatusLine(value) ? { command: commandOf(value)! } : null
  } catch { return null }
}
