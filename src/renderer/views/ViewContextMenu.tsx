import { useEffect, useRef } from 'react'
import { TAB_COLORS } from '../../shared/tabColors'
import { kbd } from '../lib/platform'

/**
 * Trimmed right-click menu for view panes (Preview, Pulse, …). Only the
 * cross-cutting pane operations — Rename / Set color / Close — since the
 * xterm-only items in TerminalContextMenu (Find / Clear scrollback /
 * Reset terminal / Copy from selection) have no analogue here.
 *
 * Wire it to the view component's CHROME (top bar) rather than the whole
 * pane area so the browser's native context menu still works on image /
 * video / PDF content (save image, copy frame, etc.).
 */

interface Props {
  x: number
  y: number
  currentColorId?: string | null
  onAction: (action: Action) => void
  onClose: () => void
}

export type Action =
  | { kind: 'renamePane' }
  | { kind: 'setPaneColor'; colorId: string | null }
  | { kind: 'closePane' }

export function ViewContextMenu({ x, y, currentColorId, onAction, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null)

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

  const PAD = 8
  const W = 200
  const H = 180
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
      <Item label="Rename pane…" onClick={() => fire({ kind: 'renamePane' })} />
      <div className="px-2.5 pt-1 pb-1.5">
        <div className="text-[9px] text-[rgb(var(--fg-faint))] mb-1">Pane color</div>
        <div className="flex flex-wrap gap-1">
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
      <div className="my-1 h-px bg-[rgb(var(--border))]" />
      <Item label="Close pane" shortcut={kbd('⌘W')} onClick={() => fire({ kind: 'closePane' })} />
    </div>
  )
}

function Item({
  label,
  shortcut,
  onClick,
}: {
  label: string
  shortcut?: string
  onClick: () => void
}) {
  return (
    <button
      onClick={onClick}
      className="w-full text-left px-2.5 py-1 flex items-center justify-between text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors"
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
