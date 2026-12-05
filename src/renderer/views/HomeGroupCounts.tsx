import type { PointerEvent } from 'react'
import type { ActivityCounts, GroupReveal } from './home-overview-model'
import { IconRow } from '../components/icons/HomeIcon'
import { activityIconItems, activitySentence } from './home/home-copy'
import './home-overview.css'

const keepPointer = (e: PointerEvent) => e.stopPropagation()

/** A group heading with honest counts and its explicit controls. Revealing
 *  only reports the group; it never selects, pans or writes layout. Show on map
 *  is the one control that may move the camera, and only when the host asks.
 *  On the map the heading is also the group's drag handle (`dragHandle`): its
 *  toggle lets pointer-down reach the canvas, while reveal and Show on map never do. */
export function HomeGroupCounts({ groupKey, title, counts, expanded, reveal, showOnMap, onToggle, onReveal, onShowOnMap, dragHandle = false }: {
  groupKey: string; title: string; counts: ActivityCounts; expanded: boolean
  reveal?: GroupReveal; showOnMap?: { label: string; ariaLabel: string; target: string }
  onToggle: (groupKey: string) => void; onReveal: (groupKey: string) => void; onShowOnMap?: (target: string) => void
  dragHandle?: boolean
}) {
  return <div className="home-group-heading" data-expanded={expanded}>
    <button type="button" className="home-group-toggle" aria-expanded={expanded} {...(dragHandle ? {} : { 'data-home-control': true, 'data-home-toggle': true, onPointerDown: keepPointer })} onClick={() => onToggle(groupKey)}>
      <svg className="home-group-chevron" width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden><path d="m6 4 4 4-4 4" /></svg>
      <span className="home-group-title" title={title}>{title}</span>
      <span className="home-group-counts">{counts.total ? <IconRow items={activityIconItems(counts)} /> : <span className="sr-only">{activitySentence(counts)}</span>}</span>
    </button>
    {expanded && reveal && <button type="button" className="home-group-reveal" aria-label={reveal.ariaLabel} data-home-control data-home-toggle onPointerDown={keepPointer} onClick={() => onReveal(groupKey)}>{reveal.label}</button>}
    {expanded && !reveal && showOnMap && onShowOnMap && <button type="button" className="home-group-reveal" aria-label={showOnMap.ariaLabel} title="Centres the first retained idle agent at the current zoom" data-home-control onPointerDown={keepPointer} onClick={() => onShowOnMap(showOnMap.target)}>{showOnMap.label}</button>}
  </div>
}
