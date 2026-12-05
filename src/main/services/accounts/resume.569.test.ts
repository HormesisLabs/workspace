import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, renameSync, readdirSync, utimesSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import * as clone from '../clone-file'
import { conversationLastEntryAt, copyConversation } from './switch'
import { ensureAccountSessionResumable } from './resume'
const dirs: string[] = []
afterEach(() => { vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'hw-569-resume-')); dirs.push(root)
  const a = join(root, 'a', 'projects'), b = join(root, 'b', 'projects')
  const folder = join(a, '-work-repo')
  mkdirSync(join(folder, 'conversation', 'subagents'), { recursive: true })
  writeFileSync(join(folder, 'conversation.jsonl'), '{"type":"user","cwd":"/work/repo","timestamp":"2026-11-02T12:00:00Z","message":{"content":"keep me"}}\n')
  writeFileSync(join(folder, 'conversation', 'subagents', 'agent.jsonl'), '{}\n')
  writeFileSync(join(root, 'a', '.credentials.json'), 'fake credential sentinel')
  return { root, a, b, folder }
}
it('adopts the conversation and subagents into the pinned account, leaving source and credentials alone', () => {
  const { root, a, b, folder } = fixture()
  expect(ensureAccountSessionResumable('/work/repo', 'conversation', b, [a, b])).toBe(true)
  expect(readFileSync(join(b, '-work-repo', 'conversation.jsonl'), 'utf8')).toBe(readFileSync(join(folder, 'conversation.jsonl'), 'utf8'))
  expect(existsSync(join(b, '-work-repo', 'conversation', 'subagents', 'agent.jsonl'))).toBe(true)
  expect(existsSync(join(root, 'b', '.credentials.json'))).toBe(false)
  expect(readFileSync(join(root, 'a', '.credentials.json'), 'utf8')).toBe('fake credential sentinel')
})
it('reports a failed copy rather than allowing a fresh conversation', () => {
  const { a, b } = fixture()
  mkdirSync(join(b, '..'), { recursive: true }); writeFileSync(b, 'not a directory')
  expect(() => ensureAccountSessionResumable('/work/repo', 'conversation', b, [a, b])).toThrow()
})
it('does not import another project or an unmanaged account', () => {
  const { a, b } = fixture()
  expect(ensureAccountSessionResumable('/work/other', 'conversation', b, [a, b])).toBe(false)
  expect(ensureAccountSessionResumable('/work/repo', 'conversation', b, [b])).toBe(false)
})

it('keeps worktree subagents with the adopted conversation without copying into the source cwd folder', () => {
  const { a, b, folder } = fixture()
  const worktree = join(a, '-work-repo--claude-worktrees-worker')
  renameSync(folder, worktree)
  writeFileSync(join(worktree, 'conversation.jsonl'), '{"type":"user","cwd":"/work/repo/.claude/worktrees/worker"}\n')
  expect(ensureAccountSessionResumable('/work/repo', 'conversation', b, [a, b])).toBe(true)
  expect(existsSync(join(b, '-work-repo', 'conversation', 'subagents', 'agent.jsonl'))).toBe(true)
  expect(existsSync(folder)).toBe(false)
})

for (const action of ['wake', 'move'] as const) {
  it(`${action} replaces the 31 Oct pinned copy with the 2 Nov conversation and preserves a backup`, () => {
    const { a, b, folder } = fixture()
    const source = join(folder, 'conversation.jsonl')
    const targetFolder = join(b, '-work-repo')
    const target = join(targetFolder, 'conversation.jsonl')
    const old = '{"type":"user","cwd":"/work/repo","timestamp":"2026-10-31T12:00:00Z","message":{"content":"31 Oct"}}\n'
    const latest = old + '{"type":"user","timestamp":"2026-11-02T12:00:00Z","message":{"content":"2 Nov"}}\n'
    mkdirSync(targetFolder, { recursive: true })
    writeFileSync(target, old)
    writeFileSync(source, latest)
    const oct = new Date('2026-10-31T12:00:00Z'), nov = new Date('2026-11-02T12:00:00Z')
    utimesSync(target, oct, oct); utimesSync(source, nov, nov)
    if (action === 'move') {
      // 686 r4: a move copies only into an empty destination; the pinned account already has this conversation.
      expect(() => copyConversation(source, 'conversation', join(b, '..'))).toThrow(/already has this conversation|earlier move left files/)
      expect(readFileSync(target, 'utf8')).toBe(old)
      return
    }
    const resume = () => ensureAccountSessionResumable('/work/repo', 'conversation', b, [b, a])
    resume()
    expect(readFileSync(target, 'utf8')).toBe(latest)
    const backups = () => readdirSync(targetFolder).filter(name => name.startsWith('conversation.jsonl.bak-'))
    // 686 r3: a move replaces only a copy that is a prefix of the conversation (nothing is lost), so it keeps no backup;
    // the wake adoption (569) keeps one of the copy it replaced.
    const kept = action === 'wake' ? 1 : 0
    expect(backups()).toHaveLength(kept)
    if (kept) expect(readFileSync(join(targetFolder, backups()[0]), 'utf8')).toBe(old)
    resume()
    expect(backups()).toHaveLength(kept)
    // A newer pinned copy must win, even when another managed root is listed first.
    writeFileSync(target, latest + '{"timestamp":"2026-11-03T12:00:00Z"}\n')
    const newer = new Date('2026-11-03T12:00:00Z'); utimesSync(target, newer, newer)
    expect(ensureAccountSessionResumable('/work/repo', 'conversation', b, [a, b])).toBe(true)
    expect(readFileSync(target, 'utf8')).toBe(latest + '{"timestamp":"2026-11-03T12:00:00Z"}\n')
    expect(backups()).toHaveLength(kept)
  })
}

it('leaves the stale pinned transcript intact and refuses wake when its backup cannot be made', () => {
  const { a, b } = fixture()
  const targetFolder = join(b, '-work-repo'), target = join(targetFolder, 'conversation.jsonl')
  mkdirSync(targetFolder, { recursive: true })
  writeFileSync(target, 'old conversation\n')
  const old = new Date('2026-10-31T12:00:00Z'); utimesSync(target, old, old)
  const original = clone.cloneFileSync
  vi.spyOn(clone, 'cloneFileSync').mockImplementation((src, dst) => {
    if (dst.includes('.bak-')) throw new Error('backup disk failure')
    return original(src, dst)
  })
  expect(() => ensureAccountSessionResumable('/work/repo', 'conversation', b, [a, b])).toThrow('backup disk failure')
  expect(readFileSync(target, 'utf8')).toBe('old conversation\n')
  expect(readdirSync(targetFolder).filter(name => name.includes('.hw-move-'))).toEqual([])
})

it('wake uses last-entry timestamps when a stale pinned copy was touched more recently', () => {
  const { a, b, folder } = fixture()
  const targetFolder = join(b, '-work-repo'), target = join(targetFolder, 'conversation.jsonl')
  const old = JSON.stringify({ type: 'user', cwd: '/work/repo', timestamp: '2026-10-31T12:00:00Z' }) + '\n'
  const latest = old + JSON.stringify({ type: 'assistant', timestamp: '2026-11-02T12:00:00Z', message: { content: '2 Nov' } }) + '\n'
  mkdirSync(targetFolder, { recursive: true })
  writeFileSync(target, old); writeFileSync(join(folder, 'conversation.jsonl'), latest)
  const touched = new Date('2026-11-04T12:00:00Z'), earlier = new Date('2026-11-02T12:00:00Z')
  utimesSync(target, touched, touched); utimesSync(join(folder, 'conversation.jsonl'), earlier, earlier)
  expect(ensureAccountSessionResumable('/work/repo', 'conversation', b, [b, a])).toBe(true)
  expect(readFileSync(target, 'utf8')).toBe(latest)
  const backups = readdirSync(targetFolder).filter(name => name.startsWith('conversation.jsonl.bak-'))
  expect(backups).toHaveLength(1)
  expect(readFileSync(join(targetFolder, backups[0]), 'utf8')).toBe(old)
  // A timestamp-free tail and malformed partial write do not erase the last entry time.
  writeFileSync(join(folder, 'conversation.jsonl'), latest + '{}\n{"partial":')
  expect(ensureAccountSessionResumable('/work/repo', 'conversation', b, [a, b])).toBe(true)
  expect(readFileSync(target, 'utf8')).toBe(latest)
})

it('reads the last timestamp across large records and timestamp-free trailing chunks', () => {
  const { folder } = fixture(), path = join(folder, 'conversation.jsonl')
  const at = '2026-11-02T12:00:00Z'
  writeFileSync(path, JSON.stringify({ timestamp: '2026-11-03T12:00:00Z' }) + '\n'
    + JSON.stringify({ timestamp: at, content: 'é'.repeat(300_000) }) + '\n'
    + JSON.stringify({ content: 'x'.repeat(70_000) }) + '\n{"partial":')
  expect(conversationLastEntryAt(path)).toBe(Date.parse(at))
  writeFileSync(path, '{}\n')
  expect(conversationLastEntryAt(path)).toBeNull()
  writeFileSync(path, '')
  expect(conversationLastEntryAt(path)).toBeNull()
})

it('keeps the pinned copy when neither history has a timestamp, regardless of mtime', () => {
  const { a, b, folder } = fixture(), targetFolder = join(b, '-work-repo')
  mkdirSync(targetFolder, { recursive: true })
  const target = join(targetFolder, 'conversation.jsonl')
  writeFileSync(target, '{"type":"user","cwd":"/work/repo","message":{"content":"pinned"}}\n')
  writeFileSync(join(folder, 'conversation.jsonl'), '{}\n')
  const old = new Date('2026-10-31T12:00:00Z'); utimesSync(target, old, old)
  expect(ensureAccountSessionResumable('/work/repo', 'conversation', b, [a, b])).toBe(true)
  expect(readFileSync(target, 'utf8')).toContain('pinned')
  expect(readdirSync(targetFolder)).toEqual(['conversation.jsonl'])
})
