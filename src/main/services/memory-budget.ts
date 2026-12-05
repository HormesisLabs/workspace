/**
 * 451 E (PM ruling A item 4, 21 Oct): the live-agent budget scales with memory pressure.
 *
 * At memory red (608: swap >85% with warn/critical pressure; legacy high-swap/low-RAM fallback) every
 * governor sample sets a target one batch below the live count; the budget sweep sleeps idle agents down to it under
 * the budget's own `suspend` rules (every hard keep held, round-robin, no-progress hold), and background wakes with
 * nothing to deliver wait. r4: a wake that carries a message, a brief, an answer or an explicit ask
 * (`ptyManager.exemptFromMemoryGate`), a human's reveal and an explicit spawn are measured against the configured
 * budget as before (308 tiers). At amber
 * the target is gone and the waiters are nudged. Nothing is killed or paused: an asleep agent resumes on a click or a
 * message.
 *
 * A leaf module on purpose: the governor sets it, tab-store and pty-manager read it, and none of them may import the
 * others' halves (agent-sleep-memory's dependency direction).
 */
import type { HostLevel } from '../../shared/host-governor'
import { SUSPEND_MAX_PER_SWEEP } from './agent-suspension'
import { describeHolds, type AdmissionHold } from '../../shared/memory-admission'

let target: number | null = null

/** What the governor's sample asks of the fleet: a batch below the live count at red, nothing otherwise. */
export function memoryBudgetTarget(level: HostLevel | null | undefined, liveAgents: number): number | null {
  if (level !== 'red') return null
  return Math.max(1, Math.floor(liveAgents) - SUSPEND_MAX_PER_SWEEP)
}

export function setMemoryBudgetTarget(n: number | null): void { target = n }
export function memoryBudgetTargetNow(): number | null { return target }

/**
 * The budget a BACKGROUND pass works to: the configured one, lowered by memory. A configured 0 (no budget, the
 * default) still sleeps idle agents at red: the existing memory archive pass already did, once per red episode, and
 * one batch per 30 s sample is the same act paced.
 */
export function effectiveLiveAgentBudget(configured: number, memTarget: number | null = target): number {
  const c = Math.max(0, Math.floor(configured))
  if (memTarget === null) return c
  return c > 0 ? Math.min(c, memTarget) : memTarget
}

/**
 * 642 (PM ruling, 14 Nov): agent-requested agent starts wait while the memory admission gate holds them (critical
 * pressure, or the recovery window after critical or a Jetsam event; shared/memory-admission.ts). The governor sets
 * this every sample, null when open; pty-manager reads it at each start. Human-started agents never read it.
 */
let agentHolds: AdmissionHold[] = []
export function setAgentAdmissionHold(holds: readonly AdmissionHold[]): void { agentHolds = [...holds] }
/** Why agent-requested starts wait now, one line; null when they may start. */
export function agentAdmissionHoldNow(): string | null { return describeHolds(agentHolds) }
export function agentAdmissionHoldsNow(): AdmissionHold[] { return agentHolds }

/**
 * 653: memory is CRITICAL now (critical kernel pressure, or 642's recovery window after it or a Jetsam event): the
 * holds' words, for the log and agents.prune; null otherwise. Read live at every decision and again at the archive
 * mutation, so a sleep that outlives the window is refused. Then idle agents on screen may sleep too (the budget's
 * `memory` rules, `pane-archive.ts`); plain red (no critical sample, no window) leaves the screen alone as before.
 */
export function memoryCriticalNow(): string | null {
  return describeHolds(agentHolds.filter((h) => h.signal === 'pressure-critical' || h.signal === 'recovery-window'))
}
