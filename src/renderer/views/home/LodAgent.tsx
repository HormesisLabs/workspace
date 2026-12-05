/**
 * One agent on the Home map, at the representation its zoom stop and relevance
 * call for (GUIDELINES §11). The saved card (children) is never moved or
 * resized: every change here is a view transform around the member's own
 * anchor, so layout invariants F1–F4 hold at every stop.
 *
 * Layers, outside in:
 *   move  — translate to the stop's in-group pack point (CSS transition, retargets
 *           from the current point when interrupted, staggered by relevance)
 *   reps  — the CURRENT representation, plus the outgoing one for the length of the
 *           cross-fade (opacity + scale). Nothing else is mounted: hidden reps under a
 *           per-frame scale(1/z) cost ~half the frame budget at founder scale (measured).
 *   glow  — the breathing halo of a working agent (ambient, CSS only)
 *
 * Every animated group is centred at its own origin by structure (translate(cx cy)), so
 * CSS transforms need no `transform-box: fill-box` (a bbox per style recalc, measured).
 */
import { NO_INSETS, type Insets } from './chrome-insets'
import { compactChrome } from './card-interior'
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { HOME_LOD, STOP_NEAR, farName, labelPx, type LodPlace, type LodRep, type LodStop } from '../../lib/home-lod'
import { SvgHomeIcon } from '../../components/icons/HomeIcon'
import { iconPx, screenPx } from './icon-floor'

export interface LodAgentProps {
  /** The map node id (matches `LodPlace.mass.anchor`). */
  id: string
  /** Saved slot centre (world). */
  cx: number
  cy: number
  /** Saved card slot (world): the class box, painted at every stop (209, K13). The inline-summary reserve below it
   *  (`detailHeight`) is layout spacing in `contentBox`, never part of the card. */
  cardW: number
  cardH: number
  place?: LodPlace
  stop: LodStop
  zoom: number
  /** The camera's zoom (the render zoom can be the Mid pack zoom at Far); sets the icon floor's factor. */
  screenZoom?: number
  relevance: number
  delayMs: number
  title: string
  /** A short name or role for tight spots (never a mid-word cut). */
  shortName?: string | null
  working: boolean
  /** Lead group member or run coordinator: bigger at Mid, top slot, halo (founder C refinement). */
  lead?: boolean
  /** State glyph at a point, from the host (its shape language). */
  glyph: (x: number, y: number, r: number, factor: number) => ReactNode
  /** The saved card, exactly as the host draws it at Near. */
  children: ReactNode
  /** Corner overlays (dependency badges, surfaces) for a small rep, at its top-right in SCREEN px (152 §11a). */
  corner?: (x: number, y: number, factor: number) => ReactNode
  /** The tail slot (card-icons r5): the surfaces glyph ON the rep, drawn leftwards from (x, y) — a chip's right end (vertical
   *  centre), a label's end — in SCREEN px; `tailPx` is what it takes on screen, so the name gives way to it (§11a: only the name gives way). */
  tail?: (x: number, y: number, factor: number) => ReactNode
  edgeInsets?: Insets
  relationInset?: number
  cornerPx?: number
  tailPx?: number
  /** Group-resize compression (Reviewer r4) has drawn this card as a chip or a dot. K14 (PM, 25 Sep): `data-lod-rep`
   *  reports what is DRAWN, so a squeezed card is not read as a card with no name. It is decided by the group's size,
   *  never by zoom (K12). */
  squeezed?: 'chip' | 'dot'
}

const MORPH_MS = HOME_LOD.morph.ms
/** Screen px between a rep's right edge and its tail slot (card-icons r5). */
export const TAIL_INSET = 3

/** The representation fading out, kept mounted only while it fades. Only a STOP crossing morphs
 *  (§11.4); a rep change inside a stop (a resize re-pack, a relevance change) swaps instantly, so the
 *  layout-stability harness sees identical rects the moment a gesture rolls back. */
function useOutgoing(rep: LodRep, stop: LodStop, delayMs: number): LodRep | undefined {
  const [outgoing, setOutgoing] = useState<LodRep | undefined>(undefined)
  const current = useRef({ rep, stop })
  useEffect(() => {
    const prev = current.current
    current.current = { rep, stop }
    if (prev.rep === rep) return
    if (prev.stop === stop) { setOutgoing(undefined); return }
    setOutgoing(prev.rep)
    const t = setTimeout(() => setOutgoing(undefined), MORPH_MS + delayMs + 40)
    return () => clearTimeout(t)
  }, [rep, stop, delayMs])
  return outgoing === rep ? undefined : outgoing
}

const SMALL: LodRep[] = ['chip', 'micro', 'sliver', 'dot', 'dotbig', 'label', 'mass']

/** The scale a Mid card's children are drawn at (1 at Near or for a non-card rep). Exported so
 *  screen-constant overlays inside the card — the dependency badges — can counter it (hr-polish §1). */
/** How far down an emphasised card (scale > 1) is drawn so its top edge stays on its saved slot's top edge. */
export const cardLift = (cardH: number, scale: number) => (scale > 1 ? (cardH / 2) * (scale - 1) : 0)

export function lodCardScale({ place, stop, zoom, cardW, cardH }: Pick<LodAgentProps, 'place' | 'stop' | 'zoom' | 'cardW' | 'cardH'>): number {
  // Near: the saved card, held at its Mid width until the natural size catches up (never a dip when zooming in).
  if (stop === STOP_NEAR) return place?.hold ? Math.max(1, place.hold / (cardW * zoom)) : 1
  const rep: LodRep = !place ? 'card' : place.rep
  // §11.3c: the card is drawn at its CLASS size. The class box has the card's own aspect (see `card-class.ts`), so the
  // width binds and a card draws at exactly its class width. `detailH` — the inline summary reserve, which is
  // `min(32, room to the nearest obstacle below)` and therefore NEIGHBOUR-derived — used to be inside this box, which is
  // why one lead drew 122 px and its sibling 97 px at the same class. The reserve is not part of the card's size any
  // more (209: at Near either); the saved layout keeps it as spacing (`contentBox`).
  return rep === 'card'
    ? Math.max(0.2, Math.min((place?.wpx ?? HOME_LOD.px.midCard.w) / (cardW * zoom), (place?.hPx ?? HOME_LOD.px.midCard.h) / (cardH * zoom)))
    : 1
}

export function LodAgent({ id, cx, cy, cardW, cardH, place, stop, zoom, screenZoom, relevance, delayMs, title, shortName, working, lead, glyph, children, corner, tail, tailPx = 0, relationInset = 0, edgeInsets = NO_INSETS, cornerPx = 0, squeezed }: LodAgentProps) {
  const rep: LodRep = stop === STOP_NEAR || !place ? 'card' : place.rep
  const outgoing = useOutgoing(rep, stop, delayMs)
  const dx = place && stop !== STOP_NEAR ? place.x - cx : 0
  const dy = place && stop !== STOP_NEAR ? place.y - cy : 0
  const inv = 1 / zoom
  // A Mid card keeps its content and shrinks into its reserved slot (screen px) around its centre —
  // by width AND height, so a card with an open detail never overlaps the row below (hard rule).
  const cardScale = lodCardScale({ place, stop, zoom, cardW, cardH })
  // An emphasised card larger than its slot grows DOWN from the slot's top edge (L2): it never climbs over the header strip
  // above its group, and its top-left stays on the saved slot.
  // §11.3c: the lift anchors an emphasised card's TOP to its SAVED slot's top — which is what `place` is at Near. At a
  // packed stop `place` is the centre of the cell the packer gave the card, so lifting it there pushed the card ~41
  // world below its cell and the same distance out of the bottom of it, over the band underneath. That is what made a
  // working card overlap the lead chip below it and `lod-fit` shrink the lead to 48 px. Packed stops centre on the cell.
  const growY = rep === 'card' && cardScale > 1 && stop === STOP_NEAR ? cardLift(cardH, cardScale) : 0
  const dot = place?.wPx ?? (rep === 'dotbig' ? HOME_LOD.px.farDotBig.d : HOME_LOD.compress.dot.d)
  const label = labelPx(zoom, relevance)
  const style = { '--lod-delay': `${delayMs}ms` } as CSSProperties
  // A massed member draws nothing of its own: its group's anchor draws the one count glyph.
  const massFollower = !!place?.mass && place.mass.anchor !== id
  const mounted = (r: LodRep) => r === rep || r === outgoing
  const shown = (r: LodRep) => (r === rep ? 'true' : 'false')

  // §11a R1: small reps are drawn in units of 1 / renderZoom; at Far that is the Mid pack zoom, so one unit is
  // f = zoom / renderZoom screen px. K12 (1d): icon slots hold the 10-unit floor in the rep's own units (icon-floor.ts),
  // so a glyph or crown keeps its share of the chip at every zoom instead of growing as the chip shrinks.
  const f = (screenZoom ?? zoom) * inv
  const ICON_UNITS = 1
  // The tail slot's right edge: TAIL_INSET screen px in from the rep's right edge (the slot draws leftwards from it).
  const tailX = (w: number) => w / 2 - (TAIL_INSET + edgeInsets.right) / Math.max(f, 1e-3)
  const iconRow = (w: number, h: number, glyphBase: number, crownBase: number, nameMax: number) => {
    const slot = screenPx(glyphBase * 2, ICON_UNITS), crown = lead ? iconPx('lead', crownBase, ICON_UNITS) : 0
    const gx = -w / 2 + 3 + (edgeInsets.left + relationInset) / Math.max(f, .001) + slot / 2, cx0 = gx + slot / 2 + 2, tx = (lead ? cx0 + crown : gx + slot / 2) + 4
    // The tail (surfaces glyph) sits inside the right end, TAIL_INSET from the edge; the name stops before it.
    const right = w / 2 - edgeInsets.right / Math.max(f, .001)
    const y = (edgeInsets.top-edgeInsets.bottom) / (2*Math.max(f,.001))
    const chrome = compactChrome(right - tx - 4, f, h * f-edgeInsets.top-edgeInsets.bottom, cornerPx, tailPx)
    const reserve = chrome.reserve
    const chars = Math.min(nameMax, Math.floor((right - tx - 4 - reserve) / 6.2))
    return { gx, cx0, crown, tx, y, right, chrome, name: chars >= 3 ? farName(title, chars, shortName) : '' }
  }
  const pill = (r: 'chip' | 'micro') => r === 'chip'
    ? { w: place?.wPx ?? HOME_LOD.px.midChip.w, h: place?.hPx ?? HOME_LOD.px.midChip.h }
    : { w: place?.wPx ?? HOME_LOD.compress.microChip.w, h: place?.hPx ?? HOME_LOD.compress.microChip.h }
  const small = (r: LodRep): ReactNode => {
    switch (r) {
      // Icon slots at every LOD (152 §11a): state glyph, then the lead crown, then the name; badges ride the corner.
      // Pills take the size they were placed at (L2: a chip fits its member's own cell); the name takes the words the width holds.
      case 'chip': { const { w, h } = pill('chip'), row = iconRow(w, h, 4.5, 11, lead ? 11 : 13); return <>
        <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={h / 2} />
        {glyph(row.gx, row.y, 4.5, ICON_UNITS)}
        {lead && <SvgHomeIcon id="lead" x={row.cx0} y={row.y-row.crown / 2} size={row.crown} />}
        {row.name && <text x={row.tx} y={row.y+4}>{row.name}</text>}
        {row.chrome.corner && corner?.(row.right, row.y, f)}
        {row.chrome.tail && tail?.(tailX(w) - (row.chrome.corner ? cornerPx : 0) / Math.max(f, .001), row.y, f)}
      </> }
      case 'micro': { const { w, h } = pill('micro'), row = iconRow(w, h, 4, 10, 6); return <>
        <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={h / 2} />
        {glyph(row.gx, row.y, 4, ICON_UNITS)}
        {lead && <SvgHomeIcon id="lead" x={row.cx0} y={row.y-row.crown / 2} size={row.crown} />}
        {row.name && <text x={row.tx} y={row.y+4}>{row.name}</text>}
        {row.chrome.corner && corner?.(row.right, row.y, f)}
        {row.chrome.tail && tail?.(tailX(w) - (row.chrome.corner ? cornerPx : 0) / Math.max(f, .001), row.y, f)}
      </> }
      case 'sliver': return <><circle r={HOME_LOD.compress.sliver.d / 2} />{glyph(0, 0, 3.5, ICON_UNITS)}</>
      case 'dot': case 'dotbig': return <g opacity={place?.opacity ?? 1}>{glyph(0, 0, dot / 2, ICON_UNITS)}</g>
      case 'label': { const x0 = place?.left && place.wPx ? -place.wPx / 2 : 0, crown = lead ? iconPx('lead', Math.max(10, label * 0.85), ICON_UNITS) : 0, name = farName(title, 22, shortName), g = screenPx(Math.max(10, label * 0.6), ICON_UNITS); return <>
        {glyph(x0 + g / 2, 0, Math.max(5, label * 0.3), ICON_UNITS)}
        {lead && <SvgHomeIcon id="lead" x={x0 + g + 3} y={-crown / 2} size={crown} />}
        <text x={x0 + g + 6 + (crown ? crown + 3 : 0)} y={label * 0.36} fontSize={label}>{name}</text>
        {corner?.(x0 + g + 6 + (crown ? crown + 3 : 0) + name.length * label * 0.58, -label / 2, f)}
        {tailPx > 0 && tail?.(x0 + g + 6 + (crown ? crown + 3 : 0) + name.length * label * 0.58 + (TAIL_INSET + tailPx) / Math.max(f, 1e-3), 0, f)}
      </> }
      case 'mass': return massFollower || !place?.mass ? null : <g role="img" aria-label={`${place.mass.count} idle`}>
        <rect x={-HOME_LOD.farPolish.mass.w / 2} y={-HOME_LOD.farPolish.mass.h / 2} width={HOME_LOD.farPolish.mass.w} height={HOME_LOD.farPolish.mass.h} rx={HOME_LOD.farPolish.mass.h / 2} />
        {glyph(-HOME_LOD.farPolish.mass.w / 2 + 9, 0, 3.5, ICON_UNITS)}
        <text x={-HOME_LOD.farPolish.mass.w / 2 + 16} y={4}>{place.mass.count}</text>
      </g>
      default: return null
    }
  }
  const smallReps = SMALL.filter((r) => mounted(r) && !(r === 'mass' && massFollower))

  return (
    <g className="home-lod-agent" data-lod-rep={rep === 'card' && squeezed ? squeezed : rep} data-lod-working={working || undefined} data-lod-lead={lead || undefined} data-lod-stop={stop} style={style}>
      {/* Below Near a card that isn't drawn is unmounted (191 hidden foreignObjects cost ~half a frame,
          measured). Its SAVED slot keeps a hidden stand-in in world coordinates, so geometry probes and the
          hover reveal still find the rect the layout invariants are about. */}
      {!mounted('card') && <rect className="home-map-halo home-lod-slot" x={cx - cardW / 2} y={cy - cardH / 2} width={cardW} height={cardH} rx={9} visibility="hidden" aria-hidden />}
      <g className="home-lod-move" style={{ transform: `translate(${dx}px, ${dy}px)` }}>
        <g transform={`translate(${cx} ${cy})`}>
          {(working || (lead && stop !== STOP_NEAR)) && !massFollower && (
            <g className="home-lod-glow" aria-hidden transform={rep === 'card' ? undefined : `scale(${inv})`}>
              {rep === 'card'
                // 191: the glow covers the card as PAINTED, which is its class box at every stop (209, K13: the reserve is
                // layout spacing, never painted).
                ? <rect x={(-cardW / 2) * cardScale - 6} y={(-cardH / 2) * cardScale - 6 + growY} width={cardW * cardScale + 12} height={cardH * cardScale + 12} rx={14} />
                // 1d: a chip's glow is its own pill, 6 units out (as the card's is its rect): an r 30 disc was 3× a 20-unit chip.
                : rep === 'chip' || rep === 'micro'
                  ? <rect x={-pill(rep).w / 2 - 6} y={-pill(rep).h / 2 - 6} width={pill(rep).w + 12} height={pill(rep).h + 12} rx={pill(rep).h / 2 + 6} />
                  : <circle r={rep === 'label' ? 13 : dot / 2 + 6} cx={rep === 'label' ? 6 : 0} />}
            </g>
          )}
          {mounted('card') && (
            <g className="home-lod-rep home-lod-card" data-shown={shown('card')}>
              <g transform={`translate(0 ${growY}) scale(${cardScale}) translate(${-cx} ${-cy})`}>{children}</g>
            </g>
          )}
          {smallReps.length > 0 && (
            <g transform={`scale(${inv})`}>
              {smallReps.map((r) => (
                <g key={r} className={`home-lod-rep home-lod-${r === 'dotbig' ? 'dot' : r}`} data-shown={shown(r)}>{small(r)}</g>
              ))}
            </g>
          )}
        </g>
      </g>
    </g>
  )
}
