import { EventEmitter } from 'events'
import { leftLeadTree } from './left-lead'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import ts from 'typescript'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFixture, row, type Fixture, type Row } from './worktree-project.383.testutil'

/**
 * 383 r2, the wiring. The tab store here is the REAL one's own method bodies (moveTabToDomain, setTabGroup, persist,
 * flushDirty, flushPendingSync, flushConfirmed), cut out of tab-store.ts and run over a fixture database, so its
 * DEFERRED writes are real: `h.disk` is what a restart would load, `reload()` is the restart. (The reviewer's r1
 * probes showed that a small in-memory store hides exactly the crash windows that matter.) The journal is a real file,
 * the repository has a real linked worktree, the toast listener is the real module.
 */

const h = vi.hoisted(() => ({
  userData: '',
  rows: [] as Array<Record<string, any>>,
  disk: new Map<string, any>(),
  store: null as any,
  diskFails: false,
  toasts: [] as Array<Record<string, any>>,
  actions: new Map<string, (action: string, toastId: string) => unknown>(),
  sent: [] as string[],
}))

function db(): any {
  const tx = {
    delete: () => ({ where: (id: string) => ({ run: () => { h.disk.delete(id) } }) }),
    insert: () => ({ values: (v: any) => ({ run: () => { h.disk.set(v.id, structuredClone({ id: v.id, domainId: v.domainId, tree: v.tree, position: v.position, group: v.meta?.group })) } }) }),
  }
  return {
    select: () => ({ from: () => ({ all: () => h.rows, where: (id: string) => ({ get: () => h.rows.find((r) => r.id === id) }) }) }),
    update: () => ({ set: (patch: Record<string, unknown>) => ({ where: (id: string) => ({ run: () => { Object.assign(h.rows.find((r) => r.id === id) ?? {}, patch) } }) }) }),
    transaction: (fn: (t: typeof tx) => void) => { if (h.diskFails) throw new Error('SQLITE_FULL'); fn(tx) },
  }
}

vi.mock('electron', () => ({
  app: { getPath: () => h.userData },
  BrowserWindow: { getAllWindows: () => [{ webContents: { send: (ch: string) => h.sent.push(ch) } }] },
}))
vi.mock('drizzle-orm', () => ({ eq: (_col: unknown, v: unknown) => v }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, debug: () => {}, error: () => {} }) }))
vi.mock('./database', () => ({ domains: { id: 'id' }, getDb: () => db() }))
vi.mock('./tab-store', () => ({ tabStore: new Proxy({}, { get: (_t, k) => (typeof h.store[k] === 'function' ? h.store[k].bind(h.store) : h.store[k]) }) }))
vi.mock('./toast', () => ({ pushToast: (t: Record<string, unknown>) => { h.toasts.push(t) } }))
vi.mock('./toast-actions', () => ({ registerToastActionPrefix: (prefix: string, fn: (a: string, id: string) => unknown) => { h.actions.set(prefix, fn); return () => h.actions.delete(prefix) } }))

import { noteToastListener } from './toast-listener'
import {
  keepWorktreeProjectSeparate, mergeProjectIntoOwner, noteHumanReopenedProject, offerWorktreeMergesWhenListening, recoverWorktreeMergesAtStart,
  registerWorktreeMergeActions, undoProjectMerge, worktreeMergeInfo, WORKTREE_KEEP_ACTION, WORKTREE_MERGE_ACTION, WORKTREE_UNDO_ACTION,
} from './worktree-project-host'

let fx: Fixture
let Store: new () => any
beforeAll(() => {
  fx = makeFixture()
  const source = readFileSync('src/main/services/tab-store.ts', 'utf8')
  const ast = ts.createSourceFile('store.ts', source, ts.ScriptTarget.Latest, true)
  const cls = ast.statements.find((n) => ts.isClassDeclaration(n) && n.name?.text === 'TabStore') as ts.ClassDeclaration
  const methods = ['moveTabToDomain', 'setTabGroup', 'persist', 'flushDirty', 'flushPendingSync', 'flushConfirmed'].map((name) => {
    const m = cls.members.find((x) => x.name?.getText(ast) === name)
    if (!m) throw new Error(`tab-store.ts has no ${name}`)
    return m.getText(ast)
  }).join('\n')
  const code = `class Store { cache = new Map(); byDomain = new Map(); activeByDomain = new Map(); dirtyTabs = new Map(); flushTimer = null; FLUSH_DELAY_MS = 50;
    rememberPaneConversations() {} setActiveByDomain(k, v) { this.activeByDomain.set(k, v) } setActiveTab(d, id) { this.activeByDomain.set(d, id) }
    getTabDomainId(id) { return this.cache.get(id)?.domainId }
    snapshot() { return { tabs: Object.fromEntries(this.cache), tabsByDomain: Object.fromEntries(this.byDomain), activeTabByDomain: Object.fromEntries(this.activeByDomain) } }
    ${methods} }
    return Store`
  const js = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  // The same technique as component-for-human.222: the repo's own source, run against fixture ports.
  // 674 r2: setTabGroup names one more helper, the real `leftLeadTree` (stamps a helper moved out of Lead).
  Store = new Function('getDb', 'terminalTabs', 'eq', 'keyFor', 'broadcastTabChange', 'logger', 'leftLeadTree', js)(db, { id: 'id' }, (_c: unknown, id: string) => id, (id: string | null) => id ?? '__global__', () => {}, { error() {} }, leftLeadTree)
})
afterAll(() => fx.cleanup())

/** A restart: memory is gone, the store is rebuilt from what is on disk. */
function reload(): void {
  if (h.store?.flushTimer) clearTimeout(h.store.flushTimer)
  h.store = new Store()
  for (const [id, t] of h.disk) {
    h.store.cache.set(id, structuredClone(t))
    h.store.byDomain.set(t.domainId, [...(h.store.byDomain.get(t.domainId) ?? []), id])
  }
  h.store.activeByDomain.set('birdbite', 't-own')
}
const where = (from: 'memory' | 'disk') => Object.fromEntries(['t-card-lead', 't-card', 't-own', 't-other'].map((id) => {
  const t = from === 'disk' ? h.disk.get(id) : h.store.cache.get(id)
  return [id, `${t.domainId}${t.group ? ` [${t.group}]` : ''}`]
}))
const START = { 't-card-lead': 'card [Lead]', 't-card': 'card', 't-own': 'birdbite', 't-other': 'other' }
const MERGED = { 't-card-lead': 'birdbite [Lead]', 't-card': 'birdbite [BirdBite Morning Card (agent)]', 't-own': 'birdbite', 't-other': 'other' }
const journalFile = () => join(h.userData, 'worktree-merges.json')
const journal = () => JSON.parse(readFileSync(journalFile(), 'utf8'))
const isOpen = (id: string) => (h.rows.find((r) => r.id === id) as unknown as Row).isActive
const page = () => Object.assign(new EventEmitter(), { isDestroyed: () => false }) as any
let pages: any[] = []

beforeEach(() => {
  vi.useFakeTimers()
  h.userData = mkdtempSync(join(tmpdir(), 'hw383-ud-'))
  h.rows = [
    row('birdbite', fx.main, { name: 'BirdBite' }),
    row('card', fx.beside, { name: 'BirdBite Morning Card (agent)', parentId: 'birdbite' }),
    row('other', fx.other, { name: 'Other' }),
  ]
  h.disk = new Map([
    ['t-own', { id: 't-own', domainId: 'birdbite', tree: { id: 'pane-own', sessionId: 'pty-own' } }],
    ['t-card-lead', { id: 't-card-lead', domainId: 'card', tree: { id: 'pane-lead', sessionId: 'pty-lead' }, group: 'Lead' }],
    ['t-card', { id: 't-card', domainId: 'card', tree: { id: 'pane-card', sessionId: 'pty-card' } }],
    ['t-other', { id: 't-other', domainId: 'other', tree: { id: 'pane-other', sessionId: 'pty-other' } }],
  ])
  h.diskFails = false
  h.toasts = []; h.sent = []; h.actions.clear(); pages = []
  reload()
})
afterEach(() => {
  if (h.store?.flushTimer) clearTimeout(h.store.flushTimer)
  // The listener module keeps what waits for a page across tests (one process, one start, in the app): drain it.
  const drain = page(); noteToastListener(drain, true); noteToastListener(drain, false)
  for (const p of pages) noteToastListener(p, false)
  vi.useRealTimers()
  rmSync(h.userData, { recursive: true, force: true })
})

describe('383 r2: nothing merges by itself', () => {
  it('a start with a project that is a worktree of another project moves nothing and archives nothing (no record is not consent)', () => {
    expect(recoverWorktreeMergesAtStart()).toEqual([])
    expect(where('memory')).toEqual(START)
    expect(isOpen('card')).toBe(true)
    expect(existsSync(journalFile())).toBe(false)
  })
  it('whatever its name, parent link or age: the start never plans a merge', () => {
    h.rows[1] = row('card', fx.beside, { name: 'My deliberate release workspace' })
    expect(recoverWorktreeMergesAtStart()).toEqual([])
    expect(isOpen('card')).toBe(true)
  })
  it('an unreadable journal: nothing moves and nothing throws; the offer is skipped too', () => {
    writeFileSync(journalFile(), '{ broken')
    expect(recoverWorktreeMergesAtStart()).toEqual([])
    offerWorktreeMergesWhenListening()
    const p = page(); pages.push(p); noteToastListener(p, true)
    expect(h.toasts).toEqual([])
    expect(readFileSync(journalFile(), 'utf8')).toBe('{ broken')
  })
})

describe('383 r2: the offer', () => {
  it('waits for a page that LISTENS: loaded is not subscribed; then one notice, recorded as offered, never repeated', () => {
    const p = page(); pages.push(p)
    offerWorktreeMergesWhenListening()
    p.emit('did-finish-load')
    expect(h.toasts).toEqual([])
    expect(existsSync(journalFile())).toBe(false)
    noteToastListener(p, true)
    expect(h.toasts).toHaveLength(1)
    expect(h.toasts[0]).toMatchObject({
      severity: 'info', ttlMs: 120_000, nativeFallback: false,
      title: 'BirdBite Morning Card (agent) is a worktree of BirdBite',
      source: { domainId: 'card' },
      actions: [{ label: 'Move into BirdBite', action: `${WORKTREE_MERGE_ACTION}card`, accent: true }, { label: 'Keep separate', action: `${WORKTREE_KEEP_ACTION}card` }],
    })
    expect(h.toasts[0].detail).toContain('morning-card')
    expect(journal().offered).toEqual(['card'])
    offerWorktreeMergesWhenListening()
    expect(h.toasts).toHaveLength(1)
    expect(where('memory')).toEqual(START)
  })
  it('a page already listening gets it at once; a reload before it listened loses nothing', () => {
    const p = page(); pages.push(p)
    noteToastListener(p, true)
    p.emit('did-start-navigation', {}, 'app://x', false, true)
    offerWorktreeMergesWhenListening()
    expect(h.toasts).toEqual([])
    noteToastListener(p, true)
    expect(h.toasts).toHaveLength(1)
  })
  it('a start whose window never listened records nothing as offered, so the next start offers', () => {
    offerWorktreeMergesWhenListening()
    expect(h.toasts).toEqual([])
    expect(existsSync(journalFile())).toBe(false)
  })
  it('not offered: a project kept separate', () => {
    expect(keepWorktreeProjectSeparate('card')).toBe(true)
    const p = page(); pages.push(p); noteToastListener(p, true)
    offerWorktreeMergesWhenListening()
    expect(h.toasts).toEqual([])
  })
  it('the attention policy shows the offer at once (the app\'s own message), it is not filed on the board', async () => {
    // A notice with no agent behind it and no timer is "routine progress": channel board, recorded and never shown.
    const { classifyToast } = await import('./attention-policy-host')
    const p = page(); pages.push(p); noteToastListener(p, true)
    offerWorktreeMergesWhenListening()
    expect(classifyToast(h.toasts[0] as never)).toMatchObject({ class: 'routine', local: true })
    expect(classifyToast({ ...h.toasts[0], ttlMs: 0 } as never).local).toBe(false)
  })
  it('"Keep separate" is written, and says so when it cannot be', async () => {
    registerWorktreeMergeActions()
    await h.actions.get(WORKTREE_KEEP_ACTION)!(`${WORKTREE_KEEP_ACTION}card`, 't1')
    expect(journal().keepSeparate).toEqual(['card'])
    expect(h.toasts).toEqual([])
    mkdirSync(`${journalFile()}.tmp`)
    await h.actions.get(WORKTREE_KEEP_ACTION)!(`${WORKTREE_KEEP_ACTION}other`, 't2')
    expect(h.toasts).toHaveLength(1)
    expect(h.toasts[0]).toMatchObject({ severity: 'warn', title: 'Could not save "Keep separate"' })
  })
})

describe('383 r2: the move, on the human\'s click', () => {
  it('"Move into BirdBite": tabs and groups move and are ON DISK before the project is archived; the owner keeps its active tab; panes keep their ids', async () => {
    registerWorktreeMergeActions()
    const trees = () => [...h.disk.values()].map((t) => JSON.stringify(t.tree)).sort()
    const before = trees()
    await h.actions.get(WORKTREE_MERGE_ACTION)!(`${WORKTREE_MERGE_ACTION}card`, 't1')
    expect(where('disk')).toEqual(MERGED)
    expect(trees()).toEqual(before)
    expect(isOpen('card')).toBe(false)
    expect(h.store.snapshot().activeTabByDomain.birdbite).toBe('t-own')
    expect(journal().merges).toMatchObject([{ childId: 'card', parentId: 'birdbite', phase: 'merged', path: fx.beside, tabs: [{ id: 't-card-lead', group: 'Lead' }, { id: 't-card', group: null, groupSet: 'BirdBite Morning Card (agent)' }] }])
    expect(h.sent).toContain('domains:updated')
    expect(h.toasts[0]).toMatchObject({ title: 'Moved into BirdBite', actions: [{ label: 'Undo', action: `${WORKTREE_UNDO_ACTION}card` }] })
    await h.actions.get(WORKTREE_UNDO_ACTION)!(`${WORKTREE_UNDO_ACTION}card`, 't2')
    expect(where('disk')).toEqual(START)
    expect(trees()).toEqual(before)
    expect(isOpen('card')).toBe(true)
    expect(journal().keepSeparate).toEqual(['card'])
  })
  it('the project menu: what it could move into, also when kept separate; nothing for an ordinary project', () => {
    expect(worktreeMergeInfo('card')).toEqual({ canMerge: { ownerId: 'birdbite', ownerName: 'BirdBite', worktree: 'morning-card' }, merged: null })
    keepWorktreeProjectSeparate('card')
    expect(worktreeMergeInfo('card').canMerge).toMatchObject({ ownerId: 'birdbite' })
    expect(worktreeMergeInfo('other')).toEqual({ canMerge: null, merged: null })
    expect(worktreeMergeInfo('birdbite')).toEqual({ canMerge: null, merged: null })
    expect(mergeProjectIntoOwner('card')).toMatchObject({ ok: true, parentName: 'BirdBite', tabs: 2 })
    expect(worktreeMergeInfo('card')).toEqual({ canMerge: null, merged: { ownerId: 'birdbite', ownerName: 'BirdBite' } })
    expect(journal().keepSeparate).toEqual([])
  })
  it('refused, and said: not a worktree; never merged; already undone', () => {
    expect(mergeProjectIntoOwner('other')).toMatchObject({ ok: false })
    expect(undoProjectMerge('card')).toEqual({ ok: false, error: 'this project was not merged into another project' })
    mergeProjectIntoOwner('card')
    expect(undoProjectMerge('card')).toMatchObject({ ok: true, tabs: 2 })
    expect(undoProjectMerge('card')).toMatchObject({ ok: false })
    expect(where('disk')).toEqual(START)
  })
  it('reopening a merged project from the archive is the undo; reopening any other project touches nothing', () => {
    mergeProjectIntoOwner('card')
    h.rows[1].isActive = true
    noteHumanReopenedProject('card')
    expect(where('disk')).toEqual(START)
    expect(journal().keepSeparate).toEqual(['card'])
    const before = readFileSync(journalFile(), 'utf8')
    noteHumanReopenedProject('other'); noteHumanReopenedProject('card')
    expect(readFileSync(journalFile(), 'utf8')).toBe(before)
  })
})

// Review P1 (2): the journal order against the REAL store's deferred writes.
describe('383 r2: a crash during a merge or an undo', () => {
  it('the tab writes fail: the move is refused, the project stays open, and the next start finishes it', () => {
    h.diskFails = true
    const r = mergeProjectIntoOwner('card')
    expect(r.ok).toBe(false)
    expect(isOpen('card'), 'never archived over tabs that are not on disk').toBe(true)
    expect(where('disk')).toEqual(START)
    expect(journal().merges).toMatchObject([{ childId: 'card', phase: 'merging' }])
    h.diskFails = false
    reload()
    expect(where('memory')).toEqual(START)
    expect(recoverWorktreeMergesAtStart()).toMatchObject([{ childId: 'card', phase: 'merged' }])
    expect(where('disk')).toEqual(MERGED)
    expect(isOpen('card')).toBe(false)
    expect(h.store.snapshot().activeTabByDomain.birdbite).toBe('t-own')
    expect(recoverWorktreeMergesAtStart()).toEqual([])
  })
  it('crash right after the project was archived and before "merged" was recorded: the next start completes the record, moving nothing twice', () => {
    expect(mergeProjectIntoOwner('card').ok).toBe(true)
    const j = journal(); j.merges[0].phase = 'merging'
    writeFileSync(journalFile(), JSON.stringify(j))
    reload()
    expect(recoverWorktreeMergesAtStart()).toMatchObject([{ phase: 'merged' }])
    expect(where('disk')).toEqual(MERGED)
    expect(new Set(h.store.snapshot().tabsByDomain.birdbite).size).toBe(3)
  })
  it('an archived project with a "merging" record and its tabs still in it on disk (r1\'s crash window) is finished at start', () => {
    h.rows[1].isActive = false
    writeFileSync(journalFile(), JSON.stringify({ version: 1, keepSeparate: [], offered: [], merges: [{ childId: 'card', childName: 'BirdBite Morning Card (agent)', parentId: 'birdbite', parentName: 'BirdBite', worktree: 'morning-card', path: fx.beside, at: 'then', phase: 'merging', tabs: [{ id: 't-card-lead', group: 'Lead' }, { id: 't-card', group: null, groupSet: 'BirdBite Morning Card (agent)' }] }] }))
    expect(recoverWorktreeMergesAtStart()).toHaveLength(1)
    expect(where('disk')).toEqual(MERGED)
  })
  it('undo whose tab writes fail: not consumed. The project is separate again at the next start, tabs back', () => {
    expect(mergeProjectIntoOwner('card').ok).toBe(true)
    h.diskFails = true
    expect(undoProjectMerge('card').ok).toBe(false)
    expect(where('disk')).toEqual(MERGED)
    expect(journal().merges[0].phase).toBe('undoing')
    expect(journal().keepSeparate).toEqual(['card'])
    h.diskFails = false
    reload()
    expect(recoverWorktreeMergesAtStart()).toMatchObject([{ childId: 'card', phase: 'undone' }])
    expect(where('disk')).toEqual(START)
    expect(isOpen('card')).toBe(true)
  })
  // r3 (review P1): a failed merge leaves the project open, and it can gain tabs before the next start. Recovery moves
  // what is in the project NOW, never only what the record listed, and never archives over a tab.
  it('r3: a tab opened in the project after a failed merge moves with it at the next start, is in the record, and comes back on undo', () => {
    h.diskFails = true
    expect(mergeProjectIntoOwner('card').ok).toBe(false)
    h.diskFails = false
    h.disk.set('t-new', { id: 't-new', domainId: 'card', tree: { id: 'pane-new', sessionId: 'pty-new' } })
    reload()
    expect(recoverWorktreeMergesAtStart()).toMatchObject([{ childId: 'card', phase: 'merged' }])
    expect(where('disk')).toEqual(MERGED)
    expect(h.disk.get('t-new')).toMatchObject({ domainId: 'birdbite', group: 'BirdBite Morning Card (agent)', tree: { id: 'pane-new', sessionId: 'pty-new' } })
    expect(h.store.snapshot().tabsByDomain.card ?? []).toEqual([])
    expect(isOpen('card')).toBe(false)
    expect(journal().merges[0].tabs.map((t: { id: string }) => t.id).sort()).toEqual(['t-card', 't-card-lead', 't-new'])
    expect(undoProjectMerge('card')).toMatchObject({ ok: true, tabs: 3 })
    expect(where('disk')).toEqual(START)
    expect(h.disk.get('t-new').domainId).toBe('card')
    expect(h.disk.get('t-new').group ?? null).toBeNull()
    expect(isOpen('card')).toBe(true)
  })
  it('r3: a tab MOVED into the project after a failed merge (the real store move) is not left in an archived project', () => {
    h.diskFails = true
    expect(mergeProjectIntoOwner('card').ok).toBe(false)
    h.diskFails = false
    reload()
    h.store.moveTabToDomain('t-other', 'card')
    expect(h.store.flushConfirmed()).toBe(true)
    expect(h.disk.get('t-other').domainId).toBe('card')
    reload()
    expect(recoverWorktreeMergesAtStart()).toHaveLength(1)
    expect(isOpen('card')).toBe(false)
    expect(h.disk.get('t-other')).toMatchObject({ domainId: 'birdbite', tree: { id: 'pane-other', sessionId: 'pty-other' } })
    expect([...h.disk.values()].filter((t) => t.domainId === 'card')).toEqual([])
    expect(journal().merges[0].tabs).toHaveLength(3)
  })
  it('r3: the late tab cannot be added to the record: it does not move, and the project stays open with it', () => {
    h.diskFails = true
    expect(mergeProjectIntoOwner('card').ok).toBe(false)
    h.diskFails = false
    h.disk.set('t-new', { id: 't-new', domainId: 'card', tree: { id: 'pane-new', sessionId: 'pty-new' } })
    reload()
    mkdirSync(`${journalFile()}.tmp`)
    expect(recoverWorktreeMergesAtStart()).toEqual([])
    expect(h.disk.get('t-new').domainId).toBe('card')
    expect(h.store.getTabDomainId('t-new')).toBe('card')
    expect(isOpen('card')).toBe(true)
    expect(journal().merges[0].phase).toBe('merging')
    rmSync(`${journalFile()}.tmp`, { recursive: true })
    reload()
    expect(recoverWorktreeMergesAtStart()).toMatchObject([{ phase: 'merged' }])
    expect(h.disk.get('t-new').domainId).toBe('birdbite')
  })
  it('the journal cannot be written: nothing moves at all', () => {
    mkdirSync(`${journalFile()}.tmp`)
    expect(mergeProjectIntoOwner('card').ok).toBe(false)
    expect(where('memory')).toEqual(START)
    expect(isOpen('card')).toBe(true)
  })
})

describe('383 r2: kept separate', () => {
  it('answers whether the choice is on disk', () => {
    expect(keepWorktreeProjectSeparate('card')).toBe(true)
    expect(keepWorktreeProjectSeparate('card')).toBe(true)
    expect(journal().keepSeparate).toEqual(['card'])
    mkdirSync(`${journalFile()}.tmp`)
    expect(keepWorktreeProjectSeparate('other')).toBe(false)
    rmSync(`${journalFile()}.tmp`, { recursive: true })
    expect(journal().keepSeparate).toEqual(['card'])
  })
  it('a choice that could not be written costs an offer, never a move: the next start still moves nothing', () => {
    mkdirSync(`${journalFile()}.tmp`)
    expect(keepWorktreeProjectSeparate('card')).toBe(false)
    rmSync(`${journalFile()}.tmp`, { recursive: true })
    expect(recoverWorktreeMergesAtStart()).toEqual([])
    expect(where('memory')).toEqual(START)
    expect(isOpen('card')).toBe(true)
  })
})
