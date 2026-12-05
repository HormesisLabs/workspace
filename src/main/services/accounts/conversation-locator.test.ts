import { describe, it, expect } from 'vitest'
import { join } from 'path'
import { ConversationLocator, SCAN_MISS_TTL_MS, type LocatorFs } from './conversation-locator'

// Perf round 5: account-truth's conversation lookup, cached. Counted fs calls are the point: uncached, a dir without
// the conversation cost one existsSync per project folder on every reconcile (~930 calls/min at 16 agents).

const SID = '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0'
const DIR = join('C:', 'acct')
const root = join(DIR, 'projects')

function world(folders: string[]) {
  const files = new Set<string>()
  const calls = { exists: 0, list: 0 }
  const fs: LocatorFs = {
    exists: (p) => { calls.exists++; return files.has(p) },
    list: () => { calls.list++; return [...folders] },
  }
  let now = 1_000_000
  const clock = { advance: (ms: number) => { now += ms } }
  return { files, calls, fs, now: () => now, clock, folders }
}

describe('ConversationLocator', () => {
  it('finds the conversation in the pane\'s own folder with one call', () => {
    const w = world(['C--work-a', 'C--work-b'])
    w.files.add(join(root, 'C--work-a', `${SID}.jsonl`))
    const loc = new ConversationLocator(w.fs, w.now)
    expect(loc.pathIn(DIR, SID, 'C:\\work\\a')).toBe(join(root, 'C--work-a', `${SID}.jsonl`))
    expect(w.calls).toEqual({ exists: 1, list: 0 })
  })

  it('a found path costs one existsSync afterwards, wherever it was found', () => {
    const w = world(Array.from({ length: 100 }, (_, i) => `f${i}`))
    w.files.add(join(root, 'f99', `${SID}.jsonl`))
    const loc = new ConversationLocator(w.fs, w.now)
    expect(loc.pathIn(DIR, SID, null)).toBe(join(root, 'f99', `${SID}.jsonl`))
    const before = w.calls.exists
    for (let i = 0; i < 10; i++) expect(loc.pathIn(DIR, SID, null)).toBe(join(root, 'f99', `${SID}.jsonl`))
    expect(w.calls.exists - before).toBe(10)
  })

  it('a miss is not rescanned within the TTL, but the own folder is still checked', () => {
    const w = world(Array.from({ length: 100 }, (_, i) => `f${i}`))
    const loc = new ConversationLocator(w.fs, w.now)
    expect(loc.pathIn(DIR, SID, 'C:\\work\\a')).toBeNull()
    expect(w.calls).toEqual({ exists: 101, list: 1 })
    expect(loc.pathIn(DIR, SID, 'C:\\work\\a')).toBeNull()
    expect(w.calls).toEqual({ exists: 102, list: 1 })
    // The conversation appears in the pane's own folder: seen at once.
    w.files.add(join(root, 'C--work-a', `${SID}.jsonl`))
    expect(loc.pathIn(DIR, SID, 'C:\\work\\a')).toBe(join(root, 'C--work-a', `${SID}.jsonl`))
  })

  it('a copy in another folder is found once the TTL has passed, or at once after forget()', () => {
    const w = world(['x', 'y'])
    const loc = new ConversationLocator(w.fs, w.now)
    expect(loc.pathIn(DIR, SID, null)).toBeNull()
    w.files.add(join(root, 'y', `${SID}.jsonl`))
    expect(loc.pathIn(DIR, SID, null)).toBeNull()
    w.clock.advance(SCAN_MISS_TTL_MS)
    expect(loc.pathIn(DIR, SID, null)).toBe(join(root, 'y', `${SID}.jsonl`))

    const loc2 = new ConversationLocator(w.fs, w.now)
    w.files.clear()
    expect(loc2.pathIn(DIR, SID, null)).toBeNull()
    w.files.add(join(root, 'x', `${SID}.jsonl`))
    loc2.forget()
    expect(loc2.pathIn(DIR, SID, null)).toBe(join(root, 'x', `${SID}.jsonl`))
  })

  it('a remembered path that disappears is searched for again', () => {
    const w = world(['x', 'y'])
    w.files.add(join(root, 'x', `${SID}.jsonl`))
    const loc = new ConversationLocator(w.fs, w.now)
    expect(loc.pathIn(DIR, SID, null)).toBe(join(root, 'x', `${SID}.jsonl`))
    w.files.clear()
    w.files.add(join(root, 'y', `${SID}.jsonl`))
    expect(loc.pathIn(DIR, SID, null)).toBe(join(root, 'y', `${SID}.jsonl`))
  })

  it('caches per config dir: a miss in one dir never hides a hit in another', () => {
    const w = world(['x'])
    const other = join('C:', 'acct2')
    w.files.add(join(other, 'projects', 'x', `${SID}.jsonl`))
    const loc = new ConversationLocator(w.fs, w.now)
    expect(loc.pathIn(DIR, SID, null)).toBeNull()
    expect(loc.pathIn(other, SID, null)).toBe(join(other, 'projects', 'x', `${SID}.jsonl`))
  })

  it('refuses ids that are not conversation ids, and survives a missing projects dir', () => {
    const w = world([])
    w.fs.list = () => { w.calls.list++; throw new Error('ENOENT') }
    const loc = new ConversationLocator(w.fs, w.now)
    expect(loc.pathIn(DIR, null, 'C:\\a')).toBeNull()
    expect(loc.pathIn(DIR, '../../etc/passwd', 'C:\\a')).toBeNull()
    expect(w.calls).toEqual({ exists: 0, list: 0 })
    expect(loc.pathIn(DIR, SID, null)).toBeNull()
  })

  it('keepOnly drops entries of conversations no pane has any more', () => {
    const w = world(['x'])
    const SID2 = SID.replace('0f', '1f')
    w.files.add(join(root, 'x', `${SID}.jsonl`))
    const loc = new ConversationLocator(w.fs, w.now)
    loc.pathIn(DIR, SID, null)
    loc.pathIn(DIR, SID2, null)
    loc.keepOnly(new Set([SID2]))
    // SID's found path was dropped: the next lookup scans again (list called a second time).
    const lists = w.calls.list
    loc.pathIn(DIR, SID, null)
    expect(w.calls.list).toBe(lists + 1)
    // SID2's miss was kept: no rescan within the TTL.
    loc.pathIn(DIR, SID2, null)
    expect(w.calls.list).toBe(lists + 1)
  })
})
