import { useEffect, useRef } from 'react'

/**
 * The sidebar's section context menu: a "Sort by" radio group plus optional
 * per-section items (view toggles, actions) under a divider.
 *
 * ONE component for Recent and Projects, deliberately — the same reasoning as
 * SectionHeader: sibling sections whose treatment must be identical, and two
 * matching menus would drift the moment either is restyled. It also keeps the
 * chrome identical to the sidebar's tab and group menus — fixed position from
 * the click, dismissed by an outside mousedown or Escape. A menu that behaves
 * differently from its neighbours is a small tax every time it opens.
 *
 * The current mode carries a radio dot rather than only a highlight: "which of
 * these am I in" should be answerable without comparing shades.
 *
 * DIRECTION follows the column-header idiom: clicking the mode you are already
 * in flips it (for the modes where a reverse means anything — the caller says
 * which), and the active row wears the arrow. The flip keeps the menu open,
 * like the check items: changing a view option and watching the list respond
 * is the whole interaction. Picking a DIFFERENT mode always lands in its
 * natural direction — carrying a reversal across modes would make "Name" mean
 * Z→A because of something you did to another ordering last week.
 */
const WIDTH = 236

export function SortMenu<M extends string>({
  x,
  y,
  ariaLabel,
  modes,
  labels,
  hints,
  mode,
  reversed = false,
  reversibleModes = [],
  onPick,
  onToggleReversed,
  onClose,
  children,
}: {
  x: number
  y: number
  ariaLabel: string
  modes: readonly M[]
  labels: Record<M, string>
  hints: Record<M, string>
  mode: M
  /** Is the CURRENT mode running opposite its natural direction? */
  reversed?: boolean
  /** Modes whose order can meaningfully flip (e.g. name, activity — never a
   *  manual arrangement). Clicking the active one of these toggles direction. */
  reversibleModes?: readonly M[]
  onPick: (mode: M) => void
  /** Required whenever reversibleModes is non-empty. */
  onToggleReversed?: () => void
  onClose: () => void
  /** Extra section-specific items, rendered under a divider. Use SortMenuItem /
   *  SortMenuCheckItem so the rows match the radio group's metrics. */
  children?: React.ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    function onDown(e: MouseEvent) {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' && !e.defaultPrevented) onClose()
    }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  const left = Math.min(x, window.innerWidth - WIDTH - 8)
  const top = Math.min(y, window.innerHeight - 260 - 8)

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={ariaLabel}
      style={{ left, top, width: WIDTH }}
      className="fixed z-[60] bg-[rgb(var(--bg-panel))] border border-[rgb(var(--border-strong))] rounded shadow-2xl py-1 text-[11px] text-[rgb(var(--fg))] select-none"
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="px-2.5 py-1 text-[9px] uppercase tracking-[0.15em] text-[rgb(var(--fg-faint))]">
        Sort by
      </div>
      {modes.map((m) => {
        const active = m === mode
        const reversible = reversibleModes.includes(m) && !!onToggleReversed
        const togglesDirection = active && reversible
        return (
          <button
            key={m}
            role="menuitemradio"
            aria-checked={active}
            title={togglesDirection ? 'Click again to reverse the order' : undefined}
            onClick={() => {
              if (togglesDirection) {
                // Stays open, like the check items: flip and watch the list.
                onToggleReversed!()
                return
              }
              onPick(m)
              onClose()
            }}
            className="w-full flex items-start gap-2 px-2.5 py-1 text-left hover:bg-[rgb(var(--bg-elev))] transition-colors"
          >
            <span
              aria-hidden
              className={`mt-[3px] flex-shrink-0 w-2 h-2 rounded-full border ${
                active
                  ? 'bg-[rgb(var(--accent))] border-[rgb(var(--accent))]'
                  : 'border-[rgb(var(--border-strong))]'
              }`}
            />
            <span className="min-w-0 flex-1">
              <span className={active ? 'text-[rgb(var(--fg))]' : ''}>{labels[m]}</span>
              <span className="block text-[10px] text-[rgb(var(--fg-faint))] leading-snug">
                {hints[m]}
              </span>
            </span>
            {/* The direction arrow — only the ACTIVE reversible mode wears it,
                pointing the way the list currently runs. */}
            {togglesDirection && (
              <span
                aria-label={reversed ? 'reversed order' : 'natural order'}
                className="flex-shrink-0 mt-[1px] text-[10px] text-[rgb(var(--accent))]"
              >
                {reversed ? '↑' : '↓'}
              </span>
            )}
          </button>
        )
      })}
      {children != null && <div className="my-1 border-t border-[rgb(var(--border))]" />}
      {children}
    </div>
  )
}

/** A plain action row (e.g. "Clear recent"). */
export function SortMenuItem({
  onClick,
  title,
  children,
}: {
  onClick: () => void
  title?: string
  children: React.ReactNode
}) {
  return (
    <button
      role="menuitem"
      onClick={onClick}
      title={title}
      className="w-full text-left px-2.5 py-1 hover:bg-[rgb(var(--bg-elev))] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] transition-colors"
    >
      {children}
    </button>
  )
}

/**
 * A checkable view option (platform convention: view toggles live in the
 * list's context menu). The checkmark column matches the radio dots' metrics
 * so the two groups align; toggling does NOT close the menu — flipping a view
 * option and watching the list respond is the whole interaction.
 */
export function SortMenuCheckItem({
  checked,
  onToggle,
  title,
  children,
}: {
  checked: boolean
  onToggle: (next: boolean) => void
  title?: string
  children: React.ReactNode
}) {
  return (
    <button
      role="menuitemcheckbox"
      aria-checked={checked}
      onClick={() => onToggle(!checked)}
      title={title}
      className="w-full flex items-center gap-2 px-2.5 py-1 text-left hover:bg-[rgb(var(--bg-elev))] transition-colors"
    >
      <span
        aria-hidden
        className={`flex-shrink-0 w-2 text-center text-[10px] leading-none ${
          checked ? 'text-[rgb(var(--accent))]' : 'text-transparent'
        }`}
      >
        ✓
      </span>
      <span className={checked ? 'text-[rgb(var(--fg))]' : 'text-[rgb(var(--fg-muted))]'}>
        {children}
      </span>
    </button>
  )
}
