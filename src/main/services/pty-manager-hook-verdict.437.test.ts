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
import { WAKE, type HookCaller, type PollInfo, type WakeReply } from './hook-wake'

// 437 r6: the process tables the verdict reads. `shared` = the shared snapshot (what any caller sees within 1 s);
// `fresh` = a read started after the call. The pane's terminal is the fake pty (pid 4242), a shell; its Claude is 6000.
// r7: `starts` gives a pid its process start time (ms), as readProcessTable derives it from `ps` elapsed time.
const tables = vi.hoisted(() => ({ shared: '', fresh: '', reads: [] as string[], starts: new Map<number, number>(), liveStarts: new Map<number, number>(), failLive: false, hold: undefined as Promise<void> | undefined }))
vi.mock('./pane-claude-process', async (orig) => {
  const real = await orig<typeof import('./pane-claude-process')>()
  return { ...real, readProcessTable: async (opts: { fresh?: boolean; pids?: readonly number[] } = {}) => {
    // r8: `pids` = the owner's identity read (one small `ps -p`, not the table).
    tables.reads.push(opts.pids ? 'pids' : opts.fresh ? 'fresh' : 'shared')
    if (opts.pids && tables.hold) await tables.hold // r16: a live read still out
    if (tables.failLive && (opts.pids || opts.fresh)) throw new Error('ps failed') // r10: a live read that errors
    const t = real.parseProcessTable(opts.fresh || opts.pids ? tables.fresh : tables.shared) // a `ps -p` is a live read
    for (const [pid, startedAt] of tables.starts) { const row = t.get(pid); if (row) t.set(pid, { ...row, startedAt }) }
    if (opts.fresh || opts.pids) for (const [pid, startedAt] of tables.liveStarts) { const row = t.get(pid); if (row) t.set(pid, { ...row, startedAt }) } // r14: a live lstart
    for (const row of t.values()) if (row.startedAt === undefined) t.set(row.pid, { ...row, startedAt: 1_000_000 }) // r14: a ps row always has a start time
    return t
  } }
})
const SHELL_ONLY = '4242 1 /bin/zsh -l\n'
const WITH_CLAUDE = SHELL_ONLY + '6000 4242 claude --resume conv-r1\n'

describe('437 r6-r8: one decision per arriving hook; the owner is a process identity checked for each identity hook', () => {
  const ids: string[] = []
  let dir = ''
  let transcript = ''
  beforeEach(() => {
    vi.useFakeTimers()
    dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-437-verdict-')))
    transcript = join(dir, 'S-resumed.jsonl')
    writeFileSync(transcript, '{"type":"system","subtype":"turn_duration"}\n')
    tables.reads.length = 0
    tables.starts.clear()
    tables.liveStarts.clear()
    tables.failLive = false
    tables.hold = undefined
  })
  afterEach(async () => {
    ids.splice(0).forEach((id) => ptyManager.kill(id))
    await vi.advanceTimersByTimeAsync(INBOX.sweepMs)
    ;(ptyManager as unknown as { draftInbox: { dispose(): void } }).draftInbox.dispose()
    vi.useRealTimers()
    rmSync(dir, { recursive: true, force: true })
  })
  const RESUMED: HookCaller = { sessionId: 'S-resumed', claudePid: 6000 }
  function poll(id: string, info: Partial<PollInfo> = {}) {
    const replies: WakeReply[] = []
    const cancel = ptyManager.inboxPoll(id, { event: 'SessionStart', source: 'resume', transcriptPath: transcript, ...RESUMED, ...info }, (r) => replies.push(r))
    return { replies, cancel }
  }
  const settleHooks = async () => { for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0) }

  it('a first hook that arrives before its Claude is in the shared table is own via one fresh read; its tool and turn hooks read nothing, its Stop poll one identity read', async () => {
    const pane = spawn(); ids.push(pane.id)
    tables.shared = SHELL_ONLY // the shared read is from before the resume started
    tables.fresh = WITH_CLAUDE
    const first = poll(pane.id)
    await settleHooks()
    expect(tables.reads, 'r12: the fresh read nominates, a pid-specific live read grants').toEqual(['shared', 'fresh', 'pids'])
    expect(first.replies, 'the pane\'s own resumed Claude: its poll is kept, not refused').toEqual([])
    // Its tool and turn hooks are the cheap path: no process read at all.
    ptyManager.noteTurnStart(pane.id, RESUMED)
    ptyManager.takeInboxForHook(pane.id, 'PostToolUse', { caller: RESUMED })
    await settleHooks()
    expect(tables.reads).toEqual(['shared', 'fresh', 'pids'])
    // r8: its Stop poll claims the owner's privileges: exactly one identity read of its own chain, no table.
    const stopPoll = poll(pane.id, { event: 'Stop', source: undefined })
    await settleHooks()
    expect(stopPoll.replies).toEqual([])
    expect(tables.reads).toEqual(['shared', 'fresh', 'pids', 'pids'])
  })

  it('a pid already in the shared table is decided from it, with no fresh read (the hot path costs no ps)', async () => {
    const pane = spawn(); ids.push(pane.id)
    tables.shared = WITH_CLAUDE
    tables.fresh = WITH_CLAUDE
    const p = poll(pane.id)
    await settleHooks()
    expect(tables.reads, 'r12: no fresh read; the census nominates and one pid-specific read grants').toEqual(['shared', 'pids'])
    expect(p.replies).toEqual([])
  })

  it('a "not the pane\'s" verdict is not sticky: the same session\'s next hook is checked again and can be own', async () => {
    const pane = spawn(); ids.push(pane.id)
    tables.shared = SHELL_ONLY
    tables.fresh = SHELL_ONLY // even the fresh read missed it (ps lagging): judged not the pane's, this once
    const first = poll(pane.id)
    await settleHooks()
    expect(first.replies).toEqual([{ release: false }])
    tables.shared = tables.fresh = WITH_CLAUDE // ps caught up (r12: the live read that grants must show it too)
    const second = poll(pane.id) // the same session, same Claude: checked again
    await settleHooks()
    expect(second.replies, 'the second poll of the same session must not inherit the first verdict').toEqual([])
  })

  it('a nested claude under the pane\'s Claude stays not the pane\'s at every hook', async () => {
    const pane = spawn(); ids.push(pane.id)
    tables.shared = WITH_CLAUDE + '6100 6000 /bin/zsh -c claude -p hi\n6101 6100 claude -p hi\n'
    tables.fresh = tables.shared
    const own = poll(pane.id)
    await settleHooks()
    expect(own.replies).toEqual([])
    for (let i = 0; i < 2; i++) {
      const nested = poll(pane.id, { sessionId: 'S-nested', claudePid: 6101, source: 'startup' })
      await settleHooks()
      expect(nested.replies).toEqual([{ release: false }])
    }
    expect(tables.reads.filter(r => r === 'fresh')).toEqual([]) // every pid was in the shared table
  })

  // ── r7 (Reviewer r6 review): process identity, one decision per hook ──
  const exitMark = (pane: ReturnType<typeof spawn>) => (pane.pty.onData.mock.calls[0][0] as (d: string) => void)('\x1b]133;D;0\x07')

  it('r7: a nested pid in the shared table costs exactly one shared read per poll, never a fresh one', async () => {
    const pane = spawn(); ids.push(pane.id)
    tables.shared = tables.fresh = WITH_CLAUDE + '6100 6000 /bin/zsh -c claude -p hi\n6101 6100 claude -p hi\n'
    poll(pane.id); await settleHooks()
    expect(tables.reads).toEqual(['shared', 'pids'])
    for (let i = 0; i < 3; i++) {
      const nested = poll(pane.id, { sessionId: 'S-nested', claudePid: 6101, source: 'startup' }); await settleHooks()
      expect(nested.replies).toEqual([{ release: false }])
    }
    expect(tables.reads, 'one decision per arriving poll: the poll that awaited its check does not schedule another').toEqual(['shared', 'pids', 'shared', 'shared', 'shared'])
  })

  it('r7: an absent pid costs exactly one shared and one fresh read for the poll, and is refused', async () => {
    const pane = spawn(); ids.push(pane.id)
    tables.shared = tables.fresh = SHELL_ONLY
    const p = poll(pane.id); await settleHooks()
    expect(p.replies).toEqual([{ release: false }])
    expect(tables.reads).toEqual(['shared', 'fresh'])
  })

  it("r7: the shell's exit mark (the pane's Claude exited) drops its ownership; the same pid's next hook is decided again", async () => {
    const pane = spawn(); ids.push(pane.id)
    tables.shared = tables.fresh = WITH_CLAUDE
    poll(pane.id); await settleHooks()
    ptyManager.noteTurnStart(pane.id, RESUMED); await settleHooks()
    expect(tables.reads).toEqual(['shared', 'pids'])
    exitMark(pane)
    tables.shared = tables.fresh = SHELL_ONLY + '7000 4242 claude --resume replacement\n6000 7000 claude -p reused\n'
    const reused = poll(pane.id, { sessionId: 'S-reused', source: 'startup' }); await settleHooks()
    expect(reused.replies, 'pid 6000 now runs under another Claude: not the pane\'s').toEqual([{ release: false }])
    expect(tables.reads).toEqual(['shared', 'pids', 'shared'])
  })

  it('r7: a SessionStart that binds a different Claude drops the old owner (no exit mark seen)', async () => {
    const pane = spawn(); ids.push(pane.id)
    tables.shared = tables.fresh = WITH_CLAUDE
    poll(pane.id); await settleHooks()
    tables.shared = tables.fresh = SHELL_ONLY + '7000 4242 claude --resume replacement\n'
    expect(poll(pane.id, { sessionId: 'S-replacement', claudePid: 7000, source: 'startup' }).replies).toEqual([]); await settleHooks()
    tables.shared = tables.fresh += '6000 7000 claude -p reused\n'
    const reused = poll(pane.id, { sessionId: 'S-reused', source: 'startup' }); await settleHooks()
    expect(reused.replies).toEqual([{ release: false }])
    expect(ptyManager.hookIsForeign(pane.id, 'Stop', { sessionId: 'S-reused', claudePid: 6000 })).toBe(true)
  })

  it('r8: a reused owner pid (another start time, another parent) fails its identity read: not the pane\'s, final (no census after it)', async () => {
    const pane = spawn(); ids.push(pane.id)
    tables.shared = tables.fresh = WITH_CLAUDE
    tables.starts.set(6000, 1_000_000)
    poll(pane.id); await settleHooks()
    // Nothing observed (no exit mark, no launch, no rebind): pid 6000 is now a nested claude under a new Claude 7000.
    tables.shared = tables.fresh = SHELL_ONLY + '7000 4242 claude --resume replacement\n6000 7000 claude --resume nested\n'
    tables.starts.set(6000, 1_090_000)
    tables.reads.length = 0
    const reused = poll(pane.id, { sessionId: 'S-nested', source: 'resume' }); await settleHooks()
    expect(reused.replies, 'a numeric pid match is not the same process').toEqual([{ release: false }])
    expect(tables.reads, 'r10: a failed live identity read is final: no shared census after it').toEqual(['pids'])
    expect(ptyManager.hookIsForeign(pane.id, 'Stop', { sessionId: 'S-nested', claudePid: 6000 })).toBe(true)
  })

  it('578 r2: the census\'s lstart and the granting live lstart are equal: own', async () => {
    const pane = spawn(); ids.push(pane.id)
    tables.shared = tables.fresh = WITH_CLAUDE
    tables.starts.set(6000, 1_000_000)
    tables.liveStarts.set(6000, 1_000_000)
    const p = poll(pane.id); await settleHooks()
    expect(p.replies).toEqual([])
    expect(tables.reads).toEqual(['shared', 'pids'])
    expect((ptyManager as unknown as { hookOwnPids: Map<string, Map<number, unknown>> }).hookOwnPids.get(pane.id)?.has(6000)).toBe(true)
  })

  it('578 r2: one second apart is another process: refused, and nothing is bound', async () => {
    const pane = spawn(); ids.push(pane.id)
    tables.shared = tables.fresh = WITH_CLAUDE
    tables.starts.set(6000, 1_000_000)
    tables.liveStarts.set(6000, 1_001_000)
    const p = poll(pane.id); await settleHooks()
    expect(p.replies).toEqual([{ release: false }])
    expect((ptyManager as unknown as { hookOwnPids: Map<string, Map<number, unknown>> }).hookOwnPids.get(pane.id)?.has(6000) ?? false).toBe(false)
  })

  it('r14: two live reads of a proven owner must show the SAME lstart (no slack): 1 s apart is another process', async () => {
    const pane = spawn(); ids.push(pane.id)
    await ownerMidTurn(pane, 1) // proved with live lstart 1_000_000
    tables.liveStarts.set(6000, 1_001_000)
    const r = await toolDone(pane.id, { ...RESUMED })
    expect(tables.reads).toEqual(['pids'])
    expect(r.out, 'not the proved process: no relay').toBeNull()
    expect(ptyManager.getInboxItems(pane.id)).toHaveLength(1)
  })

  it('r8: the Stop route\'s two calls (hookIsForeign, then takeInboxForHook) share ONE decision through its caller object', async () => {
    const pane = spawn(); ids.push(pane.id)
    tables.shared = tables.fresh = WITH_CLAUDE
    poll(pane.id); await settleHooks()
    tables.reads.length = 0
    const caller = { sessionId: 'S-resumed', claudePid: 6000 } // the route makes ONE per arriving Stop
    const foreign = ptyManager.hookIsForeign(pane.id, 'Stop', caller)
    expect(foreign, 'the owner is answered after its identity read for THIS hook').toBeInstanceOf(Promise)
    expect(await foreign).toBe(false)
    ptyManager.takeInboxForHook(pane.id, 'Stop', { caller })
    await settleHooks()
    expect(tables.reads).toEqual(['pids'])
  })

  it('r8: a decision in flight when the Claude exits (a new lifecycle generation) keeps nothing', async () => {
    const pane = spawn(); ids.push(pane.id)
    tables.shared = tables.fresh = WITH_CLAUDE
    const first = poll(pane.id) // its decision is reading the process table…
    ;(pane.pty.onData.mock.calls[0][0] as (d: string) => void)('\x1b]133;D;0\x07') // …when the Claude exits
    await settleHooks()
    expect(first.replies).toEqual([{ release: false }])
    expect((ptyManager as unknown as { hookOwnPids: Map<string, Map<number, unknown>> }).hookOwnPids.get(pane.id)?.has(6000) ?? false).toBe(false)
  })

  // ── r9 (PM ruling on the r8 gap): a tool hook pays the identity read only when it would hand the inbox over ──
  /** The pane's owner is mid-turn (its poll gone) with `n` messages parked for its next hook boundary. */
  async function ownerMidTurn(pane: ReturnType<typeof spawn>, n: number) {
    tables.shared = tables.fresh = WITH_CLAUDE
    tables.starts.set(6000, 1_000_000)
    const first = poll(pane.id); await settleHooks()
    first.cancel()
    ptyManager.noteTurnStart(pane.id, RESUMED)
    for (let i = 0; i < n; i++) void ptyManager.queueInput(pane.id, `RELAY ${i}`, { source: 'r9 test' }).delivery.catch(() => {})
    await settleHooks()
    expect(ptyManager.getInboxItems(pane.id)).toHaveLength(n)
    tables.reads.length = 0
  }
  /** The /api/agent-tool-done route: ONE caller object, `await hookIsForeign`, then the take. */
  async function toolDone(paneId: string, caller: HookCaller) {
    const pending = ptyManager.hookIsForeign(paneId, 'PostToolUse', caller)
    if (await pending) return { foreign: true, pending, out: null }
    return { foreign: false, pending, out: ptyManager.takeInboxForHook(paneId, 'PostToolUse', { caller }) }
  }

  it('r9: a reused owner pid at a tool hook with messages waiting gets the identity read and takes nothing', async () => {
    const pane = spawn(); ids.push(pane.id)
    await ownerMidTurn(pane, 1)
    // Nothing observed (no exit mark, launch or rebind): pid 6000 is now a nested claude under a new Claude 7000.
    tables.shared = tables.fresh = SHELL_ONLY + '7000 4242 claude --resume replacement\n6000 7000 claude -p nested\n'
    tables.starts.set(6000, 1_090_000)
    const r = await toolDone(pane.id, { sessionId: 'S-nested', claudePid: 6000 })
    expect(r.pending, 'messages waiting: the owner record alone does not answer').toBeInstanceOf(Promise)
    expect(r.foreign).toBe(true)
    expect(r.out).toBeNull()
    expect(tables.reads, 'r10: a failed live identity read is final: no shared census after it').toEqual(['pids'])
    expect(ptyManager.getInboxItems(pane.id), 'the message stays for the pane\'s own Claude').toHaveLength(1)
  })

  it('r9: the real owner at a tool hook with messages waiting passes one identity read and gets them', async () => {
    const pane = spawn(); ids.push(pane.id)
    await ownerMidTurn(pane, 1)
    const r = await toolDone(pane.id, { ...RESUMED })
    expect(r.foreign).toBe(false)
    expect(r.out?.additionalContext).toContain('RELAY 0')
    expect(tables.reads).toEqual(['pids'])
  })

  it('r9: a tool hook with an empty inbox reads nothing (the owner record stands; nothing to misdeliver)', async () => {
    const pane = spawn(); ids.push(pane.id)
    await ownerMidTurn(pane, 0)
    for (let i = 0; i < 50; i++) {
      const r = await toolDone(pane.id, { ...RESUMED })
      expect(r.pending).toBe(false)
      expect(r.out).toBeNull()
    }
    await settleHooks()
    expect(tables.reads).toEqual([])
  })

  // ── r10 (Reviewer r9 review): live evidence is final; handover needs this hook's own current proof ──
  it('r10: an owner whose live identity read errors is refused (fail closed): no census answers instead', async () => {
    const pane = spawn(); ids.push(pane.id)
    await ownerMidTurn(pane, 1)
    tables.failLive = true
    const r = await toolDone(pane.id, { ...RESUMED })
    expect(r.out, 'no proof for this hook: the message waits').toBeNull()
    expect(tables.reads).toEqual(['pids'])
    expect(ptyManager.getInboxItems(pane.id)).toHaveLength(1)
    tables.failLive = false
    const next = await toolDone(pane.id, { ...RESUMED }) // the owner record was not dropped by a read error
    expect(next.out?.additionalContext).toContain('RELAY 0')
  })

  it('r10: a tool hook from a Claude not proved yet (an app restart mid-turn) is decided once, then handed what waits', async () => {
    const pane = spawn(); ids.push(pane.id)
    tables.shared = tables.fresh = WITH_CLAUDE
    ptyManager.noteTurnStart(pane.id, { sessionId: RESUMED.sessionId }) // bound by its session; no proof yet
    void ptyManager.queueInput(pane.id, 'RELAY late', { source: 'r10 test' }).delivery.catch(() => {})
    await settleHooks()
    const r = await toolDone(pane.id, { ...RESUMED })
    expect(r.out?.additionalContext).toContain('RELAY late')
    expect(tables.reads, 'one decision: the shared census nominates, one pid-specific live read grants (r12)').toEqual(['shared', 'pids'])
  })

  // ── r11 (PM): a wake release is a handover: the registered poll's own proof, still current, at the release ──
  /** The owner idle at its prompt, its SessionStart poll registered on a proof (its one decision). */
  async function idleOwnerPoll(pane: ReturnType<typeof spawn>) {
    tables.shared = tables.fresh = WITH_CLAUDE
    const p = poll(pane.id); await settleHooks()
    expect(p.replies, 'registered, held').toEqual([])
    return p
  }
  async function send(pane: ReturnType<typeof spawn>, text: string) {
    void ptyManager.queueInput(pane.id, text, { source: 'r11 test' }).delivery.catch(() => {})
    await vi.advanceTimersByTimeAsync(WAKE.settleMs + INBOX.sweepMs)
    await settleHooks()
  }

  it('r11: a still-valid poll is released the message', async () => {
    const pane = spawn(); ids.push(pane.id)
    const p = await idleOwnerPoll(pane)
    await send(pane, 'RELAY wake')
    expect(p.replies).toHaveLength(1)
    expect(p.replies[0].release).toBe(true)
    expect(p.replies[0].context).toContain('RELAY wake')
  })

  it('r11: an exit mark between registration and release: the poll is dropped, nothing handed over', async () => {
    const pane = spawn(); ids.push(pane.id)
    const p = await idleOwnerPoll(pane)
    exitMark(pane) // the pane's Claude exited: a new generation; the poll's proof is from the old one
    await send(pane, 'RELAY after exit')
    expect(p.replies, 'answered without the message: its hook exits').toEqual([{ release: false }])
    expect(ptyManager.getInboxItems(pane.id).map((i) => i.text)).toEqual(['RELAY after exit'])
    expect(pane.writes().join('')).not.toContain('RELAY after exit')
  })

  it('r11: a rebind between registration and release (another Claude proved own): the old poll is dropped, nothing handed over', async () => {
    const pane = spawn(); ids.push(pane.id)
    const p = await idleOwnerPoll(pane)
    tables.shared = tables.fresh = SHELL_ONLY + '7000 4242 claude --resume replacement\n'
    void ptyManager.hookIsForeign(pane.id, 'SessionStart', { sessionId: 'S-replacement', claudePid: 7000 }) // its one decision: own
    await settleHooks()
    await send(pane, 'RELAY after rebind')
    expect(p.replies).toEqual([{ release: false }])
    expect(ptyManager.getInboxItems(pane.id).map((i) => i.text)).toEqual(['RELAY after rebind'])
  })

  // ── r12 (Reviewer r11 review): the census only nominates; a pid-specific live read in the arrival grants ──
  it('r12: a census nominee whose live start time differs is refused, and nothing is kept', async () => {
    const pane = spawn(); ids.push(pane.id)
    tables.shared = tables.fresh = WITH_CLAUDE
    tables.starts.set(6000, 1_000_000)
    const own = poll(pane.id) // the census row was taken before pid 6000 was reused
    tables.starts.set(6000, 1_090_000) // …the live read sees another process
    await settleHooks()
    expect(own.replies).toEqual([{ release: false }])
    expect(tables.reads).toEqual(['shared', 'pids'])
    expect((ptyManager as unknown as { hookOwnPids: Map<string, Map<number, unknown>> }).hookOwnPids.get(pane.id)?.has(6000) ?? false).toBe(false)
  })

  it('r12: a replacement is still discovered: once the census shows it, its live read grants own', async () => {
    const pane = spawn(); ids.push(pane.id)
    await ownerMidTurn(pane, 1)
    // pid 6000 reused under a new Claude; the census still shows the old row: refused, twice (Reviewer r11).
    tables.shared = WITH_CLAUDE
    tables.fresh = SHELL_ONLY + '7000 4242 claude --resume replacement\n6000 7000 claude -p nested\n'
    tables.starts.set(6000, 1_090_000)
    expect((await toolDone(pane.id, { ...RESUMED })).out).toBeNull()
    expect((await toolDone(pane.id, { ...RESUMED })).out).toBeNull()
    // The real replacement Claude 7000's SessionStart, once the census has caught up: nominated, then granted by its
    // live read; its next tool hook (now the owner) is handed what waits after one identity read.
    tables.shared = tables.fresh
    tables.reads.length = 0
    const start = poll(pane.id, { sessionId: 'S-replacement', claudePid: 7000, source: 'startup' }); await settleHooks()
    expect(start.replies).toEqual([])
    expect(tables.reads).toEqual(['shared', 'pids'])
    const r = await toolDone(pane.id, { sessionId: 'S-replacement', claudePid: 7000 })
    expect(r.out?.additionalContext).toContain('RELAY 0')
    expect(tables.reads).toEqual(['shared', 'pids', 'pids'])
  })

  // ── r13 (Reviewer r12 review): the LIVE chain classifies; a nominee is published only after it; a throw refuses ──
  const EXECED = SHELL_ONLY + '5000 4242 /bin/zsh -l\n6000 5000 claude --resume conv-r1\n'
  it('r13: a cached owner whose parent shell exec\'d into Claude (same pids and starts) is caught by its handover read', async () => {
    const pane = spawn(); ids.push(pane.id)
    tables.shared = tables.fresh = EXECED
    const first = poll(pane.id); await settleHooks()
    expect(first.replies, 'own: shell 5000 between the terminal and the Claude').toEqual([])
    first.cancel()
    ptyManager.noteTurnStart(pane.id, RESUMED)
    void ptyManager.queueInput(pane.id, 'RELAY exec', { source: 'r13 test' }).delivery.catch(() => {})
    await settleHooks()
    tables.fresh = SHELL_ONLY + '5000 4242 claude --resume parent\n6000 5000 claude --resume conv-r1\n' // exec: same pid, parent, start
    tables.reads.length = 0
    const r = await toolDone(pane.id, { ...RESUMED })
    expect(tables.reads).toEqual(['pids'])
    expect(r.out, 'a Claude above it on the live read: nested, no relay').toBeNull()
    expect(ptyManager.getInboxItems(pane.id).map((i) => i.text)).toEqual(['RELAY exec'])
  })

  it('r13: a Codex between the terminal and the caller makes it nested (on the live read)', async () => {
    const pane = spawn(); ids.push(pane.id)
    tables.shared = EXECED
    tables.fresh = SHELL_ONLY + '5000 4242 node /usr/local/lib/node_modules/@openai/codex/bin/codex.js\n6000 5000 claude --resume conv-r1\n'
    const p = poll(pane.id); await settleHooks()
    expect(p.replies).toEqual([{ release: false }])
    expect(tables.reads).toEqual(['shared', 'pids'])
    expect((ptyManager as unknown as { hookOwnPids: Map<string, Map<number, unknown>> }).hookOwnPids.get(pane.id)?.has(6000) ?? false).toBe(false)
  })

  it('r13: an owner poll whose identity read throws is refused: no poll kept, the binding unchanged', async () => {
    const pane = spawn(); ids.push(pane.id)
    await idleOwnerPoll(pane)
    tables.failLive = true
    const again = poll(pane.id, { event: 'Stop', source: undefined }); await settleHooks()
    expect(again.replies).toEqual([{ release: false }])
    expect((ptyManager as unknown as { hookWake: { session(id: string): string | undefined } }).hookWake.session(pane.id)).toBe(RESUMED.sessionId)
    tables.failLive = false
    await send(pane, 'RELAY after error')
    expect(again.replies, 'the refused poll is not released later').toEqual([{ release: false }])
  })

  // ── r16 (Reviewer r15 review): a held poll is released only after a live read of its caller's chain ──
  it('r16: a held poll with messages waiting is released after ONE live read of its chain', async () => {
    const pane = spawn(); ids.push(pane.id)
    const p = await idleOwnerPoll(pane)
    tables.reads.length = 0
    await send(pane, 'RELAY verified')
    expect(tables.reads).toEqual(['pids'])
    expect(p.replies).toHaveLength(1)
    expect(p.replies[0].release).toBe(true)
    expect(p.replies[0].context).toContain('RELAY verified')
  })

  it('r16: a held poll with nothing waiting reads nothing at a wake', async () => {
    const pane = spawn(); ids.push(pane.id)
    const p = await idleOwnerPoll(pane)
    tables.reads.length = 0
    await vi.advanceTimersByTimeAsync(WAKE.settleMs)
    ;(ptyManager as unknown as { hookWake: { kick(id: string): boolean } }).hookWake.kick(pane.id)
    await settleHooks()
    expect(tables.reads).toEqual([])
    expect(p.replies).toEqual([])
  })

  it('r16: a release read that throws drops the poll ({release:false}); the message stays queued', async () => {
    const pane = spawn(); ids.push(pane.id)
    const p = await idleOwnerPoll(pane)
    tables.failLive = true
    await send(pane, 'RELAY read error')
    expect(p.replies).toEqual([{ release: false }])
    expect(ptyManager.getInboxItems(pane.id).map((i) => i.text)).toEqual(['RELAY read error'])
    expect(pane.writes().join('')).not.toContain('RELAY read error')
  })

  it('r16: an exit mark while the release read is out: the generation is re-checked at the take, nothing handed over', async () => {
    const pane = spawn(); ids.push(pane.id)
    const p = await idleOwnerPoll(pane)
    let open!: () => void
    tables.hold = new Promise<void>((r) => { open = r })
    await send(pane, 'RELAY across exit')
    expect(p.replies, 'its read is still out').toEqual([])
    exitMark(pane)
    tables.hold = undefined
    open(); await settleHooks()
    expect(p.replies.some((r) => r.release)).toBe(false)
    expect(JSON.stringify(p.replies)).not.toContain('RELAY across exit')
    expect(ptyManager.getInboxItems(pane.id).map((i) => i.text)).toEqual(['RELAY across exit'])
  })

  it('r16: an ancestor that exec\'d into Codex while the poll was held fails the release read: dropped, the generation moves', async () => {
    const pane = spawn(); ids.push(pane.id)
    tables.shared = tables.fresh = SHELL_ONLY + '5000 4242 /bin/zsh -l\n6000 5000 claude --resume conv-r1\n'
    const p = poll(pane.id); await settleHooks()
    expect(p.replies).toEqual([])
    tables.fresh = SHELL_ONLY + '5000 4242 node /opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js exec parent\n6000 5000 claude --resume conv-r1\n'
    tables.reads.length = 0
    await send(pane, 'RELAY nested')
    expect(tables.reads).toEqual(['pids'])
    expect(p.replies).toEqual([{ release: false }])
    expect(ptyManager.getInboxItems(pane.id).map((i) => i.text)).toEqual(['RELAY nested'])
    // r10: a failed identity read is final: the same caller's next tool hook is not handed the message on its old proof.
    const r = await toolDone(pane.id, { ...RESUMED })
    expect(r.out?.additionalContext).toBeUndefined()
  })

  // ── r17 (Reviewer r16 review): one release read per held poll, owned by one promise chain ──
  const realImmediate = setImmediate // captured at collection: the tests' fake timers fake setImmediate too
  const hookWake = () => (ptyManager as unknown as { hookWake: { forceWake(id: string): boolean } }).hookWake
  /** The owner's poll held, a message queued, its release read held open (`tables.hold`). */
  async function heldRead(pane: ReturnType<typeof spawn>, text: string) {
    const p = await idleOwnerPoll(pane)
    let open!: () => void
    tables.hold = new Promise<void>((r) => { open = r })
    void ptyManager.queueInput(pane.id, text, { source: 'r17 test' }).delivery.catch(() => {})
    await settleHooks()
    tables.reads.length = 0
    return { p, open: () => { tables.hold = undefined; open() } }
  }

  it('r17: two forceWakes while a release read is out start exactly ONE read; one release follows it', async () => {
    const pane = spawn(); ids.push(pane.id)
    const { p, open } = await heldRead(pane, 'RELAY once')
    expect(hookWake().forceWake(pane.id)).toBe(true)
    expect(hookWake().forceWake(pane.id), 'the second attempt rides on the read already out').toBe(true)
    await settleHooks()
    expect(tables.reads).toEqual(['pids'])
    open(); await settleHooks()
    expect(tables.reads).toEqual(['pids'])
    expect(p.replies).toHaveLength(1)
    expect(p.replies[0].release).toBe(true)
    expect(p.replies[0].context).toContain('RELAY once')
  })

  it('r17: the read rejects while a second attempt is in flight: the poll is dropped, the message stays, no unhandled rejection', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (err: unknown) => { unhandled.push(err) }
    process.on('unhandledRejection', onUnhandled)
    try {
      const pane = spawn(); ids.push(pane.id)
      const { p, open } = await heldRead(pane, 'RELAY kept')
      hookWake().forceWake(pane.id)
      hookWake().forceWake(pane.id)
      tables.failLive = true
      open(); await settleHooks()
      await new Promise<void>((r) => realImmediate(r)) // past the point where node reports an unhandled rejection
      expect(tables.reads).toEqual(['pids'])
      expect(p.replies).toEqual([{ release: false }])
      expect(ptyManager.getInboxItems(pane.id).map((i) => i.text)).toEqual(['RELAY kept'])
      expect(pane.writes().join('')).not.toContain('RELAY kept')
      expect(unhandled).toEqual([])
    } finally { process.off('unhandledRejection', onUnhandled) }
  })

  it('r17: the read resolves after the generation moved (an exit mark), with a second attempt in flight: nothing handed over', async () => {
    const pane = spawn(); ids.push(pane.id)
    const { p, open } = await heldRead(pane, 'RELAY stale')
    hookWake().forceWake(pane.id)
    hookWake().forceWake(pane.id)
    exitMark(pane)
    open(); await settleHooks()
    expect(tables.reads).toEqual(['pids'])
    expect(p.replies.some((r) => r.release)).toBe(false)
    expect(JSON.stringify(p.replies)).not.toContain('RELAY stale')
    expect(ptyManager.getInboxItems(pane.id).map((i) => i.text)).toEqual(['RELAY stale'])
  })
})
