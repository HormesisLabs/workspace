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
import { ptyManager } from './pty-manager'

/**
 * 672b, Claude side (founder, 20 Nov: "we're showing send my draft then redeliver when i haven't actually written
 * anything"). Claude 2.1.329 draws its own FAINT text in an empty composer (measured, tmp/next191/672-false-draft-and-
 * messaging-standard/probe/run2): `Try "…"` after Backspace/Esc/clearing, `Press up to edit queued messages` after an
 * Enter while it works. The composer state machine reads that as empty — but only from a redraw AFTER the human's key.
 */
const internal = ptyManager as any
const ids: string[] = []
const RULE = '─'.repeat(60)
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-25T07:00:00Z')) })
afterEach(async () => {
  ids.splice(0).forEach(id => ptyManager.kill(id)); await internal.draftInbox.failAll('test over', 0)
  vi.useRealTimers(); vi.clearAllMocks()
})

function claudePane() {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude' }); ids.push(id)
  const pty = ptyInstances.at(-1)!
  const out = (s: string) => pty.onData.mock.calls[0][0](s)
  out('\x1b[?2004h')
  /** Claude's composer box: `❯ ` and its content (faint when `faint`), the cursor after typed text or at column 2
   *  (`cursorCol` puts it elsewhere: a screen the reader cannot call empty). */
  const draw = (content: string, opts: { faint?: boolean; working?: boolean; cursorCol?: number } = {}) => out(
    `\x1b[2J\x1b[1;1H⏺ an earlier reply${opts.working ? '\x1b[8;1H✻ Pondering… (esc to interrupt)' : ''}`
    + `\x1b[10;1H${RULE}\x1b[11;1H❯ ${opts.faint ? `\x1b[2m${content}\x1b[22m` : content}\x1b[12;1H${RULE}`
    + `\x1b[13;1H  ? for shortcuts\x1b[11;${(opts.cursorCol ?? (opts.faint ? 2 : 2 + content.length)) + 1}H`)
  const writes = () => pty.write.mock.calls.map(c => String(c[0]))
  const typed = (text: string) => writes().filter(w => w.includes(text)).length
  return { id, out, draw, typed, chip: () => ptyManager.getInboxSnapshot()[id] }
}



it.each([true,false])('Claude four spaces then Ctrl-A, cursor at start=%s',async(home)=>{
 const p=claudePane()
 p.draw('Try "x"',{faint:true});await vi.advanceTimersByTimeAsync(50)
 ptyManager.write(p.id,'    ');p.draw('    ',{cursorCol:6});await vi.advanceTimersByTimeAsync(50)
 if(home){ptyManager.write(p.id,'\x01');p.draw('    ',{cursorCol:2});await vi.advanceTimersByTimeAsync(50)}
 const q=ptyManager.queueInput(p.id,'HUMAN-INDENT');await q.decided
 await vi.advanceTimersByTimeAsync(6000)
 console.log('Claude Home',home,'writes',p.typed('HUMAN-INDENT'),'draft',ptyManager.composerDraft(p.id))
 expect(p.typed('HUMAN-INDENT')).toBe(0)
})

it.each(['before-stop', 'after-stop'] as const)('R3 Claude completion painted %s', async order => {
  const p=claudePane()
  p.draw('Try "x"',{faint:true,working:true})
  await vi.advanceTimersByTimeAsync(50)
  ptyManager.write(p.id,'use @src/pa')
  p.draw('use @src/pa',{working:true})
  await vi.advanceTimersByTimeAsync(70)
  ptyManager.write(p.id,'\r')
  const beforeEnter = ptyInstances.at(-1)!.write.mock.calls.filter(c => c[0] === '\r').length
  if(order==='before-stop') {p.draw('use @src/path.ts ');await vi.advanceTimersByTimeAsync(60)}
  await vi.advanceTimersByTimeAsync(420)
  ptyManager.setAgentHookState(p.id,'stop')
  if(order==='after-stop') {p.draw('use @src/path.ts ');await vi.advanceTimersByTimeAsync(60)}
  const item=ptyManager.queueInput(p.id,'REVIEW-CLAUDE')
  await item.decided
  await vi.advanceTimersByTimeAsync(1000)
  const beforeClick = p.typed('REVIEW-CLAUDE')
  const click=ptyManager.deliverInboxChecked(p.id)
  await vi.advanceTimersByTimeAsync(8000)
  const outcome=await click
  console.log('Claude completion',order,'auto',beforeClick,'final',p.typed('REVIEW-CLAUDE'),outcome)
  const enters = ptyInstances.at(-1)!.write.mock.calls.filter(c => c[0] === '\r').length - beforeEnter
  console.log('Claude PTY', order, [p.typed('REVIEW-CLAUDE'), enters])
  expect([p.typed('REVIEW-CLAUDE'), enters]).toEqual([0, 0])
})
