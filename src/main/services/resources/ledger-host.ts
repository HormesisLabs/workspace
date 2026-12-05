import type { UsagePaneStore } from './usage-pane-store'
import { usageEvents } from './usage-events'
import { open, readdir, stat } from 'fs/promises'
import { existsSync, createReadStream, type BigIntStats } from 'fs'
import { createHash } from 'crypto'
import { createGunzip } from 'zlib'
import { inHistoryScope } from '../history-scope'
import { homedir } from 'os'
import { basename, dirname, join } from 'path'
import { getLogger } from '../logger'
import {
  CLAUDE_LINE_HINTS, CODEX_LINE_HINTS, ClaudeTranscriptParser, CodexRolloutParser, claudeCountsInWindow, codexCountsInWindow, mergeMax, workingMsInWindow,
  type ClaudeMessageUsage, type ClaudeTranscriptUsage, type CodexRolloutUsage, type TimeWindow, type TurnInterval,
} from './token-usage'
import {
  buildResourceLedger, resolveLedgerWindow,
  type LedgerInput, type LedgerPaneInput, type LedgerProjectInput, type LedgerTerminalInput, type LedgerUsageInput, type LedgerWindowKind, type ResourceLedger,
} from './ledger'

/**
 * Live side of the resource ledger: finds the transcripts, parses them
 * incrementally, and joins them with the fleet. Everything that touches
 * Electron or the file system is injected through `LedgerSources`, so the
 * scanner is testable against a temp directory.
 *
 * Transcripts are append-only, so a file is re-read only from the byte where
 * the previous scan stopped (the last complete line); a file that shrank or
 * changed identity is parsed again from the start. The per-file records are
 * kept unwindowed in memory and windowed at request time, so `today` and
 * `7d` share one parse. Files are read one at a time in 1 MiB chunks, never
 * whole: a day of transcripts on this host is 600 MB+. 523: the parse also
 * outlives the process (`fileStore`), so a start reads only what changed.
 */

const logger = getLogger('resources-ledger')

export const LEDGER_CACHE_MS = 10_000
const CHUNK = 1024 * 1024
/** Files older than this are not opened for today/7d; `since` widens it. */
const MAX_LOOKBACK_MS = 8 * 24 * 3600_000
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

/** One conversation's context facts (context caps). `lastInput` is the whole input of the last API
 *  message — fresh + cache writes + cache reads — i.e. the context that turn re-submitted. */
export interface ConversationUsage {
  conversationId: string
  cwd: string | null
  lastAt: number
  lastInput: number
  lastFresh: number
  lastOut: number
  hourInput: number
  hourFresh: number
  hourOut: number
  hourMessages: number
}

export interface ClaudeRoot {
  accountProfileId: string
  projectsDir: string
}

export interface LedgerSources {
  now?: () => number
  /** Local midnight for `today`. */
  dayStart?: (now: number) => number
  claudeRoots: () => ClaudeRoot[]
  codexSessionsDir: () => string
  projects: () => LedgerProjectInput[]
  panes: () => LedgerPaneInput[]
  terminals: () => LedgerTerminalInput[]
  ptys?: () => { live: number; ptmxMax: number | null } | null
  /** 523: where each file's parse outlives the process (ledger-live: a folder in userData). Without it, every start
   *  parses every transcript of the lookback from its first byte (608 MB in the 504 rig). */
  fileStore?: LedgerFileStore
  paneStore?: UsagePaneStore
}

/** 523: one file's parse as it stood, so the next start carries on instead of reading the file again. */
export interface StoredLedgerFile {
  kind: 'claude' | 'codex'
  file: string
  size: number
  change: string
  offset: number
  anchor: string | null
  /** The parser's saved state: ClaudeTranscriptParser.result() or CodexRolloutParser.state(). */
  state: unknown
}

export interface LedgerFileStore {
  get(path: string): Promise<StoredLedgerFile | undefined>
  put(path: string, entry: StoredLedgerFile): Promise<void>
}

interface FileState {
  /** Bytes consumed up to and including the last `\n`. */
  offset: number
  size: number
  /** 523: the file's identity (dev:ino) and change stamp (mtimeNs:ctimeNs), as 521 stamps a Codex rollout. */
  file: string
  change: string
  /** 523: SHA-1 of the ≤ ANCHOR_BYTES before `offset`; null for a gzip archive, which is read whole. */
  anchor: string | null
  kind: StoredLedgerFile['kind']
  parser: ClaudeTranscriptParser | CodexRolloutParser
  /** Set on every scan that saw the file; unset entries are dropped. */
  seen: number
  /** 523: parsed since the store last got it, and when it last did (0: never). */
  dirty: boolean
  storedAt: number
}

/** 523 r2: a stored entry's own fields, before its parser state is looked at (the parsers' `from` checks that). */
function storedMetaValid(s: StoredLedgerFile): boolean {
  const bytes = (n: unknown): boolean => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
  const pair = (x: unknown): boolean => typeof x === 'string' && /^\d+:\d+$/.test(x)
  if (!pair(s.file) || !pair(s.change) || !bytes(s.size) || !bytes(s.offset)) return false
  // An anchor exactly when something was consumed (a gzip archive is read whole: offset 0, no anchor).
  return s.anchor === null ? s.offset === 0 : typeof s.anchor === 'string' && /^[0-9a-f]{40}$/.test(s.anchor) && s.offset > 0
}

/** A file whose parse moved on is stored again at most this often; a crash re-reads at most this much of a tail. */
const STORE_EVERY_MS = 5 * 60_000
const ANCHOR_BYTES = 4096

const sha1 = (b: Buffer): string => createHash('sha1').update(b).digest('hex')

/** The ≤ ANCHOR_BYTES before `offset`. While their hash matches the stored anchor, the bytes before `offset` are still
 *  the ones that were parsed: a rewrite in place that regrows past the old end changes them. */
async function bytesBefore(path: string, offset: number): Promise<Buffer> {
  const length = Math.min(ANCHOR_BYTES, offset)
  const fh = await open(path, 'r')
  try {
    const buf = Buffer.alloc(length)
    const { bytesRead } = await fh.read(buf, 0, length, offset - length)
    return buf.subarray(0, bytesRead)
  } finally {
    await fh.close()
  }
}

interface ClaudeFile {
  path: string
  conversationId: string
  accountProfileId: string
  mtimeMs: number
}

/** `<root>/<folder>/<sid>.jsonl` and `<root>/<folder>/<sid>/subagents/*.jsonl` newer than `since`. */
export async function listClaudeTranscripts(roots: ClaudeRoot[], since: number): Promise<ClaudeFile[]> {
  const out: ClaudeFile[] = []
  for (const root of roots) {
    if (!existsSync(root.projectsDir)) continue
    let folders: string[]
    try {
      folders = await readdir(root.projectsDir)
    } catch {
      continue
    }
    for (const folder of folders) {
      const dir = join(root.projectsDir, folder)
      let entries: Array<{ name: string; isDirectory(): boolean }>
      try {
        entries = await readdir(dir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const entry of entries) {
        if (entry.isDirectory()) {
          if (!UUID_RE.test(entry.name)) continue
          const sub = join(dir, entry.name, 'subagents')
          let files: string[]
          try {
            files = await readdir(sub)
          } catch {
            continue
          }
          for (const f of files) {
            if (!/\.jsonl(?:\.gz)?$/.test(f)) continue
            const path = join(sub, f)
            const mtimeMs = await mtimeOf(path)
            if (mtimeMs !== null && mtimeMs >= since) out.push({ path, conversationId: entry.name.toLowerCase(), accountProfileId: root.accountProfileId, mtimeMs })
          }
        } else if (/\.jsonl(?:\.gz)?$/.test(entry.name)) {
          const sid = entry.name.replace(/\.jsonl(?:\.gz)?$/, '')
          if (!UUID_RE.test(sid)) continue
          const path = join(dir, entry.name)
          const mtimeMs = await mtimeOf(path)
          if (mtimeMs !== null && mtimeMs >= since) out.push({ path, conversationId: sid.toLowerCase(), accountProfileId: root.accountProfileId, mtimeMs })
        }
      }
    }
  }
  return out
}

/** `<dir>/YYYY/MM/DD/rollout-*-<uuid>.jsonl` for days on or after `since`'s day. */
export async function listCodexRollouts(baseDir: string, since: number): Promise<Array<{ path: string; conversationId: string; mtimeMs: number }>> {
  const out: Array<{ path: string; conversationId: string; mtimeMs: number }> = []
  if (!existsSync(baseDir)) return out
  // A rollout is filed under its start day (local); a session that started
  // before the window can still write inside it, so go back one extra day
  // and let the mtime filter decide.
  const floor = new Date(since - 24 * 3600_000)
  const floorKey = `${floor.getFullYear()}-${String(floor.getMonth() + 1).padStart(2, '0')}-${String(floor.getDate()).padStart(2, '0')}`
  try {
    for (const y of await readdir(baseDir)) {
      if (!/^\d{4}$/.test(y)) continue
      for (const m of await readdir(join(baseDir, y))) {
        if (!/^\d{2}$/.test(m)) continue
        for (const d of await readdir(join(baseDir, y, m))) {
          if (!/^\d{2}$/.test(d) || `${y}-${m}-${d}` < floorKey) continue
          const dir = join(baseDir, y, m, d)
          for (const name of await readdir(dir)) {
            if (!name.endsWith('.jsonl')) continue
            const id = name.slice(0, -'.jsonl'.length).match(/([0-9a-f-]{36})$/i)?.[1]
            if (!id || !UUID_RE.test(id)) continue
            const path = join(dir, name)
            const mtimeMs = await mtimeOf(path)
            if (mtimeMs !== null && mtimeMs >= since) out.push({ path, conversationId: id.toLowerCase(), mtimeMs })
          }
        }
      }
    }
  } catch (err) {
    logger.debug(`codex rollout listing failed: ${err}`)
  }
  return out
}

async function mtimeOf(path: string): Promise<number | null> {
  try {
    return (await stat(path)).mtimeMs
  } catch {
    return null
  }
}

const CLAUDE_HINTS = CLAUDE_LINE_HINTS.map((h) => Buffer.from(h))
const CODEX_HINTS = CODEX_LINE_HINTS.map((h) => Buffer.from(h))

/** Feed the file's complete lines from `from` on; returns the new offset, and the last ≤ ANCHOR_BYTES consumed (523).
 *  Only lines containing one of `hints` are decoded: most bytes of a
 *  transcript are tool output the parser never looks at. */
async function feedNewLines(path: string, from: number, hints: Buffer[], feed: (line: string) => void): Promise<{ offset: number; tail: Buffer }> {
  const fh = await open(path, 'r')
  try {
    let offset = from
    let rest = Buffer.alloc(0)
    let tail = Buffer.alloc(0)
    const keep = (consumed: Buffer): void => {
      tail = consumed.length >= ANCHOR_BYTES ? Buffer.from(consumed.subarray(consumed.length - ANCHOR_BYTES)) : Buffer.concat([tail, consumed]).subarray(-ANCHOR_BYTES)
    }
    const buf = Buffer.allocUnsafe(CHUNK)
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, CHUNK, offset + rest.length)
      if (bytesRead === 0) break
      const chunk = rest.length ? Buffer.concat([rest, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead)
      let start = 0
      for (;;) {
        const nl = chunk.indexOf(10, start)
        if (nl === -1) break
        const line = chunk.subarray(start, nl)
        if (hints.some((h) => line.includes(h))) feed(line.toString('utf8'))
        start = nl + 1
      }
      offset += start
      keep(chunk.subarray(0, start))
      rest = Buffer.from(chunk.subarray(start))
      // A single line longer than the chunk keeps growing `rest`; bound it.
      if (rest.length > 64 * CHUNK) {
        offset += rest.length
        keep(rest)
        rest = Buffer.alloc(0)
      }
    }
    return { offset, tail }
  } finally {
    await fh.close()
  }
}

/** Archives are immutable snapshots: consume the complete gzip before publishing parser state.
 * Keep only one bounded line, and discard oversized lines through their newline. */
async function feedArchive(path: string, hints: Buffer[], feed: (line: string) => void): Promise<void> {
  const source = createReadStream(path, { highWaterMark: CHUNK })
  const unzip = createGunzip({ chunkSize: CHUNK })
  source.on('error', err => unzip.destroy(err))
  source.pipe(unzip)
  let rest = Buffer.alloc(0)
  let dropping = false
  try {
    for await (const value of unzip) {
      const chunk = value as Buffer
      let start = 0
      while (start < chunk.length) {
        const nl = chunk.indexOf(10, start)
        const end = nl < 0 ? chunk.length : nl
        const part = chunk.subarray(start, end)
        if (!dropping) {
          if (rest.length + part.length > 64 * CHUNK) { rest = Buffer.alloc(0); dropping = true }
          else rest = rest.length ? Buffer.concat([rest, part]) : Buffer.from(part)
        }
        if (nl < 0) break
        if (!dropping && hints.some(h => rest.includes(h))) feed(rest.toString('utf8'))
        rest = Buffer.alloc(0); dropping = false; start = nl + 1
      }
    }
  } finally { source.destroy(); unzip.destroy() }
}

export class ResourceLedgerService {
  private readonly files = new Map<string, FileState>()
  private readonly historicalPanes = new Map<string, LedgerPaneInput>()
  private panesLoaded = false
  private panesSaved = ''
  private scanSeq = 0
  private inflight: Promise<void> | null = null
  private lastScanAt = 0
  private scanFloor = Number.POSITIVE_INFINITY
  private cache = new Map<string, { at: number; ledger: ResourceLedger }>()
  private claude = new Map<string, { usage: ClaudeTranscriptUsage; accountProfileId: string; mtimeMs: number }[]>()
  private codex = new Map<string, CodexRolloutUsage[]>()

  constructor(private readonly src: LedgerSources) {}

  private now(): number {
    return (this.src.now ?? Date.now)()
  }

  private dayStart(now: number): number {
    if (this.src.dayStart) return this.src.dayStart(now)
    const d = new Date(now)
    d.setHours(0, 0, 0, 0)
    return d.getTime()
  }

  /** The ledger for a window, from a scan at most LEDGER_CACHE_MS old. */
  async byProject(spec: { kind: LedgerWindowKind; sinceAt?: number | null }): Promise<ResourceLedger | { error: string }> {
    const now = this.now()
    const window = resolveLedgerWindow(spec, now, this.dayStart(now))
    if ('error' in window) return window
    const key = `${window.kind}:${window.start}`
    const hit = this.cache.get(key)
    if (hit && now - hit.at < LEDGER_CACHE_MS) return hit.ledger
    // A `since` window older than the usual lookback widens the scan.
    const floor = Math.min(now - MAX_LOOKBACK_MS, window.start)
    if (now - this.lastScanAt >= LEDGER_CACHE_MS || floor < this.scanFloor) await this.scan(now, floor)
    const ledger = this.assemble(window, now)
    this.cache.set(key, { at: now, ledger })
    for (const [k, v] of this.cache) if (now - v.at >= LEDGER_CACHE_MS) this.cache.delete(k)
    return ledger
  }

  /**
   * Every Claude API message of the last `sinceMs`, attributed to the account
   * root it was WRITTEN under (capacity, R5a): a message present in two copies of
   * a moved conversation belongs to the older copy (the source, frozen at the
   * move); one written only in the target belongs to the target. Scans if stale.
   */
  async claudeMessagesByAccount(sinceMs: number = MAX_LOOKBACK_MS): Promise<Map<string, ClaudeMessageUsage[]>> {
    const now = this.now()
    const floor = now - Math.min(sinceMs, MAX_LOOKBACK_MS)
    if (now - this.lastScanAt >= LEDGER_CACHE_MS || floor < this.scanFloor) await this.scan(now, floor)
    const out = new Map<string, ClaudeMessageUsage[]>()
    for (const copies of this.claude.values()) {
      const owner = new Map<string, { m: ClaudeMessageUsage; accountProfileId: string; mtimeMs: number }>()
      for (const c of copies) {
        for (const m of c.usage.messages) {
          const prev = owner.get(m.id)
          if (!prev) owner.set(m.id, { m, accountProfileId: c.accountProfileId, mtimeMs: c.mtimeMs })
          else if (c.mtimeMs < prev.mtimeMs) owner.set(m.id, { m: mergeMax(prev.m, m), accountProfileId: c.accountProfileId, mtimeMs: c.mtimeMs })
          else owner.set(m.id, { ...prev, m: mergeMax(prev.m, m) })
        }
      }
      for (const { m, accountProfileId } of owner.values()) {
        if (!(m.at >= floor)) continue
        const list = out.get(accountProfileId) ?? []
        list.push(m)
        out.set(accountProfileId, list)
      }
    }
    return out
  }

  /**
   * Per Claude conversation (context caps): the last API message's input
   * (= the context it re-submitted), and the last hour's input, fresh input,
   * output and message count. Copies of a moved conversation are merged by
   * message id. Scans if stale.
   */
  async claudeConversationUsage(sinceMs: number = 24 * 3600_000): Promise<Map<string, ConversationUsage>> {
    const now = this.now()
    const floor = now - Math.min(sinceMs, MAX_LOOKBACK_MS)
    if (now - this.lastScanAt >= LEDGER_CACHE_MS || floor < this.scanFloor) await this.scan(now, floor)
    const hourAgo = now - 3600_000
    const out = new Map<string, ConversationUsage>()
    for (const [conversationId, copies] of this.claude) {
      const messages = new Map<string, ClaudeMessageUsage>()
      let cwd: string | null = null
      for (const c of copies) {
        for (const m of c.usage.messages) { const prev = messages.get(m.id); messages.set(m.id, prev ? mergeMax(prev, m) : m) }
        if (cwd === null) cwd = c.usage.cwd
      }
      let last: ClaudeMessageUsage | null = null
      const hour = { input: 0, fresh: 0, out: 0, messages: 0 }
      for (const m of messages.values()) {
        if (!last || m.at > last.at) last = m
        if (m.at > hourAgo && m.at <= now) { hour.input += m.freshIn + m.cacheWrite + m.cacheRead; hour.fresh += m.freshIn + m.cacheWrite; hour.out += m.out; hour.messages++ }
      }
      if (!last) continue
      out.set(conversationId, {
        conversationId, cwd,
        lastAt: last.at, lastInput: last.freshIn + last.cacheWrite + last.cacheRead, lastFresh: last.freshIn + last.cacheWrite, lastOut: last.out,
        hourInput: hour.input, hourFresh: hour.fresh, hourOut: hour.out, hourMessages: hour.messages,
      })
    }
    return out
  }

  /** 600: the same persistent incremental parse, exposed as counts-only usage events. */
  async usageEventsSince(since: number) {
    const now = this.now()
    const floor = Math.min(now - MAX_LOOKBACK_MS, since)
    if (now - this.lastScanAt >= LEDGER_CACHE_MS || floor < this.scanFloor) await this.scan(now, floor)
    // A concurrent, narrower scan may have owned the first await.
    if (this.scanFloor > floor) await this.scan(now, floor)
    return usageEvents([
      ...[...this.claude].filter(([, copies]) => copies.some(c => inHistoryScope(c.usage.cwd))).map(([conversationId, claude]) => ({ conversationId, provider: 'claude' as const, claude })),
      ...[...this.codex].filter(([, copies]) => copies.some(c => inHistoryScope(c.cwd))).map(([conversationId, codex]) => ({ conversationId, provider: 'codex' as const, codex })),
    ], [...this.historicalPanes.values(), ...this.src.panes()], this.src.projects(), since, now)
  }

  /** One scan at a time; concurrent callers share it. */
  private scan(now: number, floor: number): Promise<void> {
    if (!this.inflight) {
      this.inflight = this.doScan(now, floor).finally(() => {
        this.inflight = null
      })
    }
    return this.inflight
  }

  private async doScan(now: number, since: number): Promise<void> {
    if (!this.panesLoaded && this.src.paneStore) {
      try { for (const p of await this.src.paneStore.read()) this.historicalPanes.set(`${p.kind}:${p.conversationId}`, p) }
      catch (err) { logger.debug(`usage pane attribution could not be read: ${err}`) }
      this.panesLoaded = true
    }
    for (const p of this.src.panes()) if (p.conversationId) this.historicalPanes.set(`${p.kind}:${p.conversationId}`, { ...p, state: 'archived' })
    if (this.src.paneStore) {
      const snapshot = [...this.historicalPanes.values()]
      const key = JSON.stringify(snapshot)
      if (key !== this.panesSaved) {
        try { await this.src.paneStore.write(snapshot); this.panesSaved = key }
        catch (err) { logger.debug(`usage pane attribution could not be stored: ${err}`) }
      }
    }
    const seq = ++this.scanSeq
    const claude = new Map<string, { usage: ClaudeTranscriptUsage; accountProfileId: string; mtimeMs: number }[]>()
    const codex = new Map<string, CodexRolloutUsage[]>()
    for (const f of await listClaudeTranscripts(this.src.claudeRoots(), since)) {
      const parser = await this.parse(f.path, seq, 'claude')
      if (!parser) continue
      const list = claude.get(f.conversationId) ?? []
      list.push({ usage: (parser as ClaudeTranscriptParser).result(), accountProfileId: f.accountProfileId, mtimeMs: f.mtimeMs })
      claude.set(f.conversationId, list)
    }
    for (const f of await listCodexRollouts(this.src.codexSessionsDir(), since)) {
      const parser = await this.parse(f.path, seq, 'codex')
      if (!parser) continue
      const list = codex.get(f.conversationId) ?? []
      list.push((parser as CodexRolloutParser).result())
      codex.set(f.conversationId, list)
    }
    for (const [path, st] of this.files) if (st.seen !== seq) this.files.delete(path)
    this.claude = claude
    this.codex = codex
    this.lastScanAt = now
    this.scanFloor = since
    this.storeParsed()
  }

  private async parse(path: string, seq: number, kind: FileState['kind']): Promise<FileState['parser'] | null> {
    let st: BigIntStats
    try {
      st = await stat(path, { bigint: true })
    } catch {
      return null
    }
    const file = `${st.dev}:${st.ino}`
    const change = `${st.mtimeNs}:${st.ctimeNs}`
    const size = Number(st.size)
    // 523: after a restart, carry on from the stored parse instead of the file's first byte.
    let state = this.files.get(path) ?? (await this.restore(path, kind))
    const unchanged = !!state && state.file === file && state.size === size && state.change === change
    if (unchanged) {
      state!.seen = seq
      this.files.set(path, state!)
      return state!.parser
    }
    if (path.endsWith('.gz')) {
      const parser = new ClaudeTranscriptParser()
      try {
        await feedArchive(path, CLAUDE_HINTS, line => parser.feed(line))
        this.files.set(path, { offset: 0, size, file, change, anchor: null, kind, parser, seen: seq, dirty: true, storedAt: 0 })
        return parser
      } catch (err) {
        this.files.delete(path)
        logger.debug(`ledger archive parse failed for ${basename(path)}: ${err}`)
        return null
      }
    }
    // Another file at the path, or shorter than what was parsed: start over. 523: so does a file whose bytes before
    // the parsed end changed (truncated and regrown in place, the mtime put back), which size alone does not show.
    if (state && (state.file !== file || size < state.offset)) state = undefined
    let before: Buffer = Buffer.alloc(0)
    try {
      if (state && state.offset > 0) before = await bytesBefore(path, state.offset)
    } catch {
      state = undefined
    }
    if (state && state.offset > 0 && sha1(before) !== state.anchor) state = undefined
    if (!state) {
      before = Buffer.alloc(0)
      state = { offset: 0, size: 0, file, change: '', anchor: null, kind, parser: kind === 'claude' ? new ClaudeTranscriptParser() : new CodexRolloutParser(), seen: seq, dirty: true, storedAt: 0 }
    }
    this.files.set(path, state)
    state.seen = seq
    try {
      const parser = state.parser
      const hints = parser instanceof ClaudeTranscriptParser ? CLAUDE_HINTS : CODEX_HINTS
      const fed = await feedNewLines(path, state.offset, hints, (line) => parser.feed(line))
      state.offset = fed.offset
      // The bytes before the new end: the checked ones before the old end, then what was just consumed.
      state.anchor = fed.offset > 0 ? sha1(Buffer.concat([before, fed.tail]).subarray(-ANCHOR_BYTES)) : null
      state.size = size
      state.file = file
      state.change = change
      state.dirty = true
    } catch (err) {
      // 523 r2: the parser may hold lines past `offset` now; a half-fed parse is neither kept nor stored. The next scan
      // parses the file from the start (or from its last stored, coherent parse).
      this.files.delete(path)
      logger.debug(`ledger parse failed for ${basename(dirname(path))}/${basename(path)}: ${err}`)
      return null
    }
    return state.parser
  }

  /** 523: the stored parse of `path`, if there is one of this kind that a parser accepts. */
  private async restore(path: string, kind: FileState['kind']): Promise<FileState | undefined> {
    const store = this.src.fileStore
    if (!store) return undefined
    let saved: StoredLedgerFile | undefined
    try {
      saved = await store.get(path)
    } catch {
      return undefined
    }
    // 523 r2: the store is a cache on disk and may hold anything; a whole valid entry, or a parse from the start.
    if (!saved || saved.kind !== kind || !storedMetaValid(saved)) return undefined
    const parser = kind === 'claude' ? ClaudeTranscriptParser.from(saved.state) : CodexRolloutParser.from(saved.state)
    if (!parser) return undefined
    return { offset: saved.offset, size: saved.size, file: saved.file, change: saved.change, anchor: saved.anchor, kind, parser, seen: 0, dirty: false, storedAt: this.now() }
  }

  /** 523 r2: snapshots waiting for the store, newest per path, in the order they were taken. */
  private readonly pending = new Map<string, { entry: StoredLedgerFile; state: FileState }>()
  private storing: Promise<void> | null = null

  /** 523: hand the store every parse that moved on, a new one at once, an active one at most every STORE_EVERY_MS.
   *  r2: called at the end of a scan, when no parse is in flight, and every snapshot is taken then, before any await:
   *  a parser a later scan is feeding is never paired with an offset it has not reached. One writer, in order. */
  private storeParsed(): void {
    if (!this.src.fileStore) return
    const now = this.now()
    for (const [path, st] of this.files) {
      if (!st.dirty || (st.storedAt && now - st.storedAt < STORE_EVERY_MS)) continue
      // Shallow copies: a parser replaces its records and never edits one in place.
      const entry: StoredLedgerFile = {
        kind: st.kind, file: st.file, size: st.size, change: st.change, offset: st.offset, anchor: st.anchor,
        state: st.parser instanceof ClaudeTranscriptParser ? st.parser.result() : st.parser.state(),
      }
      st.dirty = false
      st.storedAt = now
      this.pending.delete(path)
      this.pending.set(path, { entry, state: st })
    }
    this.storing ??= this.drainStore().finally(() => { this.storing = null })
  }

  private async drainStore(): Promise<void> {
    const store = this.src.fileStore!
    for (const [path, job] of this.pending) {
      this.pending.delete(path)
      try {
        await store.put(path, job.entry)
      } catch (err) {
        // Still this file's parse, and nothing newer queued: try again after the next scan.
        if (this.files.get(path) === job.state && !this.pending.has(path)) job.state.dirty = true
        logger.debug(`ledger store failed for ${basename(path)}: ${err}`)
      }
    }
  }

  /** Window the parsed records and join them with the fleet. Sync and cheap. */
  private assemble(window: LedgerInput['window'], now: number): ResourceLedger {
    const usage: LedgerUsageInput[] = []
    const w: TimeWindow = window
    for (const [conversationId, copies] of this.claude) {
      // The same conversation under several roots (an account move) or split
      // across a parent and its subagents: one message id counts once, and the
      // account is the one whose copy was written last.
      const messages = new Map<string, ClaudeMessageUsage>()
      const turns: TurnInterval[] = []
      let cwd: string | null = null
      let newest: { accountProfileId: string; mtimeMs: number } | null = null
      for (const c of copies) {
        for (const m of c.usage.messages) {
          const prev = messages.get(m.id)
          messages.set(m.id, prev ? mergeMax(prev, m) : m)
        }
        turns.push(...c.usage.turns)
        if (cwd === null) cwd = c.usage.cwd
        if (!newest || c.mtimeMs > newest.mtimeMs) newest = { accountProfileId: c.accountProfileId, mtimeMs: c.mtimeMs }
      }
      const tokens = claudeCountsInWindow(messages.values(), w)
      const workingMs = workingMsInWindow(turns, w)
      if (tokens.turns === 0 && workingMs === 0) continue
      if (!inHistoryScope(cwd)) continue // F4c: a secondary accounts only for its own projects' conversations
      usage.push({ provider: 'claude', conversationId, cwd, accountProfileId: newest?.accountProfileId ?? null, tokens, workingMs })
    }
    for (const [conversationId, rollouts] of this.codex) {
      const tokens = { freshIn: 0, cacheWrite: 0, cacheRead: 0, out: 0, turns: 0 }
      const turns: TurnInterval[] = []
      let cwd: string | null = null
      for (const r of rollouts) {
        const t = codexCountsInWindow(r.samples, w)
        tokens.freshIn += t.freshIn
        tokens.cacheRead += t.cacheRead
        tokens.out += t.out
        tokens.turns += t.turns
        turns.push(...r.turns, ...r.open.map((start) => ({ start, end: now })))
        if (cwd === null) cwd = r.cwd
      }
      const workingMs = workingMsInWindow(turns, w)
      if (tokens.turns === 0 && workingMs === 0) continue
      if (!inHistoryScope(cwd)) continue // F4c
      usage.push({ provider: 'codex', conversationId, cwd, accountProfileId: null, tokens, workingMs })
    }
    return buildResourceLedger({
      window,
      now,
      projects: this.src.projects(),
      panes: this.src.panes(),
      terminals: this.src.terminals(),
      usage,
      ptys: this.src.ptys?.() ?? null,
    })
  }
}

export function defaultCodexSessionsDir(): string {
  return join(homedir(), '.codex', 'sessions')
}
