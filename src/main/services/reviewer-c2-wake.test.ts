/**
 * 571 (5 Nov, BirdBite PROD lead): reviewers spawned at 60/60 started 7 minutes later at an empty prompt, and nobody
 * was told. Their scrollback shows both agents up; the brief is what was lost. Two losses, both measured in main.log:
 *  - queueInput to a held pane answered 503 `agent-queued`, so the sender had to poll and resend;
 *  - a message that woke an asleep pane into a full budget waited out the 60 s readiness gate and died as
 *    "[inbox] message … not delivered: agent is queued", though the pane started by itself minutes later.
 * A held pane's message now waits in its inbox under `queued for a slot` and goes once, when the slot comes.
 * Driven through the real PTYManager and the real inbox (fake node-pty).
 */
import { it, expect, vi, afterEach, beforeEach } from "vitest"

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
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export const spawn = (tag: string) => { const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: `claude ${tag}`, demand: 'spawn' }); ids.push(id); return id }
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

it('one keyed lane brief survives multiple budget nudges and reaches the archived reviewer once without reveal', async () => {
  await budgetOf(1)
  const resident=live('resident-c2')
  ptyManager.setAgentBudgetReclaimer(vi.fn(async()=>{}))
  const old='old-archived-session-c2'
  const archivedWaker=vi.fn((id:string)=>id===old?asleep('restored-reviewer-c2'):null)
  ptyManager.setArchivedWaker(archivedWaker)
  try {
    const token='C2-REVIEW-ME'
    const h=ptyManager.queueInput(old,token,{source:'Workspace lane bus (harness)',replaceKey:'lane:c2:delivered',stillWanted:()=>true})
    await expect(h.decided).resolves.toMatchObject({parked:true,reason:QUEUED_FOR_SLOT})
    const restored = archivedWaker.mock.results[0].value!
    expect(archivedWaker).toHaveBeenCalledTimes(1)
    for(let i=0;i<3;i++){ptyManager.nudgeBudgetWaiters();await vi.advanceTimersByTimeAsync(60_000)}
    expect(typedInto(first,token)).toBe(0)
    expect(ptyManager.getInboxItems(restored)).toHaveLength(1)
    ptyManager.kill(resident)
    await vi.advanceTimersByTimeAsync(PROMPT_WAIT_MAX_MS+1_000)
    await agentDraws(first,'restored-reviewer-c2')
    await expect(h.delivery).resolves.toMatchObject({typed:true})
    for(let i=0;i<3;i++){ptyManager.nudgeBudgetWaiters();await vi.advanceTimersByTimeAsync(60_000)}
    expect(typedInto(first,token)).toBe(1)
    expect(ptyManager.getInboxItems(restored)).toHaveLength(0)
  } finally {ptyManager.setArchivedWaker(null)}
})
