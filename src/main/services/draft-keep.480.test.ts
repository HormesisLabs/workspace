import { describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp/hw-draft-keep-480-test' } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneById: vi.fn(() => null), get: vi.fn(() => undefined), getLandingTabs: () => ({ focusedTabId: null, projectActiveTabIds: new Set() }), listLiveShellPanes: () => [], listArchivedPanes: () => [] } }))
vi.mock('./pty-manager', () => ({ ptyManager: { getInboxSnapshot: () => ({}), getSessionRuntime: () => undefined } }))
vi.mock('./lanes/host', () => ({ lanes: () => ({ list: () => [] }) }))
vi.mock('./pane-archive-host', () => ({ liveArchiveDeps: {}, gatherArchive: vi.fn(), archiveSnapshotNow: vi.fn(), logArchiveEvent: vi.fn() }))
import { evaluatePane, type GcPane, type GcSnapshot, type PruneOptions } from './agent-gc'
import { decideAll } from './retire-host'
import type { ArchiveSnapshot } from './pane-archive'
import { RETIRE_DEFAULTS } from '../../shared/retire-policy'

/**
 * 480 case 2 (24 Oct): Norah A. (2), a Codex worker idle since 23 Oct 10:57 with nothing open, read "someone typed
 * since the agent last spoke; may be an unsent draft" on her pane (agents.archive keeps). The rule was
 * `lastHumanInputAt > lastAgentOutputAt`, and `lastHumanInputAt` is every write to the terminal, xterm's own focus and
 * query replies included. The draft is now pty-manager's composer latch (`composerDraft`, what the delivery gate holds a
 * message on) whenever the pane's PTY can say; the clocks decide only when it cannot.
 */
const H = 3_600_000
const NOW = 1_792_821_077_327
const CLARA_OUTPUT = 1_792_742_246_575 // her last turn ended 23 Oct 10:57:26
const pane = (o: Partial<GcPane> = {}): GcPane => ({
  paneId: '633ce33c', sessionId: '0b34f8bd', tabId: 'e7cd9c45', kind: 'codex', title: 'Norah A. (2) — Agent', projectId: 'hw', group: 'Backend',
  state: 'idle', suspended: false, visible: false, pinned: false, conversationId: '01a16770', lastAgentOutputAt: CLARA_OUTPUT,
  // a focus report from xterm when the founder clicked her card, after her last output
  lastHumanInputAt: CLARA_OUTPUT + 40_000, lastOutputAt: CLARA_OUTPUT + 40_000, ...o,
})
const gc = (p: GcPane): GcSnapshot => ({ now: NOW, panes: [p], runs: [], interactions: [], assignments: [], isResumable: () => true })
const SUSPEND: PruneOptions = { action: 'suspend', olderThanMs: 2 * H }
const keeps = (p: GcPane) => evaluatePane(gc(p), p, SUSPEND).exclusions

describe('480: an unsent draft is the composer latch, not a later keystroke clock', () => {
  it('Norah A. (2): composer empty (latch false) → no "human-input" keep, even with a terminal write after her last output', () => {
    expect(keeps(pane({ draft: false })).map((e) => e.code)).not.toContain('human-input')
  })
  it('a real draft keeps the pane, and says so', () => {
    expect(keeps(pane({ draft: true }))).toContainEqual({ code: 'human-input', detail: 'an unsent draft is in its composer' })
    expect(keeps(pane({ draft: true, lastHumanInputAt: 0 })).map((e) => e.code), 'the latch wins over the clocks').toContain('human-input')
  })
  it('no latch read (no PTY to ask): the clocks decide as before', () => {
    expect(keeps(pane()).map((e) => e.code)).toContain('human-input')
    expect(keeps(pane({ lastHumanInputAt: CLARA_OUTPUT - 1 })).map((e) => e.code)).not.toContain('human-input')
  })
  it('auto-retire reads the same latch: no "human-draft" keep for an empty composer, one for a draft', () => {
    const snap = (p: GcPane): ArchiveSnapshot => ({ gc: gc(p) as never, signals: new Map([[p.paneId, { monitor: { active: false, evidence: [] } }]]), shells: [], archived: [] })
    const codes = (p: GcPane) => decideAll(snap(p), { settings: RETIRE_DEFAULTS, lanes: [], parked: () => 0, draft: () => undefined, mode: 'live' })[0].decision.keeps.map((k) => k.code)
    expect(codes(pane({ draft: false }))).not.toContain('human-draft')
    expect(codes(pane({ draft: true }))).toContain('human-draft')
    expect(codes(pane()), 'no latch: the old rule').toContain('human-draft')
  })
})
