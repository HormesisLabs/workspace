import { ChevronRightIcon } from '../shared/Icons'

/**
 * The header band shared by the sidebar's sections (Recent, Projects).
 *
 * ONE component, not two matching ones: these are sibling sections and their
 * treatment has to be identical — a smaller header made Recent read as a
 * subheading hanging off Projects, which is exactly the confusion it caused.
 * Two copies would drift the moment either is restyled.
 *
 * The band itself is deliberately quiet (--bg-section, measured ~1.1:1 against
 * --bg-panel): the uppercase label, tracking and padding carry most of the
 * separation, and the band only has to hint at it. The label sits at
 * --fg-muted, which clears the AA floor on that band; --fg-faint does not.
 */

/** Shared by both sections so a restyle can't hit one and miss the other. */
export const SECTION_LABEL_CLASSES =
  'text-[11px] font-semibold text-[rgb(var(--fg-muted))] uppercase tracking-[0.15em]'

export function SectionHeader({
  label,
  collapsed,
  onToggle,
  right,
  onContextMenu,
  count,
}: {
  label: string
  collapsed: boolean
  onToggle: () => void
  /** Optional trailing control (e.g. the Projects "+" button). */
  right?: React.ReactNode
  /** Right-click on the whole band — Recent uses it for its sort menu. Bound
   *  on the band rather than the label so the target is the section, which is
   *  what the menu acts on. */
  onContextMenu?: (e: React.MouseEvent<HTMLDivElement>) => void
  /** Item count, drawn in the tree's right-aligned count column (§15: one header grid for every section). */
  count?: number
}) {
  return (
    <div
      onContextMenu={onContextMenu}
      className="sidebar-section-head bg-[rgb(var(--bg-section))] border-b border-[rgb(var(--border))] flex items-center justify-between"
    >
      <button
        type="button"
        onClick={onToggle}
        className="flex items-center gap-1 min-w-0 group"
        aria-expanded={!collapsed}
        title={collapsed ? `Show ${label}` : `Hide ${label}`}
      >
        {/* The caret is the affordance; it rotates rather than swapping glyphs
            so the header never changes width. */}
        <ChevronRightIcon
          size="xs"
          className={`flex-shrink-0 text-[rgb(var(--fg-faint))] group-hover:text-[rgb(var(--fg-muted))] transition-transform duration-150 ${
            collapsed ? '' : 'rotate-90'
          }`}
        />
        <span className={SECTION_LABEL_CLASSES}>{label}</span>
      </button>
      {count === undefined ? right : (
        <span className="sidebar-section-trail">
          {right}
          <span className="sidebar-section-count">{count}</span>
        </span>
      )}
    </div>
  )
}
