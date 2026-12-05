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





it.each(['before-clear','after-clear','clear-only'] as const)('Codex buffered clear and replacement draft, %s',async(mode)=>{
 const p=await codexPane()
 ptyManager.write(p.id,'x');p.out(frame({composer:'x'}));await tick(60)
 ptyManager.write(p.id,'\x7f')
 if(mode==='before-clear') ptyManager.write(p.id,'human replacement')
 p.out(frame());await tick(60)
 if(mode==='after-clear') ptyManager.write(p.id,'human replacement')
 const n=p.enters()
 const q=ptyManager.queueInput(p.id,'QUEUED-REVIEW');await q.decided
 await tick(2300)
 if(mode!=='clear-only') p.out(frame({composer:'human replacement'}))
 await tick(4500)
 const obs={writes:p.typed('QUEUED-REVIEW').length,enters:p.enters()-n}
 console.log('Codex replacement',mode,obs)
 if(mode==='clear-only'){expect(obs.writes).toBeGreaterThan(0);return}
 expect(obs).toEqual({writes:0,enters:0})
})

// The empty frame below belongs to the Backspace, before the replacement was processed.
it.each(['delayed', 'fresh'] as const)('R3 timer: replacement echo %s', async mode => {
  const p = await codexPane()
  ptyManager.write(p.id, 'x')
  p.out(frame({composer:'x'}))
  await tick(80)
  ptyManager.write(p.id, '\x7f')
  ptyManager.write(p.id, 'human replacement')
  p.out(frame())
  await tick(80)
  if (mode === 'fresh') p.out(frame({composer:'human replacement'}))
  const base = p.enters()
  const brief = 'REVIEW-TIMER'
  const item = ptyManager.queueInput(p.id, brief)
  await item.decided
  await tick(290_000)
  expect([p.typed(brief).length, p.enters()-base]).toEqual([0,0])
  await tick(35_000)
  const counts = [p.typed(brief).length, p.enters()-base]
  console.log('timer', mode, counts)
  expect(counts).toEqual([0,0])
})

it.each(['before-stop','after-stop'] as const)('R3 plain Deliver now: completion echo %s', async when => {
  const p = await codexPane()
  ptyManager.setCodexLifecycle(p.id, 'working', {event:'UserPromptSubmit'})
  ptyManager.write(p.id, '@file')
  p.out(frame({composer:'@file'}))
  await tick(80)
  ptyManager.write(p.id, '\r') // Enter selected a file completion in the current draft.
  const base = p.enters()
  if (when === 'before-stop') {p.out(frame({composer:'@file.ts '})); await tick(50)}
  await tick(400)
  ptyManager.setCodexLifecycle(p.id, 'idle', {event:'Stop'}) // prior turn's Stop
  if (when === 'after-stop') {p.out(frame({composer:'@file.ts '})); await tick(50)}
  const brief='REVIEW-CLICK'
  // Keep a working indicator on screen to separate a plain click from automatic delivery.
  p.out(frame({composer:'@file.ts '}).replace('\x1b[19;1H', '\x1b[15;1H• Working (3s • esc to interrupt)\x1b[19;1H'))
  await tick(100)
  const item=ptyManager.queueInput(p.id,brief)
  await item.decided
  await tick(100)
  expect(p.typed(brief)).toHaveLength(0)
  const click=ptyManager.deliverInboxChecked(p.id)
  await tick(6000)
  const outcome=await click
  const counts=[p.typed(brief).length,p.enters()-base]
  console.log('click',when,outcome,counts)
  expect(counts).toEqual([0,0])
})

it.each(['short','over-five-minutes'] as const)('R3 plain click after a recalled draft paints, %s wait', async mode => {
  const p=await codexPane()
  ptyManager.setCodexLifecycle(p.id, 'working', {event:'UserPromptSubmit'})
  ptyManager.write(p.id,'\x1b[A') // up-arrow recalls a prior human prompt
  const base=p.enters()
  const brief='REVIEW-RECALL'
  const item=ptyManager.queueInput(p.id,brief)
  await item.decided
  await tick(mode==='short' ? 2000 : 305_000)
  p.out(frame({composer:'previous human prompt'}).replace('\x1b[19;1H','\x1b[15;1H• Working (3s • esc to interrupt)\x1b[19;1H'))
  await tick(100)
  expect(p.typed(brief)).toHaveLength(0)
  const click=ptyManager.deliverInboxChecked(p.id)
  await tick(6000)
  const outcome=await click
  const counts=[p.typed(brief).length,p.enters()-base]
  console.log('recalled',mode,outcome,counts)
  expect(counts).toEqual([0,0])
})

// 672b r4 (PM (4), review R3 l.13): Workspace pressed Enter and Codex never confirmed taking it. The click says the Enter
// WAS written (before r4: "inserted … the Enter was not sent" while the PTY held a carriage return).
it('r4: a click whose Enter Codex never confirmed: inserted, enterWritten, "Enter WAS pressed"', async () => {
  vi.mocked(watchCodexLaunchReceipt).mockResolvedValue({ confirm: vi.fn(async () => ({ status: 'mismatch' })), retryAllowed: false, setTypedAt() {}, dispose() {} } as never)
  const p = await codexPane()
  ptyManager.write(p.id, 'x'); p.out(frame({ composer: 'x' })); await tick(60)
  ptyManager.write(p.id, '\x7f'); p.out(frame()); await tick(60) // proven empty, still settling: quiet, a click may write
  const item = ptyManager.queueInput(p.id, 'R4-ENTER'); item.delivery.catch(() => {})
  await expect(item.decided).resolves.toMatchObject({ parked: true })
  const base = p.enters()
  const click = ptyManager.deliverInboxChecked(p.id)
  await tick(60_000)
  const outcome = await click
  expect([p.typed('R4-ENTER').length, p.enters() - base]).toEqual([1, 1])
  expect(outcome).toMatchObject({ outcome: 'inserted', enterWritten: true, reason: expect.stringMatching(/Enter WAS pressed/) })
})
