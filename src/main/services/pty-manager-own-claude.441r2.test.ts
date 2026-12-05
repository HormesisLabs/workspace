import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
// 278 r3: this file's fake Claude draws no screen. The Enter's composer evidence (claude-screen.ts) has its own tests
// (claude-screen.278, pty-manager-reassert.278); here it reads as present, so these tests keep testing their own gate.
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))

// 441 r2: harness (mocks, fake process tables) copied from pty-manager-hook-verdict.437.test.ts.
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
import { installFreshStartApi, setFreshStartHandoff } from './context-caps/fresh-start-route'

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
import type { HookCaller } from './hook-wake'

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

describe("441 r2: a standing 'Allow for this agent' rule answers only the pane's own top-level Claude, proven for the hook (fail closed)", () => {
  const ids: string[] = []
  let dir = ''
  beforeEach(() => {
    vi.useFakeTimers()
    dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-441r2-own-')))
    writeFileSync(join(dir, 'x'), '')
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
  const OWN: HookCaller = { sessionId: 'S-own', claudePid: 6000 }
  const NESTED: HookCaller = { sessionId: 'S-nested', claudePid: 6101 }

  it("the pane's own Claude: proven by this hook's identity read", async () => {
    const pane = spawn(); ids.push(pane.id)
    tables.shared = tables.fresh = WITH_CLAUDE
    expect(await ptyManager.hookIsPanesOwnClaude(pane.id, { ...OWN })).toBe(true)
    expect(tables.reads, 'the census nominates, a pid-specific live read grants').toEqual(['shared', 'pids'])
  })

  it('a nested Claude in the same pane (a claude -p the agent started) never is, before or after the own one', async () => {
    const pane = spawn(); ids.push(pane.id)
    tables.shared = tables.fresh = WITH_CLAUDE + '6100 6000 /bin/zsh -c claude -p hi\n6101 6100 claude -p hi\n'
    expect(await ptyManager.hookIsPanesOwnClaude(pane.id, { ...NESTED })).toBe(false)
    expect(await ptyManager.hookIsPanesOwnClaude(pane.id, { ...OWN })).toBe(true)
    expect(await ptyManager.hookIsPanesOwnClaude(pane.id, { ...NESTED })).toBe(false)
  })

  it('unproven is no: no pid, no session, a live read that fails, a Claude missing from every read, a shell pane', async () => {
    const pane = spawn(); ids.push(pane.id)
    tables.shared = tables.fresh = WITH_CLAUDE
    expect(await ptyManager.hookIsPanesOwnClaude(pane.id, { sessionId: 'S-own' })).toBe(false)
    expect(await ptyManager.hookIsPanesOwnClaude(pane.id, { claudePid: 6000 })).toBe(false)
    expect(await ptyManager.hookIsPanesOwnClaude(pane.id, undefined)).toBe(false)
    tables.failLive = true
    expect(await ptyManager.hookIsPanesOwnClaude(pane.id, { ...OWN })).toBe(false)
    tables.failLive = false
    tables.shared = tables.fresh = SHELL_ONLY
    expect(await ptyManager.hookIsPanesOwnClaude(pane.id, { ...OWN })).toBe(false)
    const shell = spawn('shell'); ids.push(shell.id)
    tables.shared = tables.fresh = WITH_CLAUDE
    expect(await ptyManager.hookIsPanesOwnClaude(shell.id, { ...OWN })).toBe(false)
  })

  // 725 r7: the clear hand-off's route with the REAL predicate: an unverified caller binds nothing.
  it('the SessionStart(clear) route answers and binds only for a completed own verdict', async () => {
    const pane = spawn(); ids.push(pane.id)
    const bound: string[] = []
    let handler!: (req: unknown, res: unknown) => Promise<void>
    installFreshStartApi({ post: (_p: string, _a: unknown, h: typeof handler) => { handler = h } } as never, (() => {}) as never,
      (id, caller) => ptyManager.hookProvesPanesClaude(id, caller))
    setFreshStartHandoff((_pane, conversation) => { bound.push(conversation); return 'pointer' })
    const ask = async (sessionId: string, claudePid?: number) => {
      let out: unknown
      await handler({ body: { paneId: pane.id, sessionId, claudePid, source: 'clear' } }, { json: (v: unknown) => { out = v }, status: () => ({ json: () => {} }) })
      return out
    }
    tables.shared = tables.fresh = WITH_CLAUDE + '6100 6000 /bin/zsh -c claude -p hi\n6101 6100 claude -p hi\n'
    expect(await ask('S-nested', 6101)).toEqual({})
    expect(await ask('S-nopid')).toEqual({})
    tables.failLive = true
    expect(await ask('S-unread', 6000)).toEqual({})
    tables.failLive = false
    expect(bound).toEqual([])
    // A human's own /clear: the pane's Claude, a session id not seen before.
    expect(await ask('S-cleared', 6000)).toEqual({ additionalContext: 'pointer' })
    expect(bound).toEqual(['S-cleared'])
    setFreshStartHandoff(null)
  })
})
