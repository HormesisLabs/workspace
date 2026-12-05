// 672b r5: the agent's review R4 cover probe, copied verbatim from her detached tree (only this line and `void session` added).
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




it.each([false,true])('R4 human key during final screen read: covered=%s', async (covered) => {
  const p=claudePane()
  p.draw('Try "x"',{faint:true})
  await vi.advanceTimersByTimeAsync(3000)
  const session=ptyManager.getSession(p.id)!
  void session
  const original=internal.composerVetoesWrite.bind(internal)
  let injected=0
  const spy=vi.spyOn(internal,'composerVetoesWrite').mockImplementation(async (id:any,s:any)=>{
    const read=s.screen.read.bind(s.screen)
    const once=vi.spyOn(s.screen,'read').mockImplementationOnce(async()=>{
      const snap=await read()
      injected++
      ptyManager.write(p.id,'human draft')
      return snap
    })
    try {return await original(id,s)} finally {once.mockRestore()}
  })
  const body=covered ? 'REVIEW-LONG-BODY\nsecond line\nthird\nfourth' : 'REVIEW-SHORT-BODY'
  const item=ptyManager.queueInput(p.id,body)
  void item.delivery.catch(()=>{})
  await vi.advanceTimersByTimeAsync(6000)
  expect(spy).toHaveBeenCalled()
  spy.mockRestore()
  expect(injected).toBe(1)
  const writes=ptyInstances.at(-1)!.write.mock.calls.map(c=>String(c[0]))
  console.log('R4 cover race writes',JSON.stringify(writes))
  expect(writes.filter(w=>w!=='human draft')).toEqual([])
})
