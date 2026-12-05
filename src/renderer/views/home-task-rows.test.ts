import { describe, expect, it } from 'vitest'
import type { AgentInteraction } from '../../shared/agent-interactions'
import type { LaneRecord, LaneState } from '../../shared/lanes'
import type { GraphRunView } from './graph-model'
import type { HomeAgent } from './home-map-model'
import { workRows, type WorkObligation, type WorkRow } from './home-work-model'
import {
  MAX_TASK_ROWS, TASKS_HEAD_ROW, TASKS_MORE_ROW, TASK_ROW_PX, hostedTaskRows, laneAbsorbs, monograms, portFor,
  subjectOf, taskAge, taskCapacity, taskRowPorts, taskRows, taskStateRank, taskSummary, unassignedTaskRows,
} from './home-task-rows'

const NOW = 1_700_000_000_000
const agent = (paneId: string, over: Partial<HomeAgent> = {}): HomeAgent =>
  ({ paneId, sessionId: `s-${paneId}`, title: paneId, state: 'idle', ...over }) as HomeAgent

const lane = (over: Partial<LaneRecord> = {}): LaneRecord => ({
  id: 'tasks-in-lead', project: 'hw', release: 180, title: 'Tasks inside the lead card',
  owner: { paneId: 'ravi', sessionId: 's-ravi', name: 'Ravi H.' },
  reviewer: { paneId: 'daniel', sessionId: 's-daniel', name: 'Daniel A.' },
  integrator: null, lead: { paneId: 'lena', sessionId: 's-lena', name: 'Lena T.' },
  base: '179', baseSha: null, brief: 'BRIEF.md', state: 'working' as LaneState, round: 1, maxRounds: 3,
  artifacts: { patch: null, sha: null, report: null, review: null }, gate: '', gateResult: null,
  stalled: null, required: [], events: [], tokens: { owner: 0, reviewer: 0 },
  createdAt: NOW - 3_600_000, updatedAt: NOW, stateSince: NOW - 600_000, ...over,
})

const node = (over: Partial<import('./GraphCanvas').CanvasNode> = {}) =>
  ({ state: 'running', attempts: 0, agent: 'claude', ...over }) as import('./GraphCanvas').CanvasNode

const run = (runId: string, over: Partial<GraphRunView> = {}): GraphRunView => ({
  root: 'a', runId, graph: `graph ${runId}`, domainId: 'hw',
  nodes: { a: node({ paneId: 'w1', promptAt: NOW - 300_000 }) }, edges: {}, verifies: {},
  launchedBy: { sessionId: 's-lead', paneId: 'lead', title: 'Lead' }, ...over,
})

const receipt = (over: Partial<AgentInteraction> = {}): AgentInteraction => ({
  id: 'r1', kind: 'delegation', status: 'delivered', at: NOW - 900_000, text: 'Build the thing',
  source: { paneId: 'lead', sessionId: 's-lead', title: 'Lead' },
  target: { paneId: 'w2', sessionId: 's-w2', title: 'Worker 2' },
  ...over,
} as AgentInteraction)

// A hand-built Work item: these tests are about GROUPING, so the item shape is the contract, not workRows' derivation.
const item = (over: Partial<WorkRow> & Pick<WorkRow, 'id' | 'source' | 'group'>): WorkRow =>
  ({ task: 'A task', state: 'Working', glyph: 'working', ...over }) as WorkRow

describe('taskRows: grouping (SPEC §2.2)', () => {
  it('rule 1 — every item of a run and of its DESCENDANTS folds into one row per top-level run', () => {
    const parent = run('root', { nodes: { a: node({ paneId: 'w1', promptAt: NOW - 300_000 }) } })
    const child = run('child', { parentRunId: 'root', parentNodeId: 'a', nodes: { b: node({ paneId: 'w2', promptAt: NOW - 200_000 }) } })
    const rows = [
      item({ id: `node:${JSON.stringify(['root', 'a'])}`, source: 'graph', group: 'Working', owner: { paneId: 'w1', sessionId: '', title: 'W1' }, runId: 'root' }),
      item({ id: `node:${JSON.stringify(['child', 'b'])}`, source: 'graph', group: 'Working', owner: { paneId: 'w2', sessionId: '', title: 'W2' }, runId: 'child' }),
    ]
    const { rows: out } = taskRows({ rows, runs: [parent, child], agents: [agent('lead'), agent('w1'), agent('w2')], now: NOW })
    expect(out).toHaveLength(1)
    expect(out[0].id).toBe('run:root')
    expect(out[0].workRowIds).toHaveLength(2)
    expect(out[0].hostPaneId).toBe('lead')
    expect(out[0].assignees).toEqual(['w1', 'w2'])
  })

  it('rule 2 — an obligation whose run is archived becomes its OWN row, hosted on its lead', () => {
    const rows = [item({
      id: 'obligation:o1', source: 'obligation', group: 'Waiting', task: 'Review the patch',
      owner: { paneId: 'daniel', sessionId: '', title: 'Daniel' }, lead: { paneId: 'lena' }, runId: 'pruned', at: NOW - 60_000,
    })]
    const { rows: out } = taskRows({ rows, runs: [], agents: [agent('lena'), agent('daniel')], now: NOW })
    expect(out.map(r => r.id)).toEqual(['obligation:o1'])
    expect(out[0].hostPaneId).toBe('lena')
    expect(out[0].assignees).toEqual(['daniel'])
  })

  it('rule 2 — an obligation whose run IS present folds into that run row instead', () => {
    const rows = [
      item({ id: `node:${JSON.stringify(['root', 'a'])}`, source: 'graph', group: 'Working', owner: { paneId: 'w1', sessionId: '', title: 'W1' }, runId: 'root' }),
      item({ id: 'obligation:o1', source: 'obligation', group: 'In review', owner: { paneId: 'daniel', sessionId: '', title: 'D' }, lead: { paneId: 'lena' }, runId: 'root' }),
    ]
    const { rows: out } = taskRows({ rows, runs: [run('root')], agents: [agent('lead'), agent('w1'), agent('daniel')], now: NOW })
    expect(out).toHaveLength(1)
    expect(out[0].workRowIds).toContain('obligation:o1')
  })

  it("an obligation's own wake receipt is not a second row (delivery ↔ receipt merge)", () => {
    const rows = [
      item({ id: 'obligation:o1', source: 'obligation', group: 'Waiting', owner: { paneId: 'daniel', sessionId: '', title: 'D' }, lead: { paneId: 'lena' }, receipt: 'rc9' }),
      item({ id: 'delivery:rc9', source: 'delivery', group: 'Waiting', receiptId: 'rc9', owner: { paneId: 'daniel', sessionId: '', title: 'D' }, sender: { paneId: 'lena', sessionId: '', title: 'V' } }),
    ]
    const { rows: out, index } = taskRows({ rows, runs: [], agents: [agent('lena'), agent('daniel')], now: NOW })
    expect(out).toHaveLength(1)
    expect(index.get('delivery:rc9')).toBe('obligation:o1')
  })

  it('rule 3 — a plain delegation is a row hosted on its SENDER', () => {
    const rows = [item({ id: 'delivery:r1', source: 'delivery', group: 'Working', receiptId: 'r1', task: 'Build the thing', owner: { paneId: 'w2', sessionId: '', title: 'W2' }, sender: { paneId: 'lead', sessionId: '', title: 'Lead' } })]
    const { rows: out } = taskRows({ rows, runs: [], agents: [agent('lead'), agent('w2')], now: NOW })
    expect(out[0]).toMatchObject({ id: 'delivery:r1', hostPaneId: 'lead', assignees: ['w2'] })
  })

  it('rule 4 — a question from an assignee joins that assignee\'s row rather than creating one', () => {
    const rows = [
      item({ id: 'delivery:r1', source: 'delivery', group: 'Working', receiptId: 'r1', owner: { paneId: 'w2', sessionId: '', title: 'W2' }, sender: { paneId: 'lead', sessionId: '', title: 'Lead' } }),
      item({ id: 'prompt:p1', source: 'prompt', group: 'Needs you', task: 'Approve the risky bit', owner: { paneId: 'w2', sessionId: '', title: 'W2' } }),
    ]
    const { rows: out } = taskRows({ rows, runs: [], agents: [agent('lead'), agent('w2')], now: NOW })
    expect(out).toHaveLength(1)
    expect(out[0].workRowIds).toContain('prompt:p1')
    // The row takes the most urgent member's state; the title is unchanged by the merge.
    expect(out[0].state).toBe('Needs you')
    expect(out[0].title).not.toBe('Approve the risky bit')
  })
})

describe('taskRows: lanes (rule 5, added 21 Sep — the spec predates them)', () => {
  const laneItem = () => item({ id: 'lane:tasks-in-lead', source: 'lane', group: 'Working', task: 'Tasks inside the lead card', laneId: 'tasks-in-lead', owner: { paneId: 'ravi', sessionId: '', title: 'Ravi H.' }, projectId: 'hw' })

  it('a lane is one row, hosted on the lead that opened it', () => {
    const { rows: out } = taskRows({ rows: [laneItem()], runs: [], lanes: [lane()], agents: [agent('lena'), agent('ravi')], now: NOW })
    expect(out[0]).toMatchObject({ id: 'lane:tasks-in-lead', title: 'Tasks inside the lead card', hostPaneId: 'lena', assignees: ['ravi'] })
  })

  it('the brief the lead sent its owner is absorbed — one job, one row (pin 4)', () => {
    const brief = receipt({ id: 'rb', target: { paneId: 'ravi', sessionId: '', title: 'Ravi' }, at: NOW - 1_800_000, text: 'You own lane tasks-in-lead. Build it.' })
    const rows = [laneItem(), item({ id: 'delivery:rb', source: 'delivery', group: 'Working', receiptId: 'rb', owner: { paneId: 'ravi', sessionId: '', title: 'Ravi' }, sender: { paneId: 'lena', sessionId: '', title: 'Lena' } })]
    const { rows: out } = taskRows({ rows, runs: [], lanes: [lane()], receipts: [brief], agents: [agent('lena'), agent('ravi')], now: NOW })
    expect(out).toHaveLength(1)
    expect(out[0].workRowIds).toEqual(expect.arrayContaining(['lane:tasks-in-lead', 'delivery:rb']))
  })

  it('absorption is exact, not fuzzy: a delegation to someone else, or predating the lane, is its own row', () => {
    const l = lane()
    expect(laneAbsorbs(l, receipt({ text: 'unrelated', target: { paneId: 'someone-else', sessionId: '', title: 'X' }, at: NOW }))).toBe(false)
    expect(laneAbsorbs(l, receipt({ text: 'unrelated', target: { paneId: 'ravi', sessionId: '', title: 'R' }, at: l.createdAt - 1 }))).toBe(false)
    expect(laneAbsorbs(l, receipt({ text: 'unrelated', target: { paneId: 'ravi', sessionId: '', title: 'R' }, at: l.createdAt }))).toBe(true)
    expect(laneAbsorbs({ ...l, state: 'shipped' }, receipt({ target: { paneId: 'ravi', sessionId: '', title: 'R' }, at: NOW }))).toBe(false)
  })
})

describe('taskRows: hosts, unassigned and coverage (SPEC §2.2, §8)', () => {
  const orphan = (over: Partial<WorkRow> = {}) =>
    item({ id: 'delivery:x', source: 'delivery', group: 'Working', receiptId: 'x', owner: { paneId: 'w9', sessionId: '', title: 'W9' }, sender: { paneId: 'ghost', sessionId: '', title: 'Ghost' }, ...over })

  it('names all three unassigned reasons', () => {
    const noLead = taskRows({ rows: [orphan({ sender: undefined })], runs: [], agents: [agent('w9')], now: NOW }).rows[0]
    expect(noLead).toMatchObject({ hostPaneId: undefined, reason: 'no lead' })

    const hostGone = taskRows({ rows: [orphan()], runs: [], agents: [agent('w9')], now: NOW }).rows[0]
    expect(hostGone.reason).toBe('no lead')

    const noAssignee = taskRows({ rows: [orphan({ owner: undefined })], runs: [], agents: [agent('ghost')], now: NOW }).rows[0]
    expect(noAssignee.reason).toBe('no assignee')

    const ownerGone = taskRows({ rows: [orphan()], runs: [], agents: [agent('ghost')], now: NOW }).rows[0]
    expect(ownerGone.reason).toBe('owner gone')
  })

  it('a pending (skeleton) pane is not a live host', () => {
    const out = taskRows({ rows: [orphan()], runs: [], agents: [agent('ghost', { pending: true }), agent('w9')], now: NOW }).rows[0]
    expect(out.reason).toBe('no lead')
  })

  it('every Work item maps to AT MOST one Home row, and every Home row has at least one member', () => {
    const rows = [
      item({ id: `node:${JSON.stringify(['root', 'a'])}`, source: 'graph', group: 'Working', owner: { paneId: 'w1', sessionId: '', title: 'W1' }, runId: 'root' }),
      item({ id: 'obligation:o1', source: 'obligation', group: 'In review', owner: { paneId: 'daniel', sessionId: '', title: 'D' }, lead: { paneId: 'lena' }, runId: 'root', receipt: 'rc' }),
      item({ id: 'delivery:rc', source: 'delivery', group: 'Waiting', receiptId: 'rc', owner: { paneId: 'daniel', sessionId: '', title: 'D' }, sender: { paneId: 'lena', sessionId: '', title: 'V' } }),
      item({ id: 'lane:tasks-in-lead', source: 'lane', group: 'Working', laneId: 'tasks-in-lead', owner: { paneId: 'ravi', sessionId: '', title: 'R' } }),
      item({ id: 'prompt:p1', source: 'prompt', group: 'Needs you', owner: { paneId: 'w1', sessionId: '', title: 'W1' } }),
      item({ id: 'inbox:s-w1', source: 'inbox', group: 'Needs you', owner: { paneId: 'w1', sessionId: '', title: 'W1' } }),
    ]
    const { rows: out, index } = taskRows({ rows, runs: [run('root')], lanes: [lane()], agents: ['lead', 'w1', 'daniel', 'lena', 'ravi'].map(p => agent(p)), now: NOW })
    const seen = new Map<string, number>()
    for (const r of out) { expect(r.workRowIds.length).toBeGreaterThan(0); for (const id of r.workRowIds) seen.set(id, (seen.get(id) ?? 0) + 1) }
    expect([...seen.values()].every(n => n === 1)).toBe(true)
    expect(index.size).toBe(seen.size)
    // Nothing invented and nothing silently dropped.
    expect([...seen.keys()].sort()).toEqual(rows.map(r => r.id).sort())
  })
})

describe('taskRows: state, direction, age and order (SPEC §2.3, §2.4)', () => {
  const two = (a: WorkRow['group'], b: WorkRow['group']) => [
    item({ id: `node:${JSON.stringify(['root', 'a'])}`, source: 'graph', group: a, owner: { paneId: 'w1', sessionId: '', title: 'W1' }, runId: 'root', at: NOW - 600_000 }),
    item({ id: `node:${JSON.stringify(['root', 'b'])}`, source: 'graph', group: b, owner: { paneId: 'w2', sessionId: '', title: 'W2' }, runId: 'root', at: NOW - 60_000 }),
  ]
  const build = (rows: WorkRow[]) => taskRows({ rows, runs: [run('root')], agents: ['lead', 'w1', 'w2'].map(p => agent(p)), now: NOW }).rows[0]

  it('a row takes its MOST URGENT member; it is done only when every member is', () => {
    expect(build(two('Working', 'Needs you')).state).toBe('Needs you')
    expect(build(two('Waiting', 'Working')).state).toBe('Working')
    expect(build(two('Done today', 'Waiting')).state).toBe('Waiting')
    expect(build(two('Done today', 'Done today')).state).toBe('Done today')
  })

  it('direction: you wait on them while it runs, it comes back when it needs you or is done', () => {
    expect(build(two('Working', 'Working')).direction).toBe('out')
    expect(build(two('In review', 'Waiting')).direction).toBe('out')
    expect(build(two('Needs you', 'Working')).direction).toBe('in')
    expect(build(two('Done today', 'Done today')).direction).toBe('in')
  })

  it('age is the OLDEST open member, and the NEWEST close once done', () => {
    expect(build(two('Working', 'Working')).at).toBe(NOW - 600_000)
    expect(build(two('Done today', 'Done today')).at).toBe(NOW - 60_000)
    // A done member does not drag an open row's age backwards.
    expect(build(two('Done today', 'Working')).at).toBe(NOW - 60_000)
  })

  it('sorts by state rank then the SHARED order key — never by age, so a poll cannot reshuffle', () => {
    const rows = [
      item({ id: 'delivery:old', source: 'delivery', group: 'Working', receiptId: 'old', owner: { paneId: 'w1', sessionId: '', title: 'W1' }, sender: { paneId: 'lead', sessionId: '', title: 'L' }, at: NOW - 10 }),
      item({ id: 'delivery:new', source: 'delivery', group: 'Working', receiptId: 'new', owner: { paneId: 'w2', sessionId: '', title: 'W2' }, sender: { paneId: 'lead', sessionId: '', title: 'L' }, at: NOW - 9_000_000 }),
      item({ id: 'delivery:urgent', source: 'delivery', group: 'Needs you', receiptId: 'urgent', owner: { paneId: 'w3', sessionId: '', title: 'W3' }, sender: { paneId: 'lead', sessionId: '', title: 'L' }, at: NOW }),
    ]
    const agents = ['lead', 'w1', 'w2', 'w3'].map(p => agent(p))
    const order = new Map<string, number>([['delivery:old', 0], ['delivery:new', 1], ['delivery:urgent', 2]])
    const first = taskRows({ rows, runs: [], agents, order, now: NOW }).rows.map(r => r.id)
    expect(first).toEqual(['delivery:urgent', 'delivery:old', 'delivery:new'])
    // Ten identical polls, with the ages moving, give the identical order.
    for (let i = 1; i <= 10; i++)
      expect(taskRows({ rows, runs: [], agents, order, now: NOW + i * 60_000 }).rows.map(r => r.id)).toEqual(first)
  })

  it('state rank is the Work rail\'s own group order, so the two cannot drift', () => {
    expect(taskStateRank('Needs you')).toBeLessThan(taskStateRank('Working'))
    expect(taskStateRank('Working')).toBeLessThan(taskStateRank('In review'))
    expect(taskStateRank('In review')).toBeLessThan(taskStateRank('Waiting'))
    expect(taskStateRank('Waiting')).toBeLessThan(taskStateRank('Done today'))
  })
})

describe('the collapsed summary and helpers (SPEC §3.1, §2.4)', () => {
  const rows = [
    item({ id: 'delivery:a', source: 'delivery', group: 'Needs you', receiptId: 'a', owner: { paneId: 'w1', sessionId: '', title: 'Ada Byron' }, sender: { paneId: 'lead', sessionId: '', title: 'L' } }),
    item({ id: 'delivery:b', source: 'delivery', group: 'Working', receiptId: 'b', owner: { paneId: 'w2', sessionId: '', title: 'Bo Li' }, sender: { paneId: 'lead', sessionId: '', title: 'L' } }),
    item({ id: 'delivery:c', source: 'delivery', group: 'Working', receiptId: 'c', owner: { paneId: 'w3', sessionId: '', title: 'Cy Fox' }, sender: { paneId: 'lead', sessionId: '', title: 'L' } }),
    item({ id: 'delivery:d', source: 'delivery', group: 'Done today', receiptId: 'd', owner: { paneId: 'w2', sessionId: '', title: 'Bo Li' }, sender: { paneId: 'lead', sessionId: '', title: 'L' } }),
  ]
  const agents = ['lead', 'w1', 'w2', 'w3'].map(p => agent(p, { displayName: { w1: 'Ada Byron', w2: 'Bo Li', w3: 'Cy Fox' }[p] }))
  const built = taskRows({ rows, runs: [], agents, now: NOW }).rows

  it('"Waiting on N" counts distinct assignees of OPEN OUTGOING rows only', () => {
    const s = taskSummary(built)
    expect(s).toMatchObject({ count: 4, needsYou: 1, waitingOn: 2, state: 'Needs you' })
  })

  it('hosted and unassigned rows partition the list', () => {
    expect(hostedTaskRows(built, 'lead')).toHaveLength(4)
    expect(hostedTaskRows(built, 'nobody')).toHaveLength(0)
    expect(unassignedTaskRows(built, null)).toHaveLength(0)
  })

  it('monograms are initials, capped, with the remainder counted', () => {
    expect(monograms(['w1', 'w2', 'w3'], agents, 3)).toEqual({ initials: ['AB', 'BL', 'CF'], extra: 0 })
    expect(monograms(['w1', 'w2', 'w3'], agents, 1)).toEqual({ initials: ['AB'], extra: 2 })
  })

  it('age reads <1m · 4m · 3h · 2d, and an unknown age is empty', () => {
    expect(taskAge(NOW - 10_000, NOW)).toBe('<1m')
    expect(taskAge(NOW - 4 * 60_000, NOW)).toBe('4m')
    expect(taskAge(NOW - 3 * 3_600_000, NOW)).toBe('3h')
    expect(taskAge(NOW - 2 * 86_400_000, NOW)).toBe('2d')
    expect(taskAge(undefined, NOW)).toBe('')
  })
})

describe('the row budget: how MANY rows, never how tall (the card-class reconciliation)', () => {
  it('collapses to the header, then to nothing, as the room runs out', () => {
    expect(taskCapacity(0, 3)).toMatchObject({ mode: 'none', shown: 0, hidden: 3 })
    expect(taskCapacity(TASK_ROW_PX.head, 3)).toMatchObject({ mode: 'count', shown: 0, hidden: 3 })
    expect(taskCapacity(TASK_ROW_PX.head + TASK_ROW_PX.row, 1)).toMatchObject({ mode: 'rows', shown: 1, hidden: 0 })
  })

  it('no rows at all means no section, whatever the room', () => {
    expect(taskCapacity(500, 0)).toMatchObject({ mode: 'none', shown: 0, hidden: 0 })
  })

  it('keeps room for "+N more" rather than hiding the remainder silently', () => {
    // Room for exactly two rows, but three exist: the second row gives way to the "+N more" that names the rest.
    const room = TASK_ROW_PX.head + TASK_ROW_PX.row * 2
    const fit = taskCapacity(room, 3)
    expect(fit.shown + fit.hidden).toBe(3)
    expect(fit.shown).toBe(1)
    expect(room - TASK_ROW_PX.head - fit.shown * TASK_ROW_PX.row).toBeGreaterThanOrEqual(TASK_ROW_PX.more)
  })

  it('never draws more than the cap, however big the card is made', () => {
    expect(taskCapacity(10_000, 40).shown).toBe(MAX_TASK_ROWS)
    expect(taskCapacity(10_000, 40).hidden).toBe(40 - MAX_TASK_ROWS)
  })

  it('is monotonic in the room available — more room never shows fewer rows', () => {
    let previous = 0
    for (let px = 0; px < 400; px += 1) {
      const { shown } = taskCapacity(px, 20)
      expect(shown).toBeGreaterThanOrEqual(previous)
      previous = shown
    }
  })
})

describe('row ports: slice B\'s contract (SPEC §3.4)', () => {
  const card = { top: 100, height: 200 }

  it('gives every drawn row a CENTRE inside the card, with the header above them', () => {
    const ports = taskRowPorts(card, { mode: 'rows', rowIds: ['lane:a', 'lane:b'], more: true })
    expect(ports.map(p => p.rowId)).toEqual([TASKS_HEAD_ROW, 'lane:a', 'lane:b', TASKS_MORE_ROW])
    for (const p of ports) {
      expect(p.centre).toBeGreaterThan(card.top)
      expect(p.centre).toBeLessThan(card.top + card.height)
    }
    // Ordered top to bottom, and each centre is the middle of its own row, not its top.
    const [head, a, b, more] = ports
    expect(head.centre).toBeLessThan(a.centre)
    expect(b.centre - a.centre).toBeCloseTo(TASK_ROW_PX.row, 6)
    expect(more.centre).toBeGreaterThan(b.centre)
    expect(b.centre + TASK_ROW_PX.row / 2).toBeCloseTo(card.top + card.height - TASK_ROW_PX.more, 6)
  })

  it('a collapsed section offers the header only; a hidden section offers nothing', () => {
    expect(taskRowPorts(card, { mode: 'count', rowIds: [], more: false }).map(p => p.rowId)).toEqual([TASKS_HEAD_ROW])
    expect(taskRowPorts(card, { mode: 'none', rowIds: [], more: false })).toEqual([])
  })

  it('converts the screen row pitch into world units', () => {
    const near = taskRowPorts(card, { mode: 'rows', rowIds: ['a', 'b'], more: false }, 1)
    const far = taskRowPorts(card, { mode: 'rows', rowIds: ['a', 'b'], more: false }, 2)
    expect(far[2].centre - far[1].centre).toBeCloseTo((near[2].centre - near[1].centre) / 2, 6)
  })

  it('a circuit to a row that is not drawn falls back to "+N more", then to the header', () => {
    const withMore = taskRowPorts(card, { mode: 'rows', rowIds: ['a'], more: true })
    expect(portFor(withMore, 'hidden')?.rowId).toBe(TASKS_MORE_ROW)
    const noMore = taskRowPorts(card, { mode: 'rows', rowIds: ['a'], more: false })
    expect(portFor(noMore, 'hidden')?.rowId).toBe(TASKS_HEAD_ROW)
    expect(portFor(taskRowPorts(card, { mode: 'none', rowIds: [], more: false }), 'a')).toBeUndefined()
    expect(portFor(withMore, 'a')?.rowId).toBe('a')
  })
})

describe('subjectOf: the per-agent version of the same ledger (DESIGN-card-sizing, 21 Sep)', () => {
  it('471: role notes alone may use title fallback; roles are not tasks', () => {
    const input = (title: string) => ({ rows: [], items: [], agents: [agent('w1', { title })] })
    expect(subjectOf('w1', input('Mila C. — Codex reviewer: 448 study'))).toMatchObject({ text: '448 study', source: 'title' })
    expect(subjectOf('w1', input('Ravi B. — Agent'))).toBeUndefined()
    expect(subjectOf('w1', input('Ana C. — Consultant'))).toBeUndefined()
  })
  const items = (...rows: WorkRow[]) => rows
  const base = { agents: [agent('w1', { title: '142 · Restart-resume' })], rows: [] }

  it('a. an open assignment wins, and its title is the subject', () => {
    const s = subjectOf('w1', { ...base, items: items(
      item({ id: 'lane:pcb', source: 'lane', group: 'Working', task: 'pcb-routing', owner: { paneId: 'w1', sessionId: '', title: 'W1' }, at: NOW }),
      item({ id: 'delivery:d', source: 'delivery', group: 'Working', task: 'something older', owner: { paneId: 'w1', sessionId: '', title: 'W1' }, at: NOW - 1 }),
    ) })
    expect(s).toMatchObject({ text: 'pcb-routing', source: 'assignment' })
  })

  it('b. with no assignment, the NEWEST delegation', () => {
    const s = subjectOf('w1', { ...base, items: items(
      item({ id: 'delivery:old', source: 'delivery', group: 'Working', task: 'the old brief', owner: { paneId: 'w1', sessionId: '', title: 'W1' }, at: NOW - 10_000 }),
      item({ id: 'delivery:new', source: 'delivery', group: 'Working', task: 'the new brief', owner: { paneId: 'w1', sessionId: '', title: 'W1' }, at: NOW }),
    ) })
    expect(s).toMatchObject({ text: 'the new brief', source: 'delegation' })
  })

  it('c. THE FOUNDER\'S CASE: a pane with a stale tab title and a closed assignment shows NO subject', () => {
    // The pane is titled "142 · Restart-resume"; it was briefed on 173 pcb-routing and has since finished.
    const s = subjectOf('w1', { ...base, items: items(
      item({ id: 'lane:pcb', source: 'lane', group: 'Done today', task: 'pcb-routing', owner: { paneId: 'w1', sessionId: '', title: 'W1' }, at: NOW - 86_400_000 }),
    ) })
    expect(s).toBeUndefined()
  })

  it('c. a pane with nothing recorded at all may use a title a brief plainly set', () => {
    expect(subjectOf('w1', { ...base, items: [] })).toMatchObject({ text: '142 · Restart-resume', source: 'title' })
  })

  it('c. but never a title the pane acquired on its own', () => {
    for (const title of ['zsh', 'Agent 1a2b3c4d', '[Action required]', 'Claude', '', 'x'])
      expect(subjectOf('w1', { rows: [], items: [], agents: [agent('w1', { title })] })).toBeUndefined()
  })

  it('d. an unknown pane, or one with a done delegation, says nothing rather than guessing', () => {
    expect(subjectOf(undefined, { ...base, items: [] })).toBeUndefined()
    expect(subjectOf('w1', { ...base, items: items(
      item({ id: 'delivery:d', source: 'delivery', group: 'Done today', task: 'finished', owner: { paneId: 'w1', sessionId: '', title: 'W1' }, at: NOW }),
    ) })).toBeUndefined()
  })

  it('reads one agent\'s OWN item, not the row its lead hosts', () => {
    const own = item({ id: 'delivery:d', source: 'delivery', group: 'Working', task: 'the worker\'s job', owner: { paneId: 'w1', sessionId: '', title: 'W1' }, sender: { paneId: 'lead', sessionId: '', title: 'L' }, at: NOW })
    expect(subjectOf('lead', { rows: [], items: [own], agents: [agent('lead', { title: 'Lead' })] })).toMatchObject({ source: 'title' })
    expect(subjectOf('w1', { rows: [], items: [own], agents: [agent('w1')] })?.text).toBe('the worker\'s job')
  })
})

describe('the widened obligation projection reaches Home (SPEC §2.1, §8)', () => {
  it('workRows carries lead, parentRunId/NodeId, at and receipt onto the obligation item', () => {
    const obligation: WorkObligation = {
      assignmentId: 'a', obligationId: 'o', state: 'active', owner: { paneId: 'daniel' }, nextActor: { paneId: 'daniel' },
      label: 'Review the patch', kind: 'review', attempt: 'a1', awaited: 'review_result', deliveryState: 'sent',
      lead: { paneId: 'lena' }, parentRunId: 'root', parentNodeId: 'build', at: NOW - 60_000, receipt: 'rc9',
    }
    const { rows } = workRows({ runs: [], agents: [agent('daniel'), agent('lena')], receipts: [], obligations: [obligation], now: NOW })
    const row = rows.find(r => r.source === 'obligation')!
    expect(row).toMatchObject({ runId: 'root', nodeId: 'build', at: NOW - 60_000, lead: { paneId: 'lena' }, receipt: 'rc9' })
  })
})

/** The guarantee Kip G. asked for on 21 Sep: he places on `centre` and treats every returned port as drawable. */
describe('every port returned is drawable (slice B\'s guarantee)', () => {
  it('no port has a zero or negative height, at any mode, row count or zoom', () => {
    for (const mode of ['rows', 'count', 'chip', 'none'] as const)
      for (const count of [0, 1, 3, 8])
        for (const more of [false, true])
          for (const spw of [0.1, 1, 2.2, 10]) {
            const ports = taskRowPorts({ top: 0, height: 400 }, { mode, rowIds: Array.from({ length: mode === 'rows' ? count : 0 }, (_, i) => `r${i}`), more: mode === 'rows' && more }, spw)
            for (const p of ports) {
              expect(p.height, `${mode}/${count}/${more}/${spw} ${p.rowId}`).toBeGreaterThan(0)
              expect(Number.isFinite(p.centre)).toBe(true)
            }
            // A port is only ever offered for something actually drawn.
            expect(ports.filter(p => p.rowId.startsWith('r'))).toHaveLength(mode === 'rows' ? count : 0)
          }
  })

  it('the chip keeps the header port, so a circuit survives zooming out to it', () => {
    const chip = taskRowPorts({ top: 0, height: 100 }, { mode: 'chip', rowIds: [], more: false })
    expect(chip.map(p => p.rowId)).toEqual([TASKS_HEAD_ROW])
    expect(portFor(chip, 'lane:anything')?.rowId).toBe(TASKS_HEAD_ROW)
    // …and disappears only with the section itself.
    expect(portFor(taskRowPorts({ top: 0, height: 100 }, { mode: 'none', rowIds: [], more: false }), 'lane:anything')).toBeUndefined()
  })

  it('reversing the row order moves no port off its own row (Kip G.\'s stable-id test, from this side)', () => {
    const box = { top: 0, height: 300 }
    const forward = taskRowPorts(box, { mode: 'rows', rowIds: ['lane:a', 'lane:b', 'lane:c'], more: false })
    const reversed = taskRowPorts(box, { mode: 'rows', rowIds: ['lane:c', 'lane:b', 'lane:a'], more: false })
    for (const id of ['lane:a', 'lane:b', 'lane:c']) expect(portFor(reversed, id)?.rowId).toBe(id)
    // The set of centres is the same; only which id sits at which centre changed. Ids are never positional.
    expect(reversed.map(p => p.centre).sort()).toEqual(forward.map(p => p.centre).sort())
  })
})

describe('191 monogram initials skip non-letter prefixes', () => {
  // Measured on 190 (live-1215 + 182 lanes): the lead's Tasks summary drew "⠸H" — the owner's title starts with a
  // braille progress glyph, and the monogram took it as the first initial.
  it('builds initials from letter/number words only', () => {
    const a = [{ paneId: 'p1', title: '⠸ Hormesis builds', projectName: 'X' }, { paneId: 'p2', title: '✳ · Lena Stone', projectName: 'X' }] as any
    const { initials } = monograms(['p1', 'p2'], a, 3)
    for (const i of initials) expect(i).toMatch(/^[\p{L}\p{N}]{1,2}$/u)
  })
})
