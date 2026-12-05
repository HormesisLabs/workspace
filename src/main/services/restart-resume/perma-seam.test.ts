import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DraftInbox } from '../draft-inbox'
import { continueText, RestartResumeService, type RestartResumeDeps, type RestorePane } from './service'

/**
 * founder.145 composition seam (Quill B., C1), REAL DraftInbox: the perma
 * supervisor delivers a scheduled agent's catch-up prompt at +25 s (untagged,
 * through deliverBrief → queueInput), it waits in the readiness gate while
 * `claude --resume` boots, and restart-resume scans at +30 s while the
 * transcript still reads cut. Neither auto-continue nor a Continue click may
 * add a "continue" after that prompt. Always-on perma agents get nothing from
 * the supervisor at boot, so they keep exactly one "continue".
 *
 * Two fixes, both here: (1) a pane bound to a perma agent whose supervisor
 * owns its turns (scheduled / on-demand / unreadable) is never marked or
 * continued; (2) Continue refuses while ANY agent-originated input for the
 * session is pending or in flight — including an item in the readiness
 * gate, which the inbox keeps in its queue until delivered.
 */

const BOOT = Date.parse('2026-09-15T06:20:00Z')
const CUT = BOOT - 5 * 60_000
const at = (ms: number) => new Date(ms).toISOString()
const cutTail = [
  { type: 'user', timestamp: at(CUT - 60_000), message: { role: 'user', content: 'scheduled turn' } },
  { type: 'assistant', timestamp: at(CUT), message: { id: 'm', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }] } },
].map((r) => JSON.stringify(r))
const PROMPT = "Scheduled turn: write today's report"

const pane = (paneId: string, extra: Partial<RestorePane> = {}): RestorePane =>
  ({ paneId, sessionId: `s-${paneId}`, tabId: 't', projectId: 'p', group: 'Monitors', kind: 'claude', title: paneId, conversationId: `c-${paneId}`, archived: false, ...extra })

function setup(panes: RestorePane[], autoContinueInterrupted: boolean) {
  const typed: string[] = []
  let ready!: () => void
  const readyP = new Promise<void>((r) => { ready = r })
  const inbox = new DraftInbox({
    exists: () => true,
    quickHold: () => ({ hold: false }),
    // pty-manager's readiness gate: nothing is typed until the resumed agent reads input.
    deliver: async (_id, text) => { await readyP; typed.push(text); return { typed: true, submitted: true, method: 'bracketed-paste' } },
  })
  const deps: RestartResumeDeps = {
    staggerMs: 0, // the stagger has its own test (154)
    bootAt: () => BOOT,
    previousLaunchAt: () => BOOT - 10 * 60_000,
    previousLastAliveAt: () => deps.bootAt() - 1000, now: () => BOOT + 30_000,
    prefs: () => ({ autoContinueInterrupted, autoResumeScheduledGraphNodes: true }),
    listPanes: () => panes,
    paneFacts: () => ({ state: 'starting', draft: false }),
    readTail: async () => ({ lines: cutTail, omitted: false, mtime: CUT }), // the prompt is not in the transcript yet
    // Receipt port double; the host's real transcript watch is covered by index.test.ts.
    submit: (sid, text) => {
      const h = inbox.submit(sid, text, { source: 'restart-resume' })
      return { ...h, delivery: h.delivery.then(r => ({ ...r, confirmation: 'confirmed' as const })) }
    },
    // As restart-resume/index.ts: every inbox item for the session, any source.
    pendingInput: (sid) => { const items = inbox.waiting(sid); const own = items.filter((i) => i.source === 'restart-resume').length; return { own, other: items.length - own } },
    graph: { listRuns: () => [], recover: async () => ({ ok: true }), resumeNeeds: async () => ({ ok: true, needs: [] }), resume: async () => ({ ok: true, resumed: [], needs: [] }) },
    publish: () => {},
  }
  return { typed, ready, inbox, svc: new RestartResumeService(deps) }
}

/** The perma supervisor's catch-up turn: host.deliver → deliverBrief → typeSubmitWithResult → queueInput(id, text), no source. */
const supervisorCatchUp = (inbox: DraftInbox, sid: string) => { void inbox.submit(sid, PROMPT).delivery }

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('founder.145 seam: perma scheduled catch-up prompt (+25 s) then restart-resume (+30 s)', () => {
  const scheduled = () => pane('perma', { title: 'daily-report (perma, scheduled)', perma: { id: 'daily-report', lifecycle: 'scheduled' } })

  it('auto-continue ON: the scheduled agent gets its prompt only — never a bare "continue" — and is not marked', async () => {
    const { typed, ready, inbox, svc } = setup([scheduled()], true)
    supervisorCatchUp(inbox, 's-perma')
    const scan = svc.boot()
    await vi.advanceTimersByTimeAsync(3_500)
    ready()
    await vi.advanceTimersByTimeAsync(1_000)
    await scan
    expect(typed).toEqual([PROMPT])
    expect(svc.list()).toEqual([])
  })

  it('auto-continue OFF (default): not marked, and a Continue by any route is refused', async () => {
    const { typed, ready, inbox, svc } = setup([scheduled()], false)
    supervisorCatchUp(inbox, 's-perma')
    await svc.boot()
    expect(svc.list()).toEqual([])
    expect(await svc.continue('perma', 'ui')).toMatchObject({ status: 'refused' })
    expect(await svc.continueAll('mcp', ['perma'])).toEqual([])
    ready()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(typed).toEqual([PROMPT])
  })

  it('control, always-on perma (the supervisor types nothing at boot): exactly one "continue"', async () => {
    const { typed, ready, svc } = setup([pane('perma', { perma: { id: 'watchdog', lifecycle: 'always-on' } })], true)
    const scan = svc.boot()
    await vi.advanceTimersByTimeAsync(3_500)
    ready()
    await vi.advanceTimersByTimeAsync(1_000)
    await scan
    expect(typed).toEqual([continueText(BOOT, 'Bash')])
    expect(svc.list()).toEqual([])
  })

  it('part 2, any pane: an UNTAGGED prompt pending in the readiness gate makes Continue refuse — the prompt takes the turn, "continue" is never queued behind it', async () => {
    // A coordinator's queueInput into a restored interrupted pane, or an
    // always-on perma agent someone briefed: the same rule, no perma binding needed.
    const { typed, ready, inbox, svc } = setup([pane('a')], true)
    void inbox.submit('s-a', 'Coordinator: pick up where you left off').delivery
    const scan = svc.boot()
    await vi.advanceTimersByTimeAsync(3_500)
    await scan
    expect(svc.list()).toMatchObject([{ paneId: 'a', continue: { status: 'refused', via: 'auto' } }])
    expect(await svc.continue('a', 'ui')).toMatchObject({ status: 'refused', detail: expect.stringContaining('another message is on its way') })
    ready()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(typed).toEqual(['Coordinator: pick up where you left off'])
    // Once nothing is pending any more, a Continue is allowed again (the refresh
    // would normally have cleared the mark by then, the agent being at work).
    expect((await svc.continue('a', 'ui')).status).toBe('typed')
    await vi.advanceTimersByTimeAsync(10)
    expect(typed).toEqual(['Coordinator: pick up where you left off', continueText(BOOT, 'Bash')])
  })
})
