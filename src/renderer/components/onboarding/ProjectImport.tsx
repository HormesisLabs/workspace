import { useEffect, useRef, useState } from 'react'
import { prettyPath } from '../../../shared/paths'

/**
 * "Find projects in a folder": scans the resolved scan root for plausible
 * projects (`.git`, CLAUDE.md, package.json, …), shows them with checkboxes
 * (CLAUDE.md ones pre-selected) and batch-creates the selected ones.
 * "Change folder…" browses to a different root and remembers it.
 *
 * The scan root is always the one `scanRootInfo()` reports, never a
 * renderer-side literal: the default is platform-specific (`~/Work` on
 * macOS/Linux, `%USERPROFILE%\source` on Windows), and a stranger's default
 * usually doesn't exist — the empty state says so and offers the picker.
 */

interface ScannedProject {
  path: string
  name: string
  markers: string[]
  hasPlanFile: boolean
  hasClaudeMd: boolean
}

interface RootInfo {
  root: string
  exists: boolean
}

export function ProjectImport({ onImported, onBack }: { onImported: (firstDomainId: string | null) => void; onBack: () => void }) {
  const [projects, setProjects] = useState<ScannedProject[] | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [rootInfo, setRootInfo] = useState<RootInfo | null>(null)
  const [scanNonce, setScanNonce] = useState(0)
  // Monotonic scan id: a slow default-root scan can't land after a folder the user picked.
  const scanGenRef = useRef(0)

  // Cap the scan at 30 s so a slow disk or network mount can't leave "Scanning…" forever.
  useEffect(() => {
    const gen = ++scanGenRef.current
    setProjects(null)
    setError(null)
    ;(async () => {
      try {
        const SCAN_TIMEOUT_MS = 30_000
        const [found, info] = await Promise.race([
          Promise.all([window.workspace.projects.scan(), window.workspace.projects.scanRootInfo()]),
          new Promise<never>((_resolve, reject) => {
            setTimeout(() => reject(new Error(`Scan timed out after ${SCAN_TIMEOUT_MS / 1000}s. Use "Change folder…" to scan a smaller folder.`)), SCAN_TIMEOUT_MS)
          }),
        ])
        if (gen !== scanGenRef.current) return
        setRootInfo(info)
        setProjects(found)
        setSelected(new Set(found.filter((p) => p.hasClaudeMd).map((p) => p.path)))
      } catch (err) {
        if (gen !== scanGenRef.current) return
        setError(err instanceof Error ? err.message : String(err))
      }
    })()
    return () => {
      scanGenRef.current++
    }
  }, [scanNonce])

  async function handleChangeFolder() {
    const path = await window.workspace.openDirectoryDialog({ title: 'Choose a folder to scan for projects' })
    if (!path) return
    const gen = ++scanGenRef.current
    void window.workspace.settings.setScanRoot(path).catch(() => undefined)
    setProjects(null)
    setError(null)
    setRootInfo({ root: path, exists: true })
    setSelected(new Set())
    try {
      const found = await window.workspace.projects.scan({ root: path })
      if (gen !== scanGenRef.current) return
      setProjects(found)
      setSelected(new Set(found.filter((p) => p.hasClaudeMd).map((p) => p.path)))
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

  async function handleCreate() {
    if (!projects) return
    setCreating(true)
    try {
      let first: string | null = null
      for (const path of selected) {
        const proj = projects.find((p) => p.path === path)
        if (!proj) continue
        const d = await window.workspace.createDomain({ name: proj.name, projectPath: proj.path })
        first ??= (d as { id?: string } | null)?.id ?? null
      }
      onImported(first)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setCreating(false)
    }
  }

  const rootLabel = rootInfo ? prettyPath(rootInfo.root) : 'your projects folder'

  return (
    <>
      <div className="onb-body">
        <div className="onb-row">
          <div className="onb-row-main">
            <div className="onb-row-name">Scanning</div>
            <div className="onb-row-detail onb-mono" data-test="onboarding-scan-root">{rootLabel}</div>
          </div>
          <button type="button" className="onb-btn" onClick={handleChangeFolder} data-test="onboarding-change-folder" data-autofocus>Change folder…</button>
        </div>
        {error ? (
          <div>
            <p className="onb-error">Couldn't scan {rootLabel}. {error}</p>
            <div className="gcc-actions">
              <button type="button" className="onb-btn" onClick={() => setScanNonce((n) => n + 1)}>Scan again</button>
            </div>
          </div>
        ) : !projects ? (
          <p>Scanning {rootLabel}…</p>
        ) : projects.length === 0 ? (
          <div data-test="onboarding-empty">
            {rootInfo && !rootInfo.exists ? (
              <p>That folder doesn't exist: <span className="onb-mono">{rootLabel}</span>. Choose the folder your projects are in.</p>
            ) : (
              <p>
                Scanned <span className="onb-mono">{rootLabel}</span> (3 levels deep): no folders with a project marker
                (<span className="onb-mono">.git</span>, <span className="onb-mono">package.json</span>, <span className="onb-mono">CLAUDE.md</span>, …).
              </p>
            )}
          </div>
        ) : (
          <div className="onb-rows">
            <div className="onb-row-detail">{projects.length} found · {selected.size} selected</div>
            {projects.map((p) => (
              <label key={p.path} className="onb-row">
                <input type="checkbox" checked={selected.has(p.path)} onChange={() => toggle(p.path)} />
                <div className="onb-row-main">
                  <div className="onb-row-name">{p.name}</div>
                  <div className="onb-row-detail onb-mono">{prettyPath(p.path)}</div>
                </div>
              </label>
            ))}
          </div>
        )}
      </div>
      <footer className="onb-foot">
        <button type="button" className="onb-btn onb-btn-quiet" onClick={onBack}>Back</button>
        <button type="button" className="onb-btn onb-btn-primary" onClick={handleCreate} disabled={creating || selected.size === 0}>
          {creating ? 'Adding…' : `Add ${selected.size} ${selected.size === 1 ? 'project' : 'projects'}`}
        </button>
      </footer>
    </>
  )
}
