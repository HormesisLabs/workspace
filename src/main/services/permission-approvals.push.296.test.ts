import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PermissionApprovals, cardText, type ApprovalDeps, type ApprovalPane, type ApprovalLead, type HeldNotice } from './permission-approvals'
import { parseAllowRules, tmpRoots, type LeadPolicy } from './approval-allowlist'
import { FOUNDER_ALLOW_FIXTURE } from './approval-allowlist.fixture'

// 296 · a worker's permission prompt routed to its lead is PUSHED to the lead (worker, exact command, time left), the
// push is withdrawn once the lead stage ends, and when it expires to the founder every surface names worker, lead and
// command.

const MAYA: ApprovalPane = { sessionId: 'pty-maya', leafId: 'leaf-maya', tabId: 'tab-1', name: 'Maya A.', paneTitle: 'Frontend 2', projectId: 'p1', projectName: 'Roboshop', kind: 'claude' }
const lena: ApprovalLead = { paneId: 'leaf-lena', sessionId: 'pty-lena', name: 'Lena T.' }
const CHAIN = 'cd web && npm run typecheck && npm test'
const POLICY: LeadPolicy = { rules: parseAllowRules(FOUNDER_ALLOW_FIXTURE), roots: ['/w', ...tmpRoots(parseAllowRules(FOUNDER_ALLOW_FIXTURE))], cwd: '/w' }
const req = (command: string) => ({ paneId: 'pty-maya', tool: 'Bash', input: { command, description: 'x' }, cwd: '/w', transcriptPath: '/t/s.jsonl' })
const clock = (ms: number) => new Date(ms).toTimeString().slice(0, 5)

function harness() {
  const calls = { wake: [] as { id: string; lead: string | undefined; text: string }[], cards: [] as { title: string; body: string }[], fallback: [] as string[] }
  const deps: ApprovalDeps = {
    now: () => Date.now(),
    prefs: () => ({ enabled: true, leadMayAllow: true, leadWindowMin: 3, cardDeadlineMin: 10 }),
    pane: (s) => (s === 'pty-maya' ? MAYA : null),
    relationship: () => null,
    owner: async () => lena,
    blocked: () => false,
    wakeLead: (ep, text) => { calls.wake.push({ id: ep.id, lead: ep.lead?.sessionId, text }); return true },
    postCard: async (_ep, text) => { calls.cards.push(text); return `card-${calls.cards.length}` },
    withdrawCard: () => {}, record: () => {}, clearRecord: () => {},
    fallbackNotice: (_ep, why) => { calls.fallback.push(why) },
    readTranscript: () => [], log: () => {}, leadPolicy: () => POLICY,
  }
  return { a: new PermissionApprovals(deps), calls }
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 9, 3, 7, 50, 0)) })
afterEach(() => { vi.useRealTimers() })

describe('the push to the lead', () => {
  it('names the worker, carries the exact command and the time left as a clock (it may arrive later than it was written)', async () => {
    const { a, calls } = harness()
    const r = await a.request(req(CHAIN))
    if (!r.ok) throw new Error('not opened')
    expect(r.ep.stage).toBe('lead')
    expect(calls.wake).toHaveLength(1)
    const text = calls.wake[0].text
    expect(calls.wake[0].lead).toBe(lena.sessionId)
    expect(text).toContain('Your worker Maya A.')
    expect(text).toContain(`  ${CHAIN}`)
    expect(text).toContain(`Time left: until ${clock(r.ep.stageDeadlineAt)} (a 3-min window from 07:50)`)
    expect(clock(r.ep.stageDeadlineAt)).toBe('07:53')
    expect(text).toContain('naming you, Maya A. and the command')
    expect(text).toContain(`workspace.approvals.decide({id: "${r.ep.id}"`)
  })

  it('stays wanted only while the episode waits on THAT lead: decided, expired or another session → withdrawn', async () => {
    const { a } = harness()
    const r1 = await a.request(req(CHAIN))
    if (!r1.ok) throw new Error('not opened')
    expect(a.awaitsLead(r1.ep.id, lena.sessionId)).toBe(true)
    expect(a.awaitsLead(r1.ep.id, 'pty-someone-else')).toBe(false)
    await a.leadDecide(r1.ep.id, lena.sessionId, 'deny', 'not now')
    expect(a.awaitsLead(r1.ep.id, lena.sessionId)).toBe(false)

    const r2 = await a.request(req(`${CHAIN} -- --run`))
    if (!r2.ok) throw new Error('not opened')
    expect(a.awaitsLead(r2.ep.id, lena.sessionId)).toBe(true)
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    expect(a.get(r2.ep.id)?.stage).toBe('founder')
    expect(a.awaitsLead(r2.ep.id, lena.sessionId)).toBe(false)
  })
})

describe('expiry to the founder names the worker, the lead and the command', () => {
  it('the card: worker and command in its question, lead and command in its body', async () => {
    const { a, calls } = harness()
    const r = await a.request(req(CHAIN))
    if (!r.ok) throw new Error('not opened')
    expect(calls.cards).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    expect(calls.cards).toHaveLength(1)
    const card = calls.cards[0]
    expect(card.title).toMatch(/^Allow Maya A\. to run /)
    expect(card.body).toContain('- **Agent:** Maya A.')
    expect(card.body).toContain('- **Lead:** Lena T. (asked first)')
    expect(card.body).toContain(CHAIN)
    expect(card.body).toContain('Lena T. did not answer in 3 min.')
  })

  it('a card for a prompt that never had a lead has no Lead line', () => {
    const ep = { id: 'x', key: 'k', pane: MAYA, tool: 'Bash', input: {}, action: 'git push', cwd: null, transcriptPath: null, toolUseId: null, founder: null, lead: null,
      stage: 'founder' as const, why: 'x', createdAt: 0, stageDeadlineAt: 0, cardId: null, decision: null, closed: null }
    expect(cardText(ep).body).not.toContain('**Lead:**')
  })

  it('the hand-back after the card deadline carries the exact command and the lead it waited on', async () => {
    const { a } = harness()
    const r = await a.request(req(CHAIN))
    if (!r.ok) throw new Error('not opened')
    const held: HeldNotice[] = []
    expect(await a.absorbNotice(MAYA.sessionId, (h) => held.push(h))).toBe(true)
    await vi.advanceTimersByTimeAsync(13 * 60_000)
    expect(a.get(r.ep.id)).toBeNull()
    expect(held).toHaveLength(1)
    expect(held[0]).toMatchObject({ question: false, detail: CHAIN, lead: lena })
  })
})
