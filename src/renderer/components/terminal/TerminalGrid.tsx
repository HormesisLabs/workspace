import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useTerminalStore, type TerminalTab } from '../../stores/terminalStore'
import { TerminalSplitTree } from './TerminalSplitTree'
import { TerminalTabs } from './TerminalTabs'
import { SshConnectModal } from './SshConnectModal'
import { kbd } from '../../lib/platform'
import { neighborPane, buildGrid, leaves, isAgentKind, type SplitDirection, type SplitNode, type LeafNode, type PaneKind } from '../../utils/splitTree'
import type { Domain } from '../../../shared/types'
import { currentAppliedTheme } from '../../lib/theme'
import { confirmDialog } from '../../lib/confirm'
import { toastError } from '../../lib/toast'
import { buildClaudeCommand, CLEAN_START_PREFIX } from '../../../shared/claude'
import { LAUNCH_SENTINEL } from '../../../shared/launch-sentinel'
import { isRoleGuideTitle } from '../../../shared/title-key'
import { buildCodexCommand } from '../../../shared/codex'
import { useAgentAvailable } from '../../lib/agent-availability'
import { AGENT_SPAWN_EVENT, consumeAgentSpawn } from '../../lib/spawn-request'
import { dockInHome } from '../../lib/open-home'
import { isLicenseExpiredError, LICENSE_EXPIRED_EVENT } from '../../../shared/license'
import { useReportGridArea } from '../../lib/terminal-grid-area'
import { FEATURES } from '../../../shared/feature-flags'

interface Props {
  visible?: boolean
  focusTabId?: string
  focusPaneId?: string
  domain: Domain
  /** Optional — every project domain in the workspace. Used by the tab
   *  right-click menu's "Move to project" submenu. */
  allDomains?: Domain[]
}

function newId(): string {
  return globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function TerminalGrid({ domain, allDomains, visible = true, focusTabId, focusPaneId }: Props) {
  // Subscribe to ALL tabs across all domains so panes stay mounted when the
  // user switches projects (preserves xterm scrollback + live PTY output).
  const tabsMap = useTerminalStore((s) => s.tabs)
  const activeTabId = useTerminalStore((s) => s.activeTabByDomain[domain.id])
  const addTab = useTerminalStore((s) => s.addTab)
  const splitPaneStore = useTerminalStore((s) => s.splitPane)
  const closePane = useTerminalStore((s) => s.closePane)
  const replaceTabTree = useTerminalStore((s) => s.replaceTabTree)
  const removeTab = useTerminalStore((s) => s.removeTab)
  const setActiveTab = useTerminalStore((s) => s.setActiveTab)
  const setActivePane = useTerminalStore((s) => s.setActivePane)
  const reopenLastTab = useTerminalStore((s) => s.reopenLastTab)
  const setPaneTitle = useTerminalStore((s) => s.setPaneTitle)
  const reorderTabs = useTerminalStore((s) => s.reorderTabs)

  // Tabs for the currently-shown domain (drives the tab bar + visible pane).
  // Exclude right-dock tabs (e.g. Daily, region: 'right') — those live in the
  // preview panel on the right, not the main top strip. Without this filter a
  // Daily tab shows up duplicated: once up top and once in the right dock.
  // Other projects still update their mounted terminals, but must not invalidate
  // this project's strip geometry. Retain the array while its tab references match.
  const domainTabs = useTerminalStore(useShallow(s => (s.tabsByDomain[domain.id] ?? [])
    .map(id => s.tabs[id]).filter((t): t is TerminalTab => !!t && t.region !== 'right')))
  const activeTab = activeTabId ? tabsMap[activeTabId] ?? null : null

  // Every tab ever created — these all stay mounted; we toggle visibility only.
  // Exclude tabs that live in another layout region (e.g. the right-side
  // preview panel) — those mount in their own panel, not the main grid.
  const allTabs = useMemo(
    () => Object.values(tabsMap).filter((t) => t.region !== 'right'),
    [tabsMap],
  )
  // 559: a tab whose panes are ALL archived (every leaf, whatever its kind: a live helper shell, SSH or view pane beside an
  // archived agent keeps the whole tab mounted) holds no PTY and no xterm (PaneArchived is a placeholder), so there is
  // nothing to keep warm while it is hidden. It is in the grid only while it is on screen (active in the shown project, or the
  // dock's focus). The founder's 2,617 panes as hidden stacked tabs were ~20 elements each (the largest block of his
  // 63k–76k DOM nodes); his 1,372 asleep + archive-tier tabs leave the stack. Live tabs are mounted as before.
  const shownTabId = focusTabId ?? (visible ? activeTab?.id : undefined)
  const mountedTabs = useMemo(
    () => allTabs.filter((t) => t.id === shownTabId || !everyLeafArchived(t)),
    [allTabs, shownTabId],
  )

  const [homeDir, setHomeDir] = useState<string>('/')
  const [sshModalOpen, setSshModalOpen] = useState(false)
  useEffect(() => {
    window.workspace.getPath('home').then(setHomeDir).catch(() => setHomeDir('/'))
  }, [])

  const cwd = domain.projectPath || homeDir

  // ── New tab ────────────────────────────────────────────────────

  const createTab = useCallback(
    // `cwdOverride` opens the pane in a specific directory instead of the
    // project root — used by "New agent in folder…", which can target a
    // subdirectory of the project it just created/matched.
    async (paneKind: PaneKind = 'shell', cwdOverride?: string): Promise<string | undefined> => {
      if (paneKind === 'view') return // Views use createViewPane; they never own a PTY.
      const paneCwd = cwdOverride || cwd
      // SSH goes through the modal: collect target + optional remote
      // command, then handleSshSubmit takes over.
      if (paneKind === 'ssh') {
        setSshModalOpen(true)
        return
      }
      // For agent panes: type the CLI command after spawn. Claude gets the
      // `--settings` theme flag so its theme matches the app for this session
      // (it reads its own theme setting, not the terminal background); Codex
      // reads its own theme config, so its command is bare. On restart
      // TabStore.restoreLeafSessions rebuilds the same command with
      // --resume/--continue + the theme flag.
      const autoCommand =
        paneKind === 'claude'
          ? buildClaudeCommand(currentAppliedTheme())
          : paneKind === 'codex'
            ? buildCodexCommand()
            : paneKind === 'antigravity'
              ? 'agy'
              : undefined
      let sessionId: string
      try {
        sessionId = await window.workspace.createTerminal({
          cwd: paneCwd,
          domainId: domain.id,
          kind: paneKind,
          autoCommand,
          // Defer the autocommand for agent panes so the spawn echo lands INSIDE
          // the subscribed pane and stays hidden behind the "Starting …"
          // curtain until the agent paints its prompt frame — same as the restore
          // path. Without this the command is typed 250ms after spawn and the
          // curtain lifts immediately (triggerAutoCommand returns fired=false),
          // so the raw `claude …` line leaks into view.
          deferAutoCommand: isAgentKind(paneKind),
        })
      } catch (err) {
        // Main can refuse the spawn. The trial gate is a refusal we EXPECT and
        // can explain, so it gets its own screen rather than a red toast that
        // reads as a crash (RELEASE-CHECKLIST S6). Everything else really is a
        // fault and stays a toast — the licensing screen must never be shown
        // for a broken PTY, or it would be lying about why the pane failed.
        if (isLicenseExpiredError(err)) {
          window.dispatchEvent(new CustomEvent(LICENSE_EXPIRED_EVENT))
          return
        }
        toastError('Could not open pane', err)
        return
      }
      // Generate the tabId here so we can immediately activate the new tab.
      // Main also marks it active, but that isn't broadcast to the renderer and
      // reconcileTab won't promote when a tab is already active — so we switch
      // focus explicitly (setActiveTab is optimistic, so it lands instantly).
      const tabId = newId()
      await addTab({
        sessionId,
        domainId: domain.id,
        cwd: paneCwd,
        title: isAgentKind(paneKind) ? `${domain.name} • ${paneKind}` : domain.name,
        paneKind,
        tabId,
      })
      await setActiveTab(domain.id, tabId)
      return tabId
    },
    [cwd, domain.id, domain.name, addTab, setActiveTab],
  )

  // Drain "open an agent in <folder>" requests parked by the sidebar. Two
  // triggers because the requester may switch projects first: the event covers
  // an already-mounted grid, the mount-time drain covers the grid that appears
  // after the switch. consumeAgentSpawn only yields a request addressed to
  // THIS domain, and clears it, so it fires exactly once.
  useEffect(() => {
    function drain() {
      const req = consumeAgentSpawn(domain.id)
      // 557: a request that asks for the dock (onboarding's "Start Claude") opens the new pane beside the map.
      if (req) void createTab(req.paneKind, req.cwd).then((tabId) => { if (tabId && req.dock) dockInHome(tabId) })
    }
    drain()
    window.addEventListener(AGENT_SPAWN_EVENT, drain)
    return () => window.removeEventListener(AGENT_SPAWN_EVENT, drain)
  }, [domain.id, createTab])

  /**
   * Spawn an SSH pane. `target` is anything `ssh` accepts as its first
   * positional arg: `user@host`, an SSH-config alias, etc. The optional
   * remote command becomes ssh's tail args after `-t` (force tty so
   * interactive things like editors and `claude` work).
   */
  const handleSshSubmit = useCallback(
    async ({ target, remoteCommand }: { target: string; remoteCommand?: string }) => {
      setSshModalOpen(false)
      const sshArgs = ['-t', target]
      if (remoteCommand) sshArgs.push(remoteCommand)
      const sessionId = await window.workspace.createTerminal({
        cwd,
        domainId: domain.id,
        kind: 'ssh',
        ssh: sshArgs,
      })
      const titleSuffix = remoteCommand ? ` · ${remoteCommand.split(' ')[0]}` : ''
      const tabId = newId()
      await addTab({
        sessionId,
        domainId: domain.id,
        cwd,
        title: `⌁ ${target}${titleSuffix}`.slice(0, 60),
        paneKind: 'ssh',
        tabId,
      })
      await setActiveTab(domain.id, tabId)
    },
    [cwd, domain.id, addTab, setActiveTab],
  )

  // No auto-spawn: selecting a project with no open tabs lands on the
  // EmptyTerminalState chooser (New shell / New Claude / New Codex) instead of
  // silently opening a shell. New projects start on the chooser too.

  // ── Split current pane ─────────────────────────────────────────

  const MAX_PANES_PER_TAB = 9

  const splitActivePane = useCallback(
    async (direction: SplitDirection, paneKind: PaneKind = 'shell') => {
      if (paneKind === 'view') return // View splits use the view-pane API.
      if (!activeTab) return
      if (leaves(activeTab.tree).length >= MAX_PANES_PER_TAB) return
      // Same theme-flag treatment as createTab — splitting a tab into a Claude
      // pane should match the app theme too, not drift to Claude's global.
      const autoCommand =
        paneKind === 'claude'
          ? buildClaudeCommand(currentAppliedTheme())
          : paneKind === 'codex'
            ? buildCodexCommand()
            : paneKind === 'antigravity'
              ? 'agy'
              : undefined
      const sessionId = await window.workspace.createTerminal({
        cwd: activeTab.cwd,
        domainId: domain.id,
        kind: paneKind,
        autoCommand,
        // Same curtain rationale as createTab — defer so the agent spawn echo
        // stays hidden behind the "Starting …" veil in the new pane.
        deferAutoCommand: isAgentKind(paneKind),
      })
      // Main generates the new paneId and branchId.
      await splitPaneStore({
        tabId: activeTab.id,
        paneId: activeTab.activePaneId,
        direction,
        newSessionId: sessionId,
        newPaneKind: paneKind,
        newCwd: activeTab.cwd,
      })
    },
    [activeTab, domain.id, splitPaneStore],
  )

  // ── Close a specific pane ──────────────────────────────────────

  // Before closing a tab/pane that hosts a WORKING agent, confirm — the agent
  // is interrupted (it resumes its conversation on relaunch, but the in-flight
  // response is lost). Returns true when it's OK to proceed.
  const confirmCloseIfAgentsBusy = useCallback(
    async (sessionIds: string[], scope: 'tab' | 'pane'): Promise<boolean> => {
      const sids = sessionIds.filter(Boolean)
      if (sids.length === 0) return true
      const busy = await window.workspace
        .busyAgents(sids)
        .catch(() => [] as Array<{ sessionId: string; state: 'working' | 'blocked' }>)
      if (busy.length === 0) return true
      // Working and blocked lose different things, so they get different words
      // (#102): one cuts off a response you're waiting for, the other drops a
      // request that is waiting on you.
      const n = busy.length
      const allBlocked = busy.every((a) => a.state === 'blocked')
      const oneAgent = scope === 'pane' || n === 1
      return confirmDialog({
        title: scope === 'pane' ? 'Close pane?' : 'Close tab?',
        message: allBlocked
          ? oneAgent
            ? 'This agent is paused at a prompt, waiting on you. Closing drops the request it is waiting on. Close it anyway?'
            : `${n} agents in this tab are paused at prompts, waiting on you. Closing drops the requests they are waiting on. Close it anyway?`
          : oneAgent
            ? 'This agent is still working. Closing interrupts its current response — it resumes the conversation when relaunched. Close it anyway?'
            : `${n} agents are still working in this tab. Closing interrupts their current response — they resume the conversation when relaunched. Close it anyway?`,
        confirmLabel: 'Close anyway',
        cancelLabel: 'Keep working',
        tone: 'danger',
      })
    },
    [],
  )

  const closePaneById = useCallback(
    (tabId: string, paneId: string) => {
      void (async () => {
        const tab = useTerminalStore.getState().tabs[tabId]
        const leaf = tab ? leaves(tab.tree).find((l) => l.id === paneId) : undefined
        if (isAgentKind(leaf?.paneKind) && leaf?.sessionId) {
          if (!(await confirmCloseIfAgentsBusy([leaf.sessionId], 'pane'))) return
        }
        // Main kills PTYs internally as part of closePane; we just dispatch.
        void closePane(tabId, paneId)
      })()
    },
    [closePane, confirmCloseIfAgentsBusy],
  )

  // ── Close current pane (Cmd+W) ─────────────────────────────────

  const closeActivePane = useCallback(() => {
    if (!activeTab) return
    closePaneById(activeTab.id, activeTab.activePaneId)
  }, [activeTab, closePaneById])

  // ── Tile to grid (e.g. 2x2, 3x3, 4x4) ──────────────────────────
  // Locked against re-entrance — rapid clicks on layout options used to
  // capture the same starting tree concurrently and orphan PTYs from the
  // losing call. Only one tile operation runs at a time.

  const tileInFlightRef = useRef(false)

  const tileToGrid = useCallback(
    async (rows: number, cols: number) => {
      if (!activeTab) return
      if (tileInFlightRef.current) return
      tileInFlightRef.current = true

      try {
        // Re-read fresh state at start so we never race with stale tree
        const tab = useTerminalStore.getState().tabs[activeTab.id]
        if (!tab) return

        // Hard cap — refuse layouts that exceed the per-tab pane limit
        if (rows * cols > MAX_PANES_PER_TAB) return
        const target = rows * cols
        const currentLeaves = leaves(tab.tree)
        const existing = currentLeaves.slice(0, target)

        // Allocate new PTYs for any missing slots
        const newSlots: Array<{ paneId: string; sessionId: string }> = []
        const needed = Math.max(0, target - existing.length)
        for (let i = 0; i < needed; i++) {
          const sessionId = await window.workspace.createTerminal({
            cwd: tab.cwd,
            domainId: domain.id,
            kind: 'shell',
          })
          newSlots.push({ paneId: newId(), sessionId })
        }

        const slots = [
          ...existing.map((l) => ({ paneId: l.id, sessionId: l.sessionId })),
          ...newSlots,
        ]

        const tree = buildGrid(rows, cols, slots, () => newId())
        // Main kills orphaned PTYs as part of replaceTabTree.
        void replaceTabTree(tab.id, tree, slots[0].paneId)
      } finally {
        tileInFlightRef.current = false
      }
    },
    [activeTab, domain.id, replaceTabTree],
  )

  // ── Listen for PTY exits — clean up tree ───────────────────────

  useEffect(() => {
    const unsub = window.workspace.onTerminalExit((sessionId, exitCode) => {
      const allTabsNow = useTerminalStore.getState().tabs
      for (const tab of Object.values(allTabsNow)) {
        const found = collectLeaves(tab.tree).find((l) => l.sessionId === sessionId)
        if (found) {
          // Safety net: an agent (Claude/Codex) pane carries a resumable
          // conversation. If its PTY died *abnormally* (non-zero exit — e.g.
          // ConPTY crashing under a window-resize storm), don't collapse it
          // out of the tree / drop the whole tab. Flag the leaf so the user
          // gets the in-place "Retry" UI (which re-runs `claude --resume`)
          // instead of silently losing the session. A clean exit (code 0 —
          // the user typed `exit`) collapses the pane as before.
          const isAgent = isAgentKind(found.paneKind)
          if (isAgent && exitCode !== 0) {
            void window.workspace.tabs.markPaneExited(tab.id, found.id)
          } else {
            closePane(tab.id, found.id)
          }
          return
        }
      }
    })
    return unsub
  }, [closePane])

  // ── Keyboard shortcuts ─────────────────────────────────────────

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!visible || focusTabId) return
      const mod = e.metaKey || e.ctrlKey
      if (!mod) return

      // Don't hijack these (destructive: new tab / close pane / split) when the
      // user is typing in a form field or a full-screen overlay owns the screen
      // — otherwise Cmd+W would close a pane behind a Settings/Agents/session
      // dialog, or Cmd+T/D would fire while renaming a tab or searching. The
      // xterm input surface is itself a <textarea>, and terminal shortcuts MUST
      // keep working while typing in a terminal, so `.xterm` is excluded first.
      const target = e.target as HTMLElement | null
      if (!target?.closest?.('.xterm')) {
        const tag = target?.tagName?.toLowerCase()
        if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) return
        // Overlays/modals all render as `fixed inset-0` backdrops.
        if (target?.closest?.('.fixed.inset-0')) return
      }

      // Cmd+T = new tab
      if (e.key === 't' && !e.shiftKey) {
        e.preventDefault()
        createTab()
        return
      }
      // Cmd+Shift+T = reopen last closed tab (undo close). Shift uppercases the
      // key on macOS, so accept both 't'+shift and 'T'.
      if ((e.key === 't' || e.key === 'T') && e.shiftKey) {
        e.preventDefault()
        void reopenLastTab()
        return
      }
      // Cmd+(Option)+D = split right; +Shift = split down; +Option = Claude pane.
      if (e.key === 'd' || e.key === 'D' || e.key === '∂' /* Option+d */ || e.key === 'Î' /* Option+Shift+d */) {
        e.preventDefault()
        const direction: SplitDirection = e.shiftKey ? 'down' : 'right'
        const kind: PaneKind = e.altKey ? 'claude' : 'shell'
        splitActivePane(direction, kind)
        return
      }
      // Cmd+W = close current pane
      if (e.key === 'w') {
        e.preventDefault()
        closeActivePane()
        return
      }
      // Cmd+] / Cmd+[ = next / prev pane within current tab
      if (activeTab && (e.key === ']' || e.key === '[')) {
        e.preventDefault()
        const target = neighborPane(
          activeTab.tree,
          activeTab.activePaneId,
          e.key === ']' ? 'next' : 'prev',
        )
        if (target) setActivePane(activeTab.id, target)
        return
      }
      // Cmd+1..9 = jump to nth tab in this project's strip. 9 → last tab
      // (browser convention). Only solo modifier — Cmd+Shift+1 etc. stay
      // available for other surfaces.
      if (!e.shiftKey && !e.altKey && /^[1-9]$/.test(e.key)) {
        if (domainTabs.length === 0) return
        e.preventDefault()
        const n = Number(e.key)
        const target = n === 9 ? domainTabs[domainTabs.length - 1] : domainTabs[n - 1]
        if (target) setActiveTab(domain.id, target.id)
        return
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [createTab, splitActivePane, closeActivePane, activeTab, setActivePane, domainTabs, domain.id, setActiveTab, reopenLastTab, visible, focusTabId])

  // ── Per-pane title (from xterm OSC 0/1/2) ──────────────────────
  // Each pane stores its own title (running command, p10k cwd, etc.) so users
  // can tell panes apart in a split. We also bubble the active pane's title up
  // to the tab so the tab strip stays informative.

  const onTitleChange = useCallback(
    (tabId: string, paneId: string, title: string) => {
      const trimmed = title?.trim().slice(0, 60)
      if (!trimmed) return
      // Skip the transient "running command" OSC title zsh's preexec hook
      // emits when our autoCommand fires — e.g. `COLORFGBG="15;0" claude
      // --settings …`. It briefly clobbers the sidebar with the raw spawn
      // line before claude/codex/etc. take over with their real title.
      // Anything starting with one or more `VAR=value` assignments is the
      // shell echoing a command, not a meaningful title.
      if (/^([A-Z_][A-Z0-9_]*=\S*\s+)+\S/.test(trimmed)) return
      // …and the clean-start prefix a fresh agent start types first (shared/claude CLEAN_START_PREFIX).
      if (trimmed.startsWith(CLEAN_START_PREFIX.slice(0, 20))) return
      // 439 s1 r5: …and the sentinel every agent launch line now starts with (shared/launch-sentinel).
      if (trimmed.startsWith(LAUNCH_SENTINEL.trim())) return
      // 410: …and the name of the role guide Workspace appended to the pane's brief (the CLI summarised the guide, not the task).
      if (isRoleGuideTitle(trimmed)) return
      // Pane title only. The TAB title is derived in main, from every pane in
      // the tree — bubbling "the active pane's title" from here is what made a
      // three-agent tab wear one agent's work as its own (#96), because the
      // other two panes reached the leaf and were never read again.
      setPaneTitle(tabId, paneId, trimmed)
    },
    [setPaneTitle],
  )

  // A3 (358): the panes' area (below the tab strip), so Tile fleet keeps every pane readable. Not from the Home dock's
  // one-pane view, whose box is not the grid's; nothing at all while the fleet feature is off.
  const areaRef = useRef<HTMLDivElement>(null)
  useReportGridArea(areaRef, FEATURES.fleet && !focusTabId && visible)

  // ── Keyboard never stays in a pane you can no longer see ───────
  // Hiding a tab is visibility:hidden, and Chromium lets the xterm textarea
  // inside it KEEP focus (main.log: "Blocked aria-hidden on an element because
  // its descendant retained focus"). Until the newly shown pane takes focus a
  // frame later — or never, if it isn't the tab's active pane — keystrokes go
  // to the agent that just left the screen: text lands in a composer nobody is
  // looking at, and an Enter submits it there. Blur before paint instead. This
  // writes nothing to any PTY; the visible pane's own effect refocuses itself.
  const gridRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const focused = document.activeElement as HTMLElement | null
    if (!focused || !gridRef.current?.contains(focused)) return
    const hiddenTab = focused.closest('[data-grid-tab][aria-hidden="true"]')
    // A dock showing one pane of a split hides its siblings with display:none.
    const hiddenPane = typeof focused.checkVisibility === 'function' && !focused.checkVisibility({ visibilityProperty: true })
    if (hiddenTab || hiddenPane) focused.blur()
  }, [visible, focusTabId, focusPaneId, activeTab?.id, domain.id])

  // ── Render ─────────────────────────────────────────────────────

  return (
    <div ref={gridRef} className="flex flex-col h-full">
      {!focusTabId && <TerminalTabs
        tabs={domainTabs}
        activeId={activeTab?.id ?? null}
        domains={allDomains}
        onSelect={(id) => setActiveTab(domain.id, id)}
        onClose={(id) => {
          void (async () => {
            const tab = useTerminalStore.getState().tabs[id]
            const sids = tab
              ? leaves(tab.tree)
                  .filter((l) => isAgentKind(l.paneKind) && l.sessionId)
                  .map((l) => l.sessionId)
              : []
            if (!(await confirmCloseIfAgentsBusy(sids, 'tab'))) return
            // Main kills the PTYs as part of removeTab.
            void removeTab(id)
          })()
        }}
        onNew={(kind) => createTab(kind ?? 'shell')}
        onSplit={activeTab ? (direction, kind) => splitActivePane(direction, kind) : undefined}
        onTile={tileToGrid}
        onReorder={(newOrder) => void reorderTabs(domain.id, newOrder)}
      />}
      <div ref={areaRef} className="flex-1 relative overflow-hidden">
        {!focusTabId && domainTabs.length === 0 && (
          <EmptyTerminalState
            domainName={domain.name}
            onNewShell={() => createTab('shell')}
            onNewClaude={() => createTab('claude')}
            onNewCodex={() => createTab('codex')}
            onNewAntigravity={() => createTab('antigravity')}
          />
        )}
        <div className="absolute inset-0" style={{ display: !focusTabId && domainTabs.length === 0 ? 'none' : 'block' }}>
            {/* Render every tab from every project so xterm instances and PTY
                scrollback survive project switches. Visibility is toggled via
                visibility/pointer-events/z-index (NOT display:none), which keeps
                the layout dimensions real for hidden tabs — that way xterm
                doesn't need to refit when a tab becomes visible, and switching
                projects is instant regardless of grid sizes. */}
            {mountedTabs.map((tab) => {
              const isVisible = visible && (focusTabId ? tab.id === focusTabId : tab.id === activeTab?.id && tab.domainId === domain.id)
              return (
                <div
                  key={tab.id}
                  data-grid-tab={tab.id}
                  className="absolute inset-0"
                  style={{
                    visibility: isVisible ? 'visible' : 'hidden',
                    pointerEvents: isVisible ? 'auto' : 'none',
                    zIndex: isVisible ? 1 : 0,
                  }}
                  aria-hidden={!isVisible}
                >
                  <StableTerminalTab
                    tab={tab}
                    visible={isVisible}
                    focusPaneId={focusTabId === tab.id ? focusPaneId : undefined}
                    onActivate={setActivePane}
                    onClose={closePaneById}
                    onTitle={onTitleChange}
                  />
                </div>
              )
            })}
        </div>
      </div>

      {sshModalOpen && (
        <SshConnectModal onSubmit={handleSshSubmit} onClose={() => setSshModalOpen(false)} />
      )}
    </div>
  )
}

/** 559: EVERY leaf of the tab is archived, whatever its kind (not `tabArchiveState.fullyArchived`, which reads the agent
 *  leaves only and ignores a live helper shell beside them). A view leaf is never archived, so a view tab stays mounted.
 *  A tab object is immutable per change, so the answer is cached on it. */
const everyLeafArchivedCache = new WeakMap<TerminalTab, boolean>()
function everyLeafArchived(tab: TerminalTab): boolean {
  let v = everyLeafArchivedCache.get(tab)
  if (v === undefined) { const lv = leaves(tab.tree); v = lv.length > 0 && lv.every((l) => !!l.archived); everyLeafArchivedCache.set(tab, v) }
  return v
}

// Keep hidden trees mounted, but do not render the whole fleet on selection.
// Callbacks are bound inside this boundary: allocating them in allTabs.map
// defeats React's shallow comparison on every switch. No session cache/eviction.
const StableTerminalTab = memo(function StableTerminalTab({ tab, visible, focusPaneId, onActivate, onClose, onTitle }: {
  tab: TerminalTab
  visible: boolean
  focusPaneId?: string
  onActivate: (tabId: string, paneId: string) => void
  onClose: (tabId: string, paneId: string) => void
  onTitle: (tabId: string, paneId: string, title: string) => void
}) {
  const activate = useCallback((paneId: string) => onActivate(tab.id, paneId), [onActivate, tab.id])
  const close = useCallback((paneId: string) => onClose(tab.id, paneId), [onClose, tab.id])
  const title = useCallback((paneId: string, text: string) => onTitle(tab.id, paneId, text), [onTitle, tab.id])
  return <TerminalSplitTree node={tab.tree} tabId={tab.id} visibleTab={visible}
    activePaneId={focusPaneId || tab.activePaneId} focusPaneId={focusPaneId}
    onActivatePane={activate} onClosePane={close} onTitleChange={title} />
})

function collectLeaves(node: SplitNode): LeafNode[] {
  if (node.kind === 'leaf') return [node]
  return [...collectLeaves(node.a), ...collectLeaves(node.b)]
}

// ── Empty state ─────────────────────────────────────────────────────────
// Shown when a workspace has no open tabs (either you just opened it, or
// you closed the last one). Replaces the old "Starting terminal…" placeholder
// that used to sit there forever after the close.

function EmptyTerminalState({
  domainName,
  onNewShell,
  onNewClaude,
  onNewCodex,
  onNewAntigravity,
}: {
  domainName: string
  onNewShell: () => void
  onNewClaude: () => void
  onNewCodex: () => void
  onNewAntigravity: () => void
}) {
  const codexAvailable = useAgentAvailable('codex')
  const antigravityAvailable = useAgentAvailable('antigravity')
  return (
    <div className="absolute inset-0 flex items-center justify-center">
      <div className="text-center max-w-md px-6">
        <div className="text-[10px] font-semibold tracking-[0.2em] uppercase text-[rgb(var(--fg-faint))] mb-3">
          {domainName}
        </div>
        <div className="text-sm text-[rgb(var(--fg-muted))] mb-5">
          No terminals open here.
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            onClick={onNewShell}
            title="Open a fresh shell tab in this project"
            className="flex items-center gap-2 px-3 py-1.5 rounded-md border border-[rgb(var(--border))] text-xs text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:border-[rgb(var(--border-strong))] hover:bg-[rgb(var(--bg-elev))] transition-colors"
          >
            <span className="text-[rgb(var(--ok))]">▸</span>
            <span>New shell</span>
            <kbd className="text-[10px] font-mono text-[rgb(var(--fg-faint))] ml-1">{kbd('⌘T')}</kbd>
          </button>
          <button
            onClick={onNewClaude}
            title="Start a Claude agent in this project (auto-resume picks up the latest session)"
            className="flex items-center gap-2 px-3 py-1.5 rounded-md border border-[rgb(var(--accent))]/40 text-xs text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 transition-colors"
          >
            <span>✦</span>
            <span>New Claude</span>
          </button>
          <button
            onClick={onNewCodex}
            disabled={!codexAvailable}
            title={
              codexAvailable
                ? 'Start an OpenAI Codex agent in this project'
                : 'Codex CLI not found on PATH'
            }
            className={`flex items-center gap-2 px-3 py-1.5 rounded-md border text-xs transition-colors ${
              codexAvailable
                ? 'border-sky-300/40 text-sky-300/90 hover:bg-sky-300/10'
                : 'border-[rgb(var(--border))] text-[rgb(var(--fg-faint))] opacity-50 cursor-not-allowed'
            }`}
          >
            <span>◆</span>
            <span>New Codex</span>
          </button>
          {FEATURES.antigravity && (
            <button
              onClick={onNewAntigravity}
              disabled={!antigravityAvailable}
              title={
                antigravityAvailable
                  ? 'Start a Google Antigravity agent in this project'
                  : 'Antigravity CLI not found on PATH'
              }
              className={`flex items-center gap-2 px-3 py-1.5 rounded-md border text-xs transition-colors ${
                antigravityAvailable
                  ? 'border-emerald-300/40 text-emerald-300/90 hover:bg-emerald-300/10'
                  : 'border-[rgb(var(--border))] text-[rgb(var(--fg-faint))] opacity-50 cursor-not-allowed'
              }`}
            >
              <span>▲</span>
              <span>New Antigravity</span>
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
