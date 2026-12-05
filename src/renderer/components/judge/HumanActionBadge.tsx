/**
 * Human-action badge (Home interaction system §3.8): "how many things are
 * waiting on me". A filled alert pill with a hand glyph and a count, centred
 * on the owner's top-right corner, inset 4 px. Counts pending HUMAN actions
 * only — permissions, questions, escalations, judge cards — never activity.
 * Drawn as SVG so it rides on the map tile above everything else; with 0
 * pending there is no badge (never a "0").
 */
import { HandIcon } from '../shared/Icons'

export const HUMAN_BADGE_H = 18

export function HumanActionBadge({ x, y, count, label, onClick }: {
  /** Owner's top-right corner, world coordinates. */
  x: number
  y: number
  count: number
  /** Tooltip / aria sentence, e.g. "3 things need you: 2 approvals, 1 question". */
  label?: string
  onClick?: () => void
}) {
  if (count <= 0) return null
  const text = count > 99 ? '99+' : String(count)
  const w = HUMAN_BADGE_H + 8 + text.length * 6.5
  const aria = label ?? `${count} thing${count === 1 ? '' : 's'} need${count === 1 ? 's' : ''} you`
  return (
    <g className="home-human-badge" data-home-control transform={`translate(${x - w + 4}, ${y + 4})`} role="button" tabIndex={0} aria-label={`${aria}. Press Enter to list them.`}
      onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onClick?.() }} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onClick?.() } }}>
      <title>{aria}</title>
      <rect x={0} y={-HUMAN_BADGE_H / 2} width={w} height={HUMAN_BADGE_H} rx={HUMAN_BADGE_H / 2} />
      <HandIcon size="xs" x={4} y={-6} strokeWidth={2.2} className="home-human-badge-hand" />
      <text x={HUMAN_BADGE_H + 1} y={0} dominantBaseline="central" fontSize={11} fontWeight={600} className="home-human-badge-count">{text}</text>
    </g>
  )
}
