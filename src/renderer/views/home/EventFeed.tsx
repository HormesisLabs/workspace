import { useEffect, useState } from 'react'
import { HomeIcon } from '../../components/icons/HomeIcon'
import { ProviderMark } from '../../components/shared/ProviderMark'
import { useProviderOf } from '../../lib/provider-of'
import { FEED_TTL_MS, feedItems, subscribeFeed, trimFeed, type FeedItem } from './event-stream'
import './rts.css'

/**
 * The event feed (cockpit addendum 2 §3): the RTS ticker, bottom-left over the map. Each line is icon · time · names —
 * `the agent → the agent · tree r2`, `the agent ✓ tree r2 → the agent`, `164 shipped` — from the one event stream the packets
 * animate. A line fades after 30 s; click = jump (the map frames the pane, the deck opens the card). Nothing decorative:
 * no line without a real event.
 */
const hhmmss = (at: number) => { const d = new Date(at); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}` }
/** The last 1.5 s of a line's 30 s: it fades. */
export const FADE_MS = 1500
export const MARK: Record<FeedItem['kind'], string> = { delivered: '→', passed: '✓', failed: '✗', staged: '▣', shipped: '⚑', escalated: '!', stalled: '…', 'judge-posted': '?', 'judge-decided': '✓', 'judge-retired': '↺', built: '#', working: '▶' }

export function EventFeed({ onJump, now = Date.now(), reducedMotion = false }: { onJump: (target: NonNullable<FeedItem['target']>) => void; now?: number; reducedMotion?: boolean }) {
  const [items, setItems] = useState<FeedItem[]>(() => trimFeed(feedItems(), now))
  const providerOf = useProviderOf()
  // 196: a named agent wears its provider mark, from the pane the item carries.
  const mark = (paneId?: string) => { const p = paneId ? providerOf(paneId) : null; return p ? <ProviderMark provider={p} className="pm-gap" /> : null }
  useEffect(() => subscribeFeed(next => setItems(trimFeed(next, Date.now()))), [])
  // Lines expire on their own clock, not only when the next event lands: a tick at the next fade start or expiry.
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!items.length) return
    const t0 = Date.now()
    const nexts = items.flatMap(i => [i.at + FEED_TTL_MS - FADE_MS, i.at + FEED_TTL_MS]).filter(x => x > t0)
    const t = window.setTimeout(() => { setItems(cur => trimFeed(cur, Date.now())); setTick(x => x + 1) }, Math.max(100, (nexts.length ? Math.min(...nexts) : t0) - t0 + 30))
    return () => window.clearTimeout(t)
  }, [items, tick])
  if (!items.length) return null
  const clock = Math.max(now, Date.now())
  return (
    <ol className="rts-feed" role="log" aria-label="Events" aria-live="polite" data-reduced={reducedMotion || undefined}>
      {[...items].reverse().map(i => (
        <li key={i.id} data-kind={i.kind} data-tone={i.tone} data-fading={i.at + FEED_TTL_MS - FADE_MS <= clock || undefined}>
          <button type="button" className="rts-ev" onClick={() => i.target && onJump(i.target)} disabled={!i.target} title={[i.who, MARK[i.kind], i.whom, i.what].filter(Boolean).join(' ')}>
            <time className="rts-ts" dateTime={new Date(i.at).toISOString()}>{hhmmss(i.at)}</time>
            <HomeIcon id={i.icon} size={12} />
            <span className="rts-line">{i.who && <b>{mark(i.whoPaneId)}{i.who}</b>}{i.who && <span className="rts-mark" aria-hidden>{MARK[i.kind]}</span>}{i.whom && <b>{mark(i.whomPaneId)}{i.whom}</b>}{(i.who || i.whom) && <span className="rts-dot" aria-hidden>·</span>}<span className="rts-what">{i.what}</span></span>
          </button>
        </li>
      ))}
    </ol>
  )
}
