import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, utimesSync, symlinkSync, renameSync, statSync } from 'fs'
import { trackTempDir } from '../test-support/temp-dirs'
import { join } from 'path'
import { tmpdir } from 'os'

vi.mock('./logger', () => ({
  getLogger: () => ({ info: () => {}, debug: () => {}, warn: () => {}, error: () => {} }),
}))

import {
  codexCliSessionMeta,
  findCodexSessionForCwd,
  findCodexSessionsForCwd,
  resolveCodexRolloutPath,
  listCodexSessions,
  readCodexSessionTitle,
  readCodexTitleHead,
  normalizeCwdForMatch,
} from './codex-discovery'

/**
 * Codex records sessions at <base>/YYYY/MM/DD/rollout-<ISO>-<uuid>.jsonl with
 * a session_meta first line carrying {id, cwd}. These tests fixture that
 * layout in a tmpdir and exercise the detection used to pair a spawned pane
 * to its session (cwd + since-spawn mtime), the restore-time path resolver,
 * and the adapter-facing session lister.
 */

const BASE = join(tmpdir(), `hw-codex-discovery-test-${process.pid}`)

const UUID_A = '019f6a46-246a-7d90-9d96-9478c99a69d0'
const UUID_B = '029f6a46-246a-7d90-9d96-9478c99a69d1'
const UUID_C = '039f6a46-246a-7d90-9d96-9478c99a69d2'

function metaLine(id: string, cwd: string, startedAtIso?: string): string {
  return JSON.stringify({
    timestamp: startedAtIso ?? new Date().toISOString(),
    type: 'session_meta',
    payload: { session_id: id, id, timestamp: startedAtIso ?? new Date().toISOString(), cwd },
  })
}

/** Write a rollout fixture; returns its absolute path. mtimeMs pins the
 *  file's mtime (the "active since spawn" signal). */
function seed(opts: {
  day: string // 'YYYY/MM/DD'
  id: string
  cwd: string
  startedAtIso?: string
  mtimeMs?: number
  firstLine?: string // override for malformed cases
  extraLines?: string[]
}): string {
  const dir = join(BASE, ...opts.day.split('/'))
  mkdirSync(dir, { recursive: true })
  const iso = (opts.startedAtIso ?? '2026-07-16T10:00:00').replace(/[:.]/g, '-').slice(0, 19)
  const path = join(dir, `rollout-${iso}-${opts.id}.jsonl`)
  const lines = [opts.firstLine ?? metaLine(opts.id, opts.cwd, opts.startedAtIso), ...(opts.extraLines ?? [])]
  writeFileSync(path, lines.join('\n') + '\n', 'utf8')
  if (opts.mtimeMs !== undefined) {
    utimesSync(path, new Date(opts.mtimeMs), new Date(opts.mtimeMs))
  }
  return path
}

beforeEach(() => {
  rmSync(BASE, { recursive: true, force: true })
})
afterAll(() => {
  rmSync(BASE, { recursive: true, force: true })
})

// A stable "now" for since/mtime math — fixtures pin mtimes explicitly.
const NOW = Date.parse('2026-07-16T12:00:00Z')

describe('normalizeCwdForMatch', () => {
  it('strips the \\\\?\\ long-path prefix and unifies separators', () => {
    expect(normalizeCwdForMatch('\\\\?\\C:\\Users\\User\\AutoPost', 'win32')).toBe(
      'c:/users/user/autopost',
    )
  })
  it('case-folds on win32 only', () => {
    expect(normalizeCwdForMatch('/Users/X/Proj', 'darwin')).toBe('/Users/X/Proj')
    expect(normalizeCwdForMatch('C:\\Users\\X', 'win32')).toBe('c:/users/x')
  })
  it('drops trailing slashes', () => {
    expect(normalizeCwdForMatch('/a/b/', 'darwin')).toBe('/a/b')
  })
})

describe('findCodexSessionForCwd', () => {
  it('finds the session whose meta cwd matches, despite backslash/case differences', async () => {
    const p = seed({
      day: '2026/07/16',
      id: UUID_A,
      cwd: 'C:\\Users\\User\\AutoPost',
      startedAtIso: '2026-07-16T12:00:00Z',
      mtimeMs: NOW,
    })
    const r = await findCodexSessionForCwd({
      cwd: 'c:/users/user/autopost',
      sinceMs: NOW - 1000,
      baseDir: BASE,
      // Windows path rules (case-insensitive) — stated explicitly so the case
      // folding is exercised on any host, not just when running on Windows.
      platform: 'win32',
    })
    expect(r?.sessionId).toBe(UUID_A)
    expect(r?.rolloutPath).toBe(p)
  })

  it('matches a \\\\?\\-prefixed meta cwd', async () => {
    seed({
      day: '2026/07/16',
      id: UUID_A,
      cwd: '\\\\?\\C:\\Users\\User\\AutoPost',
      startedAtIso: '2026-07-16T12:00:00Z',
      mtimeMs: NOW,
    })
    const r = await findCodexSessionForCwd({
      cwd: 'C:\\Users\\User\\AutoPost',
      sinceMs: NOW - 1000,
      baseDir: BASE,
    })
    expect(r?.sessionId).toBe(UUID_A)
  })

  it('excludes rollouts not touched since the pane spawned', async () => {
    seed({ day: '2026/07/16', id: UUID_A, cwd: '/proj', mtimeMs: NOW - 60_000 })
    const r = await findCodexSessionForCwd({ cwd: '/proj', sinceMs: NOW, baseDir: BASE })
    expect(r).toBeNull()
  })

  it('skips ids already claimed by other panes (excludeIds)', async () => {
    seed({ day: '2026/07/16', id: UUID_A, cwd: '/proj', mtimeMs: NOW, startedAtIso: '2026-07-16T11:59:58Z' })
    seed({ day: '2026/07/16', id: UUID_B, cwd: '/proj', mtimeMs: NOW, startedAtIso: '2026-07-16T11:59:55Z' })
    const r = await findCodexSessionForCwd({
      cwd: '/proj',
      sinceMs: NOW - 10_000,
      excludeIds: new Set([UUID_B]),
      baseDir: BASE,
    })
    expect(r?.sessionId).toBe(UUID_A)
  })

  it('prefers the EARLIEST-started match (pairs panes to sessions in spawn order)', async () => {
    seed({ day: '2026/07/16', id: UUID_A, cwd: '/proj', startedAtIso: '2026-07-16T11:58:00Z', mtimeMs: NOW })
    seed({ day: '2026/07/16', id: UUID_B, cwd: '/proj', startedAtIso: '2026-07-16T11:59:00Z', mtimeMs: NOW })
    const r = await findCodexSessionForCwd({ cwd: '/proj', sinceMs: NOW - 600_000, baseDir: BASE })
    expect(r?.sessionId).toBe(UUID_A)
  })

  it('ignores rollouts from other cwds', async () => {
    seed({ day: '2026/07/16', id: UUID_A, cwd: '/other', mtimeMs: NOW })
    const r = await findCodexSessionForCwd({ cwd: '/proj', sinceMs: NOW - 1000, baseDir: BASE })
    expect(r).toBeNull()
  })

  it('parses a session_meta line LARGER than the initial read window (real rollouts embed ~20KB+ of base instructions)', async () => {
    const bigMeta = JSON.stringify({
      timestamp: '2026-07-16T11:59:00Z',
      type: 'session_meta',
      payload: {
        id: UUID_A,
        timestamp: '2026-07-16T11:59:00Z',
        cwd: '/proj',
        base_instructions: { text: 'x'.repeat(80 * 1024) }, // > 64KB initial window
      },
    })
    seed({ day: '2026/07/16', id: UUID_A, cwd: '/proj', mtimeMs: NOW, firstLine: bigMeta })
    const r = await findCodexSessionForCwd({ cwd: '/proj', sinceMs: NOW - 120_000, baseDir: BASE })
    expect(r?.sessionId).toBe(UUID_A)
  })

  it('skips malformed first lines without failing the scan', async () => {
    seed({ day: '2026/07/16', id: UUID_A, cwd: '/proj', mtimeMs: NOW, firstLine: 'not json at all' })
    seed({ day: '2026/07/16', id: UUID_B, cwd: '/proj', mtimeMs: NOW, startedAtIso: '2026-07-16T12:00:00Z' })
    const r = await findCodexSessionForCwd({ cwd: '/proj', sinceMs: NOW - 1000, baseDir: BASE })
    expect(r?.sessionId).toBe(UUID_B)
  })

  it('rejects a pre-existing session (started before spawn) even when its mtime is fresh', async () => {
    // A codex session running in the same cwd from another terminal keeps a
    // fresh mtime — but it STARTED before this pane spawned and must never be
    // claimed by it.
    seed({
      day: '2026/07/16',
      id: UUID_A,
      cwd: '/proj',
      startedAtIso: '2026-07-16T09:00:00Z',
      mtimeMs: NOW,
    })
    const r = await findCodexSessionForCwd({ cwd: '/proj', sinceMs: NOW - 1000, baseDir: BASE })
    expect(r).toBeNull()
  })

  it('falls back to the FILENAME timestamp when the meta lacks one (bounded, unlike mtime)', async () => {
    // Filename timestamps are parsed as local time, so anchor the fixture in
    // local time too to stay timezone-agnostic.
    const localStart = new Date(2026, 6, 16, 11, 0, 0).getTime()
    seed({
      day: '2026/07/16',
      id: UUID_A,
      cwd: '/proj',
      startedAtIso: '2026-07-16T11:00:00', // encodes the filename timestamp
      mtimeMs: localStart + 600_000, // still active
      firstLine: JSON.stringify({
        type: 'session_meta',
        payload: { id: UUID_A, cwd: '/proj' }, // no timestamp
      }),
    })
    // Pane spawned AFTER the session started → filename fallback rejects it.
    expect(
      await findCodexSessionForCwd({ cwd: '/proj', sinceMs: localStart + 60_000, baseDir: BASE }),
    ).toBeNull()
    // Pane spawned before → accepted.
    const r = await findCodexSessionForCwd({
      cwd: '/proj',
      sinceMs: localStart - 1000,
      baseDir: BASE,
    })
    expect(r?.sessionId).toBe(UUID_A)
  })

  it('rejects a non-uuid payload id (shell-injection gate)', async () => {
    seed({
      day: '2026/07/16',
      id: UUID_A,
      cwd: '/proj',
      mtimeMs: NOW,
      firstLine: JSON.stringify({
        type: 'session_meta',
        payload: { id: 'x; rm -rf /', cwd: '/proj' },
      }),
    })
    const r = await findCodexSessionForCwd({ cwd: '/proj', sinceMs: NOW - 1000, baseDir: BASE })
    expect(r).toBeNull()
  })

  it('rejects a payload id that merely CONTAINS a uuid (anchored injection gate)', async () => {
    // An unanchored uuid check would let "<uuid>; extra" through and the
    // suffix would be typed into the user's shell via `codex resume <id>`.
    seed({
      day: '2026/07/16',
      id: UUID_A,
      cwd: '/proj',
      mtimeMs: NOW,
      firstLine: JSON.stringify({
        timestamp: '2026-07-16T12:00:00Z',
        type: 'session_meta',
        payload: { id: `${UUID_A}; rm -rf /`, cwd: '/proj', timestamp: '2026-07-16T12:00:00Z' },
      }),
    })
    const r = await findCodexSessionForCwd({ cwd: '/proj', sinceMs: NOW - 1000, baseDir: BASE })
    expect(r).toBeNull()
  })

  it('returns null when the sessions root is missing', async () => {
    const r = await findCodexSessionForCwd({
      cwd: '/proj',
      sinceMs: NOW,
      baseDir: join(BASE, 'nope'),
    })
    expect(r).toBeNull()
  })
})

describe('resolveCodexRolloutPath', () => {
  it('fast-path: returns the persisted path when it still exists', () => {
    const p = seed({ day: '2026/07/16', id: UUID_A, cwd: '/proj' })
    expect(resolveCodexRolloutPath(p, UUID_A, BASE)).toBe(p)
  })

  it('falls back to a filename scan when the persisted path is stale', () => {
    const p = seed({ day: '2026/07/15', id: UUID_A, cwd: '/proj' })
    expect(resolveCodexRolloutPath(join(BASE, 'stale', 'gone.jsonl'), UUID_A, BASE)).toBe(p)
  })

  it('finds by id with no persisted path at all', () => {
    const p = seed({ day: '2026/07/16', id: UUID_B, cwd: '/proj' })
    expect(resolveCodexRolloutPath(undefined, UUID_B, BASE)).toBe(p)
  })

  it('returns null when the rollout is gone', () => {
    seed({ day: '2026/07/16', id: UUID_A, cwd: '/proj' })
    expect(resolveCodexRolloutPath(undefined, UUID_C, BASE)).toBeNull()
  })

  it('rejects a non-uuid session id outright', () => {
    expect(resolveCodexRolloutPath(undefined, '../../etc/passwd', BASE)).toBeNull()
  })

  it('rejects a session id that contains a uuid plus shell metacharacters', () => {
    const p = seed({ day: '2026/07/16', id: UUID_A, cwd: '/proj' })
    expect(resolveCodexRolloutPath(p, `${UUID_A}; rm -rf /`, BASE)).toBeNull()
    expect(resolveCodexRolloutPath(undefined, `${UUID_A} && evil`, BASE)).toBeNull()
  })
})

describe('listCodexSessions', () => {
  it('lists sessions newest-first across day dirs with real cwd + preview', async () => {
    const userMsg = JSON.stringify({
      timestamp: '2026-07-16T10:00:01Z',
      type: 'response_item',
      payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'fix the build' }] },
    })
    // Synthetic env-context user message (starts with '<') must NOT become the preview.
    const envMsg = JSON.stringify({
      timestamp: '2026-07-16T10:00:00Z',
      type: 'response_item',
      payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>…' }] },
    })
    seed({ day: '2026/07/16', id: UUID_A, cwd: '/proj-new', extraLines: [envMsg, userMsg], mtimeMs: NOW })
    seed({ day: '2026/07/14', id: UUID_B, cwd: '/proj-old', mtimeMs: NOW - 200_000 })

    const sessions = await listCodexSessions({ baseDir: BASE })
    expect(sessions.map((s) => s.sessionId)).toEqual([UUID_A, UUID_B])
    expect(sessions[0].cwd).toBe('/proj-new')
    expect(sessions[0].preview).toBe('fix the build')
    expect(sessions[1].preview).toBe('(codex session)')
  })

  it('respects the limit', async () => {
    seed({ day: '2026/07/16', id: UUID_A, cwd: '/p' })
    seed({ day: '2026/07/15', id: UUID_B, cwd: '/p' })
    seed({ day: '2026/07/14', id: UUID_C, cwd: '/p' })
    const sessions = await listCodexSessions({ baseDir: BASE, limit: 2 })
    expect(sessions).toHaveLength(2)
    expect(sessions[0].sessionId).toBe(UUID_A)
  })

  it('returns [] when the root is missing', async () => {
    expect(await listCodexSessions({ baseDir: join(BASE, 'nope') })).toEqual([])
  })
})

describe('readCodexSessionTitle', () => {
  const userMsg = (text: string) =>
    JSON.stringify({
      type: 'response_item',
      payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] },
    })

  it('returns the first REAL user prompt, skipping synthetic env-context turns', async () => {
    const p = seed({
      day: '2026/07/16',
      id: UUID_A,
      cwd: '/proj',
      extraLines: [userMsg('<environment_context>…'), userMsg('wire up codex tab titles')],
    })
    expect(await readCodexSessionTitle(p)).toBe('wire up codex tab titles')
  })

  it('returns null when the rollout has only the meta line (fresh pane, user has not typed yet)', async () => {
    const p = seed({ day: '2026/07/16', id: UUID_A, cwd: '/proj' })
    expect(await readCodexSessionTitle(p)).toBeNull()
  })

  it('returns null for a missing file', async () => {
    expect(await readCodexSessionTitle(join(BASE, 'nope.jsonl'))).toBeNull()
  })
})

describe('521 · readCodexTitleHead', () => {
  const userMsg = (text: string) =>
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } })

  type Head = Exclude<Awaited<ReturnType<typeof readCodexTitleHead>>, null | { unchanged: unknown }>
  const head = async (p: string, seen?: Head) => {
    const r = await readCodexTitleHead(p, seen)
    if (!r || 'unchanged' in r) throw new Error(`expected a head read, got ${r ? 'unchanged' : 'null'}`)
    return r
  }

  it('answers an unchanged rollout from its stat alone, and reads it again once it changed', async () => {
    const p = seed({ day: '2026/07/16', id: UUID_A, cwd: '/proj', extraLines: [userMsg('<environment_context>…')] })
    const first = await head(p)
    expect(first).toMatchObject({ title: null, settled: false })
    expect(await readCodexTitleHead(p, first)).toEqual({ unchanged: first.stamp })
    writeFileSync(p, userMsg('wire up codex tab titles') + '\n', { flag: 'a' })
    expect(await readCodexTitleHead(p, first)).toMatchObject({ title: 'wire up codex tab titles', settled: true })
  })

  it('reads a new file put at the path even at the same size and mtime (review X1)', async () => {
    const p = seed({ day: '2026/07/16', id: UUID_A, cwd: '/proj', firstLine: userMsg('<environment_context>'.padEnd(80, 'x')) })
    const at = new Date('2026-01-01T00:00:00Z')
    utimesSync(p, at, at)
    const first = await head(p)
    expect(first).toMatchObject({ title: null, settled: false })
    const next = join(BASE, 'next.jsonl')
    writeFileSync(next, userMsg('New task'.padEnd(80, ' ')) + '\n')
    utimesSync(next, at, at)
    renameSync(next, p)
    expect(statSync(p).size).toBe(Number(first.stamp.size))
    expect(await readCodexTitleHead(p, first)).toMatchObject({ title: 'New task' })
  })

  it('a final answer outlives appends; truncation, or a rewrite with other first bytes, is read again', async () => {
    const p = seed({ day: '2026/07/16', id: UUID_B, cwd: '/proj', extraLines: Array.from({ length: 60 }, () => userMsg('<environment_context>…')) })
    const settled = await head(p)
    // The bytes that decided "no title": the 60 lines scanned, not the 61st.
    const sixty = Buffer.byteLength(readFileSync(p, 'utf8').split('\n').slice(0, 60).join('\n') + '\n')
    expect(settled).toMatchObject({ title: null, settled: true, decided: { bytes: sixty } })
    writeFileSync(p, userMsg('a later prompt, past the head') + '\n', { flag: 'a' })
    const appended = await readCodexTitleHead(p, settled)
    expect(appended).toEqual({ unchanged: expect.objectContaining({ file: settled.stamp.file }) })
    const after = { ...settled, stamp: (appended as { unchanged: Head['stamp'] }).unchanged }
    const before = statSync(p)
    writeFileSync(p, userMsg('truncated to one prompt') + '\n')
    utimesSync(p, before.atime, before.mtime)
    expect(await readCodexTitleHead(p, after)).toMatchObject({ title: 'truncated to one prompt' })
    const short = await head(p, after)
    writeFileSync(p, [userMsg('rewritten, and longer'), ...Array.from({ length: 5 }, () => userMsg('<environment_context>…'))].join('\n') + '\n')
    expect(statSync(p).size).toBeGreaterThan(Number(short.stamp.size))
    expect(await readCodexTitleHead(p, short)).toMatchObject({ title: 'rewritten, and longer' })
  })

  it('a truncation that regrows past the old size, keeping a long first line and the mtime, is read again (review X4)', async () => {
    const said = (text: string) => JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } })
    const context = userMsg('<environment_context>' + 'x'.repeat(5000))
    const p = seed({ day: '2026/07/16', id: UUID_C, cwd: '/proj', firstLine: context, extraLines: Array.from({ length: 70 }, () => said('old')) })
    const at = new Date('2026-01-01T00:00:00Z')
    utimesSync(p, at, at)
    const settled = await head(p)
    expect(settled).toMatchObject({ title: null, settled: true })
    writeFileSync(p, [context, userMsg('Replacement task'), said('z'.repeat(20000))].join('\n') + '\n')
    utimesSync(p, at, at)
    expect(statSync(p).size).toBeGreaterThan(Number(settled.stamp.size))
    expect(await readCodexTitleHead(p, settled)).toMatchObject({ title: 'Replacement task' })
  })

  it('settles without a title once the head is full: 60 lines, or the whole 256 KiB window', async () => {
    const lines = seed({ day: '2026/07/16', id: UUID_B, cwd: '/proj', extraLines: Array.from({ length: 60 }, () => userMsg('<environment_context>…')) })
    expect(await readCodexTitleHead(lines)).toMatchObject({ title: null, settled: true })
    const wide = seed({ day: '2026/07/16', id: UUID_C, cwd: '/proj', extraLines: [userMsg('<' + 'x'.repeat(300 * 1024))] })
    expect(await readCodexTitleHead(wide)).toMatchObject({ title: null, settled: true })
  })

  it('returns null for a missing file', async () => {
    expect(await readCodexTitleHead(join(BASE, 'nope.jsonl'))).toBeNull()
  })
})

describe('internal review children are never pane identities', () => {
  it.each([{ subagent: { other: 'guardian' } }, { subagent: { other: 'title_generation' } }, { subagent: { thread_spawn: { parent_thread_id: UUID_A } } }])('excludes %j while retaining root workers', async source => {
    const child = seed({ day: '2026/07/16', id: UUID_A, cwd: '/work', startedAtIso: '2026-07-16T12:00:00Z', mtimeMs: NOW,
      firstLine: JSON.stringify({type:'session_meta',payload:{id:UUID_A,cwd:'/work',timestamp:'2026-07-16T12:00:00Z',source}}) })
    const root = seed({ day: '2026/07/16', id: UUID_B, cwd: '/work', startedAtIso: '2026-07-16T12:00:01Z', mtimeMs: NOW + 1000 })
    expect((await findCodexSessionForCwd({cwd:'/work',sinceMs:NOW,baseDir:BASE}))?.sessionId).toBe(UUID_B)
    expect(resolveCodexRolloutPath(child, UUID_A, BASE)).toBeNull()
    expect(resolveCodexRolloutPath(root, UUID_B, BASE)).toBe(root)
    expect((await listCodexSessions({baseDir:BASE})).map(s=>s.sessionId)).toEqual([UUID_B])
  })
})

describe('r3b complete realpath receipt search',()=>{
 it.skipIf(process.platform==='win32')('includes a rollout whose cwd is an alias of the pane cwd',async()=>{
  mkdirSync(BASE,{recursive:true});const alias=join(BASE,'alias');symlinkSync(BASE,alias,'dir')
  seed({day:'2026/07/16',id:UUID_A,cwd:alias,startedAtIso:new Date(NOW).toISOString(),mtimeMs:NOW})
  const got=await findCodexSessionsForCwd({cwd:BASE,sinceMs:NOW,baseDir:BASE,forReceipt:true})
  expect(got.map(c=>c.sessionId)).toEqual([UUID_A])
 })
 it('a recent first-turn file is a candidate even if its metadata predates this pane',async()=>{
  seed({day:'2026/07/16',id:UUID_A,cwd:BASE,startedAtIso:new Date(NOW-3600000).toISOString(),mtimeMs:NOW})
  expect(await findCodexSessionsForCwd({cwd:BASE,sinceMs:NOW,baseDir:BASE,forReceipt:true})).toHaveLength(1)
  expect(await findCodexSessionsForCwd({cwd:BASE,sinceMs:NOW,baseDir:BASE})).toHaveLength(0)
 })
 it('does not turn the bounded scanner file limit into proof of no rollout',async()=>{
  for(let n=0;n<501;n++) seed({day:'2026/07/16',id:n.toString(16).padStart(8,'0')+'-1111-4111-8111-111111111111',cwd:BASE,startedAtIso:new Date(NOW).toISOString(),mtimeMs:NOW})
  await expect(findCodexSessionsForCwd({cwd:BASE,sinceMs:NOW,baseDir:BASE,forReceipt:true})).rejects.toThrow('file limit')
 })
 it('does not turn unreadable metadata into proof of no rollout',async()=>{
  seed({day:'2026/07/16',id:UUID_A,cwd:BASE,firstLine:'partial metadata',mtimeMs:NOW})
  await expect(findCodexSessionsForCwd({cwd:BASE,sinceMs:NOW,baseDir:BASE,forReceipt:true})).rejects.toThrow()
  // Ordinary discovery keeps its original tolerant behavior.
  expect(await findCodexSessionsForCwd({cwd:BASE,sinceMs:NOW,baseDir:BASE})).toEqual([])
 })
})

// 269 (#133): a Codex hook's session id binds a pane only when its rollout is an interactive CLI session.
describe('codexCliSessionMeta', () => {
  it('accepts an interactive CLI session with its cwd; refuses exec, guardian and subagent sessions and a missing rollout', () => {
    const base = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-269-meta-')))
    const day = join(base, '2026', '09', '30')
    mkdirSync(day, { recursive: true })
    const write = (id: string, payload: Record<string, unknown>) =>
      writeFileSync(join(day, `rollout-2026-09-30T19-05-13-${id}.jsonl`), JSON.stringify({ type: 'session_meta', payload: { id, cwd: '/birdbite', timestamp: '2026-09-30T16:05:13.000Z', ...payload } }) + '\n')
    const CLI = '01a0e8c3-5ff2-7640-b1f7-b8e81e520681'
    const EXEC = '01a0e8c3-6ed5-7920-ae22-f4c58d9e0df8'
    const GUARDIAN = '01a0e8c2-75bc-78e2-8948-1dd68dc4e5f8'
    const SUB = '01a0e8c6-7679-7b51-9ecb-22df47b8be1d'
    write(CLI, { source: 'cli' })
    write(EXEC, { source: 'exec' })
    write(GUARDIAN, { source: { subagent: { other: 'guardian' } }, thread_source: 'guardian_review' })
    write(SUB, { source: 'cli', thread_source: 'subagent' })
    expect(codexCliSessionMeta(CLI, base)).toEqual({ rolloutPath: join(day, `rollout-2026-09-30T19-05-13-${CLI}.jsonl`), cwd: '/birdbite' })
    expect(codexCliSessionMeta(EXEC, base)).toBeNull()
    expect(codexCliSessionMeta(GUARDIAN, base)).toBeNull()
    expect(codexCliSessionMeta(SUB, base)).toBeNull()
    expect(codexCliSessionMeta('01a0e8cc-1e65-7773-95bc-d3cd280eae9c', base)).toBeNull()
  })
})
