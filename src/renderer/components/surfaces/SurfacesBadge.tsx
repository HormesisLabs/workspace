import type { ViewerKind } from '../../../shared/surfaces'
import { ActivityIcon, FileTextIcon, ImageIcon, JudgeIcon, SurfaceIcon, TableIcon } from '../shared/Icons'
import { MapGlyph } from '../../views/home/MapGlyph'
import { iconPx } from '../../views/home/icon-floor'

/**
 * The surfaces affordance on a map tile (Home §18.2 `surface`: a window with an arrow). card-icons r5 (GAPS 18,
 * founder on 163: 40 px tiles floating over chips): it is a GLYPH in the owner's corner slot, never a tile — a
 * 14 px window on the chip's right end or the card's bottom-right, inside the owner, screen-constant; the unseen
 * count is a small numeral before it, in the accent. The hover carries the count in words. Hidden when the agent
 * has published nothing.
 */
/** The glyph's design size on screen; its box is one step larger so the drawn window (16/24) holds the 10 px floor. */
export const SURFACES_CORNER_PX = 14
export const SURFACES_GLYPH = iconPx('surfaces', SURFACES_CORNER_PX, 1)
const COUNT_FONT = 10, COUNT_CHAR = 6, COUNT_GAP = 2
/** Screen px the glyph (and its count) take, so a chip's name gives way (§11a: only the name gives way). */
export function surfacesSlotPx(total: number, unseen: number): number {
  if (total <= 0) return 0
  const text = countText(unseen)
  return SURFACES_GLYPH + (text ? text.length * COUNT_CHAR + COUNT_GAP : 0)
}
/** 316: the width the badge PAINTS on a card (its own units, before its scale): the count, its gap, the glyph, and the ring's
 *  1 px past the glyph on the right. A bold 10-px digit is up to 7 px wide: at 6 the reserve came up 1.4 px short of "19",
 *  and the row ran into it ("2 tasks19"). The badge's `x` (the glyph's right edge) is then 1 px in from the painted right. */
export function surfacesPaintedPx(total: number, unseen: number): number {
  if (total <= 0) return 0
  const text = countText(unseen)
  return SURFACES_GLYPH + 1 + (text ? text.length * 7 + COUNT_GAP : 0)
}
const countText = (unseen: number) => (unseen > 99 ? '99+' : unseen > 0 ? String(unseen) : '')
/** 332 · on a CARD the badge is the one card chip's content (index.css `--card-icon`, `--chip-*`): a 12-px icon box (the
 *  window's viewBox cut to its 20-unit frame so its ink is 10.8 px, over the §11a 10-px floor), then 3 px, then the unseen count
 *  in the meta tier at the row's text multiplier `k`: icon then count like every other counter (281 mock .chip; Codex #6). */
export const SURFACES_CARD = { icon: 12, gap: 3, count: 10.5, viewBox: '2 2 20 20' } as const
/** The card chip's height (Badges.tsx `CARD_CHIP_H`, index.css `--chip-h`). */
const CARD_CHIP_FRAME = 18
/** The width the card badge PAINTS (its own units): icon, then gap and count when there is one, plus the ring's 1 px. */
export function surfacesCardPx(total: number, unseen: number, k = 1): number {
  if (total <= 0) return 0
  const text = countText(unseen)
  return SURFACES_CARD.icon + 1 + (text ? SURFACES_CARD.gap + text.length * SURFACES_CARD.count * k * .67 : 0)
}

export function SurfacesBadge({ x, y, total, unseen, label, open = false, onClick, cardK }: {
  /** 332: draw as the card chip (`SURFACES_CARD`): `x` is then the PAINTED right end (405: the count's), the count last. */
  cardK?: number
  /** The slot's RIGHT edge at its vertical centre, in the units of the enclosing screen-constant group: the glyph sits
   *  just left of it, the count before the glyph. */
  x: number
  y: number
  total: number
  unseen: number
  label?: string
  /** The popover for this card is open (152 §7). */
  open?: boolean
  onClick?: (rect: DOMRect | null, el: Element) => void
}) {
  if (total <= 0) return null
  const text = countText(unseen)
  const aria = label ?? `${total} surface${total === 1 ? '' : 's'}${unseen ? `, ${unseen} unseen` : ''}`
  const fire = (el: Element) => onClick?.(el.getBoundingClientRect(), el)
  const g = SURFACES_GLYPH
  if (cardK) {
    const c = SURFACES_CARD, w = surfacesCardPx(total, unseen, cardK) - 1, gx = x - w + c.icon / 2
    return (
      <g className="home-surfaces-badge" data-card-chip="" data-home-control data-unseen={unseen > 0} data-open={open || undefined} aria-expanded={open} transform={`translate(${gx}, ${y})`} role="button" tabIndex={0} aria-label={`${aria}. Press Enter to open.`}
        onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); fire(e.currentTarget) }} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); fire(e.currentTarget) } }}>
        <title>{aria}</title>
        {/* The chip's 18-unit frame (bare skin: unpainted), so it is one height with every chip on the row and its hit area. */}
        <rect className="home-surfaces-badge-frame" x={-c.icon / 2} y={-CARD_CHIP_FRAME / 2} width={w} height={CARD_CHIP_FRAME} fill="transparent" />
        <circle className="home-surfaces-badge-ring" r={c.icon / 2 + 1} />
        <MapGlyph icon={SurfaceIcon} size={c.icon} x={-c.icon / 2} y={-c.icon / 2} viewBox={c.viewBox} className="home-surfaces-badge-icon" />
        {text && <text x={c.icon / 2 + c.gap} y={0} dominantBaseline="central" fontSize={c.count * cardK} fontWeight={600} className="home-surfaces-badge-count">{text}</text>}
      </g>
    )
  }
  return (
    <g className="home-surfaces-badge" data-home-control data-unseen={unseen > 0} data-open={open || undefined} aria-expanded={open} transform={`translate(${x - g / 2}, ${y})`} role="button" tabIndex={0} aria-label={`${aria}. Press Enter to open.`}
      onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); fire(e.currentTarget) }} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); fire(e.currentTarget) } }}>
      <title>{aria}</title>
      {/* The hit area and the open ring: the glyph's own circle, nothing wider. */}
      <circle className="home-surfaces-badge-ring" r={g / 2 + 1} />
      {/* Sized by attribute (MapGlyph): a bare icon inside the world SVG takes the whole map (founder.151). */}
      <MapGlyph icon={SurfaceIcon} size={g} x={-g / 2} y={-g / 2} className="home-surfaces-badge-icon" />
      {text && <text x={-g / 2 - COUNT_GAP} y={0} textAnchor="end" dominantBaseline="central" fontSize={COUNT_FONT} fontWeight={600} className="home-surfaces-badge-count">{text}</text>}
    </g>
  )
}

/** Kind glyph for lists (§18.2: document · media · table · live · interactive). */
export function SurfaceKindIcon({ kind }: { kind: ViewerKind }) {
  const props = { size: 'sm' as const, className: 'surfaces-kind', 'aria-label': kind, role: 'img' }
  switch (kind) {
    case 'document': return <FileTextIcon {...props} />
    case 'media': return <ImageIcon {...props} />
    case 'table': return <TableIcon {...props} />
    case 'live': return <ActivityIcon {...props} />
    case 'interactive': return <JudgeIcon {...props} />
  }
}
