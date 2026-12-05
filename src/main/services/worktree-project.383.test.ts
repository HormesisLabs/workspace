import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  applyWorktreeMerge, emptyJournal, linkedWorktreeOf, liveRecord, loadMergeJournal, MergeNotDurable, ownerProjectForPath, planWorktreeMerges,
  recoverWorktreeMerges, saveMergeJournal, spawnTargetFor, undoWorktreeMerge, withKeptSeparate, withOffered, withRecord,
  type MergeDeps, type MergeJournal, type MergeRecord,
} from './worktree-project'
import { git, makeFixture, row, type Fixture, type Row } from './worktree-project.383.testutil'

/** 383: a git worktree of a project's repository belongs to that project. Real repositories, real linked worktrees. */

let fx: Fixture
beforeAll(() => { fx = makeFixture() })
afterAll(() => fx.cleanup())

describe('linkedWorktreeOf', () => {
  it('names a linked worktree, from its root or any folder in it, with the main checkout it comes from', () => {
    expect(linkedWorktreeOf(fx.beside)).toEqual({ root: fx.beside, name: 'morning-card', main: fx.main })
    expect(linkedWorktreeOf(join(fx.beside, 'src', 'deep'))).toEqual({ root: fx.beside, name: 'morning-card', main: fx.main })
    expect(linkedWorktreeOf(fx.nested)).toEqual({ root: fx.nested, name: 'in', main: fx.main })
  })
  it('is null for the main checkout, a folder outside any checkout, a relative path and nothing', () => {
    expect(linkedWorktreeOf(fx.main)).toBeNull()
    expect(linkedWorktreeOf(fx.tmp)).toBeNull()
    expect(linkedWorktreeOf('BirdBite-wt/morning-card')).toBeNull()
    expect(linkedWorktreeOf(null)).toBeNull()
  })
  it('is null for a worktree of a bare repository: there is no main checkout to belong to', () => {
    const bare = join(fx.tmp, 'bare.git')
    git(fx.tmp, 'clone', '-q', '--bare', fx.main, bare)
    const wt = join(fx.tmp, 'from-bare')
    git(bare, 'worktree', 'add', '-q', '-b', 'from-bare', wt)
    expect(linkedWorktreeOf(wt)).toBeNull()
  })
})

describe('ownerProjectForPath', () => {
  it('follows a worktree beside the repository to the project that holds the main checkout', () => {
    const owned = ownerProjectForPath(fx.beside, [row('birdbite', fx.main), row('other', fx.other)])
    expect(owned).toMatchObject({ project: { id: 'birdbite' }, via: 'worktree', worktree: { name: 'morning-card' } })
  })
  it('a project whose folder holds both the repository and the worktree owns it by its folder', () => {
    expect(ownerProjectForPath(fx.beside, [row('all', fx.tmp)])).toMatchObject({ project: { id: 'all' }, via: 'path' })
  })
  it('a project stored through a symlink still owns its repository\'s worktrees (git records the real path)', () => {
    const link = join(fx.tmp, 'BirdBite-link')
    symlinkSync(fx.main, link)
    expect(ownerProjectForPath(fx.beside, [row('birdbite', link)])).toMatchObject({ project: { id: 'birdbite' }, via: 'worktree' })
    expect(planWorktreeMerges([row('birdbite', link), row('card', fx.beside)], new Set()).map((p) => p.parent.id)).toEqual(['birdbite'])
  })
  // r2 (review P2): a path and a project are the same place whichever name they are reached by.
  it('a worktree kept as its own project under a symlink alias owns the physical path too (and the alias)', () => {
    const alias = join(fx.tmp, 'card-alias')
    symlinkSync(fx.beside, alias)
    const projects = [row('birdbite', fx.main), row('card', alias)]
    expect(ownerProjectForPath(alias, projects)).toMatchObject({ project: { id: 'card' }, via: 'path' })
    expect(ownerProjectForPath(fx.beside, projects)).toMatchObject({ project: { id: 'card' }, via: 'path' })
    expect(ownerProjectForPath(join(fx.beside, 'src', 'deep'), projects)).toMatchObject({ project: { id: 'card' }, via: 'path' })
  })
  it('a symlink from outside into a worktree subfolder resolves through the physical checkout', () => {
    const link = join(fx.tmp, 'deep-link')
    symlinkSync(join(fx.beside, 'src', 'deep'), link)
    expect(linkedWorktreeOf(link)).toMatchObject({ root: fx.beside, main: fx.main })
    expect(ownerProjectForPath(link, [row('birdbite', fx.main)])).toMatchObject({ project: { id: 'birdbite' }, via: 'worktree' })
  })
  it('the deeper project wins by its real folder, not by the length of an alias name', () => {
    const longAlias = join(fx.tmp, 'a-very-long-alias-name-for-the-whole-temp-folder-that-outranks-nothing')
    symlinkSync(fx.tmp, longAlias)
    expect(ownerProjectForPath(join(fx.main, 'README.md'), [row('all', longAlias), row('birdbite', fx.main)])).toMatchObject({ project: { id: 'birdbite' } })
  })
  it('a worktree whose .git marker is gone has no owner (nothing is invented)', () => {
    const lone = makeFixture()
    try {
      rmSync(join(lone.beside, '.git'))
      expect(linkedWorktreeOf(lone.beside)).toBeNull()
      expect(ownerProjectForPath(lone.beside, [row('birdbite', lone.main)])).toBeNull()
    } finally { lone.cleanup() }
  })
  it('a subfolder of the worktree belongs to the same project', () => {
    expect(ownerProjectForPath(join(fx.beside, 'src', 'deep'), [row('birdbite', fx.main)])).toMatchObject({ project: { id: 'birdbite' }, via: 'worktree', worktree: { root: fx.beside } })
  })
  it('a folder that contains the path wins over the worktree rule; the longest folder wins', () => {
    expect(ownerProjectForPath(fx.nested, [row('birdbite', fx.main)])).toMatchObject({ project: { id: 'birdbite' }, via: 'path' })
    expect(ownerProjectForPath(fx.beside, [row('birdbite', fx.main), row('card', fx.beside)])).toMatchObject({ project: { id: 'card' }, via: 'path' })
  })
  it('never crosses to an archived or trashed owner, and prefers an open owner to an archived project at the path', () => {
    expect(ownerProjectForPath(fx.beside, [row('birdbite', fx.main, { isActive: false })])).toBeNull()
    expect(ownerProjectForPath(fx.beside, [row('birdbite', fx.main, { trashedAt: '2026-10-09' })])).toBeNull()
    expect(ownerProjectForPath(fx.beside, [row('birdbite', fx.main), row('card', fx.beside, { isActive: false })])).toMatchObject({ project: { id: 'birdbite' }, via: 'worktree' })
  })
  it('an archived project still names a path nothing open owns (as before 383)', () => {
    expect(ownerProjectForPath(fx.other, [row('other', fx.other, { isActive: false })])).toMatchObject({ project: { id: 'other' }, via: 'path' })
  })
  it('another repository, a similar name and no path match nothing', () => {
    expect(ownerProjectForPath(fx.beside, [row('other', fx.other)])).toBeNull()
    expect(ownerProjectForPath(`${fx.main}-wt-not-a-repo`, [row('birdbite', fx.main)])).toBeNull()
    expect(ownerProjectForPath(null, [row('birdbite', fx.main)])).toBeNull()
  })
})

describe('spawnTargetFor: where a pane an agent asks for starts', () => {
  const projects = () => [row('birdbite', fx.main), row('other', fx.other)]
  const ownerOf = (p: string) => ownerProjectForPath(p, projects())
  const birdbite = () => projects()[0]
  it('a caller in a worktree of the project, no cwd given: the pane starts in the worktree', () => {
    expect(spawnTargetFor({ callerDir: join(fx.beside, 'src'), project: birdbite() }, ownerOf)).toMatchObject({ project: { id: 'birdbite' }, cwd: fx.beside })
  })
  it('a cwd in a worktree with no project named: the repository\'s project, that cwd', () => {
    expect(spawnTargetFor({ cwd: fx.beside, project: null }, ownerOf)).toMatchObject({ project: { id: 'birdbite' }, cwd: fx.beside })
  })
  it('an explicit cwd always wins; another project is never given the caller\'s worktree', () => {
    expect(spawnTargetFor({ cwd: fx.main, callerDir: fx.beside, project: birdbite() }, ownerOf)).toMatchObject({ cwd: fx.main })
    expect(spawnTargetFor({ callerDir: fx.beside, project: projects()[1] }, ownerOf)).toMatchObject({ project: { id: 'other' }, cwd: fx.other })
  })
  it('unchanged otherwise: the project folder; a cwd in the project folder names no project; nothing gives nothing', () => {
    expect(spawnTargetFor({ callerDir: fx.main, project: birdbite() }, ownerOf)).toMatchObject({ cwd: fx.main })
    expect(spawnTargetFor({ cwd: fx.main, project: null }, ownerOf)).toEqual({ project: null, cwd: fx.main })
    expect(spawnTargetFor({ project: null }, ownerOf)).toEqual({ project: null, cwd: null })
  })
})

describe('planWorktreeMerges', () => {
  const founder = (): Row[] => [
    row('birdbite', fx.main),
    row('card', fx.beside, { name: 'BirdBite Morning Card (agent)', parentId: 'birdbite' }),
    row('other', fx.other),
    row('folder', null),
  ]
  it('the founder\'s case: the child project at a worktree of its parent\'s repository merges into the parent', () => {
    const plan = planWorktreeMerges(founder(), new Set())
    expect(plan).toHaveLength(1)
    expect(plan[0]).toMatchObject({ child: { id: 'card' }, parent: { id: 'birdbite' }, worktree: { name: 'morning-card' } })
  })
  it('a top-level project at a worktree merges too (git is the evidence, not the parent link)', () => {
    const rows = founder().map((r) => ({ ...r, parentId: null }))
    expect(planWorktreeMerges(rows, new Set()).map((p) => [p.child.id, p.parent.id])).toEqual([['card', 'birdbite']])
  })
  it('kept separate: never', () => {
    expect(planWorktreeMerges(founder(), new Set(['card']))).toEqual([])
  })
  it('left alone: no open owner, an archived or trashed child, a child with projects under it, a subfolder of a worktree', () => {
    expect(planWorktreeMerges([row('card', fx.beside), row('other', fx.other)], new Set())).toEqual([])
    expect(planWorktreeMerges([row('birdbite', fx.main, { isActive: false }), row('card', fx.beside)], new Set())).toEqual([])
    expect(planWorktreeMerges([row('birdbite', fx.main), row('card', fx.beside, { isActive: false })], new Set())).toEqual([])
    expect(planWorktreeMerges([row('birdbite', fx.main), row('card', fx.beside, { trashedAt: 'x' })], new Set())).toEqual([])
    expect(planWorktreeMerges([row('birdbite', fx.main), row('card', fx.beside), row('sub', null, { parentId: 'card' })], new Set())).toEqual([])
    expect(planWorktreeMerges([row('birdbite', fx.main), row('deep', join(fx.beside, 'src'))], new Set())).toEqual([])
  })
  it('the project of the main checkout is never moved, whatever its neighbours', () => {
    const plan = planWorktreeMerges([row('birdbite', fx.main), row('card', fx.beside), row('in', fx.nested)], new Set())
    expect(plan.map((p) => p.child.id).sort()).toEqual(['card', 'in'])
    expect(plan.every((p) => p.parent.id === 'birdbite')).toBe(true)
  })
})

/**
 * A tab store that DEFERS its writes, as the real one does: `tabs` is memory, `disk` is what a restart would load, and
 * only flushTabs() copies one to the other (and can be made to fail). crash() is the restart.
 */
function world() {
  type Tab = { project: string | null; group: string | null }
  const fresh = (): Array<[string, Tab]> => [
    ['t-lead', { project: 'card', group: 'Lead' }],
    ['t-plain', { project: 'card', group: null }],
    ['t-own', { project: 'birdbite', group: null }],
  ]
  let tabs = new Map<string, Tab>(fresh())
  let disk = new Map<string, Tab>(fresh())
  const active = new Map<string, boolean>([['birdbite', true], ['card', true]])
  const journal: { current: MergeJournal } = { current: emptyJournal() }
  const log: string[] = []
  const state = { flushOk: true, recordFails: false }
  const clone = (m: Map<string, Tab>) => new Map([...m].map(([k, v]) => [k, { ...v }]))
  const deps: MergeDeps = {
    tabsOf: (p) => [...tabs].filter(([, t]) => t.project === p).map(([id, t]) => ({ id, group: t.group })),
    projectOfTab: (id) => tabs.get(id)?.project,
    groupOfTab: (id) => tabs.has(id) ? tabs.get(id)!.group : undefined,
    moveTab: (id, p) => { log.push(`move ${id} → ${p}`); tabs.get(id)!.project = p },
    setTabGroup: (id, g) => { tabs.get(id)!.group = g },
    flushTabs: () => { if (!state.flushOk) return false; disk = clone(tabs); log.push('flush'); return true },
    setProjectActive: (p, a) => { log.push(`${a ? 'open' : 'archive'} ${p}`); active.set(p, a) },
    record: (e) => { if (state.recordFails) throw new Error('journal not writable'); log.push(`record ${e.phase}`); journal.current = withRecord(journal.current, e) },
    now: () => new Date('2026-10-09T12:00:00Z'),
  }
  const item = { child: row('card', fx.beside, { name: 'BirdBite Morning Card (agent)', parentId: 'birdbite' }), parent: row('birdbite', fx.main, { name: 'BirdBite' }), worktree: linkedWorktreeOf(fx.beside)! }
  return {
    get tabs() { return tabs }, get disk() { return disk }, active, journal, log, deps, item, state,
    crash: () => { tabs = clone(disk) },
  }
}
const START = { 't-lead': { project: 'card', group: 'Lead' }, 't-plain': { project: 'card', group: null }, 't-own': { project: 'birdbite', group: null } }
const MERGED = { 't-lead': { project: 'birdbite', group: 'Lead' }, 't-plain': { project: 'birdbite', group: 'BirdBite Morning Card (agent)' }, 't-own': { project: 'birdbite', group: null } }

describe('applyWorktreeMerge / undoWorktreeMerge', () => {
  it('order: record "merging", move, flush, archive, record "merged"; ungrouped tabs take the project\'s name', () => {
    const w = world()
    const entry = applyWorktreeMerge(w.item, w.deps)
    expect(w.log).toEqual(['record merging', 'move t-lead → birdbite', 'move t-plain → birdbite', 'flush', 'archive card', 'record merged'])
    expect(Object.fromEntries(w.tabs)).toEqual(MERGED)
    expect(Object.fromEntries(w.disk)).toEqual(MERGED)
    expect(w.active.get('card')).toBe(false)
    expect(entry).toMatchObject({ childId: 'card', childName: 'BirdBite Morning Card (agent)', parentId: 'birdbite', parentName: 'BirdBite', worktree: 'morning-card', path: fx.beside, at: '2026-10-09T12:00:00.000Z', phase: 'merged' })
    expect(entry.tabs).toEqual([{ id: 't-lead', group: 'Lead' }, { id: 't-plain', group: null, groupSet: 'BirdBite Morning Card (agent)' }])
    expect(liveRecord(w.journal.current, 'card')).toEqual(entry)
  })

  it('undo: record "undoing" (and kept separate, in that same write), reopen, move back, flush, record "undone"', () => {
    const w = world()
    const entry = applyWorktreeMerge(w.item, w.deps)
    w.log.length = 0
    const r = undoWorktreeMerge(entry, w.deps)
    expect(r.restored).toBe(2)
    expect(w.log).toEqual(['record undoing', 'open card', 'move t-lead → card', 'move t-plain → card', 'flush', 'record undone'])
    expect(Object.fromEntries(w.disk)).toEqual(START)
    expect(w.active.get('card')).toBe(true)
    expect(r.record).toMatchObject({ phase: 'undone', undoneAt: '2026-10-09T12:00:00.000Z' })
    expect(w.journal.current.keepSeparate).toEqual(['card'])
    expect(liveRecord(w.journal.current, 'card')).toBeNull()
  })

  it('undo leaves what the human changed since: a tab moved elsewhere, a tab regrouped, a tab closed', () => {
    const w = world()
    w.tabs.set('t-gone', { project: 'card', group: null })
    const entry = applyWorktreeMerge(w.item, w.deps)
    w.tabs.get('t-lead')!.project = 'elsewhere'
    w.tabs.get('t-plain')!.group = 'Frontend'
    w.tabs.delete('t-gone')
    expect(undoWorktreeMerge(entry, w.deps).restored).toBe(1)
    expect(w.tabs.get('t-lead')).toEqual({ project: 'elsewhere', group: 'Lead' })
    expect(w.tabs.get('t-plain')).toEqual({ project: 'card', group: 'Frontend' })
  })

  it('a merge whose first record cannot be written moves nothing', () => {
    const w = world()
    w.state.recordFails = true
    expect(() => applyWorktreeMerge(w.item, w.deps)).toThrow('journal not writable')
    expect(Object.fromEntries(w.tabs)).toEqual(START)
    expect(w.active.get('card')).toBe(true)
  })

  it('tab writes that are not confirmed: the project is NOT archived and the record stays "merging"', () => {
    const w = world()
    w.state.flushOk = false
    expect(() => applyWorktreeMerge(w.item, w.deps)).toThrow(MergeNotDurable)
    expect(w.active.get('card')).toBe(true)
    expect(liveRecord(w.journal.current, 'card')).toMatchObject({ phase: 'merging' })
    expect(w.log).not.toContain('archive card')
  })
})

// Review P1: a crash at ANY point of a merge or an undo leaves a record that the next start finishes.
describe('recoverWorktreeMerges: every crash point', () => {
  const recover = (w: ReturnType<typeof world>) => recoverWorktreeMerges(w.journal.current, w.deps)

  it('crash after "merging" was recorded, before the tabs were written: the merge is finished at start', () => {
    const w = world()
    w.state.flushOk = false
    expect(() => applyWorktreeMerge(w.item, w.deps)).toThrow(MergeNotDurable)
    w.crash()
    expect(Object.fromEntries(w.tabs)).toEqual(START)
    w.state.flushOk = true
    expect(recover(w).map((m) => m.phase)).toEqual(['merged'])
    expect(Object.fromEntries(w.disk)).toEqual(MERGED)
    expect(w.active.get('card')).toBe(false)
    expect(recover(w)).toEqual([])
  })

  it('crash with the tabs written and the project archived, before "merged" was recorded: finished, nothing moves twice', () => {
    const w = world()
    let records = 0
    const failing: MergeDeps = { ...w.deps, record: (e) => { if (++records === 2) throw new Error('power cut'); w.deps.record(e) } }
    expect(() => applyWorktreeMerge(w.item, failing)).toThrow('power cut')
    w.crash()
    expect(Object.fromEntries(w.tabs)).toEqual(MERGED)
    w.log.length = 0
    expect(recover(w).map((m) => m.phase)).toEqual(['merged'])
    expect(w.log.filter((l) => l.startsWith('move'))).toEqual([])
    expect(liveRecord(w.journal.current, 'card')).toMatchObject({ phase: 'merged' })
  })

  it('crash with only SOME tabs on disk in the owner: the rest follow at start', () => {
    const w = world()
    w.state.flushOk = false
    expect(() => applyWorktreeMerge(w.item, w.deps)).toThrow(MergeNotDurable)
    w.crash()
    w.tabs.get('t-lead')!.project = 'birdbite'
    w.state.flushOk = true
    recover(w)
    expect(Object.fromEntries(w.disk)).toEqual(MERGED)
  })

  it('crash after "undoing" was recorded, before the tabs were back on disk: the undo is finished at start, not refused', () => {
    const w = world()
    const entry = applyWorktreeMerge(w.item, w.deps)
    w.state.flushOk = false
    expect(() => undoWorktreeMerge(entry, w.deps)).toThrow(MergeNotDurable)
    w.crash()
    expect(Object.fromEntries(w.tabs)).toEqual(MERGED)
    expect(liveRecord(w.journal.current, 'card')).toMatchObject({ phase: 'undoing' })
    expect(w.journal.current.keepSeparate).toEqual(['card'])
    w.state.flushOk = true
    expect(recover(w).map((m) => m.phase)).toEqual(['undone'])
    expect(Object.fromEntries(w.disk)).toEqual(START)
    expect(w.active.get('card')).toBe(true)
  })

  it('a step that still cannot be written stays recorded for the next start; records at rest are untouched', () => {
    const w = world()
    w.state.flushOk = false
    expect(() => applyWorktreeMerge(w.item, w.deps)).toThrow(MergeNotDurable)
    w.crash()
    const errors: string[] = []
    expect(recoverWorktreeMerges(w.journal.current, w.deps, (e) => errors.push(e.childId))).toEqual([])
    expect(errors).toEqual(['card'])
    expect(liveRecord(w.journal.current, 'card')).toMatchObject({ phase: 'merging' })
    w.state.flushOk = true
    recover(w)
    w.log.length = 0
    expect(recover(w)).toEqual([])
    expect(w.log).toEqual([])
  })
})

describe('the journal', () => {
  const entry = (childId: string, phase: MergeRecord['phase'] = 'merged'): MergeRecord => ({ childId, childName: childId, parentId: 'p', parentName: 'P', worktree: 'w', path: '/w', at: 'now', tabs: [], phase })
  let dir: string
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'hw383-j-')) })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('round-trips through the file; a missing file is empty; no temp file is left', () => {
    const file = join(dir, 'a', 'worktree-merges.json')
    expect(loadMergeJournal(file)).toEqual(emptyJournal())
    const j = withOffered(withKeptSeparate(withRecord(emptyJournal(), entry('c1')), 'k1'), ['o1'])
    saveMergeJournal(file, j)
    expect(loadMergeJournal(file)).toEqual(j)
    expect(existsSync(`${file}.tmp`)).toBe(false)
    expect(JSON.parse(readFileSync(file, 'utf8')).version).toBe(1)
  })
  it('a write that cannot be made throws and leaves the old journal whole', () => {
    const file = join(dir, 'b', 'worktree-merges.json')
    saveMergeJournal(file, withKeptSeparate(emptyJournal(), 'k1'))
    mkdirSync(`${file}.tmp`)
    expect(() => saveMergeJournal(file, withKeptSeparate(emptyJournal(), 'k2'))).toThrow()
    rmSync(`${file}.tmp`, { recursive: true })
    expect(loadMergeJournal(file).keepSeparate).toEqual(['k1'])
  })
  it('an unreadable journal throws (the caller then does nothing), it is never read as empty', () => {
    const file = join(dir, 'bad.json')
    writeFileSync(file, '{ "version": 1, "merges": [')
    expect(() => loadMergeJournal(file)).toThrow()
    writeFileSync(file, JSON.stringify({ version: 2, merges: [], keepSeparate: [] }))
    expect(() => loadMergeJournal(file)).toThrow('unknown shape')
  })
  it('a journal written before phases existed reads as complete records', () => {
    const file = join(dir, 'r1.json')
    const { phase: _p, ...old } = entry('c1')
    writeFileSync(file, JSON.stringify({ version: 1, merges: [old, { ...old, childId: 'c2', undoneAt: 'then' }], keepSeparate: ['c2'] }))
    const j = loadMergeJournal(file)
    expect(j.merges.map((m) => m.phase)).toEqual(['merged', 'undone'])
    expect(j.offered).toEqual([])
  })
  it('one open record per project; "undoing" keeps it separate in the same step; a later merge is a new record', () => {
    let j = withRecord(emptyJournal(), entry('c1', 'merging'))
    j = withRecord(j, entry('c1', 'merged'))
    expect(j.merges).toHaveLength(1)
    j = withRecord(j, entry('c1', 'undoing'))
    expect(j.keepSeparate).toEqual(['c1'])
    j = withRecord(j, entry('c1', 'undone'))
    expect(j.merges).toHaveLength(1)
    expect(liveRecord(j, 'c1')).toBeNull()
    expect(planWorktreeMerges([row('birdbite', fx.main), row('c1', fx.beside)], new Set(j.keepSeparate))).toEqual([])
    j = withRecord(j, entry('c1', 'merging'))
    expect(j.merges).toHaveLength(2)
    expect(liveRecord(j, 'c1')).toMatchObject({ phase: 'merging' })
    expect(withOffered(withOffered(j, ['a', 'b']), ['b', 'c']).offered).toEqual(['a', 'b', 'c'])
  })
})
