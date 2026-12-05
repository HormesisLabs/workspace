/**
 * 648 item 3a (BirdBite, 17 Nov, on release334): `switchAccount` refused a pane stuck at "Login reached its time limit ·
 * Please run /login" ("the agent is blocked"). Measured in the founder's scrollbacks (133 such banners in one pane):
 * Claude 2.1.3xx reports it itself, `state=blocked:app=claude-code:kind=auth:msg=<base64 of that line>`. On 339, 640
 * reads that report as a sign-in stop, which a move must not refuse. This pins it, with the founder's exact bytes;
 * a real permission prompt is still refused. Driven through the real PTYManager (fake node-pty), the 640 harness.
 */
import { it, expect, vi, afterEach, beforeEach } from 'vitest'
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
import { FEATURES } from '../../shared/feature-flags'

const report = (body: string) => `\x1b]7501;${body}\x07`
const QUERY = '\x1b]7501;?\x07'
const PAINT = '\x1b[2J\x1b[H\x1b[38;2;215;119;87m✻\x1b[39m Welcome to Claude Code\r\n╭──╮\r\n❯ \r\n'
// The founder's bytes (scrollback 485d7000…, 17 Nov): the banner, then Claude's own report of it.
const BANNER = '\r\n⏺ Login reached its time limit · Please run /login\r\n❯ \r\n'
const LOGIN_REPORT = report('state=blocked:app=claude-code:kind=auth:msg=TG9naW4gcmVhY2hlZCBpdHMgdGltZSBsaW1pdCDCtyBQbGVhc2UgcnVuIC9sb2dpbg==')

const ids: string[] = []
function live(tag: string): { id: string; out: (d: string) => void } {
  const at = ptyInstances.length
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: `claude --resume ${tag}` })
  ids.push(id)
  return { id, out: ptyInstances[at].onData.mock.calls[0][0] as (d: string) => void }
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

it('3a: a pane at "Login reached its time limit · Please run /login" is a sign-in stop, and a move does not refuse it', async () => {
  const p = live('login-648')
  await vi.advanceTimersByTimeAsync(2_000)
  p.out(QUERY); p.out(PAINT); p.out(report('state=working:app=claude-code'))
  await vi.advanceTimersByTimeAsync(1_000)
  p.out(BANNER); p.out(LOGIN_REPORT)
  await vi.advanceTimersByTimeAsync(1_000)
  const move = ptyManager.getMoveSnapshot(p.id)!
  expect(move.capacityStop?.kind).toBe('login')
  expect(move.state).toBe('idle')
  expect(switchRefusal(move, false)).toBeNull()
})

it('3a: a real permission prompt is still refused (blocked, no stop)', async () => {
  const p = live('perm-648')
  await vi.advanceTimersByTimeAsync(2_000)
  p.out(QUERY); p.out(PAINT)
  p.out(report('state=blocked:app=claude-code:kind=permission'))
  await vi.advanceTimersByTimeAsync(1_000)
  expect(ptyManager.capacityStopOf(p.id)).toBeNull()
  expect(switchRefusal(ptyManager.getMoveSnapshot(p.id), false)?.code).toBe('turn')
})
