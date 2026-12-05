import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// 579: OSC 7501 through the REAL create() → onData path. Reports are the bytes Claude 2.1.318 and Codex 0.166.0 sent in
// tmp/next191/579-osc-7501/probe. The states are the ones the heuristics get wrong: `working` in silence, `blocked` with no hook.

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
  agentOwnsForeground: vi.fn(async () => true),
  agentForegroundObservation: vi.fn(async () => ({ owned: true, takenAt: Date.now() })),
}))
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '',
  claudeThemeFlag: () => '',
  claudeSpawnPromptFlag: () => '',
}))

vi.mock('./agent-transcript-at', () => ({ transcriptWrittenAt: vi.fn(() => null) }))

import { ptyManager } from './pty-manager'
import { tabStore } from './tab-store'
import { transcriptWrittenAt } from './agent-transcript-at'
import { agentForegroundObservation } from './claude-discovery'
import { HUNG_MS } from './program-status'
import { FEATURES } from '../../shared/feature-flags'

const QUERY = '\x1b[>0q\x1b[?u\x1b]7501;?\x07\x1b[c'
const REPLY = '\x1b]7501;?\x07'
const report = (body: string, end = '\x07') => `\x1b]7501;${body}${end}`
const CLAUDE = (state: string) => report(`state=${state}:app=claude-code`)
const CLAUDE_BLOCKED = report('state=blocked:app=claude-code:kind=permission:msg=YXBwcm92ZSBCYXNoOiB0b3VjaCAvcHJpdmF0ZS90bXAvaHc1NzktcHJvYmUtbWFya2VyLW5ldmVyLWNyZWF0ZWQ=')
const CODEX = (state: string) => report(`state=${state}:app=codex`, '\x1b\\')
const PAINT = '\x1b[2J\x1b[H\x1b[38;2;215;119;87m✻\x1b[39m Welcome to Claude Code\r\n╭──╮\r\n❯ \r\n'

describe('579 · OSC 7501 in the PTY stream', () => {
  const ids: string[] = []
  beforeEach(() => { vi.useFakeTimers(); (FEATURES as { programStatus: boolean }).programStatus = true })
  afterEach(async () => {
    ;(FEATURES as { programStatus: boolean }).programStatus = false
    ids.splice(0).forEach((id) => ptyManager.kill(id))
    await (ptyManager as unknown as { draftInbox: { failAll(r: string, g: number): Promise<void> } }).draftInbox.failAll('test over', 0)
    vi.useRealTimers()
  })

  function spawn(kind: 'claude' | 'codex' | 'antigravity' | 'shell') {
    const id = ptyManager.create({ cwd: process.cwd(), kind, ...(kind === 'shell' ? {} : { autoCommand: kind }) })
    ids.push(id)
    const pty = ptyInstances[ptyInstances.length - 1]
    const out = pty.onData.mock.calls[0][0] as (d: string) => void
    return { id, pty, out, wrote: () => pty.write.mock.calls.map((c) => String(c[0])) }
  }
  /** Past the boot gate: painted, then quiet long enough that `bootSettledNow` latches. */
  async function booted(kind: 'claude' | 'codex' = 'claude') {
    const pane = spawn(kind)
    pane.out(PAINT)
    await vi.advanceTimersByTimeAsync(12_000)
    ptyManager.getAgentStates()
    return pane
  }
  const state = (id: string) => ptyManager.getAgentStates()[id]
  const activity = (id: string) => ptyManager.getAgentActivity().get(id)

  describe('the handshake', () => {
    it('answers the query Claude sends at start, once, with the terminator it used', () => {
      const pane = spawn('claude')
      pane.out(QUERY)
      expect(pane.wrote().filter((w) => w.includes('7501'))).toEqual([REPLY])
    })
    it('answers an ST query with ST', () => {
      const pane = spawn('codex')
      pane.out('\x1b]7501;?\x1b\\')
      expect(pane.wrote().filter((w) => w.includes('7501'))).toEqual(['\x1b]7501;?\x1b\\'])
    })
    it('answers a query split across two chunks, before the DA1 that follows it would be answered', () => {
      const pane = spawn('claude')
      pane.out('\x1b[?u\x1b]75')
      expect(pane.wrote().filter((w) => w.includes('7501'))).toEqual([])
      pane.out('01;?\x07\x1b[c')
      expect(pane.wrote().filter((w) => w.includes('7501'))).toEqual([REPLY])
    })
    it('never answers in a plain shell pane, and reads no state there', () => {
      const pane = spawn('shell')
      pane.out(QUERY)
      pane.out(CLAUDE('working'))
      expect(pane.wrote().filter((w) => w.includes('7501'))).toEqual([])
    })
    it('is not typing: the reply leaves the human clocks alone', () => {
      const pane = spawn('claude')
      pane.out(QUERY)
      expect(activity(pane.id)?.lastHumanInputAt).toBeNull()
    })
    it('a program flooding queries gets a bounded number of replies', () => {
      const pane = spawn('claude')
      pane.out('\x1b]7501;?\x07'.repeat(5_000))
      expect(pane.wrote().filter((w) => w.includes('7501')).length).toBeLessThanOrEqual(4)
    })
  })

  describe('state mapping', () => {
    it('working holds through silence: no output is not idle when the agent says it is working', async () => {
      const pane = await booted()
      pane.out(CLAUDE('working'))
      await vi.advanceTimersByTimeAsync(120_000)
      expect(state(pane.id)).toBe('working')
      expect(activity(pane.id)).toMatchObject({ state: 'working', statusSource: 'osc7501', programStatus: { state: 'working', app: 'claude-code' } })
    })
    it('blocked needs no hook, says its kind, and dates itself for Health', async () => {
      const pane = await booted()
      pane.out(CLAUDE_BLOCKED)
      const at = Date.now()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(state(pane.id)).toBe('blocked')
      expect(activity(pane.id)).toMatchObject({ statusSource: 'osc7501', programStatus: { state: 'blocked', kind: 'permission' } })
      expect(ptyManager.getHealthRows().find((r) => r.sessionId === pane.id)?.blockedSince).toBe(at)
    })
    it('never carries the report text out: a msg can hold a command line', async () => {
      const pane = await booted()
      pane.out(CLAUDE_BLOCKED)
      expect(JSON.stringify(activity(pane.id))).not.toContain('hw579-probe')
      expect(JSON.stringify(activity(pane.id))).not.toContain('YXBwcm92ZSBC')
    })
    it('done and error are at rest: the pane reads idle, the row keeps the protocol state', async () => {
      const pane = await booted()
      pane.out(CLAUDE('done'))
      await vi.advanceTimersByTimeAsync(3_000)
      expect(activity(pane.id)).toMatchObject({ state: 'idle', statusSource: 'osc7501', programStatus: { state: 'done' } })
      pane.out(report('state=error:app=claude-code'))
      await vi.advanceTimersByTimeAsync(3_000)
      expect(activity(pane.id)).toMatchObject({ state: 'idle', statusSource: 'osc7501', programStatus: { state: 'error' } })
    })
    it('past the window a repaint is not work: the report holds where the classifier would say working', async () => {
      const pane = await booted()
      pane.out(CLAUDE('done'))
      await vi.advanceTimersByTimeAsync(3_000)
      pane.out('\x1b[?25l\x1b[12;3H\x1b[?25h')
      expect(state(pane.id)).toBe('idle')
    })
    it('state=clear hands the pane back to the heuristics', async () => {
      const pane = await booted()
      pane.out(CLAUDE('working'))
      pane.out(report('state=clear'))
      await vi.advanceTimersByTimeAsync(120_000)
      expect(state(pane.id)).toBe('idle')
      expect(activity(pane.id)?.statusSource).toBe('inferred')
    })
    it('an invalid report changes nothing', async () => {
      const pane = await booted()
      pane.out(CLAUDE('working'))
      pane.out(report('state=sleeping:app=claude-code'))
      // `_` is in the value set, so the pair stands, and it is not base64: the whole report goes.
      pane.out(report('state=idle:msg=not_base64'))
      await vi.advanceTimersByTimeAsync(60_000)
      expect(state(pane.id)).toBe('working')
    })
    it('a malformed pair is skipped and the rest of its report still counts, as the spec says', async () => {
      const pane = await booted()
      pane.out(CLAUDE('working'))
      pane.out(report('state=idle:msg=has!abyte'))
      await vi.advanceTimersByTimeAsync(3_000)
      expect(state(pane.id)).toBe('idle')
    })
    it('a shell prompt drops working (its program is gone); Claude\'s own redraw=0 mark does not', async () => {
      const pane = await booted()
      pane.out(CLAUDE('working'))
      pane.out('\x1b]133;A;redraw=0\x07')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(state(pane.id)).toBe('working')
      pane.out('\x1b]133;A\x07')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(activity(pane.id)?.statusSource).toBe('inferred')
    })
    it('a boot still reads starting, except blocked, which outranks it as a hook does', () => {
      const pane = spawn('claude')
      pane.out(CLAUDE('working'))
      expect(state(pane.id)).toBe('starting')
      pane.out(CLAUDE_BLOCKED)
      expect(state(pane.id)).toBe('blocked')
    })
  })

  describe('alongside hooks', () => {
    it('never reads idle between done and a Stop hook: before it, working; after one that ends on a refusal, awaiting', async () => {
      const pane = await booted()
      pane.out(CLAUDE('working'))
      await vi.advanceTimersByTimeAsync(5_000)
      pane.out('final paragraph\r\n')
      pane.out(CLAUDE('done'))
      const seen: string[] = []
      for (let ms = 0; ms < 3_000; ms += 100) {
        seen.push(state(pane.id))
        if (ms === 1_500) ptyManager.setAgentHookState(pane.id, 'stop', undefined, true, true)
        await vi.advanceTimersByTimeAsync(100)
      }
      expect(new Set(seen)).toEqual(new Set(['working', 'awaiting']))
      expect(activity(pane.id)?.statusSource).toBe('inferred')
    })
    it('701b: before a Stop that only reads as a question, working; once it lands, idle by the report', async () => {
      const pane = await booted()
      pane.out(CLAUDE('working'))
      await vi.advanceTimersByTimeAsync(5_000)
      pane.out('final paragraph\r\n')
      pane.out(CLAUDE('done'))
      const before: string[] = []
      for (let ms = 0; ms < 1_500; ms += 100) { before.push(state(pane.id)); await vi.advanceTimersByTimeAsync(100) }
      expect(new Set(before)).toEqual(new Set(['working']))
      ptyManager.setAgentHookState(pane.id, 'stop', undefined, true)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(activity(pane.id)).toMatchObject({ state: 'idle', statusSource: 'osc7501' })
    })
    it('a row inside that window does not claim the report decided it', async () => {
      const pane = await booted()
      pane.out('final paragraph\r\n')
      pane.out(CLAUDE('done'))
      expect(activity(pane.id)).toMatchObject({ state: 'working' })
      expect(activity(pane.id)?.statusSource).toBe('inferred')
      await vi.advanceTimersByTimeAsync(2_100)
      expect(activity(pane.id)).toMatchObject({ state: 'idle', statusSource: 'osc7501' })
    })
    it('a standing ask (a refusal) survives a resting report: done does not end it', async () => {
      const pane = await booted()
      ptyManager.setAgentHookState(pane.id, 'stop', undefined, true, true)
      pane.out(CLAUDE('done'))
      await vi.advanceTimersByTimeAsync(3_000)
      expect(state(pane.id)).toBe('awaiting')
    })
    it('a new turn beats awaiting', async () => {
      const pane = await booted()
      ptyManager.setAgentHookState(pane.id, 'stop', undefined, true)
      pane.out(CLAUDE('working'))
      expect(state(pane.id)).toBe('working')
    })
    it('a hook newer than the report keeps its blocked', async () => {
      const pane = await booted()
      pane.out(CLAUDE('working'))
      await vi.advanceTimersByTimeAsync(1_000)
      ptyManager.setAgentHookState(pane.id, 'notification', 'Claude needs your permission to use Bash')
      expect(state(pane.id)).toBe('blocked')
    })
    it('a report newer than the hook clears the display, and leaves the delivery latch to the hooks', async () => {
      const pane = await booted()
      ptyManager.setAgentHookState(pane.id, 'notification', 'Claude needs your permission to use Bash')
      await vi.advanceTimersByTimeAsync(1_000)
      pane.out(CLAUDE('working'))
      expect(state(pane.id)).toBe('working')
      expect((ptyManager as unknown as { hookBusySessions: Set<string> }).hookBusySessions.has(pane.id)).toBe(true)
    })
  })

  describe('hung: a working report the evidence no longer backs', () => {
    const transcript = vi.mocked(transcriptWrittenAt)
    beforeEach(() => {
      transcript.mockReset()
      vi.spyOn(tabStore, 'findPaneBySessionId').mockReturnValue({ leaf: { id: 'p', sessionId: 's', paneKind: 'claude' } } as never)
    })
    afterEach(() => { vi.restoreAllMocks() })
    /** Jumps the clock, no timers: the pane sat there saying nothing. */
    const passes = (ms: number) => vi.setSystemTime(Date.now() + ms)
    const row = (id: string) => ptyManager.getSuspensionSnapshot().find((r) => r.sessionId === id)

    async function frozen() {
      const pane = await booted()
      pane.out(CLAUDE('working'))
      transcript.mockReturnValue(Date.now())
      passes(HUNG_MS + 1_000)
      return pane
    }

    it('no output and no transcript write past the threshold: hung, and the row says the report is why', async () => {
      const pane = await frozen()
      expect(activity(pane.id)).toMatchObject({ state: 'hung', statusSource: 'osc7501', programStatus: { state: 'working' } })
    })
    it('a transcript still growing keeps it working: a long tool run is not a hang', async () => {
      const pane = await frozen()
      transcript.mockReturnValue(Date.now() - 1_000)
      expect(state(pane.id)).toBe('working')
    })
    it('output keeps it working, and a hung pane that speaks comes back', async () => {
      const pane = await frozen()
      expect(state(pane.id)).toBe('hung')
      pane.out('\x1b[?25l')
      expect(state(pane.id)).toBe('working')
    })
    it('an unknown transcript never judges', async () => {
      const pane = await frozen()
      transcript.mockReturnValue(null)
      expect(state(pane.id)).toBe('working')
    })
    it('never reads the transcript while output is recent: the stat is for quiet panes only', async () => {
      const pane = await booted()
      pane.out(CLAUDE('working'))
      transcript.mockClear()
      state(pane.id)
      expect(transcript).not.toHaveBeenCalled()
    })
    it('a pane with no report never reads hung, however quiet', async () => {
      const pane = await booted()
      transcript.mockReturnValue(Date.now())
      passes(HUNG_MS * 3)
      expect(state(pane.id)).not.toBe('hung')
    })
    it('is not busy: the quit guard does not ask about it', async () => {
      const pane = await frozen()
      expect(ptyManager.getBusyAgents([pane.id])).toEqual([])
    })
    it('is not idle either: nothing that acts on idle may take it for finished', async () => {
      const pane = await frozen()
      expect(ptyManager.getMoveSnapshot(pane.id)?.state).toBe('hung')
    })
    it('keeps its slot from the budget sweep until a human lets it go', async () => {
      const pane = await frozen()
      expect(row(pane.id)?.busy).toBe(true)
      expect(ptyManager.hungReleased(pane.id)).toBe(false)
      passes(1_000)
      ptyManager.releaseHung(pane.id)
      expect(ptyManager.hungReleased(pane.id)).toBe(true)
      expect(row(pane.id)?.busy).toBe(false)
    })
    it('a release does not outlive the hang: output cancels it, and the next hang needs a human again', async () => {
      const pane = await frozen()
      passes(1_000)
      ptyManager.releaseHung(pane.id)
      passes(1_000)
      pane.out('\x1b[?25l')
      expect(ptyManager.hungReleased(pane.id)).toBe(false)
      passes(HUNG_MS + 1_000)
      expect(state(pane.id)).toBe('hung')
      expect(row(pane.id)?.busy).toBe(true)
    })
  })

  describe('a report belongs to one run (review r1)', () => {
    const run = (id: string) => (ptyManager as unknown as { noteAgentStarted(s: unknown): void }).noteAgentStarted(ptyManager.getSession(id))
    // 671: a fresh run carries no report, and its row says Workspace's own reading decided it.
    const fresh = (id: string) => { expect(activity(id)?.statusSource).toBe('inferred'); expect(activity(id)?.programStatus).toBeUndefined() }
    const tracker = (id: string) => (ptyManager.getSession(id) as unknown as { programStatus?: { current(): unknown } }).programStatus
    /** Past the boot gate of the run that just started. */
    const settle = async (pane: { out: (d: string) => void }) => { pane.out(PAINT); await vi.advanceTimersByTimeAsync(12_000) }

    it('the reviewer\'s probe: a blocked report does not survive demotion and promotion in the same PTY', async () => {
      const pane = await booted()
      pane.out(CLAUDE_BLOCKED)
      expect(state(pane.id)).toBe('blocked')
      ptyManager.setSessionKind(pane.id, 'shell')
      ptyManager.setSessionKind(pane.id, 'claude')
      await settle(pane)
      expect(state(pane.id)).not.toBe('blocked')
      fresh(pane.id)
    })
    it.each(['working', 'done', 'error', 'idle'])('a relaunch in the same PTY inherits no %s', async (reported) => {
      const pane = await booted()
      pane.out(CLAUDE(reported))
      run(pane.id)
      await settle(pane)
      fresh(pane.id)
    })
    it('a relaunch inherits no blocked, even at once, where a report would outrank everything', async () => {
      const pane = await booted()
      pane.out(CLAUDE_BLOCKED)
      run(pane.id)
      expect(state(pane.id)).not.toBe('blocked')
      fresh(pane.id)
    })
    it('an agent that crashes says nothing, and its exit mark ends the report anyway', async () => {
      const pane = await booted()
      pane.out(CLAUDE('working'))
      pane.out('\x1b]133;D;137\x07')
      fresh(pane.id)
      await vi.advanceTimersByTimeAsync(120_000)
      expect(state(pane.id)).not.toBe('working')
    })
    it('a shell prompt ends the run for done and error too: they stay as history and classify nothing', async () => {
      for (const reported of ['done', 'error']) {
        const pane = await booted()
        pane.out(CLAUDE(reported))
        await vi.advanceTimersByTimeAsync(3_000)
        expect(activity(pane.id)).toMatchObject({ statusSource: 'osc7501', programStatus: { state: reported } })
        pane.out('\x1b]133;A\x07')
        await vi.advanceTimersByTimeAsync(3_000)
        fresh(pane.id)
        pane.out(CLAUDE('working'))
        expect(state(pane.id)).toBe('working')
      }
    })
    it('a query is no boundary (review r2): the same program may ask again, or a child may ask, while the report stands', async () => {
      const pane = await booted()
      pane.out(CLAUDE_BLOCKED)
      pane.out(QUERY)
      expect(state(pane.id)).toBe('blocked')
      expect(activity(pane.id)).toMatchObject({ statusSource: 'osc7501', programStatus: { state: 'blocked', kind: 'permission' } })
      pane.out(CLAUDE('working'))
      pane.out(QUERY)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(activity(pane.id)).toMatchObject({ state: 'working', statusSource: 'osc7501' })
      expect(pane.wrote().filter((w) => w.includes('7501'))).toEqual([REPLY, REPLY])
    })
    it('a report the replacement sends still counts: retiring is not switching off', async () => {
      const pane = await booted()
      pane.out(CLAUDE_BLOCKED)
      run(pane.id)
      await settle(pane)
      pane.out(CLAUDE('working'))
      expect(activity(pane.id)).toMatchObject({ state: 'working', statusSource: 'osc7501' })
    })
    it('a human\'s release does not carry over: the next run\'s hang needs a human again', async () => {
      vi.spyOn(tabStore, 'findPaneBySessionId').mockReturnValue({ leaf: { id: 'p', sessionId: 's', paneKind: 'claude' } } as never)
      vi.mocked(transcriptWrittenAt).mockReturnValue(Date.now())
      const pane = await booted()
      pane.out(CLAUDE('working'))
      vi.setSystemTime(Date.now() + HUNG_MS + 1_000)
      ptyManager.releaseHung(pane.id)
      expect(ptyManager.hungReleased(pane.id)).toBe(true)
      run(pane.id)
      expect(ptyManager.hungReleased(pane.id)).toBe(false)
      await settle(pane)
      pane.out(CLAUDE('working'))
      vi.mocked(transcriptWrittenAt).mockReturnValue(Date.now())
      vi.setSystemTime(Date.now() + HUNG_MS + 1_000)
      expect(state(pane.id)).toBe('hung')
      expect(ptyManager.getSuspensionSnapshot().find((r) => r.sessionId === pane.id)?.busy).toBe(true)
      vi.restoreAllMocks()
    })
    it('demotion takes the release with it too', async () => {
      const pane = await booted()
      pane.out(CLAUDE('working'))
      vi.setSystemTime(Date.now() + 1_000)
      ptyManager.releaseHung(pane.id)
      expect(ptyManager.hungReleased(pane.id)).toBe(true)
      ptyManager.setSessionKind(pane.id, 'shell')
      ptyManager.setSessionKind(pane.id, 'claude')
      expect(ptyManager.hungReleased(pane.id)).toBe(false)
    })
    it('losing the foreground for good ends the report, for a crash that left no mark', async () => {
      const pane = await booted()
      const look = (owned: boolean) => {
        vi.mocked(agentForegroundObservation).mockImplementation(async () => ({ owned, takenAt: Date.now() }))
        vi.setSystemTime(Date.now() + 10_000) // past the probe's memo, and past the 5 s that confirms an exit
        return (ptyManager as unknown as { agentOwnsPaneForeground(s: unknown): Promise<boolean> }).agentOwnsPaneForeground(ptyManager.getSession(pane.id))
      }
      await look(true)
      pane.out(CLAUDE('working'))
      await look(false) // one look away is not an exit: a tool can hold the foreground for a moment
      expect(activity(pane.id)?.programStatus).toMatchObject({ state: 'working' })
      await look(false)
      // The pane reads gone here whatever the tracker holds, so ask the tracker: what counts is what the next run would inherit.
      expect(tracker(pane.id)).toBeUndefined()
      vi.mocked(agentForegroundObservation).mockImplementation(async () => ({ owned: true, takenAt: Date.now() }))
    })
    it('demotion retires by itself: a shell holds no report, whatever comes next', async () => {
      const pane = await booted()
      pane.out(CLAUDE('working'))
      expect(tracker(pane.id)?.current()).toMatchObject({ state: 'working' })
      ptyManager.setSessionKind(pane.id, 'shell')
      expect(tracker(pane.id)).toBeUndefined()
    })
  })

  describe('with the flag off', () => {
    beforeEach(() => { (FEATURES as { programStatus: boolean }).programStatus = false })

    it('the query goes unanswered and reports are not read, so nothing changes from today', async () => {
      const pane = await booted()
      pane.out(QUERY)
      pane.out(CLAUDE('working'))
      await vi.advanceTimersByTimeAsync(120_000)
      expect(pane.wrote().filter((w) => w.includes('7501'))).toEqual([])
      expect(state(pane.id)).toBe('idle')
      expect(Object.keys(activity(pane.id) ?? {}).sort()).toEqual(['lastAgentOutputAt', 'lastHumanInputAt', 'state'])
    })
  })

  describe('Codex and Antigravity', () => {
    it('Codex reports with no query, and its report replaces a stale working', async () => {
      const pane = await booted('codex')
      pane.out(CODEX('working'))
      await vi.advanceTimersByTimeAsync(60_000)
      expect(activity(pane.id)).toMatchObject({ state: 'working', statusSource: 'osc7501', programStatus: { app: 'codex' } })
      pane.out(CODEX('done'))
      await vi.advanceTimersByTimeAsync(3_000)
      expect(state(pane.id)).toBe('idle')
      expect(pane.wrote().filter((w) => w.includes('7501'))).toEqual([])
    })
    it('an Antigravity sign-in screen reads blocked instead of starting', () => {
      ;(FEATURES as { antigravity: boolean }).antigravity = true
      try {
        const pane = spawn('antigravity')
        expect(state(pane.id)).toBe('starting')
        pane.out(report('state=blocked:kind=auth:app=antigravity:msg=U2lnbiBpbiByZXF1aXJlZA=='))
        expect(activity(pane.id)).toMatchObject({ state: 'blocked', statusSource: 'osc7501', programStatus: { kind: 'auth', app: 'antigravity' } })
      } finally {
        ;(FEATURES as { antigravity: boolean }).antigravity = false
      }
    })
  })

  describe('no regression when an agent never emits', () => {
    it('the snapshot gains only its source (671: inferred) and the heuristics still decide', async () => {
      const pane = await booted()
      expect(Object.keys(activity(pane.id) ?? {}).sort()).toEqual(['lastAgentOutputAt', 'lastHumanInputAt', 'state', 'statusSource'])
      expect(activity(pane.id)?.statusSource).toBe('inferred')
      pane.out('streaming output\r\n')
      expect(state(pane.id)).toBe('working')
      await vi.advanceTimersByTimeAsync(120_000)
      expect(state(pane.id)).toBe('idle')
    })
    it('a query alone proves nothing about state', async () => {
      const pane = await booted()
      pane.out(QUERY)
      await vi.advanceTimersByTimeAsync(120_000)
      expect(activity(pane.id)?.statusSource).toBe('inferred')
    })
  })
})
