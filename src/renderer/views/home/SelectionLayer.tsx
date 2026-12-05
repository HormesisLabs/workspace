import { NO_INSETS, type Insets } from './chrome-insets'
import type { Relation, RelationKind } from './selection-states'
import { CONTAINER_RADIUS } from './selection-states'
import './selection.css'
import { CARD_CHROME_INSET_PX, CARD_CONTENT_INSETS, RELATION_DISC_OF_ICON, relationGlyphPx, relationInsetPx } from './card-interior'
export { relationGlyphPx } from './card-interior'

export interface SelectionFrame { key: string; itemKey: string; kind?: string; box: { left: number; top: number; right: number; bottom: number } }
export interface RelatedMark { chromeInsets?: Insets; id: string; key: string; box: { left: number; top: number; right: number; bottom: number }; relations: Relation[]; container: boolean
  /** 191: the icon-row slot a full card reserved for this mark (world centre, painted disc in screen px). Absent → the corner slot. */
  row?: { x: number; y: number; px: number }
  /** 317 r2: an agent card's mark reserves nothing on the card. It is centred on the card's top edge at its content's right
   *  edge, sized so its inner half fits the top inset every card keeps, so selecting a neighbour never moves a row. */
  edge?: boolean }

const ICON: Record<RelationKind, string> = {
  'sends-to': 'M5 11 11 5M6.5 5H11v4.5',
  'receives-from': 'M11 5 5 11M9.5 11H5V6.5',
  messages: 'M4 6h8M9.5 3.5 12 6 9.5 8.5M12 10H4M6.5 7.5 4 10l2.5 2.5',
  reviews: 'M1.8 8S4 4 8 4s6.2 4 6.2 4-.6 1.1-1.8 2.2M9.5 12.5l1.5 1.5 3-3',
  'reviewed-by': 'M1.8 8S4 4 8 4s6.2 4 6.2 4-.6 1.1-1.8 2.2M9.5 12.5l1.5 1.5 3-3',
  blocks: 'M5.5 2h5L14 5.5v5L10.5 14h-5L2 10.5v-5zM5.5 8h5M8.5 6l2 2-2 2',
  'blocked-by': 'M4 2h8M4 14h8M5 2v2.5L8 8l3-3.5V2M5 14v-2.5L8 8l3 3.5V14',
  'depends-on': 'M6.5 9.5l3-3M7 4.5l1-1a2.8 2.8 0 0 1 4 4l-1 1M9 11.5l-1 1a2.8 2.8 0 0 1-4-4l1-1',
  'needed-by': 'M6.5 9.5l3-3M7 4.5l1-1a2.8 2.8 0 0 1 4 4l-1 1M9 11.5l-1 1a2.8 2.8 0 0 1-4-4l1-1',
  coordinates: 'M2.5 5.5 5 8l3-4.5L11 8l2.5-2.5-1 7h-9z',
  'coordinated-by': 'M2.5 5.5 5 8l3-4.5L11 8l2.5-2.5-1 7h-9z',
}

/** 471: the same relation glyph in a permanent HTML row slot, never in the card inset. */
export function CardRelation({ relations, itemKey }: { relations?: Relation[]; itemKey: string }) {
  const sentence = relations?.map(r => r.sentence).join(' · ')
  return <span className="home-card-relation-slot" data-related-key={relations?.length ? itemKey : undefined} title={sentence}>
    {!!relations?.length && <svg className="home-relation-row-icon" data-slot="row" width="12" height="12" viewBox="0 0 16 16" role="img" aria-label={sentence}><path d={ICON[relations[0].kind]} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>}
  </span>
}

/** The relation glyph's screen size: .6 × the object's screen height, between the 10 px icon floor and 16 px. Pure, for tests. */


const radiusOf = (kind: string | undefined) => CONTAINER_RADIUS[kind as keyof typeof CONTAINER_RADIUS] ?? CONTAINER_RADIUS.card
/** The ring sits this many SCREEN px outside the painted rect (GAPS 9: 4 px, 1.5 px stroke); its radius is the shape's radius + the same. */
export const RING_OUTSET_PX = 4
/** The dashed set box around a multi-selection sits this far outside the union of its rings. */
export const SET_BOX_PX = 8
const MARK_HALF_PX = 7
/** 424: the ring's stroke (selection.css), in screen px. */
export const RING_STROKE_PX = 2.5
/** 424 r2: the tucked tick is this half-size, and its centre sits this far inside the ring's corner on both axes, which
 *  puts its outer edge on the ring's outer edge (half the stroke outside the ring's line). */
export const MARK_TUCKED_HALF_PX = 4
export const MARK_TUCK_PX = MARK_TUCKED_HALF_PX - RING_STROKE_PX / 2
export interface SelectionOccupied { key: string; box: SelectionFrame['box'] }
export function selectionMarkFits(box: SelectionFrame['box'], itemKey: string, occupied: readonly SelectionOccupied[], zoom: number): boolean {
  const k = 1 / zoom, x = box.left - RING_OUTSET_PX*k, y = box.top - RING_OUTSET_PX*k
  const half = (MARK_HALF_PX + 1)*k // complete paint, plus one screen pixel of clearance
  return !occupied.some(o => o.key !== itemKey && x-half < o.box.right && x+half > o.box.left && y-half < o.box.bottom && y+half > o.box.top)
}

/**
 * Addendum 10, the three states. Drawn UNDER the cards (GAPS 9: corner badges — hourglass, check, surfaces — render above
 * the ring and are never covered; the ring lives entirely outside the painted rect so nothing of it is hidden) and below
 * grips; screen-constant strokes (vector-effect) and icons (1/zoom).
 * 1 Selected: a 1.5 px accent ring 4 px outside the object's own shape + corner check mark; no fill, no halo, no
 *   inner outline. Several selected: a ring per entity + one 1 px dashed set box around them all.
 * 2 Related: dotted neutral outline (cards use their halo, see container.css; collapsed groups get it here) + relation icon + plain tooltip.
 * 3 Everything else: dimmed by data-selection-dim on the objects themselves.
 */
export function SelectionLayer({ frames, related, zoom, occupied = [], layer = 'both' }: { frames: SelectionFrame[]; related: RelatedMark[]; zoom: number; occupied?: readonly SelectionOccupied[]; layer?: 'both' | 'frames' | 'related' }) {
  const px = (n: number) => n / zoom
  const set = frames.length > 1 ? { left: Math.min(...frames.map(f => f.box.left)), top: Math.min(...frames.map(f => f.box.top)), right: Math.max(...frames.map(f => f.box.right)), bottom: Math.max(...frames.map(f => f.box.bottom)) } : undefined
  return <>
    {layer !== 'related' && <g className="home-selection-frames" aria-hidden="true">
      {set && (s => <rect className="home-selection-set" data-count={frames.length} x={set.left - s} y={set.top - s} width={set.right - set.left + 2 * s} height={set.bottom - set.top + 2 * s} rx={px(10)} />)(px(RING_OUTSET_PX + SET_BOX_PX))}
      {frames.map(({ key, itemKey, kind, box }) => {
        const o = px(RING_OUTSET_PX), r = radiusOf(kind) + o
        return <g key={key} data-selection-key={itemKey} data-selection-kind={kind}>
          <rect className="home-selection-ring" x={box.left - o} y={box.top - o} width={box.right - box.left + 2 * o} height={box.bottom - box.top + 2 * o} rx={r} />
          {/* 424 r2: the tick is drawn at EVERY zoom. Where the full 14 px badge on the ring's corner would paint over a
              neighbour (cards close together, i.e. every zoom from about 56 % down) it is tucked: 8 px, inside the ring's own
              corner, its outer edge on the ring's outer edge, so it covers nothing the ring does not already cover. */}
          {(fits => <g className="home-selection-mark" data-mark={fits ? 'corner' : 'tucked'} transform={fits ? `translate(${box.left - o},${box.top - o}) scale(${1 / zoom})` : `translate(${box.left - o + px(MARK_TUCK_PX)},${box.top - o + px(MARK_TUCK_PX)}) scale(${MARK_TUCKED_HALF_PX / MARK_HALF_PX / zoom})`}>
            <rect x={-MARK_HALF_PX} y={-MARK_HALF_PX} width={2*MARK_HALF_PX} height={2*MARK_HALF_PX} rx={4} /><path d="M-3.6 0.2 L-1 2.8 L3.8 -2.6" />
          </g>)(selectionMarkFits(box, itemKey, occupied, zoom))}
        </g>
      })}
    </g>}
    {layer !== 'frames' && <g className="home-related-marks">
      {related.map(({ id, key, box, relations, container, chromeInsets = NO_INSETS, row, edge }) => {
        const primary = relations[0]
        const sentence = relations.map(r => r.sentence).join(' · ')
        return <g key={id} data-related-key={key} data-relation={primary.kind}><title>{sentence}</title>
          {container && <rect className="home-related-outline" x={box.left - px(4)} y={box.top - px(4)} width={box.right - box.left + px(8)} height={box.bottom - box.top + px(8)} rx={radiusOf('group') + px(4)} />}
          {/* §11a addendum (founder on 158, `158-arrow-glyphs-big.png`): the relation mark is a GLYPH in the object's top-left
              corner slot, at most .6 × the object's height on screen (never under the 10 px floor) and never a separate tile
              that outgrows a chip. The tooltip says the relation in words. */}
          {edge ? (() => { const size = Math.min(relationGlyphPx((box.bottom - box.top) * zoom), 2 * CARD_CONTENT_INSETS.top * zoom / RELATION_DISC_OF_ICON), k = size / 16; return (
          <g className="home-relation-icon" data-slot="edge" transform={`translate(${box.right - px(chromeInsets.right) - CARD_CONTENT_INSETS.right - px(size * RELATION_DISC_OF_ICON / 2)},${box.top}) scale(${k / zoom})`} role="img" aria-label={sentence} data-size={size}>
            <circle r={9} />
            <path transform="translate(-8,-8)" d={ICON[primary.kind]} />
            <title>{sentence}</title>
          </g>) })() : (row || relationInsetPx(box, zoom, chromeInsets) > 0) && (() => { const size = row ? row.px / RELATION_DISC_OF_ICON : relationGlyphPx((box.bottom - box.top) * zoom); const k = size / 16; return (
          <g className="home-relation-icon" data-slot={row ? 'row' : 'corner'} transform={`translate(${row ? row.x : box.left + px(chromeInsets.left + CARD_CHROME_INSET_PX + size * RELATION_DISC_OF_ICON / 2)},${row ? row.y : box.top + px(chromeInsets.top + CARD_CHROME_INSET_PX + size * RELATION_DISC_OF_ICON / 2)}) scale(${k / zoom})`} role="img" aria-label={sentence} data-size={size}>
            <circle r={9} />
            <path transform="translate(-8,-8)" d={ICON[primary.kind]} />
            <title>{sentence}</title>
          </g>) })()}
        </g>
      })}
    </g>}
  </>
}
