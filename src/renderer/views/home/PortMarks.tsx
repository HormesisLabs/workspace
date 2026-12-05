import { useEffect, useRef, useState } from 'react'
import { LinkStateIcon } from './LinkStateIcon'
import { fanMarkPx, fanOut, markCentre, portMarkPx, type EdgeMark, type PortBox } from './port-marks'
import './port-marks.css'

/**
 * ONE mark per card edge (founder, 21 Sep, `port-marks-stacked.png`), on the trace port grid, strictly inside the
 * card's bounds, sized by the card's class, and neutral rather than hazardous.
 *
 * Hover (or keyboard focus) fans it out to the individual links and lifts them above the cards — GUIDELINES §3.6's
 * expand-and-lift, the same 80 ms pointer rest the compressed members use. There is never a "+N more"; every link the
 * mark stands for is reachable from it.
 *
 * That last promise is why the fan is all-or-nothing. An edge too short to seat every link distinctly used to stack
 * two marks on one centre (REVIEW-connections.md); it now does not expand at all, says so on the element and in the
 * label, and keeps the collapsed mark. Where those links should open instead is the agent's call — `fanOverflows`.
 */
export const PORT_MARK_HOVER_MS = 80

export interface PortMarksProps {
  marks: readonly EdgeMark[]
  boxOf: (ownerId: string) => PortBox | undefined
  zoom: number
  /** Selecting a link from the fan-out, so a mark is a way INTO the connection and not only a notice about it. */
  onPickLink?: (key: string) => void
  /** 281: marks to SHOW — their card is hovered or selected, or one of their links is (connecting). Every other mark is
   *  hidden but still hit-testable (port-marks.css), so hovering its spot on the border shows it too. */
  hot?: (mark: EdgeMark) => boolean
}

export function PortMarks({ marks, boxOf, zoom, onPickLink, hot }: PortMarksProps) {
  const [open, setOpen] = useState<string>()
  // Opened by a click or Enter (196): it stays while the pointer travels to it and closes on a second click, a click
  // outside, or Escape. Hover and focus alone keep their transient open.
  const [pinned, setPinned] = useState<string>()
  const timer = useRef<number | undefined>(undefined)
  const root = useRef<SVGGElement>(null)
  // A mark just closed on purpose does not re-open from hover until the pointer has really left it: Chromium re-enters
  // the mark when the fanned link under the pointer unmounts, which reopened an Escaped fan 80 ms later.
  const shut = useRef<string | undefined>(undefined)
  const under = useRef<string | undefined>(undefined)
  const clear = () => { if (timer.current) { window.clearTimeout(timer.current); timer.current = undefined } }
  const rest = (id: string) => { clear(); if (shut.current !== id) timer.current = window.setTimeout(() => setOpen(id), PORT_MARK_HOVER_MS) }
  const leave = () => { clear(); setOpen(undefined) }
  const expandedId = pinned ?? open
  const close = () => { shut.current = under.current === expandedId ? expandedId : undefined; leave(); setPinned(undefined) }
  const toggle = (id: string) => { if (pinned === id) close(); else { clear(); shut.current = undefined; setPinned(id); setOpen(id) } }
  // A mark whose links all got a reply leaves `marks`: its open/pinned state goes with it (r2, verifier C's M4).
  const ids = marks.map(m => m.id).join('\n')
  useEffect(() => {
    const live = new Set(ids.split('\n'))
    if (pinned && !live.has(pinned)) setPinned(undefined)
    if (open && !live.has(open)) { clear(); setOpen(undefined) }
  }, [ids]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!expandedId) return
    const outside = (e: PointerEvent) => {
      if (pinned && (e.target as Element | null)?.closest?.('[data-port-mark]')?.getAttribute('data-mark') !== pinned) close()
    }
    // Escape is the fan's only while that fan is actually drawn: anything else (a mark gone or not drawn at this zoom,
    // a crowded edge) closes the state and lets Escape through — it is also a terminal's interrupt.
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const drawn = [...(root.current?.querySelectorAll('[data-port-mark][data-expanded]') ?? [])].some(el => el.getAttribute('data-mark') === expandedId)
      if (drawn) e.stopPropagation()
      close()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape, true)
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape, true) }
  }, [expandedId, pinned]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!marks.length) return null
  return <g className="home-port-marks" ref={root}>
    {marks.map(mark => {
      const box = boxOf(mark.ownerId); if (!box) return null
      const { size, show } = portMarkPx((box.right - box.left) * zoom, (box.bottom - box.top) * zoom)
      // Below the glyph floor the mark would be a smudge: the card's own badge carries the roll-up instead.
      if (show === 'none') return null
      // No number on the mark: at 12 px a digit is under card-class's COUNT_FLOOR and unreadable. The count lives on
      // the card's badge — which is the brief's own reason for rolling these up — and hover names each link.
      const k = size / 16 / zoom
      const asked = open === mark.id || pinned === mark.id
      // The fan draws at its OWN size — shrunk toward the glyph floor when that is what buys the slots — so the
      // glyphs are scaled by the size the geometry was solved for and cannot drift back over the card's edge.
      const fan = asked ? fanOut(box, mark.side, zoom, mark, size) : []
      const fanK = fan.length ? fanMarkPx(box, mark.side, zoom, mark, size) / 16 / zoom : k
      // Asked to expand, and no distinct placement exists: the fan is empty rather than stacked. Not silent — the
      // element and the label both say it, and the collapsed mark stays put.
      const crowded = asked && !fan.length
      const expanded = asked && !crowded
      const plural = (n: number) => `${n} request${n === 1 ? '' : 's'} without a recorded reply`
      const roll = mark.links.length === 1 ? plural(mark.unresolved) : `${plural(mark.unresolved)} across ${mark.links.length} connections`
      const label = crowded ? `${roll} — too many to show separately at this zoom` : roll
      // 213 D: on its line (the attach point of the link nearest the roll-up's middle), never a grid slot beside it.
      const centre = markCentre(box, mark.side, zoom, mark.anchor, size, { snap: false })
      return <g key={mark.id} className="home-port-mark" data-port-mark data-mark={mark.id} data-owner={mark.ownerId} data-side={mark.side} data-links={mark.links.length} data-anchor-link={mark.anchorKey} data-expanded={expanded || undefined} data-fan={crowded ? 'crowded' : undefined} data-pinned={pinned === mark.id || undefined} data-hot={hot?.(mark) || undefined}
        onPointerEnter={() => { under.current = mark.id; rest(mark.id) }} onPointerLeave={() => { under.current = shut.current = undefined; leave() }} onFocus={() => { if (shut.current !== mark.id) setOpen(mark.id) }}
        onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) leave() }}>
        {/* Collapsed: one mark for the whole edge. */}
        <g className="home-port-mark-roll" data-port-glyph transform={`translate(${centre.x},${centre.y}) scale(${k})`} role="button" tabIndex={0} aria-label={label} aria-expanded={expanded}
          // The toggle is on pointerdown, the first event: by mouseup the focus it takes has already expanded the fan and
          // a fanned link can sit on this spot, so a `click` would land elsewhere (probe-portmark/fix196-v1.log).
          // `detail === 0` is a click with no pointer behind it (assistive tech), which toggles too.
          onPointerDown={e => { if (e.button === 0) { e.stopPropagation(); toggle(mark.id) } }}
          onClick={e => { e.stopPropagation(); if (e.detail === 0) toggle(mark.id) }}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(mark.id) } }}>
          <LinkStateIcon state="unconfirmed" title={label} />
        </g>
        {/* Expanded: the links themselves, on the same grid, lifted above the cards. Never a "+N more". */}
        {expanded && <g className="home-port-mark-fan">
          {fan.map(({ link, centre: c }) =>
            <g key={link.key} className="home-port-mark-link" data-port-glyph data-link={link.key} transform={`translate(${c.x},${c.y}) scale(${fanK})`}
              role="button" tabIndex={0} aria-label={link.title}
              onClick={e => { e.stopPropagation(); onPickLink?.(link.key) }}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); onPickLink?.(link.key) } }}>
              <LinkStateIcon state="unconfirmed" title={link.title} />
            </g>)}
        </g>}
      </g>
    })}
  </g>
}
