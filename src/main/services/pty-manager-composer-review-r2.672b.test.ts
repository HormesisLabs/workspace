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
import { ptyManager, COMPOSER_EMPTY_SETTLE_MS } from './pty-manager'

/**
 * 672 (founder, 20 Nov: "we're showing send my draft then redeliver when i haven't actually written anything"). Codex
 * 0.166, measured (tmp/next191/672-false-draft-and-messaging-standard/probe/codex-run1): Backspace, Esc or an empty paste
 * leave Codex's composer showing its FAINT placeholder `Ask Codex to do anything`, the cursor right after `› `. Before 672
 * a Codex pane had no screen check at all: a key that "might be text" (Backspace, an empty paste) was a draft until the
 * human pressed Enter, and "Send my draft first" pressed Enter on the placeholder. The REAL queueInput → DraftInbox →
 * typeSubmit path (595's harness); the pane's screen is the recorded Codex frame.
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
  const writes = () => pty.write.mock.calls.map(c => String(c[0]))
  const typed = (text: string) => writes().filter(w => w.includes(text))
  const enters = () => writes().filter(w => w === '\r').length
  return { id, out, typed, enters }
}



it('keeps user input parked after terminal-title output alone', async () => {
  const p = await codexPane()
  ptyManager.write(p.id, 'unfinished draft')
  await tick(100)
  p.out('\x1b]0;HormesisWorkspace\x07')
  await tick(10)
  const before = p.enters()
  const brief = ptyManager.queueInput(p.id, 'REVIEW-TITLE')
  await brief.decided
  await tick(COMPOSER_EMPTY_SETTLE_MS + 3000)
  const observed = {writes:p.typed('REVIEW-TITLE').length, enters:p.enters()-before}
  console.log('title only', observed)
  expect(observed).toEqual({writes:0, enters:0})
})

it('protects a recalled prompt containing confirm vocabulary on Deliver now', async () => {
  const p = await codexPane()
  ptyManager.write(p.id, '\x1b[A')
  await tick(20)
  p.out(frame({composer:'Please explain when to press Enter to confirm changes.'}))
  await tick(10)
  const before = p.enters()
  const brief = ptyManager.queueInput(p.id, 'REVIEW-RECALLED-PROSE')
  await brief.decided
  const click = ptyManager.deliverInboxChecked(p.id)
  await tick(5000)
  const outcome = await click
  const observed = {writes:p.typed('REVIEW-RECALLED-PROSE').length, enters:p.enters()-before}
  console.log('recalled prose', observed, outcome)
  expect(observed).toEqual({writes:0, enters:0})
})

it('protects a recalled prompt until Codex has rendered it', async () => {
  const p = await codexPane()
  ptyManager.write(p.id, '\x1b[A')
  await tick(25)
  const before = p.enters()
  const brief = ptyManager.queueInput(p.id, 'REVIEW-RECALL-PENDING')
  await brief.decided
  const click = ptyManager.deliverInboxChecked(p.id)
  await tick(5000)
  const outcome = await click
  const observed = {writes:p.typed('REVIEW-RECALL-PENDING').length, enters:p.enters()-before}
  console.log('pending recall', observed, outcome)
  expect(observed).toEqual({writes:0, enters:0})
})
