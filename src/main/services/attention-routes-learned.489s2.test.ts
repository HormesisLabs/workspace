import { describe, it, expect, vi } from 'vitest'
import type { Request } from 'express'
import type { LearnedRuleRow } from '../../shared/needs-you-class'

/**
 * 489 s2 (e), BirdBite BigLead on 25 Oct: "the learned Not a question rules are invisible to every tool; only
 * settings.json holds them". `attention.list` and `attention.why` now carry the rules on the asking pane.
 */
const row = (agent: string, over: Partial<LearnedRuleRow> = {}): LearnedRuleRow => ({ agent, kind: 'question:claude-hook:stop', kindLabel: 'Questions it ends a turn on', name: agent, learnedAt: Date.parse('2026-10-24T17:03:27.850Z'), active: true, inert: false, activeDaysLeft: 12, hidden: 3, ...over })
const RULES = [row('pane:p-isaac'), row('pane:p-bb', { kind: 'escalation:tasks-escalate', kindLabel: 'Escalations', active: false, inert: true, activeDaysLeft: 0, hidden: 0 })]
vi.mock('./needs-you-reroute', () => ({ learnedRules: (o: { paneId?: string } = {}) => o.paneId ? RULES.filter(r => r.agent === `pane:${o.paneId}`) : RULES }))
const { installAttentionApi } = await import('./attention-routes')

type Handler = (req: unknown, res: unknown) => unknown
const routes: Record<string, Handler> = {}
const app = { get: (p: string, _a: unknown, h: Handler) => { routes[`GET ${p}`] = h }, post: (p: string, _a: unknown, h: Handler) => { routes[`POST ${p}`] = h }, delete: (p: string, _a: unknown, h: Handler) => { routes[`DELETE ${p}`] = h } }
const host = { policy: () => ({ rules: [], mode: 'normal', offHours: {}, digestTimes: [] }), stats: () => ({}), why: () => ({ channel: 'next-sitting', rule: 'default:question', why: 'w' }) }
let caller: string | null = 'p-isaac'
installAttentionApi(app as never, (() => {}) as never, { host: () => host as never, callerPaneId: () => caller })
async function call(key: string, body?: unknown) {
  let out: Record<string, unknown> = {}
  const res = { status: () => res, json: (b: Record<string, unknown>) => { out = b } }
  await routes[key]({ body } as unknown as Request, res)
  return out
}

describe('489 s2 (e): the rules on an agent\'s own pane', () => {
  it('attention.list from a pane shows only that pane\'s rules, what they cover, since when and whether they act', async () => {
    caller = 'p-isaac'
    const out = await call('GET /api/attention/rules')
    expect(out.learnedNotAsk).toEqual([{ agent: 'pane:p-isaac', kind: 'question:claude-hook:stop', what: 'Questions it ends a turn on', learnedAt: '2026-10-24T17:03:27.850Z', acts: expect.stringMatching(/inferred asks .* 12 more/), hidden: 3 }])
  })

  it('attention.why reads the pane it is asked about; an inert rule says it never acts', async () => {
    caller = 'p-isaac'
    const out = await call('POST /api/attention/why', { class: 'escalation', paneId: 'p-bb' })
    expect(out.learnedNotAsk).toEqual([expect.objectContaining({ agent: 'pane:p-bb', what: 'Escalations', acts: expect.stringMatching(/^never/) })])
  })

  it('a call from outside a pane (the human) sees every rule', async () => {
    caller = null
    expect(((await call('GET /api/attention/rules')).learnedNotAsk as unknown[]).length).toBe(2)
  })
})
