import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// 618 (founder, 11 Nov: "Aren't the idle agents given sleep time?"): idle Claude panes never slept. The idle clock was raw
// PTY output, and Claude Code repaints its footer at rest ("Checking for updates", then a clear) about every 30 minutes:
// on his fleet 44 of the 53 journals written in the last hour ended on that paint, every idle Claude pane read under 30 min
// of output age (48 s … 29 m) while Codex panes read 4–10 h, and the suspension sweep logged `obligations=readable(4)` (only
// the Codex panes were ever past the 30 min timer) every 5 minutes for hours. The bytes below are that paint, copied from
// his journal of an idle lead (scrollback/bb17d590…, Nov 11 18:51, 23 min after its turn ended).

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
import { pickSuspensionCandidates, type SuspensionRow } from './agent-suspension'
import { idleSince, type GcPane } from './agent-gc'

const PAINT = '\x1b[2J\x1b[H\x1b[38;2;215;119;87m✻\x1b[39m Welcome to Claude Code\r\n╭──╮\r\n❯ \r\n'
/** Claude Code's footer at rest, as his journal holds it: the notice, then the clear. */
const UPDATE_CHECK = '\x1b[?25l\x1b[H\r\x1b[100C\x1b[69B\x1b[38;2;153;153;153mChecking for updates\x1b[39m\x1b[75;1H\x1b[72;3H\x1b[?25h'
const UPDATE_CLEAR = '\x1b[?25l\x1b[H\r\x1b[100C\x1b[69B\x1b[K\x1b[75;1H\x1b[72;3H\x1b[?25h'
const MIN = 60_000
const PREFS = { liveAgentBudget: 60, idleSuspendMinutes: 30 } // his budget, the default idle timer

describe('618 · the idle clock is the agent\'s own activity, not its footer repaint', () => {
  const ids: string[] = []
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(async () => {
    ids.splice(0).forEach((id) => ptyManager.kill(id))
    await (ptyManager as unknown as { draftInbox: { failAll(r: string, g: number): Promise<void> } }).draftInbox.failAll('test over', 0)
    vi.useRealTimers()
  })

  async function booted(kind: 'claude' | 'codex' = 'claude') {
    const id = ptyManager.create({ cwd: process.cwd(), kind, autoCommand: kind })
    ids.push(id)
    const pty = ptyInstances[ptyInstances.length - 1]
    const out = pty.onData.mock.calls[0][0] as (d: string) => void
    out(PAINT)
    await vi.advanceTimersByTimeAsync(12_000)
    ptyManager.getAgentStates()
    // A new PTY starts on screen; every pane here is off screen, as his idle fleet was (a visible pane is never offered).
    ptyManager.setSessionVisible(id, false)
    return { id, out }
  }
  const row = (id: string): SuspensionRow => {
    const r = ptyManager.getSuspensionSnapshot(Date.now()).find((x) => x.sessionId === id)
    if (!r) throw new Error(`no row for ${id}`)
    return { ...r, resumable: true, obligations: [] }
  }
  const picked = (id: string) => pickSuspensionCandidates([row(id)], PREFS, Date.now()).includes(id)
  /** A turn: its prompt hook is not needed here; the tool boundary and the Stop are what every turn of his fleet sends. */
  function turn(id: string, out: (d: string) => void) {
    ptyManager.clearAgentBlockedOnToolUse(id)
    out('\r\n⏺ Done.\r\n')
    ptyManager.setAgentHookState(id, 'stop')
  }

  it('an idle Claude pane whose footer repainted 25 min after its turn is picked at 31 min (RED before 618: never)', async () => {
    const { id, out } = await booted()
    turn(id, out)
    const endedAt = Date.now()
    await vi.advanceTimersByTimeAsync(25 * MIN)
    out(UPDATE_CHECK)
    await vi.advanceTimersByTimeAsync(2_000)
    out(UPDATE_CLEAR)
    await vi.advanceTimersByTimeAsync(6 * MIN)
    expect(ptyManager.getAgentStates()[id]).toBe('idle')
    expect(row(id).visible).toBe(false)
    expect(row(id).lastOutputAt).toBe(endedAt)
    expect(picked(id)).toBe(true)
  })

  it('the archive and GC read the same clock (getSessionRuntime, so idleSince sees 31 min)', async () => {
    const { id, out } = await booted()
    turn(id, out)
    const endedAt = Date.now()
    await vi.advanceTimersByTimeAsync(25 * MIN)
    out(UPDATE_CHECK)
    await vi.advanceTimersByTimeAsync(6 * MIN)
    const rt = ptyManager.getSessionRuntime(id)!
    expect(rt.activityAt).toBe(endedAt)
    const pane = { lastAgentOutputAt: rt.lastAgentOutputAt, lastHumanInputAt: 0, lastOutputAt: rt.lastOutputAt, activityAt: rt.activityAt } as GcPane
    expect(Date.now() - idleSince(pane)).toBeGreaterThanOrEqual(30 * MIN)
  })

  it('a turn ending 10 min ago keeps it awake, repaint or not', async () => {
    const { id, out } = await booted()
    await vi.advanceTimersByTimeAsync(40 * MIN)
    turn(id, out)
    await vi.advanceTimersByTimeAsync(10 * MIN)
    out(UPDATE_CHECK)
    expect(picked(id)).toBe(false)
  })

  it('the human typing in it keeps it awake (a keystroke is work)', async () => {
    const { id, out } = await booted()
    turn(id, out)
    await vi.advanceTimersByTimeAsync(25 * MIN)
    ptyManager.write(id, 'h')
    await vi.advanceTimersByTimeAsync(6 * MIN)
    expect(Date.now() - row(id).lastOutputAt).toBe(6 * MIN)
    expect(picked(id)).toBe(false)
  })

  it('a Claude run with no hook yet keeps the output clock (hooks not proven, nothing to read instead)', async () => {
    const { id, out } = await booted()
    await vi.advanceTimersByTimeAsync(25 * MIN)
    out(UPDATE_CHECK)
    const paintAt = Date.now()
    await vi.advanceTimersByTimeAsync(6 * MIN)
    expect(row(id).lastOutputAt).toBe(paintAt)
    expect(picked(id)).toBe(false)
  })

  it('a hook from the run before this launch does not count for this one', async () => {
    const { id, out } = await booted()
    turn(id, out)
    // A relaunch in the same PTY (the agent quit and was started again): the old Stop is no evidence for the new run.
    ;(ptyManager as unknown as { sessions: Map<string, { agentStartedAt?: number }> }).sessions.get(id)!.agentStartedAt = Date.now() + 1
    await vi.advanceTimersByTimeAsync(25 * MIN)
    out(UPDATE_CHECK)
    await vi.advanceTimersByTimeAsync(6 * MIN)
    expect(picked(id)).toBe(false)
  })

  it('Codex keeps the output clock it always had', async () => {
    const { id, out } = await booted('codex')
    await vi.advanceTimersByTimeAsync(25 * MIN)
    out('\x1b[1;1Hx')
    const at = Date.now()
    await vi.advanceTimersByTimeAsync(6 * MIN)
    expect(row(id).lastOutputAt).toBe(at)
  })

  it('a pane mid-turn is never picked, however old its clock (busy outranks the clock)', async () => {
    const { id, out } = await booted()
    turn(id, out)
    await vi.advanceTimersByTimeAsync(31 * MIN)
    ptyManager.setAgentHookState(id, 'notification', 'Claude needs your permission to use Bash')
    expect(row(id).busy).toBe(true)
    expect(picked(id)).toBe(false)
  })
})
