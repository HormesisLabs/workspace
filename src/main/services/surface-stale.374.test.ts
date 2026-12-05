import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { __setSurfaceStorePathsForTest, listSurfaces, publishSurface, upsertJudgeSurface } from './surface-store'
import type { ArtifactScope } from './artifact-snapshot'
import { BUILTIN_VIEWERS, primarySurface, SURFACE_MOVED_ON_MS, surfaceShelf, totalByPane, unseenByPane, type Surface, type ViewerDef } from '../../shared/surfaces'
import type { AgentProvenance } from '../../shared/judge'

/**
 * Lane 374 (founder, 8 Oct): "we're displaying stale cards sometimes" — the PM agent's pop-out read "22 current ·
 * 1 older versions" and opened an old pinned page. `current` was simply "not superseded": a keyless republish never
 * superseded anything, decided judge cards stayed current, nothing ever aged out, and a pin outlived every newer
 * surface. The rule now: latest per lineage (keyless republish of the same page is a version), and what the agent
 * has moved on from folds into "Earlier" and leaves the count.
 */

const prov = (over: Partial<AgentProvenance> = {}): AgentProvenance => ({
  paneId: 'pane-pm', sessionId: 's1', tabId: 't-pm', agentName: 'PM Roboshop Claude', provider: 'claude', group: null, projectId: 'roboshop', projectName: 'Roboshop',
  runId: null, nodeId: null, cwd: '/w', git: null, ...over,
})
const V = (id: string): ViewerDef => BUILTIN_VIEWERS.find(v => v.id === id)!
const at = (h: number) => new Date(Date.parse('2026-10-01T00:00:00.000Z') + h * 3600_000).toISOString()

describe('374: same page republished without a key is a new version, not another current surface', () => {
  let dir: string, repo: string, userData: string, scope: ArtifactScope
  const ud = () => userData
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hw-374s-'))
    repo = join(dir, 'repo'); userData = join(dir, 'ud')
    mkdirSync(repo, { recursive: true }); mkdirSync(userData)
    writeFileSync(join(repo, 'batch.html'), '<p>r1</p>'); writeFileSync(join(repo, 'other.html'), '<p>o</p>')
    __setSurfaceStorePathsForTest(join(userData, 'surfaces.json'), join(userData, 'surfaces'))
    scope = { roots: [repo], home: join(dir, 'home'), userData }
  })
  afterEach(() => { __setSurfaceStorePathsForTest(null, null); rmSync(dir, { recursive: true, force: true }) })
  const pub = (title: string, file: string, h: number, over: Partial<AgentProvenance> = {}) =>
    publishSurface(ud, { viewer: V('document'), title, file: join(repo, file), pair: null, live: false, primary: false, key: null, supersedes: null, provenance: prov(over), scope, now: at(h) })

  it('same title → v2 supersedes v1', () => {
    const v1 = pub('Batch: before / after', 'batch.html', 0).surface
    const { surface: v2, superseded } = pub('Batch: before / after', 'batch.html', 1)
    expect(v2.version).toBe(2)
    expect(superseded.map(s => s.id)).toEqual([v1.id])
    expect(listSurfaces(ud, { paneId: 'pane-pm' }).map(s => s.id)).toEqual([v2.id])
  })
  it('same source file under a new title → a new version too', () => {
    pub('Batch r1', 'batch.html', 0)
    const { surface, superseded } = pub('Batch r2', 'batch.html', 1)
    expect(surface.version).toBe(2)
    expect(superseded.length).toBe(1)
  })
  it('a different page, or the same page from another agent, stays its own surface', () => {
    pub('Batch', 'batch.html', 0)
    expect(pub('Other', 'other.html', 1).superseded).toEqual([])
    expect(pub('Batch', 'batch.html', 2, { paneId: 'pane-2' }).superseded).toEqual([])
    expect(listSurfaces(ud, {}).length).toBe(3)
  })
})

const surf = (id: string, h: number, over: Partial<Surface> = {}): Surface => ({
  id, viewer: 'document', kind: 'document', title: id, key: id, version: 1, supersedes: null, supersededBy: null, primary: false, live: false,
  content: { data: { markdown: id } }, history: [], provenance: prov(), createdAt: at(h), updatedAt: at(h), seenAt: null, ...over,
})

describe('374: surfaceShelf — what "current" means on the card', () => {
  // The PM agent's shape: work over a week, a pinned page from day 1, a couple of decided judge cards.
  const week = [
    surf('day1-pinned', 0, { primary: true }),
    ...Array.from({ length: 16 }, (_, i) => surf(`old-${i}`, 10 + i * 6)),
    surf('judge-decided', 150, { viewer: 'judge', kind: 'interactive', content: { data: { cardId: 'c1', title: 't', state: 'approved' } } }),
    surf('judge-open', 165, { viewer: 'judge', kind: 'interactive', content: { data: { cardId: 'c2', title: 't', state: 'pending' } } }),
    surf('batch-v1', 160, { supersededBy: 'batch-v2' }),
    surf('batch-v2', 166),
    surf('status', 100, { live: true }),
    surf('today-a', 164),
  ]

  it('current = latest versions the agent has not moved on from; the rest fold into earlier / older', () => {
    const shelf = surfaceShelf(week)
    expect(shelf.current.map(s => s.id)).toEqual(['batch-v2', 'judge-open', 'today-a'])
    expect(shelf.older.map(s => s.id)).toEqual(['batch-v1'])
    expect(shelf.earlier.map(s => s.id)).not.toContain('judge-decided')
    expect(shelf.earlier.map(s => s.id)).toContain('day1-pinned')
    expect(shelf.current.length + shelf.earlier.length + shelf.older.length).toBe(week.length - 1)
  })

  it('the card count and unread dot count only current surfaces', () => {
    expect(totalByPane(week)).toEqual({ 'pane-pm': 3 })
    expect(unseenByPane(week)).toEqual({ 'pane-pm': 3 })
  })

  it('a pin the agent has moved on from no longer decides what the card opens; a current pin still does', () => {
    expect(primarySurface(week)?.id).toBe('batch-v2')
    const pinnedToday = week.map(s => (s.id === 'today-a' ? { ...s, primary: true } : s))
    expect(primarySurface(pinnedToday)?.id).toBe('today-a')
  })

  it('relative to the agent, not the clock: an agent that stopped publishing keeps its last work current', () => {
    const quiet = [surf('a', 0), surf('b', 1)]
    expect(surfaceShelf(quiet).current.map(s => s.id)).toEqual(['b', 'a'])
  })

  it('the boundary is the agent\'s newest minus SURFACE_MOVED_ON_MS, per agent', () => {
    const edge = SURFACE_MOVED_ON_MS / 3600_000
    const list = [surf('new', 100), surf('edge', 100 - edge), surf('past', 100 - edge - 0.01), surf('other-agent-old', 0, { provenance: prov({ paneId: 'pane-2' }) })]
    const shelf = surfaceShelf(list)
    expect(shelf.current.map(s => s.id)).toEqual(['new', 'edge', 'other-agent-old'])
    expect(shelf.earlier.map(s => s.id)).toEqual(['past'])
  })
})

describe('374: decided judge cards leave the current shelf through the store too', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hw-374j-'))
    __setSurfaceStorePathsForTest(join(dir, 'surfaces.json'), join(dir, 'surfaces'))
  })
  afterEach(() => { __setSurfaceStorePathsForTest(null, null); rmSync(dir, { recursive: true, force: true }) })
  it('pending is current; approved stays stored but leaves the shelves', () => {
    const ud = () => dir
    const card = { id: 'c1', title: 'Batch', question: 'Ship?', provenance: prov(), createdAt: at(0), state: 'pending', supersededBy: null }
    upsertJudgeSurface(ud, card, at(0))
    expect(totalByPane(listSurfaces(ud, {}))).toEqual({ 'pane-pm': 1 })
    upsertJudgeSurface(ud, { ...card, state: 'approved' }, at(1))
    expect(totalByPane(listSurfaces(ud, {}))).toEqual({})
    expect(listSurfaces(ud, {}).map(s => s.id)).toEqual(['judge-c1'])
    expect(surfaceShelf(listSurfaces(ud, {}))).toEqual({ current: [], earlier: [], older: [] })
  })
})
