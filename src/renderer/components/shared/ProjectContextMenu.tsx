import { useEffect, useRef, useState } from 'react'
import { openJudgeDecisions } from '../judge/JudgeHost'
import type { Domain } from '../../../shared/types'
import { TAB_COLORS } from '../../../shared/tabColors'
import { leaves } from '../../../shared/splitTree'
import { useTerminalStore } from '../../stores/terminalStore'
import { toast, toastError } from '../../lib/toast'
import { setAllFoldersExpanded } from '../../lib/sidebar-folders'
import { requestAgentSpawn } from '../../lib/spawn-request'
import { fileManager } from '../../lib/platform'

/**
 * Right-click menu for a sidebar project row. Positioned at the mouse
 * coords, clamped to the viewport. Closes on outside-click, Escape, or
 * after an action commits.
 *
 * All write actions delegate to the workspace IPC bridge. The sidebar
 * doesn't need to refresh manually — every mutation here triggers a
 * DOMAINS_UPDATED broadcast that the layout already subscribes to.
 */

interface Props {
  domain: Domain
  x: number
  y: number
  onClose: () => void
  onOpenSettings: () => void
  /** Switch the workspace to a project. Needed because spawning a pane
   *  targets the ACTIVE project's grid — see lib/spawn-request. */
  onSelectProject?: (domain: Domain) => void
}

type Mode = 'menu' | 'rename' | 'color' | 'confirmDelete' | 'confirmArchive'

/** Count the open tabs + live panes (PTY sessions) a project owns. Archiving
 *  is a soft flag and never touches these on its own, so we use this to warn
 *  before hiding a project that's actively running something. */
function runningSummary(domainId: string): { tabCount: number; paneCount: number } {
  const tabs = useTerminalStore.getState().getTabsForDomain(domainId)
  const paneCount = tabs.reduce((n, t) => n + leaves(t.tree).length, 0)
  return { tabCount: tabs.length, paneCount }
}

export function ProjectContextMenu({
  domain,
  x,
  y,
  onClose,
  onOpenSettings,
  onSelectProject,
}: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const [mode, setMode] = useState<Mode>('menu')
  const [renameValue, setRenameValue] = useState(domain.name)
  const [busy, setBusy] = useState<string | null>(null)
  // 383 r2: this project's folder is a git worktree of another project's repository: offer the move (never automatic).
  const [worktreeOwner, setWorktreeOwner] = useState<{ ownerId: string; ownerName: string; worktree: string } | null>(null)
  useEffect(() => {
    let live = true
    if (!domain.projectPath) return
    void Promise.resolve(window.workspace.worktreeMergeInfo?.({ domainId: domain.id }))
      .then((info) => { if (live) setWorktreeOwner(info?.canMerge ?? null) })
      .catch(() => { /* no offer when main cannot say */ })
    return () => { live = false }
  }, [domain.id, domain.projectPath])
  async function moveIntoOwner() {
    if (!worktreeOwner) return
    setBusy('merge')
    try {
      const r = await window.workspace.worktreeMerge({ domainId: domain.id })
      if (r.ok) toast({ severity: 'info', title: `Moved into ${r.parentName}`, detail: `${r.tabs} tab${r.tabs === 1 ? '' : 's'} moved. Reopen "${domain.name}" from Archived projects to move them back.`, ttlMs: 12_000 })
      else toastError('Could not move the project', new Error(r.error))
      onClose()
    } catch (err) {
      toastError('Could not move the project', err)
    } finally {
      setBusy(null)
    }
  }

  // Outside-click / Escape close. Capture outside-clicks on mousedown so
  // a click that lands on (e.g.) another project still closes us first.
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

  // Clamp position so the menu stays on-screen.
  const PAD = 8
  const W = 220
  const H = 320 // rough; real height is fine to overflow into the viewport
  const left = Math.min(x, window.innerWidth - W - PAD)
  const top = Math.min(y, window.innerHeight - H - PAD)

  async function commitRename() {
    const name = renameValue.trim()
    if (!name || name === domain.name) {
      onClose()
      return
    }
    setBusy('rename')
    try {
      await window.workspace.updateDomain({ domainId: domain.id, name })
    } catch (err) {
      toastError('Rename failed', err)
    } finally {
      setBusy(null)
      onClose()
    }
  }

  async function setColor(colorId: string | null) {
    setBusy('color')
    try {
      await window.workspace.setDomainColor({ domainId: domain.id, colorId })
    } catch (err) {
      toastError('Set color failed', err)
    } finally {
      setBusy(null)
      onClose()
    }
  }

  async function setPath() {
    const path = await window.workspace.openDirectoryDialog({
      title: `Set folder for ${domain.name}`,
    })
    if (!path) {
      onClose()
      return
    }
    setBusy('path')
    try {
      await window.workspace.updateDomain({ domainId: domain.id, projectPath: path })
      // Icon detection is cheap and idempotent — re-run since the path changed.
      void window.workspace.detectDomainIcon({ domainId: domain.id }).catch(() => undefined)
    } catch (err) {
      toastError('Set folder failed', err)
    } finally {
      setBusy(null)
      onClose()
    }
  }

  async function setIconFromFile() {
    const path = await window.workspace.openImageDialog({
      title: `Choose an icon for ${domain.name}`,
      defaultPath: domain.projectPath ?? undefined,
    })
    if (!path) {
      onClose()
      return
    }
    setBusy('icon')
    try {
      const result = await window.workspace.setDomainIcon({ domainId: domain.id, path })
      if (!result.ok) {
        toast({
          severity: 'warn',
          title: 'Could not set icon',
          detail: result.error ?? 'Pick a PNG / SVG / JPG under 256KB.',
          ttlMs: 6000,
        })
      }
    } catch (err) {
      toastError('Set icon failed', err)
    } finally {
      setBusy(null)
      onClose()
    }
  }

  async function openIssues() {
    try {
      const tab = await window.workspace.tabs.createViewPane({
        viewKind: 'issues',
        domainId: domain.id,
        title: 'Tasks',
        initialState: { projectId: domain.id },
      })
      // Jump to the new pane (reuses the toast/agent navigate handler).
      window.dispatchEvent(
        new CustomEvent('workspace-navigate', { detail: { domainId: domain.id, tabId: tab.id } }),
      )
    } catch (err) {
      toastError('Open tasks failed', err)
    } finally {
      onClose()
    }
  }

  async function reDetectIcon() {
    setBusy('icon')
    try {
      const result = await window.workspace.detectDomainIcon({ domainId: domain.id })
      if (!result.ok) {
        toast({
          severity: 'warn',
          title: 'No icon found',
          detail: 'Looked in the conventional paths (assets/icon.*, resources/icon.*, …) but found nothing. Drop a file there or pick one in the project settings.',
          ttlMs: 6000,
        })
      }
    } catch (err) {
      toastError('Icon detection failed', err)
    } finally {
      setBusy(null)
      onClose()
    }
  }

  async function openInFinder() {
    if (!domain.projectPath) return onClose()
    try {
      await window.workspace.revealInFinder(domain.projectPath)
    } catch (err) {
      toastError(`Open in ${fileManager} failed`, err)
    }
    onClose()
  }

  async function openInExternalTerminal() {
    if (!domain.projectPath) return onClose()
    try {
      const r = await window.workspace.openExternalTerminal(domain.projectPath)
      if (!r.ok) toastError('Open in Terminal failed', new Error(r.error ?? 'unknown'))
    } catch (err) {
      toastError('Open in Terminal failed', err)
    }
    onClose()
  }

  async function openInEditor() {
    if (!domain.projectPath) return onClose()
    try {
      const result = await window.workspace.openInEditor(domain.projectPath)
      if (result && !result.ok) {
        toast({
          severity: 'warn',
          title: 'No GUI editor found',
          detail: result.error ?? 'Install VS Code / Cursor / Sublime, or set $VISUAL to a GUI editor.',
          ttlMs: 6000,
        })
      }
    } catch (err) {
      toastError('Open in editor failed', err)
    }
    onClose()
  }

  // Entry point from the menu. If the project has open panes, ask what to do
  // with them first (stop vs. leave running); otherwise archive straight away.
  function onArchiveClick() {
    if (runningSummary(domain.id).tabCount > 0) {
      setMode('confirmArchive')
    } else {
      void doArchive(false)
    }
  }

  async function doArchive(stopRunning: boolean) {
    setBusy('archive')
    try {
      if (stopRunning) {
        // Closing a tab kills its leaves' PTY sessions (tab-store.removeTab),
        // so this is how we actually stop the project's running processes.
        const tabs = useTerminalStore.getState().getTabsForDomain(domain.id)
        await Promise.all(tabs.map((t) => useTerminalStore.getState().removeTab(t.id)))
      }
      await window.workspace.updateDomain({ domainId: domain.id, isActive: false })
      toast({ severity: 'info', title: `Archived ${domain.name}`, ttlMs: 2500 })
    } catch (err) {
      toastError('Archive failed', err)
    } finally {
      setBusy(null)
      onClose()
    }
  }

  // "Delete" no longer destroys anything — it moves the project to the Trash
  // (recoverable). Permanent deletion happens only from Settings → Trash.
  async function del() {
    setBusy('delete')
    try {
      await window.workspace.updateDomain({
        domainId: domain.id,
        isActive: false,
        trashedAt: new Date().toISOString(),
      })
      toast({ severity: 'info', title: `Moved ${domain.name} to Trash`, ttlMs: 2500 })
    } catch (err) {
      toastError('Move to Trash failed', err)
    } finally {
      setBusy(null)
      onClose()
    }
  }

  /** Open an agent pane in this project's root. */
  function newAgentHere() {
    onSelectProject?.(domain)
    requestAgentSpawn({ domainId: domain.id, paneKind: 'claude' })
    onClose()
  }

  /** Open an agent in a SUBDIRECTORY of this project — same project, same
   *  sidebar row, pane just starts deeper in the tree (monorepo packages,
   *  a service folder). No new project is created for a path we already own. */
  async function newAgentInSubfolder() {
    onClose()
    try {
      const path = await window.workspace.openDirectoryDialog({
        title: `Open an agent inside ${domain.name}`,
        defaultPath: domain.projectPath ?? undefined,
      })
      if (!path) return
      onSelectProject?.(domain)
      requestAgentSpawn({ domainId: domain.id, paneKind: 'claude', cwd: path })
    } catch (err) {
      toastError('Failed to open agent', err)
    }
  }

  return (
    <div
      ref={ref}
      style={{ left, top, width: W }}
      className="fixed z-[60] bg-[rgb(var(--bg-panel))] border border-[rgb(var(--border-strong))] rounded shadow-2xl py-1 text-[11px] text-[rgb(var(--fg))] select-none"
      onContextMenu={(e) => e.preventDefault()}
    >
      {mode === 'menu' && (
        <>
          <Header label={domain.name} />
          <Item
            label="Project settings…"
            accent
            onClick={() => {
              onOpenSettings()
              onClose()
            }}
          />
          <Divider />
          <Item label="New agent here" onClick={newAgentHere} />
          <Item
            label="New agent in subfolder…"
            onClick={newAgentInSubfolder}
            disabled={!domain.projectPath}
          />
          <Item label="Collapse all folders" onClick={() => { setAllFoldersExpanded(false); onClose() }} />
          <Divider />
          <Item label="Rename…" shortcut="↵" onClick={() => setMode('rename')} />
          <Item label="Set color…" onClick={() => setMode('color')} />
          <Item label="Open tasks" onClick={openIssues} disabled={!domain.projectPath} />
          <Item label="Decisions…" onClick={() => { openJudgeDecisions(domain.id); onClose() }} />
          <Item label="Set folder…" onClick={setPath} />
          <Item label="Set icon…" onClick={setIconFromFile} />
          <Item label="Auto-detect icon" onClick={reDetectIcon} disabled={!domain.projectPath} />
          <Divider />
          <Item
            label={`Open in ${fileManager}`}
            onClick={openInFinder}
            disabled={!domain.projectPath}
          />
          <Item
            label="Open in editor"
            onClick={openInEditor}
            disabled={!domain.projectPath}
          />
          <Item
            label="Open in Terminal"
            onClick={openInExternalTerminal}
            disabled={!domain.projectPath}
          />
          <Divider />
          {worktreeOwner && <Item label={`Move into ${worktreeOwner.ownerName}`} onClick={() => void moveIntoOwner()} disabled={busy === 'merge'} />}
          <Item label="Archive" onClick={onArchiveClick} />
          <Item label="Delete…" danger onClick={() => setMode('confirmDelete')} />
        </>
      )}

      {mode === 'rename' && (
        <div className="px-2 py-2">
          <div className="text-[9px] uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))] mb-1">
            Rename
          </div>
          <input
            autoFocus
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void commitRename()
              if (e.key === 'Escape') onClose()
            }}
            disabled={busy === 'rename'}
            className="w-full bg-[rgb(var(--bg))] border border-[rgb(var(--border))] rounded px-2 py-1 text-[11px] focus:outline-none focus:border-[rgb(var(--accent))]/60"
          />
          <div className="flex justify-end gap-2 mt-2">
            <button
              onClick={onClose}
              className="text-[10px] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] px-2 py-0.5 rounded"
            >
              Cancel
            </button>
            <button
              onClick={() => void commitRename()}
              disabled={busy === 'rename'}
              className="text-[10px] px-2 py-0.5 rounded border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 disabled:opacity-50"
            >
              Save
            </button>
          </div>
        </div>
      )}

      {mode === 'color' && (
        <div className="px-2 py-2">
          <div className="flex items-center justify-between mb-1.5">
            <div className="text-[9px] uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))]">
              Set color
            </div>
            <button
              onClick={() => void setColor(null)}
              title="Clear color"
              className="text-[9px] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))]"
            >
              Clear
            </button>
          </div>
          <div className="grid grid-cols-6 gap-1">
            {TAB_COLORS.map((c) => {
              const active = domain.colorId === c.id
              return (
                <button
                  key={c.id}
                  onClick={() => void setColor(c.id)}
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

      {mode === 'confirmArchive' && (() => {
        const { tabCount, paneCount } = runningSummary(domain.id)
        return (
          <div className="px-2 py-2">
            <div className="text-[10px] text-[rgb(var(--fg))] mb-1">
              Archive "{domain.name}"?
            </div>
            <div className="text-[9px] text-[rgb(var(--fg-faint))] mb-2 leading-snug">
              It has {tabCount} open tab{tabCount === 1 ? '' : 's'} ({paneCount} pane
              {paneCount === 1 ? '' : 's'}) with running processes. Stopping closes them and
              kills their agents/shells. Keeping them runs them hidden until you restore the
              project.
            </div>
            <div className="flex flex-col gap-1.5">
              <button
                onClick={() => void doArchive(true)}
                disabled={busy === 'archive'}
                className="w-full text-[10px] px-2 py-1 rounded border border-[rgb(var(--err))]/40 text-[rgb(var(--err))] hover:bg-[rgb(var(--err))]/10 disabled:opacity-50 text-left"
              >
                Stop processes &amp; archive
              </button>
              <button
                onClick={() => void doArchive(false)}
                disabled={busy === 'archive'}
                className="w-full text-[10px] px-2 py-1 rounded border border-[rgb(var(--border-strong))] text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] disabled:opacity-50 text-left"
              >
                Archive, keep running (hidden)
              </button>
              <button
                onClick={() => setMode('menu')}
                className="self-end text-[10px] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] px-2 py-0.5 rounded"
              >
                Cancel
              </button>
            </div>
          </div>
        )
      })()}

      {mode === 'confirmDelete' && (
        <div className="px-2 py-2">
          <div className="text-[10px] text-[rgb(var(--fg))] mb-1">Move "{domain.name}" to Trash?</div>
          <div className="text-[9px] text-[rgb(var(--fg-faint))] mb-2 leading-snug">
            The project leaves the sidebar and goes to the Trash. You can restore
            it or delete it permanently anytime from Settings → Trash.
          </div>
          <div className="flex justify-end gap-2">
            <button
              onClick={() => setMode('menu')}
              className="text-[10px] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] px-2 py-0.5 rounded"
            >
              Cancel
            </button>
            <button
              onClick={() => void del()}
              disabled={busy === 'delete'}
              className="text-[10px] px-2 py-0.5 rounded border border-[rgb(var(--err))]/40 text-[rgb(var(--err))] hover:bg-[rgb(var(--err))]/10 disabled:opacity-50"
            >
              Move to Trash
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function Header({ label }: { label: string }) {
  return (
    <div className="px-2.5 pt-1 pb-1.5 text-[9px] uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))] truncate border-b border-[rgb(var(--border))] mb-1">
      {label}
    </div>
  )
}

function Divider() {
  return <div className="my-1 h-px bg-[rgb(var(--border))]" />
}

function Item({
  label,
  onClick,
  shortcut,
  disabled,
  danger,
  accent,
}: {
  label: string
  onClick: () => void
  shortcut?: string
  disabled?: boolean
  danger?: boolean
  accent?: boolean
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`w-full text-left px-2.5 py-1 flex items-center justify-between transition-colors ${
        disabled
          ? 'text-[rgb(var(--fg-faint))]/50 cursor-not-allowed'
          : danger
            ? 'text-[rgb(var(--err))] hover:bg-[rgb(var(--err))]/10'
            : accent
              ? 'text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10'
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
