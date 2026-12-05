import type { IpcMain } from 'electron'
import { open, readdir, realpath, stat, lstat } from 'fs/promises'
import { constants } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { CODEX_USAGE_IPC, CODEX_USAGE_STALE_MS, type CodexLogin, type CodexUsageHome, type CodexUsageSnapshot, type CodexUsageWindow } from '../../shared/codex-usage'
import { codexLogin, type CodexLoginReader } from './codex-login'
import { codexAuthEmail, type CodexAuthEmailReader } from './codex-auth-email'

/**
 * Account-level Codex usage (lane 191): the newest `rate_limits` record in any
 * rollout under each Codex home, open pane or not. See shared/codex-usage.ts
 * for the honesty rules.
 *
 * Cost model — nothing re-reads rollouts on a timer:
 *  - LISTING (stat only, no reads) finds the few most recently written
 *    rollouts; at most once per RESCAN_MS, bounded by day dirs and files.
 *    Rollouts live under the day the session STARTED, so a week-old session
 *    still running is found by mtime, not by folder date.
 *  - Between listings only those candidates are re-stat'ed.
 *  - A candidate is read only when it grew, and only the appended bytes. The
 *    first read of a file scans backwards from the end until it finds a record.
 */

const TOP_FILES = 4
const RESCAN_MS = 60_000
const MAX_DAY_DIRS = 45
const MAX_FILES = 600
const FIRST_CHUNK = 256 * 1024
const MAX_BACK = 8 * 1024 * 1024
const ROLLOUT_RE = /^rollout-.*\.jsonl$/

export type Parsed = { reading: CodexUsageHome['reading']; at: number | null }

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null)

function parseWindow(raw: unknown, now: number): CodexUsageWindow | 'absent' | 'bad' {
  if (raw === null || raw === undefined) return 'absent'
  const w = obj(raw)
  if (!w || !num(w.used_percent) || w.used_percent < 0 || w.used_percent > 100 || !num(w.window_minutes) || w.window_minutes <= 0) return 'bad'
  if (w.resets_at !== undefined && w.resets_at !== null && !num(w.resets_at)) return 'bad'
  const resetsAt = num(w.resets_at) ? w.resets_at : null
  return { windowMinutes: w.window_minutes, usedPercent: w.used_percent, resetsAt, expired: resetsAt !== null && resetsAt * 1000 <= now }
}

/**
 * One rollout line → a reading, or null when the line is not a Codex
 * `token_count` event carrying `rate_limits` (a chat message that merely
 * MENTIONS "rate_limits" is not a record). Strict: a record with a shape we
 * don't know is `unparsable`, never a partial reading.
 */
export function parseRateLimitsLine(line: string, now: number = Date.now()): Parsed | null {
  let e: Record<string, unknown> | null
  try { e = obj(JSON.parse(line)) } catch { return null }
  const p = obj(e?.payload)
  if (!e || e.type !== 'event_msg' || !p || p.type !== 'token_count' || !('rate_limits' in p)) return null
  const ts = typeof e.timestamp === 'string' ? Date.parse(e.timestamp) : NaN
  const at = Number.isFinite(ts) ? ts : null
  const unknown = (why: 'no-limits' | 'unparsable'): Parsed => ({ reading: { ok: false, why, observedAt: at }, at })
  if (p.rate_limits === null) return unknown('no-limits')
  const limits = obj(p.rate_limits)
  if (!limits || at === null) return unknown('unparsable')
  const primary = parseWindow(limits.primary, now), secondary = parseWindow(limits.secondary, now)
  if (primary === 'bad' || secondary === 'bad') return unknown('unparsable')
  const windows = [primary, secondary].filter((w): w is CodexUsageWindow => w !== 'absent')
  if (!windows.length) return unknown('no-limits')
  const rawCredits = obj(limits.credits)
  const balance = rawCredits?.balance
  const credits = rawCredits ? {
    hasCredits: typeof rawCredits.has_credits === 'boolean' ? rawCredits.has_credits : null,
    unlimited: typeof rawCredits.unlimited === 'boolean' ? rawCredits.unlimited : null,
    balance: (num(balance) || typeof balance === 'string' && /^\d+(\.\d+)?$/.test(balance)) && Number.isFinite(Number(balance)) && Number(balance) >= 0 ? Number(balance) : null,
  } : undefined
  return {
    at,
    reading: {
      ok: true, source: 'codex-rollout-undocumented', observedAt: at,
      stale: now - at > CODEX_USAGE_STALE_MS || windows.every((w) => w.expired),
      planType: typeof limits.plan_type === 'string' ? limits.plan_type : null,
      limitId: typeof limits.limit_id === 'string' ? limits.limit_id : null,
      windows, ...(credits ? { credits } : {}),
    },
  }
}

/** The last record in a text span, scanning complete lines newest first. */
function lastRecord(lines: string[], now: number): { line: string; parsed: Parsed } | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (!line.includes('"rate_limits"')) continue
    const parsed = parseRateLimitsLine(line, now)
    if (parsed) return { line, parsed }
  }
  return null
}

async function readRange(path: string, start: number, end: number): Promise<string> {
  const fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const buf = Buffer.alloc(end - start)
    const { bytesRead } = await fh.read(buf, 0, buf.length, start)
    return buf.subarray(0, bytesRead).toString('utf8')
  } finally { await fh.close() }
}

/** Complete lines of [start, end): drop a leading partial line unless start is 0 or follows a newline, and the unterminated tail. */
function completeLines(text: string, startsAtLine: boolean): { lines: string[]; consumed: number } {
  const lastNl = text.lastIndexOf('\n')
  if (lastNl < 0) return { lines: [], consumed: 0 }
  const body = text.slice(0, lastNl)
  const lines = body.split('\n')
  if (!startsAtLine) lines.shift()
  return { lines, consumed: Buffer.byteLength(text.slice(0, lastNl + 1), 'utf8') }
}

interface FileTail { ino: number; size: number; mtimeMs: number; scanned: number; line: string | null; history: Parsed[] }

/** Incremental tail of one Codex home's newest rollouts. */
export class CodexHomeTail {
  private tails = new Map<string, FileTail>()
  private candidates: Array<{ path: string; mtimeMs: number }> = []
  private listedAt = -Infinity
  /** Test/diagnostic counters: how many bytes were actually read, how many listings ran. */
  readonly stats = { bytesRead: 0, listings: 0 }

  constructor(readonly sessionsDir: string, private historyEnabled = false) {}

  /** Sanitized observations only; bounded to the last hour and current candidate files. */
  history(now: number): Parsed[] {
    return [...this.tails.values()].flatMap((t) => t.history).filter((p) => p.at !== null && p.at >= now - 3600_000 && p.at <= now)
  }

  private observations(lines: string[], now: number): Parsed[] {
    return this.historyEnabled ? lines.filter((line) => line.includes('"rate_limits"')).map((line) => parseRateLimitsLine(line, now)).filter((p): p is Parsed => p !== null && p.at !== null && p.at >= now - 3600_000 && p.at <= now) : []
  }

  private async list(): Promise<void> {
    this.stats.listings++
    const files: Array<{ path: string; mtimeMs: number }> = []
    const numeric = async (dir: string) => (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isDirectory() && /^\d+$/.test(entry.name)).map((entry) => entry.name).sort().reverse()
    let days = 0
    outer: for (const y of await numeric(this.sessionsDir)) {
      for (const m of await numeric(join(this.sessionsDir, y))) {
        for (const d of await numeric(join(this.sessionsDir, y, m))) {
          if (++days > MAX_DAY_DIRS || files.length >= MAX_FILES) break outer
          const dir = join(this.sessionsDir, y, m, d)
          for (const name of await readdir(dir).catch(() => [] as string[])) {
            if (!ROLLOUT_RE.test(name) || files.length >= MAX_FILES) continue
            const st = await lstat(join(dir, name)).catch(() => null)
            if (st?.isFile()) files.push({ path: join(dir, name), mtimeMs: st.mtimeMs })
          }
        }
      }
    }
    files.sort((a, b) => b.mtimeMs - a.mtimeMs)
    this.candidates = files.slice(0, TOP_FILES)
    for (const p of this.tails.keys()) if (!this.candidates.some((c) => c.path === p)) this.tails.delete(p)
  }

  private async tail(path: string, now: number): Promise<(Parsed & { at: number }) | null> {
    const st = await stat(path).catch(() => null)
    if (!st) { this.tails.delete(path); return null }
    let t = this.tails.get(path)
    // Start over when the bytes we already read may have changed: truncated, replaced by another file (new inode,
    // whatever its size), or rewritten in place to the same size (mtime moved without growth). Appends keep all three.
    if (t && (st.size < t.scanned || st.ino !== t.ino || (st.size === t.size && st.mtimeMs !== t.mtimeMs))) t = undefined
    if (!t) {
      // First sight: walk back from the end until a record is found.
      t = { ino: st.ino, size: 0, mtimeMs: 0, scanned: 0, line: null, history: [] }
      for (let back = FIRST_CHUNK; ; back *= 2) {
        const start = Math.max(0, st.size - Math.min(back, MAX_BACK))
        const text = await readRange(path, start, st.size); this.stats.bytesRead += text.length
        const { lines, consumed } = completeLines(text, start === 0)
        t.scanned = start + consumed
        const hit = lastRecord(lines, now)
        t.history = this.observations(lines, now)
        if (hit) t.line = hit.line
        if (hit && (!this.historyEnabled || lines.some((line) => { if (!line.includes('"rate_limits"')) return false; const p = parseRateLimitsLine(line, now); return p?.at != null && p.at <= now - 3600_000 }))) break
        if (start === 0 || back >= MAX_BACK) break
      }
    } else if (st.size > t.scanned) {
      // Grown: read only what was appended since the last complete line.
      const start = Math.max(t.scanned, st.size - MAX_BACK)
      const text = await readRange(path, start, st.size); this.stats.bytesRead += text.length
      const { lines, consumed } = completeLines(text, start === t.scanned)
      t.scanned = start + consumed
      const hit = lastRecord(lines, now)
      if (hit) t.line = hit.line
      t.history = [...t.history, ...this.observations(lines, now)].filter((p) => p.at! >= now - 3600_000)
    }
    t.size = st.size; t.mtimeMs = st.mtimeMs
    this.tails.set(path, t)
    if (t.line === null) return null
    const parsed = parseRateLimitsLine(t.line, now)
    // A record with no timestamp can't be ordered by its own time; its file's mtime is an upper bound on when it
    // was written. Ranking it there means it wins against any good record written before that moment — the
    // chip then says unknown rather than resurrect an older reading (verifier round 192b).
    return parsed && { ...parsed, at: parsed.at ?? st.mtimeMs }
  }

  /** The newest record across the candidates; `no-reading` when none has one. */
  async read(now: number = Date.now()): Promise<CodexUsageHome['reading']> {
    if (now - this.listedAt >= RESCAN_MS) { await this.list(); this.listedAt = now }
    let best: (Parsed & { at: number }) | null = null
    for (const c of this.candidates) {
      const parsed = await this.tail(c.path, now)
      // Newest record decides; ties go to the unknown one, so a doubt is never outvoted by an equal-time reading.
      if (parsed && (!best || parsed.at > best.at || (parsed.at === best.at && !parsed.reading.ok))) best = parsed
    }
    return best?.reading ?? { ok: false, why: 'no-reading', observedAt: null }
  }
}

export interface CodexUsageDeps {
  home: string
  env: NodeJS.ProcessEnv
  /** 206: the home's account via `codex login status` (cached 10 min). Absent: not asked (tests). */
  login?: Pick<CodexLoginReader, 'get'>
  /** 212: the email for a home the CLI says is on a ChatGPT login (codex-auth-email.ts, the only auth.json reader). */
  authEmail?: Pick<CodexAuthEmailReader, 'get'>
}

/**
 * Codex homes on this Mac: $CODEX_HOME, ~/.codex, and ~/.codex-<name> /
 * ~/.codex_<name> siblings — each only when it has a sessions folder.
 * Deduped by real path (a symlinked home is one home).
 */
export async function discoverCodexHomes(deps: CodexUsageDeps): Promise<Array<{ label: string; dir: string; sessionsDir: string; agentsHere: boolean }>> {
  const raw: Array<{ label: string; dir: string }> = []
  if (deps.env.CODEX_HOME) raw.push({ label: 'CODEX_HOME', dir: deps.env.CODEX_HOME })
  raw.push({ label: 'codex', dir: join(deps.home, '.codex') })
  for (const name of (await readdir(deps.home).catch(() => [] as string[])).sort()) {
    if (/^\.codex[-_][\w.-]+$/.test(name)) raw.push({ label: name.slice(1), dir: join(deps.home, name) })
  }
  // 264: HW never sets CODEX_HOME per pane, so every Codex pane runs on the app's $CODEX_HOME, else ~/.codex.
  const paneHome = await realpath(deps.env.CODEX_HOME || join(deps.home, '.codex')).catch(() => deps.env.CODEX_HOME || join(deps.home, '.codex'))
  const seen = new Set<string>(), out: Array<{ label: string; dir: string; sessionsDir: string; agentsHere: boolean }> = []
  for (const h of raw) {
    const sessionsDir = join(h.dir, 'sessions')
    const st = await stat(sessionsDir).catch(() => null)
    if (!st?.isDirectory()) continue
    const real = await realpath(h.dir).catch(() => h.dir)
    if (seen.has(real)) continue
    seen.add(real); out.push({ ...h, sessionsDir, agentsHere: real === paneHome })
  }
  return out
}

export class CodexUsageReader {
  private tails = new Map<string, CodexHomeTail>()
  private homes: Awaited<ReturnType<typeof discoverCodexHomes>> = []
  private homesAt = -Infinity
  private inflight: Promise<CodexUsageSnapshot> | null = null

  constructor(private deps: CodexUsageDeps = { home: homedir(), env: process.env, login: codexLogin, authEmail: codexAuthEmail }) {}

  /** Single-flight: concurrent callers (several windows, focus + poll) share one pass. */
  read(now: number = Date.now()): Promise<CodexUsageSnapshot> {
    this.inflight ??= this.pass(now).finally(() => { this.inflight = null })
    return this.inflight
  }

  private async pass(now: number): Promise<CodexUsageSnapshot> {
    if (now - this.homesAt >= RESCAN_MS) {
      this.homes = await discoverCodexHomes(this.deps); this.homesAt = now
      for (const k of this.tails.keys()) if (!this.homes.some((h) => h.sessionsDir === k)) this.tails.delete(k)
    }
    const homes: CodexUsageHome[] = []
    for (const h of this.homes) {
      let tail = this.tails.get(h.sessionsDir)
      if (!tail) { tail = new CodexHomeTail(h.sessionsDir); this.tails.set(h.sessionsDir, tail) }
      const reading = await tail.read(now).catch((): CodexUsageHome['reading'] => ({ ok: false, why: 'no-reading', observedAt: null }))
      const dir = h.dir.startsWith(this.deps.home) ? '~' + h.dir.slice(this.deps.home.length) : h.dir
      let login: CodexLogin | undefined = this.deps.login ? await this.deps.login.get(h.dir, now).catch((): CodexLogin => ({ kind: 'unknown' })) : undefined
      // 212: the CLI says "ChatGPT" but not as whom; the id_token's email claim does. Only for a confirmed ChatGPT login.
      if (login?.kind === 'chatgpt' && this.deps.authEmail) {
        const email = await this.deps.authEmail.get(h.dir, now).catch(() => null)
        if (email) login = { kind: 'email', email }
      }
      homes.push({ label: h.label, dir, reading, agentsHere: h.agentsHere, ...(login ? { login } : {}) })
    }
    return { homes, checkedAt: now }
  }
}

export const codexUsage = new CodexUsageReader()

export function registerCodexUsageHandlers(ipc: Pick<IpcMain, 'handle'>, reader: Pick<CodexUsageReader, 'read'> = codexUsage): void {
  ipc.handle(CODEX_USAGE_IPC.read, () => reader.read())
}
