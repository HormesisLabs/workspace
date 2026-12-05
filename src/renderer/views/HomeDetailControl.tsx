import type { MouseEventHandler, ReactNode } from 'react'
import { useId } from 'react'
import './home-detail-controls.css'

/** One labelled disclosure for Home cards and detail panels. The state turns the
 *  chevron, never the footprint, and the name always says what a click does. */
export function HomeDetailControl({ expanded, onClick, controls, className = '' }: {
  expanded?: boolean; onClick: MouseEventHandler<HTMLButtonElement>
  /** Id of the region this control discloses, when it is on the page. */
  controls?: string; className?: string
}) {
  const action = expanded ? 'Collapse details' : 'Expand details'
  return <button type="button" className={`home-detail-control ${className}`.trim()} aria-label={action} aria-expanded={!!expanded} aria-controls={controls} title={action} data-home-control onClick={onClick}>
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden><path d="m4 6 4 4 4-4" /></svg>
    <span>Details</span>
  </button>
}

/** Card chrome: a title, one state line carrying the wait reason, and a Details
 *  body. The reason lives in the state line only; the body never repeats it. */
export function HomeDetailCard({ title, state, reason, meta, expanded, onToggle, children, actions, className = '' }: {
  title: ReactNode; state: string; reason?: string; meta?: ReactNode
  expanded: boolean; onToggle: () => void
  /** The Details body. Without it the card has no disclosure. */
  children?: ReactNode
  actions?: ReactNode; className?: string
}) {
  const body = useId()
  return <article className={`home-detail-card ${className}`.trim()} data-expanded={expanded}>
    <header className="home-detail-card-header">
      <div className="home-detail-card-title">{title}</div>
      <span className="home-detail-header-actions">{actions}{children !== undefined && <HomeDetailControl expanded={expanded} controls={body} onClick={onToggle} />}</span>
    </header>
    <p className="home-detail-card-state">{state}{reason ? <span className="home-detail-card-reason"> · {reason}</span> : null}</p>
    {meta && <div className="home-detail-card-meta">{meta}</div>}
    {children !== undefined && <div id={body} className="home-detail-card-body" hidden={!expanded}>{children}</div>}
  </article>
}
