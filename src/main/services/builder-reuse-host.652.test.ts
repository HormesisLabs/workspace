import { describe, expect, it, vi } from 'vitest'

/** 652 item 4: the host reads the project's panes (live and archived) and the lanes each owned. */
const rows = [
  { paneId: 'p-lead', sessionId: 's-lead', kind: 'claude', displayName: 'Lena T. (PM)', domainId: 'hw', group: 'Lead', title: null, claudeSessionId: 'c-lead', codexSessionId: null, lastActivityMs: 300 },
  { paneId: 'p-elena', sessionId: 's-elena', kind: 'claude', displayName: 'Elena A.', domainId: 'hw', group: 'Backend', title: null, claudeSessionId: '74b39fe5-0000-4000-8000-000000000001', codexSessionId: null, lastActivityMs: 100 },
  { paneId: 'p-busy', sessionId: 's-busy', kind: 'claude', displayName: 'Busy B.', domainId: 'hw', group: 'Backend', title: '644 helper', claudeSessionId: 'c-busy', codexSessionId: null, lastActivityMs: 900 },
  { paneId: 'p-new', sessionId: 's-new', kind: 'claude', displayName: 'New', domainId: 'hw', group: 'Backend', title: 'Builder 644', claudeSessionId: null, codexSessionId: null, lastActivityMs: 1000 },
]
const archived = [{ ...rows[1], paneId: 'p-isaac', sessionId: 's-isaac', displayName: 'Isaac N.', claudeSessionId: 'c-isaac', lastActivityMs: 50, archived: true, archivedAt: 1, archiveReason: 'idle' }]
vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => rows, listArchivedAgentPanes: () => archived } }))
vi.mock('./pty-manager', () => ({ ptyManager: { getMoveSnapshot: (sid: string) => (sid === 's-busy' ? { state: 'working', draft: false, suspended: false } : sid === 's-elena' ? { state: 'idle', draft: false, suspended: true } : { state: 'idle', draft: false, suspended: false }) } }))
vi.mock('./lead-ownership', () => ({ isLeadPane: (id: string) => id === 'p-lead' }))
vi.mock('./lanes/host', () => ({ lanes: () => ({ list: () => [
  { id: 'auto/644-limit-menu-auto-move-1a2b', title: 'limit menu', brief: '/x/tmp/next191/644-limit-menu-auto-move/BRIEF.md', owner: { paneId: 'p-elena' } },
  { id: '611/docs', title: 'docs', brief: '/x/B.md', owner: { paneId: 'p-isaac' } },
] }) }))

import { reuseSuggestionFor } from './builder-reuse-host'

describe('652 item 4: reuseSuggestionFor', () => {
  it("a lead opening a 644 builder hears about Elena A. (asleep, owned 644's lane), not the busy pane, the lead or the new pane", () => {
    const r = reuseSuggestionFor({ projectId: 'hw', title: 'Builder 644 follow-up', newPaneId: 'p-new', spawnerPaneId: 'p-lead' })
    expect(r?.reuse).toMatchObject({ paneId: 'p-elena', state: 'asleep', lanes: ['644'], resumeSessionId: '74b39fe5-0000-4000-8000-000000000001' })
  })
  it('an archived builder counts as asleep; a family nobody worked on gets nothing', () => {
    expect(reuseSuggestionFor({ projectId: 'hw', title: 'docs 611', newPaneId: 'p-new' })?.reuse).toMatchObject({ paneId: 'p-isaac', state: 'asleep' })
    expect(reuseSuggestionFor({ projectId: 'hw', title: 'Builder 700', newPaneId: 'p-new' })).toBeNull()
    expect(reuseSuggestionFor({ projectId: 'hw', title: 'A fresh builder', newPaneId: 'p-new' })).toBeNull()
  })
})
