import { useEffect, useRef, useState } from 'react'
import { TAB_COLORS, swatchForColorId } from '../../utils/tabColors'

/**
 * Right-click menu for a tab GROUP: rename, recolor, dissolve.
 *
 * Shared by the two surfaces that draw groups — the sidebar project tree and
 * the horizontal tab strip — so a group offers the same actions wherever you
 * right-click it. (It started as `SidebarGroupMenu` inside WorkspaceLayout;
 * the strip needed the identical menu, so it moved here rather than being
 * duplicated.)
 */
export function GroupContextMenu({
  x,
  y,
  group,
  currentColorId,
  onRename,
  onDissolve,
  onSetColor,
  onClose,
}: {
  x: number
  y: number
  group: string
  currentColorId: string
  onRename: (next: string) => void
  onDissolve: () => void
  onSetColor: (colorId: string | null) => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [draft, setDraft] = useState(group)
  const [showColors, setShowColors] = useState(false)
  useEffect(() => {
    function onDown(e: MouseEvent) {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        if (showColors) setShowColors(false)
        else onClose()
      }
    }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose, showColors])
  const left = Math.min(x, window.innerWidth - 200 - 8)
  const top = Math.min(y, window.innerHeight - 260 - 8)
  return (
    <div
      ref={ref}
      style={{ left, top, width: 200 }}
      className="fixed z-[60] bg-[rgb(var(--bg-panel))] border border-[rgb(var(--border-strong))] rounded shadow-2xl py-1 text-[11px] text-[rgb(var(--fg))] select-none"
      onContextMenu={(e) => e.preventDefault()}
    >
      {!showColors ? (
        <>
          <div className="px-2.5 py-1">
            <div className="text-[9px] uppercase tracking-[0.15em] text-[rgb(var(--fg-faint))] mb-1">
              Rename group
            </div>
            <input
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && draft.trim() && draft.trim() !== group) {
                  onRename(draft.trim())
                  onClose()
                }
                if (e.key === 'Escape') {
                  e.preventDefault()
                  onClose()
                }
              }}
              className="w-full bg-[rgb(var(--bg))] border border-[rgb(var(--border))] rounded px-2 py-1 text-[11px] focus:outline-none focus:border-[rgb(var(--accent))]/60"
            />
          </div>
          <button
            onClick={() => setShowColors(true)}
            className="w-full text-left px-2.5 py-1 text-[rgb(var(--fg-muted))] hover:bg-[rgb(var(--bg-elev))] hover:text-[rgb(var(--fg))] flex items-center gap-2"
          >
            <span
              className="w-2.5 h-2.5 rounded-full flex-shrink-0"
              style={{ backgroundColor: swatchForColorId(currentColorId) }}
            />
            Set color
          </button>
          <button
            onClick={() => {
              onDissolve()
              onClose()
            }}
            className="w-full text-left px-2.5 py-1 text-[rgb(var(--fg-faint))] hover:bg-[rgb(var(--bg-elev))] hover:text-[rgb(var(--fg))]"
          >
            Dissolve group (ungroup all)
          </button>
        </>
      ) : (
        <>
          <div className="px-2.5 pt-1 pb-1.5">
            <div className="text-[9px] uppercase tracking-[0.15em] text-[rgb(var(--fg-faint))] mb-2 flex items-center justify-between">
              <span>Set color</span>
              <button
                onClick={() => {
                  onSetColor(null)
                  onClose()
                }}
                className="text-[9px] normal-case tracking-normal text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]"
              >
                Clear
              </button>
            </div>
            <div className="grid grid-cols-6 gap-1">
              {TAB_COLORS.map((c) => (
                <button
                  key={c.id}
                  onClick={() => {
                    onSetColor(c.id)
                    onClose()
                  }}
                  title={c.name}
                  className={`w-6 h-6 rounded-md transition-transform hover:scale-110 ${
                    c.id === currentColorId ? 'ring-2 ring-offset-1 ring-offset-[rgb(var(--bg-panel))] ring-white/50' : ''
                  }`}
                  style={{ backgroundColor: c.swatch }}
                />
              ))}
            </div>
          </div>
          <button
            onClick={() => setShowColors(false)}
            className="px-2.5 py-0.5 text-[10px] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]"
          >
            ← Back
          </button>
        </>
      )}
    </div>
  )
}
