import { readdir, stat, open, realpath, type FileHandle } from 'fs/promises'
import { createHash } from 'crypto'
import { existsSync, readdirSync, openSync, readSync, closeSync, statSync, fstatSync, type BigIntStats } from 'fs'
import { historyIsScoped, inHistoryScope } from './history-scope'
import { homedir } from 'os'
import { join } from 'path'
import type { AgentSession } from './agent-adapters/types'
import { getLogger } from './logger'

/**
 * Codex CLI session discovery — the Codex counterpart of claude-discovery.ts.
 *
 * Codex records every interactive session as a "rollout" file:
 *
 *   ~/.codex/sessions/YYYY/MM/DD/rollout-<ISO-timestamp>-<uuid>.jsonl
 *
 * The FILENAME embeds the session uuid, and the FIRST LINE is a
 * `session_meta` JSON record carrying the same id plus the session's cwd:
 *
 *   {"type":"session_meta","payload":{"id":"<uuid>","cwd":"C:\\Users\\...",...}}
 *
 * (Verified against codex-cli 0.144.5. Codex also indexes sessions in
 * ~/.codex/state_N.sqlite, but that filename is schema-versioned — the
 * rollout files are the stable interface.)
 *
 * Unlike Claude there is no `--session-id` flag, so HW can't own the id at
 * spawn time. Instead, tab-store schedules a post-spawn detection that calls
 * `findCodexSessionForCwd` here: find the rollout whose cwd matches the pane
 * and whose activity started after the pane spawned, and persist its uuid so
 * the next restart can `codex resume <uuid>`.
 */

const logger = getLogger('codex-discovery')

const SESSIONS_DIR = join(homedir(), '.codex', 'sessions')

// Containment form — for filenames (rollout-<ts>-<uuid>.jsonl embeds the id).
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
// ANCHORED form — for session ids, which end up typed into the user's shell
// as `codex resume <id>`. A value that merely CONTAINS a uuid (e.g.
// "<uuid>; rm -rf /") must be rejected outright, not partially matched.
const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// mtime slack for the "active since pane spawn" filter — absorbs clock/mtime
// granularity skew between HW's Date.now() and the filesystem.
const SLACK_MS = 5000

// Bounds — a long-lived install accumulates months of day-dirs and thousands
// of rollouts; every scan here must stay cheap even then.
const FIND_MAX_DAY_DIRS = 32
const FIND_MAX_FILES = 500
const RESOLVE_MAX_DAY_DIRS = 60

// Bounded head-read (same rationale as claude-discovery): streams can hang on
// locked/networked files; a direct read of N bytes returns deterministically.
// The session_meta FIRST LINE is big — it embeds the entire base-instructions
// system prompt (~20-30KB observed on 0.144.5) — so the initial read must
// comfortably exceed that, with a one-step escalation for pathological cases.
// (An 8KB cap here originally made every real rollout parse as malformed.)
const META_HEAD_BYTES = 64 * 1024
const META_HEAD_BYTES_MAX = 1024 * 1024
const PREVIEW_HEAD_BYTES = 256 * 1024
const PREVIEW_MAX_LINES = 60

/** Normalize a path for cwd equality: strip the Windows `\\?\` long-path
 *  prefix (the state db uses it; rollout metas usually don't), unify
 *  separators, drop any trailing slash, and case-fold on win32 (NTFS is
 *  case-insensitive). Same policy as tab-store's cwd matcher. */
export function normalizeCwdForMatch(p: string, platform: NodeJS.Platform = process.platform): string {
  let out = p.replace(/^\\\\\?\\/, '').replace(/\\/g, '/')
  if (out.length > 1) out = out.replace(/\/+$/, '')
  if (platform === 'win32') out = out.toLowerCase()
  return out
}

/** Day-dir entries (absolute path + local date) under the sessions root,
 *  newest first. Tolerates junk entries; returns [] when the root is missing. */
async function listDayDirs(baseDir: string, strict = false): Promise<Array<{ path: string; date: Date }>> {
  const out: Array<{ path: string; date: Date }> = []
  let years: string[]
  try {
    years = await readdir(baseDir)
  } catch (error) {
    if (strict && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return []
  }
  for (const y of years) {
    if (!/^\d{4}$/.test(y)) continue
    let months: string[]
    try {
      months = await readdir(join(baseDir, y))
    } catch (error) {
      if (strict) throw error
      continue
    }
    for (const m of months) {
      if (!/^\d{2}$/.test(m)) continue
      let days: string[]
      try {
        days = await readdir(join(baseDir, y, m))
      } catch (error) {
        if (strict) throw error
        continue
      }
      for (const d of days) {
        if (!/^\d{2}$/.test(d)) continue
        out.push({
          path: join(baseDir, y, m, d),
          date: new Date(Number(y), Number(m) - 1, Number(d)),
        })
      }
    }
  }
  out.sort((a, b) => b.date.getTime() - a.date.getTime())
  return out
}

interface SessionMeta {
  id: string
  cwd: string
  startedAtMs: number | null
}

/** Internal review/title/spawn children are not independent terminal sessions.
 * Missing source is retained for older rollout formats. */
export function isInteractiveCodexMeta(meta: { source?: unknown; thread_source?: unknown } | undefined): boolean {
  return !!meta && (meta.source === undefined || (typeof meta.source === 'string' && !['guardian', 'subagent', 'internal'].includes(meta.source))) &&
    !['guardian_review', 'title_generation', 'subagent'].includes(String(meta.thread_source))
}

// Keep only identity fields, never the embedded (often 30 KB) base instructions.
// Stat on every use: replacement, truncation and appends invalidate immediately.
const ROOT_META_CACHE_MAX = 2048
const rootMetaCache = new Map<string, { stamp: string; meta: Record<string, any> }>()
const metaStamp = (s: BigIntStats) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`

/** The first-line session_meta payload of a rollout; unchanged heads reuse bounded identity-only evidence. */
function readRootMetaSync(filePath: string): Record<string, any> | null {
  let fd: number | undefined
  try {
    const stamp = metaStamp(statSync(filePath, { bigint: true }))
    const cached = rootMetaCache.get(filePath)
    if (cached?.stamp === stamp) {
      rootMetaCache.delete(filePath)
      rootMetaCache.set(filePath, cached)
      return cached.meta
    }
    rootMetaCache.delete(filePath)
    fd = openSync(filePath, 'r')
    const openedStamp = metaStamp(fstatSync(fd, { bigint: true }))
    for (const size of [META_HEAD_BYTES, META_HEAD_BYTES_MAX]) {
      const buffer = Buffer.alloc(size)
      const count = readSync(fd, buffer, 0, buffer.length, 0)
      const text = buffer.subarray(0, count).toString('utf8')
      const end = text.indexOf('\n')
      if (end < 0 && count === buffer.length) continue
      const record = JSON.parse(end < 0 ? text : text.slice(0, end))
      if (record.type !== 'session_meta' || !record.payload || typeof record.payload !== 'object') return null
      const meta = record.payload
      // Odd metadata still follows the existing validation path, without retention.
      if (typeof meta.id === 'string' && meta.id.length <= 256 && typeof meta.cwd === 'string' && meta.cwd.length <= 8192 &&
          [meta.source, meta.thread_source].every(v => v === undefined || (typeof v === 'string' && v.length <= 256)) &&
          stamp === openedStamp && stamp === metaStamp(fstatSync(fd, { bigint: true }))) {
        const compact = { id: meta.id, cwd: meta.cwd, source: meta.source, thread_source: meta.thread_source }
        rootMetaCache.set(filePath, { stamp, meta: compact })
        while (rootMetaCache.size > ROOT_META_CACHE_MAX) rootMetaCache.delete(rootMetaCache.keys().next().value!)
        return compact
      }
      return meta
    }
    return null
  } catch { rootMetaCache.delete(filePath); return null }
  finally { if (fd !== undefined) closeSync(fd) }
}

function isRootRollout(filePath: string, sessionId: string): boolean {
  const meta = readRootMetaSync(filePath)
  return !!meta && meta.id === sessionId && isInteractiveCodexMeta(meta)
}

/**
 * 269: the ROOT CLI session a Codex hook reported, checked against its own rollout: its file, recorded cwd,
 * and that it is an interactive `codex` (source "cli") session — never a guardian/subagent thread or a nested
 * `codex exec` that inherited the pane's environment. Null while the rollout is not on disk yet (Codex creates
 * it lazily, when the first turn starts) or when it is not such a session.
 */
export function codexCliSessionMeta(sessionId: string, baseDir: string = SESSIONS_DIR): { rolloutPath: string; cwd: string } | null {
  const path = resolveCodexRolloutPath(undefined, sessionId, baseDir)
  const meta = path ? readRootMetaSync(path) : null
  if (!path || !meta || meta.id !== sessionId || typeof meta.cwd !== 'string' || !meta.cwd) return null
  if (!(meta.source === undefined || meta.source === 'cli') || !isInteractiveCodexMeta(meta)) return null
  return { rolloutPath: path, cwd: meta.cwd }
}

/** Session start per the FILENAME timestamp (rollout-YYYY-MM-DDThh-mm-ss-…).
 *  Fallback when the meta line lacks a parseable timestamp. Interpreted as
 *  local time — whether codex stamps filenames in UTC or local is unverified,
 *  so this can be off by a timezone offset; still bounded, unlike mtime. */
function parseRolloutFilenameMs(name: string): number | null {
  const m = name.match(/^rollout-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})/)
  if (!m) return null
  const t = new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6]),
  ).getTime()
  return Number.isFinite(t) ? t : null
}

/** One bounded read of the file head. `complete` = EOF landed inside the
 *  buffer, i.e. we saw the whole file. */
async function readHead(
  filePath: string,
  bytes: number,
): Promise<{ text: string; complete: boolean } | null> {
  try {
    const handle = await open(filePath, 'r')
    try {
      const buffer = Buffer.alloc(bytes)
      const { bytesRead } = await handle.read(buffer, 0, bytes, 0)
      if (bytesRead === 0) return null
      return { text: buffer.subarray(0, bytesRead).toString('utf8'), complete: bytesRead < bytes }
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

/** First line of the file, escalating the read size once when the line is
 *  longer than the initial window. Null when unreadable or the first line
 *  exceeds even the max window. */
async function readFirstLine(filePath: string): Promise<string | null> {
  for (const size of [META_HEAD_BYTES, META_HEAD_BYTES_MAX]) {
    const head = await readHead(filePath, size)
    if (!head) return null
    const nl = head.text.indexOf('\n')
    if (nl !== -1) return head.text.slice(0, nl)
    if (head.complete) return head.text // single-line file
  }
  return null
}

/** Read + parse a rollout file's first-line session_meta. Null on anything
 *  unexpected — a malformed head must never break detection. The id is
 *  validated against UUID_EXACT_RE here, which doubles as the injection gate:
 *  these ids end up typed into the user's shell as `codex resume <id>`, and
 *  rollout content is just user-disk data. */
async function readSessionMeta(filePath: string, strict = false): Promise<SessionMeta | null> {
  const firstLine = await readFirstLine(filePath)
  if (firstLine === null) {
    if (strict) throw new Error('unreadable Codex session metadata')
    return null
  }
  try {
    const parsed = JSON.parse(firstLine) as {
      type?: string
      payload?: { id?: unknown; cwd?: unknown; timestamp?: unknown; source?: unknown; thread_source?: unknown }
    }
    if (parsed.type !== 'session_meta') throw new Error('invalid Codex session metadata')
    if (!isInteractiveCodexMeta(parsed.payload)) return null
    const id = typeof parsed.payload?.id === 'string' ? parsed.payload.id : ''
    const cwd = typeof parsed.payload?.cwd === 'string' ? parsed.payload.cwd : ''
    if (!UUID_EXACT_RE.test(id) || !cwd) throw new Error('invalid Codex session identity')
    const ts = typeof parsed.payload?.timestamp === 'string' ? Date.parse(parsed.payload.timestamp) : NaN
    return { id, cwd, startedAtMs: Number.isFinite(ts) ? ts : null }
  } catch (error) {
    if (strict) throw error
    return null
  }
}

/**
 * Find the codex session a freshly spawned pane landed in: the rollout whose
 * session_meta cwd matches the pane's cwd and whose session STARTED after the
 * pane spawned, excluding ids already claimed by other panes. When several
 * match (two codex panes launched into one cwd), the EARLIEST-started one
 * wins — pairing panes to sessions in spawn order, since the caller detects
 * panes in the order they spawned too.
 *
 * Started-after (not merely modified-after) is the authoritative filter: a
 * pre-existing codex session running in the same cwd from another terminal
 * has a fresh mtime too, and must never be claimed by a new pane. mtime is
 * kept only as a cheap pre-filter to skip head-reads on cold files.
 */
export async function findCodexSessionsForCwd(opts: {
  cwd: string
  sinceMs: number
  /** Receipt-only negative proof: canonical cwd and no partial/error scans. */
  forReceipt?: boolean
  excludeIds?: Set<string>
  baseDir?: string
  /** Platform whose path rules govern cwd matching (backslashes, case).
   *  Defaults to the host — pass it explicitly to resolve win32 paths from a
   *  non-Windows host, which is what makes this testable off-Windows. */
  platform?: NodeJS.Platform
}): Promise<{ sessionId: string; rolloutPath: string; startedAtMs: number }[]> {
  // F4c: a secondary instance only finds sessions of its own projects.
  if (!inHistoryScope(opts.cwd)) {
    if (opts.forReceipt) throw new Error('Codex receipt outside history scope')
    return []
  }
  const baseDir = opts.baseDir ?? SESSIONS_DIR
  const platform = opts.platform ?? process.platform
  const wantCwd = normalizeCwdForMatch(opts.forReceipt ? await realpath(opts.cwd) : opts.cwd, platform)
  const exclude = opts.excludeIds ?? new Set<string>()

  // Only descend into day-dirs that could contain activity since the spawn.
  // Minus one day: the dir date's timezone basis (UTC vs local) is
  // unverified across codex versions, and an extra day of scan is cheap.
  const cutoff = new Date(opts.sinceMs - SLACK_MS)
  cutoff.setDate(cutoff.getDate() - 1)
  cutoff.setHours(0, 0, 0, 0)
  const eligibleDirs = (await listDayDirs(baseDir, opts.forReceipt)).filter(d => d.date.getTime() >= cutoff.getTime())
  if (opts.forReceipt && eligibleDirs.length > FIND_MAX_DAY_DIRS) throw new Error('Codex receipt day limit exceeded')
  const dayDirs = eligibleDirs.slice(0, FIND_MAX_DAY_DIRS)

  let filesSeen = 0
  const matches: Array<{ sessionId: string; rolloutPath: string; startedAtMs: number }> = []
  for (const dir of dayDirs) {
    let names: string[]
    try {
      names = await readdir(dir.path)
    } catch (error) {
      if (opts.forReceipt) throw error
      continue
    }
    for (const name of names) {
      if (!name.startsWith('rollout-') || !name.endsWith('.jsonl')) continue
      if (!UUID_RE.test(name)) continue
      if (++filesSeen > FIND_MAX_FILES) {
        if (opts.forReceipt) throw new Error('Codex receipt file limit exceeded')
        break
      }
      const filePath = join(dir.path, name)
      let mtimeMs: number
      try {
        mtimeMs = (await stat(filePath)).mtimeMs
      } catch (error) {
        if (opts.forReceipt) throw error
        continue
      }
      // Cheap pre-filter only: a session started after spawn necessarily has
      // mtime after spawn, so this skips head-reads on cold files without
      // excluding any candidate the authoritative check below would keep.
      if (mtimeMs < opts.sinceMs - SLACK_MS) continue
      const meta = await readSessionMeta(filePath, opts.forReceipt)
      if (!meta) continue
      if (exclude.has(meta.id)) continue
      const candidateCwd = opts.forReceipt ? await realpath(meta.cwd).catch(() => meta.cwd) : meta.cwd
      if (normalizeCwdForMatch(candidateCwd, platform) !== wantCwd) continue
      // Authoritative filter: the session must have STARTED after the pane
      // spawned. mtime alone would match a pre-existing still-active session
      // in the same cwd. Meta timestamp first; filename timestamp as a
      // bounded fallback; mtime only as a last resort.
      const startedAtMs = meta.startedAtMs ?? parseRolloutFilenameMs(name) ?? mtimeMs
      if (!opts.forReceipt && startedAtMs < opts.sinceMs - SLACK_MS) continue
      matches.push({ sessionId: meta.id, rolloutPath: filePath, startedAtMs })
    }
    if (filesSeen > FIND_MAX_FILES) break
  }
  if (!matches.length) {
    logger.debug(`no codex session found for cwd=${opts.cwd} since=${opts.sinceMs}`)
  }
  return matches.sort((a,b) => a.startedAtMs - b.startedAtMs)
}

/** Ordinary durable discovery retains its earliest unclaimed candidate.
 * Receipts inspect candidates read-only and never call the tab-store binder. */
export async function findCodexSessionForCwd(opts: Parameters<typeof findCodexSessionsForCwd>[0]): Promise<Awaited<ReturnType<typeof findCodexSessionsForCwd>>[number] | null> {
  return (await findCodexSessionsForCwd(opts))[0] ?? null
}

/** True when the sessions root exists at all — restore uses this to decide
 *  whether a `codex resume --last` fallback has anything to resume. */
export function codexSessionsRootExists(baseDir: string = SESSIONS_DIR): boolean {
  return existsSync(baseDir)
}

/**
 * Resolve the on-disk rollout file for a session id, so restore can decide
 * between `codex resume <id>` (file present) and a fallback. Fast path is the
 * persisted path; on a miss we do a bounded FILENAME-ONLY scan (the uuid is
 * embedded in the name — no file reads needed), newest day-dirs first.
 * Sync on purpose: runs inside the synchronous boot-time restore path, same
 * as claudeSessionFileExists.
 */
/**
 * A Codex session's rollout file. In a SECONDARY instance (a demo) only a
 * rollout whose recorded cwd is inside a registered project folder is
 * returned (F4c): a session id must never reach the founder's conversations.
 */
export function resolveCodexRolloutPath(
  rolloutPath: string | undefined,
  sessionId: string,
  baseDir: string = SESSIONS_DIR,
): string | null {
  const path = resolveAnyCodexRolloutPath(rolloutPath, sessionId, baseDir)
  if (!path || !historyIsScoped()) return path
  const cwd = readRootMetaSync(path)?.cwd
  return inHistoryScope(typeof cwd === 'string' ? cwd : null) ? path : null
}

function resolveAnyCodexRolloutPath(
  rolloutPath: string | undefined,
  sessionId: string,
  baseDir: string,
): string | null {
  if (!sessionId || !UUID_EXACT_RE.test(sessionId)) return null
  if (rolloutPath && isRootRollout(rolloutPath, sessionId)) return rolloutPath
  if (!existsSync(baseDir)) return null
  const suffix = `-${sessionId.toLowerCase()}.jsonl`
  try {
    const dayDirs: Array<{ path: string; key: string }> = []
    for (const y of readdirSync(baseDir)) {
      if (!/^\d{4}$/.test(y)) continue
      for (const m of readdirSync(join(baseDir, y))) {
        if (!/^\d{2}$/.test(m)) continue
        for (const d of readdirSync(join(baseDir, y, m))) {
          if (!/^\d{2}$/.test(d)) continue
          dayDirs.push({ path: join(baseDir, y, m, d), key: `${y}-${m}-${d}` })
        }
      }
    }
    dayDirs.sort((a, b) => b.key.localeCompare(a.key))
    for (const dir of dayDirs.slice(0, RESOLVE_MAX_DAY_DIRS)) {
      for (const name of readdirSync(dir.path)) {
        if (name.toLowerCase().endsWith(suffix) && isRootRollout(join(dir.path, name), sessionId)) return join(dir.path, name)
      }
    }
  } catch {
    /* partial listing failure — treat as not found */
  }
  return null
}

/** The first REAL user prompt in the rollout head, or null when there isn't
 *  one yet. Codex prepends synthetic role=user records (<environment_context>…),
 *  so skip user texts that open with an angle bracket. Null (not a placeholder)
 *  lets callers distinguish "no prompt written yet" — the browser preview
 *  substitutes its own fallback, the auto-titler retries on the next sweep. */
function extractPreview(text: string): string | null {
  return scanPreview(text).title
}

/** extractPreview's answer, and how many lines of the head decide it (521): through the prompt's line, or every line
 *  scanned (at most PREVIEW_MAX_LINES) when there is none. */
function scanPreview(text: string): { title: string | null; lines: number } {
  let lines = 0
  for (const line of text.split('\n')) {
    if (++lines > PREVIEW_MAX_LINES) return { title: null, lines: PREVIEW_MAX_LINES }
    if (!line.includes('"role":"user"')) continue
    try {
      const parsed = JSON.parse(line) as {
        payload?: { role?: string; content?: Array<{ type?: string; text?: string }> }
      }
      if (parsed.payload?.role !== 'user') continue
      for (const item of parsed.payload.content ?? []) {
        const t = item?.text?.trim()
        if (t && !t.startsWith('<')) return { title: t.slice(0, 200), lines }
      }
    } catch {
      /* truncated / non-JSON line at the head boundary */
    }
  }
  return { title: null, lines }
}

/** Bytes of `head` through its first `lines` lines; all of it when it holds fewer line ends. */
function bytesThroughLine(head: Buffer, lines: number): number {
  let end = 0
  for (let i = 0; i < lines; i++) {
    const nl = head.indexOf(0x0a, end)
    if (nl === -1) return head.length
    end = nl + 1
  }
  return end
}

/**
 * The session's first real user prompt — used to auto-title a codex pane, since
 * codex (unlike claude) emits no OSC window-title sequence for HW to pick up.
 * Null when the rollout head holds only the session_meta and synthetic records
 * (a freshly spawned pane where the user hasn't typed yet), so the caller can
 * retry once there's real content. Bounded head read, same cap as the browser
 * preview.
 */
export async function readCodexSessionTitle(filePath: string): Promise<string | null> {
  const head = await readHead(filePath, PREVIEW_HEAD_BYTES)
  return head ? extractPreview(head.text) : null
}

/** 521: a rollout as it stood when its head was read. `file` is its device and inode, so a new file put at the path (an
 *  atomic replace) never passes for the old one; `change` is its mtime and ctime, so a rewrite that restores the mtime
 *  still shows. */
export interface CodexRolloutStamp { file: string; size: bigint; change: string }
/** 521: the title head, and whether its answer is final. A rollout is append-only, so the answer is final once the head
 *  names a first prompt, fills the read window, or holds PREVIEW_MAX_LINES lines; until then it can change only when the
 *  file does. A final answer keeps a hash of the bytes that decided it (`decided`: through the prompt's line, or every
 *  line scanned), which tells an append from a rewrite. */
export interface CodexTitleHead { title: string | null; settled: boolean; stamp: CodexRolloutStamp; decided?: { bytes: number; sha1: string } }

const rolloutStamp = (s: BigIntStats): CodexRolloutStamp => ({ file: `${s.dev}:${s.ino}`, size: s.size, change: `${s.mtimeNs}:${s.ctimeNs}` })
const sha1 = (b: Buffer): string => createHash('sha1').update(b).digest('hex')

/**
 * The auto-titler's read of a rollout, given its earlier answer for this path (`seen`). One stat; then
 * - the same file, size and change: `{ unchanged }`, nothing read;
 * - a final answer whose file only grew: the bytes that decided it, against `seen.decided`; the same bytes are an
 *   append, `{ unchanged }` with the new stamp (a truncation that regrew shows here: it rewrote them);
 * - anything else (another file at the path, truncated, rewritten, or an answer that was not final): the head again.
 * The 15 s sweep asks for every untitled Codex pane; it re-read each one's 256 KiB head on every tick (~79 MB a tick
 * in the 504 rig). Null when the rollout is missing or unreadable.
 */
export async function readCodexTitleHead(filePath: string, seen?: CodexTitleHead): Promise<CodexTitleHead | { unchanged: CodexRolloutStamp } | null> {
  let handle: FileHandle | undefined
  try {
    const before = rolloutStamp(await stat(filePath, { bigint: true }))
    if (seen && seen.stamp.file === before.file && seen.stamp.size === before.size && seen.stamp.change === before.change) return { unchanged: seen.stamp }
    handle = await open(filePath, 'r')
    // The stamp of the file this handle reads, not of whatever the path named a moment ago.
    const stamp = rolloutStamp(await handle.stat({ bigint: true }))
    if (seen?.settled && seen.decided && seen.stamp.file === stamp.file && stamp.size > seen.stamp.size) {
      const decided = Buffer.alloc(seen.decided.bytes)
      const { bytesRead } = await handle.read(decided, 0, decided.length, 0)
      if (bytesRead === decided.length && sha1(decided) === seen.decided.sha1) return { unchanged: stamp }
    }
    const buffer = Buffer.alloc(PREVIEW_HEAD_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    // Empty now: nothing to say until the file changes.
    if (bytesRead === 0) return { title: null, settled: false, stamp }
    const head = buffer.subarray(0, bytesRead)
    const text = head.toString('utf8')
    const { title, lines: decisive } = scanPreview(text)
    const lines = text.split('\n').length - 1
    if (title === null && bytesRead < buffer.length && lines < PREVIEW_MAX_LINES) return { title, settled: false, stamp }
    const decided = head.subarray(0, bytesThroughLine(head, decisive))
    return { title, settled: true, stamp, decided: { bytes: decided.length, sha1: sha1(decided) } }
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

/**
 * List recorded codex sessions, newest first — powers the codexAdapter's
 * listSessions with the real nested date layout (the old flat
 * `~/.codex/sessions/*.jsonl` assumption never matched anything).
 */
export async function listCodexSessions(opts?: {
  limit?: number
  baseDir?: string
}): Promise<AgentSession[]> {
  const baseDir = opts?.baseDir ?? SESSIONS_DIR
  const limit = opts?.limit ?? 200
  const sessions: AgentSession[] = []
  for (const dir of await listDayDirs(baseDir)) {
    let names: string[]
    try {
      names = await readdir(dir.path)
    } catch {
      continue
    }
    // Filenames start with rollout-<ISO-timestamp>, so a reverse lexical sort
    // is newest-first within the day.
    names.sort((a, b) => b.localeCompare(a))
    for (const name of names) {
      if (!name.startsWith('rollout-') || !name.endsWith('.jsonl')) continue
      if (!UUID_RE.test(name)) continue
      const filePath = join(dir.path, name)
      try {
        const st = await stat(filePath)
        const meta = await readSessionMeta(filePath)
        if (!meta) continue
        // Second bounded read for the preview — only for files that made the
        // cut, and only up to the head cap.
        const head = await readHead(filePath, PREVIEW_HEAD_BYTES)
        const preview = (head ? extractPreview(head.text) : null) ?? '(codex session)'
        // createdAt: prefer the session_meta timestamp (the true session start),
        // then the filename timestamp, then birthtime (0/absent on some FS),
        // then mtime. Powers the browser's "Date created" grouping the same way
        // Claude's birthtime does.
        const createdMs =
          // `||` not `??`: birthtime is 0 (not null) on filesystems that don't
          // record it, and `??` would happily take that 0 — dating the session
          // to 1970 and sorting it to the bottom of "Date created". 0 is never
          // a legitimate timestamp here, so falling through on it is correct.
          meta.startedAtMs || parseRolloutFilenameMs(name) || st.birthtimeMs || st.mtimeMs
        if (!inHistoryScope(meta.cwd)) continue // F4c: only this instance's projects in a secondary
        sessions.push({
          sessionId: meta.id,
          cwd: meta.cwd,
          createdAt: new Date(createdMs).toISOString(),
          lastActiveAt: new Date(st.mtimeMs).toISOString(),
          preview,
          messageCount: 0,
          filePath,
        })
        if (sessions.length >= limit) return sessions
      } catch {
        /* unreadable — skip */
      }
    }
  }
  return sessions
}
