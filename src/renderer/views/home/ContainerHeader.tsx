import { Children, type ReactNode } from 'react'
import { HEADER_GAP, headerPresentation } from './header-content'
import './container.css'
import './header-row.css'

export type ContainerLevel = 'project' | 'group' | 'run'

/** The six-dot move grip: the header's LAST slot (Addendum 9). Its space is always reserved; it shows on hover, focus or selection. */
export const HeaderGrip = () => <span className="home-header-grip" aria-hidden title="Drag to move"><svg width="16" height="24" viewBox="0 0 16 24">{[5, 11].flatMap(x => [7, 12, 17].map(y => <circle key={`${x}:${y}`} cx={x} cy={y} r={1.4} />))}</svg></span>

/** Link icon + count: how many members of this container relate to the selection (Addendum 10; no outline or strip). */
export function RelatedCount({ count }: { count?: number }) {
  if (!count) return null
  const label = `${count} member${count === 1 ? '' : 's'} related to the selection`
  return <span className="home-related-count" role="img" aria-label={label} title={label}>
    <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden><path d="M6.5 9.5l3-3M7 4.5l1-1a2.8 2.8 0 0 1 4 4l-1 1M9 11.5l-1 1a2.8 2.8 0 0 1-4-4l1-1" /></svg>{count}
  </span>
}

/**
 * One container primitive (project · group · run): the header is the FIRST ROW of the container's single rounded shape,
 * never a strip or box inside it. Slots, left → right (GUIDELINES §3.1):
 *   1 level anchor: the project's icon (projects never collapse) or the group's / run's chevron
 *   2 title + icon counts + extra (children; kept verbatim by other lanes)
 *   4 related-to-selection count
 *   N grip, always last
 * `className` keeps the existing header class so hit testing, fuzz selectors and gestures are unchanged.
 */
export function ContainerHeader({ level, collapsed = false, className, style, related, hs = 1, width, height, zoom = 1, children, always, ...data }: {
  /** 368 r6: a control the header shows whatever its size (never hidden with the optional metadata): before the grip. */
  always?: ReactNode
  level: ContainerLevel
  /** The header scale (HW#109): every element of the row is sized from it (header-row.css `--hs`). */
  hs?: number
  width?: number
  height?: number
  zoom?: number
  collapsed?: boolean
  className: string
  style?: React.CSSProperties
  related?: number
  children: ReactNode
  /** hr-lod: title-size state (`data-lod-counts`, `data-lod-title`) for the strip's CSS. */
  'data-lod-counts'?: boolean
  'data-lod-title'?: 'short'
  /** hr-live-2 §2: a group with saved members still to arrive; `data-skeleton` while none has (counts and badges hidden, never a 0). */
  'data-skeleton'?: ''
  'data-pending'?: number
}) {
  const plan = width != null && height != null ? headerPresentation(width, height, zoom, level === 'project') : undefined
  const parts = Children.toArray(children)
  const vars = plan ? { '--header-font': `${plan.font}px`, '--header-icon': `${plan.icon}px`, '--header-line': `${plan.titleLine}px`, '--header-control': `${plan.control}px`, ...(plan.meta != null ? { '--header-meta': `${plan.meta}px` } : {}), '--header-gap': `${HEADER_GAP}px`, '--header-height': `${height}px` } : {}
  return <div className={className} data-level={level} data-container-header data-polish={plan ? '' : undefined} data-header-metadata={plan?.metadata} data-header-reveal={plan?.reveal} data-collapsed={level === 'project' ? undefined : collapsed} style={{ ...style, height: height ?? style?.height, ...vars, ['--hs' as string]: hs }} {...data}>
    {/* 201: a project's header is ONE row at the band's top — identity, then tallies / pills / related, then the grip —
        whatever the band's height; the metadata never moves to a row of its own. */}
    {level === 'project' && plan ? <div className="home-header-title-line">
      {parts[0]}
      {plan.metadata && <span className="home-header-meta">{parts.slice(1)}<RelatedCount count={related}/></span>}
      {always}
      <HeaderGrip />
    </div> : <>{children}{(!plan || plan.metadata) && <RelatedCount count={related} />}{always}<HeaderGrip /></>}
  </div>
}
