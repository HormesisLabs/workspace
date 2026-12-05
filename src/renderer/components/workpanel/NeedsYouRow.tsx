import type React from 'react'
import { humanActions, type HumanAction } from '../../views/home/human-actions'
import type { WorkRow } from '../../views/home-work-model'
import { needsYouMeta, workAge } from './work-panel-model'
import { HomeIcon } from '../icons/HomeIcon'
import { judgeFileUrl } from '../judge/judge-model'
import { ProviderMark } from '../shared/ProviderMark'
import { useProviderOf } from '../../lib/provider-of'

/**
 * A Needs-you item in the approved sheet shape (§16.4, board 4): hand glyph ·
 * "‹Agent› needs approval: ‹action›" · age, then `project · group or run`
 * (never an internal reason; the tooltip keeps it). The
 * headline comes from the shared human-actions model, so the badge pop-out and
 * the Work panel always say the same thing. hr-icons' NeedsYouItem replaces
 * this through WorkPanel's `renderNeedsYou` slot when it lands.
 */

/** 341: `not-ask` is the one-click "Not a question" (teaches the classifier for that agent and kind). */
/** 375 r5: `mark-answered` closes an item whose asker could not be resumed (nothing typed in a pane ever closes it). */
/** 433: `enter-secret` / `decline-secret` answer a secret request (the masked dialog, or no), never in a pane. */
/** 438: `monitor-*` are a failing monitor's Pause / Snooze 2 h / Dismiss; `dismiss` closes an item with no pane to answer in. */
export type NeedsYouAction = 'approve' | 'decide' | 'answer' | 'not-ask' | 'mark-answered' | 'enter-secret' | 'decline-secret'
  | 'monitor-pause' | 'monitor-snooze' | 'monitor-dismiss' | 'dismiss'
  /** 478: open the agent that raised the item; never decides, answers or closes anything. */
  | 'go-to-agent'
  | `limit-recovery:${number}`
  /** 725: the grouped fresh-start item's buttons, in itemClears' order. */
  | `fresh-start:${number}`
  /** 519: Claude's terms screen: the row's terms answers in itemClears' order (this pane on / off, every pane on / off). */
  | `terms-accept:${number}`

/** The sheet's needs-you work glyph: a filled amber square with "!" (square
 *  family = work item, §3.3). hr-icons has no `needs` square yet; local until then. */
export function WorkNeedsGlyph({ size = 12 }: { size?: number }) {
  return <svg className="hi" data-icon="work-needs" data-tone="warn" width={size} height={size} viewBox="0 0 24 24" aria-hidden>
    <rect x={3} y={3} width={18} height={18} rx={3} fill="currentColor" stroke="none" />
    <path d="M12 7.5v5.5M12 16.5h.01" fill="none" stroke="rgb(var(--bg))" strokeWidth={2.6} strokeLinecap="round" />
  </svg>
}

/** The one human action a Needs-you row stands for. */
export function needsYouAction(row: WorkRow): HumanAction | undefined {
  return humanActions({ rows: [row], agents: [] })[0]
}

export function NeedsYouRow({ row, now, project }: { row: WorkRow; now: number; project?: string }) {
  const action = needsYouAction(row)
  const meta = needsYouMeta(row, project)
  const providerOf = useProviderOf()
  // 196: the owner's provider, from its pane (the row carries no kind of its own).
  const ownerProvider = row.owner ? providerOf(row.owner.paneId ?? row.owner.sessionId) : null
  const ownerMark = ownerProvider ? <ProviderMark provider={ownerProvider} className="pm-gap" /> : null
  // §14a: a decision is titled by its card; the agent is the secondary line.
  if (row.judgeCardId) {
    const who = [row.owner?.title, meta].filter(Boolean).join(' · ')
    return <>
      <span className="work-panel-glyph"><HomeIcon id="waits-human" size={16} tone="alert" /></span>
      <span className="work-panel-title home-work-task"><strong className="work-panel-headline">{row.task}</strong></span>
      <span className="work-panel-meta home-work-owner"><span>{row.owner?.title && ownerMark}{who}</span><time className="work-panel-age" title={row.at ? new Date(row.at).toLocaleString() : undefined}>{workAge(row.at, now)}</time></span>
      {row.judgeThumb && <span className="work-panel-thumb" aria-hidden><img src={judgeFileUrl(row.judgeThumb)} alt="" loading="lazy" /></span>}
    </>
  }
  return <>
    <span className="work-panel-glyph"><HomeIcon id="waits-human" size={16} tone="alert" /></span>
    <span className="work-panel-title home-work-task"><strong className="work-panel-headline">{action && action.kind !== 'hold' && ownerMark}{headlineParts(action?.text ?? row.task)}</strong></span>
    <time className="work-panel-age" title={row.at ? new Date(row.at).toLocaleString() : undefined}>{workAge(row.at, now)}</time>
    {meta && <span className="work-panel-meta home-work-owner" title={meta}><span>{meta}</span></span>}
  </>
}

/** "Nora needs approval: run npm test" → the verb phrase stays whole, the task
 *  after the colon carries the ellipsis (never a cut inside the verb). */
export function headlineParts(text: string): React.ReactNode {
  const i = text.indexOf(': ')
  if (i < 0) return <span className="work-panel-tail">{text}</span>
  return <><span className="work-panel-verb">{text.slice(0, i + 1)}</span><span className="work-panel-tail">{" " + text.slice(i + 2)}</span></>
}
