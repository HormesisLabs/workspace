import { describe, expect, it } from 'vitest'
import { describeSlotHolds, type SlotHoldRow, type SlotKeepMemory } from './slot-holds'
import { awakeReasons, holdVerdictOf, pickSuspensionCandidates, suspensionFloorMs, type SuspensionRow } from './agent-suspension'
import { QUEUE_YIELD_MIN, QUEUE_YIELD_MS } from '../../shared/slot-holds'
import { readFileSync } from 'node:fs'
import { SLOT_WAIT_IDLE_FLOOR_MS } from './agent-suspension'

/** 709 (founder, 25 Nov: "queue system still looks broken"; 30/30 live, 5-6 queued, slots held by idle and stuck panes). */

const NOW = 1_795_700_000_000
const MIN = 60_000
const hrow = (o: Partial<SlotHoldRow> & { sessionId: string }): SlotHoldRow => ({ name: o.sessionId, state: 'idle', visible: false, suspended: false, idleMs: 5 * MIN, ...o })
const opts = { budget: 30, idleSuspendMinutes: 20, queued: 6, now: NOW }
const why = (holds: ReturnType<typeof describeSlotHolds>) => Object.fromEntries(holds.held.map((h) => [h.name, h]))

describe('709: a pane the budget pass judged is never "not yet checked"', () => {
  it('Elena: idle 578 min, judged not-resumable → says so, offers Restart; never reads unchecked', () => {
    const kept: SlotKeepMemory = new Map([['elena', { at: NOW - MIN, keeps: [], verdict: ['not-resumable'] }]])
    const h = why(describeSlotHolds([hrow({ sessionId: 'elena', idleMs: 578 * MIN })], kept, opts))
    expect(h.elena.why).not.toMatch(/not yet checked/)
    expect(h.elena.why).toMatch(/no saved conversation \(never started, or it is gone\).*open it to restart or close/)
    expect(h.elena.reason).toBe('checked:not-resumable')
  })

  it('judged a candidate and refused by the archive policy → the refusal is shown, Sleep offered', () => {
    const kept: SlotKeepMemory = new Map([['g', { at: NOW - 2 * MIN, keeps: [], verdict: ['candidate'], refused: 'no resumable conversation; archiving would lose it' }]])
    const h = why(describeSlotHolds([hrow({ sessionId: 'g', idleMs: 23 * MIN })], kept, opts))
    expect(h.g.why).toMatch(/offered to sleep, refused: no resumable conversation/)
  })

  it('a pane no pass has judged yet still reads unchecked', () => {
    const h = why(describeSlotHolds([hrow({ sessionId: 'x', idleMs: 90 * MIN })], new Map(), opts))
    expect(h.x.why).toMatch(/not yet checked/)
  })
})

describe('709: the queued tally groups holders by reason and is read-only', () => {
  it('every holder carries its reason, the observed pane ids and NO action field', () => {
    const kept: SlotKeepMemory = new Map([
      ['draft', { at: NOW, keeps: ['human-input: an unsent draft is in its composer'] }],
      ['ka', { at: NOW, keeps: ['keep-alive: founder: keep this context'] }],
      ['lane', { at: NOW, keeps: ['open-lane: owes the next move on lane L'] }],
    ])
    const holds = describeSlotHolds([
      hrow({ sessionId: 'draft', idleMs: 672 * MIN }), hrow({ sessionId: 'ka', idleMs: 700 * MIN }), hrow({ sessionId: 'lane' }),
      hrow({ sessionId: 'work', state: 'working' }), hrow({ sessionId: 'hung', state: 'hung' }), hrow({ sessionId: 'blk', state: 'blocked' }),
      hrow({ sessionId: 'unk', state: 'unknown', idleMs: 600 * MIN }), hrow({ sessionId: 'tim', idleMs: 9 * MIN }),
    ], kept, opts)
    const h = why(holds)
    expect(holds.byReason).toMatchObject({ 'kept:human-input': 1, 'kept:keep-alive': 1, 'kept:open-lane': 1, working: 1, hung: 1, blocked: 1, unknown: 1, 'idle-under-timer': 1 })
    expect(h.tim.why).toBe('idle 9 min: next to sleep for a waiting agent')
    for (const x of holds.held) { expect(typeof x.reason).toBe('string'); expect('actions' in x).toBe(false) }
  })

  it('no Sleep, Restart or slot-action path exists: not in the IPC, the preload, the store, the handler, GC or the popover', () => {
    const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')
    const code = [read('../../shared/ipc-channels.ts'), read('../../preload/index.ts'), read('../ipc/handlers.ts'), read('./tab-store.ts'), read('./agent-liveness-wiring.ts'), read('./agent-gc-host.ts'), read('../../renderer/components/shared/QueueHolders.tsx'), read('../../shared/slot-holds.ts')].join('\n')
    for (const gone of ['TABS_SLOT_ACTION', 'slot-action', 'slotAction', 'checkSlotAction', 'failedStartOf', 'leafFailedStart', 'setFailedStartProbe', 'failedStartVerdictProbe', 'restartPane(h.', 'archivePane(h.']) expect(code, gone).not.toContain(gone)
    expect(read('../../renderer/components/shared/QueueHolders.tsx')).not.toMatch(/>\s*(Sleep|Restart)\s*</)
  })
})

const srow = (o: Partial<SuspensionRow> & { sessionId: string }): SuspensionRow => ({
  kind: 'claude', visible: false, lastVisibleAt: 0, lastOutputAt: NOW - 11 * MIN, lastHumanInputAt: 0, busy: false, suspended: false, resumable: true, obligations: [], ...o,
})
const prefs = { liveAgentBudget: 3, idleSuspendMinutes: 20 }

describe('709: under queue pressure the picker frees fair slots and never takes a held one', () => {
  it('idle-under-timer agents (idle 6 min) yield to a queued waiter; with nothing queued the 20 min timer stands', () => {
    const rows = [srow({ sessionId: 'a', lastOutputAt: NOW - 6 * MIN }), srow({ sessionId: 'b', lastOutputAt: NOW - 8 * MIN }), srow({ sessionId: 'c', lastOutputAt: NOW - 2 * MIN })]
    expect(pickSuspensionCandidates(rows, prefs, NOW, 1, 'queued')).toHaveLength(1)
    expect(pickSuspensionCandidates(rows, prefs, NOW, 0, 'background')).toEqual([])
  })

  it('an unknown pane silent for 60+ min with no human input sleeps under a queued waiter', () => {
    const rows = [srow({ sessionId: 'unk', lastOutputAt: NOW - 11 * 60 * MIN }), srow({ sessionId: 'x', busy: true }), srow({ sessionId: 'y', busy: true })]
    expect(pickSuspensionCandidates(rows, prefs, NOW, 1, 'queued')).toEqual(['unk'])
  })

  it('never a draft, a working turn, an open lane or keep-alive, however long idle and whoever waits', () => {
    const old = NOW - 12 * 60 * MIN
    const rows = [
      srow({ sessionId: 'draft', lastOutputAt: old, obligations: ['human-input: an unsent draft is in its composer'] }),
      srow({ sessionId: 'work', lastOutputAt: old, busy: true }),
      srow({ sessionId: 'lane', lastOutputAt: old, obligations: ['open-lane: owes the next move on lane L'] }),
      srow({ sessionId: 'ka', lastOutputAt: old, obligations: ['keep-alive: founder: keep this context'] }),
      srow({ sessionId: 'typed', lastOutputAt: old, lastHumanInputAt: NOW - 2 * MIN }),
    ]
    for (const demand of ['queued', 'spawn'] as const) expect(pickSuspensionCandidates(rows, { ...prefs, liveAgentBudget: 1 }, NOW, 1, demand)).toEqual([])
    // The background idle timer leaves the human's keys to the archive policy (its 2 h keep), so only the owed and working rows are the picker's to hold.
    expect(pickSuspensionCandidates(rows.filter((r) => r.sessionId !== 'typed'), prefs, NOW, 0, 'background')).toEqual([])
  })
})

describe('709: the pass records a verdict for every live row (the per-row twin of awakeReasons)', () => {
  it('holdVerdictOf agrees with the histogram and names a pane that owes nothing but cannot resume', () => {
    const floor = suspensionFloorMs(prefs, 'queued')
    const rows = [
      srow({ sessionId: 'lost', resumable: false, lastOutputAt: NOW - 578 * MIN }), srow({ sessionId: 'busy', busy: true }), srow({ sessionId: 'fresh', lastOutputAt: NOW - MIN }),
      srow({ sessionId: 'typed', lastHumanInputAt: NOW - MIN }), srow({ sessionId: 'unread', obligations: undefined }),
      srow({ sessionId: 'owes', obligations: ['open-lane: x', 'unanswered-handoff: y'] }), srow({ sessionId: 'free' }),
    ]
    expect(rows.map((r) => holdVerdictOf(r, floor, NOW, 'queued'))).toEqual([['not-resumable'], ['busy'], ['under-floor'], ['recent-human-input'], ['obligations-unread'], ['open-lane', 'unanswered-handoff'], ['candidate']])
    expect(awakeReasons(rows, floor, NOW, 'queued').split(' ').sort()).toEqual(['busy=1', 'candidate=1', 'not-resumable=1', 'obligations-unread=1', 'open-lane=1', 'recent-human-input=1', 'unanswered-handoff=1', 'under-floor=1'])
  })
})

describe('709 r3: one rule, honest rows, no recorded pass lost', () => {
  it('the header number is the picker floor; rows under pressure quote it, never the 20 min timer', () => {
    expect(QUEUE_YIELD_MIN * MIN).toBe(SLOT_WAIT_IDLE_FLOOR_MS)
    expect(QUEUE_YIELD_MS).toBe(SLOT_WAIT_IDLE_FLOOR_MS)
    const h = why(describeSlotHolds([hrow({ sessionId: 'young', idleMs: 2 * MIN }), hrow({ sessionId: 'old', idleMs: 8 * MIN })], new Map(), opts))
    expect(h.young.why).toBe('idle 2 min: yields to a waiting agent after 5 min idle')
    expect(h.old.why).toBe('idle 8 min: next to sleep for a waiting agent')
    const none = why(describeSlotHolds([hrow({ sessionId: 'young', idleMs: 2 * MIN })], new Map(), { ...opts, queued: 0 }))
    expect(none.young.why).toBe('idle 2 min: sleeps after 20 min idle unless something keeps it')
  })

  it('the 5 min edge compares milliseconds before rounding: 299,999 ms is not yet next, 300,000 ms is', () => {
    const h = why(describeSlotHolds([hrow({ sessionId: 'edge', idleMs: QUEUE_YIELD_MS - 1 }), hrow({ sessionId: 'at', idleMs: QUEUE_YIELD_MS })], new Map(), opts))
    expect(h.edge.why).toBe('idle 5 min: yields to a waiting agent after 5 min idle')
    expect(h.at.why).toBe('idle 5 min: next to sleep for a waiting agent')
    const floor = suspensionFloorMs(prefs, 'queued')
    expect(pickSuspensionCandidates([srow({ sessionId: 'edge', lastOutputAt: NOW - (floor - 1) }), srow({ sessionId: 'x', busy: true }), srow({ sessionId: 'y', busy: true })], prefs, NOW, 1, 'queued')).toEqual([])
    expect(pickSuspensionCandidates([srow({ sessionId: 'at', lastOutputAt: NOW - floor }), srow({ sessionId: 'x', busy: true }), srow({ sessionId: 'y', busy: true })], prefs, NOW, 1, 'queued')).toEqual(['at'])
  })

  it('a possible draft is said on any state, in words, with no action', () => {
    const kept: SlotKeepMemory = new Map([['ss', { at: NOW, keeps: ['human-input: an unsent draft is in its composer'] }], ['n', { at: NOW, keeps: ['human-input: someone typed since the agent last spoke; may be an unsent draft'] }]])
    const h = why(describeSlotHolds([hrow({ sessionId: 'ss', state: 'unknown', idleMs: 600 * MIN }), hrow({ sessionId: 'h', state: 'hung', draft: true }), hrow({ sessionId: 'b', state: 'blocked', draft: true }), hrow({ sessionId: 'n', idleMs: 672 * MIN })], kept, opts))
    expect(h.ss.why).toBe('its state is unknown; may hold your draft: open it to check')
    expect(h.h.why).toMatch(/may hold your draft: open it to check/)
    expect(h.b.reason).toBe('kept:human-input')
    expect(h.n.why).toMatch(/may hold your draft: open it to check; kept \(checked 0 min ago\): human-input:/)
  })

  it('"not yet checked" is only for a pane with no recorded check; busy, visible and under-floor verdicts say what the pass found', () => {
    for (const v of ['busy', 'visible', 'under-floor']) {
      const kept: SlotKeepMemory = new Map([['p', { at: NOW - 3 * MIN, keeps: [], verdict: [v] }]])
      const h = why(describeSlotHolds([hrow({ sessionId: 'p', idleMs: 90 * MIN })], kept, opts))
      expect(h.p.why).not.toMatch(/not yet checked/)
      expect(h.p.why).toMatch(/checked 3 min ago/)
      expect(h.p.reason).toBe(`judged:${v}`)
    }
    expect(why(describeSlotHolds([hrow({ sessionId: 'p', idleMs: 90 * MIN })], new Map(), opts)).p.reason).toBe('idle-unchecked')
  })
})

describe('709 r4: a holder carries its project so Open can switch to it', () => {
  it('projectId and the pane ids ride on every holder row', () => {
    const h = describeSlotHolds([hrow({ sessionId: 'b', paneId: 'pb', tabId: 'tb', projectId: 'project-B', idleMs: 9 * MIN }), hrow({ sessionId: 'n', paneId: 'pn', tabId: 'tn', projectId: null })], new Map(), opts).held
    expect(h.map((x) => [x.paneId, x.tabId, x.projectId])).toEqual([['pb', 'tb', 'project-B'], ['pn', 'tn', null]])
  })
})

