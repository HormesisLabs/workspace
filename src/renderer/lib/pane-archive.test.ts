import { describe, expect, it } from 'vitest'
import {
  tabArchiveState,
  archivedPaneKey,
  excludeArchivedRows,
  formatArchivedAgo,
  archivedRowTitle,
  archiveReasonLabel,
  ARCHIVE_REASON_LABELS,
} from './pane-archive'
import type { LeafNode, SplitNode } from '../../shared/splitTree'
import type { AgentPaneRow } from '../stores/agentPaneStates'

/** The one predicate every surface asks "is this tab archived?". */

const AT = 1_000_000
const archived = { at: AT, reason: 'idle' as const }

function leaf(id: string, over: Partial<LeafNode> = {}): LeafNode {
  return { kind: 'leaf', id, sessionId: `s-${id}`, paneKind: 'claude', ...over } as LeafNode
}
function split(a: SplitNode, b: SplitNode): SplitNode {
  return { kind: 'branch', id: `b-${a.id}-${b.id}`, direction: 'down', a, b } as SplitNode
}

describe('tabArchiveState', () => {
  it('a single archived agent is fully archived', () => {
    const s = tabArchiveState(leaf('p1', { archived }))
    expect(s.fullyArchived).toBe(true)
    expect(s.allArchivableArchived).toBe(true)
    expect(s.archivedSessionIds).toEqual(new Set(['s-p1']))
  })

  it('a live agent is not archived', () => {
    const s = tabArchiveState(leaf('p1'))
    expect(s.fullyArchived).toBe(false)
    expect(s.anyArchived).toBe(false)
  })

  it('mixed agents are NOT fully archived — they keep the live dot', () => {
    const s = tabArchiveState(split(leaf('p1', { archived }), leaf('p2', { paneKind: 'codex' })))
    expect(s.fullyArchived).toBe(false)
    expect(s.anyArchived).toBe(true)
    expect(s.live.map((l) => l.id)).toEqual(['p2'])
  })

  it('an archived agent beside a live helper shell reads as archived; Archive still has the shell to do', () => {
    const s = tabArchiveState(split(leaf('p1', { archived }), leaf('p2', { paneKind: 'shell' })))
    expect(s.fullyArchived).toBe(true)
    expect(s.allArchivableArchived).toBe(false)
  })

  it('a shell-only tab is judged by its shells; a pane with no kind is a shell', () => {
    expect(tabArchiveState(leaf('p1', { paneKind: undefined, archived })).fullyArchived).toBe(true)
    expect(tabArchiveState(leaf('p1', { paneKind: 'shell' })).fullyArchived).toBe(false)
  })

  it('views and SSH are never archivable, so a view tab is never "archived"', () => {
    const s = tabArchiveState(split(leaf('v', { paneKind: 'view' }), leaf('x', { paneKind: 'ssh' })))
    expect(s.archivable).toEqual([])
    expect(s.fullyArchived).toBe(false)
  })

  it('reports an active keep-alive and ignores an expired one', () => {
    const k = { reason: 'demo', at: 0, by: 'human' as const }
    expect(tabArchiveState(leaf('p1', { keepAlive: k }), 10).keepAlive?.reason).toBe('demo')
    expect(tabArchiveState(leaf('p1', { keepAlive: { ...k, until: 5 } }), 10).keepAlive).toBeNull()
  })
})

describe('excludeArchivedRows', () => {
  const row = (tabId: string, paneId: string): AgentPaneRow =>
    ({ sessionId: `s-${paneId}`, tabId, paneId, projectId: null, projectName: null, title: paneId, state: 'idle' }) as AgentPaneRow

  it('drops rows whose leaf is archived and returns the same array when none are', () => {
    const tabs = { t1: { tree: split(leaf('p1', { archived }), leaf('p2')) } }
    const key = archivedPaneKey(tabs)
    const rows = [row('t1', 'p1'), row('t1', 'p2')]
    expect(excludeArchivedRows(rows, key).map((r) => r.paneId)).toEqual(['p2'])
    const live = [row('t1', 'p2')]
    expect(excludeArchivedRows(live, key)).toBe(live)
    expect(excludeArchivedRows(rows, '')).toBe(rows)
  })

  it('the key only changes when the archived set does', () => {
    const a = archivedPaneKey({ t1: { tree: leaf('p1', { archived, title: 'one' }) } })
    const b = archivedPaneKey({ t1: { tree: leaf('p1', { archived, title: 'two' }) } })
    expect(a).toBe(b)
    expect(archivedPaneKey({ t1: { tree: leaf('p1') } })).toBe('')
  })
})

describe('labels', () => {
  it('formats the relative archive time', () => {
    expect(formatArchivedAgo(AT, AT + 10_000)).toBe('just now')
    expect(formatArchivedAgo(AT, AT + 5 * 60_000)).toBe('5m ago')
    expect(formatArchivedAgo(AT, AT + 3 * 3600_000)).toBe('3h ago')
    expect(formatArchivedAgo(AT, AT + 2 * 86400_000)).toBe('2d ago')
  })

  it('the row tooltip says when, why, and what a click does (270: an agent is asleep; a shell is archived)', () => {
    const t = archivedRowTitle('scraper', tabArchiveState(leaf('p1', { archived })), AT + 3 * 3600_000)
    expect(t).toBe('scraper — asleep 3h ago · idle. Its conversation is saved. Click to wake.')
    const sh = archivedRowTitle('logs', tabArchiveState(leaf('p2', { archived, paneKind: 'shell' })), AT + 3 * 3600_000)
    expect(sh).toBe('logs — archived 3h ago · idle. Open it to resume it in a fresh terminal.')
  })
})

describe('archive reason labels', () => {
  it('names every reason truthfully; suspend is the live-agent budget, not sleep', () => {
    expect(archiveReasonLabel('suspend')).toBe('live-agent budget')
    expect(archiveReasonLabel('budget')).toBe('terminal budget')
    expect(archiveReasonLabel('manual')).toBe('by you')
    expect(Object.values(ARCHIVE_REASON_LABELS).some((l) => /sleep/i.test(l))).toBe(false)
  })
})

import { inArchivedSection } from './pane-archive'
describe('319 · which archived tabs the sidebar files under Archived', () => {
  const agent = (id: string, archived?: Record<string, unknown>) => ({ kind: 'leaf', id, sessionId: `s-${id}`, paneKind: 'claude', ...(archived ? { archived } : {}) }) as unknown as SplitNode
  const shellLeaf = (id: string, archived?: Record<string, unknown>) => ({ kind: 'leaf', id, sessionId: `s-${id}`, paneKind: 'shell', ...(archived ? { archived } : {}) }) as unknown as SplitNode
  // 514: the stamps come from archiveTierStore (paneId -> tiered at), not from the leaf.
  const asleep = { at: 1, reason: 'idle' }
  it('an asleep agent stays in the main list; the Archived tier and archived shells go to Archived; a live tab never does', () => {
    expect(inArchivedSection(tabArchiveState(agent('a', asleep)), {})).toBe(false)
    expect(inArchivedSection(tabArchiveState(agent('a', asleep)), { a: 2 })).toBe(true)
    expect(inArchivedSection(tabArchiveState(shellLeaf('s', asleep)), {})).toBe(true)
    expect(inArchivedSection(tabArchiveState(agent('a')), { a: 2 })).toBe(false)
  })
  it('a tab of two asleep agents moves only once both are in the tier', () => {
    const split = (a: SplitNode, b: SplitNode) => ({ kind: 'branch', id: 'b', direction: 'right', a, b }) as unknown as SplitNode
    expect(inArchivedSection(tabArchiveState(split(agent('a', asleep), agent('b', asleep))), { a: 2 })).toBe(false)
    expect(inArchivedSection(tabArchiveState(split(agent('a', asleep), agent('b', asleep))), { a: 2, b: 2 })).toBe(true)
  })
})
