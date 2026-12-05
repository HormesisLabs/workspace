import { describe, it, expect } from 'vitest'
import { anyUnderIndex, formatBytes, isUnder, SCRATCH_MIN_AGE_MS, selectScratch, underAnyIndex, type ScratchDir, type ScratchWorld } from './selector'

const H = 3_600_000
const NOW = 1_800_000_000_000
const PAD = '/private/tmp/claude-501/-Users-me-Work-Proj'

const dir = (path: string, o: Partial<ScratchDir> = {}): ScratchDir => ({
  path, kind: path.includes('/claude-501/') ? 'scratchpad' : 'hw-dir',
  ownerSessionId: path.includes('/claude-501/') ? path.split('/').pop()! : null,
  mtime: NOW - 24 * H, bytes: 1024 ** 3, ...o,
})

const world = (dirs: ScratchDir[], o: Partial<ScratchWorld> = {}): ScratchWorld => ({
  now: NOW, dirs, liveSessionIds: new Set(), openPaths: new Set(),
  protectedRoots: ['/Users/me', '/Users/me/Work/Proj', '/private/tmp/hormesis-founder-151-abc'],
  scratchRoots: ['/private/tmp/claude-501', '/private/tmp'], ...o,
})

const decision = (w: ScratchWorld, path: string) => w.dirs && selectScratch(w).candidates.find((c) => c.path === path)!

describe('selectScratch', () => {
  it('a dead session\'s old scratchpad is deletable; a live one, a young one, an open one are kept', () => {
    const dead = dir(`${PAD}/aaaa`), live = dir(`${PAD}/bbbb`), young = dir(`${PAD}/cccc`, { mtime: NOW - 2 * H }), open = dir(`${PAD}/dddd`)
    const w = world([dead, live, young, open], { liveSessionIds: new Set(['bbbb']), openPaths: new Set([`${PAD}/dddd/scratchpad/out.log`]) })
    expect(decision(w, dead.path)).toMatchObject({ decision: 'delete', reasons: ['stale'] })
    expect(decision(w, live.path)).toMatchObject({ decision: 'keep', reasons: ['owner-live'] })
    expect(decision(w, young.path)).toMatchObject({ decision: 'keep', reasons: ['too-young'] })
    expect(decision(w, open.path)).toMatchObject({ decision: 'keep', reasons: ['open-files'] })
    const sel = selectScratch(w)
    expect(sel.deletableBytes).toBe(1024 ** 3)
    expect(sel.reclaimableBytes).toBe(1024 ** 3)
    expect(sel.sessions).toBe(1)
  })

  it('the 12 h floor is exactly SCRATCH_MIN_AGE_MS', () => {
    const edge = dir(`${PAD}/eeee`, { mtime: NOW - SCRATCH_MIN_AGE_MS })
    const under = dir(`${PAD}/ffff`, { mtime: NOW - SCRATCH_MIN_AGE_MS + 1 })
    const w = world([edge, under])
    expect(decision(w, edge.path).decision).toBe('delete')
    expect(decision(w, under.path).decision).toBe('keep')
  })

  it('hw dirs: registered + dead owner → delete; unregistered → report only; live owner → keep', () => {
    const reg = dir('/private/tmp/hw-lane-101010', { ownerSessionId: 'pty-1', registered: true })
    const unreg = dir('/private/tmp/hw-other-202020')
    const liveReg = dir('/private/tmp/hw-busy-303030', { ownerSessionId: 'pty-2', registered: true })
    const w = world([reg, unreg, liveReg], { liveSessionIds: new Set(['pty-2']) })
    expect(decision(w, reg.path)).toMatchObject({ decision: 'delete' })
    expect(decision(w, unreg.path)).toMatchObject({ decision: 'report', reasons: ['stale', 'owner-unknown'] })
    expect(decision(w, liveReg.path)).toMatchObject({ decision: 'keep', reasons: ['owner-live'] })
    const sel = selectScratch(w)
    expect(sel.reclaimableBytes).toBe(2 * 1024 ** 3)
    expect(sel.deletableBytes).toBe(1024 ** 3)
    expect(sel.unregistered).toBe(0) // owner-unknown, never registered → counted as unknown, not "unregistered with owner"
  })

  it('an hw dir that was registered but whose registration flag is false is reported as unregistered', () => {
    const d = dir('/private/tmp/hw-x-1', { ownerSessionId: 'pty-9', registered: false })
    const sel = selectScratch(world([d]))
    expect(sel.candidates[0]).toMatchObject({ decision: 'report', reasons: ['stale', 'unregistered'] })
    expect(sel.unregistered).toBe(1)
  })

  it('never a candidate tree, a project repo, home, or anything outside the scratch roots — even when stale and dead', () => {
    const candidate = dir('/private/tmp/hormesis-founder-151-abc', { kind: 'hw-dir', ownerSessionId: 'pty-1', registered: true })
    const repo = dir('/Users/me/Work/Proj/tmp/x', { kind: 'hw-dir', ownerSessionId: 'pty-1', registered: true })
    const home = dir('/Users/me/Downloads', { kind: 'hw-dir', ownerSessionId: 'pty-1', registered: true })
    const elsewhere = dir('/opt/scratch', { kind: 'hw-dir', ownerSessionId: 'pty-1', registered: true })
    const parentOfProtected = dir('/private/tmp', { kind: 'hw-dir', ownerSessionId: 'pty-1', registered: true })
    const w = world([candidate, repo, home, elsewhere, parentOfProtected])
    for (const d of w.dirs) expect(decision(w, d.path).decision, d.path).toBe('keep')
    expect(decision(w, candidate.path).reasons).toContain('protected')
    expect(decision(w, elsewhere.path).reasons).toContain('outside-scratch-roots')
    expect(decision(w, parentOfProtected.path).reasons).toContain('protected')
    expect(selectScratch(w).reclaimableBytes).toBe(0)
  })

  it('an open file anywhere below the dir keeps it; a sibling path does not', () => {
    const a = dir(`${PAD}/a1`), b = dir(`${PAD}/a10`)
    const w = world([a, b], { openPaths: new Set([`${PAD}/a10/scratchpad/x`]) })
    expect(decision(w, a.path).decision).toBe('delete')
    expect(decision(w, b.path).decision).toBe('keep')
  })

  it('exclusions stack and are all reported', () => {
    const d = dir(`${PAD}/zzzz`, { mtime: NOW })
    const w = world([d], { liveSessionIds: new Set(['zzzz']), openPaths: new Set([`${PAD}/zzzz/f`]) })
    expect(decision(w, d.path).reasons).toEqual(['open-files', 'owner-live', 'too-young'])
  })

  it('helpers', () => {
    expect(isUnder('/a/b', '/a')).toBe(true)
    expect(isUnder('/ab', '/a')).toBe(false)
    expect(isUnder('/a', '/a/')).toBe(true)
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(8 * 1024 ** 3)).toBe('8 GB')
    expect(formatBytes(13.4 * 1024 ** 3)).toBe('13 GB')
  })
})

// 508: the indexes answer exactly what the pairwise isUnder scans answered, on every pair of a corpus with the shapes
// lsof and the listing produce (nested, siblings sharing a prefix, trailing and doubled slashes, the root, relative).
describe('508 · anyUnderIndex / underAnyIndex equal the pairwise isUnder rule', () => {
  const corpus = ['/', '/a', '/a/', '/a/b', '/a/b/', '/a/bc', '/a/b/c', '/a/b/c/d.log', '/a//b', '/a//b/c', '/ab', '/ab/c', '/x/y', 'a', 'a/b', 'a/b/c', '/private/tmp/hw-1', '/private/tmp/hw-10', '/private/tmp/hw-1/node_modules/x.node']
  const subsets = [corpus, corpus.slice(0, 7), corpus.filter((_, i) => i % 3 === 0), ['/a/b/c/d.log'], []]
  it('anyUnderIndex(paths)(dir) === paths.some((p) => isUnder(p, dir))', () => {
    for (const paths of subsets) {
      const has = anyUnderIndex(paths)
      for (const dir of corpus) expect(has(dir), `${JSON.stringify(paths)} under ${dir}`).toBe(paths.some((p) => isUnder(p, dir)))
    }
  })
  it('underAnyIndex(roots)(path) === roots.some((r) => isUnder(path, r))', () => {
    for (const roots of subsets) {
      const under = underAnyIndex(roots)
      for (const path of corpus) expect(under(path), `${path} under ${JSON.stringify(roots)}`).toBe(roots.some((r) => isUnder(path, r)))
    }
  })
})

