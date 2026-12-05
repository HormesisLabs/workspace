import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
// 278 r3: this file's fake Claude draws no screen. The Enter's composer evidence (claude-screen.ts) has its own tests
// (claude-screen.278, pty-manager-reassert.278); here it reads as present, so these tests keep testing their own gate.
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))

// (Mocks and helpers below are copied from pty-manager-hook-wake.277.test.ts.)
// WS-027 r7, end to end through the REAL pty-manager. A human's keys arrive via
// write() (the renderer's TERMINAL_WRITE funnel); another agent's message
// arrives via queueInput. The structural rule under test:
//  - a message is TYPED only into an untouched composer (no real key press
//    since Workspace last delivered to the pane);
//  - otherwise it parks, and is released only by the human ("Deliver now",
//    which inserts without an Enter) or by a Claude hook boundary
//    (takeInboxForHook), which hands it over without touching the composer.
// No probe from the review rounds may end with a relay typed onto a touched
// composer: each either stays parked or is delivered through the hook.

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) }, app: { getPath: () => '/tmp' } }))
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
  agentOwnsForeground: vi.fn(async () => true), // the agent is up
  agentForegroundObservation: vi.fn(async () => ({ owned: true, takenAt: Date.now() })),
}))
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '',
}))

// Lane 258: these Codex fixtures now supply the session/receipt evidence a
// real TUI provides; draft safety is still exercised through the real inbox.
// This suite drives fake time; provider disk IO belongs to the real-file receipt suite.
vi.mock('./agent-last-message', async original => ({ ...await original<typeof import('./agent-last-message')>(), readAgentLastMessage: async () => ({found:false,conversationId:null,reason:'draft fixture'}) }))
vi.mock('./codex-launch-receipt', async original => ({ ...(await original<typeof import('./codex-launch-receipt')>()), watchCodexLaunchReceipt: async () => ({confirm: async () => ({status:'confirmed'}),retryAllowed:true,setTypedAt() {},dispose() {}}) }))
vi.mock('./tab-store', () => ({tabStore: {findPaneBySessionId: () => ({leaf:{codexSessionId:'fixture'}})}}))

import { ptyManager } from './pty-manager'
import { INBOX } from './draft-inbox'

function spawn(kind: 'claude' | 'codex' | 'shell' = 'claude') {
  const id = ptyManager.create({ cwd: process.cwd(), kind })
  const pty = ptyInstances[ptyInstances.length - 1]
  // founder.139 gate: the agent's TUI has turned its input mode on.
  if (kind !== 'shell') (pty.onData.mock.calls[0][0] as (d: string) => void)('\x1b[?2004h')
  const writes = () => pty.write.mock.calls.map((c) => String(c[0]))
  return { id, pty, writes }
}
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { trackTempDir } from '../test-support/temp-dirs'
import { type WakeReply } from './hook-wake'

// 437 r6: the process tables the verdict reads. `shared` = the shared snapshot (what any caller sees within 1 s);
// `fresh` = a read started after the call. The pane's terminal is the fake pty (pid 4242), a shell; its Claude is 6000.
const tables = vi.hoisted(() => ({ shared: '', fresh: '', reads: [] as string[] }))
vi.mock('./pane-claude-process', async (orig) => {
  const real = await orig<typeof import('./pane-claude-process')>()
  return { ...real, readProcessTable: async (opts: { fresh?: boolean; pids?: readonly number[] } = {}) => {
    tables.reads.push(opts.pids ? 'pids' : opts.fresh ? 'fresh' : 'shared')
    const t = real.parseProcessTable(opts.fresh || opts.pids ? tables.fresh : tables.shared)
    for (const row of t.values()) if (row.startedAt === undefined) t.set(row.pid, { ...row, startedAt: 1_000_000 }) // r14: a ps row always has a start time
    return t
  } }
})
const SHELL_ONLY = '4242 1 /bin/zsh -l\n'
const WITH_CLAUDE = SHELL_ONLY + '6000 4242 claude --resume conv-r1\n'


describe('Martin independent r6 ownership adversarial probes', () => {
 const ids: string[] = []
 let dir = '', transcript = ''
 beforeEach(() => {
  vi.useFakeTimers()
  dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-437-martin-r6-')))
  transcript = join(dir, 'review.jsonl')
  writeFileSync(transcript, '{"type":"system","subtype":"turn_duration"}\n')
  tables.reads.length = 0
 })
 afterEach(async () => {
  ids.splice(0).forEach(id => ptyManager.kill(id))
  await vi.advanceTimersByTimeAsync(INBOX.sweepMs)
  ;(ptyManager as any).draftInbox.dispose()
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
 })
 const settle = async () => { for(let n=0;n<8;n++) await vi.advanceTimersByTimeAsync(0) }
 const make = () => { const p = spawn(); ids.push(p.id); return p }
 function poll(id: string, sid: string, pid: number) {
  const replies: WakeReply[] = []
  ptyManager.inboxPoll(id, {event:'SessionStart',source:'startup',sessionId:sid,claudePid:pid,transcriptPath:transcript}, r=>replies.push(r))
  return replies
 }
 it('one incoming hook with a missing pid performs exactly one fresh read', async () => {
  const p=make(); tables.shared=tables.fresh=SHELL_ONLY
  const replies=poll(p.id,'missing',6000); await settle()
  expect(replies).toEqual([{release:false}])
  expect(tables.reads, 'one poll must not re-enter the decision after its fresh miss').toEqual(['shared','fresh'])
 })
 it('a previously own pid reused by a nested Claude is refused', async () => {
  const p=make(); tables.shared=tables.fresh=WITH_CLAUDE
  expect(poll(p.id,'first-process',6000)).toEqual([]); await settle()
  ;(p.pty.onData.mock.calls[0][0] as (s:string)=>void)('\x1b]133;D;0\x07') // observed Claude exit; shell PTY stays live
  tables.shared=tables.fresh=SHELL_ONLY+'7000 4242 claude --resume replacement\n'
  const replacement=poll(p.id,'replacement-process',7000); await settle()
  expect(replacement).toEqual([])
  tables.shared=tables.fresh += '6000 7000 claude -p nested\n'
  const reused=poll(p.id,'new-nested-session',6000); await settle()
  expect.soft(reused, 'PID reuse must not inherit an exited top-level Claude ownership').toEqual([{release:false}])
  expect.soft(ptyManager.hookIsForeign(p.id,'Stop',{sessionId:'new-nested-session',claudePid:6000})).toBe(true)
 })
 it('sleep release and wake reminting cannot reuse the old own cache', async () => {
  const old=make(); tables.shared=tables.fresh=WITH_CLAUDE
  poll(old.id,'old',6000); await settle()
  ptyManager.release(old.id)
  const next=make(); expect(next.id).not.toBe(old.id)
  ;(next.pty.onData.mock.calls[0][0] as (s:string)=>void)('\x1b]133;D;0\x07') // observed Claude exit; shell PTY stays live
  tables.shared=tables.fresh=SHELL_ONLY+'7000 4242 claude --resume parent\n6000 7000 claude -p nested\n'
  const reused=poll(next.id,'nested-after-wake',6000); await settle()
  expect(reused).toEqual([{release:false}])
 })
 it('fresh own result is accepted and 500 subsequent hooks perform no reads', async () => {
  const p=make(); tables.shared=SHELL_ONLY; tables.fresh=WITH_CLAUDE
  const r=poll(p.id,'owned',6000); await settle()
  expect(r).toEqual([])
  expect(tables.reads).toEqual(['shared','fresh','pids'])
  for(let i=0;i<500;i++) ptyManager.noteTurnStart(p.id,{sessionId:'owned',claudePid:6000})
  await settle();expect(tables.reads).toEqual(['shared','fresh','pids'])
 })
 it('foreign result is reconsidered for the next poll', async () => {
  const p=make();tables.shared=tables.fresh='4242 1 /bin/zsh\n6000 9999 claude\n'
  const first=poll(p.id,'same',6000);await settle();expect(first).toEqual([{release:false}])
  tables.shared=tables.fresh=WITH_CLAUDE
  const second=poll(p.id,'same',6000);await settle();expect(second).toEqual([])
 })
 it('every source label enters the same asleep waker and parks without typing', async () => {
  const sources=['question','needs-you','Workspace monitors','attention','context-update','secrets','lane','restart-resume','graph','pulse','judge','queue-input']
  const wakes:string[]=[]
  ptyManager.setArchivedWaker((dead)=>{
   wakes.push(dead)
   const id=ptyManager.create({cwd:process.cwd(),kind:'claude',autoCommand:'claude --resume own-conversation',deferAutoCommand:true})
   ids.push(id);return id
  })
  try {
   for(const source of sources){
    const h=ptyManager.queueInput('asleep-'+source, 'message from '+source,{source,hookOnly:true})
    void h.delivery.catch(()=>{})
    const id=ids.at(-1)!
    expect(ptyManager.getInboxItems(id)).toMatchObject([{text:'message from '+source,viaHook:true}])
    expect(ptyInstances.at(-1)!.write).not.toHaveBeenCalled()
   }
   expect(wakes).toEqual(sources.map(x=>'asleep-'+x))
  } finally { ptyManager.setArchivedWaker(null) }
 })

})
