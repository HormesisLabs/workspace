import { transcriptHasSince } from './transcript-tail-token'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
// 278 r3: this file's fake Claude draws no screen. The Enter's composer evidence (claude-screen.ts) has its own tests
// (claude-screen.278, pty-manager-reassert.278); here it reads as present, so these tests keep testing their own gate.
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))

// K1 r2 (founder, judge card 1d3b6585, 3 Dec: "it should be automagical ... if she has something to do she should
// continue if not no"; PM: deliver the carry-on through the agent's own hook, only when the hook's session id equals the
// stopped conversation's id). Through the REAL pty-manager + draft inbox + HookWake (mocks and helpers copied from
// pty-manager-hook-wake.277.test.ts): a message bound to one Claude conversation (`conversation`) is handed over only by a
// hook of that very session while the pane is bound to it — a wake poll or a tool/Stop hook — and NOTHING is typed, on
// any path. Another session (a /clear after the resume, a forked resume) never gets it: it is withdrawn, and its sender
// falls back (login-stop-host: the "moved and is waiting" notice).
//
// K1 r3 (Codex review r1): a wake's answer cannot be taken back, and a /clear or resume before Claude reads it hands it
// to another conversation (item 4), so the bound message never rides a wake: the wake carries WAKE_NUDGE, which names no
// task, and the woken turn's own Stop (or tool) hook takes the message, synchronously inside its conversation, with its
// process's proof. A PID-less poll never speaks for a conversation (item 4). Handed over once: no receipt, never again
// (item 3).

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

import { mkdtempSync, writeFileSync, appendFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { WAKE, type HookCaller, type PollInfo, type WakeReply } from './hook-wake'
import { HOOK_REASON, WAKE_NUDGE } from './draft-inbox'
import { HOOK_RECEIPT } from './hook-receipt'

function spawn() {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude' })
  const pty = ptyInstances[ptyInstances.length - 1]
  ;(pty.onData.mock.calls[0][0] as (d: string) => void)('\x1b[?2004h') // founder.139 gate: the TUI's input mode is on
  const writes = () => pty.write.mock.calls.map((c) => String(c[0]))
  return { id, pty, writes }
}

// The F1 verdict's process table: the fake pty (pid 4242) is the pane's Claude itself.
vi.mock('./pane-claude-process', async (orig) => {
  const real = await orig<typeof import('./pane-claude-process')>()
  const table = new Map([...real.parseProcessTable('4242 1 claude --resume S-stopped\n')].map(([pid, row]) => [pid, { ...row, startedAt: 1_000_000 }]))
  return { ...real, readProcessTable: async () => table }
})

/** The stopped conversation, resumed by the move (`claude --resume S-stopped` keeps its session id: 2.1.335 offers
 *  `--fork-session` to get a new one), and the conversation a /clear after the resume starts in the same process. */
const STOPPED: HookCaller = { sessionId: 'S-stopped', claudePid: 4242 }
const CLEARED: HookCaller = { sessionId: 'S-cleared', claudePid: 4242 }
const CARRY = 'CARRY-ON for S-stopped'

describe('K1 r2: a carry-on bound to its conversation goes only to that conversation\'s hooks, never typed', () => {
  beforeAll(async () => { await Promise.all([import('./agent-last-message'), import('./claude-discovery'), import('./conversation-tail')]) }, 60_000)
  const ids: string[] = []
  let dir = ''
  const tx = (sid: string) => join(dir, `${sid}.jsonl`)
  async function advance(ms: number) {
    await transcriptHasSince(tx('S-stopped'), '__flush__', 0)
    await vi.advanceTimersByTimeAsync(ms)
    await transcriptHasSince(tx('S-stopped'), '__flush__', 0)
    await vi.advanceTimersByTimeAsync(0)
  }
  beforeEach(() => {
    vi.useFakeTimers()
    dir = mkdtempSync(join(tmpdir(), 'hw-k1-carry-'))
    for (const sid of ['S-stopped', 'S-cleared']) writeFileSync(tx(sid), '{"type":"system","subtype":"turn_duration"}\n')
  })
  afterEach(async () => {
    ids.splice(0).forEach((id) => ptyManager.kill(id))
    await advance(INBOX.sweepMs)
    ;(ptyManager as unknown as { draftInbox: { dispose(): void } }).draftInbox.dispose()
    vi.useRealTimers()
    rmSync(dir, { recursive: true, force: true })
  })
  function poll(id: string, who: HookCaller, info: Partial<PollInfo> = {}) {
    const replies: WakeReply[] = []
    const cancel = ptyManager.inboxPoll(id, { event: 'Stop', transcriptPath: tx(who.sessionId!), ...who, ...info }, (r) => replies.push(r))
    return { replies, cancel }
  }
  /** The moved agent: a new PTY running `claude --resume S-stopped`, its SessionStart(resume) poll in (idle at its prompt). */
  async function resumed() {
    const pane = spawn(); ids.push(pane.id)
    const p = poll(pane.id, STOPPED, { event: 'SessionStart', source: 'resume' })
    await advance(0)
    return { pane, p }
  }
  /** The founder types /clear in it: the same Claude process, a new session (its SessionStart(clear) poll, then its Stop). */
  async function cleared(id: string) {
    const p = poll(id, CLEARED, { event: 'SessionStart', source: 'clear' })
    await advance(0)
    ptyManager.noteTurnStart(id, CLEARED)
    ptyManager.setAgentHookState(id, 'stop')
    await viaRoute(id, 'Stop', CLEARED)
    return p
  }
  const viaRoute = async (id: string, event: 'PostToolUse' | 'Stop', who: HookCaller) => {
    const caller = { ...who }
    if (await ptyManager.hookIsForeign(id, event, caller)) return null
    return ptyManager.takeInboxForHook(id, event, { caller, transcriptPath: tx(who.sessionId!) })
  }
  const carry = (id: string) => ptyManager.queueInput(id, CARRY, { source: 'login-resume', conversation: 'S-stopped' } as Parameters<typeof ptyManager.queueInput>[2])
  const typed = (pane: ReturnType<typeof spawn>) => pane.writes().filter((w) => w.includes('CARRY-ON'))

  /** The transcript shows a handover's envelope (Claude wrote it into that conversation). */
  const landed = (sid: string, context: string) => appendFileSync(tx(sid), JSON.stringify({ type: 'user', message: { role: 'user', content: `<task-notification>\n</task-notification>\n<system-reminder>\n${context}\n</system-reminder>` } }) + '\n')
  /** Every handover that carried the carry-on: wake answers and hook outputs. */
  const handovers = (replies: WakeReply[], outs: Array<{ additionalContext?: string } | null>) => [...replies.map((r) => r.context), ...outs.map((o) => o?.additionalContext)].filter((c) => c?.includes(CARRY))

  it('(a) resumed in the stopped conversation: its wake carries only the nudge; the woken turn\'s own Stop hook takes the carry-on; nothing typed; delivered on its receipt', async () => {
    const { pane, p } = await resumed()
    const handle = carry(pane.id)
    await expect(handle.decided).resolves.toMatchObject({ parked: true, reason: HOOK_REASON.wake })
    await advance(WAKE.settleMs + INBOX.sweepMs)
    expect(p.replies).toHaveLength(1)
    expect(p.replies[0]).toMatchObject({ release: true })
    expect(p.replies[0].context).toContain(JSON.stringify(WAKE_NUDGE).slice(1, -1)) // the envelope's JSON body
    expect(p.replies[0].context).not.toContain(CARRY)
    landed('S-stopped', p.replies[0].context!)
    await advance(WAKE.receiptCheckMs)
    // The woken turn ends: its Stop hook, of the stopped conversation and proved its own, takes the carry-on.
    ptyManager.noteTurnStart(pane.id, STOPPED)
    const out = await viaRoute(pane.id, 'Stop', STOPPED)
    expect(out?.additionalContext).toContain(CARRY)
    landed('S-stopped', out!.additionalContext!)
    await advance(HOOK_RECEIPT.receiptCheckMs)
    await expect(handle.delivery).resolves.toMatchObject({ typed: false, submitted: false, method: 'hook' })
    expect(pane.writes()).toEqual([])
  })

  it('review r1 item 4: a poll with no CLAUDE_PID (no process proof) never speaks for the conversation: no wake carries it, nor its nudge; withdrawn', async () => {
    const pane = spawn(); ids.push(pane.id)
    const p = poll(pane.id, { sessionId: 'S-stopped' }, { event: 'SessionStart', source: 'resume' })
    await advance(0)
    expect(ptyManager.hookSessionOf(pane.id)).toBe('S-stopped') // bound by its session id alone
    const handle = carry(pane.id)
    void handle.decided.catch(() => {})
    await advance(WAKE.settleMs + INBOX.sweepMs)
    expect(handovers(p.replies, [])).toEqual([])
    expect(p.replies.filter((r) => r.release)).toEqual([])
    await expect(handle.delivery).resolves.toMatchObject({ withdrawn: true })
    expect(typed(pane)).toEqual([])
  })

  it('review r1 item 4: released, then /clear before Claude reads it: the carry-on was never in the answer; the new conversation\'s Stop gets nothing; withdrawn', async () => {
    const { pane, p } = await resumed()
    const handle = carry(pane.id)
    void handle.decided.catch(() => {})
    await advance(WAKE.settleMs + INBOX.sweepMs)
    expect(p.replies.filter((r) => r.release)).toHaveLength(1)
    // The founder types /clear: the released answer (the nudge) is read by the new conversation, whose Stop follows.
    const next = poll(pane.id, CLEARED, { event: 'SessionStart', source: 'clear' })
    await advance(0)
    landed('S-cleared', p.replies[0].context!)
    ptyManager.noteTurnStart(pane.id, CLEARED)
    const out = await viaRoute(pane.id, 'Stop', CLEARED)
    await advance(WAKE.receiptMs)
    expect(handovers([...p.replies, ...next.replies], [out])).toEqual([])
    await expect(handle.delivery).resolves.toMatchObject({ withdrawn: true })
    expect(typed(pane)).toEqual([])
  })

  it('review r1 item 3: handed over once with no receipt: never again, at any later hook or wake; withdrawn', async () => {
    const { pane, p } = await resumed()
    const handle = carry(pane.id)
    void handle.decided.catch(() => {})
    await advance(WAKE.settleMs + INBOX.sweepMs)
    await advance(WAKE.receiptMs) // whatever the wake carried: no receipt
    ptyManager.noteTurnStart(pane.id, STOPPED)
    const first = await viaRoute(pane.id, 'Stop', STOPPED)
    await advance(HOOK_RECEIPT.receiptMs + HOOK_RECEIPT.finalProbeMs + HOOK_RECEIPT.receiptCheckMs) // no receipt
    ptyManager.noteTurnStart(pane.id, STOPPED)
    const second = await viaRoute(pane.id, 'Stop', STOPPED)
    const again = poll(pane.id, STOPPED)
    await advance(WAKE.failedBackoffMaxMs + WAKE.settleMs + INBOX.sweepMs)
    expect(handovers([...p.replies, ...again.replies], [first, second])).toHaveLength(1)
    await expect(handle.delivery).resolves.toMatchObject({ withdrawn: true })
    expect(typed(pane)).toEqual([])
  })

  it('(c) the pane is in another conversation now (/clear after the resume): no poll of it gets the carry-on; withdrawn; nothing typed, not even on Deliver now', async () => {
    const { pane, p } = await resumed()
    const next = await cleared(pane.id)
    const handle = carry(pane.id)
    void handle.decided.catch(() => {})
    await advance(WAKE.settleMs + INBOX.sweepMs)
    // The resumed session's poll was answered "no" by the new one; the new session's poll never carries the carry-on.
    expect([...p.replies, ...next.replies].filter((r) => r.release && r.context?.includes(CARRY))).toEqual([])
    await ptyManager.deliverInboxChecked(pane.id).catch(() => null)
    await advance(WAKE.settleMs + INBOX.sweepMs)
    expect([...p.replies, ...next.replies].filter((r) => r.release && r.context?.includes(CARRY))).toEqual([])
    await expect(handle.delivery).resolves.toMatchObject({ withdrawn: true })
    expect(typed(pane)).toEqual([])
  })

  it('(a) mid-turn: a tool hook of the stopped conversation takes it; nothing typed', async () => {
    const { pane } = await resumed()
    ptyManager.noteTurnStart(pane.id, STOPPED) // e.g. the agent is already running a turn of that conversation
    const handle = carry(pane.id)
    void handle.decided.catch(() => {})
    const out = await viaRoute(pane.id, 'PostToolUse', STOPPED)
    expect(out?.additionalContext).toContain(CARRY)
    expect(typed(pane)).toEqual([])
  })

  it('(c) mid-turn in another conversation: its tool hook never takes the carry-on; withdrawn; nothing typed', async () => {
    const { pane } = await resumed()
    await cleared(pane.id)
    ptyManager.noteTurnStart(pane.id, CLEARED)
    const handle = carry(pane.id)
    void handle.decided.catch(() => {})
    const out = await viaRoute(pane.id, 'PostToolUse', CLEARED)
    expect(out?.additionalContext ?? '').not.toContain(CARRY)
    await advance(0)
    await expect(handle.delivery).resolves.toMatchObject({ withdrawn: true })
    expect(typed(pane)).toEqual([])
  })

  it('never handed to an inbox read (a read cannot say which conversation reads it), never typed', async () => {
    const { pane } = await resumed()
    ptyManager.noteTurnStart(pane.id, STOPPED)
    const handle = carry(pane.id)
    void handle.decided.catch(() => {})
    const read = ptyManager.readOwnInbox(pane.id)
    expect(read.items.map((i) => i.text)).toEqual([])
    await read.settle(true)
    expect(ptyManager.getInboxItems(pane.id).map((i) => i.text)).toEqual([CARRY]) // still waiting for its hook
    expect(typed(pane)).toEqual([])
  })
})
