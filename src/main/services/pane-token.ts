import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addSecretForRedaction } from './secrets/redactor'

/**
 * 439 s1 r2/r3 (the agent's reviews, PM rulings): which pane a secrets call comes from, proved rather than claimed.
 *
 * `x-hormesis-source-pane` and the ancestor-pid header are whatever the caller writes, so they carry no authority for
 * secrets. Instead every PTY spawn gets a fresh random token; the MCP server forwards it as `x-hormesis-pane-token`,
 * and main maps token → session → pane → project. A missing, unknown or retired token is no pane at all.
 *
 * r3/r4: the token is in NO process environment, and the pane's long-lived shell holds no capability at all. Only agent
 * panes (claude/codex) get one: a 0600 file in a 0700 directory private to this app process, whose path
 * (HORMESIS_PANE_TOKEN_FILE) is put ONLY on the agent CLI's launch line (`launchTokenPrefix`, a `VAR=value` prefix; the
 * whole line stays out of shell history by its leading space and, for zsh, the exact launch sentinel, r5). So the CLI and its children (its MCP server, which reads the
 * file per call) have it; the shell before the CLI starts, after it exits, or a plain shell pane, have nothing. The
 * file is removed when the token is retired (logical kill or release of the PTY, or its exit).
 *
 * THREAT MODEL (439, PM ruling): stop ordinary and accidental cross-project use and any header spoofing, and fail
 * closed. Every agent runs as the same macOS user, so this is NOT a sandbox between same-user processes: a process that
 * deliberately reads another pane's token file (or any of our files) gets what that user can read. The real boundary
 * is on the roadmap: a per-pane unix socket checked by kernel peer credentials (LOCAL_PEERPID in the pane's tree).
 *
 * r3/r4: every minted token is registered with the 306 redactor at once (journal, logger, API responses print
 * `[secret:HORMESIS_PANE_TOKEN]`) and is NEVER unregistered: a retired token joins `retired` and stays masked for the
 * rest of the process, so output still held anywhere (a boot-held journal, a replay, a logger buffer) and released
 * later is masked too. Nothing is unregistered before quit.
 */
export const PANE_TOKEN_FILE_ENV = 'HORMESIS_PANE_TOKEN_FILE'
export const PANE_TOKEN_HEADER = 'x-hormesis-pane-token'
export const PANE_TOKEN_REDACTION_NAME = 'HORMESIS_PANE_TOKEN'

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/
const sessionByToken = new Map<string, string>()
const tokenBySession = new Map<string, string>()
const fileByToken = new Map<string, string>()
/** Retired tokens: still masked by the redactor until the process ends (r4), never valid again. */
const retired = new Set<string>()
let dir: string | null = null

function tokenDir(): string {
  if (!dir) {
    dir = mkdtempSync(join(tmpdir(), 'hw-pane-tokens-')) // 0700, a fresh random name per app process
    const made = dir
    process.once('exit', () => { try { rmSync(made, { recursive: true, force: true }) } catch { /* best effort */ } })
  }
  return dir
}

function unlinkQuietly(file: string | undefined): void {
  if (!file) return
  try { unlinkSync(file) } catch { /* already gone */ }
}

/** A new token for a PTY session (replacing any earlier one for that session id), with the file its agent launch line names.
 *  The token is registered with the redactor before anything can print it. */
export function mintPaneToken(sessionId: string): { token: string; file: string } {
  const before = tokenBySession.get(sessionId)
  if (before) retire(before)
  const token = randomBytes(32).toString('base64url')
  addSecretForRedaction(PANE_TOKEN_REDACTION_NAME, token)
  const file = join(tokenDir(), randomBytes(16).toString('hex'))
  writeFileSync(file, token, { mode: 0o600, flag: 'wx' })
  sessionByToken.set(token, sessionId)
  tokenBySession.set(sessionId, token)
  fileByToken.set(token, file)
  return { token, file }
}

/** The session a token was minted for, or null (absent, malformed, unknown or retired). */
export function sessionForPaneToken(token: unknown): string | null {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null
  return sessionByToken.get(token) ?? null
}

function retire(token: string): void {
  const sessionId = sessionByToken.get(token)
  sessionByToken.delete(token)
  retired.add(token)
  if (sessionId !== undefined && tokenBySession.get(sessionId) === token) tokenBySession.delete(sessionId)
  unlinkQuietly(fileByToken.get(token))
  fileByToken.delete(token)
}

/** Retire a session's token: at the PTY's logical kill or release, and again (a no-op by then) at its exit. With
 *  `token`, only if it is still the current one: a late exit of an old PTY never revokes a newer token. */
export function dropPaneToken(sessionId: string, token?: string): void {
  const current = tokenBySession.get(sessionId)
  if (!current || (token !== undefined && token !== current)) return
  retire(current)
}

/** r4: the launch-line prefix that hands the token FILE to one agent CLI (`HORMESIS_PANE_TOKEN_FILE=<path>`), or null
 *  when the path is not plain enough to type unquoted (then the agent simply gets no token: secrets fail closed). */
export function launchTokenPrefix(file: string | undefined): string | null {
  return file && /^[A-Za-z0-9_./-]+$/.test(file) ? `${PANE_TOKEN_FILE_ENV}=${file}` : null
}

/** How many retired tokens stay masked (tests). */
export function retiredPaneTokenCount(): number {
  return retired.size
}

export function resetPaneTokensForTest(): void {
  for (const file of fileByToken.values()) unlinkQuietly(file)
  sessionByToken.clear()
  tokenBySession.clear()
  fileByToken.clear()
  retired.clear()
}
