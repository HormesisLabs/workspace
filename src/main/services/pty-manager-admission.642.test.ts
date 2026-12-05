/**
 * 642 (PM ruling, 14 Nov): through the REAL pty-manager (the 451 r4 harness): while the memory admission gate holds
 * agent starts (critical pressure, or the recovery window after critical or a Jetsam event), an agent-requested spawn
 * and a background wake with nothing to deliver wait as budget waiters; the human's start, the human's reveal and a
 * wake that carries a message never do. Warn alone holds nothing here.
 */
import { transcriptHasSince } from './transcript-tail-token'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
// 278 r3: this file's fake Claude draws no screen. The Enter's composer evidence (claude-screen.ts) has its own tests
// (claude-screen.278, pty-manager-reassert.278); here it reads as present, so these tests keep testing their own gate.
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))

// (Mocks and helpers below are copied from pty-manager-draft-safe.test.ts.)
// WS-027 r7, end to end through the REAL pty-manager. A human's keys arrive via
// write() (the renderer's TERMINAL_WRITE funnel); another agent's message
// arrives via queueInput. The structural rule under test:
//  - a message is TYPED only into an untouched composer (no real key press
//    since Workspace last delivered to the pane);
//  - otherwise it parks, and is released only by the human ("Deliver now",
//    which inserts without an Enter) or by a Claude hook boundary
//    (takeInboxForHook), which hands it over without touching the composer.
// No probe from the review rounds may end with a relay typed onto a touched
// composer: each either stays parked or is delivered through the hook.

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) }, app: { getPath: () => '/tmp' } }))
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
  agentOwnsForeground: vi.fn(async () => true), // the agent is up
  agentForegroundObservation: vi.fn(async () => ({ owned: true, takenAt: Date.now() })),
  // The budget retry pass's census (r5's FIFO control runs it): unknown keeps every live agent counted.
  agentResidencyObservation: vi.fn(async () => ({ state: 'unknown', takenAt: Date.now(), shellForeground: false })),
}))
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '',
}))

// Lane 258: these Codex fixtures now supply the session/receipt evidence a
// real TUI provides; draft safety is still exercised through the real inbox.
// This suite drives fake time; provider disk IO belongs to the real-file receipt suite.
vi.mock('./agent-last-message', async original => ({ ...await original<typeof import('./agent-last-message')>(), readAgentLastMessage: async () => ({found:false,conversationId:null,reason:'draft fixture'}) }))
vi.mock('./codex-launch-receipt', async original => ({ ...(await original<typeof import('./codex-launch-receipt')>()), watchCodexLaunchReceipt: async () => ({confirm: async () => ({status:'confirmed'}),retryAllowed:true,setTypedAt() {},dispose() {}}) }))
vi.mock('./tab-store', () => ({tabStore: {findPaneBySessionId: () => ({leaf:{codexSessionId:'fixture'}})}}))

import { ptyManager } from './pty-manager'
import { setAgentAdmissionHold, setMemoryBudgetTarget } from './memory-budget'
import { availabilityLabel, budgetQueuedText, visibleAgentStatus } from '../../shared/agent-visible-status'
import { INITIAL_ADMISSION, agentAdmissionHolds, nextAdmission } from '../../shared/memory-admission'
import { INBOX } from './draft-inbox'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { PROMPT_WAIT_MAX_MS } from './shell-integration'

// The process table the 277 F1 verdict reads: the fake pty (pid 4242) is the pane's Claude itself.
vi.mock('./pane-claude-process', async (orig) => {
  const real = await orig<typeof import('./pane-claude-process')>()
  const table = real.parseProcessTable('4242 1 claude --resume S-own\n')
  return { ...real, readProcessTable: async () => table }
})



/** The gate at 10:50:20Z on 14 Nov: a critical sample (shared/memory-admission.ts), as the governor would set it. */
const criticalHolds = agentAdmissionHolds(nextAdmission(INITIAL_ADMISSION, { now: Date.parse('2026-11-14T10:50:20Z'), pressure: 'critical', lastJetsamAt: null }))
const warnHolds = agentAdmissionHolds(nextAdmission(INITIAL_ADMISSION, { now: Date.parse('2026-11-14T10:40:20Z'), pressure: 'warn', lastJetsamAt: null }))

describe('642: agent-requested agent starts wait on the memory admission gate; the human\'s never do', () => {
  beforeAll(async () => {
    await Promise.all([import('./agent-last-message'), import('./codex-launch-receipt'), import('./claude-discovery'), import('./conversation-tail')])
  }, 60_000)
  const ids: string[] = []
  let dir = ''
  let transcript = ''
  async function advance(ms: number) {
    await transcriptHasSince(transcript, '__test_flush_only__', 0)
    await vi.advanceTimersByTimeAsync(ms)
    await transcriptHasSince(transcript, '__test_flush_only__', 0)
    await vi.advanceTimersByTimeAsync(0)
  }
  beforeEach(async () => {
    vi.useFakeTimers()
    dir = mkdtempSync(join(tmpdir(), 'hw-642-pty-'))
    transcript = join(dir, 'S-own.jsonl')
    writeFileSync(transcript, '{"type":"system","subtype":"turn_duration"}\n')
    const settings = await import('./settings')
    vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 0, idleSuspendMinutes: 0, scrollbackMB: 16 })
  })
  afterEach(async () => {
    setAgentAdmissionHold([])
    setMemoryBudgetTarget(null)
    ids.splice(0).forEach((id) => ptyManager.kill(id))
    await advance(INBOX.sweepMs)
    ;(ptyManager as unknown as { draftInbox: { dispose(): void } }).draftInbox.dispose()
    vi.useRealTimers()
    vi.restoreAllMocks()
    rmSync(dir, { recursive: true, force: true })
  })

  /** A new agent pane as openClaudePane makes it (an explicit spawn), or as the UI makes it (the human's). */
  function spawned(opts: { human?: boolean } = {}) {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --model opus', demand: 'spawn', ...(opts.human ? { startedBy: 'human' as const } : {}) })
    ids.push(id)
    const pty = ptyInstances[ptyInstances.length - 1]
    // A fresh start gets its session id injected (`--session-id …`): match the flag this test gave it.
    return { id, launched: () => pty.write.mock.calls.some((c) => String(c[0]).includes('--model opus')) }
  }
  /** A pane as restore makes it, asleep with its resume deferred. */
  function asleep() {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume S-own', deferAutoCommand: true })
    ids.push(id)
    const pty = ptyInstances[ptyInstances.length - 1]
    ;(pty.onData.mock.calls[0][0] as (d: string) => void)('\x1b[?2004h')
    ptyManager.markSuspended(id)
    return { id, launched: () => pty.write.mock.calls.some((c) => String(c[0]).includes('claude --resume S-own')) }
  }
  const shown = (id: string) => visibleAgentStatus(ptyManager.getAgentStates()[id] ?? 'gone', false, ptyManager.getSession(id), undefined, Date.now())

  it('critical: an agent-requested spawn waits (its brief too), says why, and starts by itself when the gate opens', async () => {
    setAgentAdmissionHold(criticalHolds)
    const s = spawned()
    await advance(PROMPT_WAIT_MAX_MS + 1_000)
    expect(s.launched()).toBe(false)
    const hold = ptyManager.budgetHold(s.id)!
    expect(hold).toMatchObject({ tier: 'spawn', memory: true })
    expect(hold.admission).toMatch(/kernel memory pressure is critical; recovering from critical memory pressure at 10:50Z/)
    expect(budgetQueuedText(hold)).toMatch(/^memory admission closed: kernel memory pressure is critical/)
    // agents.list and the card: queued, with the existing memory wording (no new card text).
    const status = shown(s.id)
    expect(status).toMatchObject({ state: 'queued', availability: 'launch-deferred' })
    expect(status.budget?.admission).toBe(hold.admission)
    expect(availabilityLabel(status)).toMatch(/^Queued · .*memory red/)
    // Its brief does not lift the gate (it would for a background wake: that carries a message to an existing agent).
    const brief = ptyManager.queueInput(s.id, 'BRIEF-642 your task')
    await expect(brief.decided).resolves.toMatchObject({ parked: true })
    await advance(PROMPT_WAIT_MAX_MS + 1_000)
    expect(s.launched()).toBe(false)
    // The governor's next sample opens the gate and nudges the waiters.
    setAgentAdmissionHold([])
    ptyManager.nudgeBudgetWaiters()
    await advance(PROMPT_WAIT_MAX_MS + 1_000)
    expect(s.launched()).toBe(true)
    expect(ptyManager.budgetHold(s.id)).toBeNull()
  })

  it('warn: nothing holds agent starts (the gate holds them only at critical or in recovery)', async () => {
    expect(warnHolds).toEqual([])
    setAgentAdmissionHold(warnHolds)
    const s = spawned()
    await advance(PROMPT_WAIT_MAX_MS + 1_000)
    expect(s.launched()).toBe(true)
  })

  it('critical: the human\'s new agent starts at once; so does an asleep pane woken by a message; a wake with nothing to deliver waits', async () => {
    setAgentAdmissionHold(criticalHolds)
    const human = spawned({ human: true })
    await advance(PROMPT_WAIT_MAX_MS + 1_000)
    expect(human.launched()).toBe(true)
    const idle = asleep()
    expect(ptyManager.wakeSuspended(idle.id)).toBe(false)
    expect(ptyManager.budgetHold(idle.id)?.admission).toMatch(/critical/)
    const messaged = asleep()
    ptyManager.queueInput(messaged.id, 'RELAY-642 for an asleep pane')
    await advance(PROMPT_WAIT_MAX_MS + 1_000)
    expect(messaged.launched()).toBe(true)
    expect(idle.launched()).toBe(false)
    // The human reveals the held one: their ask, never held.
    expect(ptyManager.humanReveal(idle.id)).toBe('started')
  })
})
