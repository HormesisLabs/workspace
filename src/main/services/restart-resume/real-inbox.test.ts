import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DraftInbox, type InboxDeliveryResult } from '../draft-inbox'
import { CONTINUE_DELIVERY_BOUND_MS, RestartResumeService, type RestartResumeDeps, type RestorePane, type RestoreResumeNeed, type RestoreRunSummary } from './service'

/**
 * Review F5, with the REAL DraftInbox: a key press during delivery makes the
 * inbox re-park the item and leave `delivery` pending until the human clicks
 * the chip or a hook fires. Continue, Continue all and the boot scan must
 * return anyway — `queued` — and the mark must settle when the inbox finally
 * delivers.
 */

const BOOT = Date.parse('2026-09-15T06:20:00Z')
const CUT = BOOT - 5 * 60_000
const at = (ms: number) => new Date(ms).toISOString()
const cutTail = [
  { type: 'user', timestamp: at(CUT - 60_000), message: { role: 'user', content: 'go' } },
  { type: 'assistant', timestamp: at(CUT), message: { id: 'm', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }] } },
].map((r) => JSON.stringify(r))

const pane = (paneId: string): RestorePane => ({ paneId, sessionId: `s-${paneId}`, tabId: 't', projectId: 'proj', group: null, kind: 'claude', title: paneId, conversationId: `c-${paneId}`, archived: false })

interface World {
  /** Sessions whose composer is touched (the inbox's quickHold parks them). */
  touched: Set<string>
  /** Per session: what pty-manager's guarded typing would answer next. */
  next: Record<string, InboxDeliveryResult[]>
  typed: string[]
  published: number
}

function world(panes: RestorePane[], runs: RestoreRunSummary[] = [], needs: Record<string, RestoreResumeNeed[]> = {}, prefs = { autoContinueInterrupted: false, autoResumeScheduledGraphNodes: true }) {
  const w: World = { touched: new Set(), next: {}, typed: [], published: 0 }
  const inbox = new DraftInbox({
    exists: () => true,
    quickHold: (id) => (w.touched.has(id) ? { hold: true, reason: 'someone has typed in this pane since Workspace last delivered to it', draft: true } : { hold: false }),
    deliver: async (id) => {
      const scripted = w.next[id]?.shift()
      // A key press DURING delivery: the pane's guard holds the message for
      // the human, whose composer is touched from now on (sweeps re-park it).
      if (scripted) { if (scripted.heldForHuman) w.touched.add(id); return scripted }
      w.typed.push(id)
      return { typed: true, submitted: true, method: 'bracketed-paste' }
    },
  })
  // The graph path: resume goes through the same inbox (runner.ts uses queueInput).
  const resumeQueued = new Set<string>()
  const deps: RestartResumeDeps = {
    staggerMs: 0, // the stagger has its own test (154)
    bootAt: () => BOOT,
    previousLaunchAt: () => BOOT - 10 * 60_000,
    previousLastAliveAt: () => deps.bootAt() - 1000,
    // The clock the service reads: a minute after the fixture's boot (the 24 h horizon is relative to it).
    now: () => BOOT + 60_000,
    prefs: () => prefs,
    listPanes: () => panes,
    paneFacts: (sid) => ({ state: 'idle', draft: w.touched.has(sid) }),
    readTail: async () => ({ lines: cutTail, omitted: false, mtime: CUT }),
    // Receipt port double; the host's real transcript watch is covered by index.test.ts.
    submit: (sid, text) => {
      const h = inbox.submit(sid, text, { source: 'restart-resume' })
      return { ...h, delivery: h.delivery.then(r => ({ ...r, confirmation: 'confirmed' as const })) }
    },
    pendingInput: (sid) => { const items = inbox.waiting(sid); const own = items.filter((i) => i.source === 'restart-resume').length; return { own, other: items.length - own } },
    graph: {
      listRuns: () => runs,
      recover: async () => ({ ok: true }),
      resumeNeeds: async (runId) => ({ ok: true, needs: (needs[runId] ?? []).map((n) => (resumeQueued.has(n.node) ? { ...n, lastTurnAt: CUT, queued: true, blocked: 'in the inbox' } : { ...n, lastTurnAt: CUT })) }),
      resume: async (runId, nodes) => {
        // Like runner.resumeRun: bounded; a re-parked delivery comes back as queued.
        const resumed: string[] = [], queued: string[] = []
        for (const node of nodes) {
          const need = (needs[runId] ?? []).find((n) => n.node === node)!
          const h = inbox.submit(need.sessionId!, `Workspace resume ${node}`, { source: 'graph-resume' })
          const d = await h.decided
          if (d.parked) { queued.push(node); resumeQueued.add(node); continue }
          const raced = await Promise.race([h.delivery.then(() => 'landed' as const), new Promise<null>((r) => setTimeout(() => r(null), 3000))])
          if (raced === null) { queued.push(node); resumeQueued.add(node); void h.delivery.then(() => { resumeQueued.delete(node); needs[runId] = needs[runId].filter((n) => n.node !== node) }) }
          else { resumed.push(node); needs[runId] = needs[runId].filter((n) => n.node !== node) }
        }
        return { ok: true, resumed, queued, needs: needs[runId] ?? [] }
      },
    },
    publish: () => { w.published++ },
  }
  return { w, deps, inbox }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

async function settle<T>(p: Promise<T>, ms: number): Promise<T> {
  let out: { v: T } | undefined
  const done = p.then((v) => { out = { v } })
  await vi.advanceTimersByTimeAsync(ms)
  await done
  return out!.v
}

describe('F5 with the real DraftInbox', () => {
  it('Continue: a key press during delivery re-parks it — Continue returns `queued` within the bound; the mark clears when the inbox delivers', async () => {
    const { w, deps, inbox } = world([pane('a')])
    const svc = new RestartResumeService(deps)
    await settle(svc.boot(), 10)
    expect(svc.list()).toHaveLength(1)
    // The human starts typing before the Enter: pty-manager reports heldForHuman
    // and the inbox re-parks the item (its delivery stays pending).
    w.next['s-a'] = [{ typed: false, submitted: false, method: 'bracketed-paste', heldForHuman: true }]
    const r = await settle(svc.continue('a', 'ui'), CONTINUE_DELIVERY_BOUND_MS + 50)
    expect(r).toMatchObject({ paneId: 'a', status: 'queued' })
    expect(inbox.waiting('s-a')).toHaveLength(1)
    expect(w.typed).toEqual([])
    expect(svc.list()[0].continue).toMatchObject({ status: 'queued' })
    // Asking again neither hangs nor queues a second "continue".
    expect(await settle(svc.continue('a', 'ui'), 10)).toMatchObject({ status: 'queued' })
    expect(inbox.waiting('s-a')).toHaveLength(1)
    // The human finishes; the inbox's sweep delivers and the mark clears.
    w.touched.delete('s-a')
    const published = w.published
    await vi.advanceTimersByTimeAsync(1_500)
    expect(w.typed).toEqual(['s-a'])
    expect(svc.list()).toEqual([])
    expect(w.published).toBeGreaterThan(published)
  })

  it('Continue all: one re-parked pane never holds the others', async () => {
    const { w, deps } = world([pane('a'), pane('b'), pane('c')])
    const svc = new RestartResumeService(deps)
    await settle(svc.boot(), 10)
    w.next['s-a'] = [{ typed: false, submitted: false, method: 'bracketed-paste', heldForHuman: true }]
    const rs = await settle(svc.continueAll('mcp'), CONTINUE_DELIVERY_BOUND_MS + 50)
    expect(rs.map((r) => [r.paneId, r.status])).toEqual([['a', 'queued'], ['b', 'typed'], ['c', 'typed']])
    expect(w.typed.sort()).toEqual(['s-b', 's-c'])
    expect(svc.list().map((m) => m.paneId)).toEqual(['a'])
  })

  it('boot scan (graph path): a scheduled node whose resume is re-parked does not hang the scan — other panes still get their marks', async () => {
    const runs: RestoreRunSummary[] = [{ runId: 'r1', graph: 'prod-daily-report', projectId: 'proj', scheduled: true, interrupted: true, finished: false }]
    const needs = { r1: [{ node: 'report', paneId: 'rep', sessionId: 's-rep', reason: 'restart' }] }
    const { w, deps } = world([pane('rep'), pane('x')], runs, needs)
    w.next['s-rep'] = [{ typed: false, submitted: false, method: 'bracketed-paste', heldForHuman: true }]
    const svc = new RestartResumeService(deps)
    await settle(svc.boot(), 3_100)
    expect(svc.report().scannedAt).not.toBeNull()
    expect(svc.list().map((m) => [m.paneId, m.source, m.continue?.status]).sort()).toEqual([['rep', 'graph', 'queued'], ['x', 'transcript', undefined]])
    expect(svc.report().runs[0]).toMatchObject({ runId: 'r1', recovered: true, resumed: [] })
    // The refresh keeps the queued mark, and drops it once the run no longer needs it.
    await settle(svc.refresh(), 10)
    expect(svc.list().find((m) => m.paneId === 'rep')?.continue?.status).toBe('queued')
    w.touched.delete('s-rep')
    await vi.advanceTimersByTimeAsync(1_500)
    await settle(svc.refresh(), 10)
    expect(svc.list().map((m) => m.paneId)).toEqual(['x'])
  })

  it('auto-continue on: the boot scan finishes although one pane re-parks', async () => {
    const { w, deps } = world([pane('a'), pane('b')], [], {}, { autoContinueInterrupted: true, autoResumeScheduledGraphNodes: true })
    w.next['s-a'] = [{ typed: false, submitted: false, method: 'bracketed-paste', heldForHuman: true }]
    const svc = new RestartResumeService(deps)
    await settle(svc.boot(), CONTINUE_DELIVERY_BOUND_MS + 50)
    expect(svc.report().scannedAt).not.toBeNull()
    expect(w.typed).toEqual(['s-b'])
    expect(svc.list().map((m) => [m.paneId, m.continue?.status])).toEqual([['a', 'queued']])
  })
})
