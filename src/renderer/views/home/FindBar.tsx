import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { HomeIcon } from '../../components/icons/HomeIcon'
import { FIND_COPY } from './home-copy'
import { kbd } from '../../lib/platform'

export interface FindBarHandle { focus: () => void }

/** One row of the results list: a match in ↵ order. */
export interface FindResult { key: string; name: string; where: string; held?: string }

/** At most this many rows; the window follows the current match. */
export const FIND_RESULTS_ROWS = 8

/**
 * Find on map (mock board 1, GUIDELINES §8.5; 477, DESIGN-477 §1): ⌘F focuses it, matches keep full strength while
 * everything else dims (the map does that from `query`). The count names what is on screen: `23 · ↵` until the first ↵,
 * then `1 of 23 · ↵` for the match the camera shows. ↵ / ↓ go to the next match, ⇧↵ / ↑ to the previous one, a row of
 * the results list (shown while the field has focus) goes to that one; Esc clears and returns.
 */
export const FindBar = forwardRef<FindBarHandle, {
  query: string
  onQuery: (q: string) => void
  matches: number
  /** Index of the current match, -1 before the first ↵. */
  current: number
  onStep: (dir: 1 | -1) => void
  onClear: () => void
  results?: readonly FindResult[]
  onPick?: (key: string) => void
  /** Where the results list is on screen while it is shown (the map keeps lifted cards out from under it). */
  onListBox?: (box: DOMRect | undefined) => void
}>(function FindBar({ query, onQuery, matches, current, onStep, onClear, results = [], onPick, onListBox }, ref) {
  const input = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  useImperativeHandle(ref, () => ({ focus: () => { input.current?.focus(); input.current?.select() } }), [])
  const active = query.trim().length > 0
  const first = Math.max(0, Math.min(current - Math.floor(FIND_RESULTS_ROWS / 2), results.length - FIND_RESULTS_ROWS))
  const rows = results.slice(first, first + FIND_RESULTS_ROWS)
  const list = useRef<HTMLUListElement>(null), shown = open && rows.length > 0
  useLayoutEffect(() => { onListBox?.(shown ? list.current?.getBoundingClientRect() : undefined) }, [shown, rows.length]) // eslint-disable-line react-hooks/exhaustive-deps
  return <label className="home-find" data-active={active}>
    <HomeIcon id="fit" size={12} tone="faint" />
    <input ref={input} aria-label="Search Home" placeholder="Find on map" value={query} onChange={e => onQuery(e.target.value)}
      role="combobox" aria-expanded={open && rows.length > 0} aria-controls="home-find-results" aria-activedescendant={current >= 0 && results[current] ? `home-find-row-${current}` : undefined}
      onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
      onKeyDown={e => {
        if (e.key === 'Enter') { e.preventDefault(); if (matches) onStep(e.shiftKey ? -1 : 1) }
        if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && matches) { e.preventDefault(); onStep(e.key === 'ArrowDown' ? 1 : -1) }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClear(); input.current?.blur() }
      }} />
    <span className="home-find-n" aria-live="polite">{active ? (matches ? (current >= 0 ? FIND_COPY.at(current + 1, matches) : FIND_COPY.count(matches)) : FIND_COPY.none) : <kbd>{kbd('⌘F')}</kbd>}</span>
    {shown && <ul ref={list} className="home-find-results" id="home-find-results" role="listbox" aria-label={FIND_COPY.results}>
      {rows.map((r, i) => <li key={r.key} id={`home-find-row-${first + i}`} role="option" aria-selected={first + i === current} className="home-find-row" data-current={first + i === current || undefined}
        // A press on a row must not blur the field first (the list would close under the pointer).
        onMouseDown={e => e.preventDefault()} onClick={() => onPick?.(r.key)}>
        <span className="home-find-row-n">{first + i + 1}</span><span className="home-find-row-name">{r.name}</span><span className="home-find-row-where">{r.held ? `${r.where} · ${r.held}` : r.where}</span>
      </li>)}
    </ul>}
  </label>
})
