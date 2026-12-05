import { gzipSync } from 'zlib'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync, utimesSync, statSync, renameSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ResourceLedgerService, LEDGER_CACHE_MS, listClaudeTranscripts, listCodexRollouts, type LedgerSources } from './ledger-host'
import type { LedgerPaneInput } from './ledger'
import { CodexRolloutParser } from './token-usage'

vi.mock('../logger', () => ({ getLogger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }) }))

/** 523: transcript bytes the ledger reads, per path (FileHandle reads), and gzip archives it streams. `failSecondRead`:
 *  that path's handle throws on its second read, i.e. mid-file once the file spans more than one 1 MiB chunk. */
const reads = vi.hoisted(() => ({ bytes: new Map<string, number>(), streams: new Map<string, number>(), failSecondRead: null as string | null }))
// The module under test reaches built-ins through their default export, so the mock is both.
vi.mock('fs/promises', async (orig) => {
  const real = await orig<typeof import('fs/promises')>()
  const api = {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      const fh = await real.open(...args)
      const path = String(args[0])
      const read = fh.read.bind(fh) as (...a: unknown[]) => Promise<{ bytesRead: number }>
      let n = 0
      Object.assign(fh, {
        read: async (...a: unknown[]) => {
          if (++n === 2 && reads.failSecondRead === path) throw Object.assign(new Error('EIO: simulated'), { code: 'EIO' })
          const r = await read(...a)
          reads.bytes.set(path, (reads.bytes.get(path) ?? 0) + r.bytesRead)
          return r
        },
      })
      return fh
    },
  }
  return { ...api, default: api }
})
vi.mock('fs', async (orig) => {
  const real = await orig<typeof import('fs')>()
  const api = { ...real, createReadStream: (...args: Parameters<typeof real.createReadStream>) => { reads.streams.set(String(args[0]), (reads.streams.get(String(args[0])) ?? 0) + 1); return real.createReadStream(...args) } }
  return { ...api, default: api }
})
const readBytes = (): number => [...reads.bytes.values()].reduce((a, b) => a + b, 0)

const NOW = Date.parse('2026-09-15T12:00:00.000Z')
const DAY = Date.parse('2026-09-15T00:00:00.000Z')
const iso = (ms: number): string => new Date(ms).toISOString()
const SID = 'a93d84e2-a188-43c1-bd12-86c4200cd660'
const SID2 = 'b1b1b1b1-0000-4000-8000-000000000002'
const CODEX = 'c58fb3ea-c0ca-443a-a13d-7d63f5f38d7e'

const claudeLine = (id: string, at: number, out: number, cacheRead = 100): string =>
  JSON.stringify({ type: 'assistant', timestamp: iso(at), cwd: '/w/hw', sessionId: SID, message: { id, usage: { input_tokens: 1, cache_creation_input_tokens: 9, cache_read_input_tokens: cacheRead, output_tokens: out } } }) + '\n'
const turnLine = (endAt: number, ms: number): string => JSON.stringify({ type: 'system', subtype: 'turn_duration', durationMs: ms, timestamp: iso(endAt) }) + '\n'
const codexMeta = JSON.stringify({ timestamp: iso(DAY + 1000), type: 'session_meta', payload: { id: CODEX, cwd: '/w/bb/sub' } }) + '\n'
const codexCount = (at: number, input: number, cached: number, out: number): string =>
  JSON.stringify({ timestamp: iso(at), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: out } } } }) + '\n'

let root: string
let rootA: string
let rootB: string
let codexDir: string
let now = NOW
let panes: LedgerPaneInput[] = []

function service(extra: Partial<LedgerSources> = {}): ResourceLedgerService {
  return new ResourceLedgerService({
    ...extra,
    now: () => now,
    dayStart: () => DAY,
    claudeRoots: () => [{ accountProfileId: 'acct_default_claude', projectsDir: rootA }, { accountProfileId: 'acct_two', projectsDir: rootB }],
    codexSessionsDir: () => codexDir,
    projects: () => [{ id: 'hw', name: 'HW', path: '/w/hw' }, { id: 'bb', name: 'BB', path: '/w/bb' }],
    panes: () => panes,
    terminals: () => panes.filter((p) => p.state !== 'archived').map((p) => ({ sessionId: p.sessionId, projectId: p.projectId, kind: p.kind })),
    ptys: () => ({ live: 2, ptmxMax: 511 }),
  })
}

const touch = (path: string, at: number): void => utimesSync(path, new Date(at), new Date(at))

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hw-ledger-'))
  rootA = join(root, 'a', 'projects')
  rootB = join(root, 'b', 'projects')
  codexDir = join(root, 'codex')
  mkdirSync(join(rootA, '-w-hw'), { recursive: true })
  mkdirSync(join(rootB, '-w-hw'), { recursive: true })
  mkdirSync(join(codexDir, '2026', '09', '15'), { recursive: true })
  now = NOW
  panes = [
    { sessionId: 'pty-1', paneId: 'p1', kind: 'claude', projectId: 'hw', group: 'Backend', displayName: 'Ada', role: 'Implementer', state: 'working', conversationId: SID, accountProfileId: 'acct_default_claude' },
    { sessionId: 'pty-2', paneId: 'p2', kind: 'codex', projectId: 'bb', group: 'Lead', displayName: 'Sam', role: null, state: 'idle', conversationId: CODEX, accountProfileId: null },
  ]
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('listClaudeTranscripts / listCodexRollouts', () => {
  it('finds session files and subagent files newer than since, skipping non-uuid names', async () => {
    const main = join(rootA, '-w-hw', `${SID}.jsonl`)
    writeFileSync(main, claudeLine('m1', NOW - 1000, 1))
    mkdirSync(join(rootA, '-w-hw', SID, 'subagents'), { recursive: true })
    const sub = join(rootA, '-w-hw', SID, 'subagents', 'agent-x.jsonl')
    writeFileSync(sub, claudeLine('m2', NOW - 1000, 1))
    writeFileSync(join(rootA, '-w-hw', 'notes.jsonl'), '{}\n')
    const old = join(rootA, '-w-hw', `${SID2}.jsonl`)
    writeFileSync(old, claudeLine('m3', NOW - 1000, 1))
    touch(old, NOW - 30 * 86_400_000)
    const found = await listClaudeTranscripts([{ accountProfileId: 'acct_default_claude', projectsDir: rootA }], NOW - 86_400_000)
    expect(found.map((f) => [f.path, f.conversationId]).sort()).toEqual([[main, SID], [sub, SID]].sort())
  })

  it('lists rollouts by day directory and mtime, taking the uuid from the file name', async () => {
    const path = join(codexDir, '2026', '09', '15', `rollout-2026-09-15T09-00-00-${CODEX}.jsonl`)
    writeFileSync(path, codexMeta)
    mkdirSync(join(codexDir, '2026', '09', '01'), { recursive: true })
    writeFileSync(join(codexDir, '2026', '09', '01', `rollout-2026-09-01T09-00-00-${SID2}.jsonl`), codexMeta)
    const found = await listCodexRollouts(codexDir, DAY)
    expect(found).toEqual([expect.objectContaining({ path, conversationId: CODEX })])
  })
})

describe('ResourceLedgerService', () => {
  it('builds the ledger from transcripts: dedupes one message across two account roots and a subagent file, and windows Codex totals', async () => {
    writeFileSync(join(rootA, '-w-hw', `${SID}.jsonl`), claudeLine('m1', DAY + 3600_000, 50) + claudeLine('m1', DAY + 3600_000, 80) + turnLine(DAY + 3600_000, 600_000))
    const copyB = join(rootB, '-w-hw', `${SID}.jsonl`)
    writeFileSync(copyB, claudeLine('m1', DAY + 3600_000, 80) + claudeLine('m2', DAY + 7200_000, 20) + turnLine(DAY + 7200_000, 300_000))
    touch(copyB, NOW - 1000)
    touch(join(rootA, '-w-hw', `${SID}.jsonl`), NOW - 5000)
    mkdirSync(join(rootB, '-w-hw', SID, 'subagents'), { recursive: true })
    writeFileSync(join(rootB, '-w-hw', SID, 'subagents', 'agent-1.jsonl'), claudeLine('m2', DAY + 7200_000, 20) + claudeLine('m3', DAY + 7300_000, 5))
    writeFileSync(join(codexDir, '2026', '09', '15', `rollout-x-${CODEX}.jsonl`), codexMeta + codexCount(DAY - 1000, 1000, 900, 10) + codexCount(DAY + 1000, 1500, 1300, 40))

    const ledger = await service().byProject({ kind: 'today' })
    if ('error' in ledger) throw new Error(ledger.error)
    expect(ledger.window).toEqual({ kind: 'today', start: DAY, end: NOW + 1 })
    const hw = ledger.projects.find((p) => p.projectId === 'hw')!
    // m1 once at its max (80), m2 once (20), m3 (5).
    expect(hw.tokens.claude).toEqual({ freshIn: 30, cacheWrite: 27, cacheRead: 300, out: 105, turns: 3 })
    // Root B's copy is newer, so the conversation belongs to acct_two.
    expect(hw.byAccount).toEqual({ acct_two: hw.tokens.claude })
    expect(hw.workingMs).toBe(900_000)
    const ada = hw.groups[0].agents[0]
    expect(ada).toMatchObject({ name: 'Ada', role: 'Implementer', state: 'working', terminals: 1, workingHours: 0.25 })
    const bb = ledger.projects.find((p) => p.projectId === 'bb')!
    expect(bb.tokens.codex).toEqual({ freshIn: 100, cacheWrite: 0, cacheRead: 400, out: 30, turns: 1 })
    expect(bb.groups[0].agents[0].name).toBe('Sam')
    expect(ledger.totals.ptys).toEqual({ live: 2, ptmxMax: 511 })
  })

  it('re-reads only appended bytes, keeps a partial trailing line for the next scan, and refreshes after the cache window', async () => {
    const file = join(rootA, '-w-hw', `${SID}.jsonl`)
    writeFileSync(file, claudeLine('m1', DAY + 1000, 10))
    const svc = service()
    const first = await svc.byProject({ kind: 'today' })
    if ('error' in first) throw new Error(first.error)
    expect(first.totals.tokens.claude.out).toBe(10)

    // Cached: a change inside LEDGER_CACHE_MS is not seen yet.
    appendFileSync(file, claudeLine('m2', DAY + 2000, 20))
    now += LEDGER_CACHE_MS / 2
    const cached = await svc.byProject({ kind: 'today' })
    if ('error' in cached) throw new Error(cached.error)
    expect(cached.totals.tokens.claude.out).toBe(10)

    // A partial line (mid-write) is not counted and not consumed.
    const partial = claudeLine('m3', DAY + 3000, 40).slice(0, -20)
    appendFileSync(file, partial)
    now += LEDGER_CACHE_MS
    const second = await svc.byProject({ kind: 'today' })
    if ('error' in second) throw new Error(second.error)
    expect(second.totals.tokens.claude.out).toBe(30)

    appendFileSync(file, claudeLine('m3', DAY + 3000, 40).slice(-20))
    now += LEDGER_CACHE_MS
    const third = await svc.byProject({ kind: 'today' })
    if ('error' in third) throw new Error(third.error)
    expect(third.totals.tokens.claude.out).toBe(70)
    expect(third.totals.tokens.claude.turns).toBe(3)
  })

  it('parses a file from scratch when it shrank (rewritten), and drops files that disappeared', async () => {
    const file = join(rootA, '-w-hw', `${SID}.jsonl`)
    writeFileSync(file, claudeLine('m1', DAY + 1000, 10) + claudeLine('m2', DAY + 2000, 20))
    const svc = service()
    const a = await svc.byProject({ kind: 'today' })
    if ('error' in a) throw new Error(a.error)
    expect(a.totals.tokens.claude.out).toBe(30)
    writeFileSync(file, claudeLine('m9', DAY + 1000, 5))
    now += LEDGER_CACHE_MS
    const b = await svc.byProject({ kind: 'today' })
    if ('error' in b) throw new Error(b.error)
    expect(b.totals.tokens.claude.out).toBe(5)
    rmSync(file)
    now += LEDGER_CACHE_MS
    const c = await svc.byProject({ kind: 'today' })
    if ('error' in c) throw new Error(c.error)
    expect(c.totals.tokens.claude.out).toBe(0)
  })

  it('serves today and 7d from one scan, and refuses since without an instant', async () => {
    const file = join(rootA, '-w-hw', `${SID}.jsonl`)
    writeFileSync(file, claudeLine('old', DAY - 3 * 86_400_000, 100) + claudeLine('new', DAY + 1000, 1))
    const svc = service()
    const today = await svc.byProject({ kind: 'today' })
    const week = await svc.byProject({ kind: '7d' })
    if ('error' in today || 'error' in week) throw new Error('unexpected error')
    expect(today.totals.tokens.claude.out).toBe(1)
    expect(week.totals.tokens.claude.out).toBe(101)
    expect(await svc.byProject({ kind: 'since' })).toHaveProperty('error')
    const since = await svc.byProject({ kind: 'since', sinceAt: DAY - 4 * 86_400_000 })
    if ('error' in since) throw new Error(since.error)
    expect(since.totals.tokens.claude.out).toBe(101)
  })

  it('shares one in-flight scan between concurrent callers', async () => {
    writeFileSync(join(rootA, '-w-hw', `${SID}.jsonl`), claudeLine('m1', DAY + 1000, 10))
    const svc = service()
    const [a, b] = await Promise.all([svc.byProject({ kind: 'today' }), svc.byProject({ kind: '7d' })])
    if ('error' in a || 'error' in b) throw new Error('unexpected error')
    expect(a.totals.tokens.claude.out).toBe(10)
    expect(b.totals.tokens.claude.out).toBe(10)
  })
})

it('parses archived parent and subagent usage, dedupes dual representations and refreshes changed gzip', async () => {
  const file = join(rootA, '-w-hw', `${SID}.jsonl.gz`)
  writeFileSync(file, gzipSync(claudeLine('m1', NOW - 1000, 11)))
  const sub = join(rootA, '-w-hw', SID, 'subagents')
  mkdirSync(sub, { recursive: true })
  writeFileSync(join(sub, 'agent-x.jsonl.gz'), gzipSync(claudeLine('m2', NOW - 1000, 7)))
  const svc = service()
  expect((await svc.claudeConversationUsage()).get(SID)?.hourOut).toBe(18)
  writeFileSync(file.slice(0, -3), claudeLine('m1', NOW - 1000, 11))
  now += LEDGER_CACHE_MS + 1
  expect((await svc.claudeConversationUsage()).get(SID)?.hourOut).toBe(18)
  writeFileSync(file, gzipSync(claudeLine('m3', NOW - 1000, 123)))
  now += LEDGER_CACHE_MS + 1
  expect((await svc.claudeConversationUsage()).get(SID)?.hourOut).toBe(141)
})
it('does not publish partial usage from a corrupt gzip and retries after repair', async () => {
  const file = join(rootA, '-w-hw', `${SID}.jsonl.gz`)
  const valid = gzipSync(claudeLine('m1', NOW - 1000, 11))
  writeFileSync(file, valid.subarray(0, valid.length - 5))
  const svc = service()
  expect((await svc.claudeConversationUsage()).has(SID)).toBe(false)
  writeFileSync(file, valid)
  now += LEDGER_CACHE_MS + 1
  expect((await svc.claudeConversationUsage()).get(SID)?.hourOut).toBe(11)
})

describe('523 · parsed transcripts outlive the process: the next start reads only what changed', () => {
  /** The store a restart keeps (ledger-live: a folder in userData), as JSON on "disk". */
  const memoryStore = () => {
    const disk = new Map<string, string>()
    return { disk, get: async (p: string) => { const s = disk.get(p); return s === undefined ? undefined : JSON.parse(s) }, put: async (p: string, e: unknown) => { disk.set(p, JSON.stringify(e)) } }
  }
  type Store = ReturnType<typeof memoryStore>
  const transcript = () => join(rootA, '-w-hw', `${SID}.jsonl`)
  /** ~70 KB of usage lines: far more than the ≤ 4 KiB the continuity check reads. */
  const history = (prefix: string, n = 300) => Array.from({ length: n }, (_, i) => claudeLine(`${prefix}${i}`, NOW - 3600_000 + i, 1)).join('')
  const outToday = async (svc: ResourceLedgerService) => { const l = await svc.byProject({ kind: 'today' }); if ('error' in l) throw new Error(l.error); return l.totals.tokens }
  const firstStart = async (store: Store, files: number) => {
    const tokens = await outToday(service({ fileStore: store } as Partial<LedgerSources>))
    await vi.waitFor(() => expect(store.disk.size).toBe(files))
    reads.bytes.clear(); reads.streams.clear()
    return tokens
  }

  it('an unchanged transcript or rollout is not read at all on the next start, and the ledger is the same', async () => {
    const file = transcript()
    writeFileSync(file, history('m'))
    writeFileSync(join(codexDir, '2026', '09', '15', `rollout-x-${CODEX}.jsonl`), codexMeta + codexCount(DAY + 1000, 1500, 1300, 40))
    const store = memoryStore()
    const first = await firstStart(store, 2)
    expect(first.claude.out).toBe(300)
    const again = await outToday(service({ fileStore: store } as Partial<LedgerSources>))
    expect(readBytes()).toBe(0)
    expect(again).toEqual(first)
  })

  it('a transcript that grew is read from where the last start stopped, after a ≤ 4 KiB continuity check', async () => {
    const file = transcript()
    writeFileSync(file, history('m'))
    const store = memoryStore()
    await firstStart(store, 1)
    const before = statSync(file).size
    appendFileSync(file, claudeLine('late', NOW - 1000, 20))
    const appended = statSync(file).size - before
    const again = await outToday(service({ fileStore: store } as Partial<LedgerSources>))
    expect(again.claude.out).toBe(320)
    expect(readBytes()).toBeGreaterThanOrEqual(appended)
    expect(readBytes()).toBeLessThanOrEqual(appended + 4096)
  })

  it('another file put at the path, even at the same size and mtime, is parsed from scratch', async () => {
    const file = transcript()
    writeFileSync(file, history('m'))
    const at = statSync(file).mtime
    const store = memoryStore()
    await firstStart(store, 1)
    const next = join(root, 'next.jsonl')
    writeFileSync(next, history('n').replace(/"output_tokens":1/g, '"output_tokens":2'))
    expect(statSync(next).size).toBe(statSync(file).size)
    utimesSync(next, at, at)
    renameSync(next, file)
    const again = await outToday(service({ fileStore: store } as Partial<LedgerSources>))
    expect(again.claude.out).toBe(600)
    expect(readBytes()).toBe(statSync(file).size)
  })

  /** Same inode (writeFile truncates in place), longer than before, other messages before the old end, mtime restored. */
  const regrow = (file: string, at: Date) => {
    writeFileSync(file, history('r', 320).replace(/"output_tokens":1/g, '"output_tokens":3'))
    utimesSync(file, at, at)
  }

  it('a truncation that regrows past the old end, mtime restored, is parsed from scratch on the next start', async () => {
    const file = transcript()
    writeFileSync(file, history('m'))
    const at = statSync(file).mtime
    const store = memoryStore()
    await firstStart(store, 1)
    regrow(file, at)
    expect((await outToday(service({ fileStore: store } as Partial<LedgerSources>))).claude.out).toBe(960)
  })

  it('a truncation that regrows past the old end, mtime restored, is parsed from scratch within one process too', async () => {
    const file = transcript()
    writeFileSync(file, history('m'))
    const at = statSync(file).mtime
    const svc = service()
    expect((await outToday(svc)).claude.out).toBe(300)
    regrow(file, at)
    now += LEDGER_CACHE_MS
    expect((await outToday(svc)).claude.out).toBe(960)
  })

  it('an unchanged gzip archive is not decompressed again on the next start', async () => {
    const file = transcript() + '.gz'
    writeFileSync(file, gzipSync(history('g')))
    const store = memoryStore()
    expect((await firstStart(store, 1)).claude.out).toBe(300)
    expect((await outToday(service({ fileStore: store } as Partial<LedgerSources>))).claude.out).toBe(300)
    expect(reads.streams.get(file) ?? 0).toBe(0)
  })
})

describe('523 · the cache boundary Lena T. accepted (29 Oct): pinned, so a change in the writer or the check shows here', () => {
  const memoryStore = () => {
    const disk = new Map<string, string>()
    return { disk, get: async (p: string) => { const s = disk.get(p); return s === undefined ? undefined : JSON.parse(s) }, put: async (p: string, e: unknown) => { disk.set(p, JSON.stringify(e)) } }
  }

  it('an in-place rewrite that keeps the inode, does not shrink and keeps the 4 KiB before the parsed end is carried on from the stored parse', async () => {
    const file = join(rootA, '-w-hw', `${SID}.jsonl`)
    const lines = Array.from({ length: 300 }, (_, i) => claudeLine(`m${i}`, NOW - 3600_000 + i, 1))
    writeFileSync(file, lines.join(''))
    const store = memoryStore()
    const first = await service({ fileStore: store } as Partial<LedgerSources>).byProject({ kind: 'today' })
    if ('error' in first) throw new Error(first.error)
    expect(first.totals.tokens.claude.out).toBe(300)
    await vi.waitFor(() => expect(store.disk.size).toBe(1))
    // Out of scope by ruling: the first message rewritten in place (1 → 9 output tokens, same length), far before the
    // last 4 KiB, then an append. Claude Code only appends and HW never rewrites a transcript in place.
    writeFileSync(file, [lines[0].replace('"output_tokens":1', '"output_tokens":9'), ...lines.slice(1)].join('') + claudeLine('late', NOW - 1000, 20))
    const next = await service({ fileStore: store } as Partial<LedgerSources>).byProject({ kind: 'today' })
    if ('error' in next) throw new Error(next.error)
    // The stored parse plus the appended line: 320, not the 328 a full parse gives.
    expect(next.totals.tokens.claude.out).toBe(320)
  })
})

describe('523 r2 · Kip G. (2) review: a stored parse is always whole, and a bad one is parsed again', () => {
  const memoryStore = () => {
    const disk = new Map<string, string>()
    return { disk, get: async (p: string) => { const s = disk.get(p); return s === undefined ? undefined : JSON.parse(s) }, put: async (p: string, e: unknown) => { disk.set(p, JSON.stringify(e)) } }
  }
  const rollout = () => join(codexDir, '2026', '09', '15', `rollout-x-${CODEX}.jsonl`)
  const codexOut = async (svc: ResourceLedgerService) => { const l = await svc.byProject({ kind: 'today' }); if ('error' in l) throw new Error(l.error); return l.totals.tokens.codex.out }
  const claudeOut = async (svc: ResourceLedgerService) => { const l = await svc.byProject({ kind: 'today' }); if ('error' in l) throw new Error(l.error); return l.totals.tokens.claude.out }

  it('a store write that waits while the next scan feeds another file never saves that file ahead of its offset (X5)', async () => {
    const claude = join(rootA, '-w-hw', `${SID}.jsonl`)
    writeFileSync(claude, claudeLine('m', NOW - 1000, 1))
    writeFileSync(rollout(), codexMeta + codexCount(NOW - 3000, 100, 0, 10))
    const disk = new Map<string, string>()
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    // The Claude file's write waits until the next scan is half-way through the rollout's new lines.
    const store = { get: async (p: string) => (disk.has(p) ? JSON.parse(disk.get(p)!) : undefined), put: async (p: string, e: unknown) => { if (p === claude) await gate; disk.set(p, JSON.stringify(e)) } }
    const svc = service({ fileStore: store } as Partial<LedgerSources>)
    expect(await codexOut(svc)).toBe(10)
    appendFileSync(rollout(), codexCount(NOW - 2000, 200, 0, 20) + codexCount(NOW - 1000, 300, 0, 30))
    now += LEDGER_CACHE_MS + 1
    const feed = CodexRolloutParser.prototype.feed
    const spy = vi.spyOn(CodexRolloutParser.prototype, 'feed').mockImplementation(function (this: CodexRolloutParser, line: string) { feed.call(this, line); if (line.includes('"output_tokens":20')) release() })
    try {
      expect(await codexOut(svc)).toBe(30)
      // Both writes land (the Claude one released mid-scan, then the rollout's): whatever offset was stored, its parse matches it.
      await vi.waitFor(() => expect(disk.has(claude) && disk.has(rollout())).toBe(true))
    } finally { spy.mockRestore(); release() }
    expect(await codexOut(service({ fileStore: store } as Partial<LedgerSources>))).toBe(30)
  })

  it('a stored entry with a well-formed shell but bad fields or records is dropped whole, and the transcript parsed again (X2)', async () => {
    const file = join(rootA, '-w-hw', `${SID}.jsonl`)
    writeFileSync(file, claudeLine('m1', NOW - 2000, 10) + turnLine(NOW - 1500, 1000) + claudeLine('m2', NOW - 1000, 20))
    const store = memoryStore()
    expect(await claudeOut(service({ fileStore: store } as Partial<LedgerSources>))).toBe(30)
    await vi.waitFor(() => expect(store.disk.size).toBe(1))
    const good = JSON.parse(store.disk.get(file)!)
    const bad: Array<[string, (e: any) => void]> = [
      ['a null turn', (e) => { e.state.turns = [null] }],
      ['a message without counters', (e) => { e.state.messages = [{ id: 'm1', at: NOW }] }],
      ['a message with a negative counter', (e) => { e.state.messages[0].out = -5 }],
      ['a turn that ends before it starts', (e) => { e.state.turns = [{ start: 2, end: 1 }] }],
      ['a negative offset', (e) => { e.offset = -1 }],
      ['an offset with no anchor', (e) => { e.anchor = null }],
      ['an identity that is not dev:ino', (e) => { e.file = 'x' }],
      ['no state', (e) => { e.state = 7 }],
    ]
    for (const [what, spoil] of bad) {
      const entry = structuredClone(good)
      spoil(entry)
      store.disk.set(file, JSON.stringify(entry))
      reads.bytes.clear()
      expect(await claudeOut(service({ fileStore: store } as Partial<LedgerSources>)), what).toBe(30)
      expect(readBytes(), what).toBe(statSync(file).size)
    }
  })

  it('a read that fails mid-file keeps no half of it: the next scan counts the file once', async () => {
    // > 1 MiB, so the parse spans two chunks; the second read fails on the first scan.
    const filler = JSON.stringify({ timestamp: iso(NOW - 4000), type: 'response_item', payload: { type: 'message', content: 'x'.repeat(2000) } }) + '\n'
    writeFileSync(rollout(), codexMeta + Array.from({ length: 600 }, (_, i) => codexCount(NOW - 3000 + i, 100 * (i + 1), 0, i + 1) + filler).join(''))
    expect(statSync(rollout()).size).toBeGreaterThan(1024 * 1024)
    const expected = await codexOut(service())
    expect(expected).toBe(600)
    const svc = service()
    reads.failSecondRead = rollout()
    try {
      await codexOut(svc)
    } finally { reads.failSecondRead = null }
    now += LEDGER_CACHE_MS + 1
    expect(await codexOut(svc)).toBe(expected)
  })
})

// 600: the report consumes the existing scan, including persisted incremental offsets.
it('600 usage reports reuse the resource scan and read only an appended tail', async () => {
  const path = join(rootA, '-w-hw', `${SID}.jsonl`)
  writeFileSync(path, claudeLine('m1', NOW - 1000, 5))
  const svc = service()
  await svc.byProject({ kind: 'today' })
  const before = readBytes()
  const first = await svc.usageEventsSince(DAY)
  expect(readBytes()).toBe(before)
  expect(first.reduce((n, e) => n + e.tokens.out, 0)).toBe(5)
  appendFileSync(path, claudeLine('m2', NOW + 1, 7))
  now += LEDGER_CACHE_MS + 1
  const second = await svc.usageEventsSince(DAY)
  expect(second.reduce((n, e) => n + e.tokens.out, 0)).toBe(12)
  expect(second.every(e => e.paneId === 'p1')).toBe(true)
})

it('600 retains conversation identity across pane removal and process restart', async () => {
  const path = join(rootA, '-w-hw', `${SID}.jsonl`)
  writeFileSync(path, claudeLine('m1', NOW - 1000, 5))
  let saved: LedgerPaneInput[] = []
  const paneStore = { read: async () => saved, write: async (p: LedgerPaneInput[]) => { saved = p } }
  const first = service({ paneStore })
  await first.usageEventsSince(DAY)
  panes = []
  const second = service({ paneStore })
  const events = await second.usageEventsSince(DAY)
  expect(events[0]).toMatchObject({ paneId: 'p1', role: 'worker', projectId: 'hw' })
})
