import { describe, expect, it } from 'vitest'
import { workRows, type WorkPrompt } from './home-work-model'
import { humanActions } from './home/human-actions'

/**
 * 282 r2: the verifier's renderer probes (tmp/next191/282-founder-noise/verify/verifier-282.test.ts), F2–F4, and 282b.
 */
const prompt = (extra: Partial<WorkPrompt> & Record<string, unknown>): WorkPrompt => ({
  id: 't1', attentionKey: 'session:conv-1', title: 'Claude needs you', detail: 'Open the agent to see what it wants to run',
  createdAt: 1000, pending: true, intendedResponder: { kind: 'human', basis: 'native-permission', reason: 'Only you can approve this request' },
  agentNotice: { kind: 'permission', sourceEvent: 'claude-hook:notification', conversationId: 'ab12cd34-conv', humanRequest: { basis: 'native-permission', reason: 'x' } },
  ...extra,
} as WorkPrompt)
const needsYou = (input: Parameters<typeof workRows>[0]) => workRows(input).rows.filter(r => r.group === 'Needs you')

describe('282 r2 · verifier probes', () => {
  it('a genuine no-pane permission (external claude in a registered project) still reaches Needs you, named', () => {
    const rows = needsYou({ runs: [], agents: [], receipts: [], prompts: [prompt({ source: { domainId: 'proj-roboshop' } })], now: 5000 })
    expect(rows).toHaveLength(1)
    // 341 (4): a permission reads as an approval; this one names no command.
    expect(humanActions({ rows, agents: [] })[0].text).toBe('Session ab12cd34 needs approval')
  })

  it('F3: …and names its project from the notice\'s domain, never Unassigned', () => {
    const rows = needsYou({ runs: [], agents: [], receipts: [], prompts: [prompt({ source: { domainId: 'proj-roboshop' } })], now: 5000 })
    expect(humanActions({ rows, agents: [] })[0].projectKey).toBe('proj-roboshop')
  })

  it('F4: the newest of two keys wins by createdAt, whatever the array order (store shape: history then pending)', () => {
    const notice = { kind: 'permission', paneId: 'p1', humanRequest: { basis: 'native-permission', reason: 'x' } } as never
    const a = prompt({ id: 'a', attentionKey: 'k-a', createdAt: 1000, agentNotice: notice })
    const bResolved = prompt({ id: 'b', attentionKey: 'k-b', createdAt: 2000, pending: false, resolvedAt: 3000, agentNotice: notice })
    expect(needsYou({ runs: [], agents: [], receipts: [], prompts: [a, bResolved, a], now: 5000 })).toHaveLength(0)
    // …and a newer pending one is shown even when an older one comes after it.
    const c = prompt({ id: 'c', attentionKey: 'k-c', createdAt: 4000, agentNotice: notice })
    expect(needsYou({ runs: [], agents: [], receipts: [], prompts: [c, bResolved, a], now: 5000 }).map(r => r.id)).toEqual(['prompt:k-c'])
  })

  it('F2: two external agents in one project (no pane, no tab) keep two rows', () => {
    const one = prompt({ id: '1', attentionKey: 'proj-roboshop', source: { domainId: 'proj-roboshop' }, agentNotice: { kind: 'permission', conversationId: 'aaaa1111-conv', humanRequest: { basis: 'native-permission', reason: 'x' } } as never })
    const two = prompt({ id: '2', attentionKey: 'proj-roboshop', createdAt: 1001, source: { domainId: 'proj-roboshop' }, agentNotice: { kind: 'permission', conversationId: 'bbbb2222-conv', humanRequest: { basis: 'native-permission', reason: 'x' } } as never })
    expect(needsYou({ runs: [], agents: [], receipts: [], prompts: [one, two], now: 5000 })).toHaveLength(2)
  })
})

describe('282b · parked messages that wait on the human\'s own draft, or are plumbing, are not Needs you', () => {
  const now = 10 * 60_000
  const agent = { paneId: 'pane', sessionId: 'pty', state: 'idle', displayName: 'Lior', projectId: 'p' } as never
  const parked = (over: Record<string, unknown> = {}) => ({ count: 1, oldestAt: now - 3 * 60_000, reason: 'someone is writing in this pane', parkedSince: now - 3 * 60_000, ...over })

  it('"Message waiting · draft in composer" leaves Needs you', () => {
    const rows = needsYou({ runs: [], receipts: [], agents: [agent], now, inbox: { pty: parked({ draft: true }) } })
    expect(rows).toEqual([])
    expect(humanActions({ rows, agents: [agent] }).filter(a => a.kind === 'message')).toEqual([])
  })

  it('a delivery-watch note parked for a sender leaves Needs you', () => {
    expect(needsYou({ runs: [], receipts: [], agents: [agent], now, inbox: { pty: parked({ plumbing: true }) } })).toEqual([])
    expect(needsYou({ runs: [], receipts: [], agents: [agent], now, inbox: { pty: parked({ plumbing: true, kept: true }) } })).toEqual([])
  })

  it('460: a parked message needs delivery, not a human decision', () => {
    expect(needsYou({ runs: [], receipts: [], agents: [agent], now, inbox: { pty: parked({ kept: true }) } }).map(r => r.task)).toEqual([])
  })
})
