import { beforeEach, expect, it, vi } from 'vitest'
import { __resetPlans, executePrune, recordPlan, selectPruneCandidates, type GcHost, type GcPane, type GcSnapshot, type PruneOptions } from './agent-gc'

/**
 * 375 r2 (review P1): a closed agent's record carries the Claude account its conversation lives on, written before
 * the close, so a later resume (Open on its Needs-you item) runs on that account instead of the implicit default.
 */
const H = 3_600_000, NOW = 100 * H
const pane = (id: string, over: Partial<GcPane> = {}): GcPane => ({
  paneId: id, sessionId: `s-${id}`, tabId: `t-${id}`, kind: 'claude', title: id, projectId: 'proj', group: 'Ops', state: 'idle', suspended: false, visible: false, pinned: false,
  conversationId: `c-${id}`, lastAgentOutputAt: NOW - 3 * H, lastHumanInputAt: NOW - 4 * H, lastOutputAt: NOW - 3 * H, ...over,
})
const CLOSE = { action: 'close', olderThanMs: 2 * H } as PruneOptions

function host(s: GcSnapshot, prepared: Awaited<ReturnType<GcHost['prepareClose']>>) {
  const order: string[] = []
  const h: GcHost = {
    gather: vi.fn(async () => ({ interactions: s.interactions })),
    snapshotNow: vi.fn((g) => ({ ...s, ...g })),
    prepareClose: vi.fn(async () => prepared),
    commitClosed: vi.fn(() => { order.push('record') }),
    suspend: vi.fn(() => true),
    close: vi.fn(() => { order.push('close') }),
  }
  return { h, order }
}
const run = async (prepared: Awaited<ReturnType<GcHost['prepareClose']>>, p = pane('felix')) => {
  const s: GcSnapshot = { now: NOW, panes: [p], runs: [], interactions: [], assignments: [], isResumable: () => true }
  const { h, order } = host(s, prepared)
  const plan = recordPlan(selectPruneCandidates(s, CLOSE), CLOSE.scope, NOW)
  const res = await executePrune(h, { planId: plan.planId, paneIds: [p.paneId] }, () => NOW)
  return { record: res.results[0].record, h, order }
}

beforeEach(() => __resetPlans())

it('the record written before the close names the account (a second account, not the default)', async () => {
  const { record, h, order } = await run({ cwd: '/w/BirdBite', transcriptPath: '/t/felix.jsonl', accountProfileId: 'acct-2' })
  expect(record).toMatchObject({ paneId: 'felix', conversationId: 'c-felix', accountProfileId: 'acct-2', cwd: '/w/BirdBite' })
  expect(h.commitClosed).toHaveBeenCalledWith(expect.objectContaining({ accountProfileId: 'acct-2' }))
  expect(order).toEqual(['record', 'close'])
})

it('a codex pane records null (it holds no Claude account)', async () => {
  const { record } = await run({ cwd: '/w', transcriptPath: null, accountProfileId: null }, pane('zed', { kind: 'codex' }))
  expect(record).toMatchObject({ accountProfileId: null })
})

it('a host that reports no account writes none (a legacy-shaped record; resume resolves it by transcript)', async () => {
  const { record } = await run({ cwd: '/w', transcriptPath: null })
  expect(record).not.toHaveProperty('accountProfileId')
})
