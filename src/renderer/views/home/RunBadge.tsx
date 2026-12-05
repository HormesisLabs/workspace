import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AgentGraphIcon } from '../../components/shared/Icons'
import { STEP_LABEL, durationShort, type RunBadgeModel, type RunGlyph as RunGlyphModel, type RunStep } from '../home-run-badges'
import './home-run-badge.css'

/** Most steps a pipeline draws before its middle compresses into one sliver (GUIDELINES §3.9). */
export const PIPELINE_MAX = 7

/** First 3 and last 3 steps around a sliver standing for the rest, so the chain length never changes the badge width beyond 7 slots. */
export function pipelineSlots(steps: RunStep[]): Array<RunStep | { hidden: RunStep[] }> {
  if (steps.length <= PIPELINE_MAX) return steps
  return [...steps.slice(0, 3), { hidden: steps.slice(3, -3) }, ...steps.slice(-3)]
}

function Pipeline({ steps, names }: { steps: RunStep[]; names?: boolean }) {
  return <span className="home-run-pipeline" data-names={names || undefined}>
    {pipelineSlots(steps).map((slot, i) => 'hidden' in slot
      ? <span key={`more-${i}`} className="home-run-step home-run-step-sliver" title={slot.hidden.map(s => `${s.name} · ${STEP_LABEL[s.state]}`).join('\n')} aria-label={`${slot.hidden.length} more steps`} />
      : <span key={slot.id} className="home-run-step-slot">
        <span className="home-run-step" data-step={slot.state} title={`${slot.name} · ${STEP_LABEL[slot.state]}${slot.checks ? ` · checks ${slot.checks}` : ''}`} aria-label={`${slot.name}, ${STEP_LABEL[slot.state]}`} />
        {names && <span className="home-run-step-name">{slot.name}</span>}
      </span>)}
  </span>
}

const summary = (b: RunBadgeModel) => [
  `Run ${b.title}`,
  `${b.steps.filter(s => s.state === 'passed').length} of ${b.steps.length} steps passed`,
  b.needsYou ? `${b.needsYou} need${b.needsYou === 1 ? 's' : ''} you` : '',
  b.waiting ? `${b.waiting} waiting on an agent` : '',
].filter(Boolean).join(', ')

/** One run as the §3.9 card, used only inside the pop-out (never as a map card). */
function RunDetail({ badge, onOpen }: { badge: RunBadgeModel; onOpen: (runId: string) => void }) {
  const longer = badge.usualMs && badge.elapsedMs && badge.elapsedMs > badge.usualMs * 1.5
  return <li className="home-run-detail" data-needs-you={badge.needsYou > 0 || undefined}>
    <header className="home-run-detail-head">
      <AgentGraphIcon size="sm" aria-hidden />
      <strong title={badge.graph}>{badge.title}</strong>
      {badge.owner && <span className="home-run-owner" title={`Run by ${badge.owner.title}`} aria-label={`Run by ${badge.owner.title}`}>{badge.owner.title.trim().slice(0, 2).toUpperCase()}</span>}
      {badge.needsYou > 0 && <span className="home-run-needs" aria-label={`${badge.needsYou} need${badge.needsYou === 1 ? 's' : ''} you`} title="Needs you">{badge.needsYou}</span>}
    </header>
    <Pipeline steps={badge.steps} names />
    {badge.elapsedMs !== undefined && <p className="home-run-time" data-longer={longer || undefined} title={longer ? 'Longer than usual' : undefined}>
      <svg className="home-run-timer" viewBox="0 0 16 16" aria-hidden><circle cx="8" cy="9" r="5.5" /><path d="M8 9V6.5M6.5 2h3" /></svg>
      {durationShort(badge.elapsedMs)}{badge.usualMs ? ` · usually ${durationShort(badge.usualMs)}` : ''}
    </p>}
    <button type="button" className="home-inline-action" onClick={() => onOpen(badge.runId)}>Open run</button>
  </li>
}

/**
 * The run badge on an owner's card: graph glyph, mini pipeline, needs-you count.
 * Several runs share one badge (the newest pipeline plus a count), so the card
 * never grows or reflows. Click opens the pop-out in the screen layer.
 */
export function RunBadge({ badges, onOpen }: { badges: RunBadgeModel[] | undefined; onOpen: (runId: string) => void }) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const popout = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<{ left: number; top: number }>()
  const id = useId()
  useLayoutEffect(() => {
    if (!open || !button.current) return
    const r = button.current.getBoundingClientRect()
    setAt({ left: Math.max(8, Math.min(r.left, window.innerWidth - 328)), top: r.bottom + 6 })
  }, [open])
  useEffect(() => {
    if (!open) return
    const outside = (e: Event) => { if (!popout.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); button.current?.focus() } }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('wheel', outside, true)
    window.addEventListener('keydown', key)
    return () => { window.removeEventListener('pointerdown', outside, true); window.removeEventListener('wheel', outside, true); window.removeEventListener('keydown', key) }
  }, [open])
  if (!badges?.length) return null
  const lead = badges[0]
  const needsYou = badges.reduce((n, b) => n + b.needsYou, 0)
  const label = badges.length === 1 ? summary(lead) : `${badges.length} runs, ${needsYou ? `${needsYou} need you, ` : ''}newest ${summary(lead)}`
  return <>
    <button ref={button} type="button" className="home-run-badge" data-home-control data-needs-you={needsYou > 0 || undefined}
      aria-label={label} title={label} aria-expanded={open} aria-controls={open ? id : undefined}
      onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); setOpen(!open) }} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation() }}>
      <AgentGraphIcon size="xs" aria-hidden />
      <Pipeline steps={lead.steps} />
      {badges.length > 1 && <span className="home-run-badge-count" aria-hidden>{badges.length}</span>}
      {needsYou > 0 && <span className="home-run-needs" aria-hidden>{needsYou}</span>}
    </button>
    {open && at && createPortal(<div ref={popout} id={id} role="dialog" aria-label={badges.length === 1 ? `Run ${lead.title}` : `${badges.length} runs`} className="home-run-popout" style={{ left: at.left, top: at.top }}
      // A portal still bubbles React events to the host card: keep clicks and keys inside the pop-out.
      onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()} onKeyDown={e => { if (e.key !== 'Escape') e.stopPropagation() }} onWheel={e => e.stopPropagation()}>
      <ul>{badges.map(b => <RunDetail key={b.runId} badge={b} onOpen={runId => { setOpen(false); onOpen(runId) }} />)}</ul>
    </div>, document.body)}
  </>
}

/** A node agent's mark: it is doing one step of an in-progress run.
 *  `reserve` (C3, fix-C r2): with no glyph, draw the EMPTY slot, the same width as the glyph, so the name after it never moves
 *  when a run step ends. The card's width already reserves it (`RUN_GLYPH_SLOT`); this makes the name row reserve it too, so a
 *  step ending changes paint only (A1). */
export function RunGlyph({ glyph, reserve = false }: { glyph: RunGlyphModel | undefined; reserve?: boolean }) {
  if (!glyph) return reserve ? <span className="home-run-glyph" data-empty="" aria-hidden /> : null
  const text = `Step ${glyph.nodeId.replace(/_/g, ' ')} of ${glyph.title}`
  return <span className="home-run-glyph" role="img" aria-label={text} title={text}><AgentGraphIcon size="xs" aria-hidden /></span>
}
