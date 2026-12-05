import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentNotice } from '../../shared/agent-notification-policy'

/**
 * 489 s2 (the agent, 25 Oct): the founder's learned "Not a question" rules (c) are listed with Undo, (d) lapse after 14 of
 * his days of use unless a new click renews them, and (e) are readable per pane. Through the real reroute module with
 * the founder's settings, usage clock and tab store mocked, and a real attention journal on disk.
 */
const DAY = 86_400_000
const LEARNED = Date.parse('2026-10-24T17:03:27.850Z')
const h = vi.hoisted(() => ({ dir: '', days: [] as string[], learned: [] as Array<{ agent: string; kind: string; at: number; label?: string }>, ipc: new Map<string, (...a: unknown[]) => unknown>() }))
vi.mock('electron', () => ({ app: { getPath: () => h.dir }, ipcMain: { handle: (ch: string, fn: (...a: unknown[]) => unknown) => { h.ipc.set(ch, fn) } } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }))
vi.mock('./pty-manager', () => ({ ptyManager: { queueInput: vi.fn() } }))
vi.mock('./lead-ownership', () => ({ leadOfPane: () => null }))
vi.mock('./usage-days', () => ({ founderActiveDays: () => ({ days: () => h.days }) }))
vi.mock('./tab-store', () => ({ tabStore: {
  listActiveAgentPanes: () => [],
  findPaneById: (id: string) => id === 'p-isaac' ? { tabId: 't-isaac', leaf: { id } } : null,
  getTabDisplayName: (tabId: string) => tabId === 't-isaac' ? 'Isaac Y. (2) — Release card poster' : undefined,
} }))
vi.mock('./settings', () => ({
  getNeedsYouLearnedSync: () => h.learned,
  addNeedsYouLearned: async (r: { agent: string; kind: string }, now = Date.now()) => { h.learned = [...h.learned.filter(x => !(x.agent === r.agent && x.kind === r.kind)), { ...r, at: now }] },
  removeNeedsYouLearned: async (r: { agent: string; kind: string }) => { const n = h.learned.length; h.learned = h.learned.filter(x => !(x.agent === r.agent && x.kind === r.kind)); return h.learned.length < n },
}))

const { verdictFor, learnedRules, forgetLearnedNotAsk, learnNotAQuestion } = await import('./needs-you-reroute')
const { notAQuestionAction } = await import('../../shared/needs-you-class')
const { localDay } = await import('./transcript-archive/active-days')
const { registerNeedsYouLearnedIpc } = await import('./needs-you-learned-ipc')
const { IPC } = await import('../../shared/ipc-channels')

const STOP = 'question:claude-hook:stop'
const turnEnd = (paneId = 'p-isaac'): AgentNotice => ({ kind: 'question', paneId, sessionId: `s-${paneId}`, sourceEvent: 'claude-hook:stop', turnWait: { kind: 'question', summary: 'Which?', rule: 'r' } as never, humanRequest: { basis: 'founder-route', reason: 'no owner' } })
const demoted = (n = turnEnd()) => verdictFor(n, {})?.rule === 'learned:not-a-question'
/** `n` days of use after the rule was learned (consecutive calendar days from the next one). */
const usedDays = (n: number, from = LEARNED) => Array.from({ length: n }, (_, i) => localDay(from + (i + 1) * DAY))
const journal = (events: object[]) => {
  mkdirSync(join(h.dir, 'attention'), { recursive: true })
  writeFileSync(join(h.dir, 'attention', 'interrupts-2026-10-25.jsonl'), events.map(e => JSON.stringify(e)).join('\n') + '\n')
}

beforeEach(() => {
  h.dir = mkdtempSync(join(tmpdir(), 'hw-489s2-')); h.days = []; h.ipc.clear()
  h.learned = [{ agent: 'pane:p-isaac', kind: STOP, at: LEARNED }]
  vi.useFakeTimers(); vi.setSystemTime(LEARNED + 40 * DAY)
})
afterEach(() => { vi.useRealTimers(); rmSync(h.dir, { recursive: true, force: true }) })

describe('489 s2 (d): a rule lapses after 14 of the founder\'s days of use', () => {
  it('13 days of use after it was learned it still acts; at 14 it does not', () => {
    h.days = usedDays(13)
    expect(demoted()).toBe(true)
    expect(learnedRules()[0]).toMatchObject({ active: true, activeDaysLeft: 1 })
    h.days = usedDays(14)
    expect(demoted()).toBe(false)
    expect(learnedRules()[0]).toMatchObject({ active: false, activeDaysLeft: 0, inert: false })
  })

  it('days he did not use Workspace do not count: 40 calendar days with 3 days of use leave 11', () => {
    h.days = usedDays(3)
    expect(demoted()).toBe(true)
    expect(learnedRules()[0].activeDaysLeft).toBe(11)
  })

  it('a new click on the same agent × kind renews it; a rule doing its job does not', async () => {
    h.days = usedDays(14)
    expect(demoted()).toBe(false)
    await learnNotAQuestion(notAQuestionAction('pane:p-isaac', STOP, 'k'), vi.fn())
    expect(demoted()).toBe(true)
    expect(learnedRules()[0]).toMatchObject({ active: true, activeDaysLeft: 14 })
  })
})

describe('489 s2 (c): the list Settings shows', () => {
  it('newest first, named by the tab; an explicit kind is listed as inert; counts what it hid since it was learned', () => {
    h.learned = [
      { agent: 'pane:p-isaac', kind: STOP, at: LEARNED },
      { agent: 'pane:9320776d-38b9-423e-826d-db61cfbbfc06', kind: 'escalation:tasks-escalate', at: Date.parse('2026-10-09T10:19:23.304Z') },
    ]
    journal([
      { at: LEARNED - 1000, kind: 'suppressed', key: 'before', source: STOP, rule: 'learned:not-a-question', agent: 'pane:p-isaac' },
      { at: LEARNED + 1000, kind: 'suppressed', key: 'a', source: STOP, rule: 'learned:not-a-question', agent: 'pane:p-isaac' },
      { at: LEARNED + 2000, kind: 'suppressed', key: 'b', source: STOP, rule: 'learned:not-a-question', agent: 'pane:p-isaac' },
      { at: LEARNED + 3000, kind: 'suppressed', key: 'other', source: STOP, rule: 'learned:not-a-question', agent: 'pane:p-other' },
      { at: LEARNED + 4000, kind: 'shown', key: 'x', source: STOP, rule: 'r' },
    ])
    const [isaac, bigLead] = learnedRules()
    expect(isaac).toMatchObject({ name: 'Isaac Y. (2) — Release card poster', kindLabel: 'Questions it ends a turn on', active: true, inert: false, hidden: 2, lastHiddenAt: LEARNED + 2000 })
    expect(bigLead).toMatchObject({ name: 'pane 9320776d', kindLabel: 'Escalations', active: false, inert: true, hidden: 0 })
  })

  it("Undo removes the rule, and the agent's next turn-end question asks again", async () => {
    expect(demoted()).toBe(true)
    expect(await forgetLearnedNotAsk('pane:p-isaac', STOP)).toBe(true)
    expect(learnedRules()).toEqual([])
    expect(demoted()).toBe(false)
    expect(await forgetLearnedNotAsk('pane:p-isaac', STOP)).toBe(false)
  })

  it('the IPC lists the rules and undoes one; a malformed Undo changes nothing', async () => {
    registerNeedsYouLearnedIpc()
    expect(await h.ipc.get(IPC.NEEDS_YOU_LEARNED_LIST)!({})).toHaveLength(1)
    expect(await h.ipc.get(IPC.NEEDS_YOU_LEARNED_FORGET)!({}, { agent: 7 })).toEqual({ ok: false })
    expect(h.learned).toHaveLength(1)
    expect(await h.ipc.get(IPC.NEEDS_YOU_LEARNED_FORGET)!({}, { agent: 'pane:p-isaac', kind: STOP })).toEqual({ ok: true })
    expect(h.learned).toEqual([])
  })
})

describe('489 s2 (e): a pane reads its own rules', () => {
  it('paneId narrows the list to that pane', () => {
    h.learned.push({ agent: 'pane:p-other', kind: STOP, at: LEARNED })
    expect(learnedRules({ paneId: 'p-other' }).map(r => r.agent)).toEqual(['pane:p-other'])
    expect(learnedRules()).toHaveLength(2)
  })
})
