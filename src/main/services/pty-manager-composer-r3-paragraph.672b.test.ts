import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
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
 * 672b (founder, 25 Nov, screenshot tmp/next191/672b-composer-state/founder-codex-false-draft-2026-11-25.png): a Codex pane
 * "Working (21m 45s)" whose composer shows ONLY the faint placeholder, yet the chip said "9 messages waiting · your draft
 * is in the composer" with "Send my draft first / Keep my draft". He clicked "Send my draft first" three times (main.log
 * 07:39–07:40, pane 474c3d2f). A working Codex takes no typed message anyway: the messages must wait quietly for the turn
 * end, ask him nothing, and still never type beside a real draft.
 *
 * The bytes are REAL: Codex 0.172.0, 120 × 40, recorded chunk by chunk with every key and its time
 * (__fixtures__/codex-0172-midturn.jsonl, from tmp/next191/672b-composer-state/probe/midturn-run2). In it the human types a
 * prompt and sends it (turn starts at ~12.6 s), then MID-TURN types `a follow-up I am still writing` (25.6 s), deletes it
 * with Backspace (28.1 s), one more Backspace on the empty composer (29.0 s), types `queued note: reply ok` + Enter (a
 * steer, 31.9 s), Up (recalls it, 33.2 s), Down (empty again, 34.4 s); the turn ends at ~74 s.
 */
type Ev = { t: number; out?: string; key?: string; snap?: string }
const FIXTURE: Ev[] = readFileSync(join(__dirname, '__fixtures__/codex-0172-midturn.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Ev)
const PROMPT_ENTER = FIXTURE.find((e) => e.key === '\r')!.t

const internal = ptyManager as any
const ids: string[] = []
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-25T06:00:00Z'))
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

/** A Codex pane at the recorded size, replayed up to and including the recorded snapshot `until`: output to the mirror,
 *  keys through the human key funnel, the lifecycle hooks Codex fires at the prompt's Enter. Nothing after that
 *  snapshot is replayed (a variant of the recording where the human stopped there). */
async function replay(until: string) {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex', autoCommand: 'codex', cols: 120, rows: 40 }); ids.push(id)
  const pty = ptyInstances.at(-1)!
  const out = (s: string) => pty.onData.mock.calls[0][0](s)
  out('\x1b]133;A\x07')
  await vi.advanceTimersByTimeAsync(500)
  let clock = 0
  for (const e of FIXTURE) {
    if (e.t > clock) { await vi.advanceTimersByTimeAsync(e.t - clock); clock = e.t }
    if (e.snap === until) break
    if (e.out !== undefined) out(e.out)
    if (e.key !== undefined) ptyManager.write(id, e.key)
    // Codex's own hooks: idle before the first key (its start), working once it takes the prompt.
    if (e.snap === 'idle-start') ptyManager.setCodexLifecycle(id, 'idle', { event: 'Stop' })
    if (e.key === '\r' && e.t === PROMPT_ENTER) { await vi.advanceTimersByTimeAsync(300); clock += 300; /* hook not yet observed */ }
  }
  await vi.advanceTimersByTimeAsync(50)
  const writes = () => pty.write.mock.calls.map(c => String(c[0]))
  const typed = (text: string) => writes().filter(w => w.includes(text)).length
  const chip = () => ptyManager.getInboxSnapshot()[id]
  // The turn's end as Codex draws it when the recording is cut short: the working row (row 32 of 40) erased, the cursor
  // back after the composer's marker (row 36, column 3), then its Stop hook.
  const turnEnds = () => { out('\x1b[32;1H\x1b[2K\x1b[36;3H'); ptyManager.setCodexLifecycle(id, 'idle', { event: 'Stop' }) }
  return { id, out, typed, chip, turnEnds }
}



it.each([false,true])('0.172 working, hook late, a paragraph break in the human draft=%s',async(paragraph)=>{
 const p=await replay('working-typed')
 if(paragraph){
  ptyManager.write(p.id,'\x1b[200~\n\nsecond paragraph\x1b[201~')
  // Grow the composer upward to make room for two continuation rows above the same footer.
  p.out('\x1b[34;1H\x1b[2K› a follow-up I am still writing\x1b[35;1H\x1b[2K\x1b[36;1H\x1b[2K  second paragraph\x1b[36;19H')
  await vi.advanceTimersByTimeAsync(60)
 }
 const session=internal.sessions.get(p.id)
 const shot=session.screen.readNow()
 const working=shot.lines.findIndex((row:string)=>row.includes('esc to interrupt'))
 expect(working).toBeGreaterThanOrEqual(0)
 ptyManager.queueInput(p.id,'MIDTURN-REVIEW');await vi.advanceTimersByTimeAsync(3000)
 const result={asks:!!p.chip()?.draft,writes:p.typed('MIDTURN-REVIEW')}
 console.log('Codex working with paragraph',paragraph,result,'working row',working,'cursor row',shot.cursorY)
 expect(result).toEqual({asks:false,writes:0})
})
