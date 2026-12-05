import { describe, expect, it } from 'vitest'
import type { DeliverNowOutcome } from '../../../shared/inbox-outcome'
import type { HealthReport } from '../../../shared/workspace-health'
import { createHealthActions, type HealthActionDeps } from './actions'
import { aggregateDrafts, wakeHooksMissing, WAKE_HOOK_MISSING_MS, type HealthPane, type HealthSnapshot } from './invariants'
import { WorkspaceHealthService, type HealthSource } from './service'

// 452 (founder, 22 Oct: "any way without going through them manually?"): 14 panes had messages no hook could deliver,
// and Health's only action was "Jump to pane". Now one human click delivers every listed pane's waiting messages, each
// through that pane's own Deliver now (its gates), with one outcome per pane. Never an agent's: human only.

const NOW = 10_000_000
const since = NOW - WAKE_HOOK_MISSING_MS - 1
const pane = (n: number, over: Partial<HealthPane> = {}): HealthPane => ({
  paneId: `leaf-${n}`, sessionId: `pty-${n}`, tabId: 't', projectId: 'hw', group: null, title: `Agent ${n}`, kind: 'claude', state: 'idle',
  suspended: false, conversationId: 'c', spawnedAt: 0, agentStartedAt: 0, lastAgentOutputAt: 0, lastHumanInputAt: 0, blockedSince: null,
  stateSince: null, wakeHookMissing: { waiting: n, since, how: 'released' }, ...over,
})
const snap = (panes: HealthPane[]): HealthSnapshot => ({ now: NOW, bootAt: 0, panes, runs: [], interactions: [], terminals: null, notifications: null })

describe('452: Health offers one click for the waiting messages', () => {
  it('each finding: "Deliver waiting messages" for that pane, human only, a dry run first', () => {
    const [f] = wakeHooksMissing(snap([pane(18)]))
    expect(f.actions[0]).toEqual({ id: 'deliver-waiting:pty-18', kind: 'deliver-waiting', label: 'Deliver waiting messages', mutates: true, humanOnly: true, params: { sessionIds: ['pty-18'] } })
    expect(f.detail).toMatch(/every waiting message is typed as one message/)
  })

  it('the group row (more than 5 panes): "Deliver all waiting (N panes)" over every pane of the group', () => {
    const drafts = wakeHooksMissing(snap(Array.from({ length: 14 }, (_, i) => pane(i + 1))))
    const [group] = aggregateDrafts(drafts)
    expect(group.title).toBe('14 panes with messages waiting and no wake hook listening')
    expect(group.actions[0]).toMatchObject({ kind: 'deliver-waiting', label: 'Deliver all waiting (14 panes)', humanOnly: true, mutates: true })
    expect(group.actions[0].params?.sessionIds).toEqual(Array.from({ length: 14 }, (_, i) => `pty-${i + 1}`))
    expect(group.actions.slice(1).every((a) => a.kind === 'open-pane')).toBe(true)
  })

  it('a resumed pane whose wake hook never started is listed too, in its own words (Leo M., Yara S.)', () => {
    const [f] = wakeHooksMissing(snap([pane(1, { title: 'Yara S.', wakeHookMissing: { waiting: 1, since, how: 'resume' } })]))
    expect(f.title).toBe('1 message for Yara S. cannot wake it: it resumed, but its wake hook never started')
    expect(f.actions[0].kind).toBe('deliver-waiting')
  })
})

function deps(outcomes: Record<string, DeliverNowOutcome>, waiting: Record<string, number>, calls: string[]): HealthActionDeps {
  const no = () => { throw new Error('not used') }
  return {
    navigate: no, openOverlay: no, findPane: () => null, resumeRun: no, recoverRun: no, prune: no, findInteraction: no, paneActivity: () => null,
    deliver: no, nudgeRepaint: no, relaunch: no, continueInterrupted: no, interruptedTitle: () => null, hungTitle: () => null, restartHung: no, scratchGc: no, scratchCleanCopies: no,
    retirePreview: no, retireEnable: no, retireNow: no,
    waitingAt: (id) => (id in waiting ? { title: id.replace('pty', 'Agent'), waiting: waiting[id] } : null),
    deliverNow: async (id) => { calls.push(id); return outcomes[id] },
  }
}

describe('452: Deliver all waiting runs each pane\'s own Deliver now', () => {
  it('the dry run names every pane and its count and delivers nothing', async () => {
    const calls: string[] = []
    const host = createHealthActions(deps({}, { 'pty-1': 18, 'pty-2': 3, 'pty-3': 0 }, calls))
    const r = await host.deliverWaiting!(['pty-1', 'pty-2', 'pty-3', 'pty-gone'], false)
    expect(r).toMatchObject({ ok: true, applied: false })
    expect(r.summary).toBe('would deliver 21 waiting messages to 2 panes, each pane\'s as one typed message, only where its composer is empty and nothing is on screen to answer: Agent-1 (18), Agent-2 (3)')
    expect(calls).toEqual([])
  })

  it('apply: one Deliver now per pane, in turn, and one outcome per pane (a draft holds one, the rest go)', async () => {
    const calls: string[] = []
    const host = createHealthActions(deps({
      'pty-1': { outcome: 'delivered', count: 18, typedNoHook: { rest: 0 } },
      'pty-2': { outcome: 'held', reason: 'its composer has text in it (a draft)' },
      'pty-3': { outcome: 'delivered', count: 1, typedNoHook: { rest: 1 } },
    }, { 'pty-1': 18, 'pty-2': 3, 'pty-3': 2 }, calls))
    const r = await host.deliverWaiting!(['pty-1', 'pty-2', 'pty-3'], true)
    expect(calls).toEqual(['pty-1', 'pty-2', 'pty-3'])
    expect(r).toMatchObject({ ok: true, applied: true })
    expect(r.summary).toBe('delivered at 2 of 3 panes — Agent-1: delivered 18; Agent-2: held — The input contains a draft. Send or clear it in the agent before trying again.; Agent-3: delivered 1 (1 still waiting for its hooks)')
  })
})

describe('452: never an agent\'s action', () => {
  it('over MCP (not via the UI) the service refuses it; from the Health panel it runs', async () => {
    const calls: string[] = []
    const source: HealthSource = { base: async () => ({ snapshot: snap([pane(18)]), errors: [] }), enrich: async () => [] }
    const svc = new WorkspaceHealthService(source, createHealthActions(deps({ 'pty-18': { outcome: 'delivered', count: 18 } }, { 'pty-18': 18 }, calls)), { publish: (_r: HealthReport) => {}, toast: () => {} }, () => NOW)
    const evaluated = await svc.evaluate()
    const f = evaluated.findings.find((x) => x.code === 'wake-hook-missing')!
    const agent = await svc.act(f.id, 'deliver-waiting:pty-18', { apply: true, via: 'mcp' })
    expect(agent).toMatchObject({ ok: false, applied: false })
    expect(calls).toEqual([])
    const human = await svc.act(f.id, 'deliver-waiting:pty-18', { apply: true, via: 'ui' })
    expect(human).toMatchObject({ ok: true, applied: true })
    expect(calls).toEqual(['pty-18'])
  })
})
