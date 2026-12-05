import { defaultLaneTier, laneEndWords } from '../../../shared/lanes'
import { isOpenLane, needsJudge } from './machine'
import { LANE_BOARD_KIND, type BoardDecision, type BoardGlyph, type BoardGroup, type BoardHeader, type BoardRow, type BoardTrainInput, type BoardTrainStage, type LaneRecord, type LaneState, type LaneWaitingOn, type StatusBoardData } from '../../../shared/lanes'
export { LANE_BOARD_KIND, isLaneBoard, type BoardDecision, type BoardRow, type BoardTrainInput, type LaneWaitingOn, type StatusBoardData } from '../../../shared/lanes'

/**
 * The lead's STATUS BOARD, generated from the lane store (BRIEF addendum,
 * founder 11:10: "some bulletin board from the lead as a card view so I know
 * current status without rereading terminal"). Pure: lanes in, the `status`
 * surface's `data` out. The harness publishes it on the lead's pane after
 * every lane transition; the lead never hand-edits rows, only `note`.
 */

export function waitingOn(r: LaneRecord): LaneWaitingOn {
  switch (r.state) {
    case 'assigned': case 'working': case 'failed': return 'owner'
    case 'delivered': return r.gate && !r.gateResult ? 'gate' : 'reviewer'
    case 'reviewing': return 'reviewer'
    case 'passed': return needsJudge(r) ? (r.judgeCardId ? 'human' : 'owner') : r.integrator ? 'integrator' : 'human'
    // 389 r3: an escalated lane whose ask its lead holds (the owner is archived or closed) does not wait on the human.
    case 'escalated': return r.ask?.heldBy ? null : 'human'
    default: return null
  }
}

/** Where a visible lane's founder gate stands. */
export function judgeState(r: LaneRecord): NonNullable<BoardRow['judge']> {
  if (!r.visible && r.tier !== 3) return 'none'
  if (r.judgeCardId) return 'open'
  if (!needsJudge(r)) return 'approved'
  return r.judge?.verdict === 'reject' && r.judge.round === r.round ? 'rejected' : 'needed'
}

/** The State column: a glyph kind, a short label, progress and tone (Addendum 2 §3). */
export function rowState(r: LaneRecord): Pick<BoardRow, 'glyph' | 'label' | 'progress' | 'tone'> {
  const step = (s: 0 | 1 | 2 | 3 | 4) => ({ step: s, of: 4 as const })
  const stalledTone = (t: BoardRow['tone']) => (r.stalled && isOpenLane(r) ? 'warn' : t)
  const g = (glyph: BoardGlyph, label: string, s: 0 | 1 | 2 | 3 | 4, tone: BoardRow['tone']) => ({ glyph, label, progress: step(s), tone: stalledTone(tone) })
  // 435 S6: a branch lane (an isolated worker's) ends in a merge: building → delivered → reviewed → merged.
  if (r.artifacts.branch) switch (r.state) {
    case 'delivered': return g('review', r.gate && !r.gateResult ? 'gate' : 'delivered', 2, 'ok')
    case 'reviewing': return g('review', 'in review', 2, 'ok')
    case 'passed': return needsJudge(r) ? g('judge', r.judgeCardId ? 'judge card' : 'needs card', 3, 'ok') : g('reviewed', r.artifacts.readyToMerge ? 'ready to merge' : 'reviewed', 3, 'ok')
    case 'staged': if (r.artifacts.merged) return g('merged', `merged ${r.artifacts.merged.commit.slice(0, 7)}`, 4, 'done'); break
  }
  switch (r.state) {
    case 'assigned': return g('queued', 'queued', 0, 'muted')
    case 'working': return g('building', 'building', 1, 'ok')
    case 'delivered': return g('review', r.gate && !r.gateResult ? 'gate' : 'review', 2, 'ok')
    case 'reviewing': return g('review', 'review', 2, 'ok')
    case 'failed': return g('fail', r.rebase ? `rebase r${r.round}` : `fail r${r.round}`, 1, 'bad')
    case 'passed': return needsJudge(r) ? g('judge', r.judgeCardId ? 'judge card' : 'needs card', 3, 'ok') : g('passed', 'passed', 3, 'ok')
    case 'staged': return g('staged', 'staged', 4, 'done')
    // 694 5a: merged is not released; a lead's unverified "shipped" says so. Only the words change (the glyph is lane
    // 4's, with the board card).
    case 'shipped': return g('shipped', laneEndWords(r)!, 4, 'done')
    case 'escalated': return g('escalated', r.ask?.heldBy ? (r.ask.closed ? 'closed by lead' : 'with lead') : 'needs you', 2, 'bad')
    case 'dropped': return g('dropped', r.closedAs ? laneEndWords(r)! : 'dropped', 0, 'muted')
  }
}

/** A `train` update from a surface call: only known fields, sane values; unknown input is dropped, never guessed. */
export function parseTrainInput(raw: unknown): BoardTrainInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const rel = (v: unknown) => (v === null ? null : typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 100_000 ? v : undefined)
  const out: BoardTrainInput = {}
  if (o.release !== undefined) { const v = rel(o.release); if (v !== undefined) out.release = v }
  if (o.installable !== undefined) { const v = rel(o.installable); if (v !== undefined) out.installable = v }
  if (o.nextBuildAt !== undefined) out.nextBuildAt = o.nextBuildAt === null ? null : typeof o.nextBuildAt === 'number' && Number.isFinite(o.nextBuildAt) && o.nextBuildAt > 0 ? o.nextBuildAt : typeof o.nextBuildAt === 'string' && !Number.isNaN(Date.parse(o.nextBuildAt)) ? Date.parse(o.nextBuildAt) : undefined
  if (out.nextBuildAt === undefined) delete out.nextBuildAt
  if (typeof o.gate === 'string' && ['idle', 'running', 'green', 'red'].includes(o.gate)) out.gate = o.gate as BoardTrainInput['gate']
  if (typeof o.dmg === 'string' && ['idle', 'building', 'ready', 'failed'].includes(o.dmg)) out.dmg = o.dmg as BoardTrainInput['dmg']
  return Object.keys(out).length ? out : null
}

/** Lane stages of the strip + the release-level stages the integrator reports (Addendum 2 §2). */
export function trainStrip(lanes: LaneRecord[], input: BoardTrainInput): BoardTrainStage[] {
  const n = (pred: (r: LaneRecord) => boolean) => lanes.filter(pred).length
  const building = n((r) => ['assigned', 'working', 'failed', 'escalated'].includes(r.state))
  const review = n((r) => r.state === 'delivered' || r.state === 'reviewing' || (r.state === 'passed' && needsJudge(r)))
  const staged = n((r) => r.state === 'staged' || (r.state === 'passed' && !needsJudge(r)))
  const shipped = n((r) => r.state === 'shipped')
  const laneStage = (stage: BoardTrainStage['stage'], count: number, done: boolean): BoardTrainStage => ({ stage, count, state: count ? 'active' : done ? 'done' : 'idle' })
  // 435 S6: a project's branch lanes (no release) end in a merge, so their strip is the merge step; release lanes keep
  // stage, gate and ship.
  if (lanes.length && lanes.every((r) => r.release === null) && lanes.some((r) => r.artifacts.branch)) {
    const delivered = n((r) => r.state === 'delivered' || r.state === 'reviewing' || (r.state === 'passed' && needsJudge(r)))
    const reviewed = n((r) => r.state === 'passed' && !needsJudge(r))
    const merged = n((r) => r.state === 'staged' && !!r.artifacts.merged)
    return [laneStage('lanes', building, delivered + reviewed + merged > 0), laneStage('delivered', delivered, reviewed + merged > 0), laneStage('reviewed', reviewed, merged > 0), { stage: 'merged', count: merged, state: merged ? 'done' : 'idle' }]
  }
  const gate: BoardTrainStage['state'] = input.gate === 'running' ? 'active' : input.gate === 'green' ? 'done' : input.gate === 'red' ? 'red' : input.gate === 'idle' ? 'idle' : 'unknown'
  const dmg: BoardTrainStage['state'] = input.dmg === 'building' ? 'active' : input.dmg === 'ready' ? 'done' : input.dmg === 'failed' ? 'red' : input.dmg === 'idle' ? 'idle' : shipped ? 'done' : 'unknown'
  return [
    laneStage('lanes', building, review + staged + shipped > 0),
    laneStage('review', review, staged + shipped > 0),
    laneStage('staged', staged, shipped > 0),
    { stage: 'gate', count: null, state: gate },
    { stage: 'dmg', count: null, state: dmg },
  ]
}

const party = (p: { paneId: string; name?: string } | null) => (p ? { paneId: p.paneId, name: p.name ?? p.paneId } : null)

export function buildStatusBoard(input: { lanes: LaneRecord[]; lead: { paneId: string; name: string } | null; project: string | null; release: number | null; note?: string; train?: BoardTrainInput; idle?: StatusBoardData['idle']; now: number }): StatusBoardData {
  const lanes = [...input.lanes].sort((a, b) => Number(isOpenLane(b)) - Number(isOpenLane(a)) || b.updatedAt - a.updatedAt)
  const counts = Object.fromEntries((['assigned', 'working', 'delivered', 'reviewing', 'passed', 'failed', 'staged', 'shipped', 'escalated', 'dropped'] as LaneState[]).map((s) => [s, 0])) as Record<LaneState, number>
  const rows: BoardRow[] = lanes.map((r) => {
    counts[r.state]++
    return {
      id: r.id, title: r.title, state: r.state, round: r.round, maxRounds: r.maxRounds, tier: r.tier ?? defaultLaneTier(r.base), suggestedTier: r.suggestedTier, tierOverride: r.tierOverride,
      owner: party(r.owner)!, reviewer: party(r.additionalReviewer && r.reviews?.some(v => v.paneId === r.reviewer.paneId) ? r.additionalReviewer : r.reviewer)!, integrator: party(r.integrator),
      waitingOn: waitingOn(r), since: r.stateSince, stalled: r.stalled,
      gate: !r.gate ? 'none' : !r.gateResult ? (r.state === 'delivered' ? 'running' : 'none') : r.gateResult.ok ? 'green' : 'red',
      patch: r.artifacts.patch ?? (r.artifacts.branch ? `${r.artifacts.branch.name} @${r.artifacts.branch.head.slice(0, 9)}` : null), report: r.artifacts.report, review: r.artifacts.review, required: r.required, judge: judgeState(r),
      ...rowState(r), release: r.release, changedAt: r.updatedAt,
    }
  })
  const decisions: BoardDecision[] = []
  for (const r of lanes) {
    if (r.state === 'escalated' && !r.ask?.heldBy) decisions.push({ laneId: r.id, kind: 'escalated', since: r.stateSince, text: `${r.title}: failed ${r.maxRounds} round${r.maxRounds === 1 ? '' : 's'} — another round, a different owner, or drop?` })
    if (r.judgeCardId && isOpenLane(r)) decisions.push({ laneId: r.id, kind: 'judge', since: r.updatedAt, text: `${r.title}: a gate is waiting for your decision (judge card)` })
    if (r.state !== 'escalated' && r.stalled && isOpenLane(r)) decisions.push({ laneId: r.id, kind: 'stalled', since: r.stateSince, text: `${r.title}: ${r.stalled}` })
  }
  decisions.sort((a, b) => a.since - b.since)
  // Groups: one per release, newest first, lanes with no release last; a release with nothing open starts collapsed.
  const releases = [...new Set(lanes.map((r) => r.release))].sort((a, b) => (a === null ? 1 : b === null ? -1 : b - a))
  const groups: BoardGroup[] = releases.map((release) => {
    const mine = rows.filter((row) => row.release === release)
    const open = lanes.filter((r) => r.release === release && isOpenLane(r)).length
    return { release, rowIds: mine.map((row) => row.id), open, collapsed: open === 0 }
  })
  const train = input.train ?? {}
  const openReleases = lanes.filter(isOpenLane).map((r) => r.release).filter((x): x is number => x !== null)
  const stripRelease = train.release ?? (openReleases.length ? Math.max(...openReleases) : input.release)
  const shippedReleases = lanes.filter((r) => r.state === 'shipped').map((r) => r.release).filter((x): x is number => x !== null)
  const header: BoardHeader = {
    installable: train.installable ?? (shippedReleases.length ? Math.max(...shippedReleases) : null),
    nextBuildAt: train.nextBuildAt ?? null,
    needYou: decisions.length,
    release: stripRelease ?? null,
    train: trainStrip(lanes.filter((r) => stripRelease == null || r.release === stripRelease), train),
  }
  return { kind: LANE_BOARD_KIND, updatedAt: input.now, project: input.project, release: input.release, lead: input.lead, note: (input.note ?? '').slice(0, 2_000), counts, rows, decisions, header, groups, ...(input.idle ? { idle: input.idle } : {}) }
}

/**
 * The hourly FOUNDER BRIEF (lead-events s3), generated from the lane store so it
 * never depends on a chat session. LEAD-GUIDE §5's three lines — installable,
 * next with an ETA, what needs you — plus stalls and idle specialists. Pure.
 */
export function founderBrief(input: { lanes: LaneRecord[]; train?: BoardTrainInput; idle?: StatusBoardData['idle']; project: string | null; now: number }): { title: string; markdown: string; needYou: number } {
  const { lanes, now } = input
  const board = buildStatusBoard({ lanes, lead: null, project: input.project, release: null, train: input.train, idle: input.idle, now })
  const h = board.header!
  const hhmm = (t: number) => new Date(t).toTimeString().slice(0, 5)
  const ago = (t: number) => { const m = Math.max(0, Math.round((now - t) / 60_000)); return m < 60 ? `${m} min` : `${Math.round(m / 60)} h` }
  const open = lanes.filter(isOpenLane)
  const staged = open.filter((r) => r.state === 'staged').map((r) => r.id)
  const passed = open.filter((r) => r.state === 'passed').map((r) => r.id)
  const inReview = open.filter((r) => r.state === 'delivered' || r.state === 'reviewing').map((r) => r.id)
  const building = open.filter((r) => r.state === 'working' || r.state === 'assigned' || r.state === 'failed').map((r) => `${r.id}${r.state === 'failed' ? ' (fix round)' : ''}`)
  const next = staged.length + passed.length
    ? `next build: ${h.nextBuildAt ? hhmm(h.nextBuildAt) : 'when the integrator calls it'} with ${[...staged, ...passed].join(', ')}${inReview.length ? `; in review: ${inReview.join(', ')}` : ''}`
    : inReview.length ? `next: ${inReview.join(', ')} in review; nothing staged yet` : building.length ? `next: ${building.join(', ')} building; nothing in review` : 'next: nothing open'
  const needs = board.decisions.map((d) => `${d.laneId}: ${d.text.replace(/^[^:]+: /, '')}`)
  const lines = [
    `1. Installable: ${h.installable ? `founder.${h.installable}` : '—'}${h.train.find((s) => s.stage === 'dmg')?.state === 'active' ? ' (DMG building)' : ''}.`,
    `2. ${next[0].toUpperCase()}${next.slice(1)}.`,
    `3. Needs you: ${needs.length ? `${needs.length} — ${needs.slice(0, 5).join('; ')}${needs.length > 5 ? '; …' : ''}` : 'nothing'}.`,
  ]
  const stalled = open.filter((r) => r.stalled).map((r) => `${r.id} (${r.stalled})`)
  if (stalled.length) lines.push(`Stalled: ${stalled.join('; ')}.`)
  if (input.idle?.length) lines.push(`Idle: ${input.idle.map((i) => `${i.name} ${i.idleMin} min${i.queued ? ` (${i.queued} queued)` : ', nothing queued'}`).join('; ')}.`)
  lines.push(`Open lanes: ${open.length} (${building.length} building, ${inReview.length} in review, ${passed.length} passed, ${staged.length} staged)${lanes.length > open.length ? `; last shipped ${ago(Math.max(...lanes.filter((r) => r.state === 'shipped').map((r) => r.updatedAt), 0))} ago` : ''}.`)
  return { title: `Train brief ${hhmm(now)}${input.project ? ` · ${input.project}` : ''}`, markdown: `# Train brief ${hhmm(now)}\n\n${lines.join('\n')}\n`, needYou: needs.length }
}
