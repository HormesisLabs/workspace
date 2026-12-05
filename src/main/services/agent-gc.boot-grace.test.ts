import { expect, it } from 'vitest'
import { DEFAULT_PRUNE_OLDER_THAN_MS, evaluatePane, selectPruneCandidates, type GcPane, type GcSnapshot } from './agent-gc'

/** 201 (brief item 4): a pane that has just been spawned, or a shell just promoted to the agent running in it, has no
 *  conversation id yet. Even when the host judges it "never started" (its agent not up yet), the GC must leave it on
 *  the map through its boot: nothing that just produced output is a prune candidate. */
const NOW = 100 * 3_600_000
const fresh = (over: Partial<GcPane> = {}): GcPane => ({
  paneId: 'fresh', sessionId: 's-fresh', tabId: 't-fresh', kind: 'claude', title: 'fresh', projectId: 'labs', group: 'Lead',
  state: 'starting', suspended: false, visible: false, pinned: false, conversationId: null,
  lastAgentOutputAt: 0, lastHumanInputAt: NOW - 5_000, lastOutputAt: NOW - 2_000, ...over,
})
const snap = (panes: GcPane[]): GcSnapshot => ({ now: NOW, panes, runs: [], interactions: [], assignments: [], isResumable: () => false, neverStarted: () => true })

for (const action of ['suspend', 'close'] as const) {
  it(`${action}: a booting pane with no conversation id is not a candidate`, () => {
    const s = snap([fresh(), fresh({ paneId: 'promoted', sessionId: 's-p', tabId: 't-p', lastHumanInputAt: 0, lastOutputAt: NOW - 30_000 })])
    const opts = { action, olderThanMs: DEFAULT_PRUNE_OLDER_THAN_MS }
    expect(selectPruneCandidates(s, opts).candidates).toEqual([])
    for (const p of s.panes) expect(evaluatePane(s, p, opts).exclusions.map(e => e.code)).toContain('recent-activity')
  })
}
