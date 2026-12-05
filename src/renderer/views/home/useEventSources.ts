import { useEffect, useRef } from 'react'
import type { LaneRecord } from '../../../shared/lanes'
import { useLanes } from '../../stores/lanes'
import { judgeFeedItem, laneFeedItems, pushFeed, type FeedItem } from './event-stream'

/**
 * The cockpit's inputs (lane 5): lane records → feed items for each new event; judge cards → posted / decided lines.
 * One place, so the strip, the feed and (later) the packets read the same stream. (Quota bars and the host level
 * moved to the bottom status bar in 201.)
 */
export function useLaneFeed(): readonly LaneRecord[] {
  const lanes = useLanes()
  const seen = useRef<Map<string, LaneRecord>>(new Map())
  const first = useRef(true)
  useEffect(() => {
    const items: FeedItem[] = []
    for (const l of lanes) {
      const prev = seen.current.get(l.id)
      // The first snapshot is history, not news: remember it, post nothing.
      if (!first.current) items.push(...laneFeedItems(prev, l))
      seen.current.set(l.id, l)
    }
    first.current = false
    if (items.length) pushFeed(items)
  }, [lanes])
  return lanes
}

export function useJudgeFeed(): void {
  const states = useRef<Map<string, string>>(new Map())
  useEffect(() => {
    const api = window.workspace?.judge
    let live = true
    api?.list?.({ state: 'pending' }).then(r => { if (live) for (const c of r.cards) states.current.set(c.id, c.state) }).catch(() => undefined)
    const off = api?.onUpdated?.(({ card }) => {
      const item = judgeFeedItem(card, states.current.get(card.id), Date.now())
      states.current.set(card.id, card.state)
      if (item) pushFeed([item])
    })
    return () => { live = false; off?.() }
  }, [])
}
