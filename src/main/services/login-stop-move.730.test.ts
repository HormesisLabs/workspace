/**
 * 730 item 2 (founder on 354, 1 Dec: "Move still didn't work for it"): his confirmed move of PROD Lead off its expired
 * folder (card c48b61b5) never ran. Measured: Claude 2.1.333's sign-in stop draws its composer as
 * `❯\xa0\x1b[7mO\x1b[27m\x1b[2mnce fixed, resend your message`: its own faint text with its cursor drawn as an INVERSE first
 * letter. That letter read as ink a human typed, so a stopped pane read `draft: true` and the move waited on "unsent
 * typed text" for ever (648's test mocked the screen reader, so it never saw this screen).
 *
 * The bytes are real: `__fixtures__/claude-2.1.333-login-stop.bin` is one interactive claude 2.1.333 (160 × 50) on a
 * throwaway HOME and folder whose sign-in had ended (a PATH stand-in for `security`, a local mock API; no credential), a
 * prompt sent, and its stop screen. Driven through the real PTYManager (fake node-pty) and the real move-when-idle
 * controller, as 648 and 720 do.
 */
import { it, expect, vi, afterEach, beforeEach } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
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
type FakePty = { write: ReturnType<typeof vi.fn>; onData: ReturnType<typeof vi.fn> }
const ptyInstances = (nodePty as unknown as { __ptyInstances: FakePty[] }).__ptyInstances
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
import { switchRefusal } from './accounts/switch'
import { MoveWhenIdleController, type WhenIdleDeps } from './accounts/move-when-idle'
import { FEATURES } from '../../shared/feature-flags'
import type { AccountProfile } from '../../shared/accounts'

const report = (body: string) => `\x1b]7501;${body}\x07`
const QUERY = '\x1b]7501;?\x07'
const STOP_SCREEN = readFileSync(join(__dirname, '__fixtures__/claude-2.1.333-login-stop.bin')).toString('utf8')
// Claude's own report of that screen (648, the founder's bytes).
const LOGIN_REPORT = report('state=blocked:app=claude-code:kind=auth:msg=TG9naW4gcmVhY2hlZCBpdHMgdGltZSBsaW1pdCDCtyBQbGVhc2UgcnVuIC9sb2dpbg==')

const ids: string[] = []
function live(tag: string): { id: string; out: (d: string) => void } {
  const at = ptyInstances.length
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: `claude --resume ${tag}`, cols: 160, rows: 50 })
  ids.push(id)
  return { id, out: ptyInstances[at].onData.mock.calls[0][0] as (d: string) => void }
}
async function stoppedAtSignIn(tag: string): Promise<string> {
  const p = live(tag)
  await vi.advanceTimersByTimeAsync(2_000)
  p.out(QUERY); p.out(report('state=working:app=claude-code'))
  p.out(STOP_SCREEN); p.out(LOGIN_REPORT)
  await vi.advanceTimersByTimeAsync(1_000)
  return p.id
}

beforeEach(async () => {
  vi.useFakeTimers(); (FEATURES as { programStatus: boolean }).programStatus = true
  const settings = await import('./settings')
  vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 10, idleSuspendMinutes: 0, scrollbackMB: 16 } as never)
})
afterEach(async () => {
  ;(FEATURES as { programStatus: boolean }).programStatus = false
  ids.splice(0).forEach((id) => ptyManager.kill(id))
  await (ptyManager as unknown as { draftInbox: { failAll(r: string, g: number): Promise<void> } }).draftInbox.failAll('test over', 0)
  vi.useRealTimers(); vi.restoreAllMocks()
})

/** The controller as move-when-idle-host wires it, its snapshot read from the real PTYManager. */
function controller(sessionId: string, move: WhenIdleDeps['move']): MoveWhenIdleController {
  const target = { id: 'acct_sibling', label: 'Default Claude (previous account)' } as AccountProfile
  return new MoveWhenIdleController({
    findPane: () => ({ paneId: 'prod-lead', sessionId, title: 'PROD Lead', accountProfileId: 'acct_default_claude', claudeSessionId: 'c-85411d40', dormant: false }),
    resolveAccount: () => target,
    targetProblem: () => null,
    snapshot: async () => { const s = ptyManager.getMoveSnapshot(sessionId); return s ? { ...s, subagentsRunning: false, armed: [] } : null },
    move,
    notifyAgent: () => {}, notify: () => {}, publish: () => {},
    now: () => Date.now(), log: () => {},
  })
}

it('730: a pane at Claude 2.1.333\'s sign-in stop has no draft: idle, stopped by its sign-in, and a move does not refuse it', async () => {
  const id = await stoppedAtSignIn('login-730')
  const snap = ptyManager.getMoveSnapshot(id)!
  expect(snap.capacityStop?.kind).toBe('login')
  expect(snap).toMatchObject({ state: 'idle', draft: false })
  expect(switchRefusal(snap, false)).toBeNull()
})

it('730: the founder\'s confirmed move of that pane runs (it waited on "unsent typed text" before)', async () => {
  const id = await stoppedAtSignIn('login-730-move')
  const move = vi.fn<WhenIdleDeps['move']>(async () => ({ ok: true, paneId: 'prod-lead', sessionId: 's2', from: 'Default Claude', to: 'Default Claude (previous account)', fromId: 'acct_default_claude', toId: 'acct_sibling', copied: 1, notice: '' }))
  const ctl = controller(id, move)
  const queued = await ctl.queue({ paneId: 'prod-lead', account: 'acct_sibling', requestedBy: 'agent', awaitConfirm: true, cardId: 'c48b61b5' })
  expect(queued).toMatchObject({ ok: true, queued: true })
  await ctl.confirm('prod-lead')
  expect(move).toHaveBeenCalledTimes(1)
  expect(ctl.get('prod-lead')).toBeNull()
})

it('730: a letter the human typed after the stop is a draft; the move waits on it and is not run', async () => {
  const id = await stoppedAtSignIn('login-730-draft')
  ptyManager.write(id, 'x')
  await vi.advanceTimersByTimeAsync(500)
  expect(ptyManager.getMoveSnapshot(id)?.draft).toBe(true)
  const move = vi.fn<WhenIdleDeps['move']>()
  const ctl = controller(id, move)
  await ctl.queue({ paneId: 'prod-lead', account: 'acct_sibling', requestedBy: 'human' })
  expect(move).not.toHaveBeenCalled()
  expect(ctl.get('prod-lead')).toMatchObject({ status: 'pending', waitingOn: 'unsent typed text' })
})
