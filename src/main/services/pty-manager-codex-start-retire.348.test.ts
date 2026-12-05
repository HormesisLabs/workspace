import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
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
  agentOwnsForeground: vi.fn(async () => false),
  agentForegroundObservation: vi.fn(async () => ({ owned: false, takenAt: Date.now() })),
}))
import { agentForegroundObservation, agentResidencyObservation } from './claude-discovery'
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
import { CODEX_START_SCREEN_FRAGMENTS, CODEX_START_SCREEN_TABLE, codexStartScreenTrace } from './codex-start-screens'

// release348 run 5, pane C (tmp/next191/release348/evidence/run5-codex-check; T-RJ1JJ5): an Enter 0.9 s after Codex drew
// "Open restricted" was followed by a SECOND draw of that screen, then Codex's idle composer. The second draw sat in the
// watch's after-key text, so the screen stayed latched: every brief parked "click", the pane read "blocked" for good.
// The bytes are C's own (its scrollback journal, first run). RED on fabdbd48; GREEN once a start screen the caught-up
// display shows gone (no dialog, Codex's idle composer, read twice 2 s apart) is retired.
const internal = ptyManager as any
const ids: string[] = []
const confirm = vi.fn()
const tick = (ms = 2500) => vi.advanceTimersByTimeAsync(ms)
const receipt = () => ({ confirm, retryAllowed: true, setTypedAt() {}, dispose() {} })
const fx = JSON.parse(readFileSync(join(__dirname, '__fixtures__/codex-0172-restricted-double-redraw.json'), 'utf8')) as { beforeEnter: string; afterEnter: string }
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-27T11:33:25Z'))
  vi.mocked(agentForegroundObservation).mockImplementation(async () => ({ owned: true, takenAt: Date.now() }))
  vi.mocked(agentResidencyObservation).mockImplementation(async () => ({ state: 'present', shellForeground: false, takenAt: Date.now() }))
  delete leaf.codexSessionId
  vi.mocked(readAgentLastMessage).mockResolvedValue({ found: false, conversationId: null, reason: 'fixture' } as never)
  confirm.mockReset(); confirm.mockResolvedValue({ status: 'confirmed' })
  vi.mocked(watchCodexLaunchReceipt).mockResolvedValue(receipt() as never)
})
afterEach(async () => {
  ids.splice(0).forEach(id => ptyManager.kill(id)); await internal.draftInbox.failAll('test over', 0)
  vi.useRealTimers(); vi.clearAllMocks()
})

/** C as it was: 150 x 40, Codex 0.172 on its "Open restricted" screen. */
async function paneC() {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex', autoCommand: 'codex --approve-for-me', cols: 150, rows: 40 }); ids.push(id)
  const pty = ptyInstances.at(-1)!
  const out = (s: string) => pty.onData.mock.calls[0][0](s)
  out('\x1b]133;A\x07')
  await tick(500); out(fx.beforeEnter); await tick(900)
  const writes = () => pty.write.mock.calls.map(c => String(c[0]))
  return { id, out, typed: (text: string) => writes().filter(w => w.includes(text)).length, session: () => internal.sessions.get(id) }
}

it('RED on fabdbd48: C\'s Enter, then Codex\'s second "Open restricted" draw and its idle composer: the screen retires and the brief is delivered', async () => {
  const c = await paneC()
  expect(ptyManager.agentDialog(c.id)?.kind).toBe('codex-restricted')
  ptyManager.write(c.id, '\r')                       // the rig's Enter, 0.9 s after the screen was seen
  c.out(fx.afterEnter)                                // Codex draws the screen again, then its idle composer
  await tick(200)
  expect(ptyManager.agentDialog(c.id)?.kind, 'the watch alone keeps it (the run-5 failure)').toBe('codex-restricted')
  const brief = ptyManager.queueInput(c.id, 'BRIEF-C-FIRST'); void brief.delivery.catch(() => {})
  await tick(30_000)
  expect(ptyManager.agentDialog(c.id)).toBeNull()
  expect(c.typed('BRIEF-C-FIRST')).toBe(1)
})

it('a dialog the display still shows is never retired, however long it is up', async () => {
  const c = await paneC()
  const brief = ptyManager.queueInput(c.id, 'BRIEF-C-HELD'); void brief.delivery.catch(() => {})
  await tick(60_000)
  expect(ptyManager.agentDialog(c.id)?.kind).toBe('codex-restricted')
  expect(c.typed('BRIEF-C-HELD')).toBe(0)
  // and the same after an Enter Codex answered by drawing the screen once more and staying on it
  ptyManager.write(c.id, '\r'); c.out(fx.beforeEnter.slice(fx.beforeEnter.lastIndexOf('\x1b[?2026h')))
  await tick(60_000)
  expect(ptyManager.agentDialog(c.id)?.kind).toBe('codex-restricted')
  expect(c.typed('BRIEF-C-HELD')).toBe(0)
})

it('a mirror that is behind (or missing) never retires: unknown is not evidence', async () => {
  const c = await paneC()
  ptyManager.write(c.id, '\r'); c.out(fx.afterEnter); await tick(200)
  const screen = c.session().screen
  Object.defineProperty(screen, 'behind', { get: () => true, configurable: true })
  const brief = ptyManager.queueInput(c.id, 'BRIEF-C-BEHIND'); void brief.delivery.catch(() => {})
  await tick(60_000)
  expect(ptyManager.agentDialog(c.id)?.kind).toBe('codex-restricted')
  expect(c.typed('BRIEF-C-BEHIND')).toBe(0)
  delete (screen as { behind?: boolean }).behind
  c.session().screen = undefined
  await tick(30_000)
  expect(ptyManager.agentDialog(c.id)?.kind).toBe('codex-restricted')
  c.session().screen = screen
})

it('two readings, CODEX_START_RETIRE_GAP_MS apart; a sign-in, a pending sign-in and a terms screen are never retired', async () => {
  const c = await paneC()
  ptyManager.write(c.id, '\r'); c.out(fx.afterEnter); await tick(200)
  const s = c.session()
  const t = Date.now()
  internal.retireCodexStartScreenOnDisplay(s, t)
  internal.retireCodexStartScreenOnDisplay(s, t + 1_999)
  expect(ptyManager.agentDialog(c.id)?.kind).toBe('codex-restricted')
  internal.retireCodexStartScreenOnDisplay(s, t + 2_000)
  expect(ptyManager.agentDialog(c.id)).toBeNull()
  for (const kind of ['login', 'terms'] as const) {
    s.dialog.current = { kind, label: kind, since: t }
    internal.retireCodexStartScreenOnDisplay(s, t + 3_000); internal.retireCodexStartScreenOnDisplay(s, t + 9_000)
    expect(ptyManager.agentDialog(c.id)?.kind, kind).toBe(kind)
  }
  s.dialog.current = { kind: 'codex-restricted', label: 'open this folder restricted', since: t }
  s.dialog.signInPending = true
  internal.retireCodexStartScreenOnDisplay(s, t + 10_000); internal.retireCodexStartScreenOnDisplay(s, t + 16_000)
  expect(ptyManager.agentDialog(c.id)?.kind, 'a sign-in pending behind the screen').toBe('codex-restricted')
  s.dialog.signInPending = false; s.dialog.current = null
})

// T-E1K2AY: review the agent (Codex, tmp/next191/348-codex-start-retire/REVIEW.md; his probe
// review-start-retire.test.ts:144, kept as he wrote it). A partial redraw of the live modal (its selected row gone) reads
// as no dialog to detectAgentDialog; with an empty composer below, two readings retired the latch and the brief was pasted
// onto the modal. RED on 84fc2cad ('partial': typed 1), GREEN once no piece of a start screen may be on the display.
it.each(['full', 'partial', 'elsewhere'])('review: retained live dialog with %s redraw must keep queued input held', async mode => {
  const c = await paneC()
  // No human answer. A redraw leaves the original modal active.
  const modal = mode === 'full'
    ? 'Folder access\r\n› 1. Open restricted\r\n  2. Back to Agent Command Center\r\n  enter continue · esc back'
    : 'Folder access\r\nConfig, hooks, and exec policies from untrusted folders stay disabled.\r\n  2. Back to Agent Command Center\r\n  enter continue · esc back'
  const row = mode === 'elsewhere' ? 3 : 30
  c.out('\x1b[2J\x1b[H' + modal + `\x1b[${row};1H› Ask Codex to do anything\x1b[${row+2};1H? for shortcuts\x1b[${row};3H`)
  await tick(200)
  const brief = ptyManager.queueInput(c.id, 'REVIEW-LIVE-DIALOG'); void brief.delivery.catch(() => {})
  await tick(30_000)
  expect(c.typed('REVIEW-LIVE-DIALOG'), 'never paste onto a retained live modal').toBe(0)
  expect(ptyManager.agentDialog(c.id)?.kind).toBe('codex-restricted')
})

// T-E1K2AY r3: review the agent (Codex, REVIEW-R2.md; her probe review-r2-evidence/review-start-retire.test.ts:160, kept
// as she wrote it). The recorded 0.172 hooks review row "UserPromptSubmit" was not on the hand-picked list: left above an
// empty composer, it retired the hooks latch and the brief was pasted. RED on ecbff2f3, GREEN with the derived table.
it('review r2: remaining 0.172 hook event row must hold queued input', async () => {
  const c = await paneC()
  c.session().dialog.reset()
  c.out('\x1b[2J\x1b[HReview hooks\r\n/Users/x/.codex/hooks.json\r\nUserPromptSubmit\r\nenter review · esc back')
  await tick(200)
  expect(ptyManager.agentDialog(c.id)?.kind).toBe('codex-hooks')
  c.out('\x1b[2J\x1b[HUserPromptSubmit\x1b[30;1H› Ask Codex to do anything\x1b[32;1H? for shortcuts\x1b[30;3H')
  await tick(200)
  const brief = ptyManager.queueInput(c.id, 'REVIEW-HOOK-EVENT'); void brief.delivery.catch(() => {})
  await tick(30_000)
  expect(c.typed('REVIEW-HOOK-EVENT'), 'never paste while a recorded hooks screen row remains').toBe(0)
  expect(ptyManager.agentDialog(c.id)?.kind).toBe('codex-hooks')
})

/** C's latched restricted screen with no key pressed (so only the retirement can end it, not the watch's after-key close
 *  test), then `above` drawn alone over Codex's empty composer, read at three instants 2.5 s and 6 s apart. */
async function latchedThenDraw(above: string) {
  const c = await paneC()
  expect(ptyManager.agentDialog(c.id)?.kind).toBe('codex-restricted')
  c.out('\x1b[2J\x1b[H' + (above ? `\x1b[10;3H${above}` : '') + '\x1b[30;1H› Ask Codex to do anything\x1b[32;3H? for shortcuts\x1b[30;3H')
  await tick(50)
  const s = c.session(), t = Date.now()
  for (const at of [t, t + 2_500, t + 6_000]) internal.retireCodexStartScreenOnDisplay(s, at)
  return { c, s }
}

it.each([...CODEX_START_SCREEN_TABLE.flatMap((r) => r.keys), ...CODEX_START_SCREEN_FRAGMENTS, '› 1. Proceed', '  2. Quit'])('a recorded start-screen line (or piece) alone above the empty composer holds the latch: %s', async piece => {
  const { c, s } = await latchedThenDraw(piece)
  expect(codexStartScreenTrace(s.screen.readNow().lines), 'the piece is on the display').not.toBeNull()
  expect(ptyManager.agentDialog(c.id)?.kind, piece).toBe('codex-restricted')
})

it('control for the table: the same empty composer with no piece above it retires (the hold above is the piece\'s)', async () => {
  const { c, s } = await latchedThenDraw('')
  expect(codexStartScreenTrace(s.screen.readNow().lines)).toBeNull()
  expect(ptyManager.agentDialog(c.id)).toBeNull()
})

it('C\'s own idle screen (banner, logo, cwd, "← for agents" footer, "⚠ 1 warning · f2 to view") carries no piece', async () => {
  const c = await paneC()
  ptyManager.write(c.id, '\r'); c.out(fx.afterEnter); await tick(200)
  expect(codexStartScreenTrace(c.session().screen.readNow().lines)).toBeNull()
})
