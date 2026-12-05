/** 686 (release344, 23 Nov, his log 09:37:15 local): "Hormesis Workspace PM slept by budget (slot rules): every other keep
 *  checked and clear; set aside: waiting-on-others, recent-human-input; a lead: asleep". It had asked him for a go-ahead
 *  11 minutes earlier and had workers out. The budget's `slot` and `suspend` rules now keep a lead with work open. */
import { describe, expect, it } from 'vitest'
import type { GcPane, GcSnapshot } from './agent-gc'
import { evaluateAgentForArchive, type ArchiveRules, type ArchiveSignals } from './pane-archive'

const NOW = 1_800_000_000_000
const MIN = 60_000

function gcPane(over: Partial<GcPane> = {}): GcPane {
  return {
    paneId: 'pm', sessionId: 's-pm', tabId: 't', kind: 'claude', title: 'Hormesis Workspace PM', projectId: 'hw', group: 'Lead', state: 'idle', suspended: false, archived: false, visible: false, pinned: false,
    conversationId: 'conv', lastAgentOutputAt: NOW - 12 * MIN, lastHumanInputAt: 0, lastOutputAt: NOW - 12 * MIN, ...over,
  } as GcPane
}
const snap = (pane: GcPane): GcSnapshot => ({ now: NOW, panes: [pane], runs: [], interactions: [], assignments: [], lanes: [], isResumable: () => true, hasUnstagedWork: () => false, unstagedWorkSharers: () => 1 })
const clear: ArchiveSignals = { monitor: { active: false, evidence: [] } }
const lead: ArchiveSignals = { ...clear, identity: { name: 'Lena T.', role: 'PM', source: 'user' } as never }
const keeps = (sig: ArchiveSignals, over: Partial<GcPane> = {}, rules: ArchiveRules = 'slot') => {
  const pane = gcPane(over)
  return evaluateAgentForArchive({ gc: snap(pane), signals: new Map([['pm', sig]]), shells: [], archived: [] }, pane, { olderThanMs: 5 * MIN, rules }).keeps.map((k) => k.code)
}

describe('686: the live-agent budget never sleeps a lead with work open', () => {
  it.each<ArchiveRules>(['slot', 'suspend'])('%s: a lead the founder typed to 11 min ago stays (was: slept, his "you typed here" set aside)', (rules) => {
    expect(keeps({ ...lead, lastTypedAt: NOW - 11 * MIN }, {}, rules)).toContain('lead')
  })
  it.each<ArchiveRules>(['slot', 'suspend'])('%s: a lead with a card or question of its own stays', (rules) => {
    expect(keeps({ ...lead, needsYou: 1 }, {}, rules)).toContain('lead')
    expect(keeps({ ...lead, decisionPending: 'judge card 7bc277ec' }, {}, rules)).toContain('lead')
  })
  it('724: a lead with nothing open stays too: the budget never sleeps a lead to make room', () => {
    expect(keeps({ ...lead, lastTypedAt: NOW - 3 * 60 * MIN })).toEqual(['lead'])
  })
  it('a worker the founder typed to 11 min ago, with nothing open, sleeps for a slot as before (548)', () => {
    expect(keeps({ ...clear, lastTypedAt: NOW - 11 * MIN }, { group: 'Frontend', title: 'Worker' })).toEqual([])
  })
  it('keep-alive holds under both budget rules (the stopgap the PM set)', () => {
    for (const rules of ['slot', 'suspend'] as const) expect(keeps({ ...lead, keepAlive: { reason: 'r', at: NOW, by: 'agent' } }, {}, rules)).toContain('keep-alive')
  })
  it('a human\'s own ask for a slot (`demand`) and critical memory are unchanged', () => {
    expect(keeps({ ...lead, lastTypedAt: NOW - 11 * MIN }, {}, 'demand')).not.toContain('lead')
  })
})
