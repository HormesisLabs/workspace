import { useEffect, useRef, useState } from 'react'
import type { Domain } from '../../../shared/types'
import { TAB_COLORS } from '../../../shared/tabColors'
import { kbd } from '../../lib/platform'

/**
 * Right-click menu for a terminal tab. Rendered at the click coords
 * with viewport-edge clamping. Closes on Esc / outside-click / after
 * any action.
 *
 * Actions:
 *   - Rename
 *   - Set color (palette submenu)
 *   - Move to project (submenu of every active project)
 *   - Close tab
 *   - Close other tabs in this project
 */

interface Props {
  tabId: string
  tabTitle: string
  tabColorId: string | null
  projectId: string | null
  /** Every other tab in this project, for "close others". */
  siblingTabIds: string[]
  domains: Domain[]
  x: number
  y: number
  onClose: () => void
  onRename: () => void
  onSetColor: (colorId: string | null) => void | Promise<void>
  onCloseTab: () => void
  onCloseOthers: () => void
  onMoveToProject: (domainId: string) => void | Promise<void>
  /** This tab's current group, and the other group names in this project
   *  (for the "Move to group" picker). */
  currentGroup?: string | null
  existingGroups?: string[]
  onSetGroup?: (group: string | null) => void | Promise<void>
  /** Kill + respawn every PTY in the tab. Optional so older call sites
   *  that haven't wired this up yet keep working (the menu item will
   *  be hidden if absent). */
  onRestartTab?: () => void | Promise<void>
}

type Mode = 'menu' | 'color' | 'move' | 'group'

export function TabContextMenu({
  tabId,
  tabTitle: _tabTitle,
  tabColorId,
  projectId,
  siblingTabIds,
  domains,
  x,
  y,
  onClose,
  onRename,
  onSetColor,
  onCloseTab,
  onCloseOthers,
  onMoveToProject,
  currentGroup,
  existingGroups,
  onSetGroup,
  onRestartTab,
}: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const [mode, setMode] = useState<Mode>('menu')
  const [newGroup, setNewGroup] = useState('')

  useEffect(() => {
    function onDown(e: MouseEvent) {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    function onKey(e: KeyboardEvent) {
      // A sub-mode input (e.g. new-group) that wants Escape to mean "go back"
      // calls preventDefault; honor that instead of closing the whole menu.
      if (e.key === 'Escape' && !e.defaultPrevented) onClose()
    }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  const PAD = 8
  const W = 220
  const H = 320
  const left = Math.min(x, window.innerWidth - W - PAD)
  const top = Math.min(y, window.innerHeight - H - PAD)

  // For "Move to project" we hide the current project (no-op).
  const moveTargets = domains.filter((d) => d.isActive && d.id !== projectId)

  return (
    <div
      ref={ref}
      style={{ left, top, width: W }}
      className="fixed z-[60] bg-[rgb(var(--bg-panel))] border border-[rgb(var(--border-strong))] rounded shadow-2xl py-1 text-[11px] text-[rgb(var(--fg))] select-none"
      onContextMenu={(e) => e.preventDefault()}
    >
      {mode === 'menu' && (
        <>
          <Item label="Rename…" shortcut="2x click" onClick={() => { onRename(); onClose() }} />
          <Item label="Set color…" onClick={() => setMode('color')} />
          {onRestartTab && (
            <Item label="Restart" onClick={() => { void onRestartTab(); onClose() }} />
          )}
          <Divider />
          {onSetGroup && (
            <Item
              label={currentGroup ? `Group: ${currentGroup} …` : 'Move to group…'}
              onClick={() => setMode('group')}
            />
          )}
          <Item
            label="Move to project…"
            disabled={moveTargets.length === 0}
            onClick={() => setMode('move')}
          />
          <Divider />
          <Item label="Close tab" shortcut={kbd('⌘W')} onClick={() => { onCloseTab(); onClose() }} />
          <Item
            label="Close other tabs"
            disabled={siblingTabIds.length === 0}
            onClick={() => { onCloseOthers(); onClose() }}
          />
        </>
      )}

      {mode === 'color' && (
        <div className="px-2 py-2">
          <div className="flex items-center justify-between mb-1.5">
            <div className="text-[9px] uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))]">
              Set tab color
            </div>
            <button
              onClick={() => { void onSetColor(null); onClose() }}
              title="Clear"
              className="text-[9px] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))]"
            >
              Clear
            </button>
          </div>
          <div className="grid grid-cols-6 gap-1">
            {TAB_COLORS.map((c) => {
              const active = tabColorId === c.id
              return (
                <button
                  key={c.id}
                  onClick={() => { void onSetColor(c.id); onClose() }}
                  title={c.name}
                  className={`w-6 h-6 rounded transition-transform hover:scale-110 ${
                    active ? 'ring-2 ring-[rgb(var(--accent))]' : ''
                  }`}
                  style={{ backgroundColor: c.swatch }}
                />
              )
            })}
          </div>
          <button
            onClick={() => setMode('menu')}
            className="mt-2 text-[10px] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]"
          >
            ← Back
          </button>
        </div>
      )}

      {mode === 'move' && (
        <div className="px-2 py-2 max-h-[260px] overflow-y-auto">
          <div className="text-[9px] uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))] mb-1.5">
            Move {tabId.slice(0, 6)} to…
          </div>
          {moveTargets.map((d) => (
            <button
              key={d.id}
              onClick={() => { void onMoveToProject(d.id); onClose() }}
              className="w-full text-left px-2 py-1 hover:bg-[rgb(var(--bg-elev))] rounded text-[11px] truncate"
            >
              {d.name}
            </button>
          ))}
          <button
            onClick={() => setMode('menu')}
            className="mt-2 text-[10px] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]"
          >
            ← Back
          </button>
        </div>
      )}

      {mode === 'group' && onSetGroup && (
        <div className="px-2 py-2 max-h-[280px] overflow-y-auto">
          <div className="text-[9px] uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))] mb-1.5">
            Move to group
          </div>
          {(existingGroups ?? []).map((g) => (
            <button
              key={g}
              onClick={() => { void onSetGroup(g); onClose() }}
              className={`w-full text-left px-2 py-1 hover:bg-[rgb(var(--bg-elev))] rounded text-[11px] truncate flex items-center justify-between ${
                g === currentGroup ? 'text-[rgb(var(--accent))]' : ''
              }`}
            >
              <span className="truncate">{g}</span>
              {g === currentGroup && <span className="text-[9px]">✓</span>}
            </button>
          ))}
          {currentGroup && (
            <button
              onClick={() => { void onSetGroup(null); onClose() }}
              className="w-full text-left px-2 py-1 hover:bg-[rgb(var(--bg-elev))] rounded text-[11px] text-[rgb(var(--fg-faint))]"
            >
              Ungroup
            </button>
          )}
          <div className="mt-1.5 flex items-center gap-1">
            <input
              autoFocus
              value={newGroup}
              onChange={(e) => setNewGroup(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newGroup.trim()) {
                  void onSetGroup(newGroup.trim())
                  onClose()
                }
                if (e.key === 'Escape') {
                  e.preventDefault() // "back to menu", don't close the whole menu
                  setNewGroup('')
                  setMode('menu')
                }
              }}
              placeholder="New group…"
              className="flex-1 bg-[rgb(var(--bg))] border border-[rgb(var(--border))] rounded px-2 py-1 text-[11px] focus:outline-none focus:border-[rgb(var(--accent))]/60"
            />
          </div>
          <button
            onClick={() => {
              setNewGroup('')
              setMode('menu')
            }}
            className="mt-2 text-[10px] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]"
          >
            ← Back
          </button>
        </div>
      )}
    </div>
  )
}

function Divider() {
  return <div className="my-1 h-px bg-[rgb(var(--border))]" />
}

function Item({
  label,
  shortcut,
  onClick,
  disabled,
}: {
  label: string
  shortcut?: string
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`w-full text-left px-2.5 py-1 flex items-center justify-between transition-colors ${
        disabled
          ? 'text-[rgb(var(--fg-faint))]/50 cursor-not-allowed'
          : 'text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))]'
      }`}
    >
      <span>{label}</span>
      {shortcut && (
        <span className="text-[9px] text-[rgb(var(--fg-faint))] font-mono">{shortcut}</span>
      )}
    </button>
  )
}
