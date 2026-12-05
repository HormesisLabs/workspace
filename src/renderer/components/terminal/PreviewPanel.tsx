import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTerminalStore } from '../../stores/terminalStore'
import { TerminalTabs } from './TerminalTabs'
import { TerminalSplitTree } from './TerminalSplitTree'
import { leaves } from '../../utils/splitTree'
import type { TerminalTab } from '../../stores/terminalStore'
import { SUPPORTED_CATEGORIES } from '../../views/preview-filetypes'

/** The previewed file path stored on a preview tab's view leaf. */
function previewPathOf(t: TerminalTab): string {
  const leaf = leaves(t.tree).find((l) => l.paneKind === 'view' && l.viewKind === 'preview')
  return (leaf?.viewState as { path?: string } | undefined)?.path ?? ''
}

/**
 * Right-side preview panel. Hosts the tabs assigned to the `right` layout
 * region — file previews opened by an agent (`openPreview`) or by clicking a
 * file path in a terminal.
 *
 * The dock is PART OF ONE MAIN TAB, the way that tab's terminal panes are. It
 * renders the region tabs whose `ownerTabId` is the tab you are looking at and
 * NOTHING else — not in the strip, not hidden behind it, not in the DOM. The
 * whole collection swaps when you switch tabs; what you are not looking at is
 * absent, not merely backgrounded.
 *
 * This is stricter than it needs to be to look right, deliberately. It used to
 * be one shared pile that followed you into every tab and project, so every
 * agent's artefacts accumulated in the same strip — B's documents sat one click
 * away while you read A's, and the newest of them read as though A had just
 * produced it. Hiding the foreign ones would fix the look and keep the pile.
 *
 * Unmounting them means a return re-mounts the pane. That costs no disk read:
 * the text kinds serve their last content from a per-path cache and revalidate
 * against mtime in the background (see views/Preview), and media panes are
 * `hw-file://` URLs the browser already has.
 *
 * Uses the same tab strip (TerminalTabs) and pane chrome (TerminalSplitTree)
 * as the main area, so previews look and behave like any other tab — minus
 * the "+" new-tab button, which doesn't apply here.
 */
const REGION = 'right'
const GLOBAL_KEY = '__global__'

/**
 * The dock tabs belonging to one main tab.
 *
 * A region tab with no `ownerTabId` predates per-tab ownership and belongs to
 * nobody: it is deliberately excluded rather than shown everywhere, which is
 * the behaviour this replaces. Exported for the tests that assert two tabs keep
 * distinct previews.
 */
export function regionTabsForOwner(
  tabs: Record<string, TerminalTab>,
  region: string,
  ownerTabId: string | null,
): TerminalTab[] {
  if (!ownerTabId) return []
  return Object.values(tabs).filter((t) => t.region === region && t.ownerTabId === ownerTabId)
}

interface PreviewPanelProps {
  /** Active project — used for the cwd of things launched from the dock. */
  activeDomainId: string | null
  /** The main tab on screen. The dock shows this tab's previews and no others;
   *  null (no tab open) means an empty dock. */
  activeMainTabId: string | null
  /** Working directory for things launched from the empty state (Terminal /
   *  Open file) — the active project's path, if any. */
  cwd?: string
  /** Hide the whole panel (the empty-state "Hide" affordance). */
  onClose?: () => void
}

export function PreviewPanel({
  activeDomainId,
  activeMainTabId,
  cwd,
  onClose,
}: PreviewPanelProps) {
  const tabsMap = useTerminalStore((s) => s.tabs)
  const removeTab = useTerminalStore((s) => s.removeTab)
  const closePane = useTerminalStore((s) => s.closePane)
  const setActivePane = useTerminalStore((s) => s.setActivePane)
  const reorderTabs = useTerminalStore((s) => s.reorderTabs)
  const addTab = useTerminalStore((s) => s.addTab)

  // THE dock collection — the only region tabs this component ever renders.
  // Everything downstream (strip, count, jump list, "close all", the mounted
  // panes) reads from this one list, so no other tab's documents can reach the
  // panel through any path.
  const regionTabs = useMemo(
    () => regionTabsForOwner(tabsMap, REGION, activeMainTabId),
    [tabsMap, activeMainTabId],
  )

  // Which preview is selected, remembered PER OWNER. Coming back to a tab
  // restores the preview you had up there rather than resetting to the newest —
  // the dock is part of that tab's state, same as its split layout.
  const [activeByOwner, setActiveByOwner] = useState<Record<string, string>>({})
  const [listOpen, setListOpen] = useState(false)
  // Every dock tab id we have seen, across ALL owners. "Fresh" has to mean
  // newly CREATED, not newly visible — tracking only the active owner's ids
  // would make every tab switch look like a burst of new previews.
  const seenIds = useRef<Set<string>>(new Set())

  const selectForOwner = (owner: string | null, tabId: string) => {
    if (!owner) return
    setActiveByOwner((prev) => (prev[owner] === tabId ? prev : { ...prev, [owner]: tabId }))
  }

  // A newly-opened preview becomes its OWNER's selection — including when that
  // owner is a tab the human isn't looking at, so it's waiting for them when
  // they get there. This reads the whole store rather than the rendered
  // collection: it records a SELECTION, never content, so an unrelated tab's
  // new preview updates a bookkeeping key and renders nothing here.
  const regionTabIndex = useTerminalStore((s) => s.tabs)
  useEffect(() => {
    const owned = Object.values(regionTabIndex).filter((t) => t.region === REGION && t.ownerTabId)
    const fresh = owned.filter((t) => !seenIds.current.has(t.id))
    seenIds.current = new Set(owned.map((t) => t.id))
    if (fresh.length === 0) return
    setActiveByOwner((prev) => {
      const next = { ...prev }
      for (const t of fresh) if (t.ownerTabId) next[t.ownerTabId] = t.id
      return next
    })
  }, [regionTabIndex])

  // Jump to an already-open preview when the same path is re-opened (the
  // "reused" case from openPreviewInRegion — both terminal click and agent).
  // Routed by OWNER, not to whatever is on screen: an agent refreshing its own
  // preview must not move the selection in the dock the human is reading.
  useEffect(() => {
    function onActivate(e: Event) {
      const detail = (e as CustomEvent<{ tabId: string; ownerTabId?: string }>).detail
      if (!detail?.tabId) return
      const owner =
        detail.ownerTabId ?? useTerminalStore.getState().tabs[detail.tabId]?.ownerTabId ?? null
      selectForOwner(owner, detail.tabId)
    }
    window.addEventListener('workspace-preview-activate', onActivate)
    return () => window.removeEventListener('workspace-preview-activate', onActivate)
  }, [])

  // Reorder this tab's previews in place, leaving every other tab in the same
  // domain list untouched. A dock tab lives in its owner's domain list
  // alongside main-grid tabs, so we only permute the slots the strip actually
  // showed and keep every other id where it was.
  function handleReorder(newPreviewOrder: string[]) {
    const byDomain = new Map<string | null, string[]>()
    for (const id of newPreviewOrder) {
      const t = tabsMap[id]
      if (!t) continue
      const list = byDomain.get(t.domainId) ?? []
      list.push(id)
      byDomain.set(t.domainId, list)
    }
    const state = useTerminalStore.getState()
    for (const [domainId, order] of byDomain) {
      const current = state.tabsByDomain[domainId ?? GLOBAL_KEY] ?? []
      const orderSet = new Set(order)
      let pi = 0
      const merged = current.map((id) => (orderSet.has(id) ? order[pi++] : id))
      void reorderTabs(domainId, merged)
    }
  }

  function closeAll() {
    setListOpen(false)
    for (const t of regionTabs) void removeTab(t.id)
  }

  // Shared "new pane" actions (Terminal / Browser / Open file) — used by both
  // the empty-state launcher and the "+" menu in the tab strip. Everything they
  // open joins the dock of the tab you opened it from, so it comes back with
  // that tab instead of trailing you around the workspace.
  const actions = usePanelActions(cwd, addTab, activeDomainId, activeMainTabId)

  const isEmpty = regionTabs.length === 0
  const remembered = activeMainTabId ? activeByOwner[activeMainTabId] : null
  const activeTabId = isEmpty
    ? null
    : remembered && regionTabs.some((t) => t.id === remembered)
      ? remembered
      : regionTabs[regionTabs.length - 1].id

  return (
    <div className="flex flex-col h-full bg-[rgb(var(--bg))]">
      {/* Header — labels the region, counts previews, lists them (jump to any
          when too many to tell apart), and closes them all at once. */}
      <div className="relative flex items-center gap-2 px-2 h-7 border-b border-[rgb(var(--border))] flex-shrink-0">
        <span className="text-[10px] font-semibold uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))]">
          Preview
        </span>
        {!isEmpty && (
          <button
            onClick={() => setListOpen((v) => !v)}
            title="Jump to a preview"
            className="text-[10px] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] flex items-center gap-0.5"
          >
            {regionTabs.length} <span className="text-[7px]">▾</span>
          </button>
        )}
        {isEmpty ? (
          onClose && (
            <button
              onClick={onClose}
              title="Hide preview panel"
              className="ml-auto text-[10px] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] transition-colors"
            >
              Hide
            </button>
          )
        ) : (
          <button
            onClick={closeAll}
            title="Close all previews"
            className="ml-auto text-[10px] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--err))] transition-colors"
          >
            Close all
          </button>
        )}

        {listOpen && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setListOpen(false)} />
            <div className="absolute left-2 top-7 z-50 max-h-[50vh] overflow-y-auto bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border-strong))] rounded-md shadow-xl py-1 min-w-[240px] max-w-[360px]">
              {regionTabs.map((t) => (
                <button
                  key={t.id}
                  onClick={() => {
                    selectForOwner(activeMainTabId, t.id)
                    setListOpen(false)
                  }}
                  title={previewPathOf(t)}
                  className={`w-full text-left px-2.5 py-1 transition-colors ${
                    t.id === activeTabId
                      ? 'bg-[rgb(var(--accent))]/15 text-[rgb(var(--accent))]'
                      : 'text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-panel))]/60'
                  }`}
                >
                  <div className="text-[11px] truncate">{t.title}</div>
                  <div className="text-[9px] text-[rgb(var(--fg-faint))] font-mono truncate">
                    {previewPathOf(t)}
                  </div>
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      {isEmpty && <PreviewLauncher actions={actions} />}
      {!isEmpty && (
        <TerminalTabs
          tabs={regionTabs}
          activeId={activeTabId!}
          onSelect={(id) => selectForOwner(activeMainTabId, id)}
          onClose={(id) => void removeTab(id)}
          onReorder={handleReorder}
          renderTrailing={<PanelAddMenu actions={actions} />}
        />
      )}

      {/* ONLY this tab's dock panes are mounted — another tab's documents are
          not in this tree at all. Within the collection we still keep every
          pane mounted and toggle visibility (the main grid's trick), so moving
          between THIS tab's own previews is instant. */}
      {!isEmpty && (
        <div className="flex-1 min-h-0 relative">
          {regionTabs.map((t) => {
            const isVisible = t.id === activeTabId
            return (
              <div
                key={t.id}
                className="absolute inset-0"
                style={{
                  visibility: isVisible ? 'visible' : 'hidden',
                  pointerEvents: isVisible ? 'auto' : 'none',
                  zIndex: isVisible ? 1 : 0,
                }}
                aria-hidden={!isVisible}
              >
                <TerminalSplitTree
                  node={t.tree}
                  tabId={t.id}
                  visibleTab={isVisible}
                  activePaneId={t.activePaneId}
                  onActivatePane={(paneId) => void setActivePane(t.id, paneId)}
                  onClosePane={(paneId) => void closePane(t.id, paneId)}
                  onTitleChange={() => {}}
                />
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

interface PanelActions {
  busy: boolean
  openTerminal: () => Promise<void>
  openBrowser: () => Promise<void>
  openFile: () => Promise<void>
}

/**
 * The three "open something in the right region" actions, shared by the
 * empty-state launcher and the "+" menu. A terminal spawns a shell pane, the
 * browser opens the in-app webview view, and "open file" picks a file via the
 * OS dialog and previews it. All land as global (domain-less) region tabs.
 */
function usePanelActions(
  cwd: string | undefined,
  addTab: ReturnType<typeof useTerminalStore.getState>['addTab'],
  activeDomainId: string | null,
  ownerTabId: string | null,
): PanelActions {
  const [busy, setBusy] = useState(false)

  async function resolveCwd(): Promise<string> {
    if (cwd) return cwd
    return window.workspace.getPath('home').catch(() => '')
  }

  async function run(fn: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    try {
      await fn()
    } catch {
      /* ignore — the panel stays put */
    } finally {
      setBusy(false)
    }
  }

  return {
    busy,
    openTerminal: () =>
      run(async () => {
        const dir = await resolveCwd()
        const sessionId = await window.workspace.createTerminal({ cwd: dir, kind: 'shell' })
        await addTab({
          sessionId,
          domainId: null,
          cwd: dir,
          title: 'Terminal',
          paneKind: 'shell',
          region: REGION,
          ownerTabId: ownerTabId ?? undefined,
        })
      }),
    openBrowser: () =>
      run(async () => {
        await window.workspace.tabs.createViewPane({
          viewKind: 'browser',
          domainId: null,
          title: 'Browser',
          region: REGION,
          ownerTabId: ownerTabId ?? undefined,
        })
      }),
    openFile: () =>
      run(async () => {
        const path = await window.workspace.openFileDialog({ defaultPath: cwd })
        if (path)
          await window.workspace.tabs.openPreviewInRegion({
            path,
            region: REGION,
            domainId: activeDomainId,
            ownerTabId: ownerTabId ?? undefined,
          })
      }),
  }
}

/**
 * Empty-state launcher for the preview panel. When no file/preview is open,
 * the panel becomes a small dock: open a shell terminal, an in-app browser, or
 * pick a file to preview — all of which land back here in the right region.
 */
function PreviewLauncher({ actions }: { actions: PanelActions }) {
  const { busy, openTerminal, openBrowser, openFile } = actions
  return (
    <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-3 px-4">
      <div className="grid grid-cols-1 gap-2 w-full max-w-[200px]">
        <LauncherButton label="Terminal" onClick={openTerminal} disabled={busy} icon={<TerminalGlyph />} />
        <LauncherButton label="Browser" onClick={openBrowser} disabled={busy} icon={<BrowserGlyph />} />
        <SupportedTypesHover side="bottom">
          <LauncherButton label="Open file…" onClick={openFile} disabled={busy} icon={<FileGlyph />} />
        </SupportedTypesHover>
      </div>
      <div className="text-[10px] text-[rgb(var(--fg-faint))] text-center leading-relaxed">
        Or drop a file anywhere in this panel.
      </div>
    </div>
  )
}

/**
 * Small rectangle listing every file type the preview can open, grouped the
 * same way the classifier routes them. Shown under the empty-state drop hint
 * and in the "+" menu so it's clear what "Open file" accepts.
 */
function SupportedTypes({ className }: { className?: string }) {
  return (
    <div
      className={`text-left rounded border border-[rgb(var(--border))]/50 p-2 space-y-1 ${className ?? ''}`}
      style={{ backgroundColor: 'rgb(var(--bg-elev))' }}
    >
      <div className="text-[9px] uppercase tracking-[0.15em] text-[rgb(var(--fg-faint))]">
        Can open
      </div>
      {SUPPORTED_CATEGORIES.map((c) => (
        <div key={c.label} className="flex gap-1.5">
          <span className="flex-shrink-0 w-[60px] text-[9px] text-[rgb(var(--fg-muted))]">{c.label}</span>
          <span className="flex-1 min-w-0 text-[9px] font-mono text-[rgb(var(--fg-faint))] leading-relaxed break-words">
            {c.exts.join(' ')}
          </span>
        </div>
      ))}
    </div>
  )
}

/**
 * Wraps a trigger (the "Open file…" button/menu item) and reveals the
 * {@link SupportedTypes} card as a floating popover while the pointer is over
 * the trigger — or over the popover itself, so you can scroll/read it.
 *
 * The card sits a few px off the trigger, so crossing that gap would otherwise
 * fire the trigger's mouseleave and dismiss it. A short close delay lets the
 * pointer bridge the gap: leaving either surface schedules a close; entering
 * the other cancels it.
 *
 * Positioned `fixed` from the trigger's rect (the "+" menu scrolls / is itself
 * fixed, so an absolute child would clip). `side` picks the anchor edge and we
 * flip/clamp to keep the ~240px card on-screen.
 */
function SupportedTypesHover({
  children,
  side = 'bottom',
}: {
  children: ReactNode
  side?: 'bottom' | 'right'
}) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const closeTimer = useRef<number | null>(null)

  function cancelClose() {
    if (closeTimer.current !== null) {
      clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }

  function open() {
    cancelClose()
    const r = ref.current?.getBoundingClientRect()
    if (!r) return
    const W = 240
    const Hest = 200
    const gap = 6
    if (side === 'right') {
      const left =
        r.right + gap + W <= window.innerWidth ? r.right + gap : Math.max(8, r.left - gap - W)
      const top = Math.min(r.top, Math.max(8, window.innerHeight - Hest - 8))
      setPos({ top, left })
    } else {
      const left = Math.min(r.left, window.innerWidth - W - 8)
      const top =
        r.bottom + gap + Hest <= window.innerHeight ? r.bottom + gap : Math.max(8, r.top - gap - Hest)
      setPos({ top, left })
    }
  }

  function scheduleClose() {
    cancelClose()
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null
      setPos(null)
    }, 140)
  }

  useEffect(() => () => cancelClose(), [])

  return (
    <div ref={ref} className="w-full" onMouseEnter={open} onMouseLeave={scheduleClose}>
      {children}
      {pos && (
        <div
          className="fixed z-[60] w-[240px]"
          style={{ top: pos.top, left: pos.left }}
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
        >
          <SupportedTypes className="max-h-[260px] overflow-y-auto shadow-xl" />
        </div>
      )}
    </div>
  )
}

/**
 * Browser-style "+" button. Rendered right after the last tab (Chrome-style),
 * it drops a small menu with the same three actions as the empty-state
 * launcher, so you can add a terminal / browser / file alongside what's open.
 *
 * The menu is `fixed`-positioned from the button's rect because the tab strip
 * scrolls horizontally (`overflow-x-auto`), which would otherwise clip an
 * absolutely-positioned dropdown.
 */
function PanelAddMenu({ actions }: { actions: PanelActions }) {
  const { busy, openTerminal, openBrowser, openFile } = actions
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    function onDown(e: MouseEvent) {
      const t = e.target as Node
      if (btnRef.current?.contains(t) || menuRef.current?.contains(t)) return
      setOpen(false)
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  function toggle() {
    if (open) {
      setOpen(false)
      return
    }
    const r = btnRef.current?.getBoundingClientRect()
    if (r) {
      // Clamp so a near-right-edge button keeps the 160px menu on-screen.
      setPos({ top: r.bottom + 4, left: Math.min(r.left, window.innerWidth - 168) })
    }
    setOpen(true)
  }

  function pick(fn: () => Promise<void>) {
    setOpen(false)
    void fn()
  }

  return (
    <>
      <button
        ref={btnRef}
        onClick={toggle}
        disabled={busy}
        title="Open a terminal, browser, or file"
        className="flex-shrink-0 w-6 h-6 flex items-center justify-center rounded-md text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] disabled:opacity-40 transition-colors"
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
          <path d="M6 2V10M2 6H10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>
      {open && pos && (
        <div
          ref={menuRef}
          className="fixed z-50 w-[220px] rounded border border-[rgb(var(--border-strong))] py-1 shadow-xl"
          style={{ top: pos.top, left: pos.left, backgroundColor: 'rgb(var(--bg-elev))' }}
        >
          <AddMenuItem label="Terminal" icon={<TerminalGlyph />} onClick={() => pick(openTerminal)} />
          <AddMenuItem label="Browser" icon={<BrowserGlyph />} onClick={() => pick(openBrowser)} />
          <SupportedTypesHover side="right">
            <AddMenuItem label="Open file…" icon={<FileGlyph />} onClick={() => pick(openFile)} />
          </SupportedTypesHover>
        </div>
      )}
    </>
  )
}

function AddMenuItem({ label, icon, onClick }: { label: string; icon: ReactNode; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="w-full flex items-center gap-2.5 px-2.5 py-1 text-[11px] text-[rgb(var(--fg))] hover:bg-[rgb(var(--accent))]/15 transition-colors"
    >
      <span className="flex-shrink-0 text-[rgb(var(--fg-faint))]">{icon}</span>
      <span>{label}</span>
    </button>
  )
}

function LauncherButton({
  label,
  onClick,
  disabled,
  icon,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  icon: ReactNode
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="w-full flex items-center gap-2.5 px-3 py-2 rounded-md border border-[rgb(var(--border))]/60 text-[12px] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] hover:border-[rgb(var(--accent))]/40 disabled:opacity-40 transition-colors"
    >
      <span className="flex-shrink-0 text-[rgb(var(--fg-faint))]">{icon}</span>
      <span>{label}</span>
    </button>
  )
}

function TerminalGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" stroke="currentColor" strokeWidth="1.1" />
      <path d="M4 6L6.5 8L4 10M8.5 10.5H11.5" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function BrowserGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.1" />
      <path d="M1.5 8H14.5M8 1.5C9.8 3.3 9.8 12.7 8 14.5C6.2 12.7 6.2 3.3 8 1.5Z" stroke="currentColor" strokeWidth="1.1" />
    </svg>
  )
}

function FileGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M3.5 1.5H9L12.5 5V14.5H3.5V1.5Z" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" />
      <path d="M9 1.5V5H12.5" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" />
    </svg>
  )
}
