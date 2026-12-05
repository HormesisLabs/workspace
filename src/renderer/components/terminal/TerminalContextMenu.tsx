import { useEffect, useRef } from 'react'
import { TAB_COLORS } from '../../../shared/tabColors'
import { kbd, fileManager } from '../../lib/platform'
import { FEATURES } from '../../../shared/feature-flags'
import { AllowedForAgent } from '../shared/AllowedForAgent'

/**
 * iTerm-style right-click menu for the terminal pane.
 *
 * The menu is selection-aware:
 *   - With a selection, you get Copy + search-engine items + smart
 *     "Open URL" / "Reveal in Finder" if the selection parses as a
 *     URL or filesystem path.
 *   - Without a selection, you get Paste + Select All + Clear + Find.
 *
 * Closes on Escape, outside-click, and after any action commits.
 */

interface Props {
  x: number
  y: number
  selection: string
  /** Current user-set color for the pane (drives the swatch checkmark). */
  currentColorId?: string | null
  /** Whether this pane lives in a split — gates the "Eject to new tab" item
   *  (a lone pane is already its own tab, so there's nothing to eject). */
  canEject?: boolean
  /** Fleet role of this pane, if any. 'chief' unlocks "Tile fleet"; any
   *  membership unlocks "Remove from fleet". */
  fleetRole?: 'chief' | 'worker' | null
  /** True for a Claude pane bound to a conversation — unlocks the read-only
   *  "View subagents" item. */
  canViewSubagents?: boolean
  /** Claude pane with a conversation: the OTHER accounts it can move to. */
  moveTargets?: Array<{ id: string; label: string; quota?: { weekLeftPercent: number | null; stale: boolean } }>
  /** 441 r2: a Claude agent pane's stable id: its "Allowed for this agent" list (shown when it has any). */
  allowPaneId?: string
  /** Called for every action so the parent can route to xterm / clipboard. */
  onAction: (action: Action) => void
  onClose: () => void
}

export type Action =
  | { kind: 'copy' }
  | { kind: 'paste' }
  | { kind: 'selectAll' }
  | { kind: 'clear' }
  | { kind: 'reset' }
  | { kind: 'find' }
  | { kind: 'searchGoogle'; text: string }
  | { kind: 'searchStackOverflow'; text: string }
  | { kind: 'searchMdn'; text: string }
  | { kind: 'searchGitHub'; text: string }
  | { kind: 'openUrl'; url: string }
  | { kind: 'revealPath'; path: string }
  | { kind: 'quickLook'; path: string }
  /** Open the selected path in the workspace preview pane (right region) —
   *  the right-click counterpart to left-clicking a file link. */
  | { kind: 'openPreview'; path: string }
  /** Open the selected path in a GUI editor (VS Code / Cursor / $EDITOR). */
  | { kind: 'openInEditor'; path: string }
  /** User opened the rename flow — parent shows a prompt and persists. */
  | { kind: 'renamePane' }
  /** Set or clear (null) this pane's palette color. */
  | { kind: 'setPaneColor'; colorId: string | null }
  /** Kill the running PTY (and whatever agent is inside) and respawn
   *  with the same params. */
  | { kind: 'restartPane' }
  /** Pull this pane out of its split into a brand-new tab (PTY preserved). */
  | { kind: 'ejectToNewTab' }
  /** Chief only — tile this fleet's chief + workers into one tab side by side. */
  | { kind: 'tileFleet' }
  /** Drop this pane from its fleet (clears its chief/worker membership). */
  | { kind: 'removeFromFleet' }
  /** Open the read-only in-process (Agent/Task-tool) subagent viewer for this
   *  Claude pane, beside it. */
  | { kind: 'viewSubagents' }
  | { kind: 'changeModel' }
  | { kind: 'restoreTranscript' }
  /** Move this Claude pane's agent to another account, conversation intact. */
  | { kind: 'moveToAccount'; accountId: string; label: string; when?: 'idle' }

const URL_RE = /^https?:\/\/\S+$/i
// A loose "looks like a path" heuristic. POSIX absolute or home-relative, a
// Windows drive path (`D:\…` / `D:/…`), something containing a slash and a
// recognisable extension, OR a bare `name.ext` (e.g. `README.md`) — the last
// resolves against the pane cwd. Tilde-expansion is the caller's job.
const PATH_RE = /^(?:\/|~\/)\S+$|^[a-z]:[\\/]\S+$|\/\S+\.[a-z0-9]+$|^[\w.\-]+\.[a-z0-9]{1,8}$/i

/** "95 % left" / "quota unknown": the same words the move gate and the login card use. */
export function quotaText(q: { weekLeftPercent: number | null; stale: boolean } | undefined): string {
  if (!q || q.weekLeftPercent === null) return 'quota unknown'
  return `${q.weekLeftPercent} % left${q.stale ? ' (old reading)' : ''}`
}

export function TerminalContextMenu({ x, y, selection, currentColorId, canEject, fleetRole, canViewSubagents, moveTargets, allowPaneId, onAction, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const trimmed = selection.trim()
  const hasSelection = trimmed.length > 0
  const isUrl = hasSelection && URL_RE.test(trimmed)
  const isPath = hasSelection && !isUrl && PATH_RE.test(trimmed)
  // Cap the label preview so a paragraph of selected text doesn't blow
  // out the menu width.
  const preview = trimmed.length > 28 ? trimmed.slice(0, 25) + '…' : trimmed

  useEffect(() => {
    function onDown(e: MouseEvent) {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  // Clamp to viewport so the menu isn't clipped by the right/bottom edges.
  const PAD = 8
  const W = 240
  const H = 360
  const left = Math.min(x, window.innerWidth - W - PAD)
  const top = Math.min(y, window.innerHeight - H - PAD)

  function fire(action: Action) {
    onAction(action)
    onClose()
  }

  return (
    <div
      ref={ref}
      style={{ left, top, width: W }}
      className="fixed z-[60] bg-[rgb(var(--bg-panel))] border border-[rgb(var(--border-strong))] rounded shadow-2xl py-1 text-[11px] text-[rgb(var(--fg))] select-none"
      onContextMenu={(e) => e.preventDefault()}
    >
      <Item
        label="Copy"
        shortcut={kbd('⌘C')}
        disabled={!hasSelection}
        onClick={() => fire({ kind: 'copy' })}
      />
      <Item label="Paste" shortcut={kbd('⌘V')} onClick={() => fire({ kind: 'paste' })} />
      <Item label="Select all" shortcut={kbd('⌘A')} onClick={() => fire({ kind: 'selectAll' })} />

      {hasSelection && (
        <>
          <Divider />
          {isUrl && (
            <Item
              label={`Open ${preview}`}
              accent
              onClick={() => fire({ kind: 'openUrl', url: trimmed })}
            />
          )}
          {isPath && (
            <>
              <Item
                label={`Open "${preview}" in preview`}
                accent
                onClick={() => fire({ kind: 'openPreview', path: trimmed })}
              />
              <Item
                label={`Quick Look "${preview}"`}
                shortcut={kbd('␣')}
                onClick={() => fire({ kind: 'quickLook', path: trimmed })}
              />
              <Item
                label={`Open "${preview}" in editor`}
                onClick={() => fire({ kind: 'openInEditor', path: trimmed })}
              />
              <Item
                label={`Reveal "${preview}" in ${fileManager}`}
                onClick={() => fire({ kind: 'revealPath', path: trimmed })}
              />
            </>
          )}
          <Item
            label={`Search Google for "${preview}"`}
            onClick={() => fire({ kind: 'searchGoogle', text: trimmed })}
          />
          <Item
            label={`Search Stack Overflow for "${preview}"`}
            onClick={() => fire({ kind: 'searchStackOverflow', text: trimmed })}
          />
          <Item
            label={`Search GitHub for "${preview}"`}
            onClick={() => fire({ kind: 'searchGitHub', text: trimmed })}
          />
          <Item
            label={`Search MDN for "${preview}"`}
            onClick={() => fire({ kind: 'searchMdn', text: trimmed })}
          />
        </>
      )}

      <Divider />
      <Item label="Find…" shortcut={kbd('⌘F')} onClick={() => fire({ kind: 'find' })} />
      <Item label="Clear scrollback" onClick={() => fire({ kind: 'clear' })} />
      <Item label="Reset terminal" onClick={() => fire({ kind: 'reset' })} />

      <Divider />
      <Item label="Restart pane" onClick={() => fire({ kind: 'restartPane' })} />
      {canEject && (
        <Item label="Eject to new tab" onClick={() => fire({ kind: 'ejectToNewTab' })} />
      )}
      {canViewSubagents && <Item label="Restore transcript" onClick={() => fire({ kind: 'restoreTranscript' })} />}
      {canViewSubagents && <Item label="Model…" onClick={() => fire({ kind: 'changeModel' })} />}
      {FEATURES.fleet && canViewSubagents && (
        <Item label="View subagents" onClick={() => fire({ kind: 'viewSubagents' })} />
      )}
      {FEATURES.fleet && fleetRole === 'chief' && (
        <Item label="Tile fleet" accent onClick={() => fire({ kind: 'tileFleet' })} />
      )}
      {FEATURES.fleet && fleetRole && (
        <Item label="Remove from fleet" onClick={() => fire({ kind: 'removeFromFleet' })} />
      )}
      {/* 275 r3 (VERDICT F3): one row per account. The row moves now (with its confirm); "when idle" is the same row's
          secondary control — an always-busy agent is never caught idle, so it queues the move for its next idle boundary.
          Dividers set the block apart, so "Rename pane…" no longer reads as one more account. */}
      {moveTargets && moveTargets.length > 0 && (
        <>
          <Divider />
          <div role="group" aria-label="Move to account">
            <div className="px-2.5 pb-0.5 text-[10px] text-[rgb(var(--fg-faint))]">Move to account</div>
            {moveTargets.map((t) => (
              <div key={t.id} data-move-target={t.id} className="flex items-center hover:bg-[rgb(var(--bg-elev))]">
                <button
                  onClick={() => fire({ kind: 'moveToAccount', accountId: t.id, label: t.label })}
                  className="flex-1 min-w-0 text-left pl-2.5 pr-1 py-1 truncate text-[rgb(var(--fg))]"
                >
                  {`${t.label} · ${quotaText(t.quota)}`}
                </button>
                <button
                  onClick={() => fire({ kind: 'moveToAccount', accountId: t.id, label: t.label, when: 'idle' })}
                  aria-label={`Move to ${t.label} when idle`}
                  title="Move it at its next idle moment instead of now"
                  className="flex-shrink-0 pl-1 pr-2.5 py-1 text-[10px] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))]"
                >
                  when idle
                </button>
              </div>
            ))}
          </div>
          <Divider />
        </>
      )}
      {allowPaneId && <AllowedForAgent paneId={allowPaneId} />}
      <Item label="Rename pane…" onClick={() => fire({ kind: 'renamePane' })} />
      <div className="px-2.5 pt-1 pb-1.5">
        <div className="text-[9px] text-[rgb(var(--fg-faint))] mb-1">Pane color</div>
        <div className="flex flex-wrap gap-1">
          {/* "Clear color" pip — empty circle, picked when nothing is set. */}
          <button
            onClick={() => fire({ kind: 'setPaneColor', colorId: null })}
            title="No color"
            className={`w-4 h-4 rounded-full border transition ${
              !currentColorId
                ? 'border-[rgb(var(--fg))]'
                : 'border-[rgb(var(--border))] hover:border-[rgb(var(--fg-muted))]'
            }`}
            style={{ backgroundColor: 'transparent' }}
          />
          {TAB_COLORS.map((c) => {
            const active = currentColorId === c.id
            return (
              <button
                key={c.id}
                onClick={() => fire({ kind: 'setPaneColor', colorId: c.id })}
                title={c.name}
                className={`w-4 h-4 rounded-full border transition ${
                  active
                    ? 'border-[rgb(var(--fg))] ring-1 ring-[rgb(var(--fg))]'
                    : 'border-[rgb(var(--border))]/40 hover:border-[rgb(var(--fg-muted))]'
                }`}
                style={{ backgroundColor: c.swatch }}
              />
            )
          })}
        </div>
      </div>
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
  accent,
}: {
  label: string
  shortcut?: string
  onClick: () => void
  disabled?: boolean
  accent?: boolean
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`w-full text-left px-2.5 py-1 flex items-center justify-between transition-colors ${
        disabled
          ? 'text-[rgb(var(--fg-faint))]/50 cursor-not-allowed'
          : accent
            ? 'text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10'
            : 'text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))]'
      }`}
    >
      <span className="truncate pr-2">{label}</span>
      {shortcut && (
        <span className="text-[9px] text-[rgb(var(--fg-faint))] font-mono flex-shrink-0">
          {shortcut}
        </span>
      )}
    </button>
  )
}
