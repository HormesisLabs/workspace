import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, utimesSync, statSync, appendFileSync, symlinkSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { archiveFile, planArchive, restoreTranscriptSync, restoreSessionInRootSync } from './core'
import { TRANSCRIPT_ARCHIVE_DEFAULTS as DEFAULTS } from '../../../shared/transcript-archive'
const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
function fixture(days = 2) {
  const root = mkdtempSync(join(tmpdir(), 'hw-466-gzip-')); dirs.push(root)
  const path = join(root, 'project', 'session.jsonl'); mkdirSync(join(root, 'project'), { recursive: true })
  const bytes = Buffer.from('{"text":"héllo"}\n'.repeat(10000) + 'last line')
  writeFileSync(path, bytes); const time = new Date(Date.now() - days * 86400000); utimesSync(path, time, time)
  return { root, path, bytes }
}
describe('466 verified archive and retrieval', () => {
  it('gzipped session restores identical bytes, line count and mtime before resume', async () => {
    const f = fixture(); const before = statSync(f.path).mtimeMs
    const [candidate] = await planArchive([f.root], TRANSCRIPT_ARCHIVE_DEFAULTS, new Set())
    expect(candidate.level).toBe(6)
    expect(await archiveFile(candidate, () => true)).toBe('archived')
    expect(existsSync(f.path)).toBe(false); expect(existsSync(f.path + '.gz')).toBe(true)
    expect(restoreTranscriptSync(f.path)).toBe(true)
    expect(readFileSync(f.path)).toEqual(f.bytes)
    expect(statSync(f.path).mtimeMs).toBeCloseTo(before, 2)
  })
  it('never selects live, recent, or threshold-bound sessions; uses maximum after seven days', async () => {
    const f = fixture(8)
    expect((await planArchive([f.root], TRANSCRIPT_ARCHIVE_DEFAULTS, new Set()))[0].level).toBe(9)
    expect(await planArchive([f.root], TRANSCRIPT_ARCHIVE_DEFAULTS, new Set(['session']))).toEqual([])
    utimesSync(f.path, new Date(), new Date())
    expect(await planArchive([f.root], { ...TRANSCRIPT_ARCHIVE_DEFAULTS, afterHours: 0 }, new Set())).toEqual([])
  })
  it('a pane becoming live or pressure arriving during compression keeps the original', async () => {
    const f = fixture(); const [candidate] = await planArchive([f.root], TRANSCRIPT_ARCHIVE_DEFAULTS, new Set())
    let checks = 0
    expect(await archiveFile(candidate, () => ++checks < 2)).toBe('skipped')
    expect(readFileSync(f.path)).toEqual(f.bytes)
  })
  it('corrupt gzip fails closed without starting a fresh conversation or losing archive', async () => {
    const f = fixture(); const [candidate] = await planArchive([f.root], TRANSCRIPT_ARCHIVE_DEFAULTS, new Set())
    await archiveFile(candidate, () => true)
    writeFileSync(f.path + '.gz', 'corrupt')
    expect(() => restoreTranscriptSync(f.path)).toThrow()
    expect(existsSync(f.path)).toBe(false); expect(existsSync(f.path + '.gz')).toBe(true)
  })
  it('an existing archive is never overwritten; both crash survivors remain available', async () => {
    const f = fixture(); writeFileSync(f.path + '.gz', 'existing archive')
    const [candidate] = await planArchive([f.root], TRANSCRIPT_ARCHIVE_DEFAULTS, new Set())
    expect(await archiveFile(candidate, () => true)).toBe('skipped')
    expect(readFileSync(f.path)).toEqual(f.bytes)
    expect(readFileSync(f.path + '.gz', 'utf8')).toBe('existing archive')
  })
})

it('upgrades a level-6 archive after seven days without a plaintext intermediate', async () => {
  const f = fixture(8)
  const [c] = await planArchive([f.root], { ...TRANSCRIPT_ARCHIVE_DEFAULTS, maximumAfterDays: 10 }, new Set())
  await archiveFile(c, () => true)
  const [upgrade] = await planArchive([f.root], TRANSCRIPT_ARCHIVE_DEFAULTS, new Set())
  expect(upgrade).toMatchObject({ level: 9, recompress: true })
  expect(await archiveFile(upgrade, () => true)).toBe('archived')
  expect(existsSync(f.path)).toBe(false)
  expect(JSON.parse(readFileSync(f.path + '.gz.hw.json', 'utf8')).level).toBe(9)
  restoreTranscriptSync(f.path); expect(readFileSync(f.path)).toEqual(f.bytes)
})
it('a source appended after planning is kept intact', async () => {
  const f = fixture(); const [c] = await planArchive([f.root], TRANSCRIPT_ARCHIVE_DEFAULTS, new Set())
  appendFileSync(f.path, 'new write')
  expect(await archiveFile(c, () => true)).toBe('skipped')
  expect(readFileSync(f.path, 'utf8')).toContain('new write')
})
it('subagents inherit live exclusion and restore with their parent; symlinks are skipped', async () => {
  const f = fixture(), subdir = join(f.root, 'project', 'session', 'subagents')
  mkdirSync(subdir, { recursive: true }); const sub = join(subdir, 'agent.jsonl')
  writeFileSync(sub, 'child\n'); utimesSync(sub, 1, 1)
  symlinkSync(f.path, join(subdir, 'link.jsonl'))
  expect(await planArchive([f.root], TRANSCRIPT_ARCHIVE_DEFAULTS, new Set(['session']))).toEqual([])
  const candidates = await planArchive([f.root], TRANSCRIPT_ARCHIVE_DEFAULTS, new Set())
  expect(candidates).toHaveLength(2)
  for (const c of candidates) await archiveFile(c, () => true)
  expect(restoreSessionInRootSync(f.root, 'session')).toBe(2)
  expect(readFileSync(sub, 'utf8')).toBe('child\n')
})
it('a restore reservation during compression prevents removal of the original', async () => {
  const f = fixture(); const [c] = await planArchive([f.root], TRANSCRIPT_ARCHIVE_DEFAULTS, new Set())
  let n = 0
  expect(await archiveFile(c, () => { if (++n === 2) restoreTranscriptSync(f.path); return true })).toBe('skipped')
  expect(readFileSync(f.path)).toEqual(f.bytes)
})
it('a valid gzip with the wrong content still fails SHA-256 verification', async () => {
  const { gzipSync } = await import('zlib')
  const f = fixture(); const [c] = await planArchive([f.root], TRANSCRIPT_ARCHIVE_DEFAULTS, new Set())
  await archiveFile(c, () => true)
  writeFileSync(f.path + '.gz', gzipSync('valid gzip, wrong conversation\n'))
  expect(() => restoreTranscriptSync(f.path)).toThrow(/hash\/size\/line count/)
  expect(existsSync(f.path)).toBe(false); expect(existsSync(f.path + '.gz')).toBe(true)
})
it('interruption after archive publication leaves both complete representations, never neither', async () => {
  const { gunzipSync } = await import('zlib')
  const f = fixture(); const [c] = await planArchive([f.root], TRANSCRIPT_ARCHIVE_DEFAULTS, new Set())
  expect(await archiveFile(c, () => !existsSync(f.path + '.gz'))).toBe('skipped')
  expect(readFileSync(f.path)).toEqual(f.bytes)
  expect(gunzipSync(readFileSync(f.path + '.gz'))).toEqual(f.bytes)
  expect(restoreTranscriptSync(f.path)).toBe(false)
  expect(readFileSync(f.path)).toEqual(f.bytes)
})
it('damaged permission metadata fails closed instead of publishing an unreadable original', async () => {
  const f = fixture(); const [c] = await planArchive([f.root], TRANSCRIPT_ARCHIVE_DEFAULTS, new Set())
  await archiveFile(c, () => true)
  const metaPath = f.path + '.gz.hw.json', meta = JSON.parse(readFileSync(metaPath, 'utf8'))
  delete meta.mode; writeFileSync(metaPath, JSON.stringify(meta))
  expect(() => restoreTranscriptSync(f.path)).toThrow(/metadata is invalid/)
  expect(existsSync(f.path)).toBe(false); expect(existsSync(f.path + '.gz')).toBe(true)
})

const TRANSCRIPT_ARCHIVE_DEFAULTS = { ...DEFAULTS, enabled: true }
