/** 275 r3 (PM ruling, 1 Oct; VERDICT F1): the status bar's "N need you" chip counts exactly what Needs you lists. Before,
 *  the chip counted every sticky notice ("Update ready", a digest) while Needs you listed only human requests: "3 need
 *  you" over a list of 1. One rule per source, shared (home-work-model + lane-rows), checked here against the list
 *  itself — `workRows` + `laneWorkRows`, the rows Home's Work rail renders — on a fixture of every source and on 300
 *  seeded random mixes. */
import { describe, expect, it } from 'vitest'
import { needsYouCount } from './needs-you'
import { laneWorkRows } from './lane-rows'
import { workRows, type WorkInboxEntry, type WorkObligation, type WorkPrompt } from '../home-work-model'
import type { JudgeCard } from '../../../shared/judge'
import type { LaneRecord } from '../../../shared/lanes'
import type { IntendedResponder } from '../../../shared/agent-notification-policy'

const NOW = Date.UTC(2026, 9, 1, 20, 0)
const human: IntendedResponder = { kind: 'human', basis: 'direct-user', reason: 'asked the human' }
const lead: IntendedResponder = { kind: 'lead', sessionId: 's-lead' }

const prompt = (id: string, over: Partial<WorkPrompt> = {}): WorkPrompt =>
  ({ id, title: id, createdAt: NOW - 60_000, pending: true, ...over }) as WorkPrompt
const card = (id: string, state: string): JudgeCard =>
  ({ id, key: null, version: 1, title: id, question: id, choices: ['Approve', 'Reject'], artifacts: [], state, createdAt: new Date(NOW - 60_000).toISOString(), provenance: { paneId: 'p-a' } }) as never
const obligation = (id: string, state: WorkObligation['state'], resolver?: 'human' | { paneId: string }): WorkObligation =>
  ({ assignmentId: id, obligationId: id, state, owner: { paneId: 'p-a' }, nextActor: { paneId: 'p-a' }, label: id, kind: 'task', attempt: '1', awaited: 'report', deliveryState: 'delivered',
    ...(resolver ? { blocker: { reason: 'blocked', resolver, recovery: '' } } : {}) })
const inboxEntry = (over: Partial<WorkInboxEntry>): WorkInboxEntry => ({ count: 1, oldestAt: NOW - 10 * 60_000, reason: 'busy', ...over })
const party = (paneId: string) => ({ paneId, name: paneId })
const lane = (id: string, state: LaneRecord['state']): LaneRecord =>
  ({ id, project: 'd1', release: null, title: id, owner: party('p-o'), reviewer: party('p-r'), integrator: null, lead: null, base: 'b', baseSha: null, state, stateSince: NOW - 60_000, round: 1, artifacts: {}, brief: id }) as never

/** What Needs you lists: the rows Home's Work rail renders in the Needs-you group. */
function listed(i: { prompts: WorkPrompt[]; judgeCards: JudgeCard[]; obligations: WorkObligation[]; inbox: Record<string, WorkInboxEntry>; lanes: LaneRecord[] }): number {
  const rows = [...workRows({ runs: [], agents: [], receipts: [], prompts: i.prompts, judgeCards: i.judgeCards, obligations: i.obligations, inbox: i.inbox, now: NOW }).rows, ...laneWorkRows(i.lanes, NOW)]
  return rows.filter(r => r.group === 'Needs you').length
}

describe('the chip and Needs you agree (275 r3)', () => {
  const every = {
    prompts: [
      prompt('ask', { intendedResponder: human, attentionKey: 'k-ask' }),                                       // listed
      prompt('update', { title: 'Update ready — v1.0.260' }),                                                  // sticky, nobody answers: not listed
      prompt('digest', { title: 'Digest 20:15 · 3 items' }),                                                   // ditto
      prompt('for-lead', { intendedResponder: lead }),                                                         // a lead's: not listed
      prompt('answered', { intendedResponder: human, resolvedAt: NOW - 1000 }),                                 // resolved
      prompt('old', { intendedResponder: human, attentionKey: 'k-twice', createdAt: NOW - 90_000 }),            // superseded by…
      prompt('new', { intendedResponder: human, attentionKey: 'k-twice', pending: false, createdAt: NOW - 30_000 }), // …its answer
      prompt('judge-notice', { intendedResponder: human, judge: { cardId: 'c1' } }),                            // the card's row, not its own
    ],
    judgeCards: [card('c1', 'pending'), card('c2', 'pending'), card('c3', 'decided')],
    obligations: [obligation('o-human', 'active', 'human'), obligation('o-paused', 'paused', 'human'), obligation('o-done', 'completed', 'human'), obligation('o-agent', 'active', { paneId: 'p-b' }), obligation('o-free', 'active')],
    inbox: { s1: inboxEntry({}), s2: inboxEntry({ oldestAt: NOW - 30_000 }), s3: inboxEntry({ draft: true }), s4: inboxEntry({ plumbing: true }), s5: inboxEntry({ count: 0 }) },
    lanes: [lane('l-esc', 'escalated'), lane('l-work', 'working'), lane('l-rev', 'delivered')],
  }

  it('every source: the chip counts the 6 items Needs you lists — not the update, the digest, a lead\'s request or a decided card', () => {
    // ask + c1 + c2 + o-human + o-paused + s1 + l-esc
    expect(listed(every)).toBe(6)
    expect(needsYouCount({ ...every, now: NOW })).toBe(6)
  })

  it('the verifier\'s case: Update ready + a digest + one real question → "1 need you" over a list of 1', () => {
    const i = { prompts: every.prompts.slice(0, 3), judgeCards: [], obligations: [], inbox: {}, lanes: [] }
    expect(listed(i)).toBe(1)
    expect(needsYouCount({ ...i, now: NOW })).toBe(1)
  })

  it('300 seeded random mixes: never a different number', () => {
    let seed = 275
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31)
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]
    for (let run = 0; run < 300; run++) {
      const n = Math.floor(rnd() * 8)
      const prompts = Array.from({ length: n }, (_, k) => prompt(`p${k}`, {
        intendedResponder: pick<IntendedResponder | undefined>([human, human, lead, undefined]), pending: rnd() < 0.8, resolvedAt: rnd() < 0.15 ? NOW - 5 : undefined,
        attentionKey: rnd() < 0.4 ? `k${Math.floor(rnd() * 3)}` : undefined, createdAt: NOW - Math.floor(rnd() * 600_000),
        judge: rnd() < 0.2 ? { cardId: `c${Math.floor(rnd() * 3)}` } : undefined,
        agentNotice: rnd() < 0.3 ? { kind: 'permission', paneId: pick(['p1', 'p2']) } as never : undefined,
      }))
      const judgeCards = Array.from({ length: Math.floor(rnd() * 3) }, (_, k) => card(`c${k}`, pick(['pending', 'pending', 'decided', 'expired'])))
      const obligations = Array.from({ length: Math.floor(rnd() * 4) }, (_, k) => obligation(`o${k}`, pick(['active', 'paused', 'completed', 'cancelled'] as const), pick(['human', { paneId: 'p9' }, undefined] as const)))
      const inbox = Object.fromEntries(Array.from({ length: Math.floor(rnd() * 3) }, (_, k) => [`s${k}`, inboxEntry({ count: pick([0, 1, 2]), oldestAt: NOW - Math.floor(rnd() * 400_000), draft: rnd() < 0.2, plumbing: rnd() < 0.2 })]))
      const lanes = Array.from({ length: Math.floor(rnd() * 3) }, (_, k) => lane(`l${k}`, pick(['escalated', 'working', 'delivered', 'passed', 'shipped'] as const)))
      const i = { prompts, judgeCards, obligations, inbox, lanes }
      expect(needsYouCount({ ...i, now: NOW }), `mix ${run}: ${JSON.stringify(i).slice(0, 400)}`).toBe(listed(i))
    }
  })
})
