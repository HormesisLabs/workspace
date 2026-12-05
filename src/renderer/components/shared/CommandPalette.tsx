import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { fuzzyFilter } from '../../utils/fuzzy'
import './command-palette.css'

/**
 * Generic command palette (⌘K). The caller supplies a flat, group-ordered list
 * of CommandItems; this component handles fuzzy filtering, group headers,
 * keyboard nav, and running the selected item. It replaces the project-only
 * QuickSwitcher — projects are now just one group among tabs, views, and
 * actions, so a single surface jumps anywhere instead of three bespoke lists.
 */

export interface CommandItem {
  /** Stable key (also the React key). */
  id: string
  title: string
  /** Right-aligned dim context (project name, path, …). */
  subtitle?: string
  /** Section label. Items are shown under a header per group; the group's
   *  first-appearance order in the supplied array is the section order. */
  group: string
  icon?: ReactNode
  /** Extra text folded into fuzzy matching but not displayed (aliases). */
  keywords?: string
  run: () => void | Promise<void>
}

interface Props {
  items: CommandItem[]
  placeholder?: string
  onClose: () => void
}

export function CommandPalette({ items, placeholder = 'Search projects, tabs, views…', onClose }: Props) {
  const [query, setQuery] = useState('')
  const [highlightedIdx, setHighlightedIdx] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const results = useMemo(() => {
    // Section order = first appearance of each group in `items`.
    const rank = new Map<string, number>()
    for (const it of items) if (!rank.has(it.group)) rank.set(it.group, rank.size)
    const base = query.trim()
      ? fuzzyFilter(query.trim(), items, (it) => `${it.title} ${it.subtitle ?? ''} ${it.keywords ?? ''}`).map(
          (r) => r.item,
        )
      : items
    // Stable sort by group keeps sections contiguous while preserving the
    // within-group order (fuzzy score when querying, caller order otherwise).
    return [...base].sort((a, b) => (rank.get(a.group) ?? 0) - (rank.get(b.group) ?? 0)).slice(0, 50)
  }, [query, items])

  // Reset highlight to the top when the query changes.
  useEffect(() => {
    setHighlightedIdx(0)
  }, [query])
  // Clamp the highlight if the result set shrinks because `items` changed while
  // the palette is open (a tab-title OSC update, a Tools-shelf entry appearing,
  // …). Without this the index can point past the end and Enter fires a stale
  // out-of-range command.
  useEffect(() => {
    setHighlightedIdx((i) => Math.min(i, Math.max(0, results.length - 1)))
  }, [results.length])

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  // Global Esc (capture) so it closes even if focus drifts off the input.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [onClose])

  // Keep the highlighted row in view.
  useEffect(() => {
    const item = listRef.current?.querySelector<HTMLElement>(`[data-idx="${highlightedIdx}"]`)
    item?.scrollIntoView({ block: 'nearest' })
  }, [highlightedIdx])

  async function activate(idx: number) {
    const it = results[idx]
    if (!it) return
    // Close first so the palette doesn't linger over the destination; the
    // action (navigate / create-view) runs after.
    onClose()
    await it.run()
  }

  function handleKey(e: React.KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setHighlightedIdx((i) => Math.min(i + 1, results.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setHighlightedIdx((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      void activate(highlightedIdx)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-start justify-center pt-[15vh]"
      onClick={onClose}
    >
      <div
        className="w-[560px] max-w-[92vw] bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border-strong))] rounded-lg shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="border-b border-[rgb(var(--border))] px-3">
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKey}
            placeholder={placeholder}
            className="w-full bg-transparent text-sm text-[rgb(var(--fg))] placeholder-[rgb(var(--fg-faint))] py-3 focus:outline-none"
          />
        </div>

        <div ref={listRef} className="cp-list max-h-[55vh] overflow-y-auto">
          {results.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-[rgb(var(--fg-faint))]">No matches.</div>
          ) : (
            results.map((it, i) => {
              const active = i === highlightedIdx
              const showHeader = i === 0 || results[i - 1].group !== it.group
              return (
                <div key={it.id}>
                  {showHeader && (
                    <div className="cp-section">
                      {it.group}
                    </div>
                  )}
                  <button
                    data-idx={i}
                    onMouseEnter={() => setHighlightedIdx(i)}
                    onClick={() => void activate(i)}
                    className={`cp-row transition-colors ${
                      active
                        ? 'bg-[rgb(var(--bg-panel))] text-[rgb(var(--fg))]'
                        : 'text-[rgb(var(--fg-muted))] hover:bg-[rgb(var(--bg-panel))]'
                    }`}
                  >
                    {it.icon && (
                      <span className={active ? 'text-[rgb(var(--accent))]' : 'text-[rgb(var(--fg-faint))]'}>
                        {it.icon}
                      </span>
                    )}
                    <span className="flex-1 text-left truncate">{it.title}</span>
                    {it.subtitle && (
                      <span className="cp-sub">
                        {it.subtitle}
                      </span>
                    )}
                  </button>
                </div>
              )
            })
          )}
        </div>

        <footer className="border-t border-[rgb(var(--border))] px-3 py-1.5 flex items-center gap-3 text-[10px] text-[rgb(var(--fg-faint))]">
          <span>
            <kbd className="font-mono">↑↓</kbd> navigate
          </span>
          <span>
            <kbd className="font-mono">↵</kbd> open
          </span>
          <span>
            <kbd className="font-mono">esc</kbd> close
          </span>
        </footer>
      </div>
    </div>
  )
}
