/**
 * P-V2: the focus spotlight. One veil in the map's background colour over the whole camera rect, with the subject's
 * box and its traces cut out of it (an SVG mask), drawn above every map layer.
 *
 * 283 (founder, 1 Oct: "all the other agents are too dark/opaque"): the veil was 75 %, leaving the rest of the map at
 * 25 % contrast. It is now SPOTLIGHT_VEIL_OPACITY, a subtle de-emphasis that keeps every card readable in light and
 * dark. The value is applied here as the veil's own `opacity` attribute (spotlight.css only fades it in), so the
 * number the test bounds is the number drawn.
 *
 * Why a veil and not `opacity` on the dimmed objects: the map has more than a dozen layers (regions, bands, traces,
 * cards, headers as foreignObjects, badges, ports, packets, chevrons), and opacity on a parent cannot be undone by a
 * lit child. A veil dims every one of them identically — what `opacity: 1 − veil` would show — and cannot miss a
 * layer someone adds later. It takes no pointer events, so the map under
 * it still works; the subject stays fully lit because it is outside the veil, not "un-dimmed".
 */
import { useId } from 'react'
import type { Box } from '../home-camera'
import './spotlight.css'

/** Screen px around the subject that stay lit, and the width of a lit trace. */
export const SPOTLIGHT_PAD_PX = 12
export const SPOTLIGHT_TRACE_PX = 14
/** 283: the veil's opacity. The rest of the map keeps ≥ 80 % of its contrast; never above SPOTLIGHT_VEIL_MAX. */
export const SPOTLIGHT_VEIL_OPACITY = .18
export const SPOTLIGHT_VEIL_MAX = .2

export function MapSpotlight({ viewport, subject, traces, zoom }: { viewport: Box; subject: Box; traces: readonly string[]; zoom: number }) {
  const id = `home-spotlight-${useId().replace(/:/g, '')}`
  const pad = SPOTLIGHT_PAD_PX / zoom
  // Generous margin past the camera rect, so a pan within one render never shows an unveiled edge.
  const mx = (viewport.right - viewport.left) / 2, my = (viewport.bottom - viewport.top) / 2
  const veil = { x: viewport.left - mx, y: viewport.top - my, width: (viewport.right - viewport.left) + 2 * mx, height: (viewport.bottom - viewport.top) + 2 * my }
  return <g className="home-spotlight" data-home-spotlight aria-hidden pointerEvents="none">
    <defs>
      <mask id={id} maskUnits="userSpaceOnUse" {...veil}>
        <rect {...veil} fill="white" />
        <rect data-spotlight-subject x={subject.left - pad} y={subject.top - pad} width={subject.right - subject.left + 2 * pad} height={subject.bottom - subject.top + 2 * pad} rx={pad} fill="black" />
        {traces.map((d, i) => <path key={i} data-spotlight-trace d={d} fill="none" stroke="black" strokeWidth={SPOTLIGHT_TRACE_PX / zoom} strokeLinecap="round" strokeLinejoin="round" />)}
      </mask>
    </defs>
    <rect className="home-spotlight-veil" {...veil} opacity={SPOTLIGHT_VEIL_OPACITY} mask={`url(#${id})`} />
  </g>
}
