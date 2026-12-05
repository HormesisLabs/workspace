import type { HomeDragState } from '../useHomeLayout'
import { useLiveDrag } from './move-store'

/** Size of the Δ readout in screen px; it is drawn at 1/zoom so it reads the same at every zoom. */
const READOUT = { width: 118, height: 22, pad: 8 }

/**
 * The drag ghost (§2 "drag the selection"): dashed outlines where the selection was when the drag
 * began, and a `Δ x, y` readout (world units, grid-snapped by the hook) beside the moving block.
 * Display only: it draws from the gesture's start rects and never touches the layout.
 */
export function DragGhost({ drag, zoom }: { drag: HomeDragState; zoom: number }) {
  if (!drag.ghost.length) return null
  const left = Math.min(...drag.ghost.map(r => r.left)), top = Math.min(...drag.ghost.map(r => r.top)), right = Math.max(...drag.ghost.map(r => r.right))
  const sign = (v: number) => `${v < 0 ? '−' : v > 0 ? '+' : ''}${Math.abs(Math.round(v))}`
  const label = drag.readout ?? `Δ ${sign(drag.delta.x)}, ${sign(drag.delta.y)}`
  const scale = 1 / Math.max(zoom, 1e-6)
  // The readout sits just above the moved block's top-right corner, in screen-constant units.
  const x = right + drag.delta.x, y = top + drag.delta.y
  return <g className="home-drag-ghost-layer" aria-hidden="true">
    <g className="home-drag-ghost" data-count={drag.keys.size}>{drag.ghost.map((r, i) => <rect key={i} x={r.left} y={r.top} width={r.right - r.left} height={r.bottom - r.top} rx={8} />)}</g>
    <g className="home-drag-delta" data-testid="home-drag-delta" transform={`translate(${x} ${y}) scale(${scale}) translate(${-READOUT.width} ${-READOUT.height - READOUT.pad})`}>
      <rect width={READOUT.width} height={READOUT.height} rx={6} />
      <text x={READOUT.width / 2} y={READOUT.height / 2 + 4} textAnchor="middle">{label}{drag.keys.size > 1 ? ` · ${drag.keys.size}` : ''}</text>
    </g>
    {/* §13 alignment guides: magenta, screen-constant hairlines through the aligned edges. */}
    {drag.guides?.map((g, i) => g.axis === 'x'
      ? <line key={`g${i}`} className="home-move-guide" data-axis="x" x1={g.at} x2={g.at} y1={g.from} y2={g.to} vectorEffect="non-scaling-stroke" />
      : <line key={`g${i}`} className="home-move-guide" data-axis="y" y1={g.at} y2={g.at} x1={g.from} x2={g.to} vectorEffect="non-scaling-stroke" />)}
    <title>{`${label} from ${Math.round(left)}, ${Math.round(top)}`}</title>
  </g>
}

/** The live move's ghost (§30.12): subscribes to the move store, so a pointer frame re-renders this and nothing else. */
export function LiveDragGhost({ zoom }: { zoom: number }) {
  const drag = useLiveDrag()
  return drag ? <DragGhost drag={drag} zoom={zoom} /> : null
}
