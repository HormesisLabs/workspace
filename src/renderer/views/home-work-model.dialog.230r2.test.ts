import { describe, expect, it } from 'vitest'
import { workRows, type WorkPrompt } from './home-work-model'
import { humanActions } from './home/human-actions'

/** 230-r2 F3 (PM ruling): an agent held by Claude's trust dialog reads "Needs you · trust folder" on its card, not the generic
 *  "answer"; the Work rail headline is the item's title ("Claude asks to trust <folder>"), not its long detail. */
const dialog = (kind: string): WorkPrompt => ({
  id: `t-${kind}`, attentionKey: `k-${kind}`, title: 'Claude asks to trust /private/tmp/fresh-c', detail: 'Ada Z. is waiting on Claude\'s "trust this folder" screen. Answer it in the pane…',
  createdAt: 1000, pending: true, intendedResponder: { kind: 'human', reason: 'dialog' },
  agentNotice: { kind: 'question', sessionId: 's1', paneId: 'p1', incidentId: `dialog:s1:${kind}`, sourceEvent: 'agent-dialog', humanRequest: { basis: 'explicit-escalation', reason: 'dialog' } },
} as WorkPrompt)

describe('230-r2 F3 · a dialog item in the card\'s words', () => {
  it('trust → "trust folder", with the title as the headline; the map badge carries it', () => {
    const rows = workRows({ runs: [], agents: [], receipts: [], prompts: [dialog('trust')], now: 2000 }).rows
    const row = rows.find(r => r.id === 'prompt:k-trust')!
    expect(row.ask).toBe('trust folder')
    expect(row.task).toMatch(/^Claude asks to trust/)
    expect(humanActions({ rows, agents: [] })[0].ask).toBe('trust folder')
  })
  it('other screens get their own words; an ordinary question has none', () => {
    expect(workRows({ runs: [], agents: [], receipts: [], prompts: [dialog('login')], now: 2000 }).rows[0].ask).toBe('sign in')
    const q = { ...dialog('trust'), agentNotice: { ...dialog('trust').agentNotice!, sourceEvent: 'stop-hook', incidentId: undefined } } as WorkPrompt
    expect(workRows({ runs: [], agents: [], receipts: [], prompts: [q], now: 2000 }).rows[0].ask).toBeUndefined()
  })
})

// QA-22: the card, Work and the bell show ONE fact the same way. A blocked agent whose dialog item is raised is covered by
// that item ("trust folder"); the generic native "approve" item for a blocked agent must not appear beside it.
describe('QA-22 · one Needs-you for a trust-prompt agent, in the dialog\'s words', () => {
  it('blocked + its dialog item → a single human action, "trust folder", never "Approve in pane"', () => {
    const agent = { paneId: 'p1', sessionId: 's1', state: 'blocked', displayName: 'Nora C. — Agent', projectId: 'proj' } as never
    const rows = workRows({ runs: [], agents: [agent], receipts: [], prompts: [dialog('trust')], now: 2000 }).rows
    const items = humanActions({ rows, agents: [agent] })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ ask: 'trust folder', paneId: 'p1' })
    expect(items.some(i => i.verb === 'Approve in pane')).toBe(false)
  })
})
