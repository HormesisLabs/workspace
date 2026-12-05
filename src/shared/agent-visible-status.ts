import type { AgentPaneState } from './agent-busy'
import { ordinal, slotLevelDetail, type SlotLevel } from './slot-priority'
export type AgentAvailability = 'launch-deferred' | 'heavy-queued' | 'launch-exited' | 'brief-not-taken' | 'pending' | 'suspended' | 'runtime-unavailable' | 'exited' | 'stuck' | 'execution-unconfirmed' | 'claude-missing' | 'codex-missing' | 'antigravity-missing'
/** 308: the live-agent budget a queued pane waits on (live of budget, as of the last admission check). 451: `memory`
 *  when it is a background wake held because memory is red (`budget` is then the memory-lowered one). */
export type BudgetPriority = 'human' | 'reviewer' | 'founder-ask' | 'aged' | 'fifo'
/** 642: `admission` = why the memory admission gate holds this agent-requested start (critical pressure, or the recovery
 *  window after critical or a Jetsam event); such a hold also carries `memory`, so the card keeps "Queued · memory red". */
export interface BudgetFull { live: number; budget: number; memory?: true; position?: number; priority?: BudgetPriority; admission?: string
  /** Q2 (358): the level it ranks at now; `raised` = levels gained by waiting (`waitedMs`); who set its own level, and
   *  why (an urgent level always carries both). */
  level?: SlotLevel; raised?: number; waitedMs?: number; by?: string; why?: string }
export interface AgentSessionFacts { launchDeferred?: boolean; heavyHeld?: string; budgetHeld?: BudgetFull; launchPending?: unknown; launchFailure?: 'agent exited before ready'; briefFailure?: 'brief not taken'; suspendedUntilReveal?: boolean; pendingAutoCommand?: string | null; agentStartedAt?: number; hookSeenAt?: number; turnSeenAt?: number; sawAgentPaint?: boolean
  /** First run D1: the shell said the CLI isn't installed; no agent ran. */
  cliMissing?: 'claude' | 'codex' | 'antigravity' }
export interface AgentExecutionVerdict { observedAt?: number; liveness: string; capability?: { state: string; checkedAt: number } }
/** Two liveness sweep periods. A failed/old probe cannot overrule current native evidence. */
export const EXECUTION_EVIDENCE_MAX_AGE_MS = 120_000
/** Main-owned status projection for API and IPC. It never changes lifecycle or
 * obligations. Deferred execution and corroborated negative execution facts
 * cannot masquerade as idle or working. Output recency is not an input. */
/** 701 (671 follow-up 3): a `blocked` status report that is not a question or a permission. No kind is the agent's usage-limit
 *  dialog; `auth` its sign-in prompt. The row carries only this word, never the report (msg and title are never kept). */
export type ReportBlock = 'limit' | 'auth'
export function reportBlockOf(fact: { state: string; kind?: string } | undefined): ReportBlock | undefined {
  if (fact?.state !== 'blocked') return undefined
  return fact.kind === undefined ? 'limit' : fact.kind === 'auth' ? 'auth' : undefined
}
export interface VisibleAgentStatus { state: AgentPaneState; availability?: AgentAvailability; budget?: BudgetFull }
export function visibleAgentStatus(state: AgentPaneState, restoring?: boolean | 'asleep', session?: AgentSessionFacts, verdict?: AgentExecutionVerdict, now=Date.now()): VisibleAgentStatus {
  if (session?.launchFailure) return {state:'gone',availability:'launch-exited'}
  // 298: 'starting' is a launch in flight. A pane the restore plan keeps asleep waits for its scheduler turn only to get a
  // bare shell: no agent will start in it until it is shown, so it is asleep from the first poll, not "coming up".
  if (restoring === 'asleep') return {state:'unknown',availability:'suspended'}
  if (restoring) return {state:'starting',availability:'pending'}
  // D1: the CLI isn't installed, so nothing ran and nothing waits on anyone — say that, not "exited".
  if (session?.cliMissing && session.hookSeenAt === undefined && !session.sawAgentPaint) return {state:'gone',availability:session.cliMissing==='antigravity'?'antigravity-missing':session.cliMissing==='codex'?'codex-missing':'claude-missing'}
  // A genuine input obligation survives unrelated process/capability evidence.
  if (state === 'blocked' || state === 'awaiting') return {state}
  if (session?.briefFailure) return {state:'unknown',availability:'brief-not-taken'}
  // 298 (founder, 2 Oct: "29 starting — coming up", all of them asleep for 6 h). None of these has an agent process and
  // none is launching: a budget waiter is held until the budget retry admits it (it starts by itself when a slot frees);
  // a pane suspended until shown, or restored with its resume not yet fired, is asleep (270's moon) and starts when shown
  // or sent input. This used to call the last two 'starting'. The availability says which; the state stays 'unknown'
  // (deferred execution never masquerades as idle), and the status bar tallies them as waiting / asleep.
  // 308: a budget waiter's state IS 'queued' (agents.list, the card): "queued · budget full (60 of 60)", never starting.
  // 451: its command waits on a heavy-slot ticket (the spawn was answered 202); the broker starts it.
  if (session?.heavyHeld && session.pendingAutoCommand) return {state:'queued',availability:'heavy-queued'}
  if (session?.launchDeferred && session.pendingAutoCommand) return {state:'queued',availability:'launch-deferred',...(session.budgetHeld ? {budget:{...session.budgetHeld}} : {})}
  if (session?.suspendedUntilReveal || (session?.pendingAutoCommand && session.agentStartedAt === undefined)) return {state:'unknown',availability:'suspended'}
  // A launch line typed while the shell's first prompt is still coming: a launch in flight, bounded by PROMPT_WAIT_MAX_MS.
  if (session?.launchPending) return {state:'starting',availability:'pending'}
  const nativeAt=Math.max(session?.hookSeenAt??0,session?.turnSeenAt??0,session?.agentStartedAt??0)
  const fresh=(at:number|undefined)=>at!==undefined && Number.isFinite(at) && at>=nativeAt && at<=now && now-at<=EXECUTION_EVIDENCE_MAX_AGE_MS
  if (fresh(verdict?.observedAt) && verdict?.liveness==='exited') return {state:'gone',availability:'exited'}
  if (fresh(verdict?.observedAt) && verdict?.liveness==='stuck') return {state:'unknown',availability:'stuck'}
  if (verdict?.capability?.state==='runtime-unavailable' && fresh(verdict.capability.checkedAt)) return {state:'unknown',availability:'runtime-unavailable'}
  // A failed sweep cannot resurrect work merely by letting its last negative
  // observation expire. Only newer native evidence (or a new positive probe)
  // supersedes that observation; an expired same-era result becomes unknown.
  const expired=(at:number|undefined)=>at!==undefined && Number.isFinite(at) && at>=nativeAt && now-at>EXECUTION_EVIDENCE_MAX_AGE_MS
  if (((verdict?.liveness==='exited'||verdict?.liveness==='stuck') && expired(verdict.observedAt)) || (verdict?.capability?.state==='runtime-unavailable' && expired(verdict.capability.checkedAt))) return {state:'unknown',availability:'execution-unconfirmed'}
  return {state}
}
export const AVAILABILITY_LABEL: Record<AgentAvailability,string> = {'launch-deferred':'Queued · budget full','heavy-queued':'Queued · heavy slot','launch-exited':'agent exited before ready','brief-not-taken':'brief not taken',pending:'Waiting to start',suspended:'Asleep','runtime-unavailable':'Runtime unavailable',exited:'Agent exited',stuck:'Agent not ready','execution-unconfirmed':'Execution unconfirmed','claude-missing':"Claude Code isn't installed",'codex-missing':"Codex CLI isn't installed",'antigravity-missing':"Antigravity isn't installed"}
/** 308: "live-agent budget full (60 of 60)": the one wording openClaudePane, queueInput and the card share. */
export function budgetQueuedText(b?: BudgetFull | null): string {
  if (b?.admission) return `memory admission closed: ${b.admission}; agent-requested starts wait (${b.live} live)`
  if (b?.memory) return `memory is red: background wakes wait while idle agents sleep (${b.live} live)`
  return b ? `live-agent budget full (${b.live} of ${b.budget})` : 'live-agent budget full'
}
/** A pane's availability in words, with the budget it waits on when it is queued ("Queued · budget full (60 of 60)"). */
export function availabilityLabel(a: { availability?: AgentAvailability; budget?: BudgetFull }): string | undefined {
  if (!a.availability) return undefined
  // Q2 (358): the card's word is its place and level ("Queued · 2nd · urgent"); who and why are its hover title
  // (`availabilityTitle`) and the status bar's queue list, where the whole line fits.
  if (a.availability === 'launch-deferred' && a.budget?.position && a.budget.level) return `Queued · ${ordinal(a.budget.position)} · ${a.budget.priority === 'human' ? 'yours' : a.budget.level}${a.budget.memory ? ' · memory red' : ''}`
  if (a.availability === 'launch-deferred' && a.budget?.position) return `Queued · ${queuePlaceText({ ...a.budget, position: a.budget.position })}`
  if (a.availability === 'launch-deferred' && a.budget?.memory) return `Queued · memory red (${a.budget.live} live)`
  if (a.availability === 'launch-deferred' && a.budget) return `${AVAILABILITY_LABEL['launch-deferred']} (${a.budget.live} of ${a.budget.budget})`
  return AVAILABILITY_LABEL[a.availability]
}

/** Q2 (358): a queued pane's whole line for a hover title ("Queued · 2nd in line · urgent · deadline 14:00Z (the agent)"). */
export function availabilityTitle(a: { availability?: AgentAvailability; budget?: BudgetFull }): string | undefined {
  return a.availability === 'launch-deferred' && a.budget?.position && a.budget.level ? `Queued · ${queuePlaceText({ ...a.budget, position: a.budget.position })}` : undefined
}

/**
 * Q2 (358): a queued pane's place, level and why, in one line: "2nd in line · urgent · deadline 14:00Z (the agent)",
 * "1st in line · requested by you", "4th in line · normal · reviewer · waited 12 min". The map card, the status bar's
 * queue list and openClaudePane share it. A row from before Q2 (no level) keeps 538's words.
 */
export function queuePlaceText(b: BudgetFull & { position: number }): string {
  if (!b.level) {
    const old: Record<BudgetPriority, string> = { human: 'requested by you', reviewer: 'reviewer priority', 'founder-ask': 'waiting for you', aged: 'long wait priority', fifo: 'in arrival order' }
    return `${ordinal(b.position)} · ${old[b.priority ?? 'fifo']}${b.memory ? ' · memory red' : ''}`
  }
  return `${ordinal(b.position)} in line · ${queueLevelText(b)}`
}

/** Q2 (358): the part after the place: "urgent · deadline 14:00Z (the agent)", "requested by you", "normal · waited 12 min". */
export function queueLevelText(b: BudgetFull): string {
  const memory = b.memory ? ' · memory red' : ''
  if (b.priority === 'human') return `requested by you${memory}`
  const reasons: Record<BudgetPriority, string> = { human: 'requested by you', reviewer: 'reviewer', 'founder-ask': 'waiting for you', aged: '', fifo: '' }
  const parts: string[] = [b.level ?? 'normal']
  const reason = reasons[b.priority ?? 'fifo']
  if (reason) parts.push(reason)
  const detail = slotLevelDetail({ why: b.why, by: b.by, waitedMs: b.waitedMs, raised: b.raised })
  if (detail) parts.push(detail)
  return parts.join(' · ') + memory
}
