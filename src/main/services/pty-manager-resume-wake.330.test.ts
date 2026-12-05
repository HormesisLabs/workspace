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
import { INBOX, HOOK_REASON, RESUME_HOOK_WAIT_MS } from './draft-inbox'
import { mkdtempSync, writeFileSync, appendFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { WAKE, type PollInfo, type WakeReply } from './hook-wake'
import { PROMPT_WAIT_MAX_MS } from './shell-integration'

// The process table the 277 F1 verdict reads: the fake pty (pid 4242) is the pane's Claude itself.
vi.mock('./pane-claude-process', async (orig) => {
  const real = await orig<typeof import('./pane-claude-process')>()
  const table = real.parseProcessTable('4242 1 claude --resume S-own\n')
  return { ...real, readProcessTable: async () => table }
})

// 330, through the REAL pty-manager + draft inbox + HookWake: a Claude pane RESUMED (woken from sleep by the message
// itself, or restored after a relaunch) has sent no hook in this app run yet. Its SessionStart(resume) poll takes the
// message; nothing is typed while it comes, and nothing is typed if it never does (the chip says so). Measured before
// the fix: 324 soak E, the message typed 2.3 s after the wake (tmp/next191/324-delivery-soak/r4/E-strict.log).
describe('330: a message that wakes a resumed Claude is never typed', () => {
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
    dir = mkdtempSync(join(tmpdir(), 'hw-330-pty-'))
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

  /** A pane as restore / unarchive makes it: its `claude --resume` deferred until the pane is woken. */
  function resumable(autoCommand = 'claude --resume S-own') {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand, deferAutoCommand: true })
    ids.push(id)
    const pty = ptyInstances[ptyInstances.length - 1]
    ;(pty.onData.mock.calls[0][0] as (d: string) => void)('\x1b[?2004h')
    const writes = () => pty.write.mock.calls.map((c) => String(c[0]))
    return { id, pty, writes }
  }
  /** The resumed session's SessionStart(resume) poll, as hook-toast.js sends it. */
  function sessionStart(id: string, info: Partial<PollInfo> = {}) {
    const replies: WakeReply[] = []
    ptyManager.inboxPoll(id, { event: 'SessionStart', source: 'resume', transcriptPath: transcript, sessionId: 'S-own', ...info }, (r) => replies.push(r))
    return replies
  }
  const typedRelay = (writes: string[]) => writes.some((w) => w.includes('RELAY'))
  /** Advance fake time until the promise settles (deliveries need several timers). */
  async function settle<T>(p: Promise<T>): Promise<T> {
    let done = false
    const watched = p.finally(() => { done = true })
    for (let i = 0; i < 400 && !done; i++) await advance(250)
    return watched
  }

  it('woken by the message (unarchive fires the resume): it waits for the SessionStart(resume) poll and goes through it, never typed', async () => {
    const pane = resumable()
    expect(ptyManager.triggerDeferredAutoCommand(pane.id)).toBe(true) // unarchiveLeaf({ fire: true })
    await advance(PROMPT_WAIT_MAX_MS + 1_000) // the launch line waits for the shell's first prompt
    expect(pane.writes().some((w) => w.includes('claude --resume S-own'))).toBe(true)
    const handle = ptyManager.queueInput(pane.id, 'RELAY after relaunch')
    await expect(handle.decided).resolves.toMatchObject({ parked: true, reason: HOOK_REASON.resuming })
    expect(ptyManager.getInboxSnapshot()[pane.id]).toMatchObject({ viaHook: true, reason: HOOK_REASON.resuming })
    expect(ptyManager.getInboxSnapshot()[pane.id].noHook).toBeUndefined()
    // The 324 E measurement typed it 2.3 s after the wake; here 20 s pass with the agent at its prompt: not one byte.
    await advance(20_000)
    expect(typedRelay(pane.writes())).toBe(false)
    // Claude's SessionStart(resume) hook arms the poll: the wake releases the message through it.
    const replies = sessionStart(pane.id)
    await advance(WAKE.settleMs + INBOX.sweepMs)
    expect(replies).toHaveLength(1)
    expect(replies[0].release).toBe(true)
    expect(replies[0].context).toContain('"body":"RELAY after relaunch"')
    appendFileSync(transcript, JSON.stringify({ type: 'user', message: { role: 'user', content: `<task-notification>\n</task-notification>\n<system-reminder>\n${replies[0].context}\n</system-reminder>` } }) + '\n')
    await advance(WAKE.receiptCheckMs)
    await expect(handle.delivery).resolves.toEqual({ typed: false, submitted: false, method: 'hook' })
    expect(typedRelay(pane.writes())).toBe(false)
  })

  it('a resume not fired yet (asleep until revealed): the message fires it and still waits for the poll, never typed', async () => {
    const pane = resumable()
    const handle = ptyManager.queueInput(pane.id, 'RELAY to a sleeper')
    await expect(handle.decided).resolves.toMatchObject({ parked: true, reason: HOOK_REASON.resuming })
    await advance(20_000)
    expect(typedRelay(pane.writes())).toBe(false)
    const replies = sessionStart(pane.id)
    await advance(WAKE.settleMs + INBOX.sweepMs)
    expect(replies[0]?.release).toBe(true)
    expect(replies[0].context).toContain('RELAY to a sleeper')
    expect(typedRelay(pane.writes())).toBe(false)
  })

  it('the poll never arms: after RESUME_HOOK_WAIT_MS the chip says so honestly (Deliver now offered), and it is still never typed', async () => {
    const pane = resumable()
    ptyManager.triggerDeferredAutoCommand(pane.id)
    const handle = ptyManager.queueInput(pane.id, 'RELAY no hook')
    await expect(handle.decided).resolves.toMatchObject({ parked: true, reason: HOOK_REASON.resuming })
    await advance(RESUME_HOOK_WAIT_MS + 2 * INBOX.sweepMs)
    expect(ptyManager.getInboxSnapshot()[pane.id]).toMatchObject({ viaHook: true, noHook: true, reason: HOOK_REASON.resumeNoHook })
    expect(HOOK_REASON.resumeNoHook).toMatch(/did not start within 90 s/)
    expect(HOOK_REASON.resumeNoHook).toMatch(/Deliver now/)
    await advance(10 * 60_000)
    expect(typedRelay(pane.writes())).toBe(false)
    let settled = false
    void handle.delivery.then(() => { settled = true }, () => { settled = true })
    await advance(0)
    expect(settled).toBe(false) // still waiting, not dropped
  })

  it('a FRESH Claude (not a resume) keeps the typed first-brief path', async () => {
    const pane = resumable('claude')
    ptyManager.triggerDeferredAutoCommand(pane.id)
    const handle = ptyManager.queueInput(pane.id, 'RELAY first brief')
    await expect(handle.decided).resolves.toMatchObject({ parked: false })
    await expect(settle(handle.delivery)).resolves.toMatchObject({ submitted: true })
    expect(typedRelay(pane.writes())).toBe(true)
  })
})
