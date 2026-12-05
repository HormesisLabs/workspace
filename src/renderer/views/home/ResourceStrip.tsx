import { HomeIcon } from '../../components/icons/HomeIcon'
import type { HomeIconId } from '../../components/icons/home-icons'
import { COUNTER_ORDER, type CounterKey, type Counts } from './resource-strip-model'
import './rts.css'

/**
 * The RTS resource strip (cockpit addendum 2 §2): four live counters, each a control (click = select + frame those
 * units). Drawn in the circuit language (founder on 522b0118: "common ground with the circuit style"): readouts on a
 * board strip with a trace line. 314 (founder: the chips "flicker weirdly"): a counter draws its count and nothing else.
 * The count-up and the change glow are gone: the count-up was a second, animated copy of the count whose loops chased
 * stale targets (a 9 → 8 change drew 9 → 10 → 9 → 8), and the glow replayed on every change of a busy fleet. A count
 * that changes just changes, in a fixed tabular box (rts.css), so no digit moves the row. Account usage and host
 * health are NOT here (201, founder on 51.png: "these also should not be here"): they live in the bottom status bar,
 * one chip per provider account (with its email) and one Host chip.
 */
const ICON: Record<CounterKey, HomeIconId> = { working: 'working', waiting: 'waits-agent', needs: 'waits-human', shipped: 'delivered' }
const TITLE: Record<CounterKey, string> = { working: 'working — click to frame them', waiting: 'waiting on agents or a gate — click to frame them', needs: 'need you — click to frame them', shipped: 'shipped today' }
/** 432b: folded into the map's "⋯" menu a counter also says its name ([data-menu-label], shown there only): its own
 *  title cut at the dash, first letter capitalised ("Working · 3"). The aria-label and tooltip are unchanged. */
const MENU = (k: CounterKey) => `${TITLE[k].split(' — ')[0].replace(/^./, c => c.toUpperCase())} ·`
export function ResourceStrip({ counts, active, onPick }: {
  counts: Counts
  /** The counter whose units are the current selection. */
  active?: CounterKey | null
  onPick: (key: CounterKey, e: React.MouseEvent) => void
}) {
  return (
    <div className="rts-strip" role="toolbar" aria-label="Fleet">
      <div className="rts-counters" role="group" aria-label="Counters">
        {COUNTER_ORDER.map(k => {
          const n = counts[k]
          return <button key={k} type="button" className="rts-counter" data-k={k} data-zero={n === 0 || undefined} data-lit={k === 'needs' && n > 0 || undefined} aria-pressed={active === k} aria-label={`${n} ${TITLE[k]}`} title={`${n} ${TITLE[k]}`} data-menu-label={MENU(k)} onClick={e => onPick(k, e)}>
            <HomeIcon id={ICON[k]} size={12} /><span className="rts-num" aria-hidden>{n}</span>
          </button>
        })}
      </div>
    </div>
  )
}
