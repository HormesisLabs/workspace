import { transcriptHasSince } from './transcript-tail-token'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
// (Mocks and helpers below are copied from pty-manager-hook-wake.277.test.ts, which copied them from
// pty-manager-draft-safe.test.ts; not shared, so neither file's mocks drift under the other.)
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))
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
  agentOwnsForeground: vi.fn(async () => true),
  agentForegroundObservation: vi.fn(async () => ({ owned: true, takenAt: Date.now() })),
}))
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '',
}))
vi.mock('./agent-last-message', async original => ({ ...await original<typeof import('./agent-last-message')>(), readAgentLastMessage: async () => ({ found: false, conversationId: null, reason: 'fixture' }) }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => null } }))
vi.mock('./pane-claude-process', async (orig) => {
  const real = await orig<typeof import('./pane-claude-process')>()
  // 437 r15: every row with its start time, as a real `ps` row has (every link, the terminal included, needs one).
  const table = new Map([...real.parseProcessTable('4242 1 claude --session-id own\n')].map(([pid, row]) => [pid, { ...row, startedAt: 1_000_000 }]))
  return { ...real, readProcessTable: async () => table }
})

import { mkdtempSync, writeFileSync, appendFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ptyManager } from './pty-manager'
import { INBOX, HOOK_REASON } from './draft-inbox'
import { HOOK_RECEIPT } from './hook-receipt'
import type { HookCaller } from './hook-wake'

/**
 * 327 (325 messaging P1 1): a message handed to the agent at a PostToolUse/Stop hook used to be settled "delivered"
 * the moment the hook's request reached Workspace — before the reply was written. A hook Claude killed (its timeout,
 * the human's Esc) or a broken connection lost the message while its sender read "delivered". Now, through the REAL
 * pty-manager + draft inbox: the handover is provisional until the agent's transcript shows the envelope (the
 * `hook_additional_context` attachment Claude 2.1.285–2.1.287 records, written here into a real temp file); a reply that
 * never reached the hook, or no receipt in time, sends the message back for the next hook. Never typed.
 */
const OWN: HookCaller = { sessionId: 'S-own' }

describe('327: a hook handover is delivered only when it lands', () => {
  beforeAll(async () => {
    await Promise.all([import('./agent-last-message'), import('./claude-discovery'), import('./conversation-tail')])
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
    dir = mkdtempSync(join(tmpdir(), 'hw-327-pty-'))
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

  /** A Claude pane that runs the 277 hooks, mid-turn (its human pressed Enter): messages wait for its next hook. */
  function busyAgent() {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude' })
    ids.push(id)
    const pty = ptyInstances[ptyInstances.length - 1]
    ;(pty.onData.mock.calls[0][0] as (d: string) => void)('\x1b[?2004h')
    ptyManager.noteTurnStart(id, OWN)
    return { id, writes: () => pty.write.mock.calls.map((c) => String(c[0])) }
  }
  /** 437 r10: a hook as its route runs it: ONE caller per arriving hook, `await hookIsForeign`, then the take (only a
   *  hook with its own current proof is handed the inbox). */
  const viaRoute = async (id: string, event: 'PostToolUse' | 'Stop', who: HookCaller, opts: { stopHookActive?: boolean; transcriptPath?: string } = {}) => {
    const caller = { claudePid: 4242, ...who } // the CLAUDE_PID Claude sets (the fake pty is the pane's Claude)
    if (await ptyManager.hookIsForeign(id, event, caller)) return null
    return ptyManager.takeInboxForHook(id, event, { ...opts, caller })
  }
  const tool = (id: string, path: string | null = transcript) => viaRoute(id, 'PostToolUse', OWN, { transcriptPath: path ?? undefined })
  const stop = async (id: string) => {
    ptyManager.setAgentHookState(id, 'stop')
    return viaRoute(id, 'Stop', OWN, { transcriptPath: transcript })
  }
  /** What Claude records when the model gets a hook's additionalContext (measured shape, 277 verifier-r4 transcripts). */
  const landed = (context: string, hookEvent = 'PostToolUse') => appendFileSync(transcript, JSON.stringify(
    { type: 'attachment', attachment: { type: 'hook_additional_context', content: [context], hookName: `${hookEvent}:Bash`, hookEvent } }) + '\n')
  /** Claude's own bookkeeping of a hook (never a receipt). */
  const hookSuccess = (context: string) => appendFileSync(transcript, JSON.stringify({ type: 'attachment', attachment: { type: 'hook_success', content: context } }) + '\n')
  function watch<T>(p: Promise<T>) {
    const state: { settled: boolean; value?: T; error?: unknown } = { settled: false }
    p.then((v) => { state.settled = true; state.value = v }, (e) => { state.settled = true; state.error = e })
    return state
  }

  it('PostToolUse: handed over, but not "delivered" until the transcript shows it', async () => {
    const pane = busyAgent()
    const handle = ptyManager.queueInput(pane.id, 'RELAY one')
    const delivery = watch(handle.delivery)
    await expect(handle.decided).resolves.toMatchObject({ parked: true, reason: HOOK_REASON.boundary })
    const out = (await tool(pane.id))!
    expect(out.additionalContext).toContain('"body":"RELAY one"')
    await advance(0)
    expect(delivery.settled).toBe(false) // the reply has not even been written yet
    ptyManager.hookReplySent(out.handoverId!, true)
    hookSuccess(out.additionalContext!)
    await advance(3 * HOOK_RECEIPT.receiptCheckMs)
    expect(delivery.settled).toBe(false) // written to the hook and run is not "the model got it"
    landed(out.additionalContext!)
    await advance(HOOK_RECEIPT.receiptCheckMs)
    await vi.waitFor(() => expect(delivery).toMatchObject({ settled: true, value: { method: 'hook' } }))
    expect(pane.writes()).toEqual([])
  })

  it('the hook never got the reply (Claude killed it / the connection closed): back first in line at once, handed over again at the next hook', async () => {
    const pane = busyAgent()
    const handle = ptyManager.queueInput(pane.id, 'RELAY lost')
    const delivery = watch(handle.delivery)
    const first = (await tool(pane.id))!
    ptyManager.hookReplySent(first.handoverId!, false)
    await advance(0)
    expect(delivery.settled).toBe(false)
    expect(ptyManager.getInboxItems(pane.id)).toEqual([expect.objectContaining({ text: 'RELAY lost', viaHook: true, reason: HOOK_REASON.missedHook })])
    const second = (await tool(pane.id))!
    expect(second.additionalContext).toContain('"body":"RELAY lost"')
    ptyManager.hookReplySent(second.handoverId!, true)
    landed(second.additionalContext!)
    await advance(HOOK_RECEIPT.receiptCheckMs)
    await vi.waitFor(() => expect(delivery).toMatchObject({ settled: true, value: { method: 'hook' } }))
    expect(pane.writes()).toEqual([])
  })

  it('no receipt within the window: back for the next hook (its Stop), never typed', async () => {
    const pane = busyAgent()
    const handle = ptyManager.queueInput(pane.id, 'RELAY unseen')
    const delivery = watch(handle.delivery)
    const first = (await tool(pane.id))!
    ptyManager.hookReplySent(first.handoverId!, true)
    await advance(HOOK_RECEIPT.receiptMs + HOOK_RECEIPT.receiptCheckMs)
    expect(delivery.settled).toBe(false)
    expect(ptyManager.getInboxItems(pane.id).map((i) => i.text)).toEqual(['RELAY unseen'])
    const atStop = (await stop(pane.id))!
    expect(atStop.additionalContext).toContain('"body":"RELAY unseen"')
    landed(atStop.additionalContext!, 'Stop')
    await advance(HOOK_RECEIPT.receiptCheckMs)
    await vi.waitFor(() => expect(delivery).toMatchObject({ settled: true, value: { method: 'hook' } }))
    expect(pane.writes()).toEqual([])
  })

  it('a message returned by a lost handover goes before newer ones, and every hook hands over only what has not landed', async () => {
    const pane = busyAgent()
    const a = watch(ptyManager.queueInput(pane.id, 'RELAY A').delivery)
    const first = (await tool(pane.id))!
    const b = watch(ptyManager.queueInput(pane.id, 'RELAY B').delivery)
    ptyManager.hookReplySent(first.handoverId!, false)
    expect(ptyManager.getInboxItems(pane.id).map((i) => i.text)).toEqual(['RELAY A', 'RELAY B'])
    const second = (await tool(pane.id))!
    expect(second.additionalContext!.indexOf('RELAY A')).toBeLessThan(second.additionalContext!.indexOf('RELAY B'))
    landed(second.additionalContext!)
    await advance(HOOK_RECEIPT.receiptCheckMs)
    await vi.waitFor(() => expect([a.settled, b.settled]).toEqual([true, true]))
    expect((await tool(pane.id))).toBeNull()
  })

  it(`after ${INBOX.hookMaxMisses} handovers with no receipt it fails, and says why (never repeated forever, never "delivered")`, async () => {
    const pane = busyAgent()
    const undeliverable = vi.fn(async () => {})
    const handle = ptyManager.queueInput(pane.id, 'RELAY never', { onUndeliverable: undeliverable })
    const delivery = watch(handle.delivery)
    for (let i = 0; i < INBOX.hookMaxMisses; i++) {
      const out = (await tool(pane.id))!
      expect(out.additionalContext).toContain('RELAY never')
      ptyManager.hookReplySent(out.handoverId!, false)
    }
    await advance(0)
    expect(delivery.settled).toBe(true)
    expect(String(delivery.error)).toMatch(/handed to the agent's hook 3 times, but its transcript never showed it — not delivered/)
    expect(undeliverable).toHaveBeenCalledWith("handed to the agent's hook 3 times, but its transcript never showed it")
    expect((await tool(pane.id))).toBeNull()
  })

  it('the pane closes while a handover is unconfirmed: not delivered (rejected, never resolved)', async () => {
    const pane = busyAgent()
    const delivery = watch(ptyManager.queueInput(pane.id, 'RELAY closing').delivery)
    await tool(pane.id)
    ptyManager.kill(pane.id)
    ids.splice(ids.indexOf(pane.id), 1)
    await advance(HOOK_RECEIPT.receiptMs)
    expect(delivery.settled).toBe(true)
    expect(String(delivery.error)).toMatch(/not delivered/)
  })

  it('with no transcript to read, the reply fully written to the hook is the evidence; a closed one is not', async () => {
    const pane = busyAgent()
    const one = watch(ptyManager.queueInput(pane.id, 'RELAY nopath').delivery)
    const first = (await tool(pane.id, null))!
    ptyManager.hookReplySent(first.handoverId!, false)
    await advance(0)
    expect(one.settled).toBe(false)
    const second = (await tool(pane.id, null))!
    ptyManager.hookReplySent(second.handoverId!, true)
    await advance(0)
    expect(one).toMatchObject({ settled: true, value: { method: 'hook' } })
  })

  it('a reply never reported (no route watching) is bounded by the window: back for the next hook', async () => {
    const pane = busyAgent()
    const delivery = watch(ptyManager.queueInput(pane.id, 'RELAY unwatched').delivery)
    await tool(pane.id, null)
    await advance(HOOK_RECEIPT.receiptMs + HOOK_RECEIPT.receiptCheckMs)
    expect(delivery.settled).toBe(false)
    expect(ptyManager.getInboxItems(pane.id).map((i) => i.text)).toEqual(['RELAY unwatched'])
  })

  it('the pending count an archive checks covers waiting AND unconfirmed handovers', async () => {
    const pane = busyAgent()
    void ptyManager.queueInput(pane.id, 'RELAY count').delivery.catch(() => {})
    expect(ptyManager.inboxPending(pane.id)).toBe(1)
    const out = (await tool(pane.id))!
    expect(ptyManager.getInboxItems(pane.id)).toEqual([])
    expect(ptyManager.inboxPending(pane.id)).toBe(1) // handed over, not landed: still owed
    landed(out.additionalContext!)
    await advance(HOOK_RECEIPT.receiptCheckMs)
    await vi.waitFor(() => expect(ptyManager.inboxPending(pane.id)).toBe(0))
  })
})
