// 672b r6: the agent's review R5 probe, copied from his detached tree; the outcome lines below it are added.
import { it, expect, vi, beforeEach, afterEach } from 'vitest'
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
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentResidencyObservation: vi.fn(async () => ({ state: 'present', shellForeground: false, takenAt: Date.now() })),
  agentOwnsForeground: vi.fn(async () => true),
  agentForegroundObservation: vi.fn(async () => ({ owned: true, takenAt: Date.now() })),
}))
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '',
}))
vi.mock('./agent-last-message', async original => ({ ...(await original<typeof import('./agent-last-message')>()), readAgentLastMessage: vi.fn(async () => ({ found: false })) }))
import { readAgentLastMessage } from './agent-last-message'
vi.mock('./codex-launch-receipt', () => ({ watchCodexLaunchReceipt: vi.fn() }))
const leaf = vi.hoisted(() => ({ cwd: '/test' } as { cwd: string; codexSessionId?: string }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => ({ leaf }), listActiveAgentPanes: () => [] } }))
import { watchCodexLaunchReceipt } from './codex-launch-receipt'
import { ptyManager } from './pty-manager'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CODEX_TRUST_DIALOG, CODEX_RESTRICTED_DIALOG_0172, CODEX_HOOKS_DIALOG } from './agent-dialogs.fixtures'

/**
 * 715 (founder, 26 Nov: Codex panes stuck on "waiting for the submitted human prompt to start"; the agent parked from
 * 18:53Z). Every human Enter in a Codex pane latches `codexHumanPendingAt`; before 715 only the UserPromptSubmit hook or a
 * rollout read cleared it, and the rollout read needs the pane's conversation id. the agent's was never bound (the 269
 * sibling deferral, 41 times in the log), so an Enter that started no turn held her messages until a restart. The REAL
 * queueInput -> DraftInbox -> typeSubmit path; the pane has no conversation id and no hook fires after the Enter.
 */
const internal = ptyManager as any
const ids: string[] = []
const tick = (ms = 2500) => vi.advanceTimersByTimeAsync(ms)
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-20T11:30:00Z'))
  delete leaf.codexSessionId
  vi.mocked(readAgentLastMessage).mockResolvedValue({ found: false, conversationId: null, reason: 'fixture' } as never)
  vi.mocked(watchCodexLaunchReceipt).mockResolvedValue({ confirm: vi.fn(async () => ({ status: 'confirmed' })), retryAllowed: true, setTypedAt() {}, dispose() {} } as never)
  ptyManager.setSerialInboxPersistence({ save: async () => {}, remove: async () => {}, notice: async () => {} })
})
afterEach(async () => {
  ids.splice(0).forEach(id => ptyManager.kill(id)); await internal.draftInbox.failAll('test over', 0)
  ptyManager.setSerialInboxPersistence(undefined)
  vi.useRealTimers(); vi.clearAllMocks()
})

/** Codex 0.166's idle frame, 80 × 24, as measured: `› ` then the placeholder in SGR 2, a blank row, the footer; the
 *  cursor right after the marker. `composer` replaces the placeholder with typed (normal) text, cursor after it. */
function frame(opts: { composer?: string; below?: string; cursorX?: number } = {}): string {
  const row = opts.composer === undefined ? '› \x1b[2mAsk Codex to do anything\x1b[22m' : `› ${opts.composer}`
  const cursorX = opts.cursorX ?? (opts.composer === undefined ? 2 : 2 + opts.composer.length)
  return '\x1b[2J\x1b[H>_ OpenAI Codex (v0.166.0)'
    + `\x1b[19;1H${row}`
    + `\x1b[20;1H${opts.below ?? ''}`
    + '\x1b[22;1H  GPT-6.2-Astra high · ~/Work/rig'
    + '\x1b[23;1H  ← for agents · ? for shortcuts'
    + `\x1b[19;${cursorX + 1}H`
}

async function codexPane() {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex', autoCommand: 'codex' }); ids.push(id)
  const pty = ptyInstances.at(-1)!
  const out = (s: string) => pty.onData.mock.calls[0][0](s)
  out('\x1b]133;A\x07')
  // 595's boot bytes: bracketed paste on (Codex reads input), then its title once started.
  await tick(500); out('\x1b[?2004h' + frame()); out('\x1b]0;HormesisWorkspace\x07' + frame()); await tick(3000)
  ptyManager.setCodexLifecycle(id, 'idle', { event: 'Stop' }); await tick(1000)
  expect(leaf.codexSessionId, 'no conversation id bound (the 269 deferral)').toBeUndefined()
  const writes = () => pty.write.mock.calls.map(c => String(c[0]))
  const typed = (text: string) => writes().filter(w => w.includes(text))
  const enters = () => writes().filter(w => w === '\r').length
  return { id, out, typed, enters }
}


const waiting = (id: string) => ptyManager.getInboxSnapshot()[id]
void [readFileSync, join, CODEX_TRUST_DIALOG, CODEX_RESTRICTED_DIALOG_0172, CODEX_HOOKS_DIALOG, waiting] // r6: unused in the reviewer's copy, kept


it.each([false, true])('Codex send-draft click with concurrent human edit=%s', async (edit) => {
  const p = await codexPane()
  ptyManager.write(p.id, 'original draft'); p.out(frame({composer:'original draft'})); await tick(500)
  const item = ptyManager.queueInput(p.id, 'WORKSPACE-BRIEF'); void item.delivery.catch(() => {})
  await tick(500); await item.decided
  const before = ptyInstances.at(-1)!.write.mock.calls.length
  const original = internal.agentOwnsPaneForeground.bind(internal)
  const spy = vi.spyOn(internal, 'agentOwnsPaneForeground').mockImplementationOnce(async (s: any) => {
    const owned = await original(s)
    if (edit) ptyManager.write(p.id, ' still editing')
    return owned
  })
  const clicked = ptyManager.deliverInboxChecked(p.id, 'send-draft'); await tick(100)
  const outcome = await clicked; spy.mockRestore()
  const writes = ptyInstances.at(-1)!.write.mock.calls.slice(before).map(c => String(c[0]))
  console.log('Codex send-draft race', JSON.stringify({edit, outcome, writes}))
  expect(writes).toEqual(edit ? [' still editing'] : ['\r'])
  // 672b r6 (PM): the click says the draft changed and asks for another click; it never claims it was sent.
  if (edit) expect(JSON.stringify(outcome)).toMatch(/your draft changed.*click again/)
  else expect(JSON.stringify(outcome)).not.toMatch(/your draft changed/)
})
