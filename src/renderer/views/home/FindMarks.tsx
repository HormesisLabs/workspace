import type { FindEdgeHint, FindRect } from './find-model'
import { FIND_COPY } from './home-copy'

/**
 * 477 Find on map, Focus (the founder's pick; find.css): what is drawn for a match outside its card. Under each found card
 * its shadow; far out, the card itself is replaced by a small card of its own (a chip: a dot in its state's ink and its
 * name), sized to the card's lifted slot so two never overlap. Never hit-tested; nothing touches `.home-map-halo`.
 */

/** `vars`: the CSS its lift reads (plate origin, room, ↵ order); `chip`: drawn far out, in place of the card. */
export interface FindMark { key: string; box: FindRect; name: string; vars: Record<string, string | number>; work?: string; chip?: boolean }

export function FindMarks({ marks, current }: { marks: readonly FindMark[]; current?: string }) {
  const chips = marks.filter(m => m.chip)
  if (!chips.length) return null
  return <g className="home-find-marks" aria-hidden>
    {chips.map(m => {
      const cur = m.key === current || undefined, w = m.box.right - m.box.left
      // The chip's left edge on the slot's left edge, centred on the card's height; it follows the lift, then cancels the
      // lift's scale and the zoom so it is 18 px tall at any zoom, as wide as the lifted slot (find.css).
      return <g key={m.key} className="home-find-follow" data-current={cur} style={m.vars}>
        <g className="home-find-chip" data-current={cur} style={{ transform: `translate(${m.box.left}px, ${(m.box.top + m.box.bottom) / 2}px) scale(calc(1 / var(--find-s) / var(--map-zoom, 1)))`, ['--find-chip-w' as string]: `calc(${w} * var(--map-zoom, 1) * var(--find-s) * 1px)` }}>
          <foreignObject x={0} y={-9} width={600} height={18}>
            <div className="home-find-chip-body" title={m.name}><i className="home-find-chip-dot" data-work={m.work} /><span className="home-find-chip-name">{m.name}</span></div>
          </foreignObject>
        </g>
      </g>
    })}
  </g>
}

/** The shadow under each found card, drawn below the found cards; it lifts with its card. None under a chip. */
export function FindGlows({ marks, current }: { marks: readonly FindMark[]; current?: string }) {
  if (!marks.length) return null
  return <g className="home-find-glows" aria-hidden>
    {marks.map(m => <g key={m.key} className="home-find-glow" data-current={m.key === current || undefined} data-chip={m.chip || undefined} style={m.vars}>
      <rect x={m.box.left} y={m.box.top} width={m.box.right - m.box.left} height={m.box.bottom - m.box.top} rx={9} />
    </g>)}
  </g>
}

const ARROW: Record<FindEdgeHint['edge'], string> = { top: '↑', right: '→', bottom: '↓', left: '←' }
const WHERE: Record<FindEdgeHint['edge'], string> = { top: 'above', right: 'to the right', bottom: 'below', left: 'to the left' }

/** §1.7: one hint per edge, at the mean position of what is beyond it; a click goes to the nearest. `viewport` is the
 *  visible part of the map (screen px inside the map surface, chrome excluded). */
export function FindEdges({ hints, viewport, onGo }: { hints: readonly FindEdgeHint[]; viewport: { left: number; top: number; right: number; bottom: number }; onGo: (key: string) => void }) {
  if (!hints.length) return null
  const w = viewport.right - viewport.left, h = viewport.bottom - viewport.top
  return <div className="home-find-edges">
    {hints.map(e => {
      const along = e.at / 100, style = e.edge === 'top' ? { left: viewport.left + along * w, top: viewport.top } : e.edge === 'bottom' ? { left: viewport.left + along * w, top: viewport.bottom } : e.edge === 'left' ? { left: viewport.left, top: viewport.top + along * h } : { left: viewport.right, top: viewport.top + along * h }
      return <button key={e.edge} type="button" className="home-find-edge" data-edge={e.edge} style={style} data-home-control aria-label={FIND_COPY.edgeAria(e.n, WHERE[e.edge])}
        onPointerDown={ev => ev.stopPropagation()} onClick={ev => { ev.stopPropagation(); onGo(e.nearest) }}>{FIND_COPY.edge(ARROW[e.edge], e.n)}</button>
    })}
  </div>
}
