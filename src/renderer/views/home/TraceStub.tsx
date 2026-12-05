import type { Trace } from './trace-routing'

/** A blocked connection still has an inspectable owner and destination. It never
 * masquerades as a complete route, and no packet travels this local stub. */
export function TraceStub({ trace, zoom, label, onOpen }: { trace: Trace; zoom: number; label: string; onOpen: () => void }) {
  if (!trace.badge || trace.pending || trace.points.length < 2) return null // the source port itself is completely covered
  const [a, b] = trace.points
  const angle = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI
  return <g data-trace-blocked data-home-control role="button" tabIndex={0} aria-label={`${label} · Cards block this path. Open connection.`}
    onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onOpen() }}
    onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onOpen() } }}>
    <title>{`${label} · Cards block this path. Open connection.`}</title>
    <path className="home-map-hit" d={trace.d} fill="none" />
    <path className="home-map-link" d={trace.d} fill="none" vectorEffect="non-scaling-stroke" />
    <g transform={`translate(${trace.badge.x},${trace.badge.y}) scale(${1 / zoom})`}>
      <circle r={6} fill="rgb(var(--bg))" stroke="rgb(var(--fg-muted))" strokeWidth={1} />
      <path transform={`rotate(${angle})`} d="M-3,0 H3 M0,-3 L3,0 L0,3" fill="none" stroke="rgb(var(--fg))" strokeWidth={1.2} strokeLinecap="round" strokeLinejoin="round" />
    </g>
  </g>
}
