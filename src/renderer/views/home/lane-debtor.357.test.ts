/**
 * E1 (357) · the debtor read, unit by unit: who owes a lane's next move, what Home can say they are doing, and how the
 * lane's Work row and task row carry it. The mount test (`../HomeActivityMap.work-rows.357.test.tsx`) proves the four
 * real lanes of 3 Dec on the real Home; this one pins every phrase and the order between them.
 */
import { describe, expect, it } from 'vitest'
import type { LaneRecord } from '../../../shared/lanes'
import { laneDebtor, laneDebtorParty, lanePartyFacts, partyName, type PartyFacts } from './lane-debtor'
import { laneWorkRows } from './lane-rows'
import { taskRows, TASK_STATE_WORD } from '../home-task-rows'
import { workRows } from '../home-work-model'
import { workStateWord } from '../../components/workpanel/work-panel-model'
import { HEALTHY_LANE, LANES_3DEC, NOW_3DEC, OWNER, unheld } from './lane-debtor.357.fixture'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const day = (ms: number) => { const d = new Date(ms); return `${d.getDate()}\u00a0${MONTHS[d.getMonth()]}` }
const hhmm = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
const NOW = NOW_3DEC
const DAY = 86_400_000
const lane = (over: Partial<LaneRecord> = {}): LaneRecord => ({ ...unheld([HEALTHY_LANE])[0], id: 'auto/e1-unit', ...over })
const facts = (m: Record<string, PartyFacts>) => (id: string) => m[id]
const ADA = OWNER.healthy
const REVIEWER = { paneId: 'rev-pane-0001', sessionId: 's-rev', name: 'Timo R. (3) — Reviewer (Codex)' }
const at = (f: PartyFacts, l: LaneRecord = lane()) => laneDebtor(l, NOW, facts({ [ADA]: f, [REVIEWER.paneId]: f }))

describe('E1 · who owes the next move', () => {
  it('the owner while assigned, working or fixing a FAIL; the reviewer while delivered or reviewing; nobody after', () => {
    for (const state of ['assigned', 'working', 'failed'] as const) expect(laneDebtorParty(lane({ state }))?.paneId, state).toBe(ADA)
    for (const state of ['delivered', 'reviewing'] as const) expect(laneDebtorParty(lane({ state, reviewer: REVIEWER }))?.paneId, state).toBe(REVIEWER.paneId)
    for (const state of ['passed', 'staged', 'shipped', 'dropped', 'escalated'] as const) expect(laneDebtorParty(lane({ state, reviewer: REVIEWER })), state).toBeUndefined()
  })
  it('nobody while the gate runs, and never a reviewer still to be named', () => {
    expect(laneDebtorParty(lane({ state: 'delivered', reviewer: REVIEWER, gate: 'npm test', gateResult: null }))).toBeUndefined()
    expect(laneDebtorParty(lane({ state: 'delivered', reviewer: REVIEWER, gate: 'npm test', gateResult: { ok: true } as never }))?.paneId).toBe(REVIEWER.paneId)
    expect(laneDebtorParty(lane({ state: 'reviewing' }))).toBeUndefined()
  })
  it('names a person, not a role; a name the allow test refuses is never shown', () => {
    expect(partyName({ paneId: OWNER.lena, name: 'Lena Y. (3) — Builder: shared conversation store (moves copy nothing)' })).toBe('Lena Y. (3)')
    expect(partyName({ paneId: OWNER.lena, name: 'Lena at /Users/x/secret-folder' })).toBe(`Agent ${OWNER.lena.slice(0, 8)}`)
    expect(partyName({ paneId: OWNER.lena, name: '' })).toBe(`Agent ${OWNER.lena.slice(0, 8)}`)
  })
})

describe('E1 · what the row says', () => {
  it('a working debtor runs: no read, the row is as the lane built it, a hold included', () => {
    expect(at({ state: 'working' })).toBeUndefined()
    expect(at({ state: 'working' }, lane({ hold: { until: NOW + DAY, reason: 'Parked', by: 'pm', byName: 'PM', at: NOW } }))).toBeUndefined()
  })
  it('without facts, or on a closed lane, nothing is claimed', () => {
    expect(laneDebtor(lane(), NOW, undefined)).toBeUndefined()
    expect(laneDebtor(lane({ state: 'shipped' }), NOW, facts({ [ADA]: { state: 'asleep' } }))).toBeUndefined()
  })
  it('r2 (Codex r1, item 2): with facts but no read of the debtor (rows not arrived yet), "no updates yet", never running', () => {
    expect(laneDebtor(lane(), NOW, facts({}))).toMatchObject({ kind: 'unknown', text: 'waiting: Ada K. (3) no updates yet', word: 'No updates yet', stalled: false })
    const [row] = laneWorkRows([lane()], NOW, facts({}))
    expect(row).toMatchObject({ group: 'Working', state: 'waiting: Ada K. (3) no updates yet', glyph: 'unknown' })
    expect(workStateWord(row)).toBe('No updates yet')
    // The callers that pass no lookup at all (the Needs-you count, Pulse) are unchanged.
    expect(laneWorkRows([lane()], NOW)[0]).toMatchObject({ group: 'Working', state: 'Working', glyph: 'working' })
  })
  it('the founder\'s turn: an escalated lane, or a debtor with a Needs-you ask', () => {
    expect(laneDebtor(lane({ state: 'escalated' }), NOW, facts({}), true)).toMatchObject({ kind: 'needs-you', text: 'needs you', stalled: false })
    expect(laneDebtor(lane({ state: 'escalated' }), NOW, facts({}), false)).toBeUndefined()
    expect(at({ state: 'needs-you' }, lane({ hold: { until: NOW + DAY, reason: 'Parked', by: 'pm', byName: 'PM', at: NOW } }))).toMatchObject({ kind: 'needs-you', text: 'needs you' })
  })
  it('a held lane is stopped with its reason; a reason the allow test refuses gives the hold\'s UTC day; an ended hold is not read', () => {
    const until = Date.UTC(2026, 11, 8, 23, 59, 59, 999)
    const hold = (reason: string, end = until) => lane({ hold: { until: end, reason, by: 'pm', byName: 'PM', at: NOW } })
    expect(at({ state: 'asleep' }, hold('Waits on the links-vs-one-folder pick.'))).toMatchObject({ kind: 'held', text: 'stopped: Waits on the links-vs-one-folder pick.', word: 'Stopped', stalled: true })
    expect(at({ state: 'asleep' }, hold('Folds into the 357 stuck-panes-hold-slots lane.'))?.text).toBe('stopped: held until 8\u00a0Dec')
    expect(at({ state: 'asleep' }, hold('see /Users/x/BRIEF.md'))?.text).toBe('stopped: held until 8\u00a0Dec')
    expect(at({ state: 'idle' }, hold('Parked', NOW - 1))).toMatchObject({ kind: 'idle' })
    // A held lane with no debtor pane (the gate is running) still says it is stopped.
    expect(laneDebtor(lane({ state: 'delivered', reviewer: REVIEWER, gate: 'npm test', gateResult: null, hold: { until, reason: 'Parked', by: 'pm', byName: 'PM', at: NOW } }), NOW, facts({}))?.text).toBe('stopped: Parked')
  })
  it('no process: asleep since a time today or a day before; archived since a day; queued; exited; closed', () => {
    const today = NOW - 30 * 60_000, before = NOW - 5 * DAY
    expect(at({ state: 'asleep', since: today })).toMatchObject({ kind: 'asleep', text: `waiting: Ada K. (3) asleep since ${hhmm(today)}`, word: `Asleep since ${hhmm(today)}`, since: today, stalled: true })
    expect(at({ state: 'asleep', since: before })?.text).toBe(`waiting: Ada K. (3) asleep since ${day(before)}`)
    expect(at({ state: 'asleep' })).toMatchObject({ text: 'waiting: Ada K. (3) asleep', word: 'Asleep', stalled: true })
    expect(at({ state: 'archived', since: before })).toMatchObject({ kind: 'archived', text: `waiting: Ada K. (3) archived since ${day(before)}`, stalled: true })
    expect(at({ state: 'asleep', since: Date.UTC(2025, 5, 1, 12) })?.text).toMatch(/asleep since \d+\u00a0Jun 2025$/)
    expect(at({ state: 'queued' })).toMatchObject({ kind: 'queued', text: 'waiting: Ada K. (3) queued for a slot', stalled: true })
    expect(at({ state: 'gone' })).toMatchObject({ kind: 'exited', text: 'waiting: Ada K. (3) exited', stalled: true })
    expect(at({ state: 'closed' })).toMatchObject({ kind: 'closed', text: 'waiting: Ada K. (3), pane closed', word: 'Pane closed', stalled: true })
  })
  it('up but stopped at a limit or a sign-in prompt', () => {
    expect(at({ state: 'idle', block: 'limit' })).toMatchObject({ kind: 'stopped', text: 'waiting: Ada K. (3) stopped at a usage limit', stalled: true })
    expect(at({ state: 'idle', block: 'auth' })).toMatchObject({ kind: 'stopped', text: 'waiting: Ada K. (3) stopped at sign-in', stalled: true })
  })
  it('live between turns: its card\'s word, and the row does not move', () => {
    expect(at({ state: 'idle' })).toMatchObject({ kind: 'idle', text: 'waiting: Ada K. (3) idle', word: 'Idle', stalled: false })
    expect(at({ state: 'monitoring' })).toMatchObject({ kind: 'monitoring', stalled: false })
    expect(at({ state: 'starting' })).toMatchObject({ kind: 'starting', stalled: false })
    expect(at({ state: 'waiting' })).toMatchObject({ kind: 'waiting', text: 'waiting: Ada K. (3) awaiting a reply', stalled: false })
    expect(at({ state: 'unknown' })).toMatchObject({ kind: 'unknown', text: 'waiting: Ada K. (3) no updates yet', stalled: false })
  })
  it('a review waits on the reviewer by name', () => {
    expect(at({ state: 'asleep' }, lane({ state: 'reviewing', reviewer: REVIEWER }))?.text).toBe('waiting: Timo R. (3) asleep')
  })
})

describe('E1 · what Home reads for each debtor', () => {
  const leaf = (id: string, archivedAt?: number) => ({ id, kind: 'leaf', sessionId: `pty-${id}`, ...(archivedAt ? { archived: { at: archivedAt, reason: 'suspend' } } : {}) })
  const tabs = (...ls: unknown[]) => ls.map(tree => ({ tree: tree as never }))
  const read = (l: LaneRecord, live: unknown[], t: { tree: never }[], tierAt: Record<string, number> = {}, needs: string[] = []) =>
    lanePartyFacts({ lanes: [l], live: live as never, tabs: t, tierAt, needsYou: id => needs.includes(id) }).get(ADA)
  const asleepAt = NOW - 3 * DAY

  it('a live row: its display state (working, idle, needs-you; suspended reads asleep since its stamp)', () => {
    expect(read(lane(), [{ paneId: ADA, state: 'working' }], tabs(leaf(ADA)))).toEqual({ state: 'working' })
    expect(read(lane(), [{ paneId: ADA, state: 'idle' }], tabs(leaf(ADA)))).toEqual({ state: 'idle' })
    expect(read(lane(), [{ paneId: ADA, state: 'idle' }], tabs(leaf(ADA)), {}, [ADA])).toEqual({ state: 'needs-you' })
    expect(read(lane(), [{ paneId: ADA, state: 'idle', availability: 'suspended' }], tabs(leaf(ADA, asleepAt)))).toEqual({ state: 'asleep', since: asleepAt })
    expect(read(lane(), [{ paneId: ADA, state: 'idle', reportBlock: 'limit' }], tabs(leaf(ADA)))).toEqual({ state: 'idle', block: 'limit' })
    expect(read(lane(), [{ paneId: ADA, state: 'working', reportBlock: 'limit' }], tabs(leaf(ADA)))).toEqual({ state: 'working' })
  })
  it('no live row: the leaf\'s sleep stamp, or main\'s tier stamp in the Archived tier; a map card of a sleeper is not a live row', () => {
    expect(read(lane(), [{ paneId: 'other', state: 'idle' }], tabs(leaf(ADA, asleepAt)))).toEqual({ state: 'asleep', since: asleepAt })
    expect(read(lane(), [{ paneId: ADA, state: 'idle', asleep: true }], tabs(leaf(ADA, asleepAt)))).toEqual({ state: 'asleep', since: asleepAt })
    expect(read(lane(), [], tabs(leaf(ADA, asleepAt)), { [ADA]: asleepAt + DAY })).toEqual({ state: 'archived', since: asleepAt + DAY })
  })
  it('neither live nor asleep: unknown once rows have arrived, nothing before; in no tab: closed', () => {
    expect(read(lane(), [{ paneId: 'other', state: 'idle' }], tabs(leaf(ADA)))).toEqual({ state: 'unknown' })
    expect(read(lane(), [], tabs(leaf(ADA)))).toBeUndefined()
    expect(read(lane(), [{ paneId: 'other', state: 'idle' }], tabs(leaf('other')))).toEqual({ state: 'closed' })
    expect(read(lane(), [], [])).toBeUndefined()
  })
  it('only debtors are read', () => {
    const m = lanePartyFacts({ lanes: [lane({ state: 'passed', reviewer: REVIEWER })], live: [{ paneId: ADA, state: 'idle' }, { paneId: REVIEWER.paneId, state: 'idle' }], tabs: [], tierAt: {}, needsYou: () => false })
    expect(m.size).toBe(0)
  })
})

describe('E1 · the Work row and the task row', () => {
  const asleep = facts({ [ADA]: { state: 'asleep', since: NOW - 2 * DAY } })
  it('without facts every lane row is as before (the Needs-you count and Pulse call it so)', () => {
    const rows = laneWorkRows(LANES_3DEC, NOW)
    expect(rows.map(r => [r.group, r.state, r.debtor])).toEqual([
      ['Working', 'Fixing', undefined], ['Working', 'Working · round 7', undefined], ['Working', 'Working', undefined], ['Working', 'Assigned', undefined]])
  })
  it('a stalled debtor moves the row to Waiting with its words; a live idle one keeps its group', () => {
    const [stalled] = laneWorkRows([lane()], NOW, asleep)
    expect(stalled).toMatchObject({ group: 'Waiting', state: `waiting: Ada K. (3) asleep since ${day(NOW - 2 * DAY)}`, glyph: 'waiting' })
    expect(workStateWord(stalled)).toBe(`Asleep since ${day(NOW - 2 * DAY)}`)
    const [idle] = laneWorkRows([lane({ round: 2 })], NOW, facts({ [ADA]: { state: 'idle' } }))
    expect(idle).toMatchObject({ group: 'Working', state: 'waiting: Ada K. (3) idle · round 2', glyph: 'idle' })
    expect(workStateWord(idle)).toBe('Idle')
    const [running] = laneWorkRows([lane()], NOW, facts({ [ADA]: { state: 'working' } }))
    expect(running).toMatchObject({ group: 'Working', state: 'Working', glyph: 'working' })
    expect(running.debtor).toBeUndefined()
  })
  it('a held passed lane keeps its glyph and says why it is stopped', () => {
    const until = NOW + 3 * DAY
    const [row] = laneWorkRows([lane({ state: 'passed', reviewer: REVIEWER, hold: { until, reason: 'Ships with 358', by: 'pm', byName: 'PM', at: NOW } })], NOW, facts({}))
    expect(row).toMatchObject({ group: 'Waiting', state: 'stopped: Ships with 358', glyph: 'accepted' })
  })
  it('an escalated lane keeps its Needs-you row and words', () => {
    const l = lane({ state: 'escalated', ask: { text: 'Pick A or B', sentUp: 'Pick A or B', at: NOW } as never })
    const [before] = laneWorkRows([l], NOW), [after] = laneWorkRows([l], NOW, facts({}))
    expect(after.group).toBe(before.group)
    expect(after.state).toBe(before.state)
  })
  it('the task row reads the debtor\'s sentence, never "running", and its square is not the working one', () => {
    const led = lane({ lead: { paneId: 'lead-pane', sessionId: 's-lead', name: 'Lead' } })
    const rows = laneWorkRows([led], NOW, asleep)
    const [task] = taskRows({ rows, runs: [], lanes: [led], agents: [{ paneId: 'lead-pane' }, { paneId: ADA }] as never, now: NOW }).rows
    expect(task).toMatchObject({ state: 'Waiting', word: `waiting: Ada K. (3) asleep since ${day(NOW - 2 * DAY)}` })
    const idleRows = laneWorkRows([led], NOW, facts({ [ADA]: { state: 'idle' } }))
    const [idle] = taskRows({ rows: idleRows, runs: [], lanes: [led], agents: [{ paneId: 'lead-pane' }, { paneId: ADA }] as never, now: NOW }).rows
    expect(idle).toMatchObject({ state: 'Working', glyph: 'waiting', word: 'waiting: Ada K. (3) idle' })
  })
})

describe('E1 r2 · Codex round 1 (tmp/next191/357/REVIEW-E1-CODEX.md)', () => {
  const owner = { paneId: ADA, sessionId: 'pty-ada', title: 'Ada K. (3) — Builder', state: 'working' }
  const reviewer = { paneId: REVIEWER.paneId, sessionId: 's-rev', title: 'Timo R. (3) — Reviewer (Codex)', state: 'idle', availability: 'suspended' }
  const lead = { paneId: 'lead-pane', sessionId: 's-lead', name: 'Lead' }
  const read = (l: LaneRecord, agents: object[], receipts: object[] = []) => {
    const m = lanePartyFacts({ lanes: [l], live: agents as never, tabs: [], tierAt: {}, needsYou: () => false })
    const rail = laneWorkRows([l], NOW, id => m.get(id))
    const other = workRows({ runs: [], agents: agents as never, receipts: receipts as never, now: NOW }).rows
    const [task] = taskRows({ rows: [...rail, ...other], agents: [{ paneId: lead.paneId }, ...agents] as never, lanes: [l], receipts: receipts as never, runs: [], now: NOW }).rows
    return { rail: rail[0], task, drawer: task.word ?? TASK_STATE_WORD[task.state] }
  }
  // An open, delivered hand-off from the lead to the lane's owner, which the lane absorbs (laneAbsorbs: to its owner, in its life).
  const handOff = (group?: string) => ({ id: 'delegation', at: NOW - 10_000, kind: 'delegation', status: 'delivered', source: { paneId: lead.paneId, sessionId: 's-lead', title: 'Lead' },
    target: { paneId: ADA, sessionId: 'pty-ada', title: 'Ada K. (3) — Builder' }, text: 'Please work on this task', ...(group ? { group } : {}) })

  it('item 1: an asleep reviewer\'s lane says so in the drawer even when it absorbs a hand-off to its working owner', () => {
    const l = lane({ state: 'reviewing', reviewer: REVIEWER, lead })
    const alone = read(l, [owner, reviewer])
    const withHandOff = read(l, [owner, reviewer], [handOff()])
    expect(withHandOff.task.workRowIds.length).toBeGreaterThan(1)
    expect(withHandOff.rail.state).toBe('waiting: Timo R. (3) asleep')
    expect(withHandOff.drawer).toBe(alone.drawer)
    expect(withHandOff.drawer).toBe('waiting: Timo R. (3) asleep')
    expect(withHandOff.task.state).toBe('Waiting')
  })
  it('item 1, kept: a genuine human ask among the lane\'s members still outranks the debtor', () => {
    const l = lane({ state: 'reviewing', reviewer: REVIEWER, lead })
    const ask = { id: 'needs-you:x', source: 'delivery', receiptId: 'ask', task: 'Pick A or B', group: 'Needs you', state: 'Needs your answer', glyph: 'needs-you', owner: { paneId: ADA, sessionId: 'pty-ada', title: 'Ada K. (3)' }, at: NOW - 5_000 }
    const m = lanePartyFacts({ lanes: [l], live: [owner, reviewer] as never, tabs: [], tierAt: {}, needsYou: () => false })
    const rows = [...laneWorkRows([l], NOW, id => m.get(id)), ask as never]
    const receipts = [{ ...handOff(), id: 'ask' }]
    const [task] = taskRows({ rows, agents: [{ paneId: lead.paneId }, owner, reviewer] as never, lanes: [l], receipts: receipts as never, runs: [], now: NOW }).rows
    expect(task.workRowIds).toContain('needs-you:x')
    expect(task.state).toBe('Needs you')
    expect(task.word).toBeUndefined()
  })
  it('r3 (Codex r2): the lane\'s own state holds over an absorbed hand-off even without debtor words', () => {
    // The integrator, the gate or an unassigned reviewer owes the next move: no pane debtor, so no debtor words.
    for (const l of [
      lane({ state: 'passed', reviewer: REVIEWER, integrator: REVIEWER, lead }),
      lane({ state: 'delivered', reviewer: REVIEWER, gate: 'vitest', gateResult: null, lead }),
      lane({ state: 'reviewing', reviewer: { paneId: 'pending:reviewer', sessionId: '', name: 'a reviewer' }, lead }),
    ] as LaneRecord[]) {
      const alone = read(l, [owner, reviewer])
      const withHandOff = read(l, [owner, reviewer], [handOff()])
      expect(withHandOff.task.workRowIds.length, l.state).toBeGreaterThan(1)
      expect(withHandOff.task.state, l.state).toBe(alone.task.state)
      expect(withHandOff.drawer, l.state).toBe(alone.drawer)
      expect(withHandOff.drawer, l.state).not.toBe('running')
    }
  })
  it('item 2: no live rows yet, the owner\'s saved tab only: never "running"; a working owner still runs', () => {
    const none = read(lane({ lead }), [])
    expect(none.rail.state).not.toBe('Working')
    expect(none.drawer).not.toMatch(/running/)
    expect(none.drawer).toBe('waiting: Ada K. (3) no updates yet')
    const working = read(lane({ lead }), [owner])
    expect(working.rail.state).toBe('Working')
    expect(working.drawer).toBe('running')
  })
  it('item 3: a passed lane whose next move is the founder\'s says "needs you"; an integrator\'s does not', () => {
    const noIntegrator = read(lane({ state: 'passed', integrator: null, reviewer: REVIEWER, lead }), [owner])
    expect(noIntegrator.rail.state).toBe('needs you')
    expect(workStateWord(noIntegrator.rail)).toBe('Needs you')
    expect(noIntegrator.drawer).toBe('needs you')
    expect(noIntegrator.rail.glyph).toBe('needs-you')
    expect(noIntegrator.task.glyph).toBe('needs-you')
    // A visible lane with its judge card open: the card is the founder's.
    const cardOpen = read(lane({ state: 'passed', visible: true, judgeCardId: 'card-1', reviewer: REVIEWER, lead }), [owner])
    expect(cardOpen.drawer).toBe('needs you')
    // Controls: the integrator owns the merge; a visible lane with no card yet waits on its owner to post one.
    const integrated = read(lane({ state: 'passed', reviewer: REVIEWER, lead, integrator: lead }), [owner])
    expect(integrated.rail.state).toBe('Passed')
    expect(integrated.drawer).not.toMatch(/needs you/)
    const noCard = read(lane({ state: 'passed', visible: true, judgeCardId: null, reviewer: REVIEWER, lead, integrator: lead }), [owner])
    expect(noCard.drawer).not.toMatch(/needs you/)
  })
})
