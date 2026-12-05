import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// 701b (PM ruling, 27 Nov; packaged founder.348 scenario T, step 5): an agent that REPORTED its turn done may sleep even if its last words
// read as a question. The question stays an item in Needs you; it no longer makes the pane `awaiting`. Only a blocked report, a real prompt,
// a hook-proven pending question or a permission refusal keeps a pane awake. With no report, nothing changes.
// Through the REAL create() → onData → setAgentHookState path, then the REAL sleep rules (agent-gc evaluatePane).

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
import { ProgramStatusTracker } from './program-status'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { FEATURES } from '../../shared/feature-flags'

const report = (body: string, end = '\x07') => `\x1b]7501;${body}${end}`
const CLAUDE = (state: string) => report(`state=${state}:app=claude-code`)
const CODEX = (state: string) => report(`state=${state}:app=codex`, '\x1b\\')
const PAINT = '\x1b[2J\x1b[H\x1b[38;2;215;119;87m✻\x1b[39m Welcome to Claude Code\r\n╭──╮\r\n❯ \r\n'
// noteTurnStart takes only a hook that names its session, as the real route's does.
const HOOK = { sessionId: 's-701b' }

import { evaluatePane } from './agent-gc'
import { AGENT_BUSY_WINDOW_MS } from '../../shared/agent-busy'

describe('701b/701c · a done report ends the turn, whatever its last words read like', () => {
  const ids: string[] = []
  beforeEach(() => { vi.useFakeTimers(); (FEATURES as { programStatus: boolean }).programStatus = true })
  afterEach(async () => {
    ;(FEATURES as { programStatus: boolean }).programStatus = false
    ids.splice(0).forEach((id) => ptyManager.kill(id))
    await (ptyManager as unknown as { draftInbox: { failAll(r: string, g: number): Promise<void> } }).draftInbox.failAll('test over', 0)
    vi.useRealTimers()
  })

  async function booted(kind: 'claude' | 'codex' = 'claude') {
    const id = ptyManager.create({ cwd: process.cwd(), kind, autoCommand: kind })
    ids.push(id)
    const out = ptyInstances[ptyInstances.length - 1].onData.mock.calls[0][0] as (d: string) => void
    out(PAINT)
    await vi.advanceTimersByTimeAsync(12_000)
    ptyManager.getAgentStates()
    return { id, out }
  }
  const state = (id: string) => ptyManager.getAgentStates()[id]
  const row = (id: string) => ptyManager.getAgentActivity().get(id)
  /** Why the sleep rules would keep a pane in this state (the codes only the STATE decides). */
  const liveKeep = (id: string) => evaluatePane({ now: Date.now(), panes: [], assignments: [], lanes: [], runs: [], interactions: [] } as never,
    { paneId: 'p', sessionId: id, state: state(id), lastAgentOutputAt: Date.now() - 3_600_000, lastHumanInputAt: 0, draft: false } as never,
    { olderThanMs: 0, action: 'suspend' } as never).exclusions.filter((x) => x.code === 'live-state').map((x) => x.detail)
  /** A turn: working, then its resting report, then the Stop hook's verdict on the last words (as live: the hook lands after the report). */
  async function turn(pane: { id: string; out: (d: string) => void }, rest: string, hook: { asked: boolean; standing?: boolean } | null, report = CLAUDE) {
    pane.out(report('working'))
    await vi.advanceTimersByTimeAsync(1_000)
    pane.out('final paragraph\r\n')
    pane.out(report(rest))
    await vi.advanceTimersByTimeAsync(500)
    if (hook) ptyManager.setAgentHookState(pane.id, 'stop', undefined, hook.asked, hook.standing)
    await vi.advanceTimersByTimeAsync(5_000)
  }

  for (const rest of ['done', 'idle']) {
    it(`${rest} + a trailing question: idle by the agent's own word, and the sleep rules no longer keep it`, async () => {
      const pane = await booted()
      await turn(pane, rest, { asked: true })
      expect(state(pane.id)).toBe('idle')
      expect(row(pane.id)).toMatchObject({ state: 'idle', statusSource: 'osc7501', programStatus: { state: rest } })
      expect(liveKeep(pane.id)).toEqual([])
    })
  }

  it('the hooks\' own record is untouched: the input gates still see the question', async () => {
    const pane = await booted()
    await turn(pane, 'done', { asked: true })
    expect((ptyManager as unknown as { hookAwaitingSessions: Set<string> }).hookAwaitingSessions.has(pane.id)).toBe(true)
  })

  it('a turn that ended on a permission refusal stays awaiting, and a later plain question does not inherit that', async () => {
    const pane = await booted()
    await turn(pane, 'done', { asked: true, standing: true })
    expect(state(pane.id)).toBe('awaiting')
    expect(liveKeep(pane.id)).toEqual(['agent is awaiting'])
    await turn(pane, 'done', { asked: true })
    expect(state(pane.id)).toBe('idle')
  })

  it('blocked on a question or a permission stays awake, with or without a question-ending Stop', async () => {
    for (const kind of ['question', 'permission']) {
      const pane = await booted()
      pane.out(report(`state=blocked:app=claude-code:kind=${kind}`))
      ptyManager.setAgentHookState(pane.id, 'stop', undefined, true)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(state(pane.id)).toBe('blocked')
      expect(liveKeep(pane.id)).toEqual(['agent is blocked'])
    }
  })

  it('an error report is not "done": the question still holds the pane', async () => {
    const pane = await booted()
    await turn(pane, 'error', { asked: true })
    expect(state(pane.id)).toBe('awaiting')
  })

  it('no report (an older CLI): today\'s behaviour, awaiting', async () => {
    const pane = await booted()
    pane.out('final paragraph\r\n')
    ptyManager.setAgentHookState(pane.id, 'stop', undefined, true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(state(pane.id)).toBe('awaiting')
    expect(liveKeep(pane.id)).toEqual(['agent is awaiting'])
  })

  it('the flag off (public builds today): reports are not read, so awaiting stands', async () => {
    ;(FEATURES as { programStatus: boolean }).programStatus = false
    const pane = await booted()
    await turn(pane, 'done', { asked: true })
    expect(state(pane.id)).toBe('awaiting')
  })

  it('Codex: a question read from its last words yields to its done report', async () => {
    const pane = await booted('codex')
    pane.out(CODEX('working'))
    await vi.advanceTimersByTimeAsync(1_000)
    pane.out(CODEX('idle'))
    ptyManager.setAgentHookState(pane.id, 'stop', undefined, true) // /api/toast records the Stop first
    ptyManager.setCodexLifecycle(pane.id, 'idle')
    ptyManager.setCodexLifecycle(pane.id, 'awaiting') // /api/toast, on a final message that reads as a question
    await vi.advanceTimersByTimeAsync(5_000)
    expect(state(pane.id)).toBe('idle')
  })

  it('Codex: a pending request_user_input (a hook-proven question) keeps it awaiting even beside a resting report', async () => {
    const pane = await booted('codex')
    ptyManager.setCodexLifecycle(pane.id, 'awaiting', { event: 'PreToolUse', toolUseId: 'call-1' })
    pane.out(CODEX('idle'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(state(pane.id)).toBe('awaiting')
    ptyManager.setCodexLifecycle(pane.id, 'working', { event: 'PostToolUse', toolUseId: 'call-1' })
    pane.out(CODEX('working'))
    ptyManager.setAgentHookState(pane.id, 'stop', undefined, true)
    ptyManager.setCodexLifecycle(pane.id, 'awaiting') // a later prose question
    pane.out(CODEX('done'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(state(pane.id)).toBe('idle')
  })

  // the agent's review of d8e9ac3f: only a resting report from THIS turn may dismiss its trailing question. Each case leaves one sign that
  // the standing report belongs to an earlier turn, and that turn's CLI sends no new report.
  const earlier: Array<[string, (id: string) => void]> = [
    ['a new prompt and a tool', (id) => { ptyManager.noteTurnStart(id, HOOK); ptyManager.clearAgentBlockedOnToolUse(id) }],
    ['a new prompt alone', (id) => { ptyManager.noteTurnStart(id, HOOK) }],
    ['a tool alone (the prompt hook was missed)', (id) => { ptyManager.clearAgentBlockedOnToolUse(id) }],
    ['the Stop alone (every earlier hook was missed)', () => {}],
  ]
  const priors = [['a plain end', { asked: false }], ['it ended on a question', { asked: true }], ['its Stop was missed', null]] as const
  for (const [priorName, prior] of priors) for (const [name, boundary] of earlier) {
    if (!prior && name.startsWith('the Stop alone')) continue // no sign at all separates the two turns
    it(`an earlier turn's done (${priorName}) cannot finish a later unreported question turn: ${name}`, async () => {
      const pane = await booted()
      await turn(pane, 'done', prior)
      const previous = row(pane.id)?.programStatus?.at
      await vi.advanceTimersByTimeAsync(10_000)
      boundary(pane.id)
      pane.out('A new turn asks: which account should I use?\r\n')
      ptyManager.setAgentHookState(pane.id, 'stop', undefined, true)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(row(pane.id)?.programStatus?.at).toBe(previous)
      expect(state(pane.id)).toBe('awaiting')
      expect(liveKeep(pane.id)).toEqual(['agent is awaiting'])
    })
  }

  it('after those boundaries, the turn\'s own done still finishes it, even in the same millisecond', async () => {
    const pane = await booted()
    await turn(pane, 'done', { asked: false })
    ptyManager.noteTurnStart(pane.id, HOOK)
    ptyManager.clearAgentBlockedOnToolUse(pane.id)
    pane.out(CLAUDE('working'))
    pane.out(CLAUDE('done'))
    ptyManager.setAgentHookState(pane.id, 'stop', undefined, true)
    await vi.advanceTimersByTimeAsync(AGENT_BUSY_WINDOW_MS + 5_000)
    expect(state(pane.id)).toBe('idle')
  })

  const codexEarlier: Array<[string, (id: string) => void]> = [
    ['a new prompt', (id) => { ptyManager.setCodexLifecycle(id, 'working', { event: 'UserPromptSubmit' }) }],
    ['a finished tool', (id) => { ptyManager.setCodexLifecycle(id, 'working', { event: 'PostToolUse', toolUseId: 'call-9' }) }],
    ['a typed brief', (id) => { ptyManager.setCodexLifecycle(id, 'working') }],
    ['the Stop alone', () => {}],
  ]
  for (const stopped of [true, false]) for (const [name, boundary] of codexEarlier) {
    if (!stopped && name === 'the Stop alone') continue
    it(`Codex: an earlier turn's report${stopped ? '' : ' (its Stop was missed)'} cannot finish a later unreported question turn: ${name}`, async () => {
      const pane = await booted('codex')
      pane.out(CODEX('working'))
      await vi.advanceTimersByTimeAsync(1_000)
      pane.out(CODEX('idle'))
      const stop = (asked: boolean) => { // the order /api/toast uses
        ptyManager.setAgentHookState(pane.id, 'stop', undefined, asked)
        ptyManager.setCodexLifecycle(pane.id, 'idle')
        if (asked) ptyManager.setCodexLifecycle(pane.id, 'awaiting')
      }
      if (stopped) stop(false)
      await vi.advanceTimersByTimeAsync(10_000)
      boundary(pane.id)
      stop(true)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(state(pane.id)).toBe('awaiting')
    })
  }

  // Timo Y.'s review of fdb18854 and the lead's round-3 rule: when it cannot be shown that a resting report belongs to the stopping turn,
  // the pane stays awaiting. A report landing after a Stop is that turn's; one already there at a Stop counts only if the turn said `working`.
  const settled = () => vi.advanceTimersByTimeAsync(AGENT_BUSY_WINDOW_MS + 5_000)
  const stop = (id: string, asked: boolean) => ptyManager.setAgentHookState(id, 'stop', undefined, asked)
  const asksNext = async (pane: { id: string; out: (d: string) => void }) => {
    await vi.advanceTimersByTimeAsync(10_000)
    pane.out('Which account should I use?\r\n')
    stop(pane.id, true)
    await settled()
  }

  it('a done that lands after its Stop cannot finish the next, hookless, unreported turn', async () => {
    const pane = await booted()
    pane.out(CLAUDE('working'))
    stop(pane.id, false)
    pane.out(CLAUDE('done'))
    await asksNext(pane)
    expect(state(pane.id)).toBe('awaiting')
    expect(liveKeep(pane.id)).toEqual(['agent is awaiting'])
  })

  for (const worked of [true, false]) {
    it(`a done that lands after its own question Stop finishes it${worked ? '' : ', even with no working report'}`, async () => {
      const pane = await booted()
      if (worked) pane.out(CLAUDE('working'))
      stop(pane.id, true)
      pane.out(CLAUDE('done'))
      await settled()
      expect(state(pane.id)).toBe('idle')
    })
  }

  it('a done already there at a Stop, from a turn that never said working, is not proven to be that turn\'s', async () => {
    const pane = await booted()
    pane.out(CLAUDE('done'))
    stop(pane.id, true)
    await settled()
    expect(state(pane.id)).toBe('awaiting')
  })

  it('a new run of the agent forgets the old run\'s Stop', async () => {
    const pane = await booted()
    pane.out(CLAUDE('working'))
    stop(pane.id, true)
    ;(ptyManager as unknown as { retireProgramStatus(s: unknown): void; sessions: Map<string, unknown> }).retireProgramStatus(
      (ptyManager as unknown as { sessions: Map<string, unknown> }).sessions.get(pane.id))
    pane.out(CLAUDE('done'))
    await settled()
    expect(state(pane.id)).toBe('awaiting')
  })

  // Workspace's own turn starts send no UserPromptSubmit: a wake release and a Stop-hook delivery.
  type Inbox = {
    hookWake: { deps: { take(id: string): unknown } }
    draftInbox: { takeForWake(id: string): unknown[]; takeForHook(id: string): unknown[] }
    hookProved(id: string): boolean
  }
  const inner = () => ptyManager as unknown as Inbox
  const MESSAGE = { id: 'm1', text: 'next task', source: 'lead', queuedAt: 0 }
  const wake = (id: string) => {
    const spy = vi.spyOn(inner().draftInbox, 'takeForWake').mockReturnValueOnce([MESSAGE])
    expect(inner().hookWake.deps.take(id)).not.toBeNull()
    spy.mockRestore()
  }

  it('a wake retires the report that stood before it (the earlier Stop was missed)', async () => {
    const pane = await booted()
    pane.out(CLAUDE('working'))
    pane.out(CLAUDE('done'))
    wake(pane.id)
    await asksNext(pane)
    expect(state(pane.id)).toBe('awaiting')
  })

  it('a wake does not let an earlier working report vouch for what follows it', async () => {
    const pane = await booted()
    stop(pane.id, false)
    pane.out(CLAUDE('working'))
    wake(pane.id)
    pane.out(CLAUDE('done'))
    await asksNext(pane)
    expect(state(pane.id)).toBe('awaiting')
  })

  it('a woken turn that reports working and done finishes its own question', async () => {
    const pane = await booted()
    await turn(pane, 'done', { asked: false })
    wake(pane.id)
    await turn(pane, 'done', { asked: true })
    await settled()
    expect(state(pane.id)).toBe('idle')
  })

  it('a Stop that hands messages back starts a turn: the report standing then no longer finishes the question', async () => {
    const pane = await booted()
    await turn(pane, 'done', { asked: true })
    expect(state(pane.id)).toBe('idle')
    const proved = vi.spyOn(inner(), 'hookProved').mockReturnValue(true)
    const taken = vi.spyOn(inner().draftInbox, 'takeForHook').mockReturnValueOnce([MESSAGE])
    expect(ptyManager.takeInboxForHook(pane.id, 'Stop', { caller: HOOK })?.additionalContext).toBeTruthy()
    proved.mockRestore(); taken.mockRestore()
    await settled()
    expect(state(pane.id)).toBe('awaiting')
  })

  // 701c acceptance: every reviewer probe, as the reviewers wrote them (tmp/next191/701b-done-question-sleeps/probes/).
it('review: a previous turn done cannot finish a later unreported question turn', async () => {
    const pane = await booted()
    await turn(pane, 'done', { asked: false })
    const previous = row(pane.id)?.programStatus?.at
    await vi.advanceTimersByTimeAsync(10_000)
    ptyManager.noteTurnStart(pane.id)
    ptyManager.clearAgentBlockedOnToolUse(pane.id)
    pane.out('A new turn asks: which account should I use?\r\n')
    ptyManager.setAgentHookState(pane.id, 'stop', undefined, true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(row(pane.id)?.programStatus?.at).toBe(previous)
    expect(state(pane.id)).toBe('awaiting')
    expect(liveKeep(pane.id)).toEqual(['agent is awaiting'])
  })
it('review r2: late done followed by unreported hookless turn must retain question', async () => {
    const pane = await booted()
    pane.out(CLAUDE('working'))
    ptyManager.setAgentHookState(pane.id, 'stop', undefined, false)
    pane.out(CLAUDE('done'))
    await vi.advanceTimersByTimeAsync(10000)
    pane.out('Which account should I use?\r\n')
    ptyManager.setAgentHookState(pane.id, 'stop', undefined, true)
    await vi.advanceTimersByTimeAsync(AGENT_BUSY_WINDOW_MS + 5000)
    expect(state(pane.id)).toBe('awaiting')
    expect(liveKeep(pane.id)).toEqual(['agent is awaiting'])
  })
it('review r2: same stored report seen again is not a new completion', async () => {
    const pane = await booted()
    await turn(pane, 'done', { asked: false })
    const prior = row(pane.id)?.programStatus
    pane.out('\x1b]7501;?\x07')
    expect(row(pane.id)?.programStatus).toBe(prior)
    ptyManager.setAgentHookState(pane.id, 'stop', undefined, true)
    await vi.advanceTimersByTimeAsync(5000)
    expect(state(pane.id)).toBe('awaiting')
  })
it('review r2: done after its own question Stop completes it', async () => {
    const pane = await booted()
    ptyManager.noteTurnStart(pane.id, HOOK)
    ptyManager.setAgentHookState(pane.id, 'stop', undefined, true)
    pane.out(CLAUDE('done'))
    await vi.advanceTimersByTimeAsync(AGENT_BUSY_WINDOW_MS + 5000)
    expect(state(pane.id)).toBe('idle')
  })
  it('review r2: obsolete graph keeps recoverable nodes but archives completed idle nodes', async () => {
    const source = readFileSync(process.cwd() + '/src/main/services/agent-graph/runner.ts', 'utf8')
    const start = source.indexOf('export function obsoleteRuns(')
    const end = source.indexOf('/** Archive every obsolete run.', start)
    const js = ts.transpile(source.slice(start, end).replace('export function', 'function'), { target: ts.ScriptTarget.ES2022 })
    const run = { state: { runId: 'review-run', finished: { at: Date.now() - 26*3600000, ok: true }, nodes: { n: { state: 'completed', paneId: 'p', sessionId: 's' } } }, graph: { nodes: { n: {} } } }
    let shown = 'awaiting'
    const obsolete = new Function('ptyManager', 'runs', 'tabStore', 'liveSessionOf', 'OBSOLETE_AFTER_MS', js + '; return obsoleteRuns')(
      { getAgentStates: () => ({ s: shown }) }, new Map([['review-run', run]]), { findPaneById: () => ({}) }, (n: any) => n.sessionId, 24*3600000)
    expect(obsolete()).toEqual([])
    shown = 'idle'
    expect(obsolete().map((r: any) => r.runId)).toEqual(['review-run'])
    run.state.nodes.n.state = 'running'
    expect(obsolete()).toEqual([])
  })
  for (const kind of ['claude', 'codex'] as const) for (const reemit of [false, true]) {
    it(`review r3: ${kind} two Stops, identical report re-emitted=${reemit}`, async () => {
      const pane = await booted(kind)
      const emit = kind === 'codex' ? CODEX : CLAUDE
      await turn(pane, 'done', { asked: false }, emit)
      if (reemit) pane.out(emit('done'))
      stop(pane.id, true)
      if (kind === 'codex') ptyManager.setCodexLifecycle(pane.id, 'awaiting')
      await settled()
      expect(state(pane.id)).toBe('awaiting')
    })
  }
  for (const before of [false, true]) {
    it(`review r3: wake ${before ? 'before' : 'after'} question Stop retires done`, async () => {
      const pane = await booted()
      pane.out(CLAUDE('working'))
      pane.out(CLAUDE('done'))
      if (before) wake(pane.id)
      stop(pane.id, true)
      if (!before) wake(pane.id)
      await settled()
      expect(state(pane.id)).toBe('awaiting')
    })
  }

  it('review r3: clearing a child cannot make an old root done prove a later question turn', async () => {
    const pane = await booted()
    await turn(pane, 'done', { asked: false })
    const oldRoot = row(pane.id)?.programStatus
    pane.out(report('state=blocked:id=child:kind=question:app=claude-code'))
    ptyManager.noteTurnStart(pane.id, HOOK)
    ptyManager.clearAgentBlockedOnToolUse(pane.id)
    pane.out('Which account should I use?\r\n')
    stop(pane.id, true)
    await settled()
    expect(state(pane.id)).toBe('blocked')
    pane.out(report('state=clear:id=child'))
    await settled()
    expect(row(pane.id)?.programStatus).toBe(oldRoot)
    expect(state(pane.id)).toBe('awaiting')
    expect(liveKeep(pane.id)).toEqual(['agent is awaiting'])
  })

  // 701c: Timo Y.'s identical-report probe under the round-3 rule (his r2 form expected idle with no `working`).
  it('review r2 (701c): identical wire report is a fresh report even at the same timestamp, after working', async () => {
    const pane = await booted()
    pane.out(CLAUDE('done'))
    const old = row(pane.id)?.programStatus
    ptyManager.noteTurnStart(pane.id, HOOK)
    pane.out(CLAUDE('working'))
    pane.out(CLAUDE('done'))
    expect(row(pane.id)?.programStatus).not.toBe(old)
    expect(row(pane.id)?.programStatus?.at).toBe(old?.at)
    ptyManager.setAgentHookState(pane.id, 'stop', undefined, true)
    await vi.advanceTimersByTimeAsync(AGENT_BUSY_WINDOW_MS + 5000)
    expect(state(pane.id)).toBe('idle')
  })
  it('review r2 (701c): identical wire report is a fresh report even at the same timestamp; with no working it is not enough', async () => {
    const pane = await booted()
    pane.out(CLAUDE('done'))
    const old = row(pane.id)?.programStatus
    ptyManager.noteTurnStart(pane.id, HOOK)
    pane.out(CLAUDE('done'))
    expect(row(pane.id)?.programStatus).not.toBe(old)
    expect(row(pane.id)?.programStatus?.at).toBe(old?.at)
    ptyManager.setAgentHookState(pane.id, 'stop', undefined, true)
    await vi.advanceTimersByTimeAsync(AGENT_BUSY_WINDOW_MS + 5000)
    expect(state(pane.id)).toBe('awaiting')
  })

  // 701c: the numbers are the ROOT's alone.
  for (const child of ['working', 'done']) {
    it(`a child's ${child} gives the root nothing: not a new number, not the turn's working`, async () => {
      const pane = await booted()
      stop(pane.id, false)
      pane.out(CLAUDE('done'))
      ptyManager.noteTurnStart(pane.id, HOOK)
      pane.out(report(`state=${child}:id=child:app=claude-code`))
      stop(pane.id, true)
      await settled()
      expect(state(pane.id)).toBe('awaiting')
    })
  }

  it('a child\'s working does not vouch for a root done already standing at the Stop', async () => {
    const pane = await booted()
    stop(pane.id, false)
    pane.out(report('state=working:id=child:app=claude-code'))
    pane.out(CLAUDE('done'))
    stop(pane.id, true)
    await settled()
    expect(state(pane.id)).toBe('awaiting')
  })

  it('a blocked child does not stop this turn\'s own root done from counting once it is cleared', async () => {
    const pane = await booted()
    pane.out(report('state=blocked:id=child:kind=question:app=claude-code'))
    await turn(pane, 'done', { asked: true })
    expect(state(pane.id)).toBe('blocked')
    pane.out(report('state=clear:id=child'))
    await settled()
    expect(state(pane.id)).toBe('idle')
  })

  it('a typed brief retires the report that stood before it (the earlier Stop was missed)', async () => {
    const pane = await booted()
    pane.out(CLAUDE('working'))
    pane.out(CLAUDE('done'))
    const manager = ptyManager as unknown as { noteBriefDelivered(id: string, s: unknown): void; sessions: Map<string, unknown> }
    manager.noteBriefDelivered(pane.id, manager.sessions.get(pane.id))
    pane.out('Which account should I use?\r\n')
    stop(pane.id, true)
    await settled()
    expect(state(pane.id)).toBe('awaiting')
  })

  it('root report numbers only rise, across runs, and only for root reports', () => {
    const tracker = new ProgramStatusTracker()
    expect([tracker.rootSeq, tracker.rootWorkingSeq]).toEqual([0, 0])
    tracker.observe(CLAUDE('working'), 1)
    const worked = tracker.rootSeq
    expect(worked).toBeGreaterThan(0)
    expect(tracker.rootWorkingSeq).toBe(worked)
    tracker.observe(CLAUDE('done'), 1)
    const done = tracker.rootSeq
    expect(done).toBeGreaterThan(worked)
    for (const other of [report('state=working:id=child'), report('state=blocked:id=child:kind=question'), report('state=clear:id=child'), report('state=clear'), '\x1b]7501;?\x07']) tracker.observe(other, 2)
    expect([tracker.rootSeq, tracker.rootWorkingSeq]).toEqual([done, worked])
    const next = new ProgramStatusTracker()
    next.observe(CLAUDE('done'), 3)
    expect(next.rootSeq).toBeGreaterThan(done)
  })

  // the agent's review of c90174f2 (her tests, unchanged).
  for (const kind of ['claude', 'codex'] as const) {
    it(`independent: ${kind} human submit with missed hooks cannot reuse prior done`, async () => {
      const pane = await booted(kind)
      const emit = kind === 'codex' ? CODEX : CLAUDE
      pane.out(emit('working'))
      pane.out(emit('done')) // turn A's Stop is missed
      await settled()
      ptyManager.write(pane.id, 'Which account should I use?')
      ptyManager.write(pane.id, '\r') // actual human input funnel; no UserPromptSubmit
      pane.out('Which account should I use?\r\n')
      stop(pane.id, true)
      if (kind === 'codex') ptyManager.setCodexLifecycle(pane.id, 'awaiting')
      await settled()
      expect(state(pane.id)).toBe('awaiting')
      expect(liveKeep(pane.id)).toEqual(['agent is awaiting'])
    })
  }

  // 701c r2: the same funnel must not cost a human-typed turn its own sleep, and typing alone starts nothing.
  for (const kind of ['claude', 'codex'] as const) {
    const emit = kind === 'codex' ? CODEX : CLAUDE
    const ends = (id: string) => {
      stop(id, true)
      if (kind === 'codex') ptyManager.setCodexLifecycle(id, 'awaiting')
    }
    it(`${kind}: a human-typed turn that reports working and done finishes its own question`, async () => {
      const pane = await booted(kind)
      pane.out(emit('working'))
      pane.out(emit('done'))
      await settled()
      ptyManager.write(pane.id, 'next task')
      ptyManager.write(pane.id, '\r')
      pane.out(emit('working'))
      pane.out(emit('done'))
      ends(pane.id)
      await settled()
      expect(state(pane.id)).toBe('idle')
    })

    it(`${kind}: after a human's submit, an earlier \`working\` does not vouch for the done that follows it`, async () => {
      const pane = await booted(kind)
      stop(pane.id, false)
      pane.out(emit('working'))
      ptyManager.write(pane.id, 'next task')
      ptyManager.write(pane.id, '\r')
      pane.out(emit('done')) // the earlier turn's, late; the new turn reports nothing
      ends(pane.id)
      await settled()
      expect(state(pane.id)).toBe('awaiting')
    })

    it(`${kind}: typing without Enter does not retire this turn's done`, async () => {
      const pane = await booted(kind)
      pane.out(emit('working'))
      pane.out(emit('done'))
      ptyManager.write(pane.id, 'a draft')
      ends(pane.id)
      await settled()
      expect(state(pane.id)).toBe('idle')
    })
  }
})
