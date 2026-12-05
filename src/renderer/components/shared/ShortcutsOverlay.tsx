import { useEffect } from 'react'
import { kbd } from '../../lib/platform'

/**
 * Keyboard cheat sheet. Triggered by `?` (Shift+/) or `⌘?` from
 * anywhere. Groups every shortcut the workspace handles so you don't
 * have to context-switch to the README to recall something obscure.
 */

interface Props {
  onClose: () => void
}

interface ShortcutRow {
  keys: string
  label: string
}
interface ShortcutGroup {
  title: string
  rows: ShortcutRow[]
}

const GROUPS: ShortcutGroup[] = [
  {
    title: 'Navigation',
    rows: [
      { keys: kbd('⌘K'), label: 'Quick switch — projects / tabs' },
      { keys: kbd('⌘⇧R'), label: 'Claude session browser' },
      { keys: kbd('⌘,'), label: 'Settings' },
      { keys: kbd('⌘?'), label: 'This cheat sheet' },
      { keys: kbd('⌘1–⌘9'), label: 'Switch to tab N in the active project' },
    ],
  },
  {
    title: 'Tabs & panes',
    rows: [
      { keys: kbd('⌘T'), label: 'New shell tab' },
      { keys: `${kbd('⌘D')} / ${kbd('⌘⇧D')}`, label: 'Split current pane right / down (shell)' },
      { keys: `${kbd('⌘⌥D')} / ${kbd('⌘⌥⇧D')}`, label: 'Split current pane right / down (claude)' },
      { keys: kbd('⌘W'), label: 'Close current pane' },
    ],
  },
  {
    title: 'Inside a pane',
    rows: [
      { keys: kbd('⌘F'), label: 'Search in pane scrollback' },
      { keys: `${kbd('⌘C')} / ${kbd('⌘V')}`, label: 'Copy selection / paste' },
      { keys: 'Right-click', label: 'Context menu — search, open URL, paste, find, clear' },
    ],
  },
  {
    title: 'Sidebar & projects',
    rows: [
      { keys: 'Right-click project', label: 'Rename, set color/icon/path, archive, delete' },
      { keys: 'Right-click PROJECTS', label: 'Add project (pick folder / scan)' },
      { keys: 'Drag tab → project', label: 'Move tab to another project' },
    ],
  },
  {
    title: 'Other',
    rows: [
      { keys: kbd('⌘⌥I'), label: 'Toggle DevTools' },
      { keys: 'Esc', label: 'Close any open overlay / menu' },
    ],
  },
]

export function ShortcutsOverlay({ onClose }: Props) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-[min(560px,92vw)] max-h-[80vh] flex flex-col bg-[rgb(var(--bg-panel))] border border-[rgb(var(--border-strong))] rounded-lg shadow-2xl overflow-hidden"
      >
        <header className="px-4 py-2.5 border-b border-[rgb(var(--border))] flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-[0.2em] text-[rgb(var(--fg))]">
            Keyboard shortcuts
          </h2>
          <button
            onClick={onClose}
            title="Close (Esc)"
            className="text-[10px] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] px-2 py-0.5 rounded border border-[rgb(var(--border))] font-mono"
          >
            Esc
          </button>
        </header>
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
          {GROUPS.map((g) => (
            <section key={g.title}>
              <h3 className="text-[9px] uppercase tracking-[0.2em] font-semibold text-[rgb(var(--fg-faint))] mb-1.5">
                {g.title}
              </h3>
              <div className="space-y-0.5">
                {g.rows.map((r) => (
                  <div
                    key={r.keys + r.label}
                    className="flex items-center justify-between gap-3 px-1 py-0.5 text-[11px]"
                  >
                    <span className="text-[rgb(var(--fg-muted))] truncate">{r.label}</span>
                    <kbd className="font-mono text-[10px] text-[rgb(var(--fg))] bg-[rgb(var(--bg-elev))] px-1.5 py-0.5 rounded border border-[rgb(var(--border))] flex-shrink-0">
                      {r.keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
        <footer className="px-4 py-2 border-t border-[rgb(var(--border))] text-[9px] text-[rgb(var(--fg-faint))]">
          Tip: right-click almost anything — projects, the agents pill, terminal panes.
        </footer>
      </div>
    </div>
  )
}
