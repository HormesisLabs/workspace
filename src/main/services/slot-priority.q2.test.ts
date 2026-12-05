/**
 * Q2 (358, the founder 4 Dec ~13:50Z: "Also agents must be able to have priorities no?"). On 4 Dec the site privacy
 * fix (deadline 14:00Z) had its owner's review-FAIL wake wait 25+ min behind NEWER spawns from other projects: the slot
 * queue ordered by tier (human > spawn > background wake) before anything else, so a wake ranked after every spawn
 * (`tmp/next191/FOLLOWUPS.md` "budget queue", 12:01Z). Now: the human's clicks, then urgent, normal, background; oldest
 * first within a level; a long wait raises a pane one level per SLOT_AGE_STEP_MS, so nothing starves.
 *
 * Driven through the real PTYManager (fake node-pty), read through visibleAgentStatus as the card reads it (308's harness).
 */
import { visibleAgentStatus, availabilityLabel, availabilityTitle } from '../../shared/agent-visible-status'
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
// The first spawn of a run reads the login-env cache from userData (no `app` in this mock): no cache here, as 308's runs
// get on their retry.
vi.mock('./login-env', async (orig) => ({ ...(await orig<typeof import('./login-env')>()), getCachedLoginEnv: () => null }))
vi.mock('node-pty', () => {
  const instances: Array<Record<string, unknown>> = []
  return {
    spawn: () => {
      const inst = { pid: 4242, write: vi.fn(), onData: vi.fn(), onExit: vi.fn(), resize: vi.fn(), kill: vi.fn() }
      instances.push(inst)
      return inst
    },
    __ptyInstances: instances,
  }
})
import * as nodePty from 'node-pty'
const ptyInstances = (nodePty as unknown as { __ptyInstances: Array<{ write: ReturnType<typeof vi.fn> }> }).__ptyInstances
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({
  agentResidencyObservation: vi.fn(async () => ({ state: 'unknown', takenAt: Date.now(), shellForeground: false })),
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentOwnsForeground: vi.fn(async () => false),
  agentForegroundObservation: vi.fn(async () => ({ owned: false, takenAt: Date.now() })),
}))
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '',
}))

import { ptyManager } from './pty-manager'

type Priority = { level: 'urgent' | 'normal' | 'background'; by?: string; why?: string; at?: number }
/** The Q2 surface, optional so this file runs (RED) on a base without it. */
const pm = ptyManager as unknown as {
  setShownByAgent?: (fn: ((id: string) => boolean) | null) => void
  setBudgetPrioritySource: (s: ((id: string) => 'fifo' | 'reviewer' | 'founder-ask' | 'human' | 'aged') | null, refresh?: () => Promise<void>, refreshSync?: () => void, lane?: ((id: string) => Priority | null) | null) => void
}
const shown = (id: string) => visibleAgentStatus(ptyManager.getAgentStates()[id] ?? 'gone', false, ptyManager.getSession(id), undefined, Date.now())
let first = 0
const launched = (tag: string) => ptyInstances.slice(first).filter(p => p.write.mock.calls.some(c => String(c[0]).includes(tag))).length
const ids: string[] = []
const live = (tag: string) => { const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: `claude --resume ${tag}` }); ids.push(id); return id }
/** An asleep pane (suspended to its journal): what a queued-input wake revives. */
const asleep = (tag: string, extra: Record<string, unknown> = {}) => {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: `claude --resume ${tag}`, deferAutoCommand: true, ...extra })
  ids.push(id); ptyManager.markSuspended(id); return id
}
/** queueInput to an asleep pane: the message wakes it (`delivery`) and its priority is bound to it (r2: to its inbox
 *  item, so it leaves with the message). Returns whether the agent started (false: it waits for a slot). */
const handles = new Map<string, Array<{ itemId: string }>>()
const messageWake = (id: string, priority?: Priority) => {
  const h = ptyManager.queueInput(id, `brief for ${id}`, priority ? { slotPriority: priority } as never : {})
  handles.set(id, [...(handles.get(id) ?? []), h])
  return !ptyManager.getSession(id)?.pendingAutoCommand
}
/** workspace.openClaudePane: an explicit spawn, with the priority its spawner asked for. */
const spawn = (tag: string, priority?: Priority) => {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: `claude ${tag}`, demand: 'spawn', ...(priority ? { priority } : {}) } as Parameters<typeof ptyManager.create>[0])
  ids.push(id); return id
}
const budgetOf = async (n: number) => {
  const settings = await import('./settings')
  vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: n, idleSuspendMinutes: 0, scrollbackMB: 16 })
}
const freeOne = (id: string) => ptyManager.kill(ids.splice(ids.indexOf(id), 1)[0])
const DEADLINE: Priority = { level: 'urgent', by: 'Lena T.', why: 'deadline 14:00Z', at: 0 }

beforeEach(() => { first = ptyInstances.length; vi.useFakeTimers(); handles.clear() })
afterEach(() => {
  pm.setBudgetPrioritySource(null)
  pm.setShownByAgent?.(null)
  ptyManager.setAgentBudgetReclaimer(null)
  ids.splice(0).forEach(id => ptyManager.kill(id))
  vi.useRealTimers(); vi.restoreAllMocks()
})

describe('Q2: an urgent wake goes ahead of normal spawns', () => {
  it('an urgent wake queued behind three NEWER normal spawns starts first (4 Dec: the privacy FAIL wake)', async () => {
    await budgetOf(1)
    const inc = live('inc-q2')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const owner = asleep('owner-q2')
    expect(messageWake(owner, DEADLINE)).toBe(false)
    await vi.advanceTimersByTimeAsync(60_000)
    spawn('s1-q2'); spawn('s2-q2'); spawn('s3-q2')
    expect(ptyManager.budgetHold(owner)).toMatchObject({ position: 1, level: 'urgent', by: 'Lena T.', why: 'deadline 14:00Z' })
    freeOne(inc)
    // The retry after a freed slot (a pass already running reschedules itself within 5 s).
    await vi.advanceTimersByTimeAsync(6_000)
    expect(launched('owner-q2')).toBe(1)
    expect(launched('s1-q2') + launched('s2-q2') + launched('s3-q2')).toBe(0)
  })

  it('an urgent wake that arrives AFTER three normal spawns still starts first', async () => {
    await budgetOf(1)
    const inc = live('inc-q2')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    spawn('s1-q2'); spawn('s2-q2'); spawn('s3-q2')
    await vi.advanceTimersByTimeAsync(60_000)
    const owner = asleep('owner-q2')
    messageWake(owner, DEADLINE)
    expect(ptyManager.budgetHold(owner)?.position).toBe(1)
    // The pane says its place and level on its card, and why and who set it in the card's title (and the queue list).
    expect(availabilityLabel(shown(owner))).toBe('Queued · 1st · urgent')
    expect(availabilityTitle(shown(owner))).toBe('Queued · 1st in line · urgent · deadline 14:00Z (Lena T.)')
    freeOne(inc)
    // The retry after a freed slot (a pass already running reschedules itself within 5 s).
    await vi.advanceTimersByTimeAsync(6_000)
    expect(launched('owner-q2')).toBe(1)
    expect(launched('s1-q2')).toBe(0)
  })

  it('an urgent spawn (openClaudePane priority) goes ahead of older normal spawns', async () => {
    await budgetOf(1)
    const inc = live('inc-q2')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    spawn('s1-q2'); spawn('s2-q2')
    await vi.advanceTimersByTimeAsync(60_000)
    const u = spawn('u-q2', DEADLINE)
    expect(ptyManager.budgetHold(u)).toMatchObject({ position: 1, tier: 'spawn', level: 'urgent' })
    freeOne(inc)
    // The retry after a freed slot (a pass already running reschedules itself within 5 s).
    await vi.advanceTimersByTimeAsync(6_000)
    expect(launched('u-q2')).toBe(1)
    expect(launched('s1-q2')).toBe(0)
  })
})

describe('Q2: a wake carrying a message ranks exactly like a spawn of its level', () => {
  it('an OLDER normal message wake (a FAIL brief) takes the freed slot before a newer normal spawn', async () => {
    await budgetOf(1)
    const inc = live('inc-q2')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const owner = asleep('owner-q2')
    messageWake(owner)
    await vi.advanceTimersByTimeAsync(30_000)
    const s = spawn('s1-q2')
    expect(ptyManager.budgetHold(owner)).toMatchObject({ position: 1, level: 'normal', tier: 'background' })
    expect(ptyManager.budgetHold(s)?.position).toBe(2)
    freeOne(inc)
    // The retry after a freed slot (a pass already running reschedules itself within 5 s).
    await vi.advanceTimersByTimeAsync(6_000)
    expect(launched('owner-q2')).toBe(1)
    expect(launched('s1-q2')).toBe(0)
  })

  it("a lane's FAIL wake ranks with that lane's spawns: the lane's level, oldest first, ahead of other projects' normal spawns", async () => {
    await budgetOf(1)
    const inc = live('inc-q2')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const other1 = spawn('other1-q2')
    const owner = asleep('owner-q2')
    const lanePanes = new Set<string>([owner])
    pm.setBudgetPrioritySource(() => 'fifo', undefined, undefined, id => lanePanes.has(id) ? { level: 'urgent', by: 'lane 358/privacy', why: 'deadline 14:00Z' } : null)
    await vi.advanceTimersByTimeAsync(20_000)
    messageWake(owner)
    await vi.advanceTimersByTimeAsync(20_000)
    const reviewer = spawn('reviewer-q2'); lanePanes.add(reviewer)
    const other2 = spawn('other2-q2')
    expect([owner, reviewer, other1, other2].map(id => ptyManager.budgetHold(id)?.position)).toEqual([1, 2, 3, 4])
    expect(ptyManager.budgetHold(owner)).toMatchObject({ level: 'urgent', by: 'lane 358/privacy' })
    freeOne(inc)
    // The retry after a freed slot (a pass already running reschedules itself within 5 s).
    await vi.advanceTimersByTimeAsync(6_000)
    expect(launched('owner-q2')).toBe(1)
    expect(launched('other1-q2')).toBe(0)
  })

  it('a wake with nothing to deliver (restore, reconciliation) stays background: a normal spawn goes first', async () => {
    await budgetOf(1)
    live('inc-q2')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const nap = asleep('nap-q2')
    ptyManager.wakeSuspended(nap)
    const s = spawn('s1-q2')
    expect(ptyManager.budgetHold(s)?.position).toBe(1)
    expect(ptyManager.budgetHold(nap)).toMatchObject({ position: 2, level: 'background' })
  })

  it('a permanent or monitor agent waits at background by default, even with a message; an explicit level overrides it', async () => {
    await budgetOf(1)
    live('inc-q2')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const perma = asleep('perma-q2', { slotDefault: 'background' })
    messageWake(perma)
    const plain = asleep('plain-q2')
    messageWake(plain)
    expect(ptyManager.budgetHold(perma)).toMatchObject({ position: 2, level: 'background' })
    expect(ptyManager.budgetHold(plain)?.position).toBe(1)
    messageWake(perma, { level: 'normal', by: 'Lena T.' })
    expect(ptyManager.budgetHold(perma)).toMatchObject({ position: 1, level: 'normal', by: 'Lena T.' })
  })

  it('a lower ask never lowers a pending urgent one; the level is spent when the agent launches', async () => {
    await budgetOf(1)
    const inc = live('inc-q2')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const owner = asleep('owner-q2')
    messageWake(owner, DEADLINE)
    messageWake(owner, { level: 'background', by: 'someone' })
    expect(ptyManager.budgetHold(owner)).toMatchObject({ level: 'urgent', by: 'Lena T.' })
    freeOne(inc)
    // The retry after a freed slot (a pass already running reschedules itself within 5 s).
    await vi.advanceTimersByTimeAsync(6_000)
    expect(launched('owner-q2')).toBe(1)
    expect((ptyManager.getSession(owner) as { slotAsks?: unknown } | undefined)?.slotAsks).toBeUndefined()
  })
})

describe('Q2: ageing, so nothing starves', () => {
  it('a background wake ages up and starts within one step (10 min) under a steady stream of new normal spawns', async () => {
    await budgetOf(1)
    let running = live('inc-q2')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const nap = asleep('nap-q2')
    ptyManager.wakeSuspended(nap)
    let startedAt: number | null = null
    const t0 = Date.now()
    for (let minute = 1; minute <= 30 && startedAt === null; minute++) {
      spawn(`stream${minute}-q2`)
      await vi.advanceTimersByTimeAsync(60_000 - 6_000)
      // One slot frees a minute: the running agent closes.
      const before = ptyInstances.length
      freeOne(running)
      await vi.advanceTimersByTimeAsync(6_000)
      if (launched('nap-q2')) { startedAt = Date.now(); break }
      // Whoever took the slot is the next to close.
      const next = ids.find(id => ptyManager.getSession(id) && !ptyManager.budgetHold(id) && !ptyManager.getSession(id)?.pendingAutoCommand)
      expect(ptyInstances.length).toBe(before)
      running = next!
    }
    expect(startedAt).not.toBeNull()
    expect(startedAt! - t0).toBeLessThanOrEqual(11 * 60_000)
    expect(startedAt! - t0).toBeGreaterThanOrEqual(10 * 60_000)
  })

  it('its place says it was raised by waiting', async () => {
    await budgetOf(1)
    live('inc-q2')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const nap = asleep('nap-q2')
    ptyManager.wakeSuspended(nap)
    await vi.advanceTimersByTimeAsync(12 * 60_000)
    expect(ptyManager.budgetHold(nap)).toMatchObject({ level: 'normal', raised: 1 })
    expect(availabilityLabel(shown(nap))).toBe('Queued · 1st · normal')
    expect(availabilityTitle(shown(nap))).toBe('Queued · 1st in line · normal · waited 12 min')
  })
})

describe("Q2: the human's click still goes first", () => {
  it('a pane the human reveals (or Start next) starts ahead of an urgent wake', async () => {
    await budgetOf(1)
    const inc = live('inc-q2')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const owner = asleep('owner-q2')
    messageWake(owner, DEADLINE)
    const mine = asleep('mine-q2')
    ptyManager.wakeSuspended(mine)
    expect(ptyManager.humanReveal(mine)).toBe('queued')
    expect(ptyManager.budgetHold(mine)).toMatchObject({ position: 1, tier: 'human' })
    expect(availabilityLabel(shown(mine))).toBe('Queued · 1st · yours')
    expect(availabilityTitle(shown(mine))).toBe('Queued · 1st in line · requested by you')
    expect(ptyManager.budgetHold(owner)?.position).toBe(2)
    freeOne(inc)
    // The retry after a freed slot (a pass already running reschedules itself within 5 s).
    await vi.advanceTimersByTimeAsync(6_000)
    expect(launched('mine-q2')).toBe(1)
    expect(launched('owner-q2')).toBe(0)
  })
})

describe('Q2 r2: review fixes', () => {
  it('review 2: two human clicks keep the order he made them in, whatever their levels and earlier waits', async () => {
    await budgetOf(1)
    live('inc-q2')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const urgent = asleep('urgent-q2')
    messageWake(urgent, DEADLINE)
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    const plain = asleep('plain-q2')
    messageWake(plain)
    // He clicks the normal one first, then the urgent one that had waited 15 min longer.
    expect(ptyManager.humanReveal(plain)).toBe('queued')
    expect(ptyManager.humanReveal(urgent)).toBe('queued')
    expect([ptyManager.budgetHold(plain)?.position, ptyManager.budgetHold(urgent)?.position]).toEqual([1, 2])
  })

  it("review 3: a pane on screen only because an agent activated its tab is no human request; the human's own view is", async () => {
    await budgetOf(1)
    live('inc-q2')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const urgent = asleep('urgent-q2')
    messageWake(urgent, DEADLINE)
    const shownByAgent = asleep('agent-shown-q2')
    pm.setShownByAgent?.(id => id === shownByAgent)
    ptyManager.setSessionVisible(shownByAgent, true)
    expect(ptyManager.budgetHold(shownByAgent)).toMatchObject({ tier: 'background', position: 2 })
    expect(ptyManager.budgetHold(urgent)?.position).toBe(1)
    const humanShown = asleep('human-shown-q2')
    ptyManager.setSessionVisible(humanShown, true)
    expect(ptyManager.budgetHold(humanShown)).toMatchObject({ tier: 'human', position: 1 })
  })

  it('review 4: a withdrawn urgent message takes its level with it; older normal work is ahead again', async () => {
    await budgetOf(1)
    live('inc-q2')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const older = asleep('older-q2')
    messageWake(older)
    await vi.advanceTimersByTimeAsync(60_000)
    const owner = asleep('owner-q2')
    messageWake(owner)
    messageWake(owner, DEADLINE)
    expect(ptyManager.budgetHold(owner)).toMatchObject({ position: 1, level: 'urgent', why: 'deadline 14:00Z' })
    const urgentItem = handles.get(owner)![1].itemId
    expect(ptyManager.withdrawInboxItem(owner, { itemId: urgentItem }, 'sender')).toMatchObject({ ok: true })
    await vi.advanceTimersByTimeAsync(0)
    const hold = ptyManager.budgetHold(owner)
    expect(hold).toMatchObject({ position: 2, level: 'normal' })
    expect(hold?.why).toBeUndefined()
    expect(ptyManager.budgetHold(older)?.position).toBe(1)
  })

  it('round 2 (emergency): an urgent wake is foreground reclaim demand at once, like a spawn, and says it is urgent (it may sleep an agent idle under 5 min); a normal wake is the queued kind, a second later, and never does', async () => {
    await budgetOf(1)
    live('inc-q2')
    const reclaim = vi.fn(async (_d: { human: number; spawn: number; background: number; urgent?: number }) => {})
    ptyManager.setAgentBudgetReclaimer(reclaim)
    const plain = asleep('plain-q2')
    messageWake(plain)
    await vi.advanceTimersByTimeAsync(0)
    expect(reclaim).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(reclaim).toHaveBeenLastCalledWith({ human: 0, spawn: 0, background: 1 })
    await vi.advanceTimersByTimeAsync(20_000)
    reclaim.mockClear()
    const owner = asleep('owner-q2')
    messageWake(owner, DEADLINE)
    await vi.advanceTimersByTimeAsync(0)
    // Counted as foreground (spawn) demand, now and every 5 s, and named urgent: the sweep may sleep an agent idle under
    // the 5 min floor for it (T-NGNM32; the sweep's side: slot-urgent.q2.test.ts).
    expect(reclaim).toHaveBeenCalledWith({ human: 0, spawn: 1, background: 2, urgent: 1 })
    reclaim.mockClear()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(reclaim).toHaveBeenCalledWith({ human: 0, spawn: 1, background: 2, urgent: 1 })
  })
})

describe('Q2 r2: the Sonnet first pass (REVIEW-Q2-SONNET.md) and the PM rulings', () => {
  const step = async () => { await vi.advanceTimersByTimeAsync(6_000) }
  it('P1: a message to a pane ALREADY waiting (a no-message wake) ranks it like a spawn: the 4 Dec starvation', async () => {
    await budgetOf(1)
    const inc = live('inc-p1')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const owner = asleep('owner-p1')
    ptyManager.wakeSuspended(owner, 'background') // restore / reconciliation wake: nothing to deliver
    expect(ptyManager.budgetHold(owner)).toMatchObject({ level: 'background' })
    await vi.advanceTimersByTimeAsync(60_000)
    spawn('s1-p1'); spawn('s2-p1')
    ptyManager.queueInput(owner, 'REVIEW FAIL: fix these lines').delivery.catch(() => {})
    expect(ptyManager.budgetHold(owner)).toMatchObject({ level: 'normal', position: 1 })
    freeOne(inc); await step()
    expect(launched('owner-p1')).toBe(1)
  })

  it('P1, its level: a message asking urgent raises an already-waiting pane to urgent, ahead of older normal spawns', async () => {
    await budgetOf(1)
    live('inc-p1u')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    spawn('s1-p1u')
    const owner = asleep('owner-p1u')
    ptyManager.wakeSuspended(owner, 'background')
    expect(ptyManager.budgetHold(owner)).toMatchObject({ level: 'background', position: 2 })
    messageWake(owner, DEADLINE)
    expect(ptyManager.budgetHold(owner)).toMatchObject({ level: 'urgent', position: 1, by: 'Lena T.' })
  })

  it('ruling (a), P2: a lower message ask never demotes an urgent lane pane; only a set level lowers it', async () => {
    await budgetOf(1)
    live('inc-p2')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const owner = asleep('owner-p2')
    pm.setBudgetPrioritySource(() => 'fifo', undefined, undefined, id => (id === owner ? DEADLINE : null))
    messageWake(owner)
    expect(ptyManager.budgetHold(owner)?.level).toBe('urgent')
    messageWake(owner, { level: 'background', by: 'Monitor' })
    messageWake(owner, { level: 'normal', by: 'Oscar B.' })
    expect(ptyManager.budgetHold(owner)).toMatchObject({ level: 'urgent', by: 'Lena T.' })
  })

  it('ruling (b): a dropped queued start takes its asked levels with it; a later, unrelated wake inherits none', async () => {
    await budgetOf(1)
    live('inc-b')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const s = spawn('s-b', DEADLINE)
    expect(ptyManager.budgetHold(s)?.level).toBe('urgent')
    expect(ptyManager.dropQueuedStart(s)).toBe(true)
    ptyManager.wakeSuspended(s, 'background') // e.g. a reconciliation wake, hours later
    expect(ptyManager.budgetHold(s)).toMatchObject({ level: 'background' })
    expect(ptyManager.budgetHold(s)?.by).toBeUndefined()
  })

  it('P3: a level raised just as a slot frees starts exactly that one; the others keep their places', async () => {
    await budgetOf(1)
    const inc = live('inc-p3')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const raised = new Set<string>()
    pm.setBudgetPrioritySource(() => 'fifo', undefined, undefined, id => (raised.has(id) ? DEADLINE : null))
    const a = spawn('a-p3'), b = spawn('b-p3'), c = spawn('c-p3')
    freeOne(inc)
    raised.add(c); ptyManager.nudgeBudgetWaiters() // workspace.agents.priority on c
    await step()
    expect([launched('a-p3'), launched('b-p3'), launched('c-p3')]).toEqual([0, 0, 1])
    expect(ptyManager.budgetHold(a)?.position).toBe(1)
    expect(ptyManager.budgetHold(b)?.position).toBe(2)
  })
})

describe('Q2 r3: review R2', () => {
  it('item 1: an urgent SPAWN carries the urgent allowance too, and every waiter is counted once', async () => {
    await budgetOf(1)
    live('inc-r3')
    const reclaim = vi.fn(async (_d: { human: number; spawn: number; background: number; urgent?: number }) => {})
    ptyManager.setAgentBudgetReclaimer(reclaim)
    spawn('urgent-spawn-r3', DEADLINE)
    await vi.advanceTimersByTimeAsync(0)
    expect(reclaim).toHaveBeenLastCalledWith({ human: 0, spawn: 1, background: 0, urgent: 1 })
    const owner = asleep('owner-r3')
    messageWake(owner, DEADLINE)
    await vi.advanceTimersByTimeAsync(0)
    expect(reclaim).toHaveBeenLastCalledWith({ human: 0, spawn: 2, background: 1, urgent: 2 })
    spawn('normal-spawn-r3')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(reclaim).toHaveBeenLastCalledWith({ human: 0, spawn: 3, background: 1, urgent: 2 })
  })
})

describe('Q2b: review R3', () => {
  it('an urgent waiter is owed ONE agent below the floor: once a reclaim slept it, the next reclaims ask at the floor (it stays foreground demand)', async () => {
    await budgetOf(1)
    live('inc-q2b')
    const reclaim = vi.fn(async (_d: { human: number; spawn: number; background: number; urgent?: number }) => ({ underFloor: 1 }))
    ptyManager.setAgentBudgetReclaimer(reclaim)
    spawn('urgent-spawn-q2b', DEADLINE)
    await vi.advanceTimersByTimeAsync(0)
    expect(reclaim).toHaveBeenLastCalledWith({ human: 0, spawn: 1, background: 0, urgent: 1 })
    // The incumbent is still live (the slot went to someone first, or the fleet was over budget): the floor frees the rest.
    reclaim.mockClear()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(reclaim).toHaveBeenLastCalledWith({ human: 0, spawn: 1, background: 0 })
    // A second urgent waiter is owed its own.
    spawn('urgent-spawn2-q2b', DEADLINE)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(reclaim).toHaveBeenCalledWith({ human: 0, spawn: 2, background: 0, urgent: 1 })
  })
})

describe('Q2b r5: review R4', () => {
  // The reviewer's probe (358/Q2-R4-held-waiter.probe.txt), plus the hold lifting.
  it('a memory-held urgent spawn is never charged for the eligible urgent wake behind it; once the hold lifts it is owed its own', async () => {
    const { setAgentAdmissionHold } = await import('./memory-budget')
    const { agentAdmissionHolds, nextAdmission, INITIAL_ADMISSION } = await import('../../shared/memory-admission')
    await budgetOf(3)
    const incumbents = [live('one-r5'), live('two-r5'), live('three-r5')]
    await budgetOf(1)
    const owner = asleep('eligible-r5')
    setAgentAdmissionHold(agentAdmissionHolds(nextAdmission(INITIAL_ADMISSION, { now: Date.now(), pressure: 'critical', lastJetsamAt: null })))
    try {
      const held = spawn('held-urgent-r5', DEADLINE)
      expect(ptyManager.budgetHold(held)?.admission).toBeTruthy()
      messageWake(owner, DEADLINE)
      const draws: number[] = []
      ptyManager.setAgentBudgetReclaimer(async (demand) => {
        draws.push(demand.urgent ?? 0)
        if (demand.urgent && incumbents.length) freeOne(incumbents.shift()!)
        return { underFloor: demand.urgent ?? 0 }
      })
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(5000)
      expect(draws).toEqual([1, 0])
      setAgentAdmissionHold([])
      await vi.advanceTimersByTimeAsync(5000)
      expect(draws.at(-1), 'the spawn, no longer held, is owed its own').toBe(1)
    } finally { setAgentAdmissionHold([]) }
  })
})
