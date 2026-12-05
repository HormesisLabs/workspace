import { transcriptHasSince } from './transcript-tail-token'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
// 278 r3: this file's fake Claude draws no screen. The Enter's composer evidence (claude-screen.ts) has its own tests
// (claude-screen.278, pty-manager-reassert.278); here it reads as present, so these tests keep testing their own gate.
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))

// L1 (3 Dec): agents sleep when idle and wake only on a message. Mocks copied from pty-manager-draft-safe.test.ts via
// Fable's lifecycle probe (tmp/next191/accounts-design/lifecycle-fable-probe-idle-clock.test.ts.txt).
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
// L1 r2: what the pane's conversation file says (`restProven` reads it); the default is "no conversation read".
const lastMessage = vi.hoisted(() => ({ value: { found: false, conversationId: null, reason: 'draft fixture' } as Record<string, unknown> }))
vi.mock('./agent-last-message', async original => ({ ...await original<typeof import('./agent-last-message')>(), readAgentLastMessage: async () => lastMessage.value }))
vi.mock('./codex-launch-receipt', async original => ({ ...(await original<typeof import('./codex-launch-receipt')>()), watchCodexLaunchReceipt: async () => ({confirm: async () => ({status:'confirmed'}),retryAllowed:true,setTypedAt() {},dispose() {}}) }))
vi.mock('./tab-store', () => ({tabStore: {findPaneBySessionId: () => ({leaf:{codexSessionId:'fixture', claudeSessionId: 'S-own'}})}}))

import { ptyManager } from './pty-manager'
import { INBOX } from './draft-inbox'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { type PollInfo, type WakeReply } from './hook-wake'
import { PROMPT_WAIT_MAX_MS } from './shell-integration'

// The process table the 277 F1 verdict reads: the fake pty (pid 4242) is the pane's Claude itself.
vi.mock('./pane-claude-process', async (orig) => {
  const real = await orig<typeof import('./pane-claude-process')>()
  const table = real.parseProcessTable('4242 1 claude --resume S-own\n')
  return { ...real, readProcessTable: async () => table }
})

import { pickSuspensionCandidates, type SuspensionRow } from './agent-suspension'
import { idleSince, type GcPane } from './agent-gc'

import { FEATURES } from '../../shared/feature-flags'
import { idleClockShadow, idleNotSleeping } from './idle-clock-shadow'

const setV2 = (on: boolean) => { (FEATURES as { idleClockV2: boolean }).idleClockV2 = on }

describe('L1 A/B · the idle clock reads only real work (idleClockV2), through the real pty-manager + HookWake', () => {
  const ids: string[] = []
  let dir = ''
  let transcript = ''
  const MIN = 60_000
  async function advance(ms: number) {
    await transcriptHasSince(transcript, '__test_flush_only__', 0)
    await vi.advanceTimersByTimeAsync(ms)
    await vi.dynamicImportSettled() // L1 r2: the conversation read behind restProven imports agent-last-message lazily
    await transcriptHasSince(transcript, '__test_flush_only__', 0)
    await vi.advanceTimersByTimeAsync(0)
  }
  beforeEach(() => {
    vi.useFakeTimers()
    dir = mkdtempSync(join(tmpdir(), 'hw-l1-idle-'))
    transcript = join(dir, 'S-own.jsonl')
    writeFileSync(transcript, '{"type":"system","subtype":"turn_duration"}\n')
  })
  afterEach(async () => {
    setV2(false)
    lastMessage.value = { found: false, conversationId: null, reason: 'draft fixture' }
    ids.splice(0).forEach((id) => ptyManager.kill(id))
    await advance(INBOX.sweepMs)
    ;(ptyManager as unknown as { draftInbox: { dispose(): void } }).draftInbox.dispose()
    vi.useRealTimers()
    rmSync(dir, { recursive: true, force: true })
  })
  async function resumed() {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume S-own', deferAutoCommand: true })
    ids.push(id)
    const pty = ptyInstances[ptyInstances.length - 1]
    const feed = pty.onData.mock.calls[0][0] as (d: string) => void
    feed('\x1b[?2004h')
    expect(ptyManager.triggerDeferredAutoCommand(id)).toBe(true)
    await advance(PROMPT_WAIT_MAX_MS + 1_000)
    feed('\x1b[2J\x1b[H✻ Welcome to Claude Code\r\n╭──╮\r\n❯ \r\n')
    await advance(12_000)
    ptyManager.setSessionVisible(id, false)
    return { id, feed }
  }
  const row = (id: string): SuspensionRow => ({ ...ptyManager.getSuspensionSnapshot(Date.now()).find((x) => x.sessionId === id)!, resumable: true, obligations: [] })
  const picked = (id: string) => pickSuspensionCandidates([row(id)], { liveAgentBudget: 30, idleSuspendMinutes: 20 }, Date.now()).includes(id)
  const idleClock = (id: string) => {
    const rt = ptyManager.getSessionRuntime(id)!
    return Date.now() - idleSince({ lastAgentOutputAt: rt.lastAgentOutputAt, lastHumanInputAt: 0, lastOutputAt: rt.lastOutputAt, activityAt: rt.activityAt } as GcPane)
  }

  /** hook-toast.js `poll`: one hook process, re-posting its ORIGINAL body each time Workspace answers `again` (every 230 s). */
  async function pollLoop(id: string, body: PollInfo, totalMs: number, sample: (t: number) => void) {
    const start = Date.now()
    let reposts = 0
    const post = () => { ptyManager.inboxPoll(id, body, (r: WakeReply) => { if (r.again) { reposts++; post() } }) }
    post()
    while (Date.now() - start < totalMs) { await advance(MIN); sample(Date.now() - start) }
    return reposts
  }
  const resumePoll: PollInfo = { event: 'SessionStart', source: 'resume', transcriptPath: '', sessionId: 'S-own' }

  it('A (flag off = the 618 clock, unchanged): a resumed pane with only SessionStart re-posts never ages past 230 s', async () => {
    const { id } = await resumed()
    let maxIdle = 0, everPicked = false
    const reposts = await pollLoop(id, { ...resumePoll, transcriptPath: transcript }, 60 * MIN, () => { maxIdle = Math.max(maxIdle, idleClock(id)); everPicked ||= picked(id) })
    expect(reposts).toBeGreaterThan(12)
    expect(maxIdle).toBeLessThan(5 * MIN)
    expect(everPicked).toBe(false)
  }, 120_000)

  it('A (idleClockV2): the same pane ages through every re-post and the 20 min timer picks it; sessionStartAt still moves (terms accept)', async () => {
    setV2(true)
    const { id } = await resumed()
    let maxIdle = 0, firstPickedMin = -1
    const reposts = await pollLoop(id, { ...resumePoll, transcriptPath: transcript }, 60 * MIN, (t) => {
      maxIdle = Math.max(maxIdle, idleClock(id))
      if (firstPickedMin < 0 && picked(id)) firstPickedMin = Math.round(t / MIN)
    })
    expect(reposts).toBeGreaterThan(12)
    expect(maxIdle).toBeGreaterThanOrEqual(59 * MIN)
    expect(firstPickedMin).toBeGreaterThanOrEqual(20)
    expect(firstPickedMin).toBeLessThanOrEqual(22)
    // The stamp itself is untouched (inboxPoll is not changed): terms-accept.ts:244 still sees a fresh SessionStart.
    expect(Date.now() - (ptyManager.sessionStartAt(id) ?? 0)).toBeLessThan(5 * MIN)
  }, 120_000)

  it('A (idleClockV2): a fresh pane whose brief never landed (startup poll) ages the same way', async () => {
    setV2(true)
    const { id } = await resumed()
    let maxIdle = 0
    await pollLoop(id, { ...resumePoll, source: 'startup', transcriptPath: transcript }, 40 * MIN, () => { maxIdle = Math.max(maxIdle, idleClock(id)) })
    expect(maxIdle).toBeGreaterThanOrEqual(39 * MIN)
  }, 120_000)

  it('A control (idleClockV2): a real turn still counts, and the Stop poll after it ages from that turn', async () => {
    setV2(true)
    const { id, feed } = await resumed()
    ptyManager.inboxPoll(id, { ...resumePoll, transcriptPath: transcript }, () => {})
    await advance(30 * MIN)
    ptyManager.noteTurnStart(id, { sessionId: 'S-own' })
    ptyManager.clearAgentBlockedOnToolUse(id)
    feed('\r\n⏺ Done.\r\n')
    ptyManager.setAgentHookState(id, 'stop')
    expect(idleClock(id)).toBeLessThan(MIN)
    let firstPickedMin = -1
    await pollLoop(id, { event: 'Stop', transcriptPath: transcript, sessionId: 'S-own' }, 30 * MIN, (t) => { if (firstPickedMin < 0 && picked(id)) firstPickedMin = Math.round(t / MIN) })
    expect(firstPickedMin).toBeGreaterThanOrEqual(20)
    expect(firstPickedMin).toBeLessThanOrEqual(21)
  }, 120_000)

  it('A control (idleClockV2): the human\'s keys count as work', async () => {
    setV2(true)
    const { id } = await resumed()
    await advance(25 * MIN)
    ptyManager.write(id, 'h')
    expect(idleClock(id)).toBeLessThan(MIN)
  }, 120_000)

  it('B (idleClockV2): a hookless Claude run whose conversation proves its turn ended ages from its launch through footer repaints and is picked; flag off it never is', async () => {
    const UPDATE_CHECK = '\x1b[?25l\x1b[H\r\x1b[100C\x1b[69B\x1b[38;2;153;153;153mChecking for updates\x1b[39m\x1b[75;1H\x1b[72;3H\x1b[?25h'
    const run = async (v2: boolean) => {
      setV2(v2)
      const { id, feed } = await resumed()
      let firstPickedMin = -1
      for (let m = 1; m <= 70; m++) {
        await advance(MIN)
        if (m % 15 === 0) feed(UPDATE_CHECK) // the rest footer, painted with no hook, no key, no turn
        if (firstPickedMin < 0 && picked(id)) firstPickedMin = m
      }
      return firstPickedMin
    }
    // One pane per test: in this rig a second pane's lazy import of agent-last-message can resolve the unmocked module.
    lastMessage.value = { found: true, conversationId: 'S-own', text: 'done', timestamp: 1, turnEnded: true, turnStartedAt: null, fromCurrentTurn: true } // its conversation file ends on a finished turn: rest is proven
    const v2 = await run(true)
    expect(v2).toBeGreaterThanOrEqual(20)
    expect(v2).toBeLessThanOrEqual(21)
  }, 120_000)

  it('B (flag off): the same hookless pane, rest proven, is never picked (618 clock)', async () => {
    lastMessage.value = { found: true, conversationId: 'S-own', text: 'done', timestamp: 1, turnEnded: true, turnStartedAt: null, fromCurrentTurn: true }
    setV2(false)
    const { id, feed } = await resumed()
    for (let m = 1; m <= 70; m++) {
      await advance(MIN)
      if (m % 15 === 0) feed('\x1b[?25l\x1b[H\r\x1b[100C\x1b[69B\x1b[38;2;153;153;153mChecking for updates\x1b[39m\x1b[75;1H\x1b[72;3H\x1b[?25h')
      expect(picked(id)).toBe(false)
    }
  }, 120_000)

  it('B r2 (idleClockV2): a hookless turn that has NOT ended keeps the output clock across output pauses (review r1 item 1)', async () => {
    setV2(true)
    lastMessage.value = { found: true, conversationId: 'S-own', text: null, timestamp: 1, turnEnded: false, turnStartedAt: null, fromCurrentTurn: true }
    const { id, feed } = await resumed()
    // An hour of a hookless turn: a burst, then a pause of a few minutes (a silent tool), again and again.
    for (let m = 1; m <= 60; m++) {
      await advance(MIN)
      if (m % 4 === 0) feed(`\r\x1b[2K⏺ step ${m}\r\n`)
      expect(picked(id)).toBe(false)
    }
    feed('\r\x1b[2K⏺ still going\r\n')
    await advance(3_000) // the classifier already reads idle (2 s window); the clock must not
    expect(Date.now() - row(id).lastOutputAt).toBeLessThan(5_000)
    expect(picked(id)).toBe(false)
  }, 120_000)

  it('B r3 (idleClockV2): an unfinished hookless turn stays awake through 70 min of TOTAL silence (a long tool call; review r2 item 1)', async () => {
    setV2(true)
    lastMessage.value = { found: true, conversationId: 'S-own', text: null, timestamp: 1, turnEnded: false, turnStartedAt: null, fromCurrentTurn: true }
    const { id, feed } = await resumed()
    feed('\r\x1b[2K⏺ Bash(npm run build)\r\n') // the last output: the tool starts, then nothing at all
    for (let m = 1; m <= 70; m++) {
      await advance(MIN)
      expect(picked(id)).toBe(false)
    }
    expect(Date.now() - ptyManager.getSessionRuntime(id)!.lastOutputAt).toBeGreaterThanOrEqual(69 * MIN) // silent past three 20 min timers
    expect(Date.now() - row(id).idleClocks!.work).toBeLessThan(5_000) // the clock reads the open turn as now
  }, 120_000)

  it('B r4 (idleClockV2): an unfinished turn stays held across failed/inconclusive reads until a read shows it ended (review r3)', async () => {
    setV2(true)
    const OPEN = { found: true, conversationId: 'S-own', text: null, timestamp: 1, turnEnded: false, turnStartedAt: null, fromCurrentTurn: true }
    lastMessage.value = OPEN
    const { id, feed } = await resumed()
    feed('\r\x1b[2K⏺ Bash(npm run build)\r\n')
    for (let m = 1; m <= 5; m++) { await advance(MIN); expect(picked(id)).toBe(false) }
    // The file becomes unreadable / shows no turn for 70 min of total silence: proves nothing, so the hold stays.
    const inconclusive = [{ found: false, conversationId: 'S-own', reason: 'transcript file not found' }, { found: true, conversationId: 'S-own', text: null, timestamp: null, turnEnded: null, turnStartedAt: null, fromCurrentTurn: null }]
    for (let m = 1; m <= 70; m++) {
      lastMessage.value = inconclusive[m % 2]
      await advance(MIN)
      expect(picked(id)).toBe(false)
    }
    expect(Date.now() - ptyManager.getSessionRuntime(id)!.lastOutputAt).toBeGreaterThanOrEqual(70 * MIN)
    lastMessage.value = OPEN // readable again, still unfinished: still held
    await advance(MIN)
    expect(picked(id)).toBe(false)
    // Only positive completion releases it.
    lastMessage.value = { found: true, conversationId: 'S-own', text: 'done', timestamp: 2, turnEnded: true, turnStartedAt: null, fromCurrentTurn: true }
    let first = -1
    for (let m = 1; m <= 5 && first < 0; m++) { await advance(MIN); if (picked(id)) first = m }
    expect(first).toBeGreaterThan(0)
  }, 120_000)

  it('B r3 (idleClockV2): when the file then shows the turn ended, the same pane ages and is picked', async () => {
    setV2(true)
    lastMessage.value = { found: true, conversationId: 'S-own', text: null, timestamp: 1, turnEnded: false, turnStartedAt: null, fromCurrentTurn: true }
    const { id } = await resumed()
    for (let m = 1; m <= 30; m++) { await advance(MIN); expect(picked(id)).toBe(false) } // the app reads state every few s
    lastMessage.value = { found: true, conversationId: 'S-own', text: 'done', timestamp: 2, turnEnded: true, turnStartedAt: null, fromCurrentTurn: true }
    let first = -1
    for (let m = 1; m <= 5 && first < 0; m++) { await advance(MIN); if (picked(id)) first = m }
    expect(first).toBeGreaterThan(0) // aged from its launch (30+ min ago) once rest is proven
  }, 120_000)

  it('B r2 (idleClockV2): no conversation read, or input after the read, is not proof of rest', async () => {
    setV2(true)
    const { id, feed } = await resumed()
    // No read at all (the default): output keeps the clock, as on the 618 clock.
    await advance(25 * MIN)
    feed('\x1b[?25l\x1b[HChecking for updates\x1b[?25h')
    await advance(MIN)
    expect(picked(id)).toBe(false)
    // A read that says "ended", then the human types: the proof is void until a newer read.
    lastMessage.value = { found: true, conversationId: 'S-own', text: 'done', timestamp: 1, turnEnded: true, turnStartedAt: null, fromCurrentTurn: true }
    await advance(10_000)
    ptyManager.getSuspensionSnapshot(Date.now()) // kicks the read
    await advance(1_000)
    ptyManager.write(id, 'x')
    expect(Date.now() - row(id).lastOutputAt).toBeLessThan(2_000)
  }, 120_000)

  it('ALIGN r3 (public: founderTools and idleClockV2 off): the sweep\'s snapshot starts no conversation read; v2 or the founder build does', async () => {
    const flags = FEATURES as { founderTools: boolean }
    const shipped = flags.founderTools
    try {
      const { id } = await resumed()
      const s = (ptyManager as unknown as { sessions: Map<string, { claudeTurnProbeAt?: number; claudeTurnProbePending?: boolean }> }).sessions.get(id)!
      // The read is started synchronously (its throttle stamp is set before the import): no timer runs between.
      const snapshotReads = (): boolean => { s.claudeTurnProbeAt = undefined; s.claudeTurnProbePending = false; const now = Date.now(); ptyManager.getSuspensionSnapshot(now); return s.claudeTurnProbeAt === now }
      flags.founderTools = false; setV2(false)
      expect(snapshotReads()).toBe(false)
      setV2(true)
      expect(snapshotReads()).toBe(true)
      setV2(false); flags.founderTools = true
      expect(snapshotReads()).toBe(true)
    } finally { flags.founderTools = shipped }
  }, 120_000)

  it('B (idleClockV2): busy still outranks the clock: a pane blocked mid-turn past the timer is never picked', async () => {
    setV2(true)
    const { id } = await resumed()
    ptyManager.noteTurnStart(id, { sessionId: 'S-own' })
    await advance(40 * MIN)
    ptyManager.setAgentHookState(id, 'notification', 'Claude needs your permission to use Bash')
    expect(row(id).busy).toBe(true)
    expect(Date.now() - row(id).lastOutputAt).toBeGreaterThanOrEqual(39 * MIN)
    expect(picked(id)).toBe(false)
  }, 120_000)

  it('H: the shadow names the falsely fresh pane (old clock keeps it, new clock calls it due) and Health flags it past 2× the timer', async () => {
    const { id } = await resumed()
    await pollLoop(id, { ...resumePoll, transcriptPath: transcript }, 45 * MIN, () => {})
    const rows = [row(id)]
    // The archive policy judged it under each clock: kept by recent-activity on the old one, nothing on the new one.
    const s = idleClockShadow({ rows, timerMs: 20 * MIN, now: Date.now(), v2: false, nameOf: () => 'Secretary', policyKeeps: () => ({ legacy: ['recent-activity'], work: [] }) })
    expect(s.oldWouldSleep).toEqual([])
    expect(s.newWouldSleep).toEqual([id])
    expect(s.newlyDue.map((p) => p.sessionId)).toEqual([id])
    expect(idleNotSleeping(s).map((p) => p.sessionId)).toEqual([id])
  }, 120_000)
})
