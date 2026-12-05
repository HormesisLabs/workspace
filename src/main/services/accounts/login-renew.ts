import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'fs'
import { join } from 'path'
import { isLoginSuccess } from '../../../shared/login-stop'
import { folderShown, type SignInPlans } from '../../../shared/sign-in-plan'
import type { AccountProfile } from '../../../shared/accounts'

/**
 * 730: a Settings sign-in renews the folder an expired profile uses, in place, and its success is the folder's proof.
 *
 * Measured (claude 2.1.333, a throwaway HOME and folder, a PATH stand-in for `security`; DELIVERY §1): a process reads
 * the Keychain item of the folder it runs in (`Claude Code-credentials` for ~/.claude with no CLAUDE_CONFIG_DIR, else
 * `Claude Code-credentials-<sha256(dir)[0..8]>`), so only a sign-in IN that folder renews it. `claude --session-id <id>
 * /login` opens the sign-in screen at start and writes /login's record pair to `<folder>/projects/<cwd as Claude names
 * it>/<id>.jsonl`, even in a fresh session: `<command-name>/login</command-name>` then `<local-command-stdout>Login
 * interrupted|successful</local-command-stdout>`, both `rowSource: 'local'`, stamped when /login ends.
 * r2 (review r1 item 1): the proof is read from THAT session's own file only (its id, the cwd the pane was opened in, a
 * regular file really inside the folder's projects/, no link), and only as /login's own result: a success line in any other
 * conversation of the project (one a move copied from another folder, say) is not this folder's. Evidence, never a
 * credential. Health never sees it (the pane is a shell).
 */

/** Claude's folder name for a cwd: every non-alphanumeric character becomes `-` (`conversation-tail.ts encodeCwd`). */
const projectFolder = (cwd: string): string => cwd.replace(/[^a-zA-Z0-9]/g, '-')

type Rec = { type?: unknown; sessionId?: unknown; rowSource?: unknown; isMeta?: unknown; timestamp?: unknown; message?: { content?: unknown } }

/** The newest /login that succeeded in session `sessionId`, written at or after `since`: a `Login successful` result that
 *  directly follows its `/login` command record (meta records between are skipped), both in that session. Null otherwise
 *  (a cancelled /login, a success before `since`, a quoted line, another session's record). Pure. */
export function renewalProofAt(jsonl: string, since: number, sessionId: string): number | null {
  let best: number | null = null
  let loginAsked = false
  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue
    let e: Rec
    try { e = JSON.parse(line) as Rec } catch { loginAsked = false; continue }
    if (e?.type !== 'user' || e.isMeta === true) { if (e?.type !== 'user') loginAsked = false; continue }
    const c = e.message?.content
    const local = e.sessionId === sessionId && (e.rowSource === undefined || e.rowSource === 'local') && typeof c === 'string'
    if (local && /^<command-name>\/login<\/command-name>/.test(c.trim())) { loginAsked = true; continue }
    if (local && loginAsked && /^<local-command-stdout>/.test(c.trim())) {
      const at = typeof e.timestamp === 'string' ? Date.parse(e.timestamp) : NaN
      if (isLoginSuccess(c) && Number.isFinite(at) && at >= since && (best === null || at > best)) best = at
    }
    loginAsked = false
  }
  return best
}

const MAX_BYTES = 4 * 1024 * 1024

function readCapped(path: string): string {
  const fd = openSync(path, 'r')
  try {
    const size = fstatSync(fd).size
    const start = Math.max(0, size - MAX_BYTES)
    const buf = Buffer.alloc(size - start)
    const n = readSync(fd, buf, 0, buf.length, start)
    return buf.subarray(0, n).toString('utf8')
  } finally { closeSync(fd) }
}

/** The pane's own session transcript, `<claudeDir>/projects/<cwd>/<sessionId>.jsonl` (the cwd as given, else its real path),
 *  when it is a regular file (never a link) really inside `claudeDir`'s projects/; else null. */
export function renewalTranscript(claudeDir: string, cwd: string, sessionId: string): string | null {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return null
  let projects: string
  try { projects = realpathSync(join(claudeDir, 'projects')) } catch { return null }
  const names = [projectFolder(cwd)]
  try { const real = projectFolder(realpathSync(cwd)); if (!names.includes(real)) names.push(real) } catch { /* the cwd as given */ }
  for (const name of names) {
    const path = join(claudeDir, 'projects', name, `${sessionId}.jsonl`)
    try {
      if (!lstatSync(path).isFile() || !lstatSync(join(claudeDir, 'projects', name)).isDirectory()) continue
      if (realpathSync(path) !== join(projects, name, `${sessionId}.jsonl`)) continue
      return path
    } catch { /* not there */ }
  }
  return null
}

/** The sign-in pane's /login success, read from its own session's transcript only. Read only, never a credential. */
export function findRenewalProof(claudeDir: string, cwd: string, sessionId: string, since: number): number | null {
  const path = renewalTranscript(claudeDir, cwd, sessionId)
  if (!path) return null
  try { return renewalProofAt(readCapped(path), since, sessionId) } catch { return null }
}

export const RENEW_POLL_MS = 2_000
export const RENEW_TIMEOUT_MS = 30 * 60_000

/** What the proof's taker answered: `done` (recorded), `retry` (not yet: identity unreadable, the save failed: look again
 *  next poll, the pane stays), `reject` (never: another account, or no longer the profile's folder). */
export type RenewalOutcome = 'done' | 'retry' | 'reject'

/** Poll the sign-in pane's session for its /login success until it is taken (`done`/`reject`), `open()` says the pane is
 *  gone (one last look first), or the timeout. A taker that throws counts as `retry`. `onEnd` hears every end, so a later
 *  click can watch again. Returns a stop. */
export function watchRenewal(opts: { claudeDir: string; cwd: string; sessionId: string; since: number; onProof(at: number): RenewalOutcome; onEnd?(): void; open?(): boolean; pollMs?: number; timeoutMs?: number; find?: typeof findRenewalProof; setInterval?: typeof setInterval; clearInterval?: typeof clearInterval; now?(): number }): () => void {
  const find = opts.find ?? findRenewalProof
  const set = opts.setInterval ?? setInterval, clear = opts.clearInterval ?? clearInterval
  const now = opts.now ?? Date.now
  const deadline = now() + (opts.timeoutMs ?? RENEW_TIMEOUT_MS)
  let done = false
  const stop = () => { if (done) return; done = true; clear(timer); opts.onEnd?.() }
  const probe = () => {
    if (done) return
    const gone = opts.open ? !opts.open() : false
    const at = find(opts.claudeDir, opts.cwd, opts.sessionId, opts.since)
    if (at !== null) {
      let outcome: RenewalOutcome
      try { outcome = opts.onProof(at) } catch { outcome = 'retry' }
      if (outcome !== 'retry') { stop(); return }
    }
    if (gone || now() >= deadline) stop()
  }
  const timer = set(probe, opts.pollMs ?? RENEW_POLL_MS)
  ;(timer as { unref?: () => void }).unref?.()
  return stop
}

/** What Settings' sign-in line needs, per profile: its folder as shown, and its live agents stopped at a sign-in counted by
 *  the folder their process runs in (the launch folder when pty-manager knows it, else the profile's). Pure. */
export function signInPlansFrom(profiles: Array<Pick<AccountProfile, 'id' | 'configDir'>>, stopped: Array<{ profileId: string; launchDir: string | null | undefined }>, home: string): SignInPlans {
  const out: SignInPlans = {}
  const byId = new Map(profiles.map((p) => [p.id, p]))
  for (const p of profiles) out[p.id] = { folder: folderShown(p.configDir, home), stopped: [] }
  for (const s of stopped) {
    const plan = out[s.profileId]
    if (!plan) continue
    const folder = folderShown(s.launchDir !== undefined ? s.launchDir : byId.get(s.profileId)?.configDir ?? null, home)
    const row = plan.stopped.find((x) => x.folder === folder)
    if (row) row.count++
    else plan.stopped.push({ folder, count: 1 })
  }
  return out
}
