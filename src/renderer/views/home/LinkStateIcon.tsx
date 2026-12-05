/** Link state (Addendum 10): no bare "?" circles. Icons show on hover or when an end is selected (container.css).
 *
 *  Founder, 21 Sep (`port-marks-stacked.png`): "no recorded reply" was drawn as a HAZARD TRIANGLE, which says the run
 *  went wrong when usually nothing has. It is now a neutral attention mark — three dots, the ordinary sign for "no
 *  answer yet" — in the neutral colour, not the warn one. The hazard triangle keeps its meaning and moves to `failed`,
 *  which is the state that has actually gone wrong. */
export type LinkState = 'delivered' | 'pending' | 'unconfirmed' | 'failed'

export function LinkStateIcon({ state, title, x = 0, y = 0 }: { state: LinkState; title: string; x?: number; y?: number }) {
  return <g className="home-link-state" data-link-state={state} transform={`translate(${x},${y})`} role="img" aria-label={title}>
    <circle r={8} />
    {/* Neutral: awaiting a reply, nothing is wrong. */}
    {state === 'unconfirmed' && <g className="home-link-state-dots"><circle cx={-3.2} cy={0} r={1.05} /><circle cx={0} cy={0} r={1.05} /><circle cx={3.2} cy={0} r={1.05} /></g>}
    {state === 'pending' && <path d="M0 -4.5 A4.5 4.5 0 1 1 -0.01 -4.5 M0 -2.6 V0 L1.8 1.1" />}
    {state === 'delivered' && <path d="M-3.4 0.2 L-1 2.6 L3.6 -2.6" />}
    {/* Hazard: reserved for a failure. */}
    {state === 'failed' && <path d="M0 -4.6 L4.4 3.4 H-4.4 Z M0 -1.2 V1 M0 2.2 V2.3" />}
    <title>{title}</title>
  </g>
}
