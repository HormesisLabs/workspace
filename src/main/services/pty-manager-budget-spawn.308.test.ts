/**
 * 308 (3 Oct, PM Roboshop + PM): at 60 of 60 every agent-spawned pane (openClaudePane) was "wake deferred … origin=background"
 * and sat for hours. The retry pass reclaimed with human:0 (the archive sweep makes room only for HUMAN waiters), and the
 * slots that did free (a pane closed) were taken by later background wakes: a queued-input wake of an asleep pane calls
 * triggerDeferredAutoCommand directly, so whoever asked LAST won.
 *
 * Fixed: an explicit spawn is foreground demand (it reclaims like a human waiter, ranked after real human waiters and
 * before queued-input wakes), background waiters are served FIFO, and a held pane says "queued · budget full (N of N)".
 *
 * Driven through the real PTYManager (fake node-pty), read through visibleAgentStatus exactly as handlers.ts and
 * agent-list.ts compose it (the 298 harness).
 */
import { visibleAgentStatus, availabilityLabel } from '../../shared/agent-visible-status'
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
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
vi.mock('./claude-discovery', () => {
  const agentOwnsForeground = vi.fn(async () => false)
  return {
    agentResidencyObservation: vi.fn(async () => ({ state: 'unknown', takenAt: Date.now(), shellForeground: false })),
    findClaudeDescendantPid: vi.fn(async () => null),
    findAgentDescendantPid: vi.fn(async () => null),
    agentOwnsForeground,
    agentForegroundObservation: vi.fn(async () => ({ owned: false, takenAt: Date.now() })),
  }
})
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '',
}))

import { ptyManager } from './pty-manager'

const shown = (id: string) => visibleAgentStatus(ptyManager.getAgentStates()[id] ?? 'gone', false, ptyManager.getSession(id), undefined, Date.now())
/** How many PTYs created since `first` were typed `tag` (= that agent was launched). */
let first = 0
const launched = (tag: string) => ptyInstances.slice(first).filter(p => p.write.mock.calls.some(c => String(c[0]).includes(tag))).length
const ids: string[] = []
const live = (tag: string) => { const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: `claude --resume ${tag}` }); ids.push(id); return id }
/** An asleep pane (suspended to its journal) — what a queued-input wake revives. */
const asleep = (tag: string) => {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: `claude --resume ${tag}`, deferAutoCommand: true })
  ids.push(id); ptyManager.markSuspended(id); return id
}
/** workspace.openClaudePane: /api/panes creates the PTY as an explicit spawn. */
const spawn = (tag: string) => { const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: `claude ${tag}`, demand: 'spawn' }); ids.push(id); return id }
const budgetOf = async (n: number) => {
  const settings = await import('./settings')
  vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: n, idleSuspendMinutes: 0, scrollbackMB: 16 })
}

beforeEach(() => { first = ptyInstances.length; vi.useFakeTimers() })
afterEach(() => {
  ptyManager.setBudgetPrioritySource?.(null)
  ptyManager.setAgentBudgetReclaimer(null)
  ids.splice(0).forEach(id => ptyManager.kill(id))
  vi.useRealTimers(); vi.restoreAllMocks()
})

describe('308: an explicit spawn at the budget is foreground demand', () => {
  it('it reclaims like a human waiter (the archive sweep makes room) and starts, instead of waiting for hours', async () => {
    await budgetOf(2)
    const quiet = live('quiet-308'); live('busy-308')
    // The tab-store reclaimer: the archive policy suspends the least valuable idle pane — but only for foreground
    // demand, exactly as enforceLiveAgentBudget behaves at 60/60 when every incumbent is kept from the background.
    const reclaim = vi.fn(async (w: { human: number; spawn?: number }) => { if (w.human + (w.spawn ?? 0) > 0) ptyManager.kill(quiet) })
    ptyManager.setAgentBudgetReclaimer(reclaim)
    const s = spawn('fresh-308')
    expect(launched('fresh-308')).toBe(0)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(reclaim).toHaveBeenCalledWith(expect.objectContaining({ spawn: 1 }))
    await vi.advanceTimersByTimeAsync(2_000)
    expect(launched('fresh-308')).toBe(1)
    expect(ptyManager.budgetHold(s)).toBeNull()
  })

  it('a background wake (queued input to an asleep pane) still reclaims only as background', async () => {
    await budgetOf(1)
    live('inc-308')
    const reclaim = vi.fn(async () => {})
    ptyManager.setAgentBudgetReclaimer(reclaim)
    ptyManager.wakeSuspended(asleep('nap-308'))
    await vi.advanceTimersByTimeAsync(2_000)
    expect(reclaim).toHaveBeenCalled()
    for (const [w] of reclaim.mock.calls as unknown as Array<[{ human: number; spawn?: number }]>) expect(w).toEqual({ human: 0, spawn: 0, background: 1 })
  })
})

describe('308: who gets a freed slot', () => {
  it('a fresh spawn is not starved by a later queued-input wake: the spawn takes the freed slot', async () => {
    await budgetOf(1)
    const inc = live('inc-308')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    spawn('fresh-308')
    const nap = asleep('nap-308')
    ptyManager.kill(ids.splice(ids.indexOf(inc), 1)[0])
    // The wake arrives before the retry pass runs — before 308 it took the slot on the spot.
    expect(ptyManager.wakeSuspended(nap)).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(launched('fresh-308')).toBe(1)
    expect(launched('nap-308')).toBe(0)
  })

  it('FIFO among background waiters: the first asleep pane woken gets the slot, not a later wake', async () => {
    await budgetOf(1)
    const inc = live('inc-308')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const early = asleep('early-308')
    expect(ptyManager.wakeSuspended(early)).toBe(false)
    const late = asleep('late-308')
    ptyManager.kill(ids.splice(ids.indexOf(inc), 1)[0])
    expect(ptyManager.wakeSuspended(late)).toBe(false)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(launched('early-308')).toBe(1)
    expect(launched('late-308')).toBe(0)
    expect(ptyManager.budgetHold(late)).toMatchObject({ tier: 'background', position: 1 })
  })

  it('a real human waiter still goes first: a spawn queues behind a revealed pane', async () => {
    await budgetOf(1)
    const inc = live('inc-308')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const s = spawn('fresh-308')
    const shownPane = asleep('shown-308')
    expect(ptyManager.wakeSuspended(shownPane, 'human')).toBe(false)
    expect(ptyManager.budgetHold(shownPane)).toMatchObject({ tier: 'human', position: 1 })
    expect(ptyManager.budgetHold(s)).toMatchObject({ tier: 'spawn', position: 2 })
    ptyManager.kill(ids.splice(ids.indexOf(inc), 1)[0])
    await vi.advanceTimersByTimeAsync(2_000)
    expect(launched('shown-308')).toBe(1)
    expect(launched('fresh-308')).toBe(0)
  })
})

describe('308: a held pane says queued, budget full (N of N), never starting', () => {
  it('state queued with the budget it waits on; agents.list and the card read the same words', async () => {
    await budgetOf(2)
    live('a-308'); live('b-308')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const s = spawn('fresh-308')
    const status = shown(s)
    expect(status).toMatchObject({ state: 'queued', availability: 'launch-deferred', budget: { live: 2, budget: 2, position: 1 } })
    // Q2 (358): its place and level ("1st · normal"); 538's "in arrival order" is the default and says nothing.
    expect(availabilityLabel(status)).toBe('Queued · 1st · normal')
    expect(ptyManager.budgetHold(s)).toMatchObject({ live: 2, budget: 2, tier: 'spawn', position: 1 })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(shown(s).state).toBe('queued')
  })

  it('a label with no numbers (an older row) still says queued', () => {
    expect(availabilityLabel({ availability: 'launch-deferred' })).toBe('Queued · budget full')
    expect(availabilityLabel({ availability: 'suspended' })).toBe('Asleep')
    expect(availabilityLabel({})).toBeUndefined()
  })
})


describe('308 B: the human looked at a held pane (its map card): a human waiter, origin=human', () => {
  it('a background waiter the founder reveals moves ahead of a spawn and takes the next slot', async () => {
    await budgetOf(1)
    const inc = live('inc-308')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const s = spawn('fresh-308')
    const stuck = asleep('stuck-308')
    expect(ptyManager.wakeSuspended(stuck)).toBe(false)
    expect(ptyManager.budgetHold(stuck)).toMatchObject({ tier: 'background', position: 2 })
    expect(ptyManager.humanReveal(stuck)).toBe('queued')
    expect(ptyManager.budgetHold(stuck)).toMatchObject({ tier: 'human', position: 1 })
    expect(ptyManager.budgetHold(s)).toMatchObject({ tier: 'spawn', position: 2 })
    ptyManager.kill(ids.splice(ids.indexOf(inc), 1)[0])
    await vi.advanceTimersByTimeAsync(2_000)
    expect(launched('stuck-308')).toBe(1)
    expect(launched('fresh-308')).toBe(0)
  })

  it('with a free slot it starts at once; a pane that is not held is left alone', async () => {
    await budgetOf(2)
    live('inc-308')
    const nap = asleep('nap-308')
    expect(ptyManager.humanReveal(nap)).toBe('started')
    await vi.advanceTimersByTimeAsync(400)
    expect(launched('nap-308')).toBe(1)
    expect(ptyManager.humanReveal(nap)).toBe('none')
  })
})


describe('538: priority and aging share admission and queue positions', () => {
  it('a reviewer overtakes ordinary wakes and cannot be bypassed by a later wake', async () => {
    await budgetOf(1)
    const inc = live('inc-538')
    const ordinary = asleep('ordinary-538'), review = asleep('review-538')
    ptyManager.setBudgetPrioritySource?.(id => id === review ? 'reviewer' : 'fifo')
    ptyManager.wakeSuspended(ordinary)
    ptyManager.wakeSuspended(review)
    expect(ptyManager.budgetHold(review)).toMatchObject({ position: 1, priority: 'reviewer' })
    expect(ptyManager.budgetHold(ordinary)?.position).toBe(2)
    ptyManager.kill(ids.splice(ids.indexOf(inc), 1)[0])
    expect(ptyManager.wakeSuspended(ordinary)).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(launched('review-538')).toBe(1)
    expect(launched('ordinary-538')).toBe(0)
  })
  it('after ten minutes an ordinary waiter precedes newer priority work within its tier', async () => {
    await budgetOf(1)
    live('inc-538')
    const early = asleep('early-538')
    ptyManager.wakeSuspended(early)
    vi.setSystemTime(Date.now() + 10 * 60_000)
    const review = asleep('review-538')
    ptyManager.setBudgetPrioritySource?.(id => id === review ? 'reviewer' : 'fifo')
    ptyManager.wakeSuspended(review)
    expect(ptyManager.budgetHold(early)).toMatchObject({ position: 1, priority: 'aged' })
    expect(ptyManager.budgetHold(review)?.position).toBe(2)
  })
})

it('538: founder asks rank below reviewers, above FIFO, without crossing tiers', async () => {
  await budgetOf(1)
  live('inc-538')
  const ordinary = asleep('fifo-538'), ask = asleep('ask-538'), review = asleep('review-538')
  ptyManager.setBudgetPrioritySource(id => id === review ? 'reviewer' : id === ask ? 'founder-ask' : 'fifo')
  ptyManager.wakeSuspended(ordinary); ptyManager.wakeSuspended(ask); ptyManager.wakeSuspended(review)
  const fresh = spawn('spawn-538')
  expect([fresh, review, ask, ordinary].map(id => ptyManager.budgetHold(id)?.position)).toEqual([1, 2, 3, 4])
  ptyManager.humanReveal(ordinary)
  expect([ordinary, fresh, review, ask].map(id => ptyManager.budgetHold(id)?.position)).toEqual([1, 2, 3, 4])
})

// 328 S1: quota can change while 538 holds a launch in its budget queue.
describe('328: deferred account-wall admission', () => {
  it.each(['timer', 'prompt'] as const)('rechecks at the %s write boundary after queue release', async (boundary) => {
    const { setSpawnAdmission } = await import('./accounts/spawn-admission')
    await budgetOf(1)
    const inc = live('inc-boundary-328')
    const queued = spawn('fresh-boundary-328')
    await vi.advanceTimersByTimeAsync(400)
    ptyManager.kill(inc)
    const session = ptyManager.getSession(queued)!
    if (boundary === 'prompt') { session.shellIntegrated = true; session.shellPromptSeen = false }
    expect(ptyManager.triggerDeferredAutoCommand(queued, true)).toBe(true)
    setSpawnAdmission(() => ({ id: null, reason: 'Account at its wall' }))
    try {
      if (boundary === 'prompt') {
        // Feed the same OSC mark the real shell shim emits, through its registered data callback.
        const fake = ptyInstances.at(-1)! as unknown as { onData: ReturnType<typeof vi.fn> }
        fake.onData.mock.calls[0][0]('\x1b]133;A\x07')
      }
      await vi.advanceTimersByTimeAsync(400)
      expect(launched('fresh-boundary-328')).toBe(0)
      expect(session.pendingAutoCommand).toContain('fresh-boundary-328')
      setSpawnAdmission(null)
      await vi.advanceTimersByTimeAsync(16_000)
      expect(launched('fresh-boundary-328')).toBe(1)
    } finally { setSpawnAdmission(null) }
  })

  it('launches an unchanged usable account once after the budget slot frees', async () => {
    const { setSpawnAdmission } = await import('./accounts/spawn-admission')
    const admission = vi.fn(() => null)
    setSpawnAdmission(admission)
    try {
      await budgetOf(1)
      const inc = live('inc-usable-328')
      const queued = spawn('fresh-usable-328')
      await vi.advanceTimersByTimeAsync(400)
      expect(launched('fresh-usable-328')).toBe(0)
      ptyManager.kill(inc)
      await vi.advanceTimersByTimeAsync(16_000)
      expect(launched('fresh-usable-328')).toBe(1)
      expect(ptyManager.getSession(queued)?.pendingAutoCommand).toBeNull()
      expect(ptyManager.budgetHold(queued)).toBeNull()
      await vi.advanceTimersByTimeAsync(16_000)
      expect(launched('fresh-usable-328')).toBe(1)
    } finally { setSpawnAdmission(null) }
  })

  it('holds a newly walled account without typing, retries after recovery, and does not reserve a usable slot', async () => {
    const { setSpawnAdmission } = await import('./accounts/spawn-admission')
    await budgetOf(1)
    const notice = vi.spyOn(ptyManager, 'printNotice')
    const inc = live('inc-wall-328')
    const queued = spawn('fresh-wall-328')
    await vi.advanceTimersByTimeAsync(400)
    expect(launched('fresh-wall-328')).toBe(0)
    setSpawnAdmission(() => ({ id: null, reason: 'Account at its wall' }))
    try {
      ptyManager.kill(inc)
      // Exercise the real automatic retry pass, not only a direct trigger.
      await vi.advanceTimersByTimeAsync(16_000)
      expect(launched('fresh-wall-328')).toBe(0)
      expect(ptyManager.getSession(queued)?.pendingAutoCommand).toContain('fresh-wall-328')
      expect(notice).toHaveBeenCalledWith(queued, expect.stringContaining('Account at its wall'))
      ptyManager.triggerDeferredAutoCommand(queued, true)
      expect(notice).toHaveBeenCalledTimes(1)
      // A conversation resume may use the free slot, rather than waiting behind an unusable account.
      const resumed = asleep('32800000-0000-4000-8000-000000000001')
      expect(ptyManager.triggerDeferredAutoCommand(resumed, true)).toBe(true)
      await vi.advanceTimersByTimeAsync(400)
      expect(launched('--resume 32800000-0000-4000-8000-000000000001')).toBe(1)
      ptyManager.kill(resumed)
      setSpawnAdmission(null)
      await vi.advanceTimersByTimeAsync(16_000)
      expect(launched('fresh-wall-328')).toBe(1)
      expect(ptyManager.getSession(queued)?.pendingAutoCommand).toBeNull()
      await vi.advanceTimersByTimeAsync(16_000)
      expect(launched('fresh-wall-328')).toBe(1)
    } finally { setSpawnAdmission(null) }
  })

  it('preserves a deferred UUID resume with extra flags when the account is now walled', async () => {
    const { setSpawnAdmission } = await import('./accounts/spawn-admission')
    await budgetOf(1)
    const inc = live('inc-resume-328')
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume 32800000-0000-4000-8000-000000000002 --model sonnet', deferAutoCommand: true })
    ids.push(id)
    expect(ptyManager.triggerDeferredAutoCommand(id)).toBe(false)
    setSpawnAdmission(() => ({ id: null, reason: 'Account at its wall' }))
    try {
      ptyManager.kill(inc)
      expect(ptyManager.triggerDeferredAutoCommand(id, true)).toBe(true)
      await vi.advanceTimersByTimeAsync(400)
      expect(launched('--resume 32800000-0000-4000-8000-000000000002')).toBe(1)
    } finally { setSpawnAdmission(null) }
  })
})
