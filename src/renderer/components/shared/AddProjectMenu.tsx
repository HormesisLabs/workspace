import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { Domain } from '../../../shared/types'
import { toast, toastError } from '../../lib/toast'
import { kbd } from '../../lib/platform'
import { prettyPath } from '../../../shared/paths'

/** Imperative handle exposed to parents — lets the projects-header
 *  right-click open the same menu the "+" button opens. */
export interface AddProjectMenuHandle {
  openMenu: () => void
  openScan: () => void
}

/**
 * Replacement for the bare "+ Add project" button. Two paths:
 *   1. Pick a folder — current behavior; native directory dialog
 *      → derive name from basename → create domain.
 *   2. Scan for projects — runs `workspace.projects.scan()` on the
 *      configured scan-root, lets the user multi-select, batch-creates
 *      domains. Same scanner the onboarding wizard uses.
 *
 * Both routes preserve existing projects (no duplicates — scan filters
 * out already-imported paths). Both attach to the first root domain by
 * default (matches the existing handleAddProject parent-finding rule).
 */

import { setAllFoldersExpanded } from '../../lib/sidebar-folders'
import { requestAgentSpawn } from '../../lib/spawn-request'

interface ScannedProject {
  path: string
  name: string
  markers: string[]
  hasPlanFile: boolean
  hasClaudeMd: boolean
}

interface Props {
  existingDomains: Domain[]
  onCreated: (domain: Domain) => void
  /** When true, render only a compact "+" icon button — meant to sit
   *  inline in the Projects header instead of as its own footer row. */
  compact?: boolean
}

type Mode = 'closed' | 'menu' | 'scan'

export const AddProjectMenu = forwardRef<AddProjectMenuHandle, Props>(function AddProjectMenu(
  { existingDomains, onCreated, compact = false }: Props,
  ref,
) {
  const [mode, setMode] = useState<Mode>('closed')
  useImperativeHandle(ref, () => ({
    openMenu: () => setMode('menu'),
    openScan: () => setMode('scan'),
  }))
  const [projects, setProjects] = useState<ScannedProject[] | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Resolved scan root + whether it exists — drives every mention of the root
  // so we show the real path scanned and can tell a missing folder apart from
  // an empty one. Always from the main process: the default is platform-
  // specific (`~/Work` vs `%USERPROFILE%\source`), so a renderer-side literal
  // named the wrong folder on Windows.
  const [rootInfo, setRootInfo] = useState<{ root: string; exists: boolean } | null>(null)
  const rootLabel = rootInfo ? prettyPath(rootInfo.root) : 'your projects folder'

  // Already-imported paths so we can filter scan results.
  const existingPaths = new Set(existingDomains.map((d) => d.projectPath).filter((p): p is string => !!p))
  // Monotonic scan id shared by the mount effect and handleChangeFolder so a
  // stale scan can't overwrite a newer one's results (see the effect below).
  const scanGenRef = useRef(0)

  // Resolve the root once up front so the menu's "Scan for projects…" row can
  // name it before any scan has run.
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const info = await window.workspace.projects.scanRootInfo()
        if (!cancelled) setRootInfo(info)
      } catch {
        // ignore — the label stays neutral until the scan resolves it
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (mode !== 'scan') return
    // Shared scan generation: handleChangeFolder starts a competing scan of a
    // user-picked root and bumps this counter, so a slower default-root scan
    // can't resolve last and overwrite the chosen folder's results. Cleanup
    // bumps it too, invalidating an in-flight scan when the menu closes.
    const gen = ++scanGenRef.current
    setProjects(null)
    setError(null)
    // Keep any root already resolved on mount so the header doesn't flash a
    // placeholder while this scan runs; the fresh info overwrites it below.
    ;(async () => {
      try {
        const [found, info] = await Promise.all([
          window.workspace.projects.scan(),
          window.workspace.projects.scanRootInfo(),
        ])
        if (gen !== scanGenRef.current) return
        setRootInfo(info)
        const fresh = found.filter((p) => !existingPaths.has(p.path))
        setProjects(fresh)
        setSelected(new Set(fresh.filter((p) => p.hasClaudeMd).map((p) => p.path)))
      } catch (err) {
        if (gen !== scanGenRef.current) return
        setError(err instanceof Error ? err.message : String(err))
      }
    })()
    return () => {
      scanGenRef.current++
    }
    // existingPaths derives from existingDomains; we want to refresh
    // when that changes too, but only when in scan mode.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode])

  async function handlePickFolder() {
    setMode('closed')
    try {
      const path = await window.workspace.openDirectoryDialog({ title: 'Select project folder' })
      if (!path) return
      if (existingPaths.has(path)) {
        toast({
          severity: 'info',
          title: 'Project already added',
          detail: prettyPath(path),
          ttlMs: 3000,
        })
        return
      }
      const name = path.split(/[\\/]/).filter(Boolean).pop() ?? 'New project'
      const created = (await window.workspace.createDomain({
        name,
        projectPath: path,
        // Top-level project (no parent). Earlier this nested new projects
        // under the first root — a leftover from the old single "Hormesis"
        // container group, which no longer exists.
      })) as Domain | null
      if (created) {
        // Fire-and-forget icon detection — the broadcast it emits will
        // make the sidebar re-render with the icon when ready.
        void window.workspace.detectDomainIcon({ domainId: created.id }).catch(() => undefined)
        onCreated(created)
        toast({ severity: 'info', title: `Added ${created.name}`, ttlMs: 2500 })
      }
    } catch (err) {
      toastError('Failed to add project', err)
    }
  }

  // Let the user browse to their own projects folder and scan it. Persists the
  // choice as the scan root (so it's the default next time) and re-scans
  // immediately. Needed on Windows especially, where the ~/Work default
  // doesn't exist.
  /**
   * "New agent in folder…" — pick any directory, make sure it IS a project
   * (reuse the existing one when the path already maps to a project, create it
   * otherwise), switch to it, and open a Claude pane there. Adding the folder
   * to Projects is deliberate: an agent working somewhere the sidebar can't
   * show would be invisible to the radar and unreachable after a restart.
   */
  async function handleNewAgentInFolder() {
    setMode('closed')
    try {
      const path = await window.workspace.openDirectoryDialog({
        title: 'Open an agent in folder',
      })
      if (!path) return

      // Exact path match first — don't create a duplicate project.
      let target = existingDomains.find((d) => d.projectPath === path) ?? null
      if (!target) {
        const name = path.split(/[\\/]/).filter(Boolean).pop() ?? 'New project'
        target = (await window.workspace.createDomain({
          name,
          projectPath: path,
        })) as Domain | null
        if (target) {
          void window.workspace
            .detectDomainIcon({ domainId: target.id })
            .catch(() => undefined)
          toast({ severity: 'info', title: `Added ${target.name}`, ttlMs: 2500 })
        }
      }
      if (!target) return

      // Switch first, then park the spawn — the grid for this project may not
      // be mounted yet, so requestAgentSpawn is drained on its mount.
      onCreated(target)
      requestAgentSpawn({ domainId: target.id, paneKind: 'claude' })
    } catch (err) {
      toastError('Failed to open agent', err)
    }
  }

  async function handleChangeFolder() {
    const path = await window.workspace.openDirectoryDialog({
      title: 'Choose a folder to scan for projects',
    })
    if (!path) return
    // Invalidate any in-flight default-root scan from the mount effect so it
    // can't resolve last and overwrite this picked-folder scan's results.
    const gen = ++scanGenRef.current
    void window.workspace.settings.setScanRoot(path).catch(() => undefined)
    setProjects(null)
    setError(null)
    // The user just picked this folder from the native dialog, so it exists.
    setRootInfo({ root: path, exists: true })
    // Clear any prior selection up front so a new scan (or an empty/errored one)
    // never carries stale checked paths from the previous folder.
    setSelected(new Set())
    try {
      const found = await window.workspace.projects.scan({ root: path })
      if (gen !== scanGenRef.current) return
      const fresh = found.filter((p) => !existingPaths.has(p.path))
      setProjects(fresh)
      setSelected(new Set(fresh.filter((p) => p.hasClaudeMd).map((p) => p.path)))
    } catch (err) {
      if (gen !== scanGenRef.current) return
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  function toggle(path: string) {
    setSelected((s) => {
      const next = new Set(s)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  function selectAll() {
    if (!projects) return
    setSelected(new Set(projects.map((p) => p.path)))
  }

  async function handleImport() {
    if (!projects) return
    setCreating(true)
    try {
      let lastCreated: Domain | null = null
      for (const path of selected) {
        const proj = projects.find((p) => p.path === path)
        if (!proj) continue
        const created = (await window.workspace.createDomain({
          name: proj.name,
          projectPath: proj.path,
          // Top-level project (no parent) — consistent with the pick-folder
          // path. Earlier this nested scan-imports under an arbitrary "first
          // parentless" domain (wrong); the old Hormesis container is gone.
        })) as Domain | null
        if (created) {
          lastCreated = created
          void window.workspace.detectDomainIcon({ domainId: created.id }).catch(() => undefined)
        }
      }
      setMode('closed')
      if (lastCreated) onCreated(lastCreated)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="relative">
      {compact ? (
        <button
          onClick={() => setMode((m) => (m === 'closed' ? 'menu' : 'closed'))}
          title="Add project (pick a folder or scan)"
          className="w-5 h-5 flex items-center justify-center rounded text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors"
        >
          <svg width="11" height="11" viewBox="0 0 12 12" fill="none">
            <path d="M6 2V10M2 6H10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
      ) : (
        <button
          onClick={() => setMode((m) => (m === 'closed' ? 'menu' : 'closed'))}
          title="Add a project — pick a folder or scan your workspace"
          className="w-full text-xs text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] text-left px-2 py-1.5 rounded hover:bg-[rgb(var(--bg-elev))] transition-colors flex items-center justify-between"
        >
          <span>+ Add project</span>
          {mode !== 'closed' && (
            <span className="text-[9px] text-[rgb(var(--fg-faint))]">·</span>
          )}
        </button>
      )}

      {mode === 'menu' && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setMode('closed')} />
          <div
            className={`absolute mt-1 z-40 bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border-strong))] rounded shadow-lg overflow-hidden ${
              compact
                ? 'right-0 w-[200px]'
                : 'left-2 right-2'
            }`}
          >
            <button
              onClick={handlePickFolder}
              className="w-full text-left px-3 py-2 hover:bg-[rgb(var(--bg-panel))]/60 transition-colors"
            >
              <div className="text-[11px] text-[rgb(var(--fg))]">Pick a folder…</div>
              <div className="text-[9px] text-[rgb(var(--fg-faint))]">Native directory picker</div>
            </button>
            <button
              onClick={() => setMode('scan')}
              className="w-full text-left px-3 py-2 hover:bg-[rgb(var(--bg-panel))]/60 transition-colors border-t border-[rgb(var(--border))]"
            >
              <div className="text-[11px] text-[rgb(var(--fg))]">Scan for projects…</div>
              <div className="text-[9px] text-[rgb(var(--fg-faint))]">
                Multi-select from {rootLabel}
              </div>
            </button>
            <button
              onClick={handleNewAgentInFolder}
              className="w-full text-left px-3 py-2 hover:bg-[rgb(var(--bg-panel))]/60 transition-colors border-t border-[rgb(var(--border))]"
            >
              <div className="text-[11px] text-[rgb(var(--fg))]">New agent in folder…</div>
              <div className="text-[9px] text-[rgb(var(--fg-faint))]">
                Adds the folder as a project, then opens Claude there
              </div>
            </button>
            <div className="border-t border-[rgb(var(--border))] flex">
              <button
                onClick={() => {
                  setAllFoldersExpanded(false)
                  setMode('closed')
                }}
                className="flex-1 text-left px-3 py-2 text-[11px] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-panel))]/60 transition-colors"
              >
                Collapse all
              </button>
              <button
                onClick={() => {
                  setAllFoldersExpanded(true)
                  setMode('closed')
                }}
                className="flex-1 text-left px-3 py-2 text-[11px] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-panel))]/60 transition-colors border-l border-[rgb(var(--border))]"
              >
                Expand all
              </button>
            </div>
          </div>
        </>
      )}

      {mode === 'scan' && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm"
          onClick={() => setMode('closed')}
        >
          <div
            className="w-[min(560px,92vw)] max-h-[80vh] flex flex-col bg-[rgb(var(--bg-panel))] border border-[rgb(var(--border-strong))] rounded-lg shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="px-4 py-2.5 border-b border-[rgb(var(--border))] flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-xs font-semibold text-[rgb(var(--fg))]">Scan for projects</h2>
                <p className="text-[10px] text-[rgb(var(--fg-muted))] mt-0.5 truncate">
                  Found under <code className="font-mono">{rootLabel}</code>. Already-imported projects are hidden.
                </p>
              </div>
              <button
                onClick={handleChangeFolder}
                title="Browse to a different folder to scan"
                className="flex-shrink-0 text-[10px] px-2 py-1 rounded border border-[rgb(var(--border-strong))] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors"
              >
                Change folder…
              </button>
            </header>

            <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3">
              {error ? (
                <div className="text-xs text-[rgb(var(--err))]">Failed: {error}</div>
              ) : !projects ? (
                <div className="text-xs text-[rgb(var(--fg-faint))] py-6 text-center">Scanning…</div>
              ) : projects.length === 0 ? (
                <div className="text-xs text-[rgb(var(--fg-faint))] py-6 text-center space-y-3">
                  {rootInfo && !rootInfo.exists ? (
                    <p>
                      That folder doesn&apos;t exist:{' '}
                      <span className="font-mono text-[rgb(var(--fg-muted))]">{prettyPath(rootInfo.root)}</span>.
                    </p>
                  ) : (
                    <p>
                      Scanned{' '}
                      <span className="font-mono text-[rgb(var(--fg-muted))]">{rootLabel}</span>{' '}
                      (depth 3) — no folders with a project marker (
                      <span className="font-mono">.git</span>,{' '}
                      <span className="font-mono">package.json</span>,{' '}
                      <span className="font-mono">CLAUDE.md</span>, …).
                    </p>
                  )}
                  <p>Adjust the scan root in Settings ({kbd('⌘,')}), or:</p>
                  <button
                    onClick={handleChangeFolder}
                    className="text-[11px] px-3 py-1 rounded border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 transition-colors"
                  >
                    Choose a different folder…
                  </button>
                </div>
              ) : (
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))] pb-2">
                    <span>{projects.length} new · {selected.size} selected</span>
                    <div className="flex gap-2">
                      <button onClick={selectAll} className="hover:text-[rgb(var(--fg))] transition-colors">
                        All
                      </button>
                      <button onClick={() => setSelected(new Set())} className="hover:text-[rgb(var(--fg))] transition-colors">
                        None
                      </button>
                    </div>
                  </div>
                  {projects.map((p) => {
                    const isSelected = selected.has(p.path)
                    return (
                      <label
                        key={p.path}
                        className={`flex items-start gap-2 px-2 py-1.5 rounded cursor-pointer transition-colors ${
                          isSelected ? 'bg-[rgb(var(--bg-elev))]' : 'hover:bg-[rgb(var(--bg-elev))]/60'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggle(p.path)}
                          className="mt-1"
                        />
                        <div className="flex-1 min-w-0">
                          <div className="text-xs font-medium text-[rgb(var(--fg))] truncate">{p.name}</div>
                          <div className="text-[10px] text-[rgb(var(--fg-faint))] font-mono truncate">
                            {prettyPath(p.path)}
                          </div>
                          <div className="text-[9px] text-[rgb(var(--fg-faint))] mt-0.5 flex gap-2">
                            {p.markers.includes('.git') && <span>git</span>}
                            {p.hasClaudeMd && <span className="text-[rgb(var(--accent))]">CLAUDE.md</span>}
                            {p.hasPlanFile && <span>PLAN.md</span>}
                            {p.markers.includes('package.json') && <span>npm</span>}
                            {p.markers.includes('pyproject.toml') && <span>python</span>}
                            {p.markers.includes('Cargo.toml') && <span>rust</span>}
                            {p.markers.includes('go.mod') && <span>go</span>}
                          </div>
                        </div>
                      </label>
                    )
                  })}
                </div>
              )}
            </div>

            <footer className="px-4 py-2 border-t border-[rgb(var(--border))] flex items-center justify-end gap-2">
              <button
                onClick={() => setMode('closed')}
                disabled={creating}
                className="text-[11px] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] px-2 py-1 rounded transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={handleImport}
                disabled={creating || selected.size === 0}
                className="text-[11px] px-3 py-1 rounded border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 transition-colors disabled:opacity-40"
              >
                {creating ? 'Creating…' : `Import ${selected.size}`}
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  )
})
