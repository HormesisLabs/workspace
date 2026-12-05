/**
 * 331 (571 × 578; the agent's Codex interaction review item 1, the agent's Opus review item 3): a pane the live-agent budget
 * holds read as an `idle`, suspended pane to an account move and to auto-switch. The move released it (dropping its
 * parked brief: "replaced before delivery") and left an asleep pane that never starts by itself.
 *
 * Now a pane queued for a slot is not movable: the move refuses before anything is released, auto-switch passes it by,
 * and it starts by itself with its brief when the slot comes. An account-walled launch stays movable (moving it is the
 * remedy), and what waits in its inbox goes to the successor exactly once.
 *
 * Real PTYManager, real inbox (fake node-pty), switch-host's real findPane; the leaf store is a fixture.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) }, app: { getPath: () => '/tmp' }, ipcMain: { handle: vi.fn() } }))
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
  resolveSessionIdForPid: vi.fn(async () => null),
  agentOwnsForeground: vi.fn(async () => true),
  agentForegroundObservation: vi.fn(async () => ({ owned: true, takenAt: Date.now() })),
  agentResidencyObservation: vi.fn(async () => ({ state: 'unknown', takenAt: Date.now(), shellForeground: false })),
}))
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '',
}))
// The leaf store switch-host reads: one Claude pane bound to whichever PTY the test names.
const leafOf = vi.hoisted(() => ({ sessionId: '' }))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: () => null,
  findPaneById: (paneId: string) => paneId === 'pane-331' && leafOf.sessionId
    ? { tabId: 'tab-331', leaf: { id: 'pane-331', sessionId: leafOf.sessionId, paneKind: 'claude', cwd: '/r', claudeSessionId: 'conv-331', accountProfileId: 'acct_a' } }
    : null,
  findPaneByAnyId: () => null,
  get: () => ({ cwd: '/r' }),
} }))

import { ptyManager } from './pty-manager'
import { QUEUED_FOR_SLOT } from './draft-inbox'
import { PROMPT_WAIT_MAX_MS } from './shell-integration'
import { switchAccount, switchRefusal, type SwitchDeps } from './accounts/switch'
import { liveSwitchDeps } from './accounts/switch-host'
import { AutoSwitchController } from './accounts/autoswitch'
import { AUTO_SWITCH_DEFAULTS, type AccountProfile } from '../../shared/accounts'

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

const profile = (id: string): AccountProfile => ({ id, label: id.toUpperCase(), provider: 'claude', configDir: `/${id}`, createdAt: 0 })
/** The move as the app runs it (switch-host's findPane and live snapshot); everything past the point of no return is a spy. */
const moveDeps = () => {
  const releaseAndWait = vi.fn(async () => {})
  const relaunch = vi.fn((): ReturnType<SwitchDeps['relaunch']> => ({ ok: true, sessionId: 'relaunched' }))
  const deps: SwitchDeps = {
    ...liveSwitchDeps(),
    resolveAccount: () => profile('acct_b'), getAccount: (id) => profile(id), claudeDirFor: (p) => p.configDir!,
    targetProblem: () => null, prepareTarget: () => {}, ensureHooks: async () => null, headroom: () => null,
    sameAccount: () => false, subagentsRunning: async () => false, resolveTranscript: async () => null,
    conversationOnDisk: () => false, agentTurnSeen: () => false, releaseAndWait, relaunch,
    remapGraph: () => {}, journal: () => {}, log: () => {},
  }
  return { deps, releaseAndWait, relaunch }
}

let first = 0
beforeEach(() => { first = ptyInstances.length; vi.useFakeTimers() })
afterEach(async () => {
  leafOf.sessionId = ''
  const { setSpawnAdmission } = await import('./accounts/spawn-admission')
  setSpawnAdmission(null)
  ptyManager.setAgentBudgetReclaimer(null)
  ids.splice(0).forEach(id => ptyManager.kill(id))
  vi.useRealTimers(); vi.restoreAllMocks()
})

describe('331: a pane queued for an agent slot is not moved to another account', () => {
  it('the move refuses before anything is released, auto-switch passes it by, and its brief lands once when the slot comes', async () => {
    await budgetOf(1)
    const incumbent = live('inc-331')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const held = spawn('queued-331')
    const handle = ptyManager.queueInput(held, 'BRIEF-331')
    await expect(handle.decided).resolves.toMatchObject({ parked: true, reason: QUEUED_FOR_SLOT })
    expect(ptyManager.budgetHold(held)).not.toBeNull()

    // What every mover reads (Opus probe opus-331-q1): not an idle pane, and the move's own rule refuses it.
    const snap = ptyManager.getMoveSnapshot(held)
    expect(snap?.state).toBe('queued')
    expect(switchRefusal(snap, false)).toMatchObject({ code: 'turn', message: expect.stringContaining('free agent slot') })

    // A manual move (pane menu, workspace.agents.switchAccount, move-when-idle's attempt): refused, nothing released.
    leafOf.sessionId = held
    const manual = moveDeps()
    expect(manual.deps.findPane({ paneId: 'pane-331' })).toMatchObject({ dormant: false })
    const moved = await switchAccount({ paneId: 'pane-331', account: 'acct_b' }, manual.deps)
    expect(moved).toMatchObject({ ok: false, busy: true, error: expect.stringContaining('free agent slot') })
    expect(manual.releaseAndWait).not.toHaveBeenCalled()
    expect(manual.relaunch).not.toHaveBeenCalled()

    // Auto-switch off an exhausted account: its panes are read as autoswitch-host.ts maps them (getMoveSnapshot).
    const autoMove = vi.fn(async () => ({ ok: true }))
    const auto = new AutoSwitchController({
      settings: () => ({ ...AUTO_SWITCH_DEFAULTS, enabled: true, policyAcceptedAt: 1, profileIds: ['acct_a', 'acct_b'] }),
      profiles: () => [profile('acct_a'), profile('acct_b')],
      usable: () => true,
      quota: (id) => ({ usedMax: id === 'acct_a' ? 99 : 10, observedAt: Date.now() }),
      wallAt: () => null,
      panes: () => {
        const s = ptyManager.getMoveSnapshot(held)
        return [{ paneId: 'pane-331', sessionId: held, title: 'queued', accountProfileId: 'acct_a', state: s?.state ?? 'gone', draft: s?.draft ?? true }]
      },
      move: autoMove,
      resend: async () => false,
      notify: () => {},
      now: () => Date.now(),
    })
    await auto.onReadings()
    expect(autoMove).not.toHaveBeenCalled()

    expect(typedInto(first, 'BRIEF-331')).toBe(0)
    expect(ptyManager.getInboxItems(held)).toHaveLength(1)
    // The slot frees: the pane starts by itself, as asked, and its brief goes once.
    ptyManager.kill(incumbent)
    await vi.advanceTimersByTimeAsync(PROMPT_WAIT_MAX_MS + 1_000)
    await agentDraws(first, 'queued-331')
    expect(typedInto(first, 'BRIEF-331')).toBe(1)
    await expect(handle.delivery).resolves.toMatchObject({ typed: true })
    expect(ptyManager.getMoveSnapshot(held)?.state).not.toBe('queued')
  })
})

describe('331: an account-walled launch still moves, and what waits for it crosses exactly once', () => {
  it('is not read as queued; relaunchOnAccount\'s hold → release → asleep successor → restore delivers its brief once', async () => {
    const { setSpawnAdmission } = await import('./accounts/spawn-admission')
    // As 308's "328" case: queued for the slot first, then its account walls before the slot frees.
    await budgetOf(1)
    const incumbent = live('inc-wall-331')
    const walled = spawn('walled-331')
    await vi.advanceTimersByTimeAsync(400)
    setSpawnAdmission(() => ({ id: null, reason: 'Account at its wall' }))
    ptyManager.kill(incumbent)
    await vi.advanceTimersByTimeAsync(16_000)
    expect(typedInto(first, 'walled-331')).toBe(0)
    const handle = ptyManager.queueInput(walled, 'WALLED-BRIEF-331')
    await expect(handle.decided).resolves.toMatchObject({ parked: true })
    // Moving it is the remedy for the wall: the movers must not read it as queued for a slot.
    expect(ptyManager.getMoveSnapshot(walled)).toMatchObject({ suspended: true })
    expect(ptyManager.getMoveSnapshot(walled)?.state).not.toBe('queued')
    let settled: unknown = 'pending'
    handle.delivery.then((r) => { settled = r }, (e: Error) => { settled = e.message })

    // tab-store.relaunchOnAccount's suspended path, in its order (pinned in tab-store.test.ts "331").
    const restore = ptyManager.holdInboxForReplacement(walled)
    expect(restore).not.toBeNull()
    ptyManager.release(walled)
    setSpawnAdmission(null) // the target account has room
    const successor = asleep('successor-331')
    restore!(successor)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(settled).toBe('pending')
    expect(typedInto(first, 'WALLED-BRIEF-331')).toBe(0)

    // The waiting brief wakes the successor; it starts on the new account and the brief goes once.
    await vi.advanceTimersByTimeAsync(PROMPT_WAIT_MAX_MS + 1_000)
    await agentDraws(first, 'successor-331')
    expect(typedInto(first, 'WALLED-BRIEF-331')).toBe(1)
    expect(settled).toMatchObject({ typed: true })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(typedInto(first, 'WALLED-BRIEF-331')).toBe(1)
  })
})
