/**
 * Q2 (358, the founder 4 Dec: "Also agents must be able to have priorities no?"): how urgent a pane waiting for a live
 * agent slot is. Pure: main (pty-manager's queue order), the API/MCP parsers and the renderer's label share it.
 *
 * Order of the slot queue (`pty-manager` `orderedBudgetWaiters`): the human's own clicks first; then the RANK, highest
 * first; then 538's reviewer / founder-ask tie-break; then oldest first. RANK = the level (urgent 2, normal 1,
 * background 0) plus one for every SLOT_AGE_STEP_MS the pane has waited, uncapped: a pane that waited one step ranks
 * as a fresh pane one level up, so nothing starves and no count limit is needed (the founder's rule).
 */
export type SlotLevel = 'urgent' | 'normal' | 'background'
export const SLOT_LEVELS: readonly SlotLevel[] = ['urgent', 'normal', 'background']
export const SLOT_LEVEL_RANK: Record<SlotLevel, number> = { urgent: 2, normal: 1, background: 0 }
/** One level per ten minutes waited: 538's founder-approved "anything waiting 10+ minutes moves up" (card, 29 Oct). */
export const SLOT_AGE_STEP_MS = 10 * 60_000

/** Who set a level and why. `by` is the setter's name ("the agent", "the human", "lane 358/q2"); `why` is required for
 *  `urgent` (a deadline, the human's ask): accountability, never a count limit. */
export interface SlotPriority { level: SlotLevel; by?: string; why?: string; at?: number }

export const isSlotLevel = (v: unknown): v is SlotLevel => v === 'urgent' || v === 'normal' || v === 'background'

/** Levels gained by waiting `waitedMs` (0 before the first step). */
export const slotAgeSteps = (waitedMs: number): number => (waitedMs > 0 ? Math.floor(waitedMs / SLOT_AGE_STEP_MS) : 0)

/** The rank a waiter is served by: its level plus one per age step. */
export const slotRank = (level: SlotLevel, waitedMs: number): number => SLOT_LEVEL_RANK[level] + slotAgeSteps(waitedMs)

/** The level a rank reads as (a rank above urgent still reads urgent). */
export const levelOfRank = (rank: number): SlotLevel => (rank >= 2 ? 'urgent' : rank >= 1 ? 'normal' : 'background')

const MAX_WHY = 120

/**
 * A caller's `priority` / `priorityReason` (openClaudePane, queueInput, lanes.create / repoint). Absent priority = none
 * asked (the default applies). `urgent` without a reason is refused: who set it and why are shown on the waiting pane.
 */
export function parseSlotPriority(priority: unknown, reason: unknown, by: string | undefined, now = Date.now()):
  { ok: true; priority: SlotPriority | null } | { ok: false; error: string } {
  if (priority === undefined || priority === null) {
    if (reason !== undefined && reason !== null && reason !== '') return { ok: false, error: 'priorityReason needs priority (urgent, normal or background)' }
    return { ok: true, priority: null }
  }
  if (!isSlotLevel(priority)) return { ok: false, error: "priority: expected 'urgent', 'normal' or 'background'" }
  if (reason !== undefined && reason !== null && typeof reason !== 'string') return { ok: false, error: 'priorityReason: a short text, e.g. "deadline 14:00Z" or "the human\'s ask"' }
  const why = typeof reason === 'string' ? reason.replace(/\s+/g, ' ').trim().slice(0, MAX_WHY) : ''
  if (priority === 'urgent' && !why) return { ok: false, error: 'priority urgent needs priorityReason: why it is urgent (e.g. "deadline 14:00Z" or "the human\'s ask"); it is shown on the waiting pane with who set it' }
  return { ok: true, priority: { level: priority, ...(by ? { by } : {}), ...(why ? { why } : {}), at: now } }
}

/** "2nd" */
export function ordinal(n: number): string {
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'
  return `${n}${suffix}`
}

/** What a queued pane's place says after its level: "deadline 14:00Z (the agent)", "waited 12 min". */
export function slotLevelDetail(p: { why?: string; by?: string; waitedMs?: number; raised?: number }): string {
  const parts: string[] = []
  if (p.why) parts.push(p.by ? `${p.why} (${p.by})` : p.why)
  else if (p.by) parts.push(`set by ${p.by}`)
  if (p.raised && p.raised > 0 && p.waitedMs !== undefined) parts.push(`waited ${Math.floor(p.waitedMs / 60_000)} min`)
  return parts.join(' · ')
}
