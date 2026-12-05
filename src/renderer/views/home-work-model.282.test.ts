import { describe, expect, it } from 'vitest'
import { workRows, type WorkPrompt } from './home-work-model'
import { humanActions } from './home/human-actions'

/**
 * 282 (founder's Needs you, 1 Oct, 169.png): "An agent asks: Open the agent to see what it wants to run" ×10
 * for ONE pending permission. Every hook event arrived under its own attention key, and the row's owner was
 * resolved from the map by pane id only, so a pane not on the map read "An agent".
 */
const permission = (i: number, notice: Partial<NonNullable<WorkPrompt['agentNotice']>>, extra: Partial<WorkPrompt> = {}): WorkPrompt => ({
  id: `toast-${i}`, attentionKey: `key-${i}`, title: 'Zoe F. needs approval', detail: 'Open the agent to see what it wants to run',
  createdAt: 1000 + i, pending: true, intendedResponder: { kind: 'human', basis: 'native-permission', reason: 'Only you can approve this request' },
  agentNotice: { kind: 'permission', sourceEvent: 'claude-hook:notification', humanRequest: { basis: 'native-permission', reason: 'x' }, ...notice },
  ...extra,
} as WorkPrompt)

describe('282 · one pending permission is one Needs-you row, named', () => {
  it('ten hook events for one pane, each under a fresh key → one row, the newest', () => {
    const agent = { paneId: 'p-zoe', sessionId: 's-zoe', state: 'blocked', displayName: 'Zoe F.', projectId: 'hw' } as never
    const prompts = Array.from({ length: 10 }, (_, i) => permission(i, { paneId: 'p-zoe', sessionId: 's-zoe' }))
    const rows = workRows({ runs: [], agents: [agent], receipts: [], prompts, now: 5000 }).rows.filter(r => r.group === 'Needs you')
    expect(rows).toHaveLength(1)
    expect(rows[0].id).toBe('prompt:key-9')
    const items = humanActions({ rows, agents: [agent] })
    expect(items).toHaveLength(1)
    expect(items[0].text).toMatch(/^Zoe F\. /)
  })

  it('an answered prompt closes the row even when older events of it were never resolved', () => {
    const prompts = [permission(0, { paneId: 'p-zoe' }), permission(1, { paneId: 'p-zoe' }, { pending: false, resolvedAt: 3000 })]
    expect(workRows({ runs: [], agents: [], receipts: [], prompts, now: 5000 }).rows.filter(r => r.group === 'Needs you')).toHaveLength(0)
  })

  it('two agents keep two rows', () => {
    const prompts = [permission(0, { paneId: 'p-zoe' }), permission(1, { paneId: 'p-leo' })]
    expect(workRows({ runs: [], agents: [], receipts: [], prompts, now: 5000 }).rows.filter(r => r.group === 'Needs you')).toHaveLength(2)
  })

  it('a pane that is not on the map is named by main\'s presentation, never "An agent"', () => {
    const p = permission(0, { paneId: 'p-gone', sessionId: 's-gone' }, { presentation: { agent: { name: 'Claude verifier · 278 r2' } } })
    const rows = workRows({ runs: [], agents: [], receipts: [], prompts: [p], now: 5000 }).rows
    const [item] = humanActions({ rows, agents: [] })
    expect(item.text).toMatch(/^Claude verifier · 278 r2 /)
    expect(item.text).not.toMatch(/An agent/)
  })

  it('with no presentation and no pane, the session names it', () => {
    const p = permission(0, { sessionId: 'ab12cd34-0000' })
    const [item] = humanActions({ rows: workRows({ runs: [], agents: [], receipts: [], prompts: [p], now: 5000 }).rows, agents: [] })
    expect(item.text).toMatch(/^Session ab12cd34 /)
  })
})
