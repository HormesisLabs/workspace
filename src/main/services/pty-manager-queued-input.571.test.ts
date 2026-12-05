/**
 * 571 (5 Nov, BirdBite PROD lead): reviewers spawned at 60/60 started 7 minutes later at an empty prompt, and nobody
 * was told. Their scrollback shows both agents up; the brief is what was lost. Two losses, both measured in main.log:
 *  - queueInput to a held pane answered 503 `agent-queued`, so the sender had to poll and resend;
 *  - a message that woke an asleep pane into a full budget waited out the 60 s readiness gate and died as
 *    "[inbox] message … not delivered: agent is queued", though the pane started by itself minutes later.
 * A held pane's message now waits in its inbox under `queued for a slot` and goes once, when the slot comes.
 * Driven through the real PTYManager and the real inbox (fake node-pty).
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) }, app: { getPath: () => '/tmp' } }))
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))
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
type FakePty = { write: ReturnType<typeof vi.fn>; onData: ReturnType<typeof vi.fn> }
const ptyInstances = (nodePty as unknown as { __ptyInstances: FakePty[] }).__ptyInstances
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentOwnsForeground: vi.fn(async () => true),
  agentForegroundObservation: vi.fn(async () => ({ owned: true, takenAt: Date.now() })),
  agentResidencyObservation: vi.fn(async () => ({ state: 'unknown', takenAt: Date.now(), shellForeground: false })),
}))
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '',
}))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => null } }))

import { ptyManager } from './pty-manager'
import { QUEUED_FOR_SLOT } from './draft-inbox'
import { PROMPT_WAIT_MAX_MS } from './shell-integration'

const ids: string[] = []
const typedInto = (from: number, tag: string) => ptyInstances.slice(from).reduce((n, p) => n + p.write.mock.calls.filter(c => String(c[0]).includes(tag)).length, 0)
const live = (tag: string) => { const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: `claude --resume ${tag}` }); ids.push(id); return id }
const spawn = (tag: string) => { const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: `claude ${tag}`, demand: 'spawn' }); ids.push(id); return id }
const asleep = (tag: string) => {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: `claude ${tag}`, deferAutoCommand: true })
  ids.push(id); ptyManager.markSuspended(id); return id
}
const budgetOf = async (n: number) => {
  const settings = await import('./settings')
  vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: n, idleSuspendMinutes: 0, scrollbackMB: 16 })
}

/** The launched agent draws its composer: bracketed paste on is what the readiness gate waits for. */
const agentDraws = async (from: number, tag: string) => {
  const pty = ptyInstances.slice(from).find(p => p.write.mock.calls.some(c => String(c[0]).includes(tag)))
  expect(pty, `no PTY was typed ${tag}`).toBeDefined()
  ;(pty!.onData.mock.calls[0][0] as (d: string) => void)('\x1b[?2004h')
  await vi.advanceTimersByTimeAsync(30_000)
}

let first = 0
beforeEach(() => { first = ptyInstances.length; vi.useFakeTimers() })
afterEach(async () => {
  ptyManager.setAgentBudgetReclaimer(null)
  ids.splice(0).forEach(id => ptyManager.kill(id))
  // Let the singleton inbox retire its empty sweep before replacing fake timers.
  await vi.advanceTimersByTimeAsync(1_000)
  vi.useRealTimers(); vi.restoreAllMocks()
})

describe('571: a message to a pane the budget holds', () => {
  it('parks as "queued for a slot", types nothing while held, and is delivered once when the slot frees', async () => {
    await budgetOf(1)
    const incumbent = live('inc-571')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const held = spawn('fresh-571')
    expect(ptyManager.budgetHold(held)).not.toBeNull()

    const handle = ptyManager.queueInput(held, 'BRIEF-571')
    await expect(handle.decided).resolves.toMatchObject({ parked: true, reason: QUEUED_FOR_SLOT })
    // Hours in the queue: never a 60 s failure, never a byte typed at the shell.
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(typedInto(first, 'BRIEF-571')).toBe(0)
    expect(ptyManager.getInboxItems(held)).toHaveLength(1)

    ptyManager.kill(incumbent)
    await vi.advanceTimersByTimeAsync(PROMPT_WAIT_MAX_MS + 1_000)
    expect(ptyManager.budgetHold(held)).toBeNull()
    expect(typedInto(first, 'fresh-571')).toBeGreaterThan(0)
    await agentDraws(first, 'fresh-571')
    expect(typedInto(first, 'BRIEF-571')).toBe(1)
    await expect(handle.delivery).resolves.toMatchObject({ typed: true })
    expect(ptyManager.getInboxItems(held)).toHaveLength(0)
  })

  it('a message that wakes an asleep pane into a full budget survives the wait (the log\'s "not delivered: agent is queued")', async () => {
    await budgetOf(1)
    const incumbent = live('inc-571b')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const nap = asleep('nap-571')

    const handle = ptyManager.queueInput(nap, 'WOKEN-571')
    await expect(handle.decided).resolves.toMatchObject({ parked: true, reason: QUEUED_FOR_SLOT })
    let settled: unknown = 'pending'
    handle.delivery.then((r) => { settled = r }, (e) => { settled = e })
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(settled).toBe('pending')
    expect(ptyManager.budgetHold(nap)).not.toBeNull()

    ptyManager.kill(incumbent)
    await vi.advanceTimersByTimeAsync(PROMPT_WAIT_MAX_MS + 1_000)
    await agentDraws(first, 'nap-571')
    expect(typedInto(first, 'WOKEN-571')).toBe(1)
    expect(settled).toMatchObject({ typed: true })
  })

  it('two messages keep their order and each goes once', async () => {
    await budgetOf(1)
    const incumbent = live('inc-571c')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const held = spawn('order-571')
    const a = ptyManager.queueInput(held, 'FIRST-571')
    const b = ptyManager.queueInput(held, 'SECOND-571')
    await a.decided
    await b.decided
    ptyManager.kill(incumbent)
    await vi.advanceTimersByTimeAsync(PROMPT_WAIT_MAX_MS + 1_000)
    await agentDraws(first, 'order-571')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(typedInto(first, 'FIRST-571')).toBe(1)
    expect(typedInto(first, 'SECOND-571')).toBe(1)
    const writes = ptyInstances.slice(first).flatMap(p => p.write.mock.calls.map(c => String(c[0])))
    expect(writes.findIndex(w => w.includes('FIRST-571'))).toBeLessThan(writes.findIndex(w => w.includes('SECOND-571')))
  })

  it('Deliver now on a held pane says it is held, not failed, and the message stays first in line', async () => {
    await budgetOf(1)
    live('inc-571e')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const held = spawn('click-571')
    await ptyManager.queueInput(held, 'CLICK-571').decided
    await expect(ptyManager.deliverInboxChecked(held)).resolves.toMatchObject({ outcome: 'held', reason: expect.stringContaining(QUEUED_FOR_SLOT) })
    expect(typedInto(first, 'CLICK-571')).toBe(0)
    expect(ptyManager.getInboxItems(held)).toHaveLength(1)
  })

  it('closing the held pane settles its waiting message: never delivered, never lost silently', async () => {
    await budgetOf(1)
    live('inc-571d')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const held = spawn('gone-571')
    const handle = ptyManager.queueInput(held, 'GONE-571')
    await handle.decided
    const outcome = handle.delivery.then(() => 'delivered', (e: Error) => e.message)
    ptyManager.kill(held)
    await vi.advanceTimersByTimeAsync(2_000)
    await expect(outcome).resolves.toMatch(/closed|not delivered/i)
    expect(typedInto(first, 'GONE-571')).toBe(0)
  })
})

it('641: admission immediately rearms every parked item for the new wake hook', async () => {
  await budgetOf(1)
  const incumbent = live('inc-641')
  ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
  const held = spawn('wake-641')
  const a = ptyManager.queueInput(held, 'FIRST-641')
  const b = ptyManager.queueInput(held, 'SECOND-641')
  await a.decided; await b.decided
  const internal = ptyManager as any
  const wake = vi.spyOn(internal.hookWake, 'kick').mockImplementation(() => {})
  vi.spyOn(internal, 'inboxHookRoute').mockImplementation((id: unknown) => id === held && !ptyManager.budgetHold(held) ? 'wake' : null)
  ptyManager.kill(incumbent)
  // Admission is an event, not dependent on a later inbox polling tick.
  expect(ptyManager.triggerDeferredAutoCommand(held, true)).toBe(true)
  expect(ptyManager.getInboxItems(held)).toHaveLength(2)
  for (const item of ptyManager.getInboxItems(held)) {
    expect(item.reason).not.toBe(QUEUED_FOR_SLOT)
    expect(item.paused).toBeUndefined()
    expect(item.viaHook).toBe(true)
  }
  expect(wake).toHaveBeenCalledWith(held)
  const handed = internal.draftInbox.takeForWake(held)
  expect(handed.map((x: any) => x.text)).toEqual(['FIRST-641', 'SECOND-641'])
  internal.draftInbox.settleWake(held, true)
  await Promise.all([a.delivery, b.delivery])
  expect(typedInto(first, 'FIRST-641')).toBe(0)
})

// 689 r3 (the agent's r2 review): 641 typed this brief into the empty composer without a click. Nothing is typed on its own
// now: with no wake hook it stays parked for a hook, the human's click, the one re-arm and the ten-minute report.
it.each([false, true])('641, 689 r3: resumed slot waiter with no wake hook is never typed on its own; draft=%s', async draft => {
  await budgetOf(1)
  const incumbent = live('inc-641-fallback')
  ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
  const held = spawn('--resume nohook-641')
  const brief = ptyManager.queueInput(held, 'FALLBACK-641')
  await brief.decided
  ptyManager.kill(incumbent)
  await vi.advanceTimersByTimeAsync(PROMPT_WAIT_MAX_MS + 1000)
  await agentDraws(first, 'nohook-641')
  const s = (ptyManager as any).sessions.get(held)
  const screen = { lines: ['─'.repeat(40), draft ? '❯ human text' : '❯ ', '─'.repeat(40)], cursorX: draft ? 12 : 2, cursorY: 1 }
  vi.spyOn(s.screen, 'readNow').mockReturnValue(screen)
  vi.spyOn(s.screen, 'read').mockResolvedValue(screen)
  if (draft) ptyManager.write(held, 'human text')
  let settled: unknown = 'pending'
  brief.delivery.then(r => { settled = r }, e => { settled = e })
  await vi.advanceTimersByTimeAsync(100_000)
  expect(typedInto(first, 'FALLBACK-641')).toBe(0)
  expect(settled).toBe('pending')
  expect(ptyManager.getInboxItems(held)).toEqual([expect.objectContaining({ viaHook: true })])
})
