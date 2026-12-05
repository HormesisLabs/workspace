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

it('715: an Enter that starts no turn (an empty line, a popup) no longer holds the pane\'s messages forever', async () => {
  const p = await codexPane()
  ptyManager.write(p.id, '\r') // the human's Enter on Codex's empty composer: no prompt, no turn, no hook
  await tick(500)
  const brief = ptyManager.queueInput(p.id, 'BRIEF-715 after an empty Enter'); brief.delivery.catch(() => {})
  await expect(brief.decided).resolves.toMatchObject({ parked: true, reason: 'waiting for the submitted human prompt to start' })
  expect(waiting(p.id)?.redeliverAt, 'no countdown that cannot run').toBeUndefined()
  await tick(20_000)
  expect(p.typed('BRIEF-715'), 'inside the start window: still waiting').toHaveLength(0)
  for (let i = 0; i < 12; i++) { p.out(frame()); await tick(5_000) } // Codex's idle composer, as it stays
  expect(p.typed('BRIEF-715 after an empty Enter'), 'delivered once Codex is seen idle twice').toHaveLength(1)
  await expect(brief.delivery).resolves.toMatchObject({ typed: true })
})

it('715: a turn that DID start keeps the wait (its working line), however long the idle composer below it shows', async () => {
  const p = await codexPane()
  ptyManager.write(p.id, 'run the tests'); p.out(frame({ composer: 'run the tests' })); await tick(100)
  ptyManager.write(p.id, '\r')
  const brief = ptyManager.queueInput(p.id, 'BRIEF-715 during a turn'); brief.delivery.catch(() => {})
  await brief.decided
  const working = (): string => frame().replace('\x1b[19;1H', '\x1b[17;1H• Working (12s • esc to interrupt)\x1b[19;1H')
  for (let i = 0; i < 24; i++) { p.out(working()); await tick(5_000) }
  expect(p.typed('BRIEF-715 during a turn'), 'never typed beside a live turn').toHaveLength(0)
  expect(waiting(p.id)?.reason).toBe('waiting for the submitted human prompt to start')
})

it('715: a screen that is not Codex\'s idle composer (an unrecognised start screen) keeps the wait; its composer, drawn, ends it', async () => {
  const p = await codexPane()
  const unknownScreen = '\x1b[2J\x1b[5;3HPick a reasoning level\x1b[7;3H› Medium\x1b[8;3H  High\x1b[10;3Henter select'
  p.out(unknownScreen)
  ptyManager.write(p.id, '\r') // answers a screen Workspace does not know: the latch is set
  await tick(200)
  const brief = ptyManager.queueInput(p.id, 'BRIEF-715 behind an unknown screen'); brief.delivery.catch(() => {})
  await brief.decided
  for (let i = 0; i < 12; i++) { p.out(unknownScreen); await tick(5_000) }
  expect(p.typed('BRIEF-715 behind an unknown screen'), 'nothing typed while that screen is up').toHaveLength(0)
  for (let i = 0; i < 6; i++) { p.out(frame()); await tick(5_000) }
  expect(p.typed('BRIEF-715 behind an unknown screen'), 'never stuck forever: delivered once its idle composer shows').toHaveLength(1)
})

// 715 addendum 1 (founder: "Codex agents get stuck at beginning prompts"): an Enter that ANSWERS a start screen Workspace
// recognises goes to that screen, so it never latches the wait; the brief goes once Codex's composer is up (well inside
// the 30 s start window). The 0.172 trust screen is the real one (the agent's pane, 26 Nov: four panes sat on it for a day).
const REAL_0172_TRUST = (JSON.parse(readFileSync(join(__dirname, '__fixtures__/codex-0172-trust-start.json'), 'utf8')) as { bytes: string }).bytes
const asTerminal = (text: string) => '\x1b[2J\x1b[H' + text.replace(/\n/g, '\r\n')
it.each([
  ['the trust screen (0.166, recorded)', () => '\x1b[2J' + CODEX_TRUST_DIALOG],
  ['the trust screen (0.172, from a founder pane)', () => REAL_0172_TRUST],
  ['the restricted screen (0.172)', () => asTerminal(CODEX_RESTRICTED_DIALOG_0172)],
  ['the hooks review (0.166, recorded)', () => '\x1b[2J' + CODEX_HOOKS_DIALOG],
] as const)('715: an Enter answering %s latches no wait; the brief goes once the composer shows', async (_name, screen) => {
  const p = await codexPane()
  p.out(screen()); await tick(300)
  expect(internal.sessions.get(p.id).dialog?.current, 'Workspace recognises the screen').toBeTruthy()
  ptyManager.write(p.id, '\r')
  expect(internal.sessions.get(p.id).codexHumanPendingAt, 'the Enter went to the screen: no wait latched').toBeUndefined()
  await tick(300)
  p.out(frame()); await tick(2_000)
  const brief = ptyManager.queueInput(p.id, 'BRIEF-715 after the start screen'); brief.delivery.catch(() => {})
  for (let i = 0; i < 4; i++) { p.out(frame()); await tick(2_500) }
  expect(p.typed('BRIEF-715 after the start screen'), 'delivered within 10 s, no 30 s wait').toHaveLength(1)
})

// 715 addendum 3 (release348 RC review r2, REVIEW-INTERACTIONS-codex-r2.md): Codex repaints its idle composer over a
// start screen with no key and no hook: the screen stayed latched (a paused hold, no countdown, even after Deliver now).
// Retired on current-display evidence only; and a human key after it is the human's (672b r4 keeps it unwritten).
it.each([
  ['the restricted screen (0.172)', () => asTerminal(CODEX_RESTRICTED_DIALOG_0172)],
  ['the trust screen (0.172, from a founder pane)', () => REAL_0172_TRUST],
] as const)('715: %s repainted over by the idle composer, no key: the latch retires on the display; the brief goes', async (_name, screen) => {
  const p = await codexPane()
  p.out(screen()); await tick(3_000)
  expect(internal.sessions.get(p.id).dialog?.current, 'recognised and confirmed').toBeTruthy()
  const brief = ptyManager.queueInput(p.id, 'BRIEF-715 after a repaint'); brief.delivery.catch(() => {})
  await expect(brief.decided).resolves.toMatchObject({ parked: true })
  for (let i = 0; i < 6; i++) { p.out(frame()); await tick(2_500) } // Codex's idle composer, nobody pressed anything
  expect(internal.sessions.get(p.id).dialog?.current ?? null, 'retired on the display').toBeNull()
  expect(ptyManager.codexOnStartScreen(p.id), 'no longer a start screen (tab-store\'s sibling rule)').toBe(false)
  expect(p.typed('BRIEF-715 after a repaint')).toHaveLength(1)
})

it('715: the same repaint, then the human types `1` (a draft): nothing is pasted beside it, no Enter (release348 r2 probe)', async () => {
  const p = await codexPane()
  p.out(asTerminal(CODEX_RESTRICTED_DIALOG_0172)); await tick(3_000)
  p.out(frame()); await tick(500)
  ptyManager.write(p.id, '1'); p.out(frame({ composer: '1' })); await tick(500)
  const enters = p.enters()
  const brief = ptyManager.queueInput(p.id, 'BRIEF-715 beside a digit'); brief.delivery.catch(() => {})
  for (let i = 0; i < 12; i++) { p.out(frame({ composer: '1' })); await tick(5_000) }
  expect([p.typed('BRIEF-715 beside a digit').length, p.enters() - enters]).toEqual([0, 0])
})

it('715: a start screen still on the display is never retired, however long', async () => {
  const p = await codexPane()
  for (let i = 0; i < 24; i++) { p.out(REAL_0172_TRUST); await tick(5_000) }
  expect(internal.sessions.get(p.id).dialog?.current?.kind).toBe('trust')
  expect(ptyManager.codexOnStartScreen(p.id), 'a start screen: it owns no conversation yet').toBe(true)
  // 715 Required 4: such a pane holds its slot as "blocked" (the queued panel's "Stuck: open the pane" group, 709), and
  // nothing closes it by itself: the founder's call.
  expect(internal.agentStateOf(internal.sessions.get(p.id), Date.now())).toBe('blocked')
  expect(ptyManager.codexStartScreenOf(p.id)).toMatchObject({ label: 'trust this folder' })
})
