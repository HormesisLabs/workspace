import { transcriptHasSince } from './transcript-tail-token'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
// 278 r3: this file's fake Claude draws no screen. The Enter's composer evidence (claude-screen.ts) has its own tests
// (claude-screen.278, pty-manager-reassert.278); here it reads as present, so these tests keep testing their own gate.
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))

// (Mocks and helpers below are copied from pty-manager-draft-safe.test.ts.)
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
/** Advance fake time until the promise settles (deliveries need several timers). */
async function settle<T>(p: Promise<T>): Promise<T> {
  let done = false
  const watched = p.finally(() => { done = true })
  for (let i = 0; i < 400 && !done; i++) await vi.advanceTimersByTimeAsync(250)
  return watched
}
const typedRelay = (writes: string[], marker = 'RELAY') => writes.some((w) => w.includes(marker))


// 277, through the REAL pty-manager + draft inbox + HookWake: an agent that runs Workspace's 277 hooks (it sent a
// poll or a turn start) gets its messages from a hook — mid-turn at its next tool or end of turn, idle by a wake —
// and NOTHING is typed into its pane. A pane without them keeps the typed path.
// r2: every hook says who ran it (Claude's session id, CLAUDE_PID); a wake counts only on a model-facing transcript
// entry (written here into a real temp file, in the shapes Claude 2.1.285/2.1.286 records).
import { mkdtempSync, writeFileSync, appendFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { WAKE, type HookCaller, type PollInfo, type WakeReply } from './hook-wake'
import { HOOK_REASON } from './draft-inbox'

// The process table the F1 verdict reads: the fake pty (pid 4242) is the pane's Claude itself (as when Claude is
// spawned directly in the terminal); 5001 is a `claude -p` its Bash tool started.
vi.mock('./pane-claude-process', async (orig) => {
  const real = await orig<typeof import('./pane-claude-process')>()
  // 437 r15: every row with its start time, as a real `ps` row has (every link, the terminal included, needs one).
  const table = new Map([...real.parseProcessTable('4242 1 claude --session-id own\n5000 4242 /bin/zsh -c claude -p hi\n5001 5000 claude -p hi\n')].map(([pid, row]) => [pid, { ...row, startedAt: 1_000_000 }]))
  return { ...real, readProcessTable: async () => table }
})

const OWN: HookCaller = { sessionId: 'S-own' }
const NESTED: HookCaller = { sessionId: 'S-nested' }

describe('277: agent messages through hooks, never typed', () => {
  // r3 G4: the Codex delivery path imports these lazily (pty-manager deliverFromInbox, codex launch receipt). Their
  // first, cold transform used to land inside the Codex case's 5 s budget — a timeout at load 15–25 (verifier r2, author
  // r2). Loaded once here, outside any test's clock.
  beforeAll(async () => {
    await Promise.all([import('./agent-last-message'), import('./codex-launch-receipt'), import('./claude-discovery'), import('./conversation-tail')])
  }, 60_000)
  const ids: string[] = []
  let dir = ''
  let transcript = ''
  // 334b: fake-clock jumps must let real asynchronous file probes finish.
  // The probe is serialized behind pending reads; this adds no receipt evidence.
  async function advance(ms: number) {
    await transcriptHasSince(transcript, '__test_flush_only__', 0)
    await vi.advanceTimersByTimeAsync(ms)
    await transcriptHasSince(transcript, '__test_flush_only__', 0)
    await vi.advanceTimersByTimeAsync(0)
  }
  beforeEach(() => {
    vi.useFakeTimers()
    dir = mkdtempSync(join(tmpdir(), 'hw-277-pty-'))
    transcript = join(dir, 'S-own.jsonl')
    writeFileSync(transcript, '{"type":"system","subtype":"turn_duration"}\n')
  })
  afterEach(async () => {
    ids.splice(0).forEach((id) => ptyManager.kill(id))
    await advance(INBOX.sweepMs)
    ;(ptyManager as unknown as { draftInbox: { dispose(): void } }).draftInbox.dispose()
    vi.useRealTimers()
    rmSync(dir, { recursive: true, force: true })
  })
  const claude = () => { const p = spawn(); ids.push(p.id); return p }
  function poll(id: string, info: Partial<PollInfo> = {}) {
    const replies: WakeReply[] = []
    const cancel = ptyManager.inboxPoll(id, { event: 'Stop', transcriptPath: transcript, ...OWN, ...info }, (r) => replies.push(r))
    return { replies, cancel }
  }
  /** What Claude records when the model gets the wake: the woken turn's entry, or a mid-turn queued_command. */
  const record = (context: string, shape: 'woken' | 'queued' | 'queue-operation') => appendFileSync(transcript, JSON.stringify(
    shape === 'woken' ? { type: 'user', message: { role: 'user', content: `<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n<system-reminder>\n${context}\n</system-reminder>` } }
      : shape === 'queued' ? { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: `<task-notification>\n</task-notification>\n<system-reminder>\n${context}\n</system-reminder>` } }
        : { type: 'queue-operation', operation: 'enqueue', content: context }) + '\n')
  /** Claude's output into the pane (what pty-manager's screen mirror and output stamps see). */
  const ptyOut = (pane: ReturnType<typeof spawn>, data: string) => (pane.pty.onData.mock.calls[0][0] as (d: string) => void)(data)
  const turnStart = (id: string, who: HookCaller = OWN) => ptyManager.noteTurnStart(id, who)
  /** 327: a hook boundary as Claude runs it: the reply reaches the hook and Claude records its context for the model (the
   *  `hook_additional_context` attachment, the handover's receipt). The route-only handover id is never printed. */
  const handOver = (out: ReturnType<typeof ptyManager.takeInboxForHook>) => {
    if (!out?.handoverId) return out
    const { handoverId, ...printed } = out
    if (printed.additionalContext) appendFileSync(transcript, JSON.stringify({ type: 'attachment', attachment: { type: 'hook_additional_context', content: [printed.additionalContext] } }) + '\n')
    ptyManager.hookReplySent(handoverId, true)
    return printed
  }
  /** 437 r10: a hook as its route runs it: ONE caller per arriving hook, `await hookIsForeign`, then the take (only a
   *  hook with its own current proof is handed the inbox). */
  const viaRoute = async (id: string, event: 'PostToolUse' | 'Stop', who: HookCaller, opts: { stopHookActive?: boolean; transcriptPath?: string } = {}) => {
    const caller = { claudePid: who.sessionId === NESTED.sessionId ? 5001 : 4242, ...who } // the CLAUDE_PID Claude sets
    if (await ptyManager.hookIsForeign(id, event, caller)) return null
    return ptyManager.takeInboxForHook(id, event, { ...opts, caller })
  }
  const tool = async (id: string, who: HookCaller = OWN) => handOver(await viaRoute(id, 'PostToolUse', who))
  const stop = async (id: string, opts: { stopHookActive?: boolean; who?: HookCaller } = {}) => {
    ptyManager.setAgentHookState(id, 'stop')
    return handOver(await viaRoute(id, 'Stop', opts.who ?? OWN, { stopHookActive: opts.stopHookActive }))
  }
  /** A finished turn: the human's prompt (UserPromptSubmit) then its Stop, with nothing waiting. */
  async function finishedTurn(id: string) {
    turnStart(id)
    expect(await stop(id)).toBeNull()
  }
  const lena = 'claude agent in pane pty-12 (agent-chosen title: "Lena T.")'

  it('without the 277 hooks (no poll, no turn start from it) a message is typed as before', async () => {
    const pane = claude()
    const handle = ptyManager.queueInput(pane.id, 'RELAY')
    await expect(handle.decided).resolves.toMatchObject({ parked: false })
    await expect(settle(handle.delivery)).resolves.toMatchObject({ submitted: true })
    expect(typedRelay(pane.writes())).toBe(true)
  })

  it('Codex has no wake hook: its messages keep the typed, draft-safe path (polls and turn starts from it are refused)', async () => {
    const codex = spawn('codex')
    ids.push(codex.id)
    const p = poll(codex.id)
    expect(p.replies).toEqual([{ release: false }])
    turnStart(codex.id)
    ptyManager.setCodexLifecycle(codex.id, 'idle', { event: 'Stop' })
    const handle = ptyManager.queueInput(codex.id, 'RELAY codex')
    await expect(settle(handle.delivery)).resolves.toMatchObject({ submitted: true })
    expect(typedRelay(codex.writes(), 'RELAY codex')).toBe(true)
  })

  it('IDLE: woken through its poll, nothing typed; the woken turn shows the human who wrote at its START (F4), once; the transcript entry is the receipt (F3)', async () => {
    const pane = claude()
    await finishedTurn(pane.id)
    const p = poll(pane.id)
    const handle = ptyManager.queueInput(pane.id, 'RELAY wake me', { source: lena })
    await expect(handle.decided).resolves.toMatchObject({ parked: true, reason: HOOK_REASON.wake })
    await advance(WAKE.settleMs + INBOX.sweepMs)
    expect(p.replies).toHaveLength(1)
    expect(p.replies[0].release).toBe(true)
    expect(p.replies[0].context).toContain('"body":"RELAY wake me"')
    expect(p.replies[0].context).toContain('Workspace woke you to deliver')
    expect(pane.writes()).toEqual([]) // not one byte
    // The woken turn starts: its UserPromptSubmit carries the human's line.
    expect(turnStart(pane.id)).toEqual({ systemMessage: '✉ To this agent from Lena T. (claude, pty-12): RELAY wake me' })
    record(p.replies[0].context!, 'woken')
    await advance(WAKE.receiptCheckMs)
    await expect(handle.delivery).resolves.toEqual({ typed: false, submitted: false, method: 'hook' })
    expect((await stop(pane.id, { stopHookActive: false }))).toBeNull() // shown once
    expect(pane.writes()).toEqual([])
  })

  it('F3: Claude\'s queue bookkeeping (queue-operation) is not a receipt; the queued_command handed to the model mid-turn is, and its ✉ line comes at that turn\'s next hook (F4)', async () => {
    const pane = claude()
    await finishedTurn(pane.id)
    const p = poll(pane.id)
    const handle = ptyManager.queueInput(pane.id, 'RELAY queued', { source: lena })
    await advance(WAKE.settleMs + INBOX.sweepMs)
    const ctx = p.replies[0].context!
    record(ctx, 'queue-operation')
    await advance(5 * WAKE.receiptCheckMs)
    expect(ptyManager.getInboxItems(pane.id)).toEqual([]) // still in flight, not credited
    let settled = false
    void handle.delivery.then(() => { settled = true })
    await advance(0)
    expect(settled).toBe(false)
    record(ctx, 'queued')
    await advance(WAKE.receiptCheckMs)
    await expect(handle.delivery).resolves.toMatchObject({ method: 'hook' })
    expect((await tool(pane.id))).toEqual({ systemMessage: '✉ To this agent from Lena T. (claude, pty-12): RELAY queued' })
    expect((await tool(pane.id))).toBeNull()
  })

  it('BUSY: a turn running — the poll is never released into it, and its next tool hands the message over', async () => {
    const pane = claude()
    await finishedTurn(pane.id)
    const p = poll(pane.id)
    turnStart(pane.id) // the human pressed Enter
    const handle = ptyManager.queueInput(pane.id, 'RELAY busy')
    await expect(handle.decided).resolves.toMatchObject({ parked: true, reason: HOOK_REASON.boundary })
    // The turn is working: Claude keeps drawing (its spinner), so it never looks idle.
    for (let i = 0; i < 60; i++) { ptyOut(pane, '\x1b[2K✻ Working… (esc to interrupt)\r'); await advance(1_000) }
    expect(p.replies.filter((r) => r.release)).toEqual([])
    expect(pane.writes()).toEqual([])
    const out = (await tool(pane.id))!
    expect(out.additionalContext).toContain('"body":"RELAY busy"')
    expect(out.systemMessage).toBe('✉ To this agent from unidentified caller: RELAY busy')
    await expect(handle.delivery).resolves.toMatchObject({ method: 'hook' })
  })

  it('a poll arriving mid-turn (late, or a compaction\'s SessionStart) with a message waiting is NOT released into the turn', async () => {
    const pane = claude()
    await finishedTurn(pane.id)
    turnStart(pane.id)
    const handle = ptyManager.queueInput(pane.id, 'RELAY late poll')
    void handle.delivery.catch(() => {})
    const p = poll(pane.id, { event: 'SessionStart', source: 'compact' })
    await advance(WAKE.settleMs * 4)
    expect(p.replies.filter((r) => r.release)).toEqual([])
    expect((await tool(pane.id))!.additionalContext).toContain('RELAY late poll')
    expect(pane.writes()).toEqual([])
  })

  it('an interrupted turn (Esc fires no hook): once the pane is silent and its idle prompt is on screen, the poll from before the turn wakes it', async () => {
    const pane = claude()
    await finishedTurn(pane.id)
    const p = poll(pane.id)
    turnStart(pane.id)
    ptyOut(pane, '✻ Working… (esc to interrupt)')
    const handle = ptyManager.queueInput(pane.id, 'RELAY after esc')
    await advance(3_000)
    expect(p.replies).toEqual([]) // still "working" on screen and recently drawn
    ptyOut(pane, '\x1b[2J\x1b[H  ⎿  Interrupted · What should Claude do instead?\r\n❯ \r\n  ? for shortcuts')
    await advance(10_000)
    const released = p.replies.find((r) => r.release)!
    expect(released.context).toContain('RELAY after esc')
    expect(pane.writes()).toEqual([])
    record(released.context!, 'woken')
    await advance(WAKE.receiptCheckMs)
    await expect(handle.delivery).resolves.toMatchObject({ method: 'hook' })
  })

  it('F2: a wake with no receipt is never typed — not after 30 minutes; it waits for the hook, and the next tool hands it over', async () => {
    const pane = claude()
    await finishedTurn(pane.id)
    const p = poll(pane.id)
    const handle = ptyManager.queueInput(pane.id, 'RELAY dropped?')
    await advance(WAKE.settleMs + INBOX.sweepMs)
    expect(p.replies[0]?.release).toBe(true)
    await advance(WAKE.receiptMs + INBOX.sweepMs) // no receipt
    // 320: the release used up its poll, so no wake hook is listening now — the chip says that (and a click may type it).
    expect(ptyManager.getInboxItems(pane.id)).toMatchObject([{ text: 'RELAY dropped?', reason: HOOK_REASON.nohook, viaHook: true }])
    await advance(30 * 60_000)
    expect(pane.writes()).toEqual([])
    turnStart(pane.id)
    expect((await tool(pane.id))!.additionalContext).toContain('RELAY dropped?')
    await expect(handle.delivery).resolves.toMatchObject({ method: 'hook' })
    expect(pane.writes()).toEqual([])
  })

  it('F2: after a missed receipt a FRESH poll wakes it again once the short backoff ends', async () => {
    const pane = claude()
    await finishedTurn(pane.id)
    poll(pane.id)
    const handle = ptyManager.queueInput(pane.id, 'RELAY retry')
    await advance(WAKE.settleMs + INBOX.sweepMs + WAKE.receiptMs + INBOX.sweepMs) // missed
    const fresh = poll(pane.id, { event: 'Notification', notificationType: 'idle_prompt' })
    await advance(WAKE.settleMs + INBOX.sweepMs)
    expect(fresh.replies).toEqual([]) // backed off
    await advance(WAKE.failedBackoffMs)
    const released = fresh.replies.find((r) => r.release)!
    expect(released.context).toContain('RELAY retry')
    record(released.context!, 'woken')
    await advance(WAKE.receiptCheckMs)
    await expect(handle.delivery).resolves.toMatchObject({ method: 'hook' })
    expect(pane.writes()).toEqual([])
  })

  // 320 (founder, 4 Oct): "6 messages waiting — Deliver now" did nothing. Claude kills an async hook at its 600 s default
  // timeout, so every idle agent's wake poll ended 10 min after its turn (21 of 26 live panes had none), the chip said
  // "the agent is working", and the click only said no wake hook was listening. Now the chip tells the truth, and the
  // human's click TYPES the first message where that is safe (the click is the consent); the rest go at that turn's hooks.
  /** Claude's idle screen: its composer box between two rules, the cursor inside it. */
  const idleComposer = (pane: ReturnType<typeof spawn>, text = '') =>
    ptyOut(pane, `\x1b[2J\x1b[H${'─'.repeat(60)}\r\n❯ ${text}\r\n${'─'.repeat(60)}\r\n  ? for shortcuts\x1b[2;${3 + text.length}H`)
  /** Claude ended the pane's poll (its 600 s async-hook timeout, or the hook process died): the request closes. */
  async function idleWithNoHook() {
    const pane = claude()
    await finishedTurn(pane.id)
    poll(pane.id).cancel()
    idleComposer(pane)
    return pane
  }

  it('320: idle with no wake hook (Claude ended its poll) — the chip says so, never "working", and nothing is typed on its own', async () => {
    const pane = await idleWithNoHook()
    const handle = ptyManager.queueInput(pane.id, 'RELAY no poll')
    void handle.delivery.catch(() => {})
    await expect(handle.decided).resolves.toMatchObject({ parked: true, reason: HOOK_REASON.nohook })
    expect(ptyManager.getInboxSnapshot()[pane.id]).toMatchObject({ viaHook: true, noHook: true, reason: HOOK_REASON.nohook })
    await advance(30 * 60_000)
    expect(pane.writes()).toEqual([])
  })

  it('689: a woken turn the human interrupts (Esc: no Stop) leaves no poll; later mail is never typed, the human is told once at 10 min, and the next poll delivers it by wake', async () => {
    // the agent (2), 23 Nov: resumed at 05:51:12Z, woken through her SessionStart(resume) poll at 05:51:15Z, the human's
    // Esc at 05:51:22Z ("[Request interrupted by user]"), then 9 messages parked `nohook` for hours and nobody was told.
    const alerts: Array<{ id: string; alert: { waiting: number } | null }> = []
    ptyManager.setNoHookAlertListener((id, alert) => { alerts.push({ id, alert }); return true })
    try {
      const pane = claude()
      const resumed = poll(pane.id, { event: 'SessionStart', source: 'resume' })
      await advance(0)
      const digest = ptyManager.queueInput(pane.id, 'RELAY lanes digest')
      await advance(WAKE.settleMs + INBOX.sweepMs)
      expect(resumed.replies[0]).toMatchObject({ release: true }) // the wake uses the only poll
      record(resumed.replies[0].context!, 'woken')
      await advance(WAKE.receiptCheckMs)
      await expect(digest.delivery).resolves.toMatchObject({ method: 'hook' })
      turnStart(pane.id)
      ptyOut(pane, '✻ Working… (esc to interrupt)')
      ptyManager.write(pane.id, '\x1b') // the human's Esc: Claude fires no Stop, so no poll is armed again
      ptyOut(pane, '\x1b[2J\x1b[H  ⎿  Interrupted · What should Claude do instead?\r\n')
      idleComposer(pane)
      await advance(10_000)
      const question = ptyManager.queueInput(pane.id, 'RELAY founder question')
      await expect(question.decided).resolves.toMatchObject({ parked: true, reason: HOOK_REASON.nohook })
      // r2 (the agent's review): Workspace never types it on its own, however long it waits.
      await advance(9 * 60_000)
      expect(alerts).toEqual([])
      await advance(2 * 60_000) // past 10 minutes: the human is told, once, with the count
      expect(alerts).toEqual([{ id: pane.id, alert: expect.objectContaining({ waiting: 1 }) }])
      await advance(20 * 60_000)
      expect(typedRelay(pane.writes(), 'RELAY founder question')).toBe(false)
      expect(alerts).toHaveLength(1)
      // Claude's idle_prompt poll comes back by itself: the message goes by wake, typed by nobody, and the item clears.
      const idle = poll(pane.id, { event: 'Notification', notificationType: 'idle_prompt' })
      await advance(WAKE.settleMs + INBOX.sweepMs)
      expect(idle.replies[0]).toMatchObject({ release: true })
      record(idle.replies[0].context!, 'woken')
      await advance(WAKE.receiptCheckMs + INBOX.sweepMs)
      await expect(question.delivery).resolves.toMatchObject({ method: 'hook' })
      await advance(INBOX.sweepMs * 2)
      expect(alerts.at(-1)).toEqual({ id: pane.id, alert: null })
      expect(typedRelay(pane.writes(), 'RELAY founder question')).toBe(false)
    } finally { ptyManager.setNoHookAlertListener(null) }
  })

  it('320/452: Deliver now with no wake hook, the agent idle and its composer empty: EVERY waiting message is TYPED as one and sent, and the click says so', async () => {
    const pane = await idleWithNoHook()
    const one = ptyManager.queueInput(pane.id, 'RELAY one', { source: lena })
    const two = ptyManager.queueInput(pane.id, 'RELAY two', { source: lena })
    void two.delivery.catch(() => {})
    await advance(INBOX.sweepMs * 3)
    expect(pane.writes()).toEqual([])
    const click = await settle(ptyManager.deliverInboxChecked(pane.id))
    expect(click).toEqual({ outcome: 'delivered', count: 2, typedNoHook: { rest: 0 } })
    await expect(one.delivery).resolves.toMatchObject({ submitted: true })
    await expect(two.delivery).resolves.toMatchObject({ submitted: true })
    expect(typedRelay(pane.writes(), 'RELAY one')).toBe(true)
    expect(typedRelay(pane.writes(), 'RELAY two')).toBe(true) // 452: in the same typed message, not left for hooks
    // The typed message starts a turn; nothing is left for its hooks.
    turnStart(pane.id)
    await advance(INBOX.sweepMs * 3)
    expect((await tool(pane.id))?.additionalContext ?? '').not.toContain('RELAY two')
    // That turn's Stop re-arms the wake poll: the next message wakes it, typed by nobody.
    await stop(pane.id, { stopHookActive: true })
    const p = poll(pane.id)
    const three = ptyManager.queueInput(pane.id, 'RELAY three')
    await advance(WAKE.settleMs + INBOX.sweepMs)
    expect(p.replies[0]).toMatchObject({ release: true })
    record(p.replies[0].context!, 'woken')
    await advance(WAKE.receiptCheckMs)
    await expect(three.delivery).resolves.toMatchObject({ method: 'hook' })
    expect(typedRelay(pane.writes(), 'RELAY three')).toBe(false)
  })

  it('320: no wake hook, but the human has a draft in the composer: Deliver now types nothing and says why', async () => {
    const pane = await idleWithNoHook()
    for (const ch of 'my draft') ptyManager.write(pane.id, ch)
    idleComposer(pane, 'my draft')
    const handle = ptyManager.queueInput(pane.id, 'RELAY not into a draft')
    void handle.delivery.catch(() => {})
    await advance(INBOX.sweepMs * 3)
    const before = pane.writes().length
    const click = await settle(ptyManager.deliverInboxChecked(pane.id))
    expect(click.outcome).toBe('held')
    expect(click.outcome === 'held' && click.reason).toMatch(/draft/)
    expect(pane.writes().slice(before)).toEqual([])
    expect(typedRelay(pane.writes(), 'RELAY not into a draft')).toBe(false)
  })

  it('320: no wake hook, but a prompt is showing: Deliver now never types (it would answer the prompt)', async () => {
    const pane = await idleWithNoHook()
    ptyOut(pane, '\x1b[2J\x1b[H Do you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n Esc to cancel')
    const handle = ptyManager.queueInput(pane.id, 'RELAY not an answer')
    void handle.delivery.catch(() => {})
    await advance(INBOX.sweepMs * 3)
    const click = await settle(ptyManager.deliverInboxChecked(pane.id))
    expect(click.outcome).toBe('held')
    expect(pane.writes()).toEqual([])
  })

  it('320: no wake hook while the agent is working: Deliver now types nothing; its next tool takes the message', async () => {
    const pane = await idleWithNoHook()
    turnStart(pane.id)
    ptyOut(pane, '\x1b[2J\x1b[H✻ Working… (esc to interrupt)')
    const handle = ptyManager.queueInput(pane.id, 'RELAY mid-turn')
    const click = await settle(ptyManager.deliverInboxChecked(pane.id))
    expect(click).toMatchObject({ outcome: 'held' })
    expect(click.outcome === 'held' && click.reason).toMatch(/working/)
    expect(pane.writes()).toEqual([])
    expect((await tool(pane.id))!.additionalContext).toContain('RELAY mid-turn')
    await expect(handle.delivery).resolves.toMatchObject({ method: 'hook' })
  })

  it('320 sleep → wake → resume: a pane put to sleep comes back as a new Claude (`--resume`); its SessionStart(resume) poll makes it wakeable at once, a message wakes it without typing, and when Claude later ends that poll the click types', async () => {
    const first = claude()
    await finishedTurn(first.id)
    poll(first.id)
    ptyManager.kill(first.id) // asleep: the PTY and its Claude are gone
    await advance(INBOX.sweepMs)
    const woke = claude() // woken: a fresh PTY running `claude --resume`
    const resumed = poll(woke.id, { event: 'SessionStart', source: 'resume' })
    await advance(0)
    const handle = ptyManager.queueInput(woke.id, 'RELAY after resume')
    await expect(handle.decided).resolves.toMatchObject({ parked: true, reason: HOOK_REASON.wake })
    await advance(WAKE.settleMs + INBOX.sweepMs)
    expect(resumed.replies[0]).toMatchObject({ release: true })
    record(resumed.replies[0].context!, 'woken')
    await advance(WAKE.receiptCheckMs)
    await expect(handle.delivery).resolves.toMatchObject({ method: 'hook' })
    turnStart(woke.id)
    expect((await stop(woke.id))).toBeNull()
    poll(woke.id).cancel() // Claude ends the new poll (its timeout) while the agent sits idle
    idleComposer(woke)
    const later = ptyManager.queueInput(woke.id, 'RELAY later')
    await expect(later.decided).resolves.toMatchObject({ parked: true, reason: HOOK_REASON.nohook })
    expect(await settle(ptyManager.deliverInboxChecked(woke.id))).toEqual({ outcome: 'delivered', count: 1, typedNoHook: { rest: 0 } })
    expect(typedRelay(woke.writes(), 'RELAY later')).toBe(true)
    expect(typedRelay(woke.writes(), 'RELAY after resume')).toBe(false)
  })

  it('F2: Deliver now wakes a BUSY agent through its live poll (Claude queues it into the turn) — never typed', async () => {
    const pane = claude()
    await finishedTurn(pane.id)
    const p = poll(pane.id)
    turnStart(pane.id)
    const handle = ptyManager.queueInput(pane.id, 'RELAY now', { source: lena })
    await advance(INBOX.sweepMs * 3)
    expect(p.replies).toEqual([])
    ptyManager.deliverInbox(pane.id)
    await advance(0)
    expect(p.replies[0]).toMatchObject({ release: true })
    record(p.replies[0].context!, 'queued')
    await advance(WAKE.receiptCheckMs)
    await expect(handle.delivery).resolves.toMatchObject({ method: 'hook' })
    expect((await stop(pane.id))).toEqual({ systemMessage: '✉ To this agent from Lena T. (claude, pty-12): RELAY now' }) // F4
    expect(pane.writes()).toEqual([])
  })

  it('F1 (verifier "endpoints"): a poll from another Claude session never evicts the pane\'s poll and never gets the release', async () => {
    const pane = claude()
    await finishedTurn(pane.id)
    const real = poll(pane.id)
    const foreign = poll(pane.id, { ...NESTED, event: 'SessionStart', source: 'startup' })
    expect(foreign.replies).toEqual([{ release: false }])
    expect(real.replies).toEqual([]) // still held
    const handle = ptyManager.queueInput(pane.id, 'RELAY mine')
    await advance(WAKE.settleMs + INBOX.sweepMs)
    expect(real.replies[0]).toMatchObject({ release: true })
    expect(foreign.replies).toEqual([{ release: false }])
    record(real.replies[0].context!, 'woken')
    await advance(WAKE.receiptCheckMs)
    await expect(handle.delivery).resolves.toMatchObject({ method: 'hook' })
    expect(pane.writes()).toEqual([])
  })

  it('F1: a nested claude\'s hooks (pid under the pane\'s Claude) never take the pane\'s messages nor move its idle/busy state', async () => {
    const pane = claude()
    await finishedTurn(pane.id)
    const real = poll(pane.id, { claudePid: 4242 })
    turnStart(pane.id) // the agent's turn: its Bash tool runs `claude -p`
    const nested = { ...NESTED, claudePid: 5001 }
    const np = poll(pane.id, { ...nested, event: 'SessionStart', source: 'startup' })
    await advance(0)
    expect(np.replies).toEqual([{ release: false }])
    const handle = ptyManager.queueInput(pane.id, 'RELAY not for the nested one')
    await advance(INBOX.sweepMs)
    expect(turnStart(pane.id, nested)).toBeNull()
    expect((await tool(pane.id, nested))).toBeNull() // its tools take nothing
    expect((await stop(pane.id, { who: nested }))).toBeNull() // its Stop does not end the pane's turn…
    await advance(WAKE.settleMs * 4)
    expect(real.replies).toEqual([]) // …so nothing is released into the pane's running turn
    expect((await tool(pane.id))!.additionalContext).toContain('RELAY not for the nested one') // the pane's own next tool
    await expect(handle.delivery).resolves.toMatchObject({ method: 'hook' })
    expect(pane.writes()).toEqual([])
  })

  it('F1: /clear in the pane (same Claude process, new session) moves the pane to the new session', async () => {
    const pane = claude()
    await finishedTurn(pane.id)
    poll(pane.id, { claudePid: 4242 })
    const cleared = { sessionId: 'S-after-clear', claudePid: 4242 }
    const p = poll(pane.id, { ...cleared, event: 'SessionStart', source: 'clear', transcriptPath: join(dir, 'S-after-clear.jsonl') })
    await advance(0)
    expect(p.replies).toEqual([])
    expect(turnStart(pane.id, OWN)).toBeNull() // the old session no longer counts
    expect((await stop(pane.id, { who: cleared }))).toBeNull()
    const handle = ptyManager.queueInput(pane.id, 'RELAY after clear')
    void handle.delivery.catch(() => {})
    await advance(WAKE.settleMs + INBOX.sweepMs)
    expect(p.replies[0]).toMatchObject({ release: true })
  })

  // r3 G1 — the verifier's r2 "f1-forged" group B: anything the agent runs has $CLAUDE_PID and the key, so it can claim a
  // /clear for the pane's own Claude process. That claim is indistinguishable from a real /clear here; what must hold is
  // that the pane never falls back to typing, and that the real session gets the pane back at its next hook.
  it('r3 G1 (verifier group B): a forged same-pid SessionStart(clear) never makes a message typed; the real session takes the pane back at its next hook', async () => {
    const pane = claude()
    const REAL: HookCaller = { ...OWN, claudePid: 4242 }
    poll(pane.id, { ...REAL, event: 'SessionStart', source: 'startup' }) // binds at its SessionStart (after the process check)
    await advance(0)
    turnStart(pane.id, REAL)
    expect((await stop(pane.id, { who: REAL }))).toBeNull() // idle, bound to the real session
    const real = poll(pane.id, REAL)
    poll(pane.id, { sessionId: 'FORGED-1', claudePid: 4242, event: 'SessionStart', source: 'clear', transcriptPath: join(dir, 'FORGED-1.jsonl') })
    await advance(0)
    expect(real.replies).toEqual([{ release: false }]) // its own poll replaced the real one: same process, same proof
    const handle = ptyManager.queueInput(pane.id, 'RELAY after a forged clear', { source: lena })
    await expect(handle.decided).resolves.toMatchObject({ parked: true })
    await advance(30 * 60_000) // the wake, a missed receipt, backoffs: whatever happens meanwhile …
    expect(typedRelay(pane.writes())).toBe(false) // … nothing is ever typed
    expect(ptyManager.getInboxSnapshot()[pane.id]).toBeDefined() // still waiting (the forged session never showed a receipt)
    // The real session's next tool: it is still alive in that process, so the claim was false — it takes the pane back.
    expect((await tool(pane.id, REAL))!.additionalContext).toContain('RELAY after a forged clear')
    await expect(handle.delivery).resolves.toMatchObject({ method: 'hook' })
    expect((await tool(pane.id, { sessionId: 'FORGED-1', claudePid: 4242 }))).toBeNull()
    expect(pane.writes()).toEqual([])
  })

  it('r3 G1: a forged same-pid claim WITHOUT a clear/resume/compact source (any other hook) moves nothing: the real poll stays held and wakes the real agent', async () => {
    const pane = claude()
    const REAL: HookCaller = { ...OWN, claudePid: 4242 }
    poll(pane.id, { ...REAL, event: 'SessionStart', source: 'startup' }) // binds at its SessionStart (after the process check)
    await advance(0)
    turnStart(pane.id, REAL)
    expect((await stop(pane.id, { who: REAL }))).toBeNull()
    const real = poll(pane.id, REAL)
    for (const claim of [{ event: 'SessionStart' }, { event: 'SessionStart', source: 'startup' }, { event: 'Notification', notificationType: 'idle_prompt' }, { event: 'Stop' }]) {
      const f = poll(pane.id, { sessionId: 'FORGED-2', claudePid: 4242, transcriptPath: join(dir, 'FORGED-2.jsonl'), ...claim })
      await advance(0)
      expect(f.replies).toEqual([{ release: false }])
    }
    expect(turnStart(pane.id, { sessionId: 'FORGED-2', claudePid: 4242 })).toBeNull()
    expect((await tool(pane.id, { sessionId: 'FORGED-2', claudePid: 4242 }))).toBeNull()
    expect(real.replies).toEqual([])
    const handle = ptyManager.queueInput(pane.id, 'RELAY to the real one')
    await advance(WAKE.settleMs + INBOX.sweepMs)
    expect(real.replies[0]).toMatchObject({ release: true })
    record(real.replies[0].context!, 'woken')
    await advance(WAKE.receiptCheckMs)
    await expect(handle.delivery).resolves.toMatchObject({ method: 'hook' })
    expect(pane.writes()).toEqual([])
  })

  it('r3 G1: after a real /clear a message is never typed: it waits for the new session (boundary) and goes by its own poll once it shows idle', async () => {
    const pane = claude()
    await finishedTurn(pane.id)
    poll(pane.id, { claudePid: 4242 })
    const cleared = { sessionId: 'S-cleared', claudePid: 4242 }
    const clearedPath = join(dir, 'S-cleared.jsonl')
    const p = poll(pane.id, { ...cleared, event: 'SessionStart', source: 'clear', transcriptPath: clearedPath })
    await advance(0)
    const handle = ptyManager.queueInput(pane.id, 'RELAY right after clear')
    await expect(handle.decided).resolves.toMatchObject({ parked: true, reason: HOOK_REASON.boundary })
    await advance(INBOX.sweepMs * 3)
    expect(pane.writes()).toEqual([])
    expect(p.replies).toEqual([])
    // The new session at its prompt: Claude's idle_prompt (or its first turn's Stop) says idle.
    const idle = poll(pane.id, { ...cleared, event: 'Notification', notificationType: 'idle_prompt', transcriptPath: clearedPath })
    await advance(WAKE.settleMs + INBOX.sweepMs)
    expect(idle.replies[0]).toMatchObject({ release: true })
    appendFileSync(clearedPath, JSON.stringify({ type: 'user', message: { content: `<task-notification>\n</task-notification>\n${idle.replies[0].context}` } }) + '\n')
    await advance(WAKE.receiptCheckMs)
    await expect(handle.delivery).resolves.toMatchObject({ method: 'hook' })
    expect(pane.writes()).toEqual([])
  })

  it('r3 G2: hookIsForeign — a nested Claude\'s hooks are foreign to the pane; its own, a hook with no session id, Codex, and a pane not bound yet are not (fail-open)', async () => {
    const pane = claude()
    expect(await ptyManager.hookIsForeign(pane.id, 'Stop', { sessionId: 'S-own', claudePid: 4242 })).toBe(false) // not bound yet, verdict pending
    await finishedTurn(pane.id)
    poll(pane.id, { claudePid: 4242 })
    await advance(0)
    expect(await ptyManager.hookIsForeign(pane.id, 'Stop', OWN)).toBe(false)
    expect(await ptyManager.hookIsForeign(pane.id, 'Stop', { claudePid: 5001 })).toBe(false) // no session id: as before 277
    expect(await ptyManager.hookIsForeign(pane.id, 'Stop', { ...NESTED, claudePid: 5001 })).toBe(true)
    expect(await ptyManager.hookIsForeign(pane.id, 'Notification', NESTED)).toBe(true)
    // Bound without a pid (its turn hooks carried none): a pid is not the pane's process until a bind records it (r4 H1a).
    expect(await ptyManager.hookIsForeign(pane.id, 'PostToolUse', { sessionId: 'FORGED-3', claudePid: 4242 })).toBe(true)
    const codex = spawn('codex')
    ids.push(codex.id)
    expect(await ptyManager.hookIsForeign(codex.id, 'Stop', NESTED)).toBe(false)
  })

  // r4: the verifier's r3 integration cases V1, V2 and V2b (verifier-r3/harness/verify277r3.pty-int.test.ts), verbatim
  // but for this file's helpers. All three were RED on r3 (verifier-r3/INT-r3.txt).
  const boundSession = (id: string) => (ptyManager as unknown as { hookWake: { session(id: string): string | undefined } }).hookWake.session(id)
  /** Bound to the real session (pid 4242 = the pane's Claude), idle, its poll held. */
  async function boundIdle() {
    const pane = claude()
    const REAL: HookCaller = { ...OWN, claudePid: 4242 }
    poll(pane.id, { ...REAL, event: 'SessionStart', source: 'startup' })
    await advance(0)
    turnStart(pane.id, REAL)
    expect((await stop(pane.id, { who: REAL }))).toBeNull()
    const real = poll(pane.id, REAL)
    return { pane, REAL, real }
  }

  it('r4 H1 (verifier V1): TWO forged same-pid clears in a row — the real session still takes the pane back at its next hook, and its own Notification/Stop are not suppressed', async () => {
    const { pane, REAL } = await boundIdle()
    poll(pane.id, { sessionId: 'FORGED-1', claudePid: 4242, event: 'SessionStart', source: 'clear', transcriptPath: join(dir, 'F1.jsonl') })
    await advance(0)
    poll(pane.id, { sessionId: 'FORGED-2', claudePid: 4242, event: 'SessionStart', source: 'clear', transcriptPath: join(dir, 'F2.jsonl') })
    await advance(0)
    const handle = ptyManager.queueInput(pane.id, 'RELAY after two forged clears', { source: lena })
    await expect(handle.decided).resolves.toMatchObject({ parked: true })
    await advance(5 * 60_000)
    expect(typedRelay(pane.writes())).toBe(false)
    // The real agent's permission prompt (Notification) and its Stop still reach Workspace.
    expect.soft(await ptyManager.hookIsForeign(pane.id, 'Notification', REAL), 'real session\'s Notification suppressed as foreign').toBe(false)
    expect.soft(await ptyManager.hookIsForeign(pane.id, 'Stop', REAL), 'real session\'s Stop suppressed as foreign').toBe(false)
    // The real session's next tool takes the pane back and gets the message.
    expect.soft((await tool(pane.id, REAL))?.additionalContext ?? null, 'real session never gets the message').toContain('RELAY after two forged clears')
    await expect(handle.delivery).resolves.toMatchObject({ method: 'hook' })
    expect(pane.writes()).toEqual([])
  })

  it('r4 H2 (verifier V2): a genuine /clear, then the OLD session\'s poll script re-polls (an `again` hold expiry or a retry) — the pane stays on the new session', async () => {
    const { pane, real } = await boundIdle()
    const N: HookCaller = { sessionId: 'S-new', claudePid: 4242 }
    poll(pane.id, { ...N, event: 'SessionStart', source: 'clear', transcriptPath: join(dir, 'S-new.jsonl') })
    await advance(0)
    expect(real.replies).toEqual([{ release: false }])
    expect(await ptyManager.hookIsForeign(pane.id, 'Notification', N)).toBe(false)
    // The old session's background poll script was between requests: it posts its original body again — same session
    // id, same CLAUDE_PID, event Stop. A poll never takes a pane back (r4 H2): it is answered no.
    const late = poll(pane.id, { ...OWN, claudePid: 4242, event: 'Stop' })
    await advance(0)
    expect(late.replies).toEqual([{ release: false }])
    expect(boundSession(pane.id)).toBe('S-new')
    expect.soft(await ptyManager.hookIsForeign(pane.id, 'Notification', N), 'the live session\'s Notification is now suppressed').toBe(false)
    expect.soft(await ptyManager.hookIsForeign(pane.id, 'Stop', N), 'the live session\'s Stop is now suppressed').toBe(false)
  })

  it('r4 H1 (verifier V2b): a genuine /clear, then ANY late hook from the old session (here its tool-done) — the new session keeps its hooks and gets the message', async () => {
    const { pane } = await boundIdle()
    const N: HookCaller = { sessionId: 'S-new3', claudePid: 4242 }
    poll(pane.id, { ...N, event: 'SessionStart', source: 'clear', transcriptPath: join(dir, 'S-new3.jsonl') })
    await advance(0)
    expect(await ptyManager.hookIsForeign(pane.id, 'Notification', N)).toBe(false)
    await tool(pane.id, { ...OWN, claudePid: 4242 }) // a late PostToolUse from the cleared session
    expect.soft(await ptyManager.hookIsForeign(pane.id, 'Notification', N), 'new session Notification (permission prompt) suppressed after a late old-session hook').toBe(false)
    const handle = ptyManager.queueInput(pane.id, 'RELAY V2b')
    await advance(5 * 60_000)
    expect(typedRelay(pane.writes())).toBe(false)
    expect.soft((await tool(pane.id, N))?.additionalContext ?? null, 'new session never gets the message').toContain('RELAY V2b')
    await expect(handle.delivery).resolves.toMatchObject({ method: 'hook' })
  })

  it('r4 H1(a): a nested Claude (its own pid) stays foreign after forged clears; the pane\'s own pid never is', async () => {
    const { pane, REAL } = await boundIdle()
    for (const f of ['FORGED-A', 'FORGED-B', 'FORGED-C']) {
      poll(pane.id, { sessionId: f, claudePid: 4242, event: 'SessionStart', source: 'clear', transcriptPath: join(dir, `${f}.jsonl`) })
      await advance(0)
    }
    expect(await ptyManager.hookIsForeign(pane.id, 'Stop', { ...NESTED, claudePid: 5001 })).toBe(true)
    expect(await ptyManager.hookIsForeign(pane.id, 'PostToolUse', { ...NESTED, claudePid: 5001 })).toBe(true)
    expect(await ptyManager.hookIsForeign(pane.id, 'Notification', REAL)).toBe(false)
    // Three claims came first; the real session's turn start still takes the pane back.
    turnStart(pane.id, REAL)
    expect(boundSession(pane.id)).toBe('S-own')
  })

  it('a prompt (permission/question) up mid-turn: the message waits for the hook, never released, never typed — however long', async () => {
    const pane = claude()
    turnStart(pane.id)
    ptyManager.setAgentHookState(pane.id, 'notification', 'Claude needs your permission to use Bash')
    const p = poll(pane.id, { event: 'SessionStart', source: 'compact' })
    const handle = ptyManager.queueInput(pane.id, 'RELAY at a prompt')
    void handle.delivery.catch(() => {})
    await advance(30 * 60_000)
    expect(pane.writes()).toEqual([])
    expect(p.replies.filter((r) => r.release)).toEqual([])
    expect(ptyManager.getInboxSnapshot()[pane.id]).toMatchObject({ count: 1 })
  })

  // 370: the reminder is hook FEEDBACK (`additionalContext`), never `decision: block`, which Claude Code shows as a hook error.
  it('Stop reminder: messages handed over mid-turn get one reminder at the turn\'s end (non-error feedback), never twice', async () => {
    const pane = claude()
    turnStart(pane.id)
    void ptyManager.queueInput(pane.id, 'RELAY mid-turn', { source: lena }).delivery
    await advance(INBOX.sweepMs)
    expect((await tool(pane.id))!.additionalContext).toContain('RELAY mid-turn')
    const s1 = (await stop(pane.id))!
    expect(s1.decision).toBeUndefined()
    expect(s1.reason).toBeUndefined()
    expect(s1.additionalContext).toContain('a message from other agents (from Lena T. (claude, pty-12);')
    expect((await stop(pane.id, { stopHookActive: true }))).toBeNull()
    // An earlier agent wake can already set stop_hook_active; this new batch still gets one reminder:
    turnStart(pane.id)
    void ptyManager.queueInput(pane.id, 'RELAY 2').delivery
    await advance(INBOX.sweepMs)
    await tool(pane.id)
    expect((await stop(pane.id, { stopHookActive: true })))!.toHaveProperty('additionalContext')
    expect((await stop(pane.id, { stopHookActive: true }))).toBeNull()
  })

  it('a pane closing answers its poll and settles what was in flight', async () => {
    const pane = claude()
    await finishedTurn(pane.id)
    const p = poll(pane.id)
    const handle = ptyManager.queueInput(pane.id, 'RELAY gone')
    const failed = handle.delivery.catch((e: Error) => e.message)
    await advance(WAKE.settleMs + INBOX.sweepMs)
    expect(p.replies[0]?.release).toBe(true)
    ptyManager.kill(pane.id)
    ids.splice(ids.indexOf(pane.id), 1)
    expect(await failed).toMatch(/not delivered/)
  })
})
