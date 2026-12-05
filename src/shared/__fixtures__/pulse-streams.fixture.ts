/**
 * Hand-authored fixture for `pulse-streams.ts` (694 lane 2, BRIEF-2-r2). Every pane, id, revision and date here is
 * invented from a fixed vocabulary (`pane-<role>-<n>`, `T-N000nn`, `rc-nn`, `auto/lane-nn`, repeated-hex revisions,
 * a day in March 2031). Nothing is taken from a real reading. Each case the brief names is labelled `case:` below,
 * and `FIXTURE_LABELS` says what the builder must make of every task, written before the builder existed.
 */
import type { ThreadRecord } from '../pulse'
import type { AskFact, HeavyFact, LaneFact, PaneFact, ReplyFact, StreamFacts, TaskFact } from '../pulse-streams'

export const FIXTURE_NOW = Date.UTC(2031, 2, 12, 12, 0, 0)
const M = 60_000
const H = 60 * M
const D = 24 * H
const at = (msAgo: number) => FIXTURE_NOW - msAgo

const NORTH = 'proj-north'
const SOUTH = 'proj-south'
const n = (paneId: string) => ({ paneId, project: NORTH })
const s = (paneId: string) => ({ paneId, project: SOUTH })

type T = Omit<TaskFact, 'receiptId' | 'status'> & Partial<Pick<TaskFact, 'receiptId' | 'status'>>
const task = (t: T): TaskFact => ({ receiptId: `rc-${t.taskId.slice(-2)}`, status: 'delivered', deliveredAt: t.at, ...t })

export const FIXTURE_TASKS: TaskFact[] = [
  // case: same lead and same pane with two unrelated jobs (must separate): T-N00001 and T-N00002.
  task({ taskId: 'T-N00001', kind: 'delegation', at: at(26 * H), source: n('pane-lead-a'), target: n('pane-build-1'), closed: { at: at(22 * H), by: 'delivered', answer: 'delivered', revisions: ['a1a1a1a1a1'] } }),
  task({ taskId: 'T-N00002', kind: 'delegation', at: at(20 * H), source: n('pane-lead-a'), target: n('pane-build-1'), closed: { at: at(14 * H), by: 'delivered', answer: 'delivered', revisions: ['b2b2b2b2b2'] } }),
  // case: a fix round with `about` (joins the second job) …
  task({ taskId: 'T-N00003', kind: 'delegation', at: at(10 * H), source: n('pane-lead-a'), target: n('pane-build-1'), about: 'T-N00002' }),
  // … its twin without `about` (provisional root, exactly two candidates) …
  task({ taskId: 'T-N00004', kind: 'delegation', at: at(9 * H), source: n('pane-lead-a'), target: n('pane-build-1') }),
  // … and the same brief with about: 'new' (a plain root).
  task({ taskId: 'T-N00005', kind: 'delegation', at: at(8 * H), source: n('pane-lead-a'), target: n('pane-build-1'), about: 'new' }),
  // case: a reviewer shared by two builders' work; each review names the revision its job delivered.
  task({ taskId: 'T-N00006', kind: 'review', at: at(21 * H), source: n('pane-lead-a'), target: n('pane-review-1'), refs: { revisions: ['a1a1a1a1a1'] }, closed: { at: at(19 * H), by: 'delivered', answer: 'verdict', verdict: 'pass' } }),
  task({ taskId: 'T-N00007', kind: 'review', at: at(13 * H), source: n('pane-lead-a'), target: n('pane-review-1'), refs: { revisions: ['b2b2b2b2b2'] }, closed: { at: at(12 * H), by: 'delivered', answer: 'verdict', failed: true, verdict: 'fail' } }),
  // case: work without code, finished by a reply only (no closing line); a follow-up joins through the reply chain.
  task({ taskId: 'T-N00008', kind: 'delegation', at: at(18 * H), source: n('pane-lead-b'), target: n('pane-read-1') }),
  task({ taskId: 'T-N00009', kind: 'delegation', at: at(6 * H), source: n('pane-lead-b'), target: n('pane-read-1'), replyTo: 'rp-01' }),
  // case: a retry (one task, two receipts: the first never arrived).
  task({ taskId: 'T-N00010', receiptId: 'rc-10a', status: 'failed', deliveredAt: null, kind: 'delegation', at: at(16 * H), source: n('pane-lead-a'), target: n('pane-build-2') }),
  task({ taskId: 'T-N00010', receiptId: 'rc-10b', kind: 'delegation', at: at(16 * H - 10 * M), source: n('pane-lead-a'), target: n('pane-build-2'), closed: { at: at(11 * H), by: 'delivered', answer: 'delivered', revisions: ['c3c3c3c3c3'] } }),
  // case: a duplicate revision (delivered in two jobs) and a weak one (7 characters): neither is evidence.
  task({ taskId: 'T-N00011', kind: 'delegation', at: at(17 * H), source: n('pane-lead-b'), target: n('pane-build-3'), closed: { at: at(12 * H), by: 'delivered', answer: 'delivered', revisions: ['c3c3c3c3c3'] } }),
  task({ taskId: 'T-N00012', kind: 'review', at: at(10 * H), source: n('pane-lead-a'), target: n('pane-review-2'), refs: { revisions: ['c3c3c3c3c3'] } }),
  task({ taskId: 'T-N00013', kind: 'review', at: at(9 * H), source: n('pane-lead-a'), target: n('pane-review-2'), refs: { revisions: ['a1a1a1a'] } }),
  // case: an owner hand-off (the same work moves to another pane, linked by `about`).
  task({ taskId: 'T-N00014', kind: 'delegation', at: at(5 * H), source: n('pane-lead-b'), target: n('pane-build-4'), about: 'T-N00011' }),
  // case: a cross-project delegation (the stream belongs to the target's project).
  task({ taskId: 'T-N00015', kind: 'delegation', at: at(7 * H), source: n('pane-lead-a'), target: s('pane-south-1') }),
  // case: a missing parent (`about` names a task nobody can see): a placeholder root keyed by that id.
  task({ taskId: 'T-N00016', kind: 'delegation', at: at(4 * H), source: n('pane-lead-a'), target: n('pane-build-5'), about: 'T-N09999' }),
  // case: a lane-only item, and a review that names its lane (not yet started: its reviewer is idle).
  task({ taskId: 'T-N00017', kind: 'review', at: at(2 * H + 30 * M), source: n('pane-lead-a'), target: n('pane-review-2'), refs: { lanes: ['auto/lane-07'] } }),
  // case: an open root older than the window.
  task({ taskId: 'T-N00018', kind: 'delegation', at: at(9 * D), source: n('pane-lead-a'), target: n('pane-build-7') }),
  // case: a pending brief (never arrived) and a pane-closed task (not a delivery).
  task({ taskId: 'T-N00019', status: 'pending', deliveredAt: null, kind: 'delegation', at: at(40 * M), source: n('pane-lead-b'), target: n('pane-build-5') }),
  task({ taskId: 'T-N00020', kind: 'delegation', at: at(12 * H), source: n('pane-lead-a'), target: n('pane-build-8'), closed: { at: at(6 * H), by: 'pane-closed' } }),
  // case: a release brief to an integrator that names two streams: it references them and joins neither.
  task({ taskId: 'T-N00021', kind: 'delegation', at: at(2 * H), source: n('pane-lead-b'), target: n('pane-integ-1'), refs: { revisions: ['a1a1a1a1a1'], lanes: ['auto/lane-07'] } }),
  // case: a stream owner's own helper task: linkless (unlinked under its sender), and one that names its task (joins).
  task({ taskId: 'T-N00022', kind: 'delegation', at: at(9 * H + 30 * M), source: n('pane-build-1'), target: n('pane-gate-1') }),
  task({ taskId: 'T-N00023', kind: 'delegation', at: at(14 * H), source: n('pane-build-2'), target: n('pane-gate-1'), refs: { tasks: ['T-N00010'] }, closed: { at: at(13 * H), by: 'delivered', answer: 'delivered' } }),
  // Cases added after the first replay of a real reading (25 Nov), labelled before the builder ran on them:
  // case: a shipped revision named later (it is now the base everyone builds on): not evidence.
  task({ taskId: 'T-N00024', kind: 'review', at: at(1 * H), source: n('pane-lead-b'), target: n('pane-review-1'), refs: { revisions: ['e5e5e5e5e5'] } }),
  // case: a delivery whose closing line names its lane: the lane-only stream folds into the task's; a review naming the lane joins it.
  task({ taskId: 'T-N00025', kind: 'delegation', at: at(6 * H - M), source: n('pane-lead-a'), target: n('pane-build-9'), closed: { at: at(3 * H), by: 'delivered', answer: 'delivered', revisions: ['f6f6f6f6f6'], lanes: ['auto/lane-08'] } }),
  task({ taskId: 'T-N00026', kind: 'review', at: at(2 * H), source: n('pane-lead-a'), target: n('pane-review-1'), refs: { lanes: ['auto/lane-08'] } }),
  // case: an integrator nobody flagged: its second brief names another stream's lane. The pane doubts; nothing joins.
  task({ taskId: 'T-N00028', kind: 'delegation', at: at(4 * H), source: n('pane-lead-b'), target: n('pane-rel-2') }),
  task({ taskId: 'T-N00029', kind: 'delegation', at: at(1 * H), source: n('pane-lead-b'), target: n('pane-rel-2'), refs: { lanes: ['auto/lane-07'] } }),
  // Cases added with the design owner's score 1 (25 Nov), labelled before the builder ran on them:
  // case: a second task names the missing parent T-N09999: both join one placeholder root.
  task({ taskId: 'T-N00030', kind: 'review', at: at(3 * H), source: n('pane-lead-a'), target: n('pane-review-2'), refs: { tasks: ['T-N09999'] } }),
  // case: a task that names an unlinked task follows it (one item, its leader's candidates).
  task({ taskId: 'T-N00031', kind: 'delegation', at: at(8 * H), source: n('pane-lead-b'), target: n('pane-read-2'), refs: { tasks: ['T-N00012'] } }),
  // case: a delegation closed by a VERDICT names the revision it judged; that is not a delivery, so a later review
  // naming the same revision still joins the one stream that delivered it.
  task({ taskId: 'T-N00032', kind: 'delegation', at: at(20 * H + 30 * M), source: n('pane-build-9'), target: n('pane-lead-b'), refs: { tasks: ['T-N09999'] }, closed: { at: at(19 * H + 30 * M), by: 'delivered', answer: 'verdict', verdict: 'pass', revisions: ['a1a1a1a1a1'] } }),
  task({ taskId: 'T-N00033', kind: 'review', at: at(18 * H), source: n('pane-lead-a'), target: n('pane-review-3'), refs: { revisions: ['a1a1a1a1a1'] } }),
  // Cases added with the design owner's score 2 (25 Nov), labelled before the builder ran on them:
  // case: a lone mention of a task out of view (the brief replaces it): no placeholder; a plain root that follows it.
  task({ taskId: 'T-N00034', kind: 'delegation', at: at(5 * H + 30 * M), source: n('pane-lead-a'), target: n('pane-build-10'), refs: { tasks: ['T-N08888'] } }),
  // case: a named task in view that ended NOT DELIVERED is followed, not joined …
  task({ taskId: 'T-N00035', kind: 'delegation', at: at(7 * H), source: n('pane-lead-b'), target: n('pane-build-11'), closed: { at: at(6 * H), by: 'delivered', answer: 'not-delivered', failed: true } }),
  task({ taskId: 'T-N00036', kind: 'delegation', at: at(5 * H), source: n('pane-lead-b'), target: n('pane-build-12'), refs: { tasks: ['T-N00035'] } }),
  // … and so is a withdrawn one. (A named task closed by a successful delivery still joins: T-N00023 on T-N00010.)
  task({ taskId: 'T-N00037', status: 'withdrawn', deliveredAt: null, kind: 'delegation', at: at(6 * H), source: n('pane-lead-a'), target: n('pane-build-13') }),
  task({ taskId: 'T-N00038', kind: 'delegation', at: at(4 * H + 30 * M), source: n('pane-lead-a'), target: n('pane-build-14'), refs: { tasks: ['T-N00037'] } }),
]

export const FIXTURE_REPLIES: ReplyFact[] = [{ receiptId: 'rp-01', replyTo: 'rc-08', at: at(15 * H), status: 'delivered' }]

const lane = (l: Partial<LaneFact> & Pick<LaneFact, 'id' | 'state' | 'createdAt' | 'updatedAt'>): LaneFact => ({
  project: NORTH, ownerPaneId: null, leadPaneId: null, reviewerPaneId: null, round: 1, stateSince: l.updatedAt, revision: null, merged: null, ...l,
})
export const FIXTURE_LANES: LaneFact[] = [
  lane({ id: 'auto/lane-07', ownerPaneId: 'pane-build-6', leadPaneId: 'pane-lead-b', state: 'passed', revision: 'd4d4d4d4d4', createdAt: at(30 * H), updatedAt: at(3 * H) }),
  // case (review R1 #3): deployment proof, the only way to Live; and a plain merge into the base, which is Release.
  lane({ id: 'auto/lane-03', ownerPaneId: 'pane-build-6', leadPaneId: 'pane-lead-b', state: 'shipped', revision: 'e5e5e5e5e5', released: { at: at(5 * D), release: 'rel-5', revision: 'e5e5e5e5e5' }, deployed: { at: at(5 * D), artifact: 'build-5' }, createdAt: at(8 * D), updatedAt: at(5 * D) }),
  lane({ id: 'auto/lane-05', ownerPaneId: 'pane-build-2', leadPaneId: 'pane-lead-a', state: 'shipped', revision: 'a5a5a5a5a5', merged: { at: at(20 * H), revision: 'b5b5b5b5b5' }, createdAt: at(30 * H), updatedAt: at(20 * H) }),
  lane({ id: 'auto/lane-04', ownerPaneId: 'pane-build-3', leadPaneId: 'pane-lead-a', state: 'dropped', createdAt: at(9 * D), updatedAt: at(6 * D) }),
  lane({ id: 'auto/lane-08', ownerPaneId: 'pane-build-9', leadPaneId: 'pane-lead-a', state: 'working', revision: 'f6f6f6f6f6', createdAt: at(6 * H), updatedAt: at(3 * H) }),
]

const pane = (p: Partial<PaneFact> & Pick<PaneFact, 'paneId'>): PaneFact => ({ project: NORTH, state: 'unknown', progressAt: null, ...p })
export const FIXTURE_PANES: PaneFact[] = [
  pane({ paneId: 'pane-lead-a', state: 'idle', progressAt: at(20 * M) }),
  pane({ paneId: 'pane-lead-b', state: 'idle', progressAt: at(30 * M) }),
  pane({ paneId: 'pane-build-1', state: 'working', progressAt: at(2 * M), turnStartedAt: at(30 * M) }),
  pane({ paneId: 'pane-build-7', state: 'working', progressAt: at(5 * M), turnStartedAt: at(40 * M) }),
  pane({ paneId: 'pane-build-8', state: 'gone', exists: false, progressAt: at(6 * H) }),
  pane({ paneId: 'pane-review-2', state: 'idle', progressAt: at(9 * H), turnStartedAt: at(9 * H) }),
  pane({ paneId: 'pane-integ-1', state: 'working', progressAt: at(3 * M), turnStartedAt: at(1 * H), integrator: true }),
  pane({ paneId: 'pane-south-1', project: SOUTH, state: 'idle', progressAt: at(1 * H) }),
]

export const FIXTURE_ASKS: AskFact[] = [
  // case: an unparented human ask (Needs you, no invented stream).
  { id: 'ask-01', project: NORTH, kind: 'card', paneId: 'pane-lead-a', at: at(2 * H), toHuman: true, resolvedAt: null },
  // a parented one: names its task.
  { id: 'ask-02', project: NORTH, kind: 'permission', paneId: 'pane-build-1', at: at(1 * H), toHuman: true, resolvedAt: null, taskId: 'T-N00005' },
  // resolved: counts nowhere.
  { id: 'ask-03', project: NORTH, kind: 'question', paneId: 'pane-read-1', at: at(10 * H), toHuman: false, toLead: true, resolvedAt: at(9 * H), taskId: 'T-N00008' },
]

export const FIXTURE_HEAVY: HeavyFact[] = [
  // case: an unbound heavy run (no task): listed as unbound, never attached by its pane.
  { id: 'heavy-01', project: NORTH, paneId: 'pane-build-1', kind: 'test', state: 'queued', position: 2, since: at(1 * H), taskId: null },
  { id: 'heavy-02', project: NORTH, paneId: 'pane-build-1', kind: 'test', state: 'granted', position: null, since: at(30 * M), taskId: 'T-N00003' },
]

const thread = (id: string, o: Partial<ThreadRecord> = {}): ThreadRecord => ({
  id, projectId: NORTH, title: `Thread ${id.slice(-2)}`, area: 'feature', state: 'working', next: '', blockedOn: '', note: '', eta: '', etaAt: null, links: [],
  owner: { paneId: 'pane-lead-a', name: 'Lead A' }, helpers: [], lanes: [], laneStates: {}, asks: [], expectEveryMs: null,
  createdAt: at(20 * D), saidAt: at(7 * D), saidBy: 'pane-lead-a', stateSince: at(7 * D), events: [], stall: null, seenAt: null, ownerState: null, parked: 0, ...o,
})
/** Today's path: the threads an agent wrote, all of them old. None is about the day's tasks. */
export const FIXTURE_THREADS: ThreadRecord[] = [
  thread('thread-01', { lanes: ['auto/lane-old-1'], etaAt: at(6 * D), stall: { kind: 'late', tone: 'amber', text: 'Late 6 d', since: at(6 * D) } }),
  thread('thread-02', { state: 'waiting-you', stateSince: at(9 * D) }),
]

export function fixtureFacts(project: string = NORTH): StreamFacts {
  return { project, tasks: FIXTURE_TASKS, replies: FIXTURE_REPLIES, lanes: FIXTURE_LANES, panes: FIXTURE_PANES, asks: FIXTURE_ASKS, heavy: FIXTURE_HEAVY, threads: FIXTURE_THREADS, messages: 12, trains: null, history: null }
}
export const FIXTURE_PROJECTS = { NORTH, SOUTH } as const
/** The day the brief counts: tasks sent in the 27 h before FIXTURE_NOW. */
export const FIXTURE_DAY_TASKS = [...new Set(FIXTURE_TASKS.filter((t) => t.at >= FIXTURE_NOW - 27 * H).map((t) => t.taskId))]

/**
 * What the builder must make of every task, written before it existed. `root`: a plain root. `provisional`: its own
 * card with these candidate roots. `join`: the root it joins and the rule. `unlinked`: why. `elsewhere`: another
 * project's board.
 */
export type Label =
  | { root: true; references?: string[]; follows?: string }
  | { provisional: string[] }
  | { join: string; rule: string }
  | { unlinked: string }
  | { follows: string }
  | { elsewhere: string }
export const FIXTURE_LABELS: Record<string, Label> = {
  'T-N00001': { root: true },
  'T-N00002': { provisional: ['T-N00001'] },
  'T-N00003': { join: 'T-N00002', rule: 'about' },
  'T-N00004': { provisional: ['T-N00001', 'T-N00002'] },
  'T-N00005': { root: true },
  'T-N00006': { join: 'T-N00001', rule: 'ref-revision' },
  'T-N00007': { join: 'T-N00002', rule: 'ref-revision' },
  'T-N00008': { root: true },
  'T-N00009': { join: 'T-N00008', rule: 'reply' },
  'T-N00010': { root: true },
  'T-N00011': { root: true },
  'T-N00012': { unlinked: 'several-streams' },
  'T-N00013': { unlinked: 'no-reference' },
  'T-N00014': { join: 'T-N00011', rule: 'about' },
  'T-N00015': { elsewhere: SOUTH },
  'T-N00016': { join: 'T-N09999', rule: 'about' },
  'T-N00017': { join: 'lane:auto/lane-07', rule: 'ref-lane' },
  'T-N00018': { root: true },
  'T-N00019': { root: true },
  'T-N00020': { root: true },
  'T-N00021': { root: true, references: ['T-N00001', 'lane:auto/lane-07'] },
  'T-N00022': { unlinked: 'no-reference' },
  'T-N00023': { join: 'T-N00010', rule: 'ref-task' },
  'T-N00024': { unlinked: 'no-reference' },
  'T-N00025': { root: true },
  'T-N00026': { join: 'T-N00025', rule: 'ref-lane' },
  'T-N00028': { root: true },
  'T-N00029': { unlinked: 'several-streams' },
  'T-N00030': { join: 'T-N09999', rule: 'ref-task' },
  'T-N00031': { follows: 'T-N00012' },
  'T-N00032': { join: 'T-N09999', rule: 'ref-task' },
  'T-N00033': { join: 'T-N00001', rule: 'ref-revision' },
  'T-N00034': { root: true, follows: 'T-N08888' },
  'T-N00035': { root: true },
  'T-N00036': { root: true, follows: 'T-N00035' },
  'T-N00037': { root: true },
  'T-N00038': { root: true, follows: 'T-N00037' },
}
/** Pairs that must never share a stream. */
export const FIXTURE_MUST_SEPARATE: Array<[string, string]> = [
  ['T-N00001', 'T-N00002'], ['T-N00001', 'T-N00004'], ['T-N00002', 'T-N00004'], ['T-N00004', 'T-N00005'], ['T-N00010', 'T-N00011'], ['T-N00021', 'T-N00001'], ['T-N00029', 'T-N00028'], ['T-N00024', 'T-N00021'],
]
