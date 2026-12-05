import { approveBlocked, judgeAttentionKey, judgeAwaitsFounder, judgeIncidentId, judgeNoticeChoices, judgeThumbnail, type JudgeCard, type JudgeChoiceKind, type JudgeChoices, type JudgePairSides } from '../../../shared/judge'
import type { WorkspaceNotification } from '../../stores/notificationCenter'

/**
 * Pure helpers behind the judge surfaces (viewer, Needs-you card, Decisions
 * list): keyboard → decision mapping, labels, URLs. No React, no DOM.
 */

/** hw-file:// URL for a snapshot path. Same shape Preview builds: the scheme
 *  is STANDARD so it needs a host (`local`); the real absolute path rides in
 *  the pathname with each segment encoded. */
export function judgeFileUrl(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  const withSlash = normalized.startsWith('/') ? normalized : `/${normalized}`
  return `hw-file://local${withSlash.split('/').map((seg) => encodeURIComponent(seg)).join('/')}`
}

/**
 * 284 (founder, 1 Oct: "before and after always look reversed"): what a pair side is called. A before/after pair always
 * says Before / After, with the author's label after it ("Before · release256"), so a label never stands in for the side.
 * A pair whose sides ARE the card's options (P-V5: "Release view" | "Hold view", linked by a choice or by a label that is
 * a pick option) is not a before/after and keeps its labels alone.
 */
export function pairSideTitle(which: 'before' | 'after', sides: JudgePairSides, choices: Pick<JudgeChoices, 'pick'> = { pick: [] }): { word: string | null; label: string | null } {
  const word = which === 'before' ? 'Before' : 'After'
  const label = (which === 'before' ? sides.beforeLabel : sides.afterLabel)?.trim() || null
  const options = sides.beforeChoice !== undefined || sides.afterChoice !== undefined
    || [sides.beforeLabel, sides.afterLabel].some(l => l !== undefined && choices.pick.includes(l))
  if (options) return label ? { word: null, label } : { word, label: null }
  return { word, label: label && label.toLowerCase() !== word.toLowerCase() ? label : null }
}

/**
 * 284-r2 (founder, 1 Oct: "when I slide to after I expect to see after"): the slider's position IS the share of the box showing
 * After. BEFORE is the track's left end and AFTER its right end, so pulling toward AFTER shows more After: After fills the box
 * left of the bar, Before the rest. It starts at the AFTER end (the proposed change is what the founder judges first).
 */
export const SLIDER_BEFORE_END = 0
export const SLIDER_AFTER_END = 100
export const SLIDER_START = SLIDER_AFTER_END
export const SLIDER_KEY_STEP = 5
/** The keys on the slider, in the track's direction: → / ↑ toward AFTER, ← / ↓ toward BEFORE, Home / End jump to an end. */
export function sliderKeyPos(pos: number, key: string): number | null {
  const clamp = (n: number) => Math.min(SLIDER_AFTER_END, Math.max(SLIDER_BEFORE_END, n))
  switch (key) {
    case 'ArrowRight': case 'ArrowUp': return clamp(pos + SLIDER_KEY_STEP)
    case 'ArrowLeft': case 'ArrowDown': return clamp(pos - SLIDER_KEY_STEP)
    case 'Home': return SLIDER_BEFORE_END
    case 'End': return SLIDER_AFTER_END
    default: return null
  }
}

/**
 * 284-r3 (PM P2): the bar runs across the PICTURES, not the box. Both pictures are drawn object-fit:contain in one box, so a
 * picture of another shape leaves empty bands beside it, and a bar mapped to the box moved through the bands with nothing
 * changing on screen. The span is the union of the two pictures' drawn widths (centred, like object-position:center), in px
 * from the box's left edge; null until the box and at least one picture have a size (the bar then maps to the box).
 */
export interface SliderSize { w: number; h: number }
export function sliderContentSpan(box: SliderSize, pictures: Array<SliderSize | null | undefined>): { left: number; width: number } | null {
  if (!(box.w > 0 && box.h > 0)) return null
  let left = Infinity, right = -Infinity
  for (const p of pictures) {
    if (!p || !(p.w > 0 && p.h > 0)) continue
    const drawn = p.w * Math.min(box.w / p.w, box.h / p.h)
    left = Math.min(left, (box.w - drawn) / 2)
    right = Math.max(right, (box.w + drawn) / 2)
  }
  return right > left ? { left, width: right - left } : null
}
/** Where the bar is, in px from the box's left edge: `pos` percent of the way across the pictures. */
export function sliderSplitPx(span: { left: number; width: number }, pos: number): number {
  return span.left + span.width * pos / 100
}

export type JudgeIntent = { choice: 'approve' } | { choice: 'reject' } | { choice: 'pick'; pick: string } | { choice: 'answer' }

export interface JudgeKeyState {
  /** Index into `card.choices.pick` the arrows have highlighted; -1 = none. */
  highlighted: number
}

export type JudgeKeyResult =
  | { kind: 'decide'; intent: JudgeIntent }
  | { kind: 'highlight'; highlighted: number }
  | { kind: 'close' }
  | { kind: 'focus-comment' }
  | { kind: 'none' }

/**
 * Keyboard contract (spec): ←/→ move between pick options, ↵ approves — or
 * confirms the highlighted pick. Esc closes. R only focuses the comment box:
 * a reject is final and usually carries a comment, so it is the button, never
 * one keystroke.
 *
 * Two guards (U2): ↵ never approves once a comment has been typed — a comment
 * most often belongs to a rejection, so the choice must be explicit (the
 * buttons, or a highlighted pick); and from inside the comment box ⌘/Ctrl+↵
 * submits only an explicitly highlighted pick, otherwise nothing.
 */
export function judgeKey(card: JudgeCard, state: JudgeKeyState, ev: { key: string; metaKey?: boolean; ctrlKey?: boolean; inComment: boolean; commentTyped?: boolean }): JudgeKeyResult {
  if (ev.key === 'Escape') return { kind: 'close' }
  const pick = card.choices.pick
  const open = card.state === 'pending'
  const highlightedPick = state.highlighted >= 0 ? pick[state.highlighted] : undefined
  if (ev.inComment) {
    if (open && ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey) && highlightedPick !== undefined) return { kind: 'decide', intent: { choice: 'pick', pick: highlightedPick } }
    return { kind: 'none' }
  }
  if (!open) return { kind: 'none' }
  if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
    if (!pick.length) return { kind: 'none' }
    if (pick.length === 2 && state.highlighted < 0) return { kind: 'highlight', highlighted: ev.key === 'ArrowLeft' ? 0 : 1 }
    const next = state.highlighted < 0 ? (ev.key === 'ArrowLeft' ? pick.length - 1 : 0) : (state.highlighted + (ev.key === 'ArrowLeft' ? -1 : 1) + pick.length) % pick.length
    return { kind: 'highlight', highlighted: next }
  }
  if (ev.key === 'Enter') {
    if (highlightedPick !== undefined) return { kind: 'decide', intent: { choice: 'pick', pick: highlightedPick } }
    // 226: ↵ never approves blind (a command that could not be named).
    if (card.choices.approve && !ev.commentTyped && !approveBlocked(card)) return { kind: 'decide', intent: { choice: 'approve' } }
    return { kind: 'none' }
  }
  if (ev.key === 'r' || ev.key === 'R') return { kind: 'focus-comment' }
  return { kind: 'none' }
}

/**
 * Replay (U1): the Needs-you notice for a pending card, rebuilt from the
 * durable store on renderer hydrate — the live notice is in-memory and dies
 * with a reload or restart. Same attentionKey and incidentId as the live post
 * so main's resolve clears it and a late live post folds into it; marked
 * `delivery: 'replay'`, never a native re-notification.
 */
export function judgeReplayNotification(card: JudgeCard, now: number): WorkspaceNotification {
  const p = card.provenance
  return {
    id: `judge-replay-${card.id}`,
    severity: 'warn',
    title: `${p.agentName ?? (p.sessionId ? `Session ${p.sessionId.slice(0, 8)}` : 'Unnamed agent')} needs your answer: needs a decision: ${card.question}`,
    detail: `${card.title} · v${card.version} · ${judgeNoticeChoices(card).join(' · ')}`,
    actions: [{ label: 'Judge…', action: `judge:open:${card.id}`, accent: true }],
    createdAt: now,
    pending: true,
    quiet: true,
    attentionKey: judgeAttentionKey(card),
    intendedResponder: { kind: 'human', basis: 'explicit-escalation', reason: card.question },
    agentNotice: { kind: 'question', incidentId: judgeIncidentId(card.id), paneId: p.paneId ?? undefined, sessionId: p.sessionId ?? undefined, runId: p.runId ?? undefined, nodeId: p.nodeId ?? undefined, delivery: 'replay', humanRequest: { basis: 'explicit-escalation', reason: card.question } },
    source: { domainId: p.projectId ?? undefined, tabId: p.tabId ?? undefined, domainName: p.projectName ?? undefined, tabName: p.agentName ?? undefined },
    judge: { cardId: card.id, version: card.version, thumbnail: judgeThumbnailPath(card), choices: judgeNoticeChoices(card) },
  }
}

/** 563: one rule with main's notice and the Work row (shared judgeThumbnail): never a video file. */
export function judgeThumbnailPath(card: JudgeCard): string | undefined {
  return judgeThumbnail(card)
}

/** Which pending cards still need a notice: not already pending under the
 *  same attentionKey (a live post, or an earlier hydrate). */
export function judgeCardsToReplay(cards: JudgeCard[], pending: Array<Pick<WorkspaceNotification, 'attentionKey'>>): JudgeCard[] {
  const have = new Set(pending.map(n => n.attentionKey).filter(Boolean))
  return cards.filter(c => judgeAwaitsFounder(c) && !have.has(judgeAttentionKey(c)))
}

/** Withdrawals retain the durable expired state; the audit distinguishes them from a timeout. */
export function judgeRetirementLabel(card: Pick<JudgeCard, 'state'> & Partial<Pick<JudgeCard, 'audit'>>): string | null {
  if (card.state === 'superseded') return 'Superseded'
  if (card.state !== 'expired') return null
  const expiry = [...(card.audit ?? [])].reverse().find(a => a.event === 'expired')
  const detail = expiry?.detail
  return detail?.startsWith('withdrawn: ') ? `Withdrawn · ${detail.slice('withdrawn: '.length)}` : 'Expired'
}

/** Human phrasing of the result, for the banner and the Decisions rows. */
export function judgeOutcomeLabel(card: JudgeCard): string {
  const base = (() => {
    switch (card.state) {
      case 'pending': return 'Waiting for you'
      case 'approved': return 'Approved'
      case 'rejected': return 'Rejected'
      case 'picked': return `Picked ${card.decision?.pick ?? ''}`.trim()
      case 'answered': return 'Answered in text'
      case 'superseded':
      case 'expired': return judgeRetirementLabel(card)!
    }
  })()
  // A decided card that a newer version replaced is history: say so, since
  // its approval no longer passes a gate (R4).
  return card.supersededBy && card.state !== 'superseded' ? `${base} · superseded by a newer version` : base
}

export function judgeDeliveryLabel(card: JudgeCard): string | null {
  if (card.state === 'pending' || (!card.decision && judgeRetirementLabel(card))) return null
  switch (card.delivery.state) {
    case 'acknowledged': return 'Agent acknowledged'
    case 'typed': return `Reply sent to ${card.provenance.agentName ?? 'the agent'}`
    case 'hook': return `Reply handed to ${card.provenance.agentName ?? 'the agent'} at its hook boundary`
    case 'inbox': return `Reply in ${card.provenance.agentName ?? 'the agent'}'s inbox${card.delivery.detail?.includes('waiting') ? ' — composer in use; it goes in at the next hook or your click' : ''}`
    case 'parked': return `Reply waiting: ${card.delivery.detail ?? 'agent not reachable'}`
    case 'none': return 'Reply not sent yet'
  }
}

export function shortHead(head: string | null | undefined): string | null {
  return head ? head.slice(0, 7) : null
}

/** The commit line: `main @ abc1234 · dirty`. */
export function judgeGitLabel(card: JudgeCard): string | null {
  const g = card.provenance.git
  if (!g) return null
  const parts = [g.branch ?? 'detached']
  const head = shortHead(g.head)
  if (head) parts.push(`@ ${head}`)
  return `${parts.join(' ')}${g.dirty ? ' · dirty' : ''}`
}

export function judgeChoiceKindLabel(kind: JudgeChoiceKind, pick?: string): string {
  return kind === 'approve' ? 'Approve' : kind === 'reject' ? 'Reject' : kind === 'answer' ? 'Answer' : pick ?? 'Pick'
}

/**
 * 359: compare mode draws every option's picture at ONE scale, so a bigger render never looks better only because it is drawn
 * bigger: the largest scale at which each picture fits its cell, never enlarged past 100 %. Null until every picture's size
 * and the cell are known (the cells then fit each picture on its own).
 */
export function compareScale(cell: SliderSize, pictures: Array<SliderSize | null | undefined>): number | null {
  if (!(cell.w > 0 && cell.h > 0) || !pictures.length) return null
  let k = 1
  for (const p of pictures) {
    if (!p || !(p.w > 0 && p.h > 0)) return null
    k = Math.min(k, cell.w / p.w, cell.h / p.h)
  }
  return k
}
