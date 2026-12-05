import { useEffect, useState, useRef } from 'react'
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels'
import type { SplitNode, LeafNode, PaneKind, AgentKind } from '../../utils/splitTree'
import { isLeaf, leaves, balancedSplitPercent, isAgentKind } from '../../utils/splitTree'
import { ProviderMark } from '../shared/ProviderMark'
import { basename } from '../../../shared/paths'
import { TerminalPane } from './TerminalPane'
import { ProjectGlyph, useTabProject } from '../shared/ProjectGlyph'
import { PaneArchived } from './PaneArchived'
import { PaneRestoring } from './PaneRestoring'
import { kbd } from '../../lib/platform'
import { ErrorBoundary } from '../shared/ErrorBoundary'
import { getView } from '../../views/registry'
import { ejectPaneToNewTab } from '../../lib/eject-pane'
import { ViewContextMenu, type Action as ViewMenuAction } from '../../views/ViewContextMenu'
import './SignInSteps.css'
// Side-effect import: registers built-in view components. Add new view kinds
// by importing their file here so they show up in the registry on app boot.
import '../../views/Pulse'
import '../../views/ProjectPulse'
import '../../views/Preview'
import '../../views/Dynamic'
import '../../views/Shelf'
import '../../views/Issues'
import '../../views/Daily'
import '../../views/Gallery'
import '../../views/Browser'
import '../../views/Subagents'
import '../../views/AgentGraph'
import '../../views/Measures'
import '../../views/Memory'
import '../../views/AgentInteractions'
import '../../views/SurfaceView'
import '../../views/Reports'
import '../../views/Org'

interface Props {
  node: SplitNode
  tabId: string
  visibleTab: boolean
  activePaneId: string
  onActivatePane: (paneId: string) => void
  onClosePane: (paneId: string) => void
  onTitleChange: (paneId: string, title: string) => void
  /** True when this node is rendered inside a split (i.e. its tab has more
   *  than one pane). Threaded from the branch renderer so leaves know whether
   *  the "eject to new tab" affordance applies — a lone pane has nothing to
   *  eject. Defaults to false for the top-level (single-pane) call. */
  focusPaneId?: string
  inSplit?: boolean
}

// Agent kinds wear the ProviderMark (196); these glyphs are for the rest.
const KIND_GLYPH: Record<Exclude<PaneKind, AgentKind>, string> = {
  shell: '▸',
  ssh: '⌁',
  view: '▩',
}

const KIND_COLOR: Record<Exclude<PaneKind, AgentKind>, string> = {
  shell: 'text-green-400',
  ssh: 'text-cyan-400',
  view: 'text-amber-300',
}

/**
 * Recursive renderer for a tab's split tree. Leaves render a TerminalPane
 * wrapped in window chrome (header bar with close button + visible border).
 * Branches render a PanelGroup whose direction corresponds to the split.
 */
export function TerminalSplitTree({
  node,
  tabId,
  visibleTab,
  activePaneId,
  onActivatePane,
  onClosePane,
  onTitleChange,
  inSplit = false,
  focusPaneId,
}: Props) {
  // Hook must run unconditionally (a leaf can become a branch when split,
  // which would change the hook count between renders otherwise).
  const layoutTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  if (isLeaf(node)) {
    return (
      <PaneFrame
        node={node}
        tabId={tabId}
        visibleTab={visibleTab && (!focusPaneId || leaves(node).some(l => l.id === focusPaneId))}
        active={node.id === activePaneId && visibleTab}
        canEject={inSplit}
        docked={!!focusPaneId && node.id === focusPaneId}
        onActivate={() => onActivatePane(node.id)}
        onClose={() => onClosePane(node.id)}
        onTitleChange={(t) => onTitleChange(node.id, t)}
      />
    )
  }

  // react-resizable-panels: direction="horizontal" stacks panels left↔right,
  // "vertical" stacks them top↔bottom. Map our domain terms:
  //   'right' split (left | right) → horizontal layout
  //   'down'  split (top  / bottom) → vertical layout
  const panelDirection = node.direction === 'right' ? 'horizontal' : 'vertical'

  // Thicker grab handle so users can find and drag the gutter easily.
  // It's transparent at rest and lights up on hover/drag so the visual
  // weight only appears when you're actually using it.
  const handleClasses =
    node.direction === 'right'
      ? 'w-1.5 bg-transparent hover:bg-blue-500/40 active:bg-blue-500/60 transition-colors cursor-col-resize'
      : 'h-1.5 bg-transparent hover:bg-blue-500/40 active:bg-blue-500/60 transition-colors cursor-row-resize'

  // Size each child. If a splitRatio was set (manual drag OR agent
  // setPaneSize), honour it; otherwise fall back to the leaf-count-
  // proportional default so 2x2 / 3x3 grids render as equal cells.
  const { a: balA, b: balB } = balancedSplitPercent(node)
  const sizeA = node.splitRatio != null ? node.splitRatio * 100 : balA
  const sizeB = node.splitRatio != null ? (1 - node.splitRatio) * 100 : balB

  // Persist manual drag-resizes back to the tree (debounced so we don't
  // hammer the DB during the drag). react-resizable-panels fires onLayout
  // with percentages for [a, b]; we store a's fraction as splitRatio.
  function handleLayout(sizes: number[]) {
    if (focusPaneId || sizes.length < 1) return
    const ratioA = sizes[0] / 100
    if (layoutTimer.current) clearTimeout(layoutTimer.current)
    layoutTimer.current = setTimeout(() => {
      void window.workspace.tabs.setBranchRatio?.(tabId, node.id, ratioA).catch(() => undefined)
    }, 300)
  }

  return (
    // No autoSaveId — we persist split ratios through our own DB-backed
    // tree (setBranchRatio) so they round-trip with everything else,
    // rather than living in react-resizable-panels' localStorage.
    <PanelGroup direction={panelDirection} onLayout={handleLayout} style={focusPaneId ? { position: 'relative', display: 'block' } : undefined}>
      <Panel minSize={8} defaultSize={sizeA} style={focusPaneId ? { position: 'absolute', inset: 0, width: '100%', height: '100%', display: leaves(node.a).some(l => l.id === focusPaneId) ? 'block' : 'none' } : undefined}>
        <TerminalSplitTree
          node={node.a}
          focusPaneId={focusPaneId}
          tabId={tabId}
          visibleTab={visibleTab && (!focusPaneId || leaves(node).some(l => l.id === focusPaneId))}
          activePaneId={activePaneId}
          onActivatePane={onActivatePane}
          onClosePane={onClosePane}
          onTitleChange={onTitleChange}
          inSplit
        />
      </Panel>
      <PanelResizeHandle className={handleClasses} style={focusPaneId ? { display: 'none' } : undefined} />
      <Panel minSize={8} defaultSize={sizeB} style={focusPaneId ? { position: 'absolute', inset: 0, width: '100%', height: '100%', display: leaves(node.b).some(l => l.id === focusPaneId) ? 'block' : 'none' } : undefined}>
        <TerminalSplitTree
          node={node.b}
          focusPaneId={focusPaneId}
          tabId={tabId}
          visibleTab={visibleTab && (!focusPaneId || leaves(node).some(l => l.id === focusPaneId))}
          activePaneId={activePaneId}
          onActivatePane={onActivatePane}
          onClosePane={onClosePane}
          onTitleChange={onTitleChange}
          inSplit
        />
      </Panel>
    </PanelGroup>
  )
}

// ── Pane frame: chrome around a single terminal ──────────────────────────

interface PaneFrameProps {
  node: LeafNode
  tabId: string
  visibleTab: boolean
  active: boolean
  /** Show the "eject to new tab" button — true only when the pane lives in a
   *  split (a lone pane is already its own tab, so there's nothing to eject). */
  canEject: boolean
  /** 275 r3 (audit 286 #17): the pane Home's dock shows. The dock header above names it, so the frame does not name it
   *  again: no strip (a view pane keeps its strip for its menu, without the name) and no floating name badge. */
  docked: boolean
  onActivate: () => void
  onClose: () => void
  onTitleChange: (title: string) => void
}

type DropEdge = 'left' | 'right' | 'top' | 'bottom' | null

/** Map the mouse position inside a pane's rect to which edge is closest.
 *  Returns null if the pointer is in the dead-center zone (no obvious edge). */
function pickEdge(clientX: number, clientY: number, rect: DOMRect): DropEdge {
  const x = (clientX - rect.left) / rect.width  // 0..1
  const y = (clientY - rect.top) / rect.height  // 0..1
  if (x > 0.3 && x < 0.7 && y > 0.3 && y < 0.7) return null
  const dl = x
  const dr = 1 - x
  const dt = y
  const db = 1 - y
  const min = Math.min(dl, dr, dt, db)
  if (min === dl) return 'left'
  if (min === dr) return 'right'
  if (min === dt) return 'top'
  return 'bottom'
}

function edgeToSplit(edge: Exclude<DropEdge, null>): {
  direction: 'right' | 'down'
  placement: 'before' | 'after'
} {
  switch (edge) {
    case 'left': return { direction: 'right', placement: 'before' }
    case 'right': return { direction: 'right', placement: 'after' }
    case 'top': return { direction: 'down', placement: 'before' }
    case 'bottom': return { direction: 'down', placement: 'after' }
  }
}

function PaneFrame({ node, tabId, visibleTab, active, canEject, docked, onActivate, onClose, onTitleChange }: PaneFrameProps) {
  const kind: PaneKind = node.paneKind ?? 'shell'
  const cwdLabel = node.cwd ? basename(node.cwd) : ''
  // Prefer the dynamic xterm title (set by zsh's OSC sequences — shows the
  // running command, cwd in p10k, etc.) so splits stay distinguishable. Fall
  // back to cwd basename or the kind label.
  const displayTitle = node.title || cwdLabel || kind
  const subTitle = node.title && cwdLabel && cwdLabel !== node.title ? cwdLabel : null
  const project = useTabProject(tabId)

  // Was this pane a LIVE terminal on screen the last time it rendered? When it
  // then turns archived, the human archived what they were looking at, and the
  // placeholder must not wake it straight back up (see PaneArchived). Recorded
  // after each commit, so the archived render reads the PREVIOUS commit's value.
  const liveOnScreen = useRef(false)
  const archivedOnScreen = !!node.archived && liveOnScreen.current
  useEffect(() => {
    liveOnScreen.current = !node.archived && visibleTab
  })

  // Drag-merge: when a tab from the strip is dragged over a pane, show a
  // quadrant overlay indicating where the source will land. Drop grafts the
  // source tab's tree into this pane and dissolves the source tab.
  const [dropEdge, setDropEdge] = useState<DropEdge>(null)

  function isTabDrag(e: React.DragEvent<HTMLDivElement>): boolean {
    // `types` is the only DataTransfer field reliably readable during
    // dragover/dragenter — `getData` returns empty for security until drop.
    // So all "is this a tab drag?" gates use types.includes.
    return e.dataTransfer.types.includes('application/x-hormesis-tab')
  }

  function handlePaneDragEnter(e: React.DragEvent<HTMLDivElement>) {
    if (!isTabDrag(e)) return
    // Cancelling dragenter as well as dragover is what gets some browsers
    // (and Chromium when textareas / canvases sit between the cursor and our
    // wrapper) to register this element as a valid drop target.
    e.preventDefault()
  }

  function handlePaneDragOver(e: React.DragEvent<HTMLDivElement>) {
    if (!isTabDrag(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    const rect = e.currentTarget.getBoundingClientRect()
    const edge = pickEdge(e.clientX, e.clientY, rect)
    if (edge !== dropEdge) setDropEdge(edge)
  }

  function handlePaneDragLeave(e: React.DragEvent<HTMLDivElement>) {
    // Ignore leaves into our own children.
    if (e.currentTarget.contains(e.relatedTarget as Node)) return
    setDropEdge(null)
  }

  async function handlePaneDrop(e: React.DragEvent<HTMLDivElement>) {
    setDropEdge(null)
    if (!isTabDrag(e)) return
    e.preventDefault()
    const sourceTabId = e.dataTransfer.getData('application/x-hormesis-tab')
    if (!sourceTabId || sourceTabId === tabId) return
    const rect = e.currentTarget.getBoundingClientRect()
    // Require a real edge: a drop in the center dead-zone (pickEdge → null) is
    // a no-op rather than silently merging. Cuts down "by mistake" merges — the
    // user has to aim at a half of the pane to graft a tab in. The same overlay
    // already only lights up an edge, so the interaction stays predictable.
    const edge = pickEdge(e.clientX, e.clientY, rect)
    if (!edge) return
    const { direction, placement } = edgeToSplit(edge)
    try {
      await window.workspace.tabs.mergeIntoPane({
        sourceTabId,
        targetTabId: tabId,
        targetPaneId: node.id,
        direction,
        placement,
      })
    } catch (err) {
      console.error('[PaneFrame] tab-merge failed', err)
    }
  }

  return (
    <div
      role="region"
      aria-label={`Terminal pane`}
      data-docked={docked || undefined}
      onMouseDownCapture={onActivate}
      onFocusCapture={onActivate}
      onDragEnter={handlePaneDragEnter}
      onDragOver={handlePaneDragOver}
      onDragLeave={handlePaneDragLeave}
      onDrop={handlePaneDrop}
      className={`group/pane flex flex-col h-full w-full p-0.5 relative`}
    >
      {/* Pane chrome — restrained, warm-tinted. Active state is signaled by:
            1. a 1px warm-gold tinted border (subtle, all four sides)
            2. a brighter header (bg-elev)
          The old design added a 2px left strip on top of the 1px border which
          made the left edge 3px wide vs 1px elsewhere — visually asymmetric.
          We now rely on the border colour difference alone, which is plenty
          when paired with the header-bg change. */}
      <div
        className={`flex flex-col h-full rounded-md overflow-hidden border transition-colors ${
          active
            ? 'border-[rgb(var(--accent))]/40'
            : 'border-[rgb(var(--border))] hover:border-[rgb(var(--border-strong))]'
        }`}
      >
        {/* Header */}
        {(!docked || kind === 'view') && (visibleTab ? <div
          className={`pane-strip flex items-center gap-1.5 h-7 border-b text-[11px] select-none flex-shrink-0 transition-colors ${
            active
              ? 'bg-[rgb(var(--bg-elev))] border-b-[rgb(var(--border))] text-[rgb(var(--fg))]'
              : 'bg-[rgb(var(--bg-panel))] border-b-[rgb(var(--border))] text-[rgb(var(--fg-muted))]'
          }`}
        >
          {docked ? <span className="flex-1" /> : <>
          {isAgentKind(kind)
            ? <span className="text-[10px] leading-none"><ProviderMark provider={kind} /></span>
            : <span className={`text-[10px] leading-none ${KIND_COLOR[kind]}`}>{KIND_GLYPH[kind]}</span>}
          <ProjectGlyph project={project} className="text-[10px]" />
          <span className="truncate flex-1 font-mono text-[10px]" title={node.title || cwdLabel}>
            {displayTitle}
            {subTitle && (
              <span className="ml-1.5 text-[rgb(var(--fg-faint))]">· {subTitle}</span>
            )}
          </span>
          </>}
          {node.paneKind === 'view' && !node.archived && !node.restoring && !node.spawnFailed && node.viewKind && getView(node.viewKind) && (
            <ViewPaneMenu node={node} tabId={tabId} onClose={onClose} />
          )}
          {canEject && (
            <button
              onClick={(e) => {
                e.stopPropagation()
                void ejectPaneToNewTab(tabId, node.id)
              }}
              className="flex-shrink-0 w-4 h-4 flex items-center justify-center rounded-sm text-gray-500 hover:text-gray-200 hover:bg-[#2a2a3a] transition-colors"
              title="Eject to new tab"
              aria-label="Eject pane to new tab"
            >
              {/* Eject glyph: an upward chevron above a base line — the
                  universal "eject" mark, signalling the pane pops out. */}
              <svg width="8" height="8" viewBox="0 0 8 8" fill="none">
                <path d="M4 0.5L7 4.5H1L4 0.5Z" fill="currentColor" />
                <path d="M1 6.5H7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
              </svg>
            </button>
          )}
          <button
            onClick={(e) => {
              e.stopPropagation()
              onClose()
            }}
            className="flex-shrink-0 w-4 h-4 flex items-center justify-center rounded-sm text-gray-500 hover:text-gray-200 hover:bg-[#2a2a3a] transition-colors"
            title={`Close pane (${kbd('⌘W')})`}
          >
            <svg width="8" height="8" viewBox="0 0 8 8" fill="none">
              <path d="M1 1L7 7M7 1L1 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
            </svg>
          </button>
        </div> : (
          // 559: a hidden tab's pane header is an empty strip of the same height (h-7 + border), so the terminal below keeps
          // its warm dimensions (no refit on reveal) while the ~12 header elements of every hidden live pane are not in the
          // DOM (his 246 live panes: ~3k nodes). The reveal renders the full header in the commit that shows the tab.
          <div className="pane-strip h-7 border-b border-b-[rgb(var(--border))] flex-shrink-0 bg-[rgb(var(--bg-panel))]" data-pane-strip-hidden aria-hidden />
        ))}

        {/* Pane body — wrapped in an error boundary so a renderer failure
            in this pane doesn't take down the whole window. The background
            MUST match xterm's THEME.background (#0F0F0E) so the right edge
            doesn't show a seam between chrome and canvas. View panes
            (paneKind='view') render a registered React component instead
            of an xterm; the rest of the chrome (split handles, drag, drop,
            badge) is identical. */}
        <div className="flex-1 min-h-0 relative bg-[rgb(var(--bg))]">
          {node.archived ? (
            // ARCHIVED: no PTY behind this leaf — its sessionId names a dead
            // one, so a TerminalPane must never mount against it. Checked
            // before spawnFailed: an archived pane has nothing to retry.
            <PaneArchived
              key={`${node.archived.at}`}
              tabId={tabId}
              paneId={node.id}
              archived={node.archived}
              visible={visibleTab}
              archivedOnScreen={archivedOnScreen}
              active={active}
            />
          ) : node.restoring && !node.spawnError ? (
            // RESTORING: queued behind the startup scheduler, no PTY yet (its
            // sessionId is the previous process's). The glyph, never a blank
            // pane; a click on the tab already moved it to the front.
            <PaneRestoring paneKind={node.paneKind} visible={visibleTab} />
          ) : (node.spawnFailed || (node.restoring && node.spawnError)) ? (
            <PaneRespawnFailed tabId={tabId} paneId={node.id} cwd={node.cwd} reason={node.spawnError} />
          ) : node.paneKind === 'view' ? (
            <ViewPaneSlot
              node={node}
              tabId={tabId}
              visibleTab={visibleTab}
            />
          ) : (
            <ErrorBoundary label="Terminal pane">
              {node.signInFor && <SignInSteps key={node.signInFor} />}
              <TerminalPane
                sessionId={node.sessionId}
                paneId={node.id}
                paneKind={node.paneKind}
                cwd={node.cwd ?? undefined}
                tabId={tabId}
                userTitle={node.userTitle ?? null}
                colorId={node.colorId ?? null}
                claudeSessionId={node.claudeSessionId ?? null}
                fleetId={node.fleetId ?? null}
                fleetRole={node.fleetRole ?? null}
                visible={visibleTab}
                canEject={canEject}
                active={active}
                onTitleChange={onTitleChange}
              />
            </ErrorBoundary>
          )}
        </div>
      </div>

      {/* Drag-merge target overlay — only visible while a tab is hovered over
          this pane. Highlights the half that will receive the drop. The
          overlay sits ABOVE the chrome and uses pointer-events:none so the
          actual drop event still lands on the outer div. */}
      {dropEdge && (
        <div className="pointer-events-none absolute inset-0.5 z-20 rounded-md overflow-hidden">
          <div
            className="absolute bg-[rgb(var(--accent))]/20 border-2 border-[rgb(var(--accent))]/70 rounded-md transition-all duration-75"
            style={
              dropEdge === 'left'
                ? { top: 0, bottom: 0, left: 0, width: '50%' }
                : dropEdge === 'right'
                  ? { top: 0, bottom: 0, right: 0, width: '50%' }
                  : dropEdge === 'top'
                    ? { left: 0, right: 0, top: 0, height: '50%' }
                    : { left: 0, right: 0, bottom: 0, height: '50%' }
            }
          />
        </div>
      )}
    </div>
  )
}

/**
 * Renders a view-pane leaf: looks up the registered React component for
 * `node.viewKind` and mounts it with the persisted `viewState`. If the
 * viewKind isn't recognised (e.g. a saved tab references a view kind that
 * was removed in a later version), shows a calm "unknown view" placeholder
 * instead of crashing the whole window.
 */
function ViewPaneSlot({
  node,
  tabId,
  visibleTab,
}: {
  node: LeafNode
  tabId: string
  visibleTab: boolean
}) {
  const reg = node.viewKind ? getView(node.viewKind) : undefined
  if (!reg) {
    return (
      <div
        className="w-full h-full flex items-center justify-center text-[rgb(var(--fg-faint))] text-[10px]"
        style={{ backgroundColor: 'rgb(var(--bg))' }}
      >
        Unknown view: {node.viewKind ?? '(none)'}
      </div>
    )
  }
  const Component = reg.component
  return (
    <ErrorBoundary label={`View pane (${reg.kind})`}>
      {/* `display:none` (not just the parent's visibility:hidden) when this
          tab is hidden: <img>/<iframe>/<video> in a view pane get their own
          compositor layers, and visibility:hidden does NOT reliably drop a
          composited layer during an async window-resize repaint — so a hidden
          tab's Preview bled through over the active tab on resize. display:none
          removes the layer. The component stays React-mounted (state in
          viewState is preserved); view panes don't need warm dimensions the
          way xterm does, so re-layout on show is instant. */}
      <div
        className="w-full h-full relative"
        style={{ display: visibleTab ? undefined : 'none' }}
      >
        <Component paneId={node.id} tabId={tabId} state={node.viewState} visible={visibleTab} />

      </div>
    </ErrorBoundary>
  )
}

/**
 * Shown in place of a TerminalPane when boot-time restore couldn't re-spawn
 * this leaf's PTY. Gives the user an in-place "retry" instead of a blank pane
 * they'd have to close and recreate (losing the tab's position in the tree).
 */
/**
 * Steps card on an account's sign-in pane. Claude's own first-run flow asks
 * three things and gives no hint that Workspace is waiting on it; the founder
 * saw a theme picker and nothing else. The card never covers the prompt's
 * input and disappears by itself once main sees the sign-in complete.
 */
function SignInSteps() {
  const [hidden, setHidden] = useState(false)
  if (hidden) return null
  return (
    <div className="signin-steps" role="note" aria-label="How to sign in">
      <div className="signin-steps-title">Sign in to this account</div>
      <ol className="signin-steps-list">
        <li>Click in this pane, then press Enter to accept a text style.</li>
        <li>Choose the Claude account (subscription) login.</li>
        <li>Finish in the browser. This card closes when you are signed in.</li>
      </ol>
      <button type="button" className="signin-steps-hide" aria-label="Hide sign-in steps" onClick={() => setHidden(true)}>×</button>
    </div>
  )
}

function PaneRespawnFailed({
  tabId,
  paneId,
  cwd,
  reason,
}: {
  tabId: string
  paneId: string
  cwd?: string
  reason?: string
}) {
  const [retrying, setRetrying] = useState(false)
  const retry = async () => {
    setRetrying(true)
    try {
      await window.workspace.tabs.respawnPane(tabId, paneId)
    } finally {
      // On success this component unmounts (spawnFailed clears); on failure
      // it re-renders with the flag still set, so reset the spinner.
      setRetrying(false)
    }
  }
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-center px-6">
      <div className="text-[rgb(var(--fg-muted))] text-xs leading-relaxed max-w-xs">
        {reason ?? <>This terminal couldn&apos;t be restored.</>}
        {!reason && cwd && (
          <>
            {' '}
            <span className="font-mono text-[10px] text-[rgb(var(--fg-faint))] break-all">{cwd}</span>
          </>
        )}
      </div>
      <button
        onClick={retry}
        disabled={retrying}
        className="px-3 py-1 rounded-md text-[11px] font-medium border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/12 disabled:opacity-50 transition"
      >
        {retrying ? 'Retrying…' : 'Retry'}
      </button>
    </div>
  )
}

/** Pane actions belong to the pane title bar, clear of every view's own toolbar. */
function ViewPaneMenu({ node, tabId, onClose }: { node: LeafNode; tabId: string; onClose: () => void }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  async function runAction(a: ViewMenuAction) {
    if (a.kind === 'renamePane') {
      const next = window.prompt('Pane title', node.userTitle ?? '')
      if (next === null) return
      const trimmed = next.trim()
      await window.workspace.tabs
        .renamePane(tabId, node.id, trimmed === '' ? null : trimmed)
        .catch(() => undefined)
    } else if (a.kind === 'setPaneColor') {
      await window.workspace.tabs
        .setPaneColor(tabId, node.id, a.colorId)
        .catch(() => undefined)
    } else if (a.kind === 'closePane') {
      onClose()
    }
  }
  return (<>
    {/* The title bar owns this fixed slot even while its button is quiet. */}
    <button
      onClick={(e) => setMenu({ x: e.clientX, y: e.clientY })}
      aria-label="Pane menu"
      title="Pane options"
      className="flex-shrink-0 w-5 h-5 flex items-center justify-center rounded text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] opacity-0 hover:opacity-100 focus:opacity-100 transition-opacity group-hover/pane:opacity-100 text-[11px] leading-none"
    >
      ⋯
    </button>
    {menu && (
      <ViewContextMenu
        x={menu.x}
        y={menu.y}
        currentColorId={node.colorId ?? null}
        onAction={(a) => {
          void runAction(a)
        }}
        onClose={() => setMenu(null)}
      />
    )}
  </>)
}
