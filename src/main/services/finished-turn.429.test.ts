/** 429 · end to end in main: the real ledger (InteractionStore), the real close host with turn endings as the Stop route
 *  sends them, the real lanes service (`finishedTurns`: receipt ids in, the ledger read, the lines built) and the real
 *  lead bus. What is asserted is what the LEAD's pane is sent. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'fs/promises'
import { join } from 'path'
import { tmpdir } from 'os'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { InteractionStore } from './agent-interactions'
import { DelegationCloseHost } from './delegation-close-host'
import { LEAD_COALESCE_MS, LeadBus } from './lanes/lead-events'
import { newLane } from './lanes/machine'
import type { LaneRecord } from './lanes/schema'
import { LaneService } from './lanes/service'
import { EVIDENCE_CUT } from '../../shared/finished-turn'
import { textAllowed } from '../../shared/text-allowed'

const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.splice(0).map(d => rm(d, { recursive: true, force: true }))) })
const lead = { paneId: 'lead', sessionId: 'lead-session', title: 'Lena T. — PM' }
const worker = { paneId: 'worker', sessionId: 'worker-session', title: 'Grace O.', projectId: 'project' }
const reviewer = { paneId: 'rev', sessionId: 'rev-session', title: 'Uma P.', projectId: 'project' }
const tick = () => new Promise(r => setTimeout(r, 3))

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'hw-429-')); dirs.push(dir)
  const store = new InteractionStore(join(dir, 'ledger.json'))
  const sent: Array<{ sessionId: string; text: string }> = [], timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = []
  const state = { leadPane: { sessionId: 'lead-session', archived: false, name: 'Lena T.' } as { sessionId: string; archived: boolean; name: string } | null, lanes: [] as LaneRecord[], toasts: 0 }
  const bus = new LeadBus({
    leadPane: (paneId) => (paneId === 'lead' ? state.leadPane : null),
    // The ledger mints each task's id: the tests read it as "(T)".
    send: async (sessionId, text) => { expect(text).not.toMatch(/\(T\)/); sent.push({ sessionId, text: text.replace(/ \(T-[A-Z0-9]{6}\)/g, ' (T)') }); return { status: 'delivered', detail: 'hook' } },
    now: () => Date.now(), setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t }, clearTimer: (h) => { (h as { cleared: boolean }).cleared = true },
  })
  const service = new LaneService({ leadBus: bus, store: { list: () => state.lanes }, pane: () => null, receipts: () => store.list(), now: () => Date.now(), log: { info() {}, warn() {} } } as never)
  const host = new DelegationCloseHost({
    list: () => store.list(), close: (d) => store.close(d), note: (n) => store.noteReported(n),
    panes: () => new Map([['lead', { archived: false }], ['worker', { archived: false }], ['rev', { archived: false }]]),
    paneOf: (s) => (s === 'worker-session' ? 'worker' : s === 'rev-session' ? 'rev' : null),
    finished: (closed) => { void service.finishedTurns(closed.map(c => c.receipt.id)) },
  })
  const brief = async (text: string, to = worker, kind: 'delegation' | 'review' = 'delegation', taskId?: string) => {
    await tick(); const r = await store.begin({ source: lead, target: to, kind, text, ...(taskId ? { taskId } : {}) }); await store.finish(r.id, 'delivered'); await store.noteDelivery(r.id, { mode: 'turn-start' }); await tick(); return r
  }
  const stop = async (lastMessage: string, from = worker) => { await tick(); const done = await host.assigneeSaid({ from: { sessionId: from.sessionId }, text: lastMessage, via: 'turn' }); await tick(); return done }
  const window = async () => { await tick(); for (const t of timers.filter(x => !x.cleared)) { t.cleared = true; t.fn() } await tick() }
  const lane = (owner: string, rev: string, leadPane = 'lead') => newLane({ id: `429/${owner}`, title: 'A lane', project: 'hw', release: 292, owner: { paneId: owner, sessionId: `${owner}-session`, name: owner }, reviewer: { paneId: rev, sessionId: `${rev}-session`, name: rev }, integrator: null,
    lead: { paneId: leadPane, sessionId: `${leadPane}-session`, name: leadPane }, base: '/b', baseSha: null, brief: '/B.md', gate: '' }, Date.now())
  return { store, host, bus, service, sent, timers, state, brief, stop, window, lane }
}

describe('429 · a delegated worker\'s finished turn reaches its lead once', () => {
  it('a turn that ends on a completion line sends the sender one hook-delivered line, after the 60 s window, and never again', async () => {
    const t = await setup()
    await t.brief('Take the pictures for both themes')
    expect(await t.stop('Both themes are shot.\n\nDELIVERED: pictures for both themes are ready')).toHaveLength(1)
    expect(t.sent).toEqual([])
    expect(t.timers.map(x => x.ms)).toEqual([LEAD_COALESCE_MS])
    await t.window()
    expect(t.sent).toEqual([{ sessionId: 'lead-session', text: '[finished] Grace O. (T): DELIVERED: pictures for both themes are ready' }])
    // The same line on a later turn closes nothing and sends nothing.
    expect(await t.stop('As I said.\n\nDELIVERED: pictures for both themes are ready')).toEqual([])
    await t.window()
    expect(t.sent).toHaveLength(1)
  })
  it('a turn that ends mid-task, on a plain report, on a question or on a stated wait sends nothing', async () => {
    const t = await setup()
    await t.brief('Take the pictures for both themes')
    for (const last of ['The gate is queued behind host load; I am waiting on that run.', 'Light theme is shot, dark theme is next.', 'Which theme first?', 'Hand-off note written; I am holding until you relay the pick.']) expect(await t.stop(last), last).toEqual([])
    await t.window()
    expect(t.sent).toEqual([])
    expect(t.timers).toEqual([])
  })
  it('two workers that finish inside one window make one message; a reviewer\'s verdict is one of its lines', async () => {
    const t = await setup()
    await t.brief('Take the pictures for both themes')
    await t.brief('Final review of r7', reviewer, 'review')
    await t.stop('DELIVERED: pictures for both themes are ready')
    await t.stop('VERDICT: FAIL (2 required)', reviewer)
    await t.window()
    expect(t.sent).toEqual([{ sessionId: 'lead-session', text: '[finished] Grace O. (T): DELIVERED: pictures for both themes are ready\n[finished] Uma P. (T): VERDICT: FAIL (2 required)' }])
  })
  it('a lane event of the same minute and the finished line arrive as one message', async () => {
    const t = await setup()
    await t.brief('Take the pictures for both themes')
    const lane = newLane({ id: '424/selection', title: 'Selection', project: 'hw', release: 292, owner: { paneId: 'p-o', sessionId: 's-o', name: 'Nils Y.' }, reviewer: { paneId: 'p-r', sessionId: 's-r', name: 'Priya Z.' }, integrator: null,
      lead: { paneId: 'lead', sessionId: 'lead-session', name: 'Lena T.' }, base: '/b', baseSha: null, brief: '/B.md', gate: '' }, Date.now())
    t.bus.emit(lane, 'staged')
    await t.stop('DONE: all three shots')
    await t.window()
    expect(t.sent).toEqual([{ sessionId: 'lead-session', text: '[lanes] 424/selection staged\n[finished] Grace O. (T): DONE: all three shots' }])
    expect(t.bus.__digest().map(e => e.kind)).toEqual(['staged']) // the note is not a lane event: no digest row
  })
  it('a lead that is archived or gone gets nothing, now or later', async () => {
    const t = await setup()
    await t.brief('Take the pictures for both themes')
    t.state.leadPane = { sessionId: 'lead-session', archived: true, name: 'Lena T.' }
    await t.stop('DELIVERED: pictures for both themes are ready')
    await t.window()
    t.state.leadPane = { sessionId: 'lead-session-2', archived: false, name: 'Lena T.' }
    await t.window()
    expect(t.sent).toEqual([])
    expect(t.bus.__digest()).toEqual([])
  })
  it('a registered lane that already reports this worker\'s delivery to this lead: no second line', async () => {
    const t = await setup()
    await t.brief('Take the pictures for both themes')
    t.state.lanes = [t.lane('worker', 'rev')]
    expect(await t.stop('DELIVERED: pictures for both themes are ready')).toHaveLength(1)
    await t.window()
    expect(t.sent).toEqual([])
  })
  it('the worker telling the sender in a MESSAGE closes the hand-off and is not repeated to it; Mark done sends nothing', async () => {
    const t = await setup()
    const a = await t.brief('Take the pictures for both themes')
    await t.host.assigneeSaid({ from: { sessionId: 'worker-session' }, to: lead, text: 'DELIVERED: pictures for both themes are ready', via: 'message' })
    const b = await t.brief('And the icons')
    expect(await t.host.markDone(b.id, lead)).toEqual({ ok: true })
    await t.window()
    expect((await t.store.list()).filter(r => r.closed).map(r => r.id).sort()).toEqual([a.id, b.id].sort())
    expect(t.sent).toEqual([])
  })
  it('the worker\'s own info toast closes its hand-off and tells the sender the same way', async () => {
    const t = await setup()
    await t.brief('Take the pictures for both themes')
    expect(await t.host.assigneeToasted({ from: { sessionId: 'worker-session' }, severity: 'info', title: 'Pictures ready (Grace O.)' })).toHaveLength(1)
    await t.window()
    expect(t.sent).toEqual([{ sessionId: 'lead-session', text: '[finished] Grace O. (T): Pictures ready (Grace O.)' }])
  })
  it('a completion line with a path or a hash in it sends only who finished', async () => {
    const t = await setup()
    await t.brief('Cut r8')
    await t.stop('DELIVERED: 417 r8, tmp/next191/417-work-row-says-what/r8/417.patch, sha256 e349fe4ac34c8d5dd5d16189d6fb00f5cfe7d398f9f4b335433a4d10cfc28fce')
    await t.window()
    expect(t.sent).toEqual([{ sessionId: 'lead-session', text: '[finished] Grace O. (T)' }])
  })
  // ── r2 (the agent, REJECT (2)) ─────────────────────────────────────────────────────────────────────────────────────
  const phrase = (n: number) => `DONE: ${'ready '.repeat(40)}`.slice(0, n)
  it('r2 · a completion whose hash is cut by the ledger at 200 characters shows no words (its prefix would pass)', async () => {
    const t = await setup()
    await t.brief('Cut r8')
    const text = phrase(192) + 'abcdef0123456789'.repeat(4)
    expect(textAllowed(text)).toBe(false)
    expect(await t.stop(text)).toHaveLength(1)
    // What the ledger kept is the first 200 characters, and those alone would pass: that is the trap.
    const kept = (await t.store.list()).find(r => r.closed)!.closed!.evidence!
    expect(kept.length).toBe('turn: '.length + EVIDENCE_CUT.turn)
    expect(textAllowed(kept.slice('turn: '.length))).toBe(true)
    await t.window()
    expect(t.sent).toEqual([{ sessionId: 'lead-session', text: '[finished] Grace O. (T)' }])
  })
  it('r2 · one character under the cut is whole and is judged as it is: shown when plain, not when it ends in a hash', async () => {
    const plain = await setup()
    await plain.brief('Cut r8')
    const ok = phrase(EVIDENCE_CUT.turn - 1).trim()
    await plain.stop(ok); await plain.window()
    expect(plain.sent).toEqual([{ sessionId: 'lead-session', text: `[finished] Grace O. (T): ${ok}` }])
    const hashed = await setup()
    await hashed.brief('Cut r8')
    await hashed.stop(phrase(130) + 'abcdef0123456789'.repeat(4)); await hashed.window()
    expect(hashed.sent).toEqual([{ sessionId: 'lead-session', text: '[finished] Grace O. (T)' }])
  })
  it('r2 · a toast whose hash is cut by the ledger at 160 characters shows no words', async () => {
    const t = await setup()
    await t.brief('Cut r8')
    const title = phrase(152) + 'abcdef0123456789'.repeat(4)
    expect(textAllowed(title)).toBe(false)
    expect(await t.host.assigneeToasted({ from: { sessionId: 'worker-session' }, severity: 'info', title })).toHaveLength(1)
    const kept = (await t.store.list()).find(r => r.closed)!.closed!.evidence!
    expect(kept.length).toBe('toast: '.length + EVIDENCE_CUT.toast)
    await t.window()
    expect(t.sent).toEqual([{ sessionId: 'lead-session', text: '[finished] Grace O. (T)' }])
  })
  it('r2 · a worker name is judged whole before it is shortened: a hash past 60 characters makes it "an agent"', async () => {
    const t = await setup()
    await t.brief('Cut r8')
    const name = `Worker ${'ready '.repeat(10)}`.slice(0, 52) + 'abcdef0123456789'.repeat(4)
    expect(textAllowed(name)).toBe(false)
    expect(textAllowed(name.slice(0, 60))).toBe(true)
    const done = await t.host.assigneeSaid({ from: { sessionId: 'worker-session' }, text: 'DONE: all ready', via: 'turn' })
    // The close host's own port already sent it under the ledger's name; ask again as the wiring does, with a live name.
    await t.window()
    expect(t.sent).toEqual([{ sessionId: 'lead-session', text: '[finished] Grace O. (T): DONE: all ready' }])
    const again = new LaneService({ leadBus: t.bus, store: { list: () => [] }, pane: () => null, receipts: () => t.store.list(), now: () => Date.now(), log: { info() {}, warn() {} } } as never)
    expect(await again.finishedTurns(done, () => name)).toBe(1)
    await t.window()
    expect(t.sent[1]).toEqual({ sessionId: 'lead-session', text: '[finished] an agent (T): DONE: all ready' })
  })
  it('r2 · the service cannot be made to message a pane: no ledger, an unknown id, an open receipt or a second ask send nothing', async () => {
    const t = await setup()
    const open = await t.brief('Take the pictures for both themes')
    // No ledger port: nothing, whatever is asked.
    const blind = new LaneService({ leadBus: t.bus, store: { list: () => [] }, pane: () => null, now: () => Date.now(), log: { info() {}, warn() {} } } as never)
    expect(await blind.finishedTurns([open.id, 'unowned-lead', 'arbitrary message'])).toBe(0)
    expect((blind as unknown as Record<string, unknown>).tellLead).toBeUndefined()
    // With the ledger: an id it does not hold, and a receipt that is still open.
    expect(await t.service.finishedTurns(['no-such-receipt', open.id])).toBe(0)
    // Mark done is the sender's own doing: closed, but not by the assignee.
    expect(await t.host.markDone(open.id, lead)).toEqual({ ok: true })
    expect(await t.service.finishedTurns([open.id])).toBe(0)
    // A real one is told once, however often it is asked.
    const real = await t.brief('And the icons')
    await t.stop('DONE: icons are in'); await t.window()
    expect(t.sent).toHaveLength(1)
    expect(await t.service.finishedTurns([real.id])).toBe(0)
    await t.window()
    expect(t.sent).toEqual([{ sessionId: 'lead-session', text: '[finished] Grace O. (T): DONE: icons are in' }])
  })
  it('r3 (Uma P.) · two overlapping asks for one receipt tell its sender once, whichever lookup answers first', async () => {
    for (const first of [0, 1]) {
      const t = await setup()
      await t.brief('Take the pictures for both themes')
      const pending: Array<() => void> = []
      const slow = new LaneService({ leadBus: t.bus, store: { list: () => [] }, pane: () => null, now: () => Date.now(), log: { info() {}, warn() {} },
        receipts: () => new Promise(resolve => pending.push(() => { void t.store.list().then(resolve) })) } as never)
      // Close it in the ledger without the close host's own port telling anybody: a host with no `finished`.
      const quiet = new DelegationCloseHost({ list: () => t.store.list(), close: (d) => t.store.close(d), panes: () => new Map([['lead', { archived: false }], ['worker', { archived: false }]]), paneOf: () => 'worker' })
      const done = await quiet.assigneeSaid({ from: { sessionId: 'worker-session' }, text: 'DONE: all ready', via: 'turn' })
      expect(done).toHaveLength(1)
      const a = slow.finishedTurns(done), b = slow.finishedTurns(done)
      expect(pending).toHaveLength(2)
      pending[first](); const one = await (first === 0 ? a : b)
      await t.window()
      pending[1 - first](); const two = await (first === 0 ? b : a)
      await t.window()
      expect([one, two], `lookup ${first} answered first`).toEqual([1, 0])
      expect(t.sent, `lookup ${first} answered first`).toEqual([{ sessionId: 'lead-session', text: '[finished] Grace O. (T): DONE: all ready' }])
    }
  })
  it('r2 · the line goes to the receipt\'s sender only: a receipt with no sender pane tells nobody', async () => {
    const t = await setup()
    await tick(); const r = await t.store.begin({ source: { sessionId: 'human-session', title: 'you' }, target: worker, kind: 'delegation', text: 'from the human' }); await t.store.finish(r.id, 'delivered'); await t.store.noteDelivery(r.id, { mode: 'turn-start' }); await tick()
    await t.stop('DONE: all ready'); await t.window()
    expect(t.sent).toEqual([])
  })

  it('a failing `finished` port never fails the close', async () => {
    const t = await setup()
    const dir = await mkdtemp(join(tmpdir(), 'hw-429-')); dirs.push(dir)
    const store = new InteractionStore(join(dir, 'ledger.json'))
    const logged: string[] = []
    const host = new DelegationCloseHost({ list: () => store.list(), close: (d) => store.close(d), panes: () => new Map(), paneOf: () => 'worker', finished: () => { throw new Error('boom') }, log: (m) => logged.push(m) })
    const r = await store.begin({ source: lead, target: worker, kind: 'delegation', text: 'x' }); await store.finish(r.id, 'delivered'); await tick()
    expect(await host.assigneeSaid({ from: { sessionId: 'worker-session' }, text: 'DONE: it is done', via: 'turn' })).toEqual([r.id])
    expect(logged.join('\n')).toMatch(/finished: Error: boom/)
    expect(t.sent).toEqual([])
  })
})
