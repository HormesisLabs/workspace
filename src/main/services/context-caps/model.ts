import { DEFAULT_CONTEXT_CAPS, HANDOFF_NOTE_MAX_CHARS, HARD_SHARE_MAX, type AgentContextMetrics, type AgentRole, type CapArm, type CapVerdict, type ContextAtCap, type ContextCaps, type RotationProposal } from '../../../shared/context-caps'

/**
 * Pure rules for context caps.
 *
 * The threshold is a SHARE of the context window the harness reports for the
 * session (191): no reported window, no context threshold — never a role
 * constant, never an estimate. Crossing it proposes an action for the agent's
 * next boundary, chosen by `caps.atCap` (191; measured as an A/B in 236):
 * HAND-OFF (the agent writes its note, a fresh session picks it up), COMPACT
 * in place, HAND-OFF-COMPACT (the note first, then /compact from it), or the
 * A/B of the last two (default) — rotation only once compactions left it over. Rotation
 * always needs the human (Rotate live, or their OK). A boundary is idle
 * with NO open work: no lane move owed, no hand-off waiting either way, no
 * obligation, no graph node — never mid-work, never while waiting on a peer.
 * A hard hourly breach that would exhaust the account before its reset is an
 * EMERGENCY fact for the lead, never an automatic action.
 */

export function roleOf(input: { role?: string | null; group?: string | null; title?: string | null; lead?: boolean | null }): AgentRole {
  const t = `${input.role ?? ''} ${input.group ?? ''} ${input.title ?? ''}`.toLowerCase()
  if (input.lead || /\blead\b|orchestrator|integrator/.test(t)) return 'lead'
  if (/review|verif|judge|qa\b|tester|testing/.test(t)) return 'reviewer'
  if (/monitor|watch|health|doctor|daily/.test(t)) return 'monitor'
  return 'worker'
}

/**
 * `atWatch`: the agent's account is at capacity level watch or above, where the
 * lower share applies. The context verdict needs the REPORTED window; without
 * it only the hourly (cost) cap is evaluated.
 */
export function evaluateCaps(m: AgentContextMetrics, caps: ContextCaps = DEFAULT_CONTEXT_CAPS, atWatch = false): CapVerdict {
  const share = atWatch ? caps.compactShare.watch : caps.compactShare.normal
  const hourlyCap = caps.hourlyInput
  const reasons: string[] = []
  let level: CapVerdict['level'] = 'ok'
  const bump = (l: CapVerdict['level']) => { if (l === 'hard' || (l === 'soft' && level === 'ok')) level = l }
  const window = m.contextWindow !== null && m.contextWindow > 0 ? m.contextWindow : null
  const perTurnCap = window !== null ? Math.round(window * share) : null
  if (window !== null && perTurnCap !== null && m.contextPerTurn !== null) {
    const hardShare = Math.min(share * caps.hardFactor, HARD_SHARE_MAX)
    const used = `context ${fmt(m.contextPerTurn)}/turn is ${pct(m.contextPerTurn / window)} of its ${fmt(window)} window`
    if (m.contextPerTurn >= window * hardShare) { bump('hard'); reasons.push(`${used} (hard at ${pct(hardShare)}; compacts at ${pct(share)} = ${fmt(perTurnCap)})`) }
    else if (m.contextPerTurn >= perTurnCap) { bump('soft'); reasons.push(`${used} (compacts at ${pct(share)} = ${fmt(perTurnCap)}${atWatch ? ', account at watch or above' : ''})`) }
  }
  if (m.tokensPerHour !== null) {
    if (m.tokensPerHour >= hourlyCap * caps.hardFactor) { bump('hard'); reasons.push(`${fmt(m.tokensPerHour)} input tokens/h is over the hard hourly cap (${fmt(hourlyCap * caps.hardFactor)})`) }
    else if (m.tokensPerHour >= hourlyCap) { bump('soft'); reasons.push(`${fmt(m.tokensPerHour)} input tokens/h is over the hourly cap (${fmt(hourlyCap)})`) }
  }
  return { level, reasons, perTurnCap, share, hourlyCap }
}

const pct = (x: number): string => `${Math.round(x * 100)} %`

export function fmt(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`
  return String(Math.round(n))
}

/** What the harness knows about an agent's situation when it decides WHEN a rotation may happen. */
export interface AgentSituation {
  /** Live pane state: working / blocked / awaiting / idle / monitoring / starting … */
  state: string
  /** Open lanes the agent is on, with their state and its role. */
  lanes: Array<{ id: string; state: string; role: 'owner' | 'reviewer' | 'integrator' }>
  /** When the pane last went idle (null = not idle now). */
  idleSince: number | null
  /** Its last rotation, if any. */
  lastRotationAt: number | null
  /** The agent deferred this proposal once already. */
  deferred: boolean
  /** Founder's own pane or a perma-agent. */
  protectedPane: boolean
  /** Capacity facts for the emergency rule (null = unknown). */
  account: { tokensLeft: number | null; hoursToReset: number | null } | null
  /**
   * Open work from the agent-gc wait graph (the same facts GC and retire use):
   * hand-offs waiting either way, waits on others, obligations, graph nodes,
   * lane debts, a human draft. `null` = the evidence could not be read, which
   * is never a boundary (fail closed).
   */
  openWork: Array<{ code: string; detail: string }> | null
  /** Compactions typed for the current breach that left it over the threshold. */
  compactions: number
  /** A compaction was typed and the agent has not taken a turn since: its effect is not measured yet. */
  compactPending: boolean
}

const OPEN_LANE = new Set(['assigned', 'working', 'delivered', 'reviewing', 'failed'])
const BOUNDARY_LANE = new Set(['passed', 'staged', 'shipped', 'dropped', 'escalated'])

/** Where the agent stands relative to a boundary. Pure. */
export function rotationWhen(s: AgentSituation, now: number, caps: ContextCaps = DEFAULT_CONTEXT_CAPS): { when: RotationProposal['when']; why: string } {
  const busy = s.state === 'working' || s.state === 'blocked' || s.state === 'starting'
  const open = s.lanes.filter((l) => OPEN_LANE.has(l.state))
  const reviewing = s.lanes.some((l) => l.role === 'reviewer' && l.state === 'reviewing')
  if (busy) return { when: 'blocked-mid-work', why: `working now (${s.state}); waits for its next boundary` }
  if (reviewing) return { when: 'blocked-mid-work', why: 'a review is in progress; waits until the verdict is in' }
  if (open.length) {
    // A lane at delivered with the review still to come, or failed with fixes still to do, is mid-lane.
    const mid = open.filter((l) => l.role === 'owner' ? l.state === 'working' || l.state === 'assigned' || l.state === 'failed' || l.state === 'delivered' || l.state === 'reviewing' : l.state !== 'passed')
    if (mid.length) return { when: 'at-boundary', why: `lane ${mid[0].id} is ${mid[0].state}; waits until it is delivered and passed (or its fixes are done)` }
  }
  // Waiting on a reviewer, owing a reply, holding an obligation: open work, never idle (191).
  if (s.openWork === null) return { when: 'blocked-mid-work', why: 'open-work evidence (hand-offs, obligations, graph runs) could not be read; not a boundary' }
  if (s.openWork.length) return { when: 'blocked-mid-work', why: `open work: ${s.openWork.slice(0, 2).map((w) => w.detail).join('; ')}${s.openWork.length > 2 ? ` (+${s.openWork.length - 2})` : ''}` }
  if (s.lanes.some((l) => BOUNDARY_LANE.has(l.state)) && !open.length) return { when: 'now', why: `last lane ${s.lanes[s.lanes.length - 1]!.id} reached ${s.lanes[s.lanes.length - 1]!.state}: a boundary` }
  if (s.idleSince !== null && now - s.idleSince >= caps.idleBoundaryMs) return { when: 'now', why: `idle ${Math.round((now - s.idleSince) / 60_000)} min with no open work` }
  return { when: 'wait-idle', why: s.idleSince === null ? 'at its prompt but not idle long enough with no open work' : `idle ${Math.round((now - s.idleSince) / 60_000)} min; the boundary is ${Math.round(caps.idleBoundaryMs / 60_000)} min idle with no open work` }
}

/** The line typed into the pane to compact it: Claude Code and Codex both take `/compact <focus>`. */
export const COMPACT_FOCUS = 'keep: the task and its state, every open hand-off (who you wait on, who waits on you), files touched, report paths, the next step'
export function compactCommand(): string { return `/compact ${COMPACT_FOCUS}` }

/** 236: the compaction of the hand-off arm continues from the note the agent just wrote. */
export function handoffCompactCommand(notePath: string): string { return `/compact continue from your hand-off note at ${notePath}; ${COMPACT_FOCUS}` }

/** 236: the line asking the agent to write or refresh its hand-off note before the compaction. */
export function handoffRequest(name: string, reason: string, notePath: string): string {
  return `[context] ${name}: ${reason}. Before Workspace compacts this pane, write or refresh your hand-off note at ${notePath} (≤ 300 tokens): the task and its state, open hand-offs both directions (who you wait on, who waits on you), files touched, report paths, the next step, and what you would tell a successor. Then stop at your prompt: /compact follows and continues from that note.`
}

/** Settings modes that compact in place first (rotation only after `compactAttempts`). */
export const compacts = (atCap: ContextAtCap): boolean => atCap !== 'handoff'

/**
 * 236: the arm of a new cap episode. Fixed modes are fixed; the A/B alternates per pane from its previous
 * episode, the first one picked at random, so every agent gets both arms.
 */
export function nextArm(atCap: ContextAtCap, previous: CapArm | null, random: () => number): CapArm {
  if (atCap === 'handoff-compact') return 'handoff-compact'
  if (atCap !== 'ab') return 'compact'
  if (previous) return previous === 'compact' ? 'handoff-compact' : 'compact'
  return random() < 0.5 ? 'compact' : 'handoff-compact'
}

/** The proposal for an agent over a cap, or null when nothing is proposed. */
export function proposeRotation(m: AgentContextMetrics, verdict: CapVerdict, s: AgentSituation, now: number, caps: ContextCaps = DEFAULT_CONTEXT_CAPS): RotationProposal | null {
  if (verdict.level === 'ok') return null
  // 682 (founder, 22 Nov: "this should not happen, instead compacting should happen"): any cap, hourly input
  // included, compacts in place first (a smaller context is less input on every turn). A lead is never rotated: it
  // keeps compacting in place, because rotation loses its open gos, windows and threads.
  const lead = /\blead\b/i.test(m.role ?? '')
  // r3: a lead compacts whatever the at-cap setting says (the "hand-off" setting rotates workers only).
  const action: RotationProposal['action'] = lead || (compacts(caps.atCap) && s.compactions < caps.compactAttempts) ? 'compact' : 'rotate'
  const recent = action === 'rotate' && s.lastRotationAt !== null && now - s.lastRotationAt < caps.minRotationGapMs
  const protectedPane = s.protectedPane && !caps.includeProtected
  const { when, why } = rotationWhen(s, now, caps)
  const emergency = verdict.level === 'hard' && s.account && s.account.tokensLeft !== null && s.account.hoursToReset !== null && m.tokensPerHour !== null && m.tokensPerHour * s.account.hoursToReset > s.account.tokensLeft
    ? { tokensPerHour: m.tokensPerHour, tokensLeft: s.account.tokensLeft, hoursToReset: s.account.hoursToReset }
    : null
  const numbers = verdict.reasons.join('; ')
  const notice = action === 'compact'
    ? `[context] ${m.name}: ${numbers}. At your next boundary (idle, no open work) Workspace types /compact into this pane: you keep your process, pane, background jobs and files; the summary keeps ${COMPACT_FOCUS.replace(/^keep: /, '')}.`
    : `[context] ${m.name}: ${numbers}${s.compactions ? `; ${s.compactions} compaction${s.compactions === 1 ? '' : 's'} left it over` : ''}. Rotation is proposed after your current work (no lane, hand-off or wait open): a fresh agent with your name and role continues, primed with a hand-off note you write. Write it when you reach that point (≤ 300 tokens: task, state, next step, files) to tmp/handoff/<your name>.md. If you need this context for the next round, reply once with workspace.context.defer({ reason }).`
  // A pending compaction, a recent rotation or a deferral holds the proposal: still visible, never acted on.
  const held = s.compactPending || recent || (action === 'rotate' && s.deferred) || protectedPane
  const heldWhen: RotationProposal['when'] = held ? (when === 'now' ? 'at-boundary' : when) : when
  return {
    paneId: m.paneId, action, name: m.name, role: m.role, level: verdict.level,
    when: heldWhen,
    why: protectedPane ? `${why}; protected pane (founder's own or perma-agent): proposal only`
      : s.compactPending ? `${why}; compacted, its next turn shows whether that was enough`
      : recent ? `${why}; rotated ${Math.round((now - s.lastRotationAt!) / 60_000)} min ago (one per hour)`
      : action === 'rotate' && s.deferred ? `${why}; deferred once by the agent` : why,
    notice, deferred: s.deferred, emergency, protectedPane, compactions: s.compactions,
  }
}

/** The hand-off note, capped to ≤ 300 tokens (≈ 1 200 chars), never dropped. */
export function capHandoffNote(text: string | null | undefined): string | null {
  const t = (text ?? '').trim()
  if (!t) return null
  return t.length <= HANDOFF_NOTE_MAX_CHARS ? t : `${t.slice(0, HANDOFF_NOTE_MAX_CHARS - 1)}…`
}

/** The successor's brief: pointers only (LEAD-GUIDE §4), under the lane text cap. */
export function successorBrief(input: { name: string; roleLabel: string; rolePackPath: string | null; lanes: Array<{ id: string; role: string; state: string; pointer: string | null }>; handoffPath: string | null; handoff: string | null; recordPath: string; transcriptPath: string | null; died?: string[]; cap?: number }): string {
  const cap = input.cap ?? 2_000
  const lines = [
    `You are ${input.name} — ${input.roleLabel}. You continue the work of your predecessor of the same name, whose context passed its threshold. Its pane is closed for good: messages to it now reach you.`,
    ...(input.rolePackPath ? [`Role pack: ${input.rolePackPath}`] : []),
    ...(input.lanes.length ? [`Lanes: ${input.lanes.map((l) => `${l.id} (${l.role}, ${l.state}${l.pointer ? `, ${l.pointer}` : ''})`).join('; ')}`] : ['Lanes: none open']),
    ...(input.handoffPath ? [`Hand-off note: ${input.handoffPath}`] : []),
    ...(input.handoff ? [`Hand-off: ${input.handoff}`] : []),
    ...(input.died?.length ? [`Stopped with the old pane (restart what you still need): ${input.died.join('; ')}`] : []),
    `Retirement record: ${input.recordPath}${input.transcriptPath ? ` (old transcript: ${input.transcriptPath}; read its tail on demand, never the whole thing)` : ''}`,
    'Read REPORT + diff, not transcripts; summarise evidence into files instead of holding it in context.',
  ]
  let text = lines.join('\n')
  if (text.length > cap) {
    // Drop the inline hand-off first (it is on disk), then shorten the lane list.
    text = lines.filter((l) => !l.startsWith('Hand-off: ')).join('\n')
    if (text.length > cap) text = `${text.slice(0, cap - 1)}…`
  }
  return text
}
