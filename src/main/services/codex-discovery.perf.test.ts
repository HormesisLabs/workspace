import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { beforeEach, expect, it, vi } from 'vitest'
import { trackTempDir } from '../test-support/temp-dirs'
import { resolveCodexRolloutPath } from './codex-discovery'

const h = vi.hoisted(() => ({ reads: 0, scoped: false, allowed: '/project' }))
vi.mock('fs', async original => {
  const fs = await original<typeof import('fs')>()
  const api = { ...fs, readSync: (...args: Parameters<typeof fs.readSync>) => { h.reads++; return fs.readSync(...args) } }
  return { ...api, default: api }
})
vi.mock('./history-scope', () => ({ historyIsScoped: () => h.scoped, inHistoryScope: (cwd: string) => cwd === h.allowed }))
vi.mock('./logger', () => ({ getLogger: () => ({ debug: vi.fn() }) }))
const id = '019f6a46-246a-7d90-9d96-9478c99a69d0'
let base: string, file: string
const line = (source = 'cli', cwd = '/project') => JSON.stringify({ type: 'session_meta', payload: { id, cwd, source, base_instructions: 'x'.repeat(30000) } }) + '\n'
beforeEach(() => {
  base = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-503-codex-')))
  const day = join(base, '2026', '10', '26')
  mkdirSync(day, { recursive: true })
  file = join(day, `rollout-2026-10-26T00-00-00-${id}.jsonl`)
  writeFileSync(file, line())
  h.reads = 0; h.scoped = false; h.allowed = '/project'
})
it('reads a stable 30 KB metadata head once for 200 resolutions', () => {
  for (let i = 0; i < 200; i++) expect(resolveCodexRolloutPath(file, id, base)).toBe(file)
  console.log('503 metadata head reads', h.reads)
  expect(h.reads).toBe(1)
})
it('invalidates on append, replacement, truncation, deletion and recovery', () => {
  expect(resolveCodexRolloutPath(file, id, base)).toBe(file)
  appendFileSync(file, '{}\n')
  expect(resolveCodexRolloutPath(file, id, base)).toBe(file)
  expect(h.reads).toBe(2)
  writeFileSync(`${file}.new`, line('subagent'))
  renameSync(`${file}.new`, file)
  expect(resolveCodexRolloutPath(file, id, base)).toBeNull()
  writeFileSync(file, '{')
  expect(resolveCodexRolloutPath(file, id, base)).toBeNull()
  writeFileSync(file, line())
  expect(resolveCodexRolloutPath(file, id, base)).toBe(file)
  rmSync(file)
  expect(resolveCodexRolloutPath(file, id, base)).toBeNull()
  writeFileSync(file, line())
  expect(resolveCodexRolloutPath(file, id, base)).toBe(file)
})
it('rechecks history scope even when metadata is cached', () => {
  h.scoped = true
  expect(resolveCodexRolloutPath(file, id, base)).toBe(file)
  h.allowed = '/other'
  expect(resolveCodexRolloutPath(file, id, base)).toBeNull()
  h.allowed = '/project'
  expect(resolveCodexRolloutPath(file, id, base)).toBe(file)
  expect(h.reads).toBe(1)
})

it('does not trust a same-size rewrite with restored mtime', () => {
  // Whole-second timestamp survives Date conversion exactly: this exercises
  // ctime invalidation, rather than accidentally changing sub-ms mtime.
  utimesSync(file, 1_700_000_000, 1_700_000_000)
  expect(resolveCodexRolloutPath(file, id, base)).toBe(file)
  const before = statSync(file)
  writeFileSync(file, line('cli', '/another')) // same length as /project
  utimesSync(file, before.atime, before.mtime)
  expect(statSync(file).size).toBe(before.size)
  expect(statSync(file).mtimeMs).toBe(before.mtimeMs)
  h.scoped = true
  expect(resolveCodexRolloutPath(file, id, base)).toBeNull()
})

it('evicts old identities after 2048 entries rather than retaining every historical rollout', () => {
  expect(resolveCodexRolloutPath(file, id, base)).toBe(file)
  for (let i = 0; i < 2048; i++) {
    const other = join(base, `other-${i}.jsonl`)
    writeFileSync(other, JSON.stringify({ type: 'session_meta', payload: { id, cwd: '/project' } }) + '\n')
    expect(resolveCodexRolloutPath(other, id, base)).toBe(other)
  }
  h.reads = 0
  expect(resolveCodexRolloutPath(file, id, base)).toBe(file)
  expect(h.reads).toBe(1)
})
