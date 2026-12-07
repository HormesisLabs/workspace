import { preserveArchiveInbox } from './pane-archive-log'
import { ensureAccountSessionResumable } from './accounts/resume'
import { antigravityTranscriptPath, buildAntigravityCommand, discoverAntigravity } from './antigravity'
import { broadcastTabChange, broadcastTierChange, batchTabChanges, setTierProjector } from './tab-change-batch'
import { tabTiersOf } from '../../shared/tab-tiers'
import { externalPathIssue } from './work-volume/availability'
import { withClaudeModel } from '../../shared/agent-model'
import { WorkLimit } from './work-limit'
import { canonicalCandidate, ResumeConflict, type ResumeIntent, type ResumeCandidate } from './canonical-resume'
import { roles as resumeRoles } from './agent-roles'
/**
 * TabStore — the authoritative in-memory + DB store for terminal tabs.
 *
 * Design philosophy:
 *   - Main process is the SINGLE SOURCE OF TRUTH for tab state.
 *   - All mutations (whether from the renderer, the HTTP/MCP api-server, or
 *     internal events) funnel through this one class.
 *   - Every mutation writes to SQLite SYNCHRONOUSLY (better-sqlite3 is sync)
 *     and broadcasts a `tab:changed` IPC event with the affected tabId.
 *   - The renderer caches state but is NEVER allowed to write to DB directly.
 *     It listens for `tab:changed`, fetches the affected row via
 *     `tabs:get(id)`, and updates its local cache.
 *
 * This eliminates the dual-writer race that caused "I see it in the DB but
 * not in the UI" bugs — if an IPC event is missed during HMR or renderer
 * reload, the next event for ANY tab will trigger a fetch that reconciles.
 *
 * Scale: each tab is ~1KB in memory; with 30 projects × 10 tabs we use ~300KB.
 * Each event payload is ~50 bytes (just the tabId). Renderer fetch is one
 * indexed SQLite query (~50µs). Constant-time per event.
 */
import { randomUUID } from 'crypto'
import { allocateAgentIdentity } from './agent-name'
import { isLeadGroup, LEAD_GROUP, LEAD_ROLE, LEAD_ROLE_WORD, isRestoreLeadRole, leadMembership, routingLeadMembership } from '../../shared/lead-membership'
import { leftLeadTree } from './left-lead'
import { isFable } from './approval-helper'
import { LEAD_GROUPS } from '../../shared/retire-policy'
import { genuineWorkAt } from '../../shared/work-activity'
import { existsSync, realpathSync } from 'fs'
import { homedir } from 'os'
import { eq, asc } from 'drizzle-orm'
import { getDb, terminalTabs, domains } from './database'
import { ptyManager } from './pty-manager'
import { getLogger } from './logger'
import { stableTitleKey, composeSplitTabTitle, isShellPromptTitle, isRoleGuideTitle } from '../../shared/title-key'
import { isLaunchCommandTitle } from '../../shared/claude'
import { KEYS_PAGE_TITLE, isOldOrgTabTitle } from '../../shared/secrets'
import {
  makeLeaf,
  splitPane as splitPaneInTree,
  closePane as closePaneInTree,
  updateLeaf,
  leaves,
  findLeaf,
  mapLeaves,
  isAgentKind,
  rekeySubtree,
  graftSubtree,
  buildGridFromLeaves,
  type SplitNode,
  type LeafNode,
  type SplitDirection,
  type PaneKind,
  type ArchiveReason,
  type ArchiveRestoreReview,
} from '../../shared/splitTree'
import {
  findClaudeDescendantPid,
  resolveSessionIdForPid,
  ensureSessionResumableFromCwd,
  isSameProjectTree,
  readSessionCwdForId,
  shellAgentObservations,
  readClaudeConversationTitleForId,
} from './claude-discovery'
import { ShellAgentPromoter, watchesLeaf, type PaneAgentKind } from './shell-agent-promotion'
import { accountStore, AccountSpawnError } from './accounts/profiles'
import { signInProblem } from './accounts/identity-host'
import { DEFAULT_CLAUDE_ACCOUNT_ID } from '../../shared/accounts'

/** The reason a pane's error card shows, for failures the human must act on
 *  (an account that cannot serve the pane); other failures keep the generic card. */
function accountSpawnReason(err: unknown): string | undefined {
  return err instanceof AccountSpawnError ? err.message : undefined
}
import {
  findCodexSessionForCwd,
  resolveCodexRolloutPath,
  readCodexTitleHead,
  type CodexTitleHead,
  codexCliSessionMeta,
  normalizeCwdForMatch,
} from './codex-discovery'

/** 269: a cwd's filesystem identity — realpath (on macOS the native one also restores on-disk case), then the
 *  shared separator/trailing-slash policy. A symlinked or differently-cased spelling of a repo is the same repo
 *  for hook validation and sibling protection; a path that doesn't exist falls back to its spelling. */
export function canonicalCwd(p: string): string {
  let real = p
  try { real = realpathSync.native(p) } catch { try { real = realpathSync(p) } catch { /* not on disk */ } }
  return normalizeCwdForMatch(real)
}
/** 269: retries for a hook-reported session whose rollout is not on disk yet (Codex creates it lazily). */
export const CODEX_HOOK_BIND_RETRY_MS = [1000, 3000, 10_000, 30_000]
import { buildCodexResumeCommand, CODEX_PICKER_COMMAND } from '../../shared/codex'
import { noticeUnrecordedCodexConversation } from './codex-start-failed'
import type { LegacySignInAction } from './accounts/legacy-sign-in'
import { clearClaudePaneRef } from './task-sync'
import { getPerformancePrefsSync, getSessionStateSync } from './settings'
import type { ArchiveOutcome } from '../../shared/pane-archive'
import { isBudgetLead, BUDGET_WAKE_GRACE_MS } from './pane-archive'
import { describeSlotHolds, type SlotHoldRow, type SlotHolds } from './slot-holds'
import { reclaimedStillAsleep } from './stalled-reclaim'
import { idleClockShadow, idleNotSleepingNow, idleShadowLine, shadowPolicyScope, type IdleShadow, type IdleShadowPane, type PolicyKeeps } from './idle-clock-shadow'
import { SLOT_WAIT_IDLE_FLOOR_MS, SUSPEND_MAX_PER_SWEEP, awakeReasons, countsLive, holdVerdictOf, obligationScope, offerFloorMs, pickSuspensionCandidates, refusalHistogram, slotBlockers, slotDemand, suspensionFloorMs, suspensionOrder, URGENT_IDLE_FLOOR_MS, urgentShortfall, type SlotBlockers, type SuspensionDemand, type SuspensionMode, type SuspensionRow } from './agent-suspension'
import { effectiveLiveAgentBudget, memoryBudgetTargetNow, memoryCriticalNow } from './memory-budget'
import { classify, startupScheduler, type RestoreSignals } from './startup-scheduler'
import { planRestoreWorking } from './restore-working'

/** Sweep cadence for the live-agent budget. The per-sweep cap (8) is the
 *  kill-storm protection; the CADENCE adapts: while still over budget the
 *  next sweep comes quickly, so a 45-pane boot converges in ~1 minute
 *  instead of holding the full-fleet memory spike for four. At budget, the
 *  slow tick is just a watchdog. */
/** How often the detection sweep re-probes a pane whose agent session id it
 *  ALREADY knows. Unknown ids are still probed every tick — see
 *  detectionProbeThrottled for why the two cadences differ. */
/** Startup is a small human-priority shortlist, never a fill of the live cap. */
export const LIVE_BOOT_FLOOR = 4
/** Legacy exported thresholds retained for diagnostics/tests; no longer used
 * to grant worker execution or blanket recovery exemptions. */
export const LIVE_BOOT_CEILING = 12
export const RECOVERY_BOOT_PANES = 60

export const KNOWN_ID_REPROBE_MS = 150_000
/** The agent-gc exclusions that mean "the fleet is waiting on this agent".
 *  Everything else evaluatePane reports is either a cheap state the picker
 *  checks itself, or a reason the pane is idle rather than owing. */
const OWED_CODES: ReadonlySet<string> = new Set([
  'unanswered-handoff', 'interactions-unavailable',
  'open-obligation', 'obligations-unavailable',
  'open-lane', 'lanes-unavailable',
  'graph-node-open', 'coordinator',
  'unstaged-work',
])

const SUSPENSION_SWEEP_MS = 60_000
/** 548: nothing queued, the idle timer's pass runs at most this often. */
const SUSPENSION_IDLE_GATHER_MS = 5 * 60_000
const SUSPENSION_SWEEP_CATCHUP_MS = 15_000
/** 308: a demand never rides on a weaker sweep already under way (the weaker one refuses what it may take). */
const DEMAND_RANK: Record<SuspensionDemand, number> = { background: 0, queued: 1, spawn: 2, human: 3 }
/** How long a sweep that archived NOTHING holds off the archiver while its
 *  candidate list is unchanged. Every candidate was a hard keep (monitor,
 *  loop, keep-alive, draft), so asking again with the same list only repeats
 *  the gathers; a candidate that changes (new output, revealed, closed) changes
 *  the list and ends the hold at the next tick. */
export const SUSPENSION_NO_PROGRESS_HOLD_MS = 5 * 60_000
/** 724b: once a waiter's pass has hit the no-progress hold (or offered nobody), it is not gathered again this soon
 *  while the fleet's rows read the same. A waiting human is retried every second; each retry read every row's
 *  obligations before reaching the hold. */
export const SUSPENSION_REFUSED_BACKOFF_MS = 15_000
import { dropScrollback, journalLastWriteMs } from './scrollback-journal'
// Note: the Claude theme flag is appended at TRIGGER time inside ptyManager,
// not here — at restore-spawn the renderer hasn't reported its theme yet so
// getColorScheme() returns the boot default. Building the flag here would
// freeze the wrong theme into the deferred autocommand.
import { pickFreshColor } from '../../shared/tabColors'
import { samePath } from '../../shared/paths'
import { FEATURES } from '../../shared/feature-flags'
import { fleetPages, SUBAGENTS_PANEL_SHARE } from '../../shared/fleet-tiling'
import { lastGridArea } from './terminal-grid-area'
import { leafIdMatch, nextSessionHistory } from '../../shared/pane-identity'
import { leadRoleTitle } from '../../shared/lead-title'
import { assertTreeFree } from './worker-trees/lock'
import { assertTreeRestored, ReclaimedTreeError } from './worker-trees/reclaimed'
import { reclaimCwds } from './worker-trees/reclaim-cwds'
import { ObservedMap, PaneIndex } from './pane-index'

const logger = getLogger('tab-store')

/** An agent pane's leaf: the panes listActiveAgentPanes / listArchivedAgentPanes list. */
type AgentLeaf = LeafNode & { paneKind: 'claude' | 'codex' | 'antigravity' }
const isAgentLeaf = (leaf: LeafNode): leaf is AgentLeaf =>
  leaf.paneKind === 'claude' || leaf.paneKind === 'codex' || leaf.paneKind === 'antigravity'

const GLOBAL_KEY = '__global__'
const keyFor = (domainId: string | null | undefined) => domainId ?? GLOBAL_KEY

/** 508: rows per flushDirty transaction on the timer path; the rest follow on later ticks. Quit writes everything at once. */
export const TAB_FLUSH_CHUNK = 200

export interface TabRow {
  id: string
  domainId: string | null
  title: string
  cwd: string
  tree: SplitNode
  activePaneId: string
  position: number
  colorId?: string
  /** A HUMAN named this tab. Strongest of the three title owners
   *  (user > agent > terminal) and the only permanent one. Stored in `meta`. */
  userRenamed?: boolean
  /**
   * An AGENT named this tab (workspace.layout.renameTab) and its label is
   * still standing. Holds the stableTitleKey of the TERMINAL title the label
   * is layered over: while the terminal keeps saying that, the agent's words
   * win; when it materially changes, the agent's claim expires and terminal
   * titles resume. Absent = no agent claim. See renameTabByAgent. Stored in
   * `meta`.
   */
  agentTitleBaseline?: string
  /** Whether the one-shot grace adoption has already happened for the current
   *  agent claim — see renameTab. Meaningless without agentTitleBaseline. */
  agentTitleAdopted?: boolean
  /**
   * This title was restored from before the last quit and no agent has spoken
   * since, so it describes work that may be over. Display renders it as
   * provisional rather than as fact. Cleared by the first terminal title that
   * clears the paint gate, or by any deliberate rename. Stored in `meta`.
   */
  titleUnconfirmed?: boolean
  /** Optional user/agent-assigned group name ("Investigations", "Market
   *  research"). Drives the collapsible groups in the sidebar tab tree.
   *  Stored in the tab's `meta` JSON — no dedicated column. */
  group?: string
  /** Persistent graph ownership; independent of title and user group labels. */
  graphRun?: { id: string; name: string; nodeId: string; graphId?: string }
  /** A3 r2 (358): Tile fleet made this tab to hold one page of that fleet's panes past the chief's tab. Tiling the
   *  same fleet again reuses it (same id, and the name a human gave it), never a new tab. Stored in `meta`. */
  fleetPage?: { fleetId: string }
  /** Which layout region hosts this tab. Absent / 'main' = the central area;
   *  'right' = the auto-appearing right-side preview panel. Stored in `meta`. */
  region?: string
  /**
   * For a region tab (the right dock): which MAIN tab it belongs to.
   *
   * A preview is an artefact of one conversation — the file an agent produced,
   * the path someone clicked in that terminal. Without an owner the dock was a
   * single global pile that followed you into every tab and every project, so
   * whatever was previewed last sat there going stale, looking like it came
   * from whatever you happened to be reading. Ownership makes the dock show
   * what THIS tab opened and nothing else.
   *
   * Absent on region tabs created before ownership existed (they predate the
   * concept and no owner can be recovered) and on main-area tabs, which have
   * no owner by definition. Stored in `meta`.
   */
  ownerTabId?: string
  /** How many distinct interaction bursts this tab has had (throttled the same
   *  way as the stamp). Gives the Recent list hysteresis: a pane needs a real
   *  usage history to displace an incumbent. */
  interactionCount?: number
  /** Wall-clock ms of the last time the HUMAN engaged with this tab — typed
   *  into one of its panes, or activated it. Deliberately NOT output activity:
   *  the Recent list exists so a chatty background agent can't evict the pane
   *  you were actually working in. Stored in `meta`, so it survives restart. */
  lastInteractionAt?: number
  /** 516 A: wall-clock ms of the human's last KEYSTROKE in one of its panes (the TERMINAL_WRITE path, terminal replies
   *  excluded). Opening, activating or focusing the tab stamps `lastInteractionAt` only: that is the human looking, and
   *  the archive's "you typed here" reads this one. Stored in `meta`. */
  lastTypedAt?: number
}

export interface TabSnapshot {
  tabs: Record<string, TabRow>
  tabsByDomain: Record<string, string[]>
  activeTabByDomain: Record<string, string | null>
}


/**
 * Of several panes claiming one conversation, choose the single owner.
 * Prefer the title held by the MOST claims: duplicates of a conversation
 * carry its title, while a pane that acquired the id by accident stands
 * alone. Ties keep the first claim, so the result is deterministic.
 */
function pickByMajorityTitle<T extends { tab: { title: string }; leaf: LeafNode }>(
  claims: T[],
): LeafNode {
  const counts = new Map<string, number>()
  for (const c of claims) counts.set(c.tab.title, (counts.get(c.tab.title) ?? 0) + 1)
  let best = claims[0]
  let bestN = -1
  for (const c of claims) {
    const n = counts.get(c.tab.title) ?? 0
    if (n > bestN) { bestN = n; best = c }
  }
  return best.leaf
}

/** Pure half of the detection-sweep throttle — see TabStore.detectionProbeThrottled
 *  for why the cadence splits. Kept separate from the Map bookkeeping so the rule
 *  is testable without standing up the whole store. */
export function isDetectionProbeThrottled(
  leaf: Pick<LeafNode, 'sessionId' | 'paneKind' | 'claudeSessionId' | 'codexSessionId' | 'antigravitySessionId'>,
  prev: { ptySessionId: string; at: number } | undefined,
  now: number,
): boolean {
  const knownId = leaf.paneKind === 'codex' ? leaf.codexSessionId : leaf.paneKind === 'antigravity' ? leaf.antigravitySessionId : leaf.claudeSessionId
  // No id yet → this is the convergence path. Never throttle it.
  if (!knownId) return false
  // A respawned pane carries a new PTY id, so its entry is stale by definition
  // and it gets probed at once rather than waiting out the slow cadence.
  if (!prev || prev.ptySessionId !== leaf.sessionId) return false
  return now - prev.at < KNOWN_ID_REPROBE_MS
}

class TabStore {
  /** Group synchronous bulk mutations into one renderer notification. */
  batchChanges<T>(mutate: () => T): T { return batchTabChanges(mutate) }

  /** Every write is reported to the pane index below as it happens (P2). */
  private cache = new ObservedMap<string, TabRow>()
  /** P2 (358): pane id → tab, kept up to date on each tab write; answers the lookups no hint covers (gone panes). */
  private paneIndex = new PaneIndex(this.cache)
  private byDomain = new Map<string, string[]>()
  private activeByDomain = new Map<string, string | null>()
  // Undo-close stack: snapshots of tabs removed via removeTab (the × button or
  // ⌘W on the last pane). Capped — most-recent at the end. reopenLastClosed()
  // pops one and respawns its panes (claude panes resume their conversation via
  // the preserved claudeSessionId). Tab MOVES use removeTabPreservingPtys and
  // are intentionally NOT captured here (they weren't closed).
  private recentlyClosed: TabRow[] = []
  private static readonly MAX_RECENTLY_CLOSED = 15
  /** Coarse enough that a burst of typing writes once, fine enough that the
   *  Recent order is right. */
  private static readonly INTERACTION_THROTTLE_MS = 20_000
  /** Recent-list membership, remembered so it doesn't churn between calls. */
  private recentMembers: string[] = []
  /** A newcomer must have been used more than once to take an occupied slot.
   *  One interaction can fill a FREE slot — there's no churn cost to that. */
  private static readonly MIN_INTERACTIONS_TO_DISPLACE = 2

  private hydrated = false
  /** 713: have the saved tabs been loaded? Until then a pane that is not found proves nothing. */
  isHydrated(): boolean { return this.hydrated }

  /** Hydrate from SQLite. Called once at app startup. */
  init(): void {
    // Claims made from now on are stamped with their pane's conversation at
    // claim time (durably), not a watchdog sweep later.
    try {
      resumeRoles().setConversationSource?.((paneId) => this.lastConversationOfPane(paneId))
    } catch (err) {
      logger.warn(`roles: conversation source not installed: ${err}`)
    }
    const db = getDb()
    const rows = db.select().from(terminalTabs).orderBy(asc(terminalTabs.position)).all()

    for (const r of rows) {
      const meta = (r.meta ?? {}) as {
        colorId?: string
        userRenamed?: boolean
        agentTitleBaseline?: string
        agentTitleAdopted?: boolean
        group?: string
        graphRun?: TabRow['graphRun']
        fleetPage?: TabRow['fleetPage']
        region?: string
        ownerTabId?: string
        lastInteractionAt?: number
        interactionCount?: number
        lastTypedAt?: number
      }
      const tab: TabRow = {
        id: r.id,
        domainId: r.domainId,
        title: r.title,
        cwd: r.cwd,
        tree: r.tree as SplitNode,
        activePaneId: r.activePaneId,
        position: r.position,
        colorId: meta.colorId,
        userRenamed: meta.userRenamed,
        agentTitleBaseline: meta.agentTitleBaseline,
        agentTitleAdopted: meta.agentTitleAdopted,
        group: meta.group,
        graphRun: meta.graphRun,
        fleetPage: meta.fleetPage,
        region: meta.region,
        ownerTabId: meta.ownerTabId,
        lastInteractionAt: meta.lastInteractionAt,
        interactionCount: meta.interactionCount,
        lastTypedAt: meta.lastTypedAt,
      }
      // A TERMINAL title is a status report, and this one was filed before the
      // last quit — the work it describes may have been over for a day. It
      // cannot simply be replaced here: the paint gate in renameTab exists so a
      // booting shell can't clobber an agent's name, and a resumed agent
      // sitting idle never paints, so the gate can stay shut indefinitely
      // (#97). So keep the words and mark them provisional; display says
      // "from before the restart" instead of letting the strip assert it.
      //
      // Only terminal-level titles. A human's name and an agent's deliberate
      // rename are decisions, not status, and survive a restart intact — the
      // same split that makes agent titles soft and human titles permanent.
      if (
        !tab.userRenamed &&
        tab.agentTitleBaseline === undefined &&
        leaves(tab.tree).some((l) => isAgentKind(l.paneKind))
      ) {
        tab.titleUnconfirmed = true
      }
      this.cache.set(tab.id, tab)
      this.rememberPaneConversations(tab)
      const key = keyFor(tab.domainId)
      const list = this.byDomain.get(key) ?? []
      list.push(tab.id)
      this.byDomain.set(key, list)
      // Last one wins as the default; the persisted lastActiveTabId below
      // overrides it. Dock tabs are skipped for the same reason
      // setActiveByDomain refuses them — a preview is not what the main area
      // shows, and defaulting to one would open the project on a blank grid.
      if (!tab.region) this.activeByDomain.set(key, tab.id)
    }
    // Override the "last one wins" default with each domain's persisted
    // last-active tab, so a restart restores the exact pane the user was
    // looking at — not just the project.
    try {
      const persisted = db
        .select({ id: domains.id, lastActiveTabId: domains.lastActiveTabId })
        .from(domains)
        .all() as Array<{ id: string; lastActiveTabId: string | null }>
      for (const row of persisted) {
        if (!row.lastActiveTabId) continue
        // Only honor the persisted choice if the tab still exists in this
        // domain (otherwise fall back to the "last one wins" default).
        const list = this.byDomain.get(keyFor(row.id)) ?? []
        if (list.includes(row.lastActiveTabId)) {
          this.activeByDomain.set(keyFor(row.id), row.lastActiveTabId)
        }
      }
    } catch (err) {
      logger.warn(`failed to hydrate per-domain active tab: ${err}`)
    }
    // One-time repair for titles polluted BEFORE the launch-command guard
    // existed: tabs persisted with "claude --session-id <uuid>"-style names
    // (the shell's preexec echo). Suspended panes never wake to overwrite
    // them, so they'd wear the command as a name forever. Reset to a neutral
    // default; the agent's first real title replaces it on wake.
    let repairedTitles = 0
    for (const [id, tab] of this.cache) {
      let next: TabRow = tab
      // Pane titles polluted through the (previously ungated) OSC path:
      // clear them; display falls back to the tab title.
      for (const leaf of leaves(tab.tree)) {
        if (leaf.title && isAgentKind(leaf.paneKind) && isLaunchCommandTitle(leaf.title)) {
          next = { ...next, tree: updateLeaf(next.tree, leaf.id, { title: undefined }) }
          repairedTitles++
        }
      }
      if (!tab.userRenamed && isLaunchCommandTitle(tab.title)) {
        const kind = leaves(tab.tree).find((l) => isAgentKind(l.paneKind))?.paneKind
        next = { ...next, title: kind === 'antigravity' ? 'Antigravity' : kind === 'codex' ? 'Codex' : 'Claude Code' }
        repairedTitles++
      }
      // N6 (359): the Org page's tab was opened under the org's name; it is "Keys" now, as the row that opens it.
      if (!tab.userRenamed && isOldOrgTabTitle(tab.title) && leaves(tab.tree).some((l) => l.paneKind === 'view' && l.viewKind === 'org')) {
        next = { ...next, title: KEYS_PAGE_TITLE }
        repairedTitles++
      }
      if (next !== tab) {
        this.cache.set(id, next)
        this.persist(next)
      }
    }
    if (repairedTitles > 0) {
      logger.info(`repaired ${repairedTitles} launch-command tab title(s)`)
    }
    logger.info(`hydrated ${this.cache.size} tabs from db`)
    // Region tabs written before ownership existed have no owner to restore, so
    // the dock cannot place them and does not show them. Their rows are kept
    // (nothing is deleted on a version bump) but they are inert — say so once,
    // loudly enough that "where did my previews go" has an answer in the log.
    const orphans = [...this.cache.values()].filter((t) => t.region && !t.ownerTabId).length
    if (orphans > 0) {
      logger.warn(
        `${orphans} dock tab(s) predate per-tab ownership and are not shown; ` +
          `re-open them from the tab that wants them`,
      )
    }
    this.sanitizeSessionOwnership()
    // Queued input to an archived pane's (dead) session id wakes the pane.
    ptyManager.setArchivedWaker?.((sessionId) => this.wakeArchivedSession(sessionId))
    ptyManager.setAgentBudgetReclaimer?.(async (waiting) => {
      // Reuse the policy/archiver, including its last-moment safety checks.
      // Reserve one slot even at budget=1; admission rechecks before launch.
      // A human waiting reclaims under human demand: owing panes become the
      // last LRU tier instead of a wall (191). 308: a waiting explicit spawn
      // (openClaudePane, a new pane) reclaims under `spawn` demand: every agent
      // idle 5 min (669; 548: 10) that owes nothing and has no hard keep sleeps to admit it
      // (agent-suspension SLOT_WAIT_IDLE_FLOOR_MS, 548). Before this an
      // agent-spawned pane waited for hours at 60 of 60.
      const human = waiting?.human ?? 0
      const spawn = waiting?.spawn ?? 0
      // 548: a queued wake reclaims too, one slot per wake (it was one slot a pass, under the background's own floor).
      const background = waiting?.background ?? 0
      // Q2 (T-NGNM32): urgent waiters (counted in `spawn`) may sleep an agent idle under the 5 min floor.
      const demand: SuspensionDemand = human > 0 ? 'human' : spawn > 0 ? 'spawn' : background > 0 ? 'queued' : 'background'
      // Q2b: what it slept below the floor goes back, so those urgent waiters' allowance is spent (`spendUrgentFloor`).
      return this.enforceLiveAgentBudget(Math.max(1, human + spawn || background), demand, demand === 'spawn' ? waiting?.urgent ?? 0 : 0)
    })
    this.hydrated = true
  }

  /**
   * Self-heal bad `claudeSessionId` pointers before anything resumes them.
   *
   * Two defects accumulated in real workspaces, both from the detection race
   * that resolveSessionIdForPid now guards against:
   *
   *  - CROSS-PROJECT: a pane holding a session whose own recorded cwd belongs
   *    to a different project. On restore that pane resumes the wrong
   *    project's chat — a BirdBite agent surfacing in a MathProof tab.
   *  - DUPLICATE: several panes holding the SAME session id, so they fight
   *    over one transcript.
   *
   * The fix is to keep exactly one owner per conversation and clear the rest.
   * Among panes in the right project we keep the title held by the most
   * claims: copies of a conversation share its title, while a tab that picked
   * the id up by accident stands alone (one session here was claimed by three
   * 'pipeline-polish-quality' panes and a single unrelated one). Ties keep the
   * first, so the choice is deterministic.
   *
   * Clearing a pointer loses nothing: the transcript stays on disk owned by
   * its real pane, and a cleared pane simply starts clean instead of claiming
   * a conversation that was never its own. Runs after hydrate and BEFORE
   * restoreLeafSessions, so no bad id is ever resumed.
   */
  private sanitizeSessionOwnership(): void {
    type Claim = { tab: TabRow; leaf: LeafNode; cwd: string }
    const claims = new Map<string, Claim[]>()
    for (const tab of this.cache.values()) {
      for (const leaf of leaves(tab.tree)) {
        if (leaf.paneKind !== 'claude' || !leaf.claudeSessionId) continue
        const list = claims.get(leaf.claudeSessionId) ?? []
        list.push({ tab, leaf, cwd: leaf.cwd ?? tab.cwd })
        claims.set(leaf.claudeSessionId, list)
      }
    }

    const touched = new Set<string>()
    let cross = 0
    let dupes = 0

    for (const [sessionId, list] of claims) {
      const recorded = readSessionCwdForId(sessionId)
      // Unknown provenance (transcript gone/unreadable): we can't judge the
      // project, so only de-duplicate — never guess at cross-project.
      const valid = recorded ? list.filter((c) => isSameProjectTree(recorded, c.cwd)) : list

      // NEVER ORPHAN. Only strip a cross-project claim when some OTHER pane
      // validly owns the conversation — that's what proves the claim spurious.
      // Without this, a project moved on disk (session recorded at the old
      // path) would look cross-project everywhere and we'd clear the pointer
      // of the pane that legitimately owns it, losing the resume. When no pane
      // qualifies we keep the existing owner and only de-duplicate.
      const haveValidOwner = valid.length > 0

      // POSITIVE EVIDENCE THAT IT IS NOT A MOVE.
      //
      // "Never orphan" exists for the moved-project case: rename /Work/Old to
      // /Work/New and its transcripts still say /Work/Old, so every pane looks
      // cross-project and clearing them would lose real resumes. But that
      // reasoning only holds while the recorded path is GONE — which is what
      // makes moved and deleted indistinguishable.
      //
      // When the recorded cwd still EXISTS and is a different tree, the
      // conversation demonstrably lives somewhere else that is still there.
      // Nothing was moved; this pane is holding another project's chat. That is
      // exactly the LogRaven-transcript-in-a-Roboshop-tab case, and because it
      // was the SOLE claim the sweep used to keep it: with no valid owner to
      // beat it, the bad leaf won its own election.
      const ownerDirAlive = !!recorded && existsSync(recorded)
      const soleClaimIsForeign =
        !haveValidOwner && ownerDirAlive && list.every((c) => !isSameProjectTree(recorded!, c.cwd))

      const pool = haveValidOwner ? valid : list
      // With no legitimate claim and hard evidence the real owner is alive,
      // there is no winner to protect — every claim here is spurious.
      const winner = soleClaimIsForeign ? null : pickByMajorityTitle(pool)

      for (const claim of list) {
        if (claim.leaf === winner) continue
        const wrongProject =
          (haveValidOwner || soleClaimIsForeign) &&
          !!recorded &&
          !isSameProjectTree(recorded, claim.cwd)
        if (wrongProject) {
          logger.warn(
            `sanitize: clearing cross-project session ${sessionId} from '${claim.tab.title}' ` +
              `(pane ${claim.cwd}, session ${recorded})`,
          )
          cross++
        } else {
          logger.warn(
            `sanitize: clearing duplicate claim on ${sessionId} from '${claim.tab.title}'`,
          )
          dupes++
        }
        delete claim.leaf.claudeSessionId
        touched.add(claim.tab.id)
      }
    }

    for (const tabId of touched) {
      const tab = this.cache.get(tabId)
      if (tab) this.persist(tab)
    }
    if (cross || dupes) {
      logger.info(`sanitize: cleared ${cross} cross-project + ${dupes} duplicate session claim(s)`)
    }
  }

  // ── PTY restore (called once at boot, after init, before window opens) ──

  /**
   * After hydrating tab structures from DB, every leaf's sessionId points at
   * a PTY that died with the previous process. Walk every leaf, spawn a
   * fresh PTY (with the right `claude --resume <id>` / fresh agent / shell
   * autoCommand), and update the leaf's sessionId in-place. Trees are then
   * persisted to DB so subsequent broadcasts carry live ids.
   *
   * MUST run before any window opens; the renderer's tabs.snapshot() reads
   * the cache directly and expects every sessionId to be alive.
   */
  /** Persisted signals the restore orders by (open handoffs, open graph nodes);
   *  set by index.ts before restoreLeafSessions when the stores read in time. */
  private restoreSignalsFor: RestoreSignals = { needsYou: new Set(), graphOpen: new Set() }
  setRestoreSignals(signals: RestoreSignals): void { this.restoreSignalsFor = signals }
  getRestoreSignals(): RestoreSignals { return this.restoreSignalsFor }

  /** Panes queued behind the startup scheduler: no PTY until their turn. */
  private restoringPanes = new Map<string, { tabId: string; suspend: boolean }>()
  listRestoringPaneIds(): string[] { return [...this.restoringPanes.keys()] }
  /** Queued spawns that failed; those inside restoreLeafSessions' own flush count in its return value. */
  private queuedRestoreFailures = 0

  restoreLeafSessions(): number {
    let respawned = 0
    let failures = 0
    let queued = 0
    // The tab the human will be LOOKING AT when the window opens (persisted
    // session state -> that project's persisted active tab). Its agents start
    // EAGERLY — resume typed at spawn, before any renderer exists — so claude
    // is already booting by first paint instead of starting after renderer
    // mount + trigger. Everything else keeps the deferred, pooled path.
    const focusedDomain = getSessionStateSync().lastFocusedDomainId
    const focusedTabId = focusedDomain
      ? this.activeByDomain.get(keyFor(focusedDomain)) ?? null
      : null
    if (focusedTabId) logger.info(`restore: eager-starting focused tab ${focusedTabId}`)
    // Execution is opt-in at restore. The live budget is a ceiling, not a
    // target. A small globally ranked shortlist starts; saved workers remain
    // addressable without a PTY. Never let cache insertion order allocate slots.
    const now = Date.now()
    const signals = this.restoreSignalsFor
    // Missing/legacy stamps prove no live agents. Keep all conversations asleep until asked for.
    const eligible = (id: string) => signals.liveAtQuit?.has(id) === true
    const budget = getPerformancePrefsSync().liveAgentBudget
    const liveBudget = Math.min(LIVE_BOOT_FLOOR, budget > 0 ? budget : LIVE_BOOT_FLOOR)
    const candidates = [...this.cache.values()].flatMap(tab => leaves(tab.tree)
      .filter(leaf => isAgentKind(leaf.paneKind) && !leaf.archived && eligible(leaf.id))
      .map(leaf => ({
        tab, leaf,
        focused: tab.id === focusedTabId && leaf.id === tab.activePaneId,
        pinned: leaf.keepAlive?.by === 'human' && (!leaf.keepAlive.until || leaf.keepAlive.until > now),
        // markTabOpened seeds count=2 even for programmatic creation. Repeated
        // engagement must exceed that seed; agent output never counts.
        frequent: leaf.id === tab.activePaneId && (tab.interactionCount ?? 0) > TabStore.MIN_INTERACTIONS_TO_DISPLACE &&
          (tab.lastInteractionAt ?? 0) > now - 14 * 24 * 60 * 60_000,
        // Explicit assigned coordinator role, or a lead by the one rule every surface uses (211: the Lead group counts,
        // so a pane the human filed under Lead — a promoted shell included — is never put to sleep by the restart).
        lead: TabStore.isRestoreLead(tab, leaf),
        // Lifetime counts otherwise strand a newly delegated PM behind leads
        // used thousands of times last week. Current engagement comes first.
        recencyTier: now - (tab.lastInteractionAt ?? 0) <= 60 * 60_000 ? 0
          : now - (tab.lastInteractionAt ?? 0) <= 24 * 60 * 60_000 ? 1 : 2,
        conversationKey: `${leaf.paneKind}:${(leaf.paneKind === 'codex' ? leaf.codexSessionId : leaf.claudeSessionId) ?? leaf.id}`,

      })))
      .filter(p => p.focused || p.pinned || p.frequent)
      .sort((a, b) => Number(b.focused) - Number(a.focused) || Number(b.pinned) - Number(a.pinned) ||
        a.recencyTier - b.recencyTier || Number(b.lead) - Number(a.lead) ||
        (b.tab.interactionCount ?? 0) - (a.tab.interactionCount ?? 0) ||
        (b.tab.lastInteractionAt ?? 0) - (a.tab.lastInteractionAt ?? 0) || a.leaf.id.localeCompare(b.leaf.id))
    const conversations = new Set<string>()
    const selected = candidates.filter(p => {
      if (conversations.has(p.conversationKey)) return false
      conversations.add(p.conversationKey)
      return true
    }).slice(0, liveBudget)
    const livePaneIds = new Set(selected.map(p => p.leaf.id))
    for (const p of selected) logger.info(`restore: selected pane ${p.leaf.id} reason=${p.focused ? 'focused' : p.pinned ? 'human-pin' : p.lead ? 'recent-coordinator' : 'human-engagement'} recencyTier=${p.recencyTier} interactions=${p.tab.interactionCount ?? 0} lastHumanAt=${p.tab.lastInteractionAt ?? 0}`)

    const liveRank = new Map([...livePaneIds].map((id, rank) => [id, rank]))
    // Protect selected panes, not whole tabs/projects. A split worker alongside
    // a focused lead is still a worker until the human or real work asks for it.
    // 211: a lead the human is working with (engaged with it, within a day) is never ARCHIVED at restore: an archived lead vanished
    // from Home. It does not jump the live ceiling either (a lead exemption from the cap is what brought the 183 spawn
    // storm back): outside the selected few it restores suspended, a deferred resume with no agent process, listed and
    // one click from running. A lead nobody has touched for a day still sleeps, as the 189 shortlist decided (80 old
    // leads must not become 80 shells); it stays on Home, asleep, with its wake.
    const leadPaneIds = new Set([...this.cache.values()].flatMap(tab => leaves(tab.tree)
      .filter(leaf => isAgentKind(leaf.paneKind) && !leaf.archived && TabStore.isRestoreLead(tab, leaf) &&
        TabStore.humanUsedLeadRecently(tab, now)).map(leaf => leaf.id)))
    // 265: an agent that was mid-work at quit (stamped working, turn cut, running graph node, open delegation from a
    // restored lead) restores LIVE after the human-priority few, within the live-agent budget; past it, asleep — never
    // archived. Before 265 only the four above could start and everything else was archived mid-turn (Elena, Hana, Alex).
    const restoredLeads = new Set([...leadPaneIds, ...selected.filter(p => p.lead).map(p => p.leaf.id)])
    const workingPlan = planRestoreWorking(
      [...this.cache.values()].flatMap(tab => leaves(tab.tree)
        .filter(leaf => isAgentKind(leaf.paneKind) && !leaf.archived && eligible(leaf.id) && !livePaneIds.has(leaf.id))
        .map(leaf => ({ paneId: leaf.id, lastInteractionAt: tab.lastInteractionAt ?? 0 }))),
      { workingAtQuit: signals.workingAtQuit, turnCut: signals.turnCut, graphRunning: signals.graphRunning, delegatedBy: signals.delegatedBy, uncheckedDelegates: signals.uncheckedDelegates, restoredLeads },
      (budget > 0 ? budget : Number.POSITIVE_INFINITY) - livePaneIds.size,
    )
    const workingRank = new Map(workingPlan.live.map((w, rank) => [w.paneId, rank]))
    for (const w of workingPlan.live) logger.info(`restore: mid-work pane ${w.paneId} starts live reason=${w.reason}`)
    for (const w of workingPlan.held) logger.info(`restore: mid-work pane ${w.paneId} kept asleep reason=${w.reason}: ${w.why}`)
    // 669 (rule 7): a pane the live-agent budget held at quit was waiting for a slot, not asleep (the stamp reads its
    // deferred launch as suspended, so it is never liveAtQuit). It restores as a waiter again: the startup queue opens it
    // after the mid-work ones, and the budget starts it as slots allow, ahead of every plain idle pane (those stay asleep).
    const queuedAtQuit = signals.queuedAtQuit
    const queuedRank = new Map((queuedAtQuit?.size ? [...this.cache.values()].flatMap(tab => leaves(tab.tree)
      .filter(leaf => isAgentKind(leaf.paneKind) && !leaf.archived && queuedAtQuit.has(leaf.id) && !livePaneIds.has(leaf.id) && !workingRank.has(leaf.id))
      .map(leaf => ({ paneId: leaf.id, at: tab.lastInteractionAt ?? 0 })))
      .sort((a, b) => b.at - a.at || a.paneId.localeCompare(b.paneId)) : []).map((q, rank) => [q.paneId, rank]))
    for (const id of queuedRank.keys()) logger.info(`restore: pane ${id} was queued for a slot at quit: it waits for one again`)
    // 437: A RESTART NEVER ARCHIVES. Every pane not archived at quit comes back live (the shortlist above) or asleep
    // (a PTY holding its deferred resume, one click or message from running); the live-agent budget caps live starts
    // only. Archiving is the human's or the regular archive GC's (normal thresholds), never the boot's: on 16 Oct an
    // old delegation, a DELIVERED turn or a slow signals read cost five lane workers their place.
    logger.info(`restore: ${livePaneIds.size} human-priority agents selected (startup ceiling ${liveBudget}); ${workingPlan.live.length} mid-work agents start after them${workingPlan.held.length ? `, ${workingPlan.held.length} kept asleep past the budget` : ''}${queuedRank.size ? `; ${queuedRank.size} queued at quit wait for slots after them` : ''}; remaining agents stay asleep`)
    let bootSuspended = 0
    let archivedKept = 0
    const scheduler = startupScheduler()
    const focusedDomainId = focusedDomain ?? null
    for (const tab of this.cache.values()) {
      const nextTree = mapLeaves(tab.tree, (leaf) => {
        // View panes have no PTY — their state lives on the leaf and
        // re-mounts when the renderer attaches. Skip the spawn entirely.
        if (leaf.paneKind === 'view') return leaf
        const driveIssue = externalPathIssue(leaf.cwd ?? tab.cwd)
        if (driveIssue && !leaf.archived) {
          this.restoringPanes.set(leaf.id, { tabId: tab.id, suspend: true })
          bootSuspended++
          return { ...leaf, restoring: true, spawnFailed: undefined, spawnError: driveIssue }
        }
        const eager = tab.id === focusedTabId && leaf.id === tab.activePaneId && (!isAgentKind(leaf.paneKind) || livePaneIds.has(leaf.id))
        // Archived panes hold no terminal across restarts: nothing to spawn.
        if (leaf.archived) {
          archivedKept++
          return leaf
        }
        // STARTUP SCHEDULER (startup-priority): only the focused tab spawns
        // here, before the window. Every other pane is queued by class —
        // viewport / needs-you / working / lead first, idle last, ≤ 2 spawns
        // in flight — and restores when its turn comes or when the human
        // clicks it. Until then the leaf is `restoring` (no PTY, a glyph).
        if (!eager) {
          const isLead = routingLeadMembership({ group: tab.group, agentIdentity: leaf.agentIdentity, leftLeadAt: leaf.leftLeadAt }) !== null || leaf.fleetRole === 'chief' || /\blead\b/i.test(leaf.agentIdentity?.role ?? '')
          const suspend = isAgentKind(leaf.paneKind) && !livePaneIds.has(leaf.id) && !workingRank.has(leaf.id) && !queuedRank.has(leaf.id)
          const task = classify({
            paneId: leaf.id, tabId: tab.id, projectId: tab.domainId ?? null, kind: leaf.paneKind ?? 'shell',
            isActivePane: false, isActiveTab: false,
            isActiveProject: !!focusedDomainId && tab.domainId === focusedDomainId,
            isLead,
            needsYou: signals.needsYou.has(leaf.id),
            lastOutputAt: signals.graphOpen.has(leaf.id) ? now : journalLastWriteMs(leaf.id),
            lastInteractionAt: tab.lastInteractionAt ?? 0,
            archived: false,
          }, new Set(), now)
          if (livePaneIds.has(leaf.id)) { task.cls = 1; task.rank = liveRank.get(leaf.id)! }
          // After the leads (P1), in evidence order; the scheduler's PTY cap staggers them.
          else if (workingRank.has(leaf.id)) { task.cls = 3; task.rank = workingRank.get(leaf.id)! }
          // 669: right after the mid-work ones, inside the same class.
          else if (queuedRank.has(leaf.id)) { task.cls = 3; task.rank = workingPlan.live.length + queuedRank.get(leaf.id)! }
          this.restoringPanes.set(leaf.id, { tabId: tab.id, suspend })
          queued++
          // 437 r2: ASLEEP has no terminal. It stays in the restore map, listed asleep, until a reveal or a message
          // wakes it (wakeAsleep); a boot opens terminals only for the panes that start.
          if (suspend) bootSuspended++
          else scheduler.add(task, () => this.restoreQueuedLeaf(tab.id, leaf.id))
          return { ...leaf, restoring: true, spawnFailed: undefined, spawnError: undefined }
        }
        let newSessionId: string
        try {
          newSessionId = this.spawnLeafPty(tab, leaf, { eager })
        } catch (err) {
          failures++
          logger.error(
            `failed to respawn pane ${leaf.id} (${leaf.paneKind ?? 'shell'}, cwd=${leaf.cwd ?? tab.cwd})`,
            err,
          )
          // Flag the leaf so the renderer shows a "retry" error state
          // instead of a blank pane wired to a dead sessionId.
          return { ...leaf, spawnFailed: true, spawnError: accountSpawnReason(err) }
        }
        respawned++
        // Always a fresh sessionId on restore; clear any stale failure flag.
        return { ...leaf, ...this.respawnIdentity(leaf, newSessionId) }
      })
      if (nextTree === tab.tree) continue
      const next: TabRow = { ...tab, tree: nextTree }
      this.cache.set(next.id, next)
      this.persist(next)
      for (const leaf of leaves(nextTree)) {
        if (isAgentKind(leaf.paneKind) && !leaf.archived) {
          this.scheduleAgentSessionDetection(next.id, leaf, tab.cwd)
        }
      }
    }
    logger.info(
      `restored ${respawned} pane PTYs across ${this.cache.size} tabs (focused tab first; ${queued} queued behind the startup scheduler${
        bootSuspended > 0 ? `, ${bootSuspended} of them restore suspended` : ''
      }; ${queued - bootSuspended} WILL START LIVE)${archivedKept > 0 ? ` (${archivedKept} archived kept, no PTY; a restart archives nothing)` : ''}${
        failures > 0 ? ` (${failures} failed)` : ''
      }`,
    )
    // The first slots start now (synchronously): their failures count here;
    // later ones surface on the pane (spawnFailed) and in the log.
    this.queuedRestoreFailures = 0
    scheduler.flush()
    return failures + this.queuedRestoreFailures
  }

  /** The scheduler's turn for one queued pane: spawn, resume (agents that
   *  restore live), rebind the leaf, and settle when the agent has painted. */
  private restoreQueuedLeaf(tabId: string, paneId: string): void {
    const scheduler = startupScheduler()
    const entry = this.restoringPanes.get(paneId)
    this.restoringPanes.delete(paneId)
    const tab = this.cache.get(tabId)
    const leaf = tab ? leaves(tab.tree).find((l) => l.id === paneId) : undefined
    if (!entry || !tab || !leaf || !leaf.restoring) { scheduler.settle(paneId); return }
    let sessionId: string
    try {
      sessionId = this.spawnLeafPty(tab, leaf)
    } catch (err) {
      logger.error(`failed to respawn queued pane ${paneId} (${leaf.paneKind ?? 'shell'}, cwd=${leaf.cwd ?? tab.cwd})`, err)
      this.queuedRestoreFailures++
      const failed: TabRow = { ...tab, tree: updateLeaf(tab.tree, paneId, { restoring: undefined, spawnFailed: true, spawnError: accountSpawnReason(err) }) }
      this.cache.set(failed.id, failed)
      this.persist(failed)
      broadcastTabChange(failed.id, 'updated')
      scheduler.settle(paneId)
      return
    }
    const agent = isAgentKind(leaf.paneKind)
    // 308: a pane the HUMAN pulled to the front (its tab clicked, its map card selected or opened) starts as a human
    // reveal: origin=human at the live-agent budget, never a background wake that waits behind everything at 60/60.
    const human = this.humanRevealedRestores.delete(paneId)
    if (agent && entry.suspend) {
      ptyManager.markSuspended(sessionId)
      if (human) ptyManager.humanReveal?.(sessionId)
    }
    // A live agent resumes NOW, from main — the scheduler paces these; the
    // renderer's boot pool sees a pane whose command already fired.
    else if (agent) ptyManager.triggerDeferredAutoCommand(sessionId, false, human ? 'human' : 'background')
    const next: TabRow = { ...tab, tree: updateLeaf(tab.tree, paneId, { ...this.respawnIdentity(leaf, sessionId), restoring: undefined }) }
    this.cache.set(next.id, next)
    this.persist(next)
    if (agent) this.scheduleAgentSessionDetection(next.id, { ...leaf, sessionId, restoring: undefined }, tab.cwd)
    broadcastTabChange(next.id, 'updated')
    if (!agent || entry.suspend) { scheduler.settle(paneId); return }
    // Settled = the agent painted (or the session is gone); the scheduler's
    // own timeout frees the slot otherwise.
    const poll = setInterval(() => {
      // 669: a launch the live-agent budget deferred has nothing to paint until a slot frees; the budget starts it, not
      // the startup queue, so its startup slot goes to the next pane at once (rule 7: queued-at-quit panes wait again).
      if (ptyManager.hasAgentPainted(sessionId) || ptyManager.getSessionRuntime?.(sessionId) === null || ptyManager.getMoveSnapshot?.(sessionId)?.state === 'queued') {
        clearInterval(poll)
        scheduler.settle(paneId)
      }
    }, 250)
    poll.unref?.()
  }

  /** 308: restore-queued panes a human asked for: restoreQueuedLeaf starts them as a human reveal. */
  private humanRevealedRestores = new Set<string>()

  /** The human is looking at this tab: its queued panes restore now (as a human reveal unless an agent activated it). */
  private focusRestoring(tabId: string, human = true): void {
    for (const [paneId, entry] of [...this.restoringPanes]) {
      if (entry.tabId !== tabId) continue
      if (entry.suspend) { this.wakeAsleep(paneId, human ? 'human' : 'background'); continue }
      if (human) this.humanRevealedRestores.add(paneId)
      startupScheduler().focus(paneId)
    }
  }

  /**
   * 437 r2: wake a pane that restored ASLEEP (no terminal): open its PTY and fire its own resume now, as the human
   * (reveal) or in the background (a message). Returns its new PTY id, or null when it is not asleep. A wake the spawn
   * refuses (a duplicate of a conversation another pane holds, an account that cannot serve it) leaves the pane
   * flagged `spawnFailed`, as any restore failure does.
   */
  wakeAsleep(paneId: string, origin: 'human' | 'background'): string | null {
    const entry = this.restoringPanes.get(paneId)
    if (!entry?.suspend) return null
    const sleeping = this.findPaneById(paneId)
    if (sleeping && externalPathIssue(sleeping.leaf.cwd ?? this.cache.get(entry.tabId)?.cwd)) return null
    entry.suspend = false
    if (origin === 'human') this.humanRevealedRestores.add(paneId)
    this.noteWoke(paneId)
    this.restoreQueuedLeaf(entry.tabId, paneId)
    const found = this.findPaneById(paneId)
    return found && !found.leaf.restoring && !found.leaf.spawnFailed ? found.leaf.sessionId : null
  }

  /**
   * 308: the human looked at this pane outside its tab — its Home map card selected or opened in the dock — which is
   * the same reveal a click on its tab is. Before this the map showed a restore-queued pane's glyph (or a budget-held
   * pane's card) and nothing reached main: the founder looked at the stuck BirdBite panes and the log has no
   * origin=human wake. A pane waiting in the restore queue starts now as a human reveal; one the live-agent budget
   * holds, or one suspended until shown, becomes a human waiter. An archived pane is not this: its wake is
   * tabs.unarchivePane.
   */
  revealPane(paneId: string): { ok: boolean; action: 'restore' | 'started' | 'queued' | 'none'; error?: string } {
    const found = this.findPaneById(paneId)
    if (!found) return { ok: false, action: 'none', error: 'pane not found' }
    if (this.restoringPanes.has(paneId)) {
      if (this.restoringPanes.get(paneId)!.suspend) { this.wakeAsleep(paneId, 'human'); return { ok: true, action: 'restore' } }
      this.humanRevealedRestores.add(paneId)
      startupScheduler().focus(paneId)
      return { ok: true, action: 'restore' }
    }
    if (found.leaf.archived || !found.leaf.sessionId || !isAgentKind(found.leaf.paneKind)) return { ok: true, action: 'none' }
    return { ok: true, action: ptyManager.humanReveal?.(found.leaf.sessionId) ?? 'none' }
  }

  /** Panes archived by a boot's restore. 437: a restart never archives, so this stays empty; kept for the
   *  reconciler's interface (pane-archive-host). */
  private restoreArchivedPaneIds = new Set<string>()

  /** Drain the set of panes archived at restore (read once by the reconciler). */
  takeRestoreArchivedPaneIds(): string[] {
    const ids = [...this.restoreArchivedPaneIds]
    this.restoreArchivedPaneIds.clear()
    return ids
  }

  /** 437 repair: every archived agent pane, with what its archive stamp says (restore-archive-repair.ts decides). */
  listArchivedForRepair(): Array<{ paneId: string; reason: ArchiveReason; at: number; rotated: boolean }> {
    const out: Array<{ paneId: string; reason: ArchiveReason; at: number; rotated: boolean }> = []
    for (const tab of this.cache.values()) for (const leaf of leaves(tab.tree)) {
      if (!leaf.archived || !isAgentKind(leaf.paneKind)) continue
      out.push({ paneId: leaf.id, reason: leaf.archived.reason, at: leaf.archived.at, rotated: !!leaf.archived.rotatedTo })
    }
    return out
  }

  /**
   * 437 repair: clear the archive stamp of these panes BEFORE restoreLeafSessions, so the restore treats them as it
   * treats every pane that was not archived at quit (live if the shortlist picks it, else asleep). Nothing is spawned
   * or started here. Only a restore's own archives (`startup`, r2) that were not rotated are touched.
   */
  clearRestoreArchives(paneIds: readonly string[]): number {
    const ids = new Set(paneIds)
    let cleared = 0
    for (const tab of [...this.cache.values()]) {
      const tree = mapLeaves(tab.tree, (leaf) => {
        if (!ids.has(leaf.id) || !leaf.archived || leaf.archived.rotatedTo || !isAgentKind(leaf.paneKind)) return leaf
        if (leaf.archived.reason !== 'startup') return leaf
        cleared++
        return { ...leaf, archived: undefined }
      })
      if (tree === tab.tree) continue
      const next: TabRow = { ...tab, tree }
      this.cache.set(next.id, next)
      this.persist(next)
    }
    return cleared
  }

  /** A lead at restore: an explicit coordinator role, or a lead by the one rule every surface uses (211: the Lead group
   *  counts, so a pane the human filed under Lead, a promoted shell included, is one). */
  /** 211: how recently the human must have used a lead for a restart to keep it out of the archive. */
  static readonly RESTORE_LEAD_RECENT_MS = 24 * 60 * 60_000

  /** The human worked with it (engagement past the seed every new tab gets, as `frequent` counts it) within a day. */
  static humanUsedLeadRecently(tab: Pick<TabRow, 'lastInteractionAt' | 'interactionCount'>, now: number): boolean {
    return (tab.interactionCount ?? 0) > TabStore.MIN_INTERACTIONS_TO_DISPLACE && now - (tab.lastInteractionAt ?? 0) <= TabStore.RESTORE_LEAD_RECENT_MS
  }

  static isRestoreLead(tab: Pick<TabRow, 'group'>, leaf: LeafNode): boolean {
    return leaf.fleetRole === 'chief' || routingLeadMembership({ group: tab.group, agentIdentity: leaf.agentIdentity, leftLeadAt: leaf.leftLeadAt }) !== null ||
      isRestoreLeadRole(leaf.agentIdentity)
  }

  /** Pick the right spawn args for a leaf based on its paneKind. */
  /** Fresh fallback starts receive an assigned conversation ID just like new
   * tabs. Persist it in the same update as the new PTY; discovery is best-effort. */
  private respawnIdentity(leaf: LeafNode, sessionId: string): Partial<LeafNode> {
    const assigned = leaf.paneKind === 'claude'
      ? ptyManager.getAssignedClaudeSessionId(sessionId) : null
    return {
      // A pane that gets a live PTY by ANY path (retry, restart, unarchive) is
      // no longer archived. 318: the ONE place a leaf's PTY id is replaced; the old id stays the pane's alias.
      ...nextSessionHistory(leaf, sessionId), spawnFailed: undefined, spawnError: undefined, archived: undefined, restoring: undefined,
      ...(assigned ? { claudeSessionId: assigned } : {}),
    }
  }

  private assertRootBinding(intent: ResumeIntent, paneId: string, sessionId: string): void {
    const candidates = this.providerRootCandidates(intent)
    const canonical = canonicalCandidate(candidates)
    if (canonical && canonical.paneId !== paneId) throw new ResumeConflict('Provider root belongs to another canonical pane; detection cannot reassign it', candidates)
    ptyManager.claimProviderRoot?.(sessionId, intent)
  }

  providerRootCandidates(intent: ResumeIntent): ResumeCandidate[] {
    const found: Array<{ tab: TabRow; leaf: LeafNode }> = []
    for (const tab of this.cache.values()) for (const leaf of leaves(tab.tree)) {
      const root = intent.provider === 'antigravity' ? leaf.antigravitySessionId : intent.provider === 'claude' ? leaf.claudeSessionId : leaf.codexSessionId
      if (leaf.paneKind === intent.provider && root?.toLowerCase() === intent.root.toLowerCase()) found.push({ tab, leaf })
    }
    // Claims remain keyed by the persistent pane, not the replaceable PTY.
    const claims = found.length > 1 ? new Set(resumeRoles().list().map(c => c.paneId)) : new Set<string>()
    return found.map(({ tab, leaf }) => ({
      tabId: tab.id, paneId: leaf.id, sessionId: leaf.sessionId,
      explicitIdentity: leaf.agentIdentity?.source === 'user', claimedRole: claims.has(leaf.id),
      occupied: ptyManager.getPid(leaf.sessionId) !== null,
    }))
  }

  /**
   * L1 D (3 Dec: a lead resumed a PTY session id as a conversation and the pane opened on "No conversation found"): an
   * explicit `resumeSessionId` that no pane holds as its conversation is checked before anything is spawned.
   *  - A current or former Workspace PTY session id (both are UUIDs; it is the first column of agents.list) is refused,
   *    naming the pane and its real conversation. It is never translated: after a clear or an account move the pane's
   *    conversation may not be the one the caller meant (Codex critique, row D).
   *  - A Claude id with no transcript in any account folder (`profileForClaudeSession`) is refused: `claude --resume`
   *    would open on "No conversation found". Codex and agy ids are checked for the PTY alias only.
   * A root a pane already holds is left to `canonicalCandidate` (resume in place), unchanged.
   */
  assertResumeIdentity(intent: ResumeIntent): void {
    if (this.providerRootCandidates(intent).length) return
    const want = intent.root.toLowerCase()
    for (const tab of this.cache.values()) for (const leaf of leaves(tab.tree)) {
      if (leaf.sessionId?.toLowerCase() !== want && !leaf.formerSessionIds?.some((id) => id.toLowerCase() === want)) continue
      const conversation = leaf.paneKind === 'claude' ? leaf.claudeSessionId : leaf.paneKind === 'codex' ? leaf.codexSessionId : leaf.paneKind === 'antigravity' ? leaf.antigravitySessionId : undefined
      const name = leaf.userTitle ?? tab.title
      throw new ResumeConflict(`resumeSessionId ${intent.root} is the Workspace session id of pane ${leaf.id} ("${name}"), not a conversation: nothing was started. Wake that pane by its paneId instead (queueInput or reveal)${conversation ? `; its conversation is ${conversation}` : '; it has no conversation yet'}.`)
    }
    if (intent.provider === 'claude' && !accountStore().profileForClaudeSession(intent.root)) {
      throw new ResumeConflict(`No Claude conversation ${intent.root} in any account folder: nothing was started. Check the id (agents.list shows each pane's conversation), or wake a Workspace pane by its paneId.`)
    }
  }

  /** Central pre-spawn check also covers reveal/queue/restore and IPC/splits.
   * The PTY manager separately reserves roots before tabs have been bound. */
  assertProviderRootSpawn(intent: ResumeIntent, ownerPaneId?: string): void {
    const candidates = this.providerRootCandidates(intent)
    const canonical = canonicalCandidate(candidates)
    if (canonical && canonical.paneId !== ownerPaneId) throw new ResumeConflict('Resume the canonical pane in place; creating another pane for this provider root is refused', candidates)
    if (canonical?.occupied) throw new ResumeConflict('Provider root already has a live or deferred PTY', candidates)
  }

  /** Synchronous transaction: no await between selection, spawn and binding.
   * Launch only after durable binding. A failed spawn/commit leaves the old
   * archived record and its user identity/role/layout untouched. */
  resumeCanonicalProvider(intent: ResumeIntent): { tab: TabRow; leaf: LeafNode; resumed: boolean } | null {
    const canonical = canonicalCandidate(this.providerRootCandidates(intent))
    if (!canonical) return null
    const tab = this.cache.get(canonical.tabId)!
    const leaf = leaves(tab.tree).find(l => l.id === canonical.paneId)!
    if (canonical.occupied) {
      ptyManager.triggerDeferredAutoCommand?.(leaf.sessionId, true)
      return { tab, leaf, resumed: false }
    }
    let sessionId: string | undefined
    let committed = false
    try {
      sessionId = this.spawnLeafPty(tab, leaf, { strictResume: true })
      const tree = updateLeaf(tab.tree, leaf.id, { ...this.respawnIdentity(leaf, sessionId), archived: undefined, restoring: undefined })
      const next = { ...tab, tree }
      // Only the tree changes: all tab metadata and role claims retain their
      // existing identity. Synchronous SQLite update precedes agent launch.
      const bound = getDb().update(terminalTabs).set({ tree: tree as never }).where(eq(terminalTabs.id, tab.id)).run()
      if (bound.changes !== 1) throw new Error('Canonical pane has no persisted row; no agent was launched')
      committed = true
      this.cache.set(tab.id, next)
      this.persist(next)
      ptyManager.triggerDeferredAutoCommand?.(sessionId, true)
      this.restoringPanes.delete(leaf.id)
      broadcastTabChange(tab.id, 'updated')
      return { tab: next, leaf: leaves(tree).find(l => l.id === leaf.id)!, resumed: true }
    } catch (err) {
      let cleanupError: unknown
      if (sessionId) {
        try { ptyManager.kill(sessionId) } catch (cleanup) { cleanupError = cleanup }
      }
      this.cache.set(tab.id, tab)
      this.persist(tab)
      if (committed) {
        try {
          const restored = getDb().update(terminalTabs).set({ tree: tab.tree as never }).where(eq(terminalTabs.id, tab.id)).run()
          if (restored.changes !== 1) throw new Error('canonical row disappeared during rollback')
        }
        catch (rollback) { throw new Error(`Resume failed; dormant record retained in memory, durable rollback pending: ${String(rollback)}; original: ${String(err)}`) }
      }
      if (cleanupError) throw new Error(`Resume failed; dormant identity restored, but PTY ${sessionId} cleanup failed and its writer reservation remains: ${String(cleanupError)}; original: ${String(err)}`)
      throw err
    }
  }

  private spawnLeafPty(tab: TabRow, leaf: LeafNode, opts?: { eager?: boolean; strictResume?: boolean; newProvider?: boolean }): string {
    const cwd = leaf.cwd ?? tab.cwd
    const driveIssue = externalPathIssue(cwd)
    if (driveIssue) throw new Error(driveIssue)
    // 717: a reclaimed worker tree is restored (unarchive) or named, never silently replaced.
    assertTreeRestored(cwd)
    // 435 S3 r3 (Quill Z., F2): restore and undo-close start no PTY in a worker tree being removed.
    assertTreeFree(cwd)
    // 201: a shell promoted to the agent running in it comes back resuming that conversation — or, when none was ever
    // resolved, as the shell it was: nobody asked this pane for a fresh agent. The promoter demotes the leaf.
    const unresolvedPromotion = leaf.promotedFrom === 'shell' && !(leaf.paneKind === 'codex' ? leaf.codexSessionId : leaf.claudeSessionId)
    const kind = unresolvedPromotion ? 'shell' : leaf.paneKind ?? 'shell'
    if (kind === 'view') throw new Error('View panes cannot spawn a PTY')
    const domainId = tab.domainId ?? undefined
    // Scrollback journal is keyed on leaf.id (the persistent paneId), so
    // a fresh PTY spawn after restart finds the same journal file.
    const journalKey = leaf.id
    // S4: the pane's pinned account, or the implicit default for panes that
    // predate accounts. A missing profile or config directory throws (the
    // callers flag spawnFailed with the reason) — never a fresh session instead.
    const accountProfileId = kind === 'claude' ? (leaf.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID) : undefined
    const target = kind === 'claude' ? accountStore().claudeSpawnTarget(accountProfileId) : null
    if (target && !target.ok) throw new AccountSpawnError(target.error)
    // A pane pinned to an account that isn't signed in must not come back as an
    // agent stuck on Claude's first-run screen (signin-fix R3): show the reason
    // on its error card; Retry works once the account is signed in. Sign-in
    // panes are shells and never reach this.
    if (target?.ok) {
      const problem = signInProblem(target.profile)
      if (problem) throw new AccountSpawnError(problem)
    }
    const projectsDir = target?.ok ? target.projectsDir : null
    if (kind === 'ssh') {
      if (!leaf.sshTarget) {
        logger.warn(`leaf ${leaf.id} has paneKind=ssh but no sshTarget; falling back to shell`)
        return ptyManager.create({ cwd, domainId, kind: 'shell', journalKey })
      }
      return ptyManager.create({
        cwd,
        domainId,
        kind: 'ssh',
        ssh: ['ssh', leaf.sshTarget],
        journalKey,
      })
    }
    let autoCommand: string | undefined
    let unrecordedCodex = false
    if (kind === 'claude') {
      // Only `--resume <id>` when the conversation is resolvable FROM THIS
      // cwd. `claude --resume` is cwd-scoped — it looks under the cwd's own
      // encoded project folder. A session started in a git worktree (isolated
      // agent) lives under the worktree's folder, so a plain existence check
      // that scans all folders would say "found" but resume from the main
      // folder still errors ("No conversation found"). ensureSessionResumable-
      // FromCwd ADOPTS such a session — copies its .jsonl into this cwd's
      // folder — so resume works and the worktree conversation is recovered.
      let resumable = false
      if (leaf.claudeSessionId) {
        try {
          resumable = ensureAccountSessionResumable(cwd, leaf.claudeSessionId, projectsDir!, accountStore().claudeProjectsRoots())
        } catch (err) {
          throw new AccountSpawnError(`Couldn't copy this conversation to account "${target?.ok ? target.profile.label : accountProfileId}". ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      if (resumable) {
        autoCommand = `claude --resume ${leaf.claudeSessionId}`
      } else {
        if (opts?.strictResume) throw new Error('Recorded Claude conversation cannot be resumed; refusing a fresh identity')
        // A pinned account whose conversation exists SOMEWHERE (another
        // account's root, or an unadoptable folder) must not silently start
        // over. Only a conversation that exists nowhere — never written, or
        // deleted — falls through to a fresh start, as it always has.
        if (leaf.claudeSessionId && target?.ok) {
          const holder = accountStore().profileForClaudeSession(leaf.claudeSessionId)
          if (holder) {
            throw new AccountSpawnError(
              holder.id === target.profile.id
                ? `This conversation can't be resumed from ${cwd} on account "${target.profile.label}".`
                : `This conversation could not be adopted from account "${holder.label}" into "${target.profile.label}" for ${cwd}. Its recorded project must match this pane.`,
            )
          }
        }
        if (leaf.claudeSessionId) {
          logger.warn(
            `claude session ${leaf.claudeSessionId} not found on disk (cwd=${cwd}); starting a fresh conversation`,
          )
        }
        // --continue could reopen another pane's conversation in this cwd.
        // Restore only an identified conversation, as we do for Codex below.
        autoCommand = 'claude'
      }
      autoCommand = withClaudeModel(autoCommand, leaf.model)
      // Theme flag is appended at trigger time (see ptyManager) so it uses the
      // CURRENT app theme, not the boot default that was in effect when this
      // restored command was built.
    } else if (kind === 'antigravity') {
      if (!FEATURES.antigravity) throw new Error('Antigravity is disabled in this build')
      if (!leaf.antigravitySessionId) throw new Error('Antigravity has no verified conversation to resume')
      autoCommand = buildAntigravityCommand({ conversationId: leaf.antigravitySessionId })
    } else if (kind === 'codex') {
      // Codex mints its own session id (no --session-id flag exists), so the
      // id on the leaf came from post-spawn detection. Resume it only when
      // its rollout file is still on disk — `codex resume <gone-id>` errors
      // out and leaves a dead prompt.
      const rollout = leaf.codexSessionId
        ? resolveCodexRolloutPath(leaf.codexRolloutPath, leaf.codexSessionId)
        : null
      if (leaf.codexSessionId && rollout) {
        autoCommand = buildCodexResumeCommand(leaf.codexSessionId)
      } else if (opts?.newProvider) {
        // 501: the human chose a DIFFERENT provider; it has no conversation to pick or resume.
        autoCommand = 'codex'
      } else if (!leaf.codexSessionId) {
        if (opts?.strictResume) throw new Error('Recorded Codex conversation cannot be resumed; refusing a fresh identity')
        // 445 (PM ruling 3): no conversation was ever recorded for this pane (its first start died before a turn, or no
        // hook ever named it): never a silent fresh `codex`. Codex's own picker, `codex resume` with no id, lists this
        // folder's conversations (its default filter; `--all` lifts it): Enter resumes one, Esc starts a new one.
        autoCommand = CODEX_PICKER_COMMAND
        unrecordedCodex = true
      } else {
        if (opts?.strictResume) throw new Error('Recorded Codex conversation cannot be resumed; refusing a fresh identity')
        // NO `codex resume --last` fallback. It used to run here when the
        // pane HAD a conversation but its rollout was gone — except that is
        // exactly the case where --last CANNOT resume the intended
        // conversation (the file no longer exists). At best it resumes an
        // unrelated session in the same cwd; `--last` is not documented as
        // cwd-scoped, so at worst it resumes ANOTHER PROJECT's session. That
        // is the same class of cross-project bug that put a LogRaven chat in
        // a BirdBite tab and a BirdBite agent in a MathProof tab. A fresh
        // `codex` loses nothing real and cannot cross projects.
        if (leaf.codexSessionId) {
          logger.warn(
            `codex session ${leaf.codexSessionId} rollout not found; starting a fresh codex (no --last cross-resume)`,
          )
        }
        autoCommand = 'codex'
      }
    }
    // A sign-in pane comes back as what it was: interactive `claude` in that
    // account's config dir, so an unfinished sign-in survives a restart.
    const signIn = kind === 'shell' && leaf.signInFor && accountStore().get(leaf.signInFor) ? leaf.signInFor : undefined
    if (signIn) autoCommand = 'claude'
    const created = ptyManager.create({
      cwd,
      domainId,
      kind,
      autoCommand,
      accountProfileId: accountProfileId ?? signIn,
      // Background agent hosts skip login-shell init (captured env instead) —
      // the boot storm was 45 concurrent `zsh -l -i`. The EAGER (focused)
      // pane keeps the full login shell: it's the one whose shell the human
      // actually meets after /exit.
      fastShell: !opts?.eager,
      // Restore path: defer the autoCommand until a TerminalPane has mounted
      // and subscribed. EAGER is the exception, used for the FOCUSED tab at
      // boot: its resume fires ~250ms after spawn — before any renderer
      // exists — because the journal (keyed below) captures the reprint and
      // the pane replays it on mount, exactly as a remount of a live session
      // already does. This is what makes the pane the human is looking at
      // boot seconds earlier instead of waiting out renderer mount + trigger.
      deferAutoCommand: !opts?.eager,
      // 665: the command built above is bare on every path, the eager one too: the launch adds the theme setting.
      autoCommandPrepared: false,
      journalKey,
      // This pane's own persisted geometry — see LeafNode.cols. Absent on a
      // pane that has never been fitted, and create() then uses 80x24.
      cols: leaf.cols,
      rows: leaf.rows,
    })
    // 445: say why the pane shows Codex's picker (after create: a spawn that throws shows its own error instead).
    if (unrecordedCodex) noticeUnrecordedCodexConversation({ tabId: tab.id, paneId: leaf.id, cwd, domainId: tab.domainId })
    // 577: a fresh Claude was moved out of home: the leaf follows. In place: every caller writes this leaf back with the new session.
    const moved = ptyManager.claudeMovedTo?.(created)
    if (moved) leaf.cwd = moved
    return created
  }

  /**
   * Surface every currently-alive Claude pane across all tabs / projects.
   * Used by the live agent-activity view: render which agents are doing
   * what, with their project, conversation, and where they're attached.
   *
   * "Alive" = leaf.paneKind === 'claude' AND its sessionId is still in
   * the PTY manager's registry (i.e., the PTY hasn't exited). Returns
   * tabs/leaves regardless of whether they're currently visible.
   */
  listActiveClaudePanes() {
    return this.listActiveAgentPanes().filter(p => p.kind === 'claude')
  }

  /** Provider-neutral discovery for agent-to-agent input. A live PTY is not
   * proof of agent readiness; typeSubmit still checks foreground ownership. */
  listActiveAgentPanes(): Array<{
    tabId: string
    paneId: string
    sessionId: string
    /** 318: the pane's former PTY ids (aliases for addressing); absent when it never respawned. */
    formerSessionIds?: string[]
    claudeSessionId: string | null
    antigravitySessionId?: string
    antigravityTranscriptPath?: string
    codexSessionId: string | null
    /** Codex panes: the rollout file recorded at detection, when known. The
     *  delivery receipt re-resolves from the id if it has gone stale. */
    codexRolloutPath?: string
    kind: 'claude' | 'codex' | 'antigravity'
    displayName: string
    agentIdentity?: LeafNode['agentIdentity']
    group: string | null
    domainId: string | null
    cwd: string
    title: string | null
    tabTitle: string
    tabColorId: string | null
    lastActivityMs: number
    /** Claude panes: the pinned account (default when it predates accounts). Null for codex. */
    accountProfileId?: string | null
    /** Claude panes: when the pane last moved to that account (absent if never). */
    accountMovedAt?: number
    /** 511: how the account was chosen at spawn (absent for panes from before 511). */
    accountPlacement?: LeafNode['accountPlacement']
    /** Queued behind the startup scheduler: listed (it is not archived) but has no PTY yet. */
    restoring?: true
    /** 298: queued, and the restore plan restores it SUSPENDED (a bare shell, its resume fires on reveal): asleep, not starting. */
    restoringAsleep?: true
    /** GAPS 10: the pane that spawned this one, when an agent did (structural creator → created trace on Home). */
    spawnedByPaneId?: string
    /** 674 r2: moved out of Lead as a helper by the regroup (`LeafNode.leftLeadAt`): routing still treats it as a coordinator. */
    leftLeadAt?: number
    /** Fleet membership (attention routing walks it to the chief). */
    fleetId?: string
    fleetRole?: 'chief' | 'worker'
  }> {
    const out: Array<ReturnType<typeof this.listActiveAgentPanes>[number]> = []
    // Map of live session id → last PTY output time, for most-recently-active
    // ordering in the agents pill. Anything not in here has died.
    const lastOutputBySession = new Map(
      ptyManager.listSessions().map((s) => [s.id, s.lastOutputAt]),
    )
    for (const tab of this.cache.values()) {
      for (const leaf of leaves(tab.tree)) {
        if (!isAgentLeaf(leaf)) continue
        if (!lastOutputBySession.has(leaf.sessionId) && !leaf.restoring) continue
        out.push(this.activeAgentRow(tab, leaf, lastOutputBySession))
      }
    }
    return out
  }

  /** Every ARCHIVED agent pane: same identity fields as listActiveAgentPanes,
   *  plus when and why it was archived. `sessionId` is its last (dead) PTY id,
   *  which still resolves the pane and wakes it on queued input. */
  listArchivedAgentPanes(): Array<ReturnType<typeof this.listActiveAgentPanes>[number] & {
    archived: true
    archivedAt: number
    archiveReason: ArchiveReason
    restoreReview?: ArchiveRestoreReview
    /** 319: when it moved to the Archived tier; absent while it is only asleep. */
    archivedTierAt?: number
    /** Rotated to a successor (its input goes there): finished work, never tiered. */
    rotated?: boolean
  }> {
    const out: Array<ReturnType<typeof this.listArchivedAgentPanes>[number]> = []
    for (const tab of this.cache.values()) {
      const all = leaves(tab.tree)
      for (const leaf of all) {
        if (!isAgentLeaf(leaf) || !leaf.archived) continue
        out.push(this.archivedAgentRow(tab, leaf, leaf.archived, all.length))
      }
    }
    return out
  }

  /** One row of listActiveAgentPanes. P2 (358): shared with findAgentPaneRow, so a single-pane lookup builds exactly
   *  the row the list would hold. `lastOutputBySession`: live PTY id → last output time (absent = dead). */
  private activeAgentRow(tab: TabRow, leaf: AgentLeaf, lastOutputBySession: ReadonlyMap<string, number>): ReturnType<typeof this.listActiveAgentPanes>[number] {
    return {
      ...(leaf.restoring ? { restoring: true as const } : {}),
      ...(leaf.restoring && this.restoringPanes.get(leaf.id)?.suspend ? { restoringAsleep: true as const } : {}),
      tabId: tab.id,
      paneId: leaf.id,
      sessionId: leaf.sessionId,
      ...(leaf.formerSessionIds?.length ? { formerSessionIds: leaf.formerSessionIds } : {}),
      claudeSessionId: leaf.claudeSessionId ?? null,
      antigravitySessionId: leaf.antigravitySessionId,
      antigravityTranscriptPath: leaf.antigravityTranscriptPath,
      codexSessionId: leaf.codexSessionId ?? null,
      ...(leaf.codexRolloutPath ? { codexRolloutPath: leaf.codexRolloutPath } : {}),
      kind: leaf.paneKind,
      displayName: leaf.userTitle ?? (tab.userRenamed && leaves(tab.tree).length === 1 ? tab.title : undefined)
        ?? leaf.agentIdentity?.name ?? leaf.title ?? tab.title,
      agentIdentity: leaf.agentIdentity,
      ...(leaf.spawnedByPaneId ? { spawnedByPaneId: leaf.spawnedByPaneId } : {}),
      ...(leaf.leftLeadAt ? { leftLeadAt: leaf.leftLeadAt } : {}),
      ...(leaf.fleetId ? { fleetId: leaf.fleetId, fleetRole: leaf.fleetRole === 'chief' ? 'chief' as const : 'worker' as const } : {}),
      group: tab.group ?? null,
      domainId: tab.domainId,
      cwd: leaf.cwd ?? tab.cwd,
      // A single-agent tab's explicit human name is its identity in Home
      // and agent discovery too. Split panes retain their individual names.
      title: leaf.userTitle ?? (tab.userRenamed && leaves(tab.tree).length === 1 ? tab.title : leaf.title) ?? null,
      tabTitle: tab.title,
      tabColorId: tab.colorId ?? null,
      lastActivityMs: lastOutputBySession.get(leaf.sessionId) ?? 0,
      accountProfileId: leaf.paneKind === 'claude' ? leaf.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID : null,
      ...(leaf.accountMovedAt ? { accountMovedAt: leaf.accountMovedAt } : {}),
      ...(leaf.paneKind === 'claude' && leaf.accountPlacement ? { accountPlacement: leaf.accountPlacement } : {}),
    }
  }

  /** One row of listArchivedAgentPanes (P2: shared with findAgentPaneRow). `leafCount`: leaves in the pane's tab. */
  private archivedAgentRow(tab: TabRow, leaf: AgentLeaf, archived: NonNullable<LeafNode['archived']>, leafCount: number): ReturnType<typeof this.listArchivedAgentPanes>[number] {
    return {
      tabId: tab.id,
      paneId: leaf.id,
      sessionId: leaf.sessionId,
      ...(leaf.formerSessionIds?.length ? { formerSessionIds: leaf.formerSessionIds } : {}),
      claudeSessionId: leaf.claudeSessionId ?? null,
      antigravitySessionId: leaf.antigravitySessionId,
      antigravityTranscriptPath: leaf.antigravityTranscriptPath,
      codexSessionId: leaf.codexSessionId ?? null,
      kind: leaf.paneKind,
      displayName: leaf.userTitle ?? (tab.userRenamed && leafCount === 1 ? tab.title : undefined)
        ?? leaf.agentIdentity?.name ?? leaf.title ?? tab.title,
      agentIdentity: leaf.agentIdentity,
      ...(leaf.spawnedByPaneId ? { spawnedByPaneId: leaf.spawnedByPaneId } : {}),
      ...(leaf.leftLeadAt ? { leftLeadAt: leaf.leftLeadAt } : {}),
      ...(leaf.fleetId ? { fleetId: leaf.fleetId, fleetRole: leaf.fleetRole === 'chief' ? 'chief' as const : 'worker' as const } : {}),
      group: tab.group ?? null,
      domainId: tab.domainId,
      cwd: leaf.cwd ?? tab.cwd,
      title: leaf.userTitle ?? (tab.userRenamed && leafCount === 1 ? tab.title : leaf.title) ?? null,
      tabTitle: tab.title,
      tabColorId: tab.colorId ?? null,
      lastActivityMs: archived.at,
      // 652b: an asleep pane keeps its account. Without these, every asleep pane read as the default account (agents
      // API, Home, the 340 soak R: a pane moved to MAX2 while asleep was reported on Default though pinned to MAX2).
      accountProfileId: leaf.paneKind === 'claude' ? leaf.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID : null,
      ...(leaf.accountMovedAt ? { accountMovedAt: leaf.accountMovedAt } : {}),
      ...(leaf.paneKind === 'claude' && leaf.accountPlacement ? { accountPlacement: leaf.accountPlacement } : {}),
      archived: true,
      archivedAt: archived.at,
      archiveReason: archived.reason,
      restoreReview: archived.restoreReview,
      ...(archived.archivedTierAt ? { archivedTierAt: archived.archivedTierAt } : {}),
      ...(archived.rotatedTo ? { rotated: true } : {}),
    }
  }

  /** P2 (358): the row `[...listActiveAgentPanes(), ...listArchivedAgentPanes()].find(p => p.sessionId === id ||
   *  p.paneId === id)` returns (active rows first, then archived, each in tab order), built for that pane alone. One walk
   *  over the leaves and no other rows: the auto-reply retry asked this for up to 200 pending replies every 30 s, and
   *  building both full lists per reply was ~0.6 s of every 30 s on the founder's main thread (2,478 archived panes). */
  findAgentPaneRow(id: string): ReturnType<typeof this.listActiveAgentPanes>[number] | ReturnType<typeof this.listArchivedAgentPanes>[number] | undefined {
    let lastOutputBySession: Map<string, number> | undefined
    let archivedHit: { tab: TabRow; leaf: AgentLeaf; archived: NonNullable<LeafNode['archived']>; leafCount: number } | undefined
    for (const tab of this.cache.values()) {
      const all = leaves(tab.tree)
      for (const leaf of all) {
        if (!isAgentLeaf(leaf) || (leaf.sessionId !== id && leaf.id !== id)) continue
        lastOutputBySession ??= new Map(ptyManager.listSessions().map((s) => [s.id, s.lastOutputAt]))
        if (lastOutputBySession.has(leaf.sessionId) || leaf.restoring) return this.activeAgentRow(tab, leaf, lastOutputBySession)
        if (leaf.archived && !archivedHit) archivedHit = { tab, leaf, archived: leaf.archived, leafCount: all.length }
      }
    }
    return archivedHit && this.archivedAgentRow(archivedHit.tab, archivedHit.leaf, archivedHit.archived, archivedHit.leafCount)
  }

  /** P2 (358): `listArchivedAgentPanes().some(p => paneId ? p.paneId === paneId : p.sessionId === sessionId)`, without
   *  building the rows. */
  hasArchivedAgentPane(ref: { paneId?: string; sessionId?: string }): boolean {
    for (const tab of this.cache.values()) {
      for (const leaf of leaves(tab.tree)) {
        if (!isAgentLeaf(leaf) || !leaf.archived) continue
        if (ref.paneId ? leaf.id === ref.paneId : leaf.sessionId === ref.sessionId) return true
      }
    }
    return false
  }

  /** Live shell and ssh panes — the archive GC's other population. */
  listLiveShellPanes(): Array<{ tabId: string; paneId: string; sessionId: string; kind: 'shell' | 'ssh'; title: string; domainId: string | null; group: string | null; cwd: string }> {
    const live = new Set(ptyManager.listSessions().map((s) => s.id))
    const out: ReturnType<typeof this.listLiveShellPanes> = []
    for (const tab of this.cache.values()) {
      const all = leaves(tab.tree)
      for (const leaf of all) {
        const kind = leaf.paneKind ?? 'shell'
        if ((kind !== 'shell' && kind !== 'ssh') || leaf.archived || !live.has(leaf.sessionId)) continue
        out.push({
          tabId: tab.id, paneId: leaf.id, sessionId: leaf.sessionId, kind,
          title: leaf.userTitle ?? (all.length === 1 ? tab.title : leaf.title) ?? tab.title,
          domainId: tab.domainId, group: tab.group ?? null, cwd: leaf.cwd ?? tab.cwd,
        })
      }
    }
    return out
  }

  /** Archived panes of every archivable kind, for the preview. */
  listArchivedPanes(): Array<{ tabId: string; paneId: string; kind: 'claude' | 'codex' | 'shell'; title: string; domainId: string | null; group: string | null; archivedAt: number; reason: ArchiveReason; restoreReview?: ArchiveRestoreReview }> {
    const out: ReturnType<typeof this.listArchivedPanes> = []
    for (const tab of this.cache.values()) {
      const all = leaves(tab.tree)
      for (const leaf of all) {
        if (!leaf.archived) continue
        const kind = leaf.paneKind === 'claude' || leaf.paneKind === 'codex' ? leaf.paneKind : 'shell'
        out.push({
          tabId: tab.id, paneId: leaf.id, kind,
          title: leaf.userTitle ?? leaf.agentIdentity?.name ?? (all.length === 1 ? tab.title : leaf.title) ?? tab.title,
          domainId: tab.domainId, group: tab.group ?? null, archivedAt: leaf.archived.at, reason: leaf.archived.reason, restoreReview: leaf.archived.restoreReview,
        })
      }
    }
    return out
  }

  /** Every agent pane bound to a perma-agent definition, live or archived,
   *  keyed for the supervisor: (project, definition id) → pane. */
  listPermaPanes(): Array<{ tabId: string; paneId: string; sessionId: string; domainId: string | null; permaAgentId: string; kind: 'claude' | 'codex'; archived: boolean; spawnFailed: boolean; spawnError?: string }> {
    const out: ReturnType<typeof this.listPermaPanes> = []
    for (const tab of this.cache.values()) {
      for (const leaf of leaves(tab.tree)) {
        if (!leaf.permaAgentId || (leaf.paneKind !== 'claude' && leaf.paneKind !== 'codex')) continue
        out.push({
          tabId: tab.id, paneId: leaf.id, sessionId: leaf.sessionId, domainId: tab.domainId, permaAgentId: leaf.permaAgentId,
          kind: leaf.paneKind, archived: !!leaf.archived, spawnFailed: !!leaf.spawnFailed, spawnError: leaf.spawnError,
        })
      }
    }
    return out
  }

  /** The tab on screen (the focused project's active tab) and every project's
   *  last-active tab — the archive GC's "where the human lands" keeps. */
  getLandingTabs(): { focusedTabId: string | null; projectActiveTabIds: Set<string> } {
    const focusedDomain = getSessionStateSync().lastFocusedDomainId
    return {
      focusedTabId: focusedDomain ? this.activeByDomain.get(keyFor(focusedDomain)) ?? null : null,
      projectActiveTabIds: new Set([...this.activeByDomain.values()].filter((id): id is string => !!id)),
    }
  }

  /** 653: the PTY session of the pane the human is focused on: the focused tab's active pane (null when none). */
  focusedPaneSessionId(): string | null {
    const { focusedTabId } = this.getLandingTabs()
    const tab = focusedTabId ? this.cache.get(focusedTabId) : undefined
    const leaf = tab ? leaves(tab.tree).find((l) => l.id === tab.activePaneId) : undefined
    return leaf && !leaf.archived ? leaf.sessionId ?? null : null
  }

  /** Set or clear a pane's keep-alive. Returns false when the pane is gone. */
  setLeafKeepAlive(tabId: string, paneId: string, keepAlive: LeafNode['keepAlive'] | null): boolean {
    const tab = this.cache.get(tabId)
    if (!tab) return false
    const leaf = leaves(tab.tree).find((l) => l.id === paneId)
    if (!leaf) return false
    const nextTree = updateLeaf(tab.tree, paneId, { keepAlive: keepAlive ?? undefined })
    const next: TabRow = { ...tab, tree: nextTree }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
    return true
  }

  /** 511 S2: how this pane's account was last chosen (a move rewrites it; only a 'spread' pane is rebalanced). */
  setLeafAccountPlacement(paneId: string, placement: NonNullable<LeafNode['accountPlacement']>): boolean {
    const found = this.findPaneById(paneId)
    const tab = found ? this.cache.get(found.tabId) : undefined
    if (!found || !tab) return false
    const next: TabRow = { ...tab, tree: updateLeaf(tab.tree, paneId, { accountPlacement: placement }) }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
    return true
  }

  /** Archived agent panes, total and per project (null key = no project). */
  getArchivedCounts(): { total: number; byProject: Record<string, number> } {
    const byProject: Record<string, number> = {}
    let total = 0
    for (const tab of this.cache.values()) {
      for (const leaf of leaves(tab.tree)) {
        if (!leaf.archived) continue
        total++
        const key = tab.domainId ?? GLOBAL_KEY
        byProject[key] = (byProject[key] ?? 0) + 1
      }
    }
    return { total, byProject }
  }

  /**
   * One-time pass over every alive pane (any paneKind except ssh): detect
   * a claude descendant, persist its conversation id, promote paneKind to
   * 'claude' if the leaf was still a shell. Same logic as the periodic
   * sweep, exposed as an IPC so the user can trigger an immediate scan.
   * Idempotent.
   */
  captureClaudeSessionsForActivePanes(): void {
    for (const tab of this.cache.values()) {
      for (const leaf of leaves(tab.tree)) {
        this.scheduleAgentSessionDetection(tab.id, leaf, tab.cwd)
      }
    }
  }

  /** Update a Claude leaf's persisted conversation id, and optionally
   *  promote its paneKind to 'claude' in the same write. No-op if nothing
   *  would change or the leaf isn't found. */
  setLeafClaudeSessionId(
    tabId: string,
    paneId: string,
    claudeSessionId: string,
    opts?: { promoteToClaude?: boolean },
  ): void {
    const tab = this.cache.get(tabId)
    if (!tab) return
    const leaf = leaves(tab.tree).find((l) => l.id === paneId)
    if (!leaf) return
    this.assertRootBinding({ provider: 'claude', root: claudeSessionId }, paneId, leaf.sessionId)
    const shouldPromote = !!opts?.promoteToClaude && leaf.paneKind !== 'claude'
    if (leaf.claudeSessionId === claudeSessionId && !shouldPromote) return
    const patch: Partial<LeafNode> = { claudeSessionId }
    // 201: a shell promoted here is demoted like any other when its claude exits (shell-agent-promotion).
    if (shouldPromote) { patch.paneKind = 'claude'; if ((leaf.paneKind ?? 'shell') === 'shell') Object.assign(patch, this.promotionIdentity(leaf)) }
    const nextTree = updateLeaf(tab.tree, paneId, patch)
    if (nextTree === tab.tree) return
    const next: TabRow = { ...tab, tree: nextTree }
    this.cache.set(next.id, next)
    if (patch.promotedFrom) ptyManager.setSessionKind(leaf.sessionId, 'claude')
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
    if (patch.promotedFrom) this.retitlePromotedTab(tabId, paneId, leaf)
    void this.maybeTitleClaudeFromConversation(tabId, paneId)
  }

  /** Update a Codex leaf's detected session id + rollout path. Mirrors
   *  setLeafClaudeSessionId (minus promotion — we never promote a shell to
   *  codex; cwd+time is too weak a signal to claim a session for a pane we
   *  don't know runs codex). A same-id call with a NEW rollout path still
   *  writes: `codex resume` can fork the conversation into a fresh rollout
   *  file, and the stored path is the next restart's fast existence check. */
  setLeafCodexSessionId(
    tabId: string,
    paneId: string,
    codexSessionId: string,
    codexRolloutPath?: string,
    source?: 'hook',
  ): void {
    const tab = this.cache.get(tabId)
    if (!tab) return
    const leaf = leaves(tab.tree).find((l) => l.id === paneId)
    if (!leaf) return
    // 269: a guess never replaces what the pane's own Codex reported.
    if (!source && leaf.codexSessionSource === 'hook' && leaf.codexSessionId !== codexSessionId) return
    this.assertRootBinding({ provider: 'codex', root: codexSessionId }, paneId, leaf.sessionId)
    const nextSource = source ?? (leaf.codexSessionId === codexSessionId ? leaf.codexSessionSource : undefined)
    if (
      leaf.codexSessionId === codexSessionId &&
      (codexRolloutPath === undefined || leaf.codexRolloutPath === codexRolloutPath) &&
      leaf.codexSessionSource === nextSource
    ) {
      return
    }
    const nextTree = updateLeaf(tab.tree, paneId, { codexSessionId, codexRolloutPath, codexSessionSource: nextSource })
    if (nextTree === tab.tree) return
    const next: TabRow = { ...tab, tree: nextTree }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
  }

  /** Set/clear the user-supplied label on a single leaf (pane right-click →
   *  "Rename pane…"). For single-leaf tabs we MAY propagate to the tab
   *  title — but only when the user hasn't separately given the tab its
   *  own distinct name. The check: tab.title already matches the pane's
   *  CURRENT userTitle (they're in sync) OR the tab has never been user-
   *  renamed at all. As soon as the user types a distinct title via the
   *  tab right-click, subsequent pane renames stay pane-only — so users
   *  can have "Backend" as the pane label inside a tab titled "Project Alpha". */
  setLeafUserTitle(tabId: string, paneId: string, userTitle: string | null): void {
    const tab = this.cache.get(tabId)
    if (!tab) return
    const trimmed = userTitle?.trim() || null
    const all = leaves(tab.tree)
    const leaf = all.find((l) => l.id === paneId)
    if (!leaf) return
    if ((leaf.userTitle ?? null) === trimmed) return
    const nextTree = updateLeaf(tab.tree, paneId, { userTitle: trimmed ?? undefined })
    let next: TabRow = { ...tab, tree: nextTree }
    if (all.length === 1) {
      const previousLeafTitle = leaf.userTitle ?? ''
      const tabFollowsPane = tab.title === previousLeafTitle || !tab.userRenamed
      if (tabFollowsPane) {
        // Either way the human has spoken about this tab's name, so any soft
        // agent claim under it is spent — leaving one would let it resurface
        // and suppress terminal titles once the human clears their own.
        next = trimmed
          ? { ...next, title: trimmed, userRenamed: true, titleUnconfirmed: undefined }
          : { ...next, userRenamed: false }
        next = { ...next, agentTitleBaseline: undefined, agentTitleAdopted: undefined }
      }
      // else: user has given the tab a distinct title — leave it alone.
    }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
  }

  /** Set/clear the user-supplied palette color on a single leaf. Mirrors
   *  setLeafUserTitle's single-leaf-propagation rule for consistency. */
  setLeafColor(tabId: string, paneId: string, colorId: string | null): void {
    const tab = this.cache.get(tabId)
    if (!tab) return
    const all = leaves(tab.tree)
    const leaf = all.find((l) => l.id === paneId)
    if (!leaf) return
    if ((leaf.colorId ?? null) === colorId) return
    const nextTree = updateLeaf(tab.tree, paneId, { colorId: colorId ?? undefined })
    let next: TabRow = { ...tab, tree: nextTree }
    if (all.length === 1) {
      next = { ...next, colorId: colorId ?? undefined }
    }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
  }

  /** Stamp (or clear, with fleetId=null) a pane's fleet membership. When a
   *  fleetId is given, `role` defaults to 'worker'; clearing wipes both fields.
   *  Membership rides on the leaf inside the persisted tree — see `tileFleet`. */
  setFleetMembership(
    tabId: string,
    paneId: string,
    fleetId: string | null,
    role?: 'chief' | 'worker',
  ): void {
    const tab = this.cache.get(tabId)
    if (!tab) return
    const leaf = leaves(tab.tree).find((l) => l.id === paneId)
    if (!leaf) return
    const nextFleetId = fleetId || undefined
    const nextRole = nextFleetId ? role ?? 'worker' : undefined
    if ((leaf.fleetId ?? undefined) === nextFleetId && (leaf.fleetRole ?? undefined) === nextRole) {
      return
    }
    const nextTree = updateLeaf(tab.tree, paneId, { fleetId: nextFleetId, fleetRole: nextRole })
    if (nextTree === tab.tree) return
    const next: TabRow = { ...tab, tree: nextTree }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
  }

  /** Locate a pane by its live PTY sessionId (e.g. the caller identified via
   *  the x-hormesis-source-pane header). Returns the intact leaf + its tab. */
  /** A pane by its persistent id. The PTY session id changes across restarts;
   *  the pane id does not, so recovery re-resolves live sessions through this. */
  /** The live sign-in pane already open for an account profile, if any — so a
   *  second "Sign in" click focuses it instead of spawning another. */
  findSignInPane(profileId: string): { tabId: string; paneId: string; domainId: string | null } | null {
    const live = new Set(ptyManager.listSessions().map((s) => s.id))
    for (const tab of this.cache.values()) {
      for (const leaf of leaves(tab.tree)) {
        if (leaf.signInFor === profileId && !leaf.archived && !leaf.spawnFailed && live.has(leaf.sessionId)) {
          return { tabId: tab.id, paneId: leaf.id, domainId: tab.domainId }
        }
      }
    }
    return null
  }

  /** Attribute a LIVE Claude pane to an account without restarting it: its
   *  process is already running on that account's config dir (found by
   *  auto-discovery after an import). Only panes with no explicit pin, or the
   *  implicit default, are re-attributed. Returns whether it changed. */
  attributeLeafAccount(sessionId: string, profileId: string): boolean {
    const found = this.findPaneBySessionId(sessionId)
    if (!found || found.leaf.paneKind !== 'claude') return false
    const current = found.leaf.accountProfileId
    if (current && current !== DEFAULT_CLAUDE_ACCOUNT_ID) return false
    if (current === profileId) return false
    const tab = this.cache.get(found.tabId)
    if (!tab) return false
    const next: TabRow = { ...tab, tree: updateLeaf(tab.tree, found.leaf.id, { accountProfileId: profileId }) }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
    return true
  }

  /** Re-pin a LIVE Claude pane to the account its session was OBSERVED on
   *  (account-truth): the process runs there and its transcript lives there,
   *  so the record was wrong. Unlike attributeLeafAccount this overrides an
   *  explicit pin — evidence beats intent. Returns whether it changed. */
  repinLeafAccount(sessionId: string, profileId: string): boolean {
    const found = this.findPaneBySessionId(sessionId)
    if (!found || found.leaf.paneKind !== 'claude') return false
    if ((found.leaf.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID) === profileId) return false
    const tab = this.cache.get(found.tabId)
    if (!tab) return false
    const next: TabRow = { ...tab, tree: updateLeaf(tab.tree, found.leaf.id, { accountProfileId: profileId }) }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
    return true
  }

  /** Sign-in finished (193): a sign-in pane is not an agent and has nothing
   *  left to do, so it closes. Returns how many closed. */
  closeSignInPanes(profileId: string): number {
    let closed = 0
    for (const tab of [...this.cache.values()]) {
      for (const leaf of leaves(tab.tree)) {
        if (leaf.signInFor !== profileId) continue
        this.closePane(tab.id, leaf.id)
        closed++
      }
    }
    return closed
  }

  /** Boot, BEFORE restoreLeafSessions (193): legacy agent-style sign-in panes
   *  stop being agents (see accounts/legacy-sign-in.ts). No PTY is live yet. */
  retireLegacySignInPanes(decide: (tabTitle: string, leaf: LeafNode) => LegacySignInAction | null): { closed: number; converted: number } {
    let closed = 0, converted = 0
    for (const tab of [...this.cache.values()]) {
      for (const leaf of leaves(tab.tree)) {
        const verdict = decide(tab.title, leaf)
        if (!verdict) continue
        if (verdict.action === 'close') {
          this.closePane(tab.id, leaf.id)
          closed++
          continue
        }
        const current = this.cache.get(tab.id)
        if (!current) continue
        const nextTree = updateLeaf(current.tree, leaf.id, {
          paneKind: 'shell', agentIdentity: undefined, claudeSessionId: undefined, signInFor: verdict.signInFor,
        })
        const next: TabRow = { ...current, tree: nextTree }
        this.cache.set(next.id, next)
        this.persist(next)
        converted++
      }
    }
    return { closed, converted }
  }

  /** Boot, BEFORE restoreLeafSessions (201): with the Memory UI hidden
   *  (FEATURES.memoryUi off) a Memory view restored from the saved layout has
   *  no entry point to return to, so it is closed instead of shown. The view
   *  itself stays registered; an agent may still open one. */
  retireMemoryViewPanes(): number {
    if (FEATURES.memoryUi) return 0
    let closed = 0
    for (const tab of [...this.cache.values()]) {
      for (const leaf of leaves(tab.tree)) {
        if (leaf.paneKind !== 'view' || leaf.viewKind !== 'memory') continue
        this.closePane(tab.id, leaf.id)
        closed++
      }
    }
    // Quietly: a boot cleanup is not a close the human can undo (⌘⇧T would
    // bring back the tab this pass exists to hide).
    if (closed) this.recentlyClosed = this.recentlyClosed.filter((t) => !leaves(t.tree).some((l) => l.paneKind === 'view' && l.viewKind === 'memory'))
    return closed
  }

  /** Sign-in finished: drop the steps card from that profile's sign-in panes. */
  clearSignInFor(profileId: string): void {
    return batchTabChanges(() => {
      for (const tab of this.cache.values()) {
        const hits = leaves(tab.tree).filter((l) => l.signInFor === profileId)
        if (!hits.length) continue
        let tree = tab.tree
        for (const leaf of hits) tree = updateLeaf(tree, leaf.id, { signInFor: undefined })
        const next: TabRow = { ...tab, tree }
        this.cache.set(next.id, next)
        this.persist(next)
        broadcastTabChange(next.id, 'updated')
      }
    })
  }

  /** 334b: pane id → the tab it was last found in. A HINT only: a hit is re-checked on that one tab, and a stale or
   *  missing hint falls back to the full scan, so the answer is always the scan's (pane ids are unique, 318). Without it
   *  every lookup scanned every tab, allocating a leaf array per tab, and the GC / archive snapshots (one or more lookups
   *  per pane) were O(N²): at the founder's 785 panes the once-a-minute scheduled pane cleanup stalled the main loop. */
  private paneTabHint = new Map<string, string>()

  /** Seed verified lookup hints once before a fleet sweep (including its cold first pass). */
  indexPaneLookups(): void {
    this.paneTabHint.clear()
    this.sessionTabHint.clear()
    for (const tab of this.cache.values()) for (const leaf of leaves(tab.tree)) {
      this.paneTabHint.set(leaf.id, tab.id)
      if (leaf.sessionId) this.sessionTabHint.set(leaf.sessionId, { tabId: tab.id, paneId: leaf.id })
    }
  }
  private sessionTabHint = new Map<string, { tabId: string; paneId: string }>()

  findPaneById(paneId: string): { tabId: string; leaf: LeafNode } | null {
    if (!paneId) return null
    const hinted = this.paneTabHint.get(paneId)
    if (hinted !== undefined) {
      const tab = this.cache.get(hinted)
      const leaf = tab && findLeaf(tab.tree, paneId)
      if (tab && leaf) return { tabId: tab.id, leaf }
      this.paneTabHint.delete(paneId)
    }
    // P2 (358): no hint → the pane index, not a scan of every tab. A gone pane (a finished run's node, a lane's closed
    // reviewer) never gets a hint, and each lookup of one used to scan the whole store.
    const indexed = this.paneIndex.tabOf(paneId)
    const tab = indexed === undefined ? undefined : this.cache.get(indexed)
    const leaf = tab && findLeaf(tab.tree, paneId)
    if (!tab || !leaf) return null
    // Bounded: ids of closed panes that are never asked again are dropped wholesale.
    if (this.paneTabHint.size > 4 * this.cache.size + 64) this.paneTabHint.clear()
    this.paneTabHint.set(paneId, tab.id)
    return { tabId: tab.id, leaf }
  }

  /** PROCESS ownership: the pane whose CURRENT PTY is `sessionId` (a caller's own PTY, an exit, an output). Exact on
   *  purpose — a dead PTY's late event must never act on the pane's new one. To ADDRESS a pane use findPaneByAnyId. */
  findPaneBySessionId(sessionId: string): { tabId: string; leaf: LeafNode } | null {
    if (!sessionId) return null
    const hint = this.sessionTabHint.get(sessionId)
    if (hint) {
      const tab = this.cache.get(hint.tabId)
      const leaf = tab && findLeaf(tab.tree, hint.paneId)
      if (tab && leaf?.sessionId === sessionId) return { tabId: tab.id, leaf }
      this.sessionTabHint.delete(sessionId)
    }
    for (const tab of this.cache.values()) {
      const leaf = leaves(tab.tree).find((l) => l.sessionId === sessionId)
      if (leaf) {
        if (this.sessionTabHint.size > 4 * this.cache.size + 64) this.sessionTabHint.clear()
        this.sessionTabHint.set(sessionId, { tabId: tab.id, paneId: leaf.id })
        return { tabId: tab.id, leaf }
      }
    }
    return null
  }

  /** 318 ADDRESSING: the pane named by any id it has ever had — its pane id, its current PTY id, or any former PTY id
   *  (every respawn: restore, sleep/wake, unarchive, resume, account move, restart). A current id wins over a former. */
  findPaneByAnyId(id: string): { tabId: string; leaf: LeafNode; via: 'paneId' | 'sessionId' | 'formerSessionId' } | null {
    const want = id?.trim()
    if (!want) return null
    let former: { tabId: string; leaf: LeafNode; via: 'formerSessionId' } | null = null
    for (const tab of this.cache.values()) {
      for (const leaf of leaves(tab.tree)) {
        const via = leafIdMatch(leaf, want)
        if (via === 'paneId' || via === 'sessionId') return { tabId: tab.id, leaf, via }
        if (via === 'formerSessionId' && !former) former = { tabId: tab.id, leaf, via }
      }
    }
    return former
  }

  /** 624: `findPaneByAnyId` for many ids in ONE pass over the store, keyed by the trimmed id; the same answer per id (a
   *  pane id or a current PTY id wins over a former one, the first in store order within each). The budget queue's
   *  priority resolves every open review target and founder ask with it: one full scan each, per waiter, was 461 × 3,011
   *  tabs per waiter for the founder, on every inbox read of a queued pane (main blocked 50–60 s a minute, 12 Nov). */
  resolvePanesByAnyId(ids: Iterable<string | undefined>): Map<string, LeafNode> {
    const want = new Set<string>()
    for (const id of ids) { const w = typeof id === 'string' ? id.trim() : ''; if (w) want.add(w) }
    const found = new Map<string, LeafNode>()
    if (!want.size) return found
    const former = new Map<string, LeafNode>()
    for (const tab of this.cache.values()) {
      for (const leaf of leaves(tab.tree)) {
        if (want.has(leaf.id) && !found.has(leaf.id)) found.set(leaf.id, leaf)
        if (leaf.sessionId && want.has(leaf.sessionId) && !found.has(leaf.sessionId)) found.set(leaf.sessionId, leaf)
        for (const id of leaf.formerSessionIds ?? []) if (want.has(id) && !former.has(id)) former.set(id, leaf)
      }
    }
    for (const [id, leaf] of former) if (!found.has(id)) found.set(id, leaf)
    return found
  }

  /** The fleetId a pane belongs to, or null. Scans every tab's tree. */
  findPaneFleetId(paneId: string): string | null {
    for (const tab of this.cache.values()) {
      const leaf = leaves(tab.tree).find((l) => l.id === paneId)
      if (leaf) return leaf.fleetId ?? null
    }
    return null
  }

  /** All panes carrying `fleetId`, across every tab, chief first. */
  findFleetMembers(fleetId: string): Array<{ tabId: string; leaf: LeafNode }> {
    const out: Array<{ tabId: string; leaf: LeafNode }> = []
    if (!fleetId) return out
    for (const tab of this.cache.values()) {
      for (const leaf of leaves(tab.tree)) {
        if (leaf.fleetId === fleetId) out.push({ tabId: tab.id, leaf })
      }
    }
    // Chief first so tiling always lands the main agent in the top-left cell.
    // Scored, not branched: the old comparator returned -1 for cmp(chief,chief)
    // and for any cmp(chief, x), which is asymmetric — with two chiefs in one
    // fleet the order became engine-dependent and could disagree with the
    // `find(role === 'chief')` in tileFleet.
    const chiefFirst = (m: (typeof out)[number]) => (m.leaf.fleetRole === 'chief' ? 1 : 0)
    out.sort((a, b) => chiefFirst(b) - chiefFirst(a))
    return out
  }

  /** Return a chief pane's fleetId, minting one (and stamping the pane as
   *  'chief') when it has none yet. Null if the pane doesn't exist. */
  ensureFleetForChief(chiefPaneId: string): string | null {
    for (const tab of this.cache.values()) {
      const leaf = leaves(tab.tree).find((l) => l.id === chiefPaneId)
      if (!leaf) continue
      if (leaf.fleetId) return leaf.fleetId
      const fleetId = randomUUID()
      this.setFleetMembership(tab.id, chiefPaneId, fleetId, 'chief')
      return fleetId
    }
    return null
  }

  /** Resolve the fleet fields for a pane about to be created: `asChief` mints a
   *  new fleet; `chiefPaneId` joins (and lazily creates) the chief's fleet as a
   *  worker. Returns empty when neither applies or the chief is unknown. */
  resolveFleetForNewPane(opts: { asChief?: boolean; chiefPaneId?: string }): {
    fleetId?: string
    fleetRole?: 'chief' | 'worker'
  } {
    if (opts.asChief) return { fleetId: randomUUID(), fleetRole: 'chief' }
    if (opts.chiefPaneId) {
      const fleetId = this.ensureFleetForChief(opts.chiefPaneId)
      if (fleetId) return { fleetId, fleetRole: 'worker' }
    }
    return {}
  }

  /**
   * Tile every pane in `fleetId` — the chief and its workers — into one tab as
   * a near-square grid, so the user can watch them side by side. The chief's
   * tab is the target and keeps its id; workers are MOVED in from their own
   * tabs with their live PTYs intact (no restart, scrollback/conversation
   * preserved). Any non-fleet panes sharing a source (or the target) tab are
   * left behind — the target's non-fleet panes spill into a new sibling tab so
   * the target can become a pure fleet grid. Source tabs emptied by the move
   * are dropped (PTYs kept). When the chief is bound to a conversation, a
   * read-only in-process-subagent panel is docked on the right so the tiled
   * view shows both kinds of subagent at once. Returns the tiled target tab, or
   * null if the fleet has fewer than two members or the chief's tab is gone.
   *
   * A3 (358): rows of equal height, differing by at most one pane
   * (`buildGridFromLeaves`). A tab holds only as many panes as can each show a
   * readable terminal in the grid the renderer last measured (`fleetPages`,
   * shared/fleet-tiling.ts; `lastGridArea`); the rest go on in sibling tabs
   * after it, in the same order, the panes spread evenly over the tabs.
   */
  tileFleet(fleetId: string): TabRow | null {
    return batchTabChanges(() => {
      if (!fleetId) return null
      const members = this.findFleetMembers(fleetId)
      if (members.length < 2) return null
      const chief = members.find((m) => m.leaf.fleetRole === 'chief') ?? members[0]
      const target = this.cache.get(chief.tabId)
      if (!target) return null

      // Intact leaf objects for the grid — chief first, workers after (live
      // sessionIds preserved, so each keeps its PTY when re-homed).
      // A3 r3 (Codex r2): workers in the order their tabs stand in the sidebar (the chief's tab first, then by
      // position; within a tab, its own order), the same order the page tabs are handed out in below. Members come
      // from the cache in insertion order, which a sidebar reorder does not change: tiling an unchanged fleet again
      // after the human swapped two page tabs moved each page's agents into the other tab.
      const rank = (tabId: string) => (tabId === chief.tabId ? -Infinity : this.cache.get(tabId)?.position ?? Infinity)
      const workers = members
        .filter((m) => m !== chief)
        .map((m, i) => ({ m, i }))
        .sort((x, y) => rank(x.m.tabId) - rank(y.m.tabId) || x.i - y.i)
        .map(({ m }) => m.leaf)
      const orderedLeaves: LeafNode[] = [chief.leaf, ...workers]

      // Detach every member from its source tab, accumulating per-tab removals so
      // multiple members in one tab collapse correctly. closePaneInTree keeps the
      // PTY alive (unlike closePane).
      const remainders = new Map<string, SplitNode | null>()
      for (const m of members) {
        if (!remainders.has(m.tabId)) {
          const t = this.cache.get(m.tabId)
          remainders.set(m.tabId, t ? t.tree : null)
        }
        const cur = remainders.get(m.tabId)
        remainders.set(m.tabId, cur == null ? null : closePaneInTree(cur, m.leaf.id))
      }

      // Apply source-tab shrink/removal for every tab except the target. A3 r2: a page tab an earlier tile of THIS
      // fleet made, now emptied, is kept aside to hold a page again (same id, the name a human gave it); one that
      // also holds the human's own panes keeps them and stops being a fleet page.
      const sparePages: TabRow[] = []
      for (const [tabId, remaining] of remainders) {
        if (tabId === chief.tabId) continue
        const src = this.cache.get(tabId)
        if (!src) continue
        const isPage = src.fleetPage?.fleetId === fleetId
        if (remaining === null && isPage) {
          sparePages.push(src)
        } else if (remaining === null) {
          this.removeTabPreservingPtys(tabId)
        } else {
          const remIds = leaves(remaining).map((l) => l.id)
          const active = remIds.includes(src.activePaneId) ? src.activePaneId : remIds[0]
          const shrunk: TabRow = { ...src, tree: remaining, activePaneId: active, ...(isPage ? { fleetPage: undefined } : {}) }
          this.cache.set(shrunk.id, shrunk)
          this.persist(shrunk)
          broadcastTabChange(shrunk.id, 'updated')
        }
      }

      // A3 r2 (Codex #2): the subagents panel an earlier tile docked beside this fleet is not one of the human's
      // panes: take it out of the target's leftovers and dock it again below (same pane), never spill it and add a
      // second. Earlier panels carry no fleetId: they are known by the chief's conversation.
      const chiefConversation = chief.leaf.claudeSessionId
      let targetRemainder = remainders.get(chief.tabId) ?? null
      let oldPanel: LeafNode | undefined
      for (const l of targetRemainder ? leaves(targetRemainder) : []) {
        const vs = (l.viewState ?? {}) as { fleetId?: string; sessionId?: string }
        const generated = l.paneKind === 'view' && l.viewKind === 'subagents'
          && (vs.fleetId === fleetId || (!vs.fleetId && !!chiefConversation && vs.sessionId === chiefConversation))
        if (!generated || !targetRemainder) continue
        oldPanel ??= l
        targetRemainder = closePaneInTree(targetRemainder, l.id)
      }

      // Non-fleet panes left in the TARGET tab spill into a new sibling tab so the
      // target becomes a pure fleet grid — their PTYs are preserved.
      if (targetRemainder !== null) {
        const key = keyFor(target.domainId)
        const spillTab: TabRow = {
          id: randomUUID(),
          domainId: target.domainId,
          title: target.title,
          cwd: target.cwd,
          tree: targetRemainder,
          activePaneId: leaves(targetRemainder)[0]?.id,
          position: (this.byDomain.get(key) ?? []).length,
          colorId: target.colorId,
          userRenamed: false,
          region: target.region,
        }
        this.cache.set(spillTab.id, spillTab)
        const list = this.byDomain.get(key) ?? []
        list.push(spillTab.id)
        this.byDomain.set(key, list)
        this.persist(spillTab)
        broadcastTabChange(spillTab.id, 'added')
      }

      // A3: how many panes each tab holds readably (the first tab's grid is narrower when the subagents panel
      // docks beside it). One page when the renderer has not measured the grid yet.
      const pages = fleetPages(orderedLeaves.length, lastGridArea(), chiefConversation ? 1 - SUBAGENTS_PANEL_SHARE : 1)
      const pageLeaves: LeafNode[][] = []
      for (let at = 0, p = 0; p < pages.length; at += pages[p], p++) pageLeaves.push(orderedLeaves.slice(at, at + pages[p]))

      // Install the fleet grid in the target tab. Direct set — NOT replaceTabTree
      // — because every PTY in the old target tree is still alive (chief+workers
      // moved into the grid, non-members spilled above); replaceTabTree would
      // wrongly kill the spilled sessions.
      const grid = buildGridFromLeaves(pageLeaves[0], () => randomUUID())

      // Dock a read-only in-process-subagent panel beside the terminals so the
      // tiled fleet shows BOTH kinds of subagent at once: the chief's spawned
      // worker terminals (the grid) AND the Agent/Task-tool subagents it spawned
      // inside itself (the panel). Only when the chief is bound to a conversation.
      let finalTree: SplitNode = grid
      if (chiefConversation) {
        const viewState = { sessionId: chiefConversation, cwd: chief.leaf.cwd ?? target.cwd, fleetId }
        const viewPaneId = randomUUID()
        const viewLeaf: LeafNode = oldPanel
          ? { ...oldPanel, viewState }
          : makeLeaf(viewPaneId, viewPaneId, { paneKind: 'view', viewKind: 'subagents', viewState })
        finalTree = {
          id: randomUUID(),
          kind: 'branch',
          direction: 'right',
          splitRatio: 1 - SUBAGENTS_PANEL_SHARE,
          a: grid,
          b: viewLeaf,
        }
      }
      const next: TabRow = { ...target, tree: finalTree, activePaneId: chief.leaf.id, fleetPage: undefined }
      this.cache.set(next.id, next)
      this.persist(next)
      broadcastTabChange(next.id, 'updated')

      // A3: the panes past the first tab's readable size go on in sibling tabs of the same project, in order, with
      // their live PTYs (the same direct set as above: nothing is killed or respawned).
      const tabOf = new Map<string, TabRow>(pageLeaves[0].map((l) => [l.id, next]))
      const key = keyFor(target.domainId)
      sparePages.sort((a, b) => a.position - b.position)
      for (let p = 1; p < pageLeaves.length; p++) {
        const tree = buildGridFromLeaves(pageLeaves[p], () => randomUUID())
        const title = `${target.title} · ${p + 1}/${pageLeaves.length}`
        // A3 r2 (Codex #1): an earlier page tab of this fleet holds this page again: same id and position, and the
        // name a human gave it (an automatic "· 2/3" title follows the new page count).
        const spare = sparePages.shift()
        if (spare) {
          const reused: TabRow = { ...spare, tree, activePaneId: pageLeaves[p][0].id, title: spare.userRenamed ? spare.title : title, fleetPage: { fleetId } }
          this.cache.set(reused.id, reused)
          this.persist(reused)
          broadcastTabChange(reused.id, 'updated')
          for (const l of pageLeaves[p]) tabOf.set(l.id, reused)
          continue
        }
        const page: TabRow = {
          id: randomUUID(),
          domainId: target.domainId,
          title,
          cwd: target.cwd,
          tree,
          activePaneId: pageLeaves[p][0].id,
          position: (this.byDomain.get(key) ?? []).length,
          colorId: target.colorId,
          userRenamed: false,
          region: target.region,
          fleetPage: { fleetId },
        }
        this.cache.set(page.id, page)
        const list = this.byDomain.get(key) ?? []
        list.push(page.id)
        this.byDomain.set(key, list)
        this.persist(page)
        broadcastTabChange(page.id, 'added')
        for (const l of pageLeaves[p]) tabOf.set(l.id, page)
      }
      // Page tabs this tile no longer needs (the fleet shrank, or the window grew) are empty: drop them.
      for (const spare of sparePages) this.removeTabPreservingPtys(spare.id)

      // Re-probe conversation ids for moved agent leaves (mirrors mergeTabIntoPane).
      for (const leaf of orderedLeaves) {
        if (isAgentKind(leaf.paneKind)) {
          const home = tabOf.get(leaf.id) ?? next
          this.scheduleAgentSessionDetection(home.id, leaf, home.cwd)
        }
      }
      return next
    })
  }

  /**
   * Re-spawn a single leaf's PTY after a failed boot-time restore. Drives the
   * in-pane "retry" button. Re-runs the same spawn the restore path uses;
   * on success the leaf gets a live sessionId and the failure flag clears,
   * on failure the flag stays set so the button remains.
   */
  respawnLeaf(tabId: string, paneId: string): void {
    const tab = this.cache.get(tabId)
    if (!tab) return
    const leaf = leaves(tab.tree).find((l) => l.id === paneId)
    if (!leaf) return
    if (leaf.paneKind === 'view') return  // no PTY to respawn
    const restoreInbox = ptyManager.holdInboxForReplacement?.(leaf.sessionId, true)
    let patch: Partial<LeafNode>
    try {
      const sessionId = this.spawnLeafPty(tab, leaf)
      this.restoringPanes.delete(paneId)
      patch = this.respawnIdentity(leaf, sessionId)
    } catch (err) {
      logger.error(`manual respawn of pane ${paneId} failed`, err)
      patch = { spawnFailed: true, spawnError: accountSpawnReason(err) }
    }
    const nextTree = updateLeaf(tab.tree, paneId, patch)
    const next: TabRow = { ...tab, tree: nextTree }
    this.cache.set(next.id, next)
    this.persist(next)
    restoreInbox?.(patch.sessionId ?? leaf.sessionId)
    if (!patch.spawnFailed && isAgentKind(leaf.paneKind)) {
      this.scheduleAgentSessionDetection(next.id, { ...leaf, sessionId: patch.sessionId! }, tab.cwd)
    }
    broadcastTabChange(next.id, 'updated')
  }

  /**
   * Account move (S4, `accounts/switch.ts`): pin the leaf to `profileId` and,
   * for a pane that had a live agent, spawn its replacement PTY on that account
   * and fire the `claude --resume` now (the pane may not be on screen). The
   * caller has already released the old PTY and copied the conversation. A
   * dormant pane (archived/failed) is only re-pinned; it resumes on the new
   * account when woken. Same pane id, same place, same graph node.
   */
  relaunchOnAccount(tabId: string, paneId: string, profileId: string, opts: { dormant: boolean; suspended?: boolean; model?: string; human?: boolean }): { ok: true; sessionId?: string } | { ok: false; error: string; busy?: true } {
    const tab = this.cache.get(tabId)
    const leaf = tab ? leaves(tab.tree).find((l) => l.id === paneId) : undefined
    if (!tab || !leaf) return { ok: false, error: 'pane not found' }
    if (leaf.paneKind !== 'claude') return { ok: false, error: 'only Claude panes can move account' }
    const pinned: LeafNode = { ...leaf, accountProfileId: profileId, ...(opts.model ? { model: opts.model } : {}) }
    const movedAt = Date.now()
    let patch: Partial<LeafNode> = { accountProfileId: profileId, accountMovedAt: movedAt, model: pinned.model }
    let error: string | null = null
    // 331 (571 × 578): what waits in a suspended pane's inbox (a brief parked for an account-walled launch, a message
    // retained by an earlier failed replacement) goes to the successor exactly once, as respawn and restart carry it.
    // A delivery in flight cannot be carried: the move is refused before anything is released.
    let restoreInbox: ((target: string | null) => void) | null = null
    if (opts.suspended) {
      restoreInbox = ptyManager.holdInboxForReplacement?.(leaf.sessionId) ?? null
      if (!restoreInbox) return { ok: false, busy: true, error: 'a message to this pane is being delivered right now; nothing was released' }
    }
    if (!opts.dormant || opts.suspended) {
      try {
        // A suspended PTY contains only a shell plus its old deferred command.
        // Replace that binding, but leave the agent asleep until a later wake.
        if (opts.suspended) ptyManager.release(leaf.sessionId)
        const sessionId = this.spawnLeafPty(tab, pinned, opts.model ? { strictResume: true } : undefined)
        if (opts.suspended) ptyManager.markSuspended(sessionId)
        patch = { ...this.respawnIdentity(pinned, sessionId), model: pinned.model, accountProfileId: profileId, accountMovedAt: movedAt }
      } catch (err) {
        error = err instanceof Error ? err.message : String(err)
        logger.error(`relaunchOnAccount: pane ${paneId} could not spawn on ${profileId}`, err)
        patch = { accountProfileId: profileId, model: pinned.model, accountMovedAt: movedAt, spawnFailed: true, spawnError: accountSpawnReason(err) }
      }
    }
    const next: TabRow = { ...tab, tree: updateLeaf(tab.tree, paneId, patch) }
    this.cache.set(next.id, next)
    this.persist(next)
    // A failed spawn keeps them on the old session id, retained for the pane's Retry (respawnLeaf carries them then).
    restoreInbox?.(patch.sessionId ?? leaf.sessionId)
    broadcastTabChange(next.id, 'updated')
    if (error) return { ok: false, error }
    // 724b: a moved agent gets the wake grace; a move the human asked for waits for its slot at the human tier, not
    // behind every spawn.
    if (patch.sessionId && !opts.suspended) {
      this.noteWoke(paneId)
      if (opts.human) ptyManager.triggerDeferredAutoCommand?.(patch.sessionId, false, 'human')
      else ptyManager.triggerDeferredAutoCommand?.(patch.sessionId)
    }
    return { ok: true, sessionId: patch.sessionId }
  }

  /** Human-requested limit recovery. The caller has checked idle/draft/subagents and released the old PTY. */
  reopenLimitWithProvider(tabId: string, paneId: string, kind: 'claude' | 'codex'): { ok: true; sessionId: string } | { ok: false; error: string } {
    const tab = this.cache.get(tabId)
    const leaf = tab ? leaves(tab.tree).find(l => l.id === paneId) : undefined
    if (!tab || !leaf || !isAgentKind(leaf.paneKind)) return { ok: false, error: 'Agent pane no longer exists' }
    const oldConversationId = leaf.paneKind === 'claude' ? leaf.claudeSessionId : leaf.codexSessionId
    const previousConversation: LeafNode['previousConversation'] = oldConversationId
      ? { provider: leaf.paneKind === 'claude' ? 'claude' : 'codex', sessionId: oldConversationId, accountProfileId: leaf.accountProfileId, rolloutPath: leaf.codexRolloutPath }
      : leaf.previousConversation
    const pinned: LeafNode = { ...leaf, previousConversation, paneKind: kind, promotedFrom: undefined, model: kind === 'claude' ? 'opus' : undefined, claudeSessionId: undefined, codexSessionId: undefined, codexRolloutPath: undefined, codexSessionSource: undefined }
    try {
      const sessionId = this.spawnLeafPty(tab, pinned, { newProvider: true })
      const next = { ...tab, tree: updateLeaf(tab.tree, paneId, { ...pinned, ...this.respawnIdentity(pinned, sessionId) }) }
      this.cache.set(tabId, next)
      this.persist(next)
      this.restoringPanes.delete(paneId)
      startupScheduler().settle(paneId)
      broadcastTabChange(tabId, 'updated')
      ptyManager.triggerDeferredAutoCommand?.(sessionId, true)
      this.scheduleAgentSessionDetection(tabId, { ...pinned, sessionId }, tab.cwd)
      return { ok: true, sessionId }
    } catch (err) {
      this.markPaneExited(tabId, paneId)
      return { ok: false, error: String(err) }
    }
  }

  /**
   * User-driven "restart this pane" — kill the running PTY (and whatever
   * agent is inside it) and spawn a fresh one with the same params. For
   * Claude panes this re-runs `claude --resume <claudeSessionId>` so the
   * conversation continues from where it left off; for shells it just
   * gives them a clean prompt. The leaf's UI identity (paneId, position
   * in the split tree) is preserved so xterm rebinds in place.
   *
   * Distinct from `respawnLeaf` which is the post-failure "retry" — that
   * path assumes there's no live PTY. Restart is the live-replacement
   * variant.
   */
  restartLeaf(tabId: string, paneId: string, opts?: { freshIfNoConversation?: boolean }): void {
    const tab = this.cache.get(tabId)
    if (!tab) return
    const leaf = leaves(tab.tree).find((l) => l.id === paneId)
    if (!leaf) return
    if (leaf.paneKind === 'view') return  // no PTY to kill; views remount themselves
    const restoreInbox = ptyManager.holdInboxForReplacement?.(leaf.sessionId, true)
    // Kill the old PTY first so the new spawn doesn't race against any
    // last-gasp output from the dying one corrupting the journal.
    try {
      ptyManager.kill(leaf.sessionId)
    } catch (err) {
      logger.debug(`restartLeaf: kill of ${leaf.sessionId} failed (likely already gone): ${err}`)
    }
    let patch: Partial<LeafNode>
    try {
      // 571: asked for by name (Health's Restart): a Codex pane with no recorded conversation starts fresh, not on the picker.
      const sessionId = this.spawnLeafPty(tab, leaf, opts?.freshIfNoConversation ? { newProvider: true } : undefined)
      this.noteWoke(paneId) // 724: a restarted pane is not slept again at once
      patch = this.respawnIdentity(leaf, sessionId)
    } catch (err) {
      logger.error(`restartLeaf: respawn of pane ${paneId} failed`, err)
      patch = { spawnFailed: true, spawnError: accountSpawnReason(err) }
    }
    const nextTree = updateLeaf(tab.tree, paneId, patch)
    const next: TabRow = { ...tab, tree: nextTree }
    this.cache.set(next.id, next)
    this.persist(next)
    restoreInbox?.(patch.sessionId ?? leaf.sessionId)
    if (!patch.spawnFailed && isAgentKind(leaf.paneKind)) {
      this.scheduleAgentSessionDetection(next.id, { ...leaf, sessionId: patch.sessionId! }, tab.cwd)
    }
    broadcastTabChange(next.id, 'updated')
  }

  /**
   * SUSPEND a pane to its journal — the live-agent budget's (and agent GC's)
   * mechanism. Since founder.139 suspension IS archiving: the agent process is
   * killed and the PTY released, instead of respawning a bare shell that held
   * a PTY for nothing but a deferred resume. The journal keeps the scrollback;
   * reveal or queued input resumes the same conversation.
   */
  suspendLeafToJournal(sessionId: string): boolean {
    const found = this.findPaneBySessionId(sessionId)
    if (!found || found.leaf.archived) return false
    return this.archiveLeaf(found.tabId, found.leaf.id, 'suspend').ok
  }

  /**
   * ARCHIVE an agent pane: kill its process and release its PTY, keeping the
   * pane — tab, place in the layout, title, group, cwd, kind and conversation
   * id. The leaf keeps its last session id (dead) so callers holding it still
   * resolve the pane. The exit is NOT broadcast: the renderer would collapse
   * a pane whose PTY exited.
   *
   * Callers decide WHETHER (pane-archive-host applies the agent-gc exclusions);
   * this only refuses what can never be archived safely: non-agent panes and
   * panes whose conversation could not be resumed.
   */
  setArchivedRestoreReview(paneId: string, review: ArchiveRestoreReview): boolean {
    const found = this.findPaneById(paneId)
    const tab = found ? this.cache.get(found.tabId) : undefined
    if (!found?.leaf.archived || !tab) return false
    const next: TabRow = { ...tab, tree: updateLeaf(tab.tree, paneId, {
      archived: { ...found.leaf.archived, restoreReview: review },
    }) }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
    return true
  }

  /** 319: move an ASLEEP agent pane to the Archived tier (`at`), or back out of it (`null`). Only the stamp changes: the
   *  pane, its layout and its conversation stay, and any wake clears the stamp with the archive. Callers decide WHETHER
   *  (pane-archive-host `runArchiveTierPass` re-checks every hard keep first). False when the pane is not asleep. */
  setArchiveTier(paneId: string, at: number | null): boolean {
    const found = this.findPaneById(paneId)
    const tab = found ? this.cache.get(found.tabId) : undefined
    if (!found?.leaf.archived || !tab || !isAgentKind(found.leaf.paneKind)) return false
    const { archivedTierAt: _was, ...rest } = found.leaf.archived
    const next: TabRow = { ...tab, tree: updateLeaf(tab.tree, paneId, { archived: at == null ? rest : { ...rest, archivedTierAt: at } }) }
    this.cache.set(next.id, next)
    this.persist(next)
    // 514: the stamp goes out on the tiers channel; no renderer refetches the row (shared/tab-tiers).
    broadcastTierChange(next.id)
    return true
  }

  archiveLeaf(tabId: string, paneId: string, reason: ArchiveReason, keepUndelivered = false, opts: { inboxHeld?: boolean; memoryCritical?: boolean; failedStart?: boolean } = {}): { ok: boolean; error?: string; already?: boolean; history?: string } {
    const tab = this.cache.get(tabId)
    if (!tab) return { ok: false, error: 'tab not found' }
    const leaf = leaves(tab.tree).find((l) => l.id === paneId)
    if (!leaf) return { ok: false, error: 'pane not found' }
    const kind = leaf.paneKind ?? 'shell'
    if (kind !== 'shell' && !isAgentKind(kind)) return { ok: false, error: `${kind} panes cannot be archived` }
    if (leaf.archived) return { ok: true, already: true }
    // 437 r2: asleep with no terminal has nothing to free: only the human archives it.
    const asleep = !!leaf.restoring && !!this.restoringPanes.get(paneId)?.suspend
    if (asleep && reason !== 'manual') return { ok: false, error: 'asleep with no terminal: nothing to free; only the human archives it' }
    // Recheck at the mutation, after the archive host's asynchronous gather.
    // An explicit human archive is separate from all automatic policy paths.
    // 653: the archiver's `memory` rules (critical memory) may sleep a pane on screen: allowed only while memory is
    // still critical NOW (read live here), so a sleep decided in the window and acted after it is refused.
    const screenYields = opts.memoryCritical === true && reason === 'suspend' && memoryCriticalNow() !== null
    if (reason !== 'manual' && !screenYields && (this.getLandingTabs().focusedTabId === tabId || ptyManager.getSessionRuntime?.(leaf.sessionId)?.visible)) {
      return { ok: false, error: 'focused tab is protected from automatic suspension' }
    }
    // 327: releasing the terminal drops its inbox. Only the human's own archive may cost a waiting message (its sender is
    // told); every automatic suspension waits until the agent has its messages.
    // 640 r2: `inboxHeld`: the caller holds this inbox for the pane's next session (`parkStoppedAgent`), so nothing is lost.
    const pending = reason !== 'manual' && !opts.inboxHeld ? ptyManager.inboxPending?.(leaf.sessionId) ?? 0 : 0
    if (pending > 0 && !keepUndelivered) return { ok: false, error: `${pending} message${pending === 1 ? '' : 's'} not yet delivered to it; suspending would lose ${pending === 1 ? 'it' : 'them'}` }
    // Never trade a conversation for a terminal: only resumable agents archive.
    // An idle shell has nothing to resume: it comes back as a fresh shell in
    // its cwd, its scrollback still in the journal.
    // 711: a Codex start that never ran a turn records no conversation: nothing to trade. It wakes as a fresh Codex.
    const blankStart = opts.failedStart === true && kind === 'codex' && !leaf.codexSessionId && !leaf.codexRolloutPath
    if (isAgentKind(kind) && !blankStart && !this.leafResumable(leaf, leaf.cwd ?? tab.cwd)) {
      return { ok: false, error: 'no resumable conversation; archiving would lose it' }
    }
    let history: string | undefined
    if (keepUndelivered) {
      if (reason !== 'api') return { ok: false, error: 'keeping undelivered history requires an explicit API archive' }
      const messages = ptyManager.inboxArchiveHistory(leaf.sessionId)
      if (!messages) return { ok: false, error: 'a message is being handed over; retry after delivery settles' }
      try { if (messages.length) history = preserveArchiveInbox(paneId, messages) }
      catch (err) { return { ok: false, error: `undelivered history could not be saved: ${String(err)}` } }
    }
    // 335 r2: read its genuine work clock BEFORE the PTY goes (the runtime dies with it); the archive stamp is not work.
    const worked = Math.max(leaf.lastWorkAt ?? 0, genuineWorkAt(ptyManager.getSessionRuntime?.(leaf.sessionId)))
    try {
      if (ptyManager.release) ptyManager.release(leaf.sessionId)
      else ptyManager.kill(leaf.sessionId)
    } catch (err) {
      logger.debug(`archive: release of ${leaf.sessionId} failed (likely already gone): ${err}`)
    }
    if (asleep) this.restoringPanes.delete(paneId)
    const nextTree = updateLeaf(tab.tree, paneId, {
      archived: { at: Date.now(), reason, ...(blankStart ? { failedStart: true } : {}) },
      ...(asleep ? { restoring: undefined } : {}),
      spawnFailed: undefined,
      ...(worked > 0 ? { lastWorkAt: worked } : {}),
    })
    const next: TabRow = { ...tab, tree: nextTree }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
    logger.info(`[archive] pane ${paneId} archived (${reason}); PTY released`)
    try { this.scratchGcTrigger?.('pane-archived') } catch { /* advisory */ }
    this.notePaneGone('pane-archived')
    return { ok: true, ...(history ? { history } : {}) }
  }

  /**
   * UNARCHIVE: spawn a fresh PTY for an archived pane through the ordinary
   * restore spawn — a fast shell holding a DEFERRED `claude --resume <id>` /
   * `codex resume <id>`. With `fire`, main types the resume now (queued input,
   * API); without it the renderer's mount trigger fires it, behind the spawn
   * curtain, as a fresh spawn (no journal replay — the agent reprints its own
   * conversation). Throws nothing: a refused spawn (out of terminals) leaves
   * the pane archived and returns the error.
   */
  /** 645: when each pane was last woken (an unarchive, or an asleep restore started): by a message, the human, a lane or
   *  a perma schedule. The archive's wake grace reads it (`pane-archive.ts` WAKE_GRACE_MS, BUDGET_WAKE_GRACE_MS). In memory: a restart never
   *  archives (437), and entries past the grace prove nothing, so each stamp drops the stale ones. */
  private wokeAtByPane = new Map<string, number>()
  private noteWoke(paneId: string, now = Date.now()): void {
    for (const [id, at] of this.wokeAtByPane) if (now - at >= BUDGET_WAKE_GRACE_MS) this.wokeAtByPane.delete(id)
    this.wokeAtByPane.set(paneId, now)
  }
  wokeAt(paneId: string): number | undefined { return this.wokeAtByPane.get(paneId) }

  unarchiveLeaf(tabId: string, paneId: string, opts: { fire?: boolean; allowRotated?: boolean } = {}): { ok: boolean; sessionId?: string; error?: string; already?: boolean; rotatedTo?: string } {
    const tab = this.cache.get(tabId)
    if (!tab) return { ok: false, error: 'tab not found' }
    const leaf = leaves(tab.tree).find((l) => l.id === paneId)
    if (!leaf) return { ok: false, error: 'pane not found' }
    if (!leaf.archived) return { ok: true, already: true, sessionId: leaf.sessionId }
    // A rotated pane was replaced: only the human, explicitly, brings it back (191).
    if (leaf.archived.rotatedTo && !opts.allowRotated) {
      return { ok: false, error: `rotated to pane ${leaf.archived.rotatedTo.paneId}; messages to it go to its successor`, rotatedTo: leaf.archived.rotatedTo.paneId }
    }
    let sessionId: string
    try {
      // 711: a start that never ran has no conversation to pick: a fresh Codex, never the resume picker.
      sessionId = this.spawnLeafPty(tab, leaf, leaf.archived.failedStart ? { newProvider: true } : undefined)
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      logger.warn(`[archive] unarchive of pane ${paneId} refused: ${error}`)
      if (err instanceof ReclaimedTreeError && err.restore) {
        this.unarchiveAfterRestore(tabId, paneId, err, opts)
        return { ok: false, error: `restoring its reclaimed worker tree from ${err.rescue}; the pane opens when that finishes` }
      }
      // An account that cannot serve the pane will not fix itself: show why on
      // the pane instead of leaving it archived (out-of-terminals stays archived).
      const reason = accountSpawnReason(err)
      if (reason) {
        const failed: TabRow = { ...tab, tree: updateLeaf(tab.tree, paneId, { archived: undefined, spawnFailed: true, spawnError: reason }) }
        this.cache.set(failed.id, failed)
        this.persist(failed)
        broadcastTabChange(failed.id, 'updated')
      }
      return { ok: false, error }
    }
    // 451 r4 (PM ruling 2): every unarchive carries something (a human's click, an agent's explicit ask, a message or an
    // answer for it, a perma agent's scheduled run): the memory gate never holds it.
    ptyManager.exemptFromMemoryGate?.(sessionId)
    if (opts.fire) ptyManager.triggerDeferredAutoCommand?.(sessionId)
    const nextTree = updateLeaf(tab.tree, paneId, { ...this.respawnIdentity(leaf, sessionId), archived: undefined })
    const next: TabRow = { ...tab, tree: nextTree }
    this.cache.set(next.id, next)
    this.persist(next)
    if (isAgentKind(leaf.paneKind)) {
      this.scheduleAgentSessionDetection(next.id, { ...leaf, sessionId, archived: undefined }, tab.cwd)
    }
    broadcastTabChange(next.id, 'updated')
    this.noteWoke(paneId)
    logger.info(`[archive] pane ${paneId} unarchived${opts.fire ? ' (resume fired)' : ''}`)
    // 640 r2: the messages held when it was parked at red memory go to this session, ahead of anything newer.
    this.releaseParkedInbox(paneId, sessionId)
    return { ok: true, sessionId }
  }

  private restoringTrees = new Set<string>()

  /** 717: restore the reclaimed tree, then the unarchive that asked for it. A failed restore is shown on the pane. */
  private unarchiveAfterRestore(tabId: string, paneId: string, err: ReclaimedTreeError, opts: { fire?: boolean; allowRotated?: boolean }): void {
    if (this.restoringTrees.has(paneId)) return
    this.restoringTrees.add(paneId)
    void err.restore!().then((result) => {
      this.restoringTrees.delete(paneId)
      logger.info(`[archive] pane ${paneId}: ${result.reason}`)
      if (result.ok) { this.unarchiveLeaf(tabId, paneId, opts); return }
      const tab = this.cache.get(tabId)
      if (!tab || !leaves(tab.tree).some((l) => l.id === paneId && l.archived)) return
      const failed: TabRow = { ...tab, tree: updateLeaf(tab.tree, paneId, { archived: undefined, spawnFailed: true, spawnError: result.reason }) }
      this.cache.set(failed.id, failed)
      this.persist(failed)
      broadcastTabChange(failed.id, 'updated')
    }).catch((e) => { this.restoringTrees.delete(paneId); logger.warn(`[archive] pane ${paneId}: tree restore failed: ${e instanceof Error ? e.message : String(e)}`) })
  }

  /**
   * 640 r2 (review r1): an agent stopped at its limit or a sign-in prompt holds no live slot, but its process still holds
   * memory, and its waiting messages kept every automatic pass from archiving it. At red memory (host-governor) it is
   * PARKED: its inbox is held for its next session (`holdInboxForReplacement`), then it is archived (the process and its
   * helpers go). Reveal, a new message, or the restart's kept-message delivery wakes it, and the held messages go first.
   * Closing the pane settles them as undelivered (their senders are told), never silently. Hard facts keep it: on screen,
   * a draft in its composer, its own monitor or loop, a delivery in flight, no resumable conversation.
   */
  private parkedInboxes = new Map<string, (target: string | null) => void>()
  /** 648: panes this pass put to sleep while stopped at a limit or a sign-in prompt (in memory), until woken or closed. */
  private parkedStopped = new Set<string>()

  private releaseParkedInbox(paneId: string, sessionId: string | null): void {
    this.parkedStopped.delete(paneId)
    const restore = this.parkedInboxes.get(paneId)
    if (!restore) return
    this.parkedInboxes.delete(paneId)
    try { restore(sessionId) } catch (err) { logger.warn(`[park] releasing the held inbox of ${paneId} failed: ${err}`) }
  }

  /** 648: asleep because it was stopped at its limit or a sign-in prompt (`parkStoppedAgent`): a reviewer pick skips it,
   *  since a wake brings back the same stop. A restart forgets it (437 never archives; the pane wakes as any other). */
  stoppedWhenParked(paneId: string): boolean {
    return this.parkedStopped.has(paneId)
  }

  /** 711: put a proven failed start to sleep. Its waiting messages (the brief it never got) are written to disk and held
   *  for its next session, as a parked agent's are (640 r2). */
  releaseFailedStart(paneId: string): { ok: boolean; error?: string } {
    const found = this.findPaneById(paneId)
    if (!found || found.leaf.archived || found.leaf.paneKind !== 'codex') return { ok: false, error: 'not a live Codex pane' }
    const sid = found.leaf.sessionId
    let restore: ((target: string | null) => void) | null = null
    if ((ptyManager.inboxPending?.(sid) ?? 0) > 0) {
      const messages = ptyManager.inboxArchiveHistory(sid)
      if (!messages) return { ok: false, error: 'a message is being handed over; retry after it settles' }
      try { preserveArchiveInbox(paneId, messages) }
      catch (err) { return { ok: false, error: `waiting messages could not be saved: ${String(err)}` } }
      restore = ptyManager.holdInboxForReplacement?.(sid) ?? null
      if (!restore) return { ok: false, error: 'a message is being handed over; retry after it settles' }
    }
    const r = this.archiveLeaf(found.tabId, paneId, 'suspend', false, { inboxHeld: restore !== null, failedStart: true })
    if (!r.ok) { restore?.(sid); return { ok: false, error: r.error } }
    if (restore) this.parkedInboxes.set(paneId, restore)
    return { ok: true }
  }

  /** 711: frees slots held by proven-stuck panes while agents wait (installed by pane-archive-host). */
  private stalledReclaimer: ((want: number) => Promise<number>) | null = null
  setStalledReclaimer(fn: ((want: number) => Promise<number>) | null): void { this.stalledReclaimer = fn }

  /** 711: after the ordinary pass, when agents still wait for a slot. */
  private async reclaimStalledForWaiters(): Promise<void> {
    if (!this.stalledReclaimer) return
    const queued = ptyManager.budgetQueueLength?.() ?? 0
    const budget = Math.max(0, Math.floor(getPerformancePrefsSync().liveAgentBudget))
    if (queued <= 0 || budget <= 0) return
    const short = Math.min(queued, SUSPEND_MAX_PER_SWEEP, ptyManager.getSuspensionSnapshot(Date.now()).filter(countsLive).length + queued - budget)
    if (short <= 0) return
    try { await this.stalledReclaimer(short) } catch (err) { logger.warn(`[stalled] reclaim failed: ${err}`) }
  }

  /** 640 r2: how many messages a parked pane holds for its next session (0 when it is not parked). */
  parkedInboxOf(paneId: string): number {
    if (!this.parkedInboxes.has(paneId)) return 0
    return ptyManager.inboxPending?.(this.findPaneById(paneId)?.leaf.sessionId ?? '') ?? 0
  }

  parkStoppedAgent(paneId: string): { ok: boolean; held: number; error?: string } {
    const found = this.findPaneById(paneId)
    if (!found || found.leaf.archived || !isAgentKind(found.leaf.paneKind)) return { ok: false, held: 0, error: 'not a live agent pane' }
    const sid = found.leaf.sessionId
    if (!ptyManager.capacityStopOf?.(sid)) return { ok: false, held: 0, error: 'not stopped at a limit or a sign-in prompt' }
    if (ptyManager.getMoveSnapshot?.(sid)?.draft) return { ok: false, held: 0, error: 'unsent text in its composer' }
    if (ptyManager.monitoringActive?.(sid)) return { ok: false, held: 0, error: 'its own monitor, loop or wakeup is running' }
    const held = ptyManager.inboxPending?.(sid) ?? 0
    const restore = held > 0 ? ptyManager.holdInboxForReplacement?.(sid) ?? null : null
    if (held > 0 && !restore) return { ok: false, held, error: 'a message is being handed over; retry after it settles' }
    const r = this.archiveLeaf(found.tabId, paneId, 'suspend', false, { inboxHeld: held > 0 })
    if (!r.ok) { restore?.(sid); return { ok: false, held, error: r.error } }
    if (restore) this.parkedInboxes.set(paneId, restore)
    this.parkedStopped.add(paneId)
    logger.info(`[park] pane ${paneId} stopped at its limit or sign-in: archived at red memory, ${held} message(s) held for its next session`)
    return { ok: true, held }
  }

  /** 640 r2: park every stopped agent that may go (at most `max` a pass); a pane that went away while parked has its held
   *  messages settled as undelivered here too. */
  parkStoppedAgents(max = SUSPEND_MAX_PER_SWEEP): Array<{ paneId: string; parked: boolean; held: number; reason?: string }> {
    for (const id of [...this.parkedInboxes.keys(), ...this.parkedStopped]) if (!this.findPaneById(id)) this.releaseParkedInbox(id, null)
    const out: Array<{ paneId: string; parked: boolean; held: number; reason?: string }> = []
    let parked = 0
    for (const p of this.listActiveAgentPanes()) {
      if (parked >= max) break
      if (!ptyManager.capacityStopOf?.(p.sessionId)) continue
      // 724b: red memory never parks a lead stopped at its limit (the budget's lead predicate).
      const found = this.findPaneById(p.paneId)
      const tab = found ? this.cache.get(found.tabId) : undefined
      if (found && isBudgetLead({ group: tab?.group ?? null }, { identity: found.leaf.agentIdentity ?? null, fleetRole: found.leaf.fleetRole ?? null, leftLeadAt: found.leaf.leftLeadAt, creator: found.leaf.spawnedByPaneId ?? null })) continue
      const r = this.parkStoppedAgent(p.paneId)
      if (r.ok) parked++
      out.push({ paneId: p.paneId, parked: r.ok, held: r.held, ...(r.error ? { reason: r.error } : {}) })
    }
    return out
  }

  /** Any id of an archived pane (or of one woken since: 318, every PTY id it ever had) →
   *  the pane's live session id, waking it if needed. Null when the id is a live
   *  pane's current one or nobody's; throws when the wake was refused. */
  wakeArchivedSession(sessionId: string): string | null {
    if (!sessionId) return null
    const first = this.findPaneByAnyId(sessionId)
    if (!first) return null
    // A rotated pane never wakes: its input goes to the successor (and on, if that one rotated too).
    let found: { tabId: string; leaf: LeafNode } = first
    for (let hops = 0; found.leaf.archived?.rotatedTo; hops++) {
      const next = hops < 16 ? this.findPaneById(found.leaf.archived.rotatedTo.paneId) : null
      if (!next) throw new Error(`pane ${found.leaf.id} was rotated and its successor is closed; nothing was woken`)
      found = next
    }
    // 437 r2: a pane restored asleep has no terminal either: a message wakes it the same way.
    if (!found.leaf.archived && this.restoringPanes.get(found.leaf.id)?.suspend) {
      const woke = this.wakeAsleep(found.leaf.id, 'background')
      if (!woke) throw new Error(`asleep pane ${found.leaf.id} could not be woken${found.leaf.spawnError ? `: ${found.leaf.spawnError}` : ''}`)
      // 451 r4: woken by a message: never held by the memory gate.
      ptyManager.exemptFromMemoryGate?.(woke)
      return woke
    }
    if (!found.leaf.archived) {
      // Already woken (by a racing call or a reveal): hand back the live id.
      return found.leaf.sessionId !== sessionId ? found.leaf.sessionId : null
    }
    const res = this.unarchiveLeaf(found.tabId, found.leaf.id, { fire: true })
    if (!res.ok) {
      throw new Error(res.error ?? 'archived pane could not be woken')
    }
    return res.sessionId ?? null
  }

  /**
   * Mark an ARCHIVED pane as retired by a context rotation (191): from now on
   * its session id, queued input and wakes resolve to `successorPaneId`.
   */
  markRotated(paneId: string, successorPaneId: string, at = Date.now()): boolean {
    const found = this.findPaneById(paneId)
    const tab = found ? this.cache.get(found.tabId) : undefined
    if (!found?.leaf.archived || !tab || paneId === successorPaneId) return false
    const next: TabRow = { ...tab, tree: updateLeaf(tab.tree, paneId, { archived: { ...found.leaf.archived, rotatedTo: { paneId: successorPaneId, at } } }) }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
    return true
  }

  /** Can this leaf be revived into the SAME conversation after suspension?
   *  Strict — a pane whose id can't be resolved would come back as a
   *  different conversation, which is worse than the memory it frees. */
  private leafResumable(leaf: LeafNode, cwd: string): boolean {
    if (leaf.paneKind === 'claude') {
      const projectsDir = accountStore().projectsDirFor(leaf.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID)
      return !!projectsDir && !!leaf.claudeSessionId && ensureAccountSessionResumable(cwd, leaf.claudeSessionId, projectsDir, accountStore().claudeProjectsRoots())
    }
    if (leaf.paneKind === 'antigravity') {
      const path = leaf.antigravitySessionId && antigravityTranscriptPath(leaf.antigravitySessionId)
      return !!path && existsSync(path)
    }
    if (leaf.paneKind === 'codex') {
      return (
        !!leaf.codexSessionId &&
        !!resolveCodexRolloutPath(leaf.codexRolloutPath, leaf.codexSessionId)
      )
    }
    return false
  }

  private suspensionTimer: ReturnType<typeof setTimeout> | null = null

  /** The sweep behind performance.liveAgentBudget / idleSuspendMinutes —
   *  documented and surfaced in Settings long before it existed (47 live
   *  claudes ran against a budget of 16). Every minute: pick the LRU idle
   *  agents over budget (pure logic in agent-suspension.ts) and suspend
   *  each to its journal. */
  startSuspensionSweep(): void {
    if (this.suspensionTimer) return
    logger.info('[budget] suspension watchdog started interval=60000ms')
    const tick = async (): Promise<void> => {
      let overBudget = false
      try {
        await this.enforceLiveAgentBudget()
        const budget = getPerformancePrefsSync().liveAgentBudget
        overBudget = budget > 0 && ptyManager.getSuspensionCounts().liveAgents > budget
      } catch (err) {
        logger.warn(`suspension sweep failed: ${err}`)
      }
      // Adaptive cadence: still over budget (the per-sweep cap bit) → come
      // back quickly; otherwise the slow watchdog tick.
      this.suspensionTimer = setTimeout(
        () => void tick(),
        overBudget ? SUSPENSION_SWEEP_CATCHUP_MS : SUSPENSION_SWEEP_MS,
      )
      this.suspensionTimer.unref?.()
    }
    this.suspensionTimer = setTimeout(() => void tick(), SUSPENSION_SWEEP_MS)
    this.suspensionTimer.unref?.()
  }

  /** Archives the sweep's picks through the archive policy (installed by
   *  pane-archive-host). Absent → the sweep acts on nothing. */
  private suspensionArchiver: ((sessionIds: string[], opts: { floorMs: number; want: number; demand?: SuspensionDemand; reclaim?: boolean; memoryRed?: boolean; memoryCritical?: string; stillShort?: () => boolean }) => Promise<{ archived: number; kept?: ArchiveOutcome[] }>) | null = null
  /** Scratch GC (docs/PLAN-SCRATCH-GC.md): a pane archive or close is when a
   *  session's scratch usually goes dead, so the GC schedules a pass. */
  private scratchGcTrigger: ((why: 'pane-archived' | 'pane-closed') => void) | null = null
  setScratchGcTrigger(fn: ((why: 'pane-archived' | 'pane-closed') => void) | null): void { this.scratchGcTrigger = fn }
  /** 389: an agent pane was archived or closed (its open asks go to its lead: archived-asks-host). */
  private paneGoneListener: ((why: 'pane-archived' | 'pane-closed') => void) | null = null
  setPaneGoneListener(fn: ((why: 'pane-archived' | 'pane-closed') => void) | null): void { this.paneGoneListener = fn }
  /** 713: runs INSIDE an archive or close, while the pane still reads as gone: a permission prompt died with it, and a
   *  wake right after would hide that (judge-service). */
  private promptGoneListener: (() => void) | null = null
  setPromptGoneListener(fn: (() => void) | null): void { this.promptGoneListener = fn }
  private notePaneGone(why: 'pane-archived' | 'pane-closed'): void {
    try { this.promptGoneListener?.() } catch { /* the judge service's next look covers it */ }
    try { this.paneGoneListener?.(why) } catch { /* the timer pass covers it */ }
  }
  private warnedNoArchiver = false

  setSuspensionArchiver(fn: ((sessionIds: string[], opts: { floorMs: number; want: number; demand?: SuspensionDemand; reclaim?: boolean; memoryRed?: boolean; memoryCritical?: string }) => Promise<{ archived: number; kept?: ArchiveOutcome[] }>) | null): void {
    this.suspensionArchiver = fn
    this.sweepNoProgress = null
    this.refusedPass = null
  }

  /** The last sweep that handed the archiver candidates and got nothing
   *  archived: the list it handed over and when. See SUSPENSION_NO_PROGRESS_HOLD_MS. */
  private sweepNoProgress: { key: string; at: number } | null = null
  private refusedPass: { shape: string; at: number } | null = null

  stopSuspensionSweep(): void {
    if (this.suspensionTimer) {
      clearTimeout(this.suspensionTimer)
      this.suspensionTimer = null
    }
  }

  /** Whether the last obligation gather failed, so the warning is logged once
   *  per outage rather than every minute. */
  private warnedNoObligations = false

  /** Overrides the lazy agent-gc read below (tests, and any future caller with
   *  a cheaper source). Null restores the default. */
  private obligationSource: ((prefs: { idleSuspendMinutes: number }, scope: ReadonlySet<string>) => Promise<Map<string, string[]> | null>) | null = null
  setObligationSource(fn: ((prefs: { idleSuspendMinutes: number }, scope: ReadonlySet<string>) => Promise<Map<string, string[]> | null>) | null): void {
    this.obligationSource = fn
    this.warnedNoObligations = false
    this.lastIdleSweepAt = 0
  }

  /**
   * Every pane's outstanding debt, keyed by PTY session id, from
   * `agent-gc.evaluatePane` — the one place in the app that knows what an
   * agent owes (an unanswered handoff, an open graph node, the next move on a
   * lane, uncommitted work). `undefined` means the snapshot could not be
   * built, which the picker treats as "cannot prove it owes nothing".
   *
   * agent-gc-host imports tab-store, so the import is lazy — the same shape
   * `GcHost.prepareSuspend` already uses for this cycle.
   *
   * 558: only for the PTY sessions in `scope` (`obligationScope`, the rows the pass can read): the per-pane reads
   * covered every agent pane, archived ones too, ~22 % of a core on the founder's fleet for passes that picked nobody.
   */
  private async obligationsBySession(prefs: { idleSuspendMinutes: number }, scope: ReadonlySet<string>): Promise<Map<string, string[]> | null> {
    try {
      if (this.obligationSource) return await this.obligationSource(prefs, scope)
      const gc = await import('./agent-gc-host')
      const agentGc = await import('./agent-gc')
      const snap = await gc.liveGcSnapshotScoped({ sessionIds: scope })
      const opts = { action: 'suspend' as const, olderThanMs: Math.max(0, prefs.idleSuspendMinutes) * 60_000 }
      const waits = agentGc.computeWaits(snap)
      const out = new Map<string, string[]>()
      for (const pane of snap.panes) {
        // Its evidence was not gathered (archived, or not a row this pass can read): never evaluated from this snapshot.
        if (pane.archived || !scope.has(pane.sessionId)) continue
        const ex = agentGc.evaluatePane(snap, pane, opts, waits).exclusions
        // Only the codes that mean "this agent owes the FLEET something".
        // Deliberately not `waiting-on-others` (owes nobody — the textbook
        // suspend candidate, and queued input wakes it), nor the cheap
        // state codes the picker already checks itself (visible, busy,
        // recent-activity, not-resumable).
        out.set(pane.sessionId, ex.filter((e) => OWED_CODES.has(e.code)).map((e) => `${e.code}: ${e.detail}`))
      }
      this.warnedNoObligations = false
      return out
    } catch (err) {
      if (!this.warnedNoObligations) {
        logger.warn(`[suspend] obligations unreadable (${err}); the budget sweep suspends nothing until it recovers`)
        this.warnedNoObligations = true
      }
      return null
    }
  }

  /** One pass; returns true when the fleet is STILL over budget after a pass
   *  that made progress (i.e. the per-sweep cap limited convergence and a
   *  catch-up tick helps). A pass that archived nothing never asks for the
   *  catch-up cadence: with the same candidates it cannot do better in 15 s,
   *  and at a fleet pinned at the budget that was an archive pass every 15 s.
   *
   *  Suspension archives (founder.139), and archiving must never touch a hard
   *  keep — a loop agent sleeping between wakeups, a Monitor, a keep-alive, a
   *  draft. So the sweep only decides how many and in which order; the act
   *  goes through the archive policy with recheck-then-act. */
  /** Drain the existing bounded passes while they actually reduce the fleet.
   * No progress means protected/unreadable evidence; admission stays closed. */
  async enforceLiveAgentBudget(incoming = 0, demand: SuspensionDemand = 'background', urgent = 0): Promise<{ underFloor: number }> {
    await ptyManager.refreshAgentResidents()
    // Q2b (review R3): the urgent waiters' allowance below the floor holds for the whole reclaim, every sweep of it.
    const tally = { underFloor: 0 }
    let before = ptyManager.getSuspensionCounts().liveAgents
    while (await this.suspensionSweep(incoming, demand, urgent, tally)) {
      const after = ptyManager.getSuspensionCounts().liveAgents
      if (after >= before) break
      before = after
    }
    return tally
  }

  private sweepInFlight: { pass: Promise<boolean>; demand: SuspensionDemand; urgent: number } | null = null

  /** Q2: `urgent` = the URGENT waiters among `incoming` (a slot pass only): they alone reach below the idle floor. Q2b:
   *  `tally` counts what a reclaim's sweeps slept below it, and the allowance left is `urgent` less that. */
  async suspensionSweep(incoming = 0, demand: SuspensionDemand = 'background', urgent = 0, tally?: { underFloor: number }): Promise<boolean> {
    urgent = Math.max(0, urgent - (tally?.underFloor ?? 0))
    // 711: every call reads the states (the watchdog calls each minute), with or without a waiter.
    ptyManager.sampleStuckStates?.()
    // A human's ask does not ride on a background pass that is already under
    // way — that pass refuses every owing pane. It waits it out and runs its own.
    while (this.sweepInFlight) {
      if (DEMAND_RANK[this.sweepInFlight.demand] >= DEMAND_RANK[demand] && this.sweepInFlight.urgent >= urgent) return this.sweepInFlight.pass
      await this.sweepInFlight.pass.catch(() => false)
    }
    const pass = this.runSuspensionSweep(incoming, demand, urgent, tally).then(async (more) => { await this.reclaimStalledForWaiters(); return more })
    this.sweepInFlight = { pass, demand, urgent }
    try { return await pass } finally { this.sweepInFlight = null }
  }

  /** 548: the gather below walks every pane (~30–60 s on the founder's fleet) and idle sleep is on for every install, so
   *  a pass runs it only when it can act: something waits, the fleet is over budget, or a pane is past the idle timer. */
  private lastIdleSweepAt = 0
  private sweepCanAct(prefs: { liveAgentBudget: number; idleSuspendMinutes: number }, incoming: number, demand: SuspensionDemand, now: number): boolean {
    if (incoming > 0 || demand !== 'background') return true
    const rows = ptyManager.getSuspensionSnapshot(now)
    if (prefs.liveAgentBudget > 0 && rows.filter(countsLive).length > prefs.liveAgentBudget) return true
    const idleMs = prefs.idleSuspendMinutes * 60_000
    const quiet = (r: Omit<SuspensionRow, 'resumable'>, floorMs: number) => !r.suspended && !r.gone && !r.visible && !r.busy && now - r.lastOutputAt >= floorMs
    // 716: with the idle timer off nothing else judges a pane below the budget, so one no pass has judged gets a pass.
    // L1 H: a pane past the timer by the work clock only (the old clock reads it fresh) earns the same rationed pass, so the
    // shadow line can name its keeps; with `idleClockV2` off that pass picks by the old clock and sleeps nobody new.
    const workDue = (r: Omit<SuspensionRow, 'resumable'>) => !!r.idleClocks && quiet({ ...r, lastOutputAt: r.idleClocks.work }, idleMs)
    const due = idleMs > 0 ? rows.some((r) => quiet(r, idleMs) || workDue(r))
      : rows.some((r) => countsLive(r) && quiet(r, SLOT_WAIT_IDLE_FLOOR_MS) && !this.slotKeeps.has(r.sessionId))
    if (!due) return false
    // A pane that stays held is past the timer for good, so the timer's own pass is rationed.
    if (now - this.lastIdleSweepAt < SUSPENSION_IDLE_GATHER_MS) return false
    this.lastIdleSweepAt = now
    return true
  }

  /** Q2c (RC 358 review fix 2): the live agents at this moment, for the urgent shortfall. C1 releases a never-briefed
   *  pane's slot (it turns uncounted) whenever it can, so a count taken before an await is stale after it; a pane archived
   *  since counts no more, even before its PTY is gone. */
  private liveNow(): number {
    return ptyManager.getSuspensionSnapshot(Date.now()).filter((r) => countsLive(r) && !this.findPaneBySessionId(r.sessionId)?.leaf.archived).length
  }

  private async runSuspensionSweep(incoming: number, demand: SuspensionDemand = 'background', urgent = 0, tally?: { underFloor: number }): Promise<boolean> {
    const configured = getPerformancePrefsSync()
    // 451 E: at memory red a background pass works to the memory-lowered budget (one batch below the live count per
    // governor sample); a human's ask and an explicit spawn reclaim against the configured budget, as before.
    // 548: that pass keeps the 5 min floor now idle sleep defaults to 30 min (idleSuspendMinutes 0 is the budget alone).
    const lowered = demand === 'background' ? effectiveLiveAgentBudget(configured.liveAgentBudget) : configured.liveAgentBudget
    const prefs = lowered !== configured.liveAgentBudget ? { ...configured, liveAgentBudget: lowered, idleSuspendMinutes: 0 } : configured
    if (prefs.liveAgentBudget <= 0 && prefs.idleSuspendMinutes <= 0) return false
    const now = Date.now()
    if (!this.sweepCanAct(prefs, incoming, demand, now)) return false
    // 645: a memory-lowered pass tells the archiver, so the wake grace yields to the machine.
    // 724: a human's ask works to the configured budget, but memory red is a fact about the machine: it is told too.
    const memoryRed = demand === 'human' ? memoryBudgetTargetNow() !== null : lowered !== configured.liveAgentBudget
    // 653: at CRITICAL memory (critical pressure or 642's recovery window, read live) the memory pass may sleep idle
    // agents on screen too, under the archiver's `memory` rules; the focused pane goes last.
    const critical = memoryRed && demand === 'background' ? memoryCriticalNow() : null
    const mode: SuspensionMode = { critical: critical !== null, ...(urgent > 0 && slotDemand(demand) ? { urgent: Math.min(urgent, incoming) } : {}) }
    const focusedSession = critical ? this.focusedPaneSessionId() : null
    // What each pane OWES, from the same evaluatePane the prune and the archive
    // use. Before this the picker decided on lastOutputAt alone — the keystroke
    // clock — and on 21 Sep it was this sweep that retired a reviewer owing
    // three rulings. An unreadable snapshot yields no map, and every row then
    // fails closed in the picker: a missed budget target costs memory, a wrong
    // suspend costs a blocked lane.
    // 724b: nothing changed since a pass for this waiter slept nobody: do not read it all again yet.
    const shape = demand === 'background' ? null : `${demand}|${incoming}|u${mode.urgent ?? 0}|${prefs.liveAgentBudget}|${memoryRed}|${ptyManager.getSuspensionSnapshot(now).map((r) => `${r.sessionId}:${+r.busy}${+r.suspended}${+r.visible}`).join(',')}`
    if (shape && this.refusedPass?.shape === shape && now - this.refusedPass.at < SUSPENSION_REFUSED_BACKOFF_MS) return false
    const refused = (): void => { this.refusedPass = shape ? { shape, at: now } : null }
    // 558: gathered only for the rows this pass can read (`obligationScope`), and not at all when there are none: every
    // other row gets no obligations (fails closed), and no reader below looks at them.
    const scope = obligationScope(ptyManager.getSuspensionSnapshot(now), prefs, now, demand, mode)
    // L1 H: the panes only the work clock calls idle get their obligations read too, so the shadow names real keeps.
    // ALIGN r2 (REVIEW-ALIGN-MERGE-CODEX 3): the shadow is the founder's diagnostic (the PM reads its log before switching
    // idleClockV2 on); a public build reads nothing for it and logs nothing. Decisions never read the shadow.
    if (FEATURES.founderTools) for (const id of shadowScope(ptyManager.getSuspensionSnapshot(now), prefs, now, mode)) scope.add(id)
    const owed = scope.size ? await this.obligationsBySession(prefs, scope) : null
    const rows: SuspensionRow[] = ptyManager.getSuspensionSnapshot(now).map((r) => {
      // The resumable check touches disk (session adoption), so only pay it
      // for rows the picker could actually choose.
      const cheaplyEligible = (!r.visible || mode.critical) && !r.busy && !r.suspended
      let resumable = false
      // 257: the same human clock the archiver keeps on. 516 A: keystrokes only (the human's own, never a terminal reply);
      // opening or activating the tab is the human looking.
      let lastHumanInputAt = r.lastHumanActedAt ?? 0
      if (cheaplyEligible) {
        const found = this.findPaneBySessionId(r.sessionId)
        const tab = found ? this.cache.get(found.tabId) : undefined
        if (found && tab) resumable = this.leafResumable(found.leaf, found.leaf.cwd ?? tab.cwd)
        lastHumanInputAt = Math.max(lastHumanInputAt, tab?.lastTypedAt ?? 0)
      }
      return { ...r, resumable, lastHumanInputAt, ...(focusedSession === r.sessionId ? { focused: true } : {}), obligations: owed && scope.has(r.sessionId) ? owed.get(r.sessionId) ?? [] : undefined }
    })
    const picks = pickSuspensionCandidates(rows, prefs, now, incoming, demand, mode)
    const liveBefore = rows.filter(countsLive).length
    if (FEATURES.founderTools) this.noteIdleShadow(rows, prefs, now)
    logger.info(`[budget] sweep live=${liveBefore} budget=${prefs.liveAgentBudget} incoming=${incoming} demand=${demand}${mode.urgent ? ` urgent=${mode.urgent}` : ''} candidates=${picks.length} obligations=${!scope.size ? 'not-needed' : owed ? `readable(${scope.size})` : 'unreadable'} archiver=${!!this.suspensionArchiver}`)
    // 642: at memory red, say why each live agent stays awake (the 14 Nov log could not, with 37 of 40 kept).
    if (memoryRed) logger.info(`[budget] memory red · awake: ${awakeReasons(rows, offerFloorMs(prefs, demand, mode), now, demand, mode)}`)
    if (!picks.length) { refused(); this.noteSlotPass(demand, rows, [], { floorMs: offerFloorMs(prefs, demand, mode), mode }); return false }
    if (!this.suspensionArchiver) {
      if (!this.warnedNoArchiver) logger.warn('[suspend] archive policy not installed; the live-agent budget sweep acts on nothing')
      this.warnedNoArchiver = true
      return false
    }
    // Every eligible row in the picker's LRU order: a kept pane is passed over
    // and the next one tried, up to as many as the picker wanted this sweep.
    // Q2: the lowest floor this pass judges at (urgent waiters riding it: `offerFloorMs`), for the record. r3 (review R2
    // item 2): the ARCHIVER keeps the pass's own floor for every slot but the urgent waiters' own (below).
    const floorMs = offerFloorMs(prefs, demand, mode)
    const baseFloorMs = suspensionFloorMs(prefs, demand)
    // `ordered` is what the archiver is actually OFFERED, so it is the same
    // `suspensionOrder` the picker walks. Without that the picker refused a
    // pane owing a ruling and the sweep handed the archiver its session id anyway.
    // 257 r2: the budget's own rules only when the fleet is over the budget (reclamation); idle-timeout
    // housekeeping below the budget keeps the archive policy and the plain LRU.
    const reclaim = demand !== 'human' && prefs.liveAgentBudget > 0 && liveBefore + incoming > prefs.liveAgentBudget
    const offer = suspensionOrder(rows, baseFloorMs, now, demand, { reclaim, ...mode })
    const ordered = offer.map((r) => r.sessionId)
    // Q2 r3: what only an urgent waiter may take: the agents under the floor, longest idle first.
    const underFloor = mode.urgent ? suspensionOrder(rows, URGENT_IDLE_FLOOR_MS, now, demand, { reclaim, ...mode }).map((r) => r.sessionId).filter((id) => !ordered.includes(id)) : []
    // 653: say that the screen yields and why, on a pass that offers a pane on screen (soak L logged it every 30 s otherwise).
    const shown = offer.filter((r) => r.visible).length
    if (critical && reclaim && shown) logger.info(`[budget] critical memory: ${shown} idle agent(s) on screen offered too, after the others, the focused pane last (never leads, panes with a pending card, working agents or panes typed in within 2 min): ${critical}`)
    const key = `${demand}|${picks.length}|${ordered.join(',')}${underFloor.length ? `|${underFloor.join(',')}` : ''}`
    const hold = this.sweepNoProgress
    if (hold && hold.key === key && now - hold.at < SUSPENSION_NO_PROGRESS_HOLD_MS) { refused(); this.noteSlotPass(demand, rows, [], { floorMs, mode }, true); return false }
    // 716: the archiver can take minutes; every row this pass judged is on record before it starts.
    this.noteSlotPass(demand, rows, [], { floorMs, mode }, true)
    const act = { demand, ...(reclaim ? { reclaim } : {}), ...(memoryRed ? { memoryRed } : {}), ...(critical && reclaim ? { memoryCritical: critical } : {}) }
    // Q2 r3 (review R2 item 2): first the pass's own floor, for the picks past it: a pane the archiver keeps is replaced
    // only by another past the floor. Then, only for what the urgent waiters are STILL short once it answered, the agents
    // under the floor, at the urgent floor: one per urgent slot, never one for a normal waiter.
    const inOffer = new Set(ordered)
    const wantAtFloor = mode.urgent ? picks.filter((id) => inOffer.has(id)).length : picks.length
    const first = wantAtFloor > 0 ? await this.suspensionArchiver(ordered, { floorMs: baseFloorMs, want: wantAtFloor, ...act }) : { archived: 0 }
    let suspended = first.archived
    const kept: ArchiveOutcome[] = [...(first.kept ?? [])]
    // Q2b (review R3): never more than their own shortfall; live agents over the budget never raise it.
    // Q2c (RC 358 review fix 2): the live count is read again now: C1 may have released a never-briefed pane's slot while
    // the archiver ran. The recheck only ever lowers the shortfall (the smaller of the two counts).
    const urgentShort = mode.urgent ? Math.min(SUSPEND_MAX_PER_SWEEP - suspended, urgentShortfall(mode.urgent, prefs.liveAgentBudget, Math.min(liveBefore - suspended, this.liveNow()))) : 0
    if (urgentShort > 0 && underFloor.length) {
      // Q2c: and again at each below-floor act, after the archiver's own asynchronous gather: no sleep once a slot is free.
      const urgentNow = mode.urgent ?? 0
      const stillShort = (): boolean => urgentShortfall(urgentNow, prefs.liveAgentBudget, this.liveNow()) > 0
      const second = await this.suspensionArchiver(underFloor, { floorMs: URGENT_IDLE_FLOOR_MS, want: urgentShort, ...act, stillShort })
      suspended += second.archived
      if (tally) tally.underFloor += second.archived
      kept.push(...(second.kept ?? []))
    }
    this.sweepNoProgress = suspended > 0 ? null : { key, at: now }
    if (suspended > 0) this.refusedPass = null
    logger.info(`[budget] archive result requested=${picks.length} archived=${suspended} offered=${ordered.length}${mode.urgent ? ` under-floor=${underFloor.length} urgent-short=${Math.max(0, urgentShort)}` : ''}`)
    // 257: a pass that freed nothing says why, or a fleet pinned at the budget is undiagnosable.
    if (suspended === 0 && kept.length) logger.info(`[budget] refused ${refusalHistogram(kept)}`)
    this.noteSlotPass(demand, rows, kept, { floorMs, mode })
    const { liveAgents, suspendedAgents } = ptyManager.getSuspensionCounts()
    if (suspended > 0) {
      logger.info(
        `[suspend] ${suspended} idle agent pane(s) → journal (live=${liveAgents} suspended=${suspendedAgents} budget=${prefs.liveAgentBudget})`,
      )
    }
    return suspended > 0 && prefs.liveAgentBudget > 0 && liveAgents > Math.max(0, prefs.liveAgentBudget - incoming)
  }

  /** L1 H: the last sweep's old-vs-new idle clock comparison (`idle-clock-shadow.ts`), for Health's idle-not-sleeping. */
  private idleShadow: IdleShadow | null = null
  private idleShadowLogged: { line: string; at: number } | null = null
  getIdleShadow(): IdleShadow | null { return this.idleShadow }
  /** L1 r3 (review r2 item 2): Health's idle-not-sleeping panes, re-established NOW: the live rows (`idleNotSleepingNow`)
   *  and then each pane's CURRENT obligations, read fresh. A pane that owes something now is dropped; when obligations
   *  cannot be read, or a pane is missing from the read, its eligibility is unknown and nothing is reported. */
  async idleNotSleepingNow(now = Date.now()): Promise<IdleShadowPane[]> {
    const s = this.idleShadow
    const live = idleNotSleepingNow(s, ptyManager.getSuspensionSnapshot(now), now)
    if (!s || !live.length) return []
    const owed = await this.obligationsBySession({ idleSuspendMinutes: s.timerMs / 60_000 }, new Set(live.map((p) => p.sessionId)))
    if (!owed) return []
    return live.filter((p) => owed.get(p.sessionId)?.length === 0)
  }
  /** L1 r2: the archive policy's dry judgement per clock (`pane-archive-host.ts` `idleShadowPolicyKeeps`), installed with the archiver. */
  private idleShadowPolicy: ((clocks: ReadonlyMap<string, { legacy: number; work: number }>, olderThanMs: number) => Promise<Map<string, PolicyKeeps>>) | null = null
  private idleShadowPending = false
  setIdleShadowPolicy(fn: TabStore['idleShadowPolicy']): void { this.idleShadowPolicy = fn }
  /** Runs after the picks and never delays the pass: the dry judgement is read in the background, then the shadow is
   *  published and logged. Without a judgement (none installed, a failure, one still running) every pane is unknown. */
  private noteIdleShadow(rows: readonly SuspensionRow[], prefs: { idleSuspendMinutes: number }, now: number): void {
    const timerMs = Math.max(0, prefs.idleSuspendMinutes) * 60_000
    const publish = (policy: ReadonlyMap<string, PolicyKeeps> | null): void => {
      try {
        const names = new Map(this.listActiveAgentPanes().map((p) => [p.sessionId, p.displayName]))
        const shadow = idleClockShadow({ rows, timerMs, now, v2: FEATURES.idleClockV2, nameOf: (id) => names.get(id) || id, policyKeeps: (id) => policy?.get(id) })
        this.idleShadow = shadow
        // One line per sweep; an identical line is repeated at most every 30 min (a fleet at rest logs it once).
        const line = idleShadowLine(shadow)
        const last = this.idleShadowLogged
        if (!last || last.line.replace(/\d+m/g, '') !== line.replace(/\d+m/g, '') || now - last.at >= 30 * 60_000) {
          logger.info(line)
          this.idleShadowLogged = { line, at: now }
        }
      } catch (err) { logger.warn(`[budget] idle-clock shadow failed: ${err}`) }
    }
    const scope = shadowPolicyScope(rows, timerMs, now)
    if (!scope.size || !this.idleShadowPolicy) { publish(null); return }
    if (this.idleShadowPending) return
    this.idleShadowPending = true
    void this.idleShadowPolicy(scope, timerMs)
      .then((m) => publish(m), (err) => { logger.warn(`[budget] idle-clock shadow: archive policy not judged: ${err}`); publish(null) })
      .finally(() => { this.idleShadowPending = false })
  }

  /** 548: what held idle agents on the last pass made for a waiter, for Health's slot row. */
  private slotBlockers: SlotBlockers = { idleKept: 0, reasons: {} }
  getSlotBlockers(): SlotBlockers { return this.slotBlockers }
  /** 640: per PTY session, what the last pass that judged it found keeping it awake (`agentSlotHolds`). */
  private slotKeeps = new Map<string, { at: number; keeps: string[]; verdict?: string[]; refused?: string }>()
  private noteSlotPass(demand: SuspensionDemand, rows: readonly SuspensionRow[], kept: readonly ArchiveOutcome[], judged?: { floorMs: number; mode: SuspensionMode }, reuseRefusals = false): void {
    // A skipped pass (no-progress hold, `reuseRefusals`) asked the archiver nothing: Health keeps the last counts and reasons, as the base's early return did.
    if (demand !== 'background' && !reuseRefusals) this.slotBlockers = slotBlockers(rows, kept)
    const at = Date.now()
    const live = new Set(rows.map((r) => r.sessionId))
    for (const id of [...this.slotKeeps.keys()]) if (!live.has(id)) this.slotKeeps.delete(id)
    for (const r of rows) {
      // 709: every live row this pass judged keeps its verdict, owing or not (a pane it found owing nothing read "not yet checked").
      const verdict = judged && countsLive(r) ? holdVerdictOf(r, judged.floorMs, at, demand, judged.mode) : undefined
      // A repeat pass that skipped the archiver (the no-progress hold) keeps the last refusal: nothing new was asked of it.
      // Its structured keep reasons too (the archiver's `human-input: draft`), not only the plain refusal line.
      const prev = reuseRefusals ? this.slotKeeps.get(r.sessionId) : undefined
      const keeps = [...new Set([...(r.obligations ?? []), ...(prev?.keeps ?? [])])]
      if (r.obligations !== undefined || prev) this.slotKeeps.set(r.sessionId, { at, keeps, ...(verdict ? { verdict } : {}), ...(prev?.refused ? { refused: prev.refused } : {}) })
      else if (verdict) this.slotKeeps.set(r.sessionId, { at, keeps: [], verdict })
    }
    for (const k of kept) {
      const sessionId = this.findPaneById(k.paneId)?.leaf.sessionId
      if (sessionId && !k.keeps?.length && k.outcome !== 'archived') {
        const m = this.slotKeeps.get(sessionId)
        if (m?.at === at) m.refused = k.detail || k.outcome
      }
      if (!sessionId || !k.keeps?.length) continue
      const owed = this.slotKeeps.get(sessionId)?.at === at ? this.slotKeeps.get(sessionId)!.keeps : []
      this.slotKeeps.set(sessionId, { at, keeps: [...owed, ...k.keeps.map((x) => `${x.code}: ${x.detail}`).filter((x) => !owed.includes(x))] })
    }
  }

  /** 640: why each live agent slot is held, and which agents are up but stopped (no slot), for workspace.heavy.status. */
  agentSlotHolds(now: number = Date.now()): SlotHolds {
    const prefs = getPerformancePrefsSync()
    const states = ptyManager.getAgentStates(now) as Record<string, string>
    const panes = new Map(this.listActiveAgentPanes().map((p) => [p.sessionId, p]))
    const rows: SlotHoldRow[] = ptyManager.getSuspensionSnapshot(now).map((r) => {
      const p = panes.get(r.sessionId)
      const stop = ptyManager.capacityStopOf?.(r.sessionId, now) ?? undefined
      const unbriefedSince = r.unbriefed ? ptyManager.unbriefedSince?.(r.sessionId, now) ?? undefined : undefined
      return {
        sessionId: r.sessionId, paneId: p?.paneId, tabId: p?.tabId, projectId: p?.domainId ?? null, name: p?.displayName ?? r.sessionId, group: p?.group ?? null,
        state: states[r.sessionId] ?? 'unknown', visible: r.visible, suspended: r.suspended, draft: ptyManager.composerDraft?.(r.sessionId) === true,
        ...(r.gone ? { gone: true as const } : {}),
        idleMs: Math.max(0, now - Math.max(r.lastOutputAt, r.lastHumanActedAt ?? 0)), ...(stop ? { stop } : {}),
        ...(unbriefedSince !== undefined ? { unbriefedSince } : {}),
      }
    })
    const freed = reclaimedStillAsleep((paneId) => this.findPaneById(paneId)?.leaf.archived?.at)
    const holds = describeSlotHolds(rows, this.slotKeeps, {
      budget: Math.max(0, Math.floor(prefs.liveAgentBudget)), idleSuspendMinutes: prefs.idleSuspendMinutes,
      queued: ptyManager.budgetQueueLength?.() ?? 0, now,
    })
    return freed.length ? { ...holds, freed: freed.map((r) => ({ paneId: r.paneId, tabId: r.tabId, projectId: r.projectId, name: r.name, state: 'asleep', reason: 'freed', why: r.why })) } : holds
  }

  /** Restart every leaf in a tab. Used for the tab-level "Restart" right-
   *  click action — splits get all their panes restarted in one go. */
  restartTab(tabId: string): void {
    const tab = this.cache.get(tabId)
    if (!tab) return
    for (const leaf of leaves(tab.tree)) {
      this.restartLeaf(tabId, leaf.id)
    }
  }

  /** Restart every AGENT pane (claude/codex) across ALL tabs. Each respawn
   *  re-triggers its deferred autocommand, which injects the CURRENT app
   *  theme (COLORFGBG re-read at trigger) — so this is how a light↔dark
   *  switch reaches already-running agents, which read their theme once at
   *  launch and can't be re-themed in place. Resumes each conversation via
   *  `--resume <id>`, so nothing is lost, but an in-flight response is cut
   *  off (the caller warns the user). Returns how many panes were restarted. */
  restartAgentPanes(): number {
    let count = 0
    for (const tab of this.cache.values()) {
      for (const leaf of leaves(tab.tree)) {
        // An archived pane has no agent to re-theme; it picks the current
        // theme up when it resumes.
        if (isAgentKind(leaf.paneKind) && !leaf.archived) {
          this.restartLeaf(tab.id, leaf.id)
          count++
        }
      }
    }
    return count
  }

  /**
   * Async best-effort: after a Claude PTY has had a chance to start, walk
   * the PTY's process tree to find the claude descendant, then lsof it to
   * find the .jsonl it has open. The basename (UUID) is the conversation
   * id we persist as `claudeSessionId` so the next restart can use
   * `claude --resume <id>` and avoid collisions between multiple Claude
   * panes in the same cwd.
   *
   * Two retry attempts at +3s and +10s; claude can take a moment to open
   * the file (especially on cold-start `--continue` / `--resume`).
   * Fire-and-forget — failures are logged at debug level only.
   */
  private readonly detectionWork = new WorkLimit(4)
  private readonly titleWork = new WorkLimit(4)

  scheduleClaudeSessionDetection(
    tabId: string,
    paneId: string,
    ptySessionId: string,
    cwd: string,
  ): void {
    const attempt = async (): Promise<string | null> => {
      const shellPid = ptyManager.getPid(ptySessionId)
      if (!shellPid) return null
      const claudePid = await findClaudeDescendantPid(shellPid)
      if (!claudePid) return null
      return resolveSessionIdForPid(claudePid, cwd)
    }
    ;(async () => {
      await new Promise((r) => setTimeout(r, 3000))
      let sid = await this.detectionWork.run(ptySessionId, attempt)
      if (!sid) {
        await new Promise((r) => setTimeout(r, 7000))
        sid = await this.detectionWork.run(ptySessionId, attempt)
      }
      // promoteToClaude: this scheduler is fired both for explicitly-tagged
      // Claude panes (no promotion needed) AND from the periodic sweep that
      // covers shell panes someone ran `claude` inside (promotion needed).
      // Always passing it is safe — the setter no-ops if already 'claude'.
      // A probe for a replaced PTY must not overwrite its successor's ID.
      if (sid && this.findLeaf(tabId, paneId)?.sessionId === ptySessionId) {
        this.setLeafClaudeSessionId(tabId, paneId, sid, { promoteToClaude: true })
      }
    })().catch((err) => {
      logger.debug(`claudeSessionId detection failed for ${ptySessionId}: ${err}`)
    })
  }

  /** Serializes codex detection attempts across panes. Claude dodges the
   *  two-panes-one-cwd claim race by owning the id at spawn (`--session-id`);
   *  codex can't, so concurrent attempts must observe each other's claims —
   *  the excludeIds set is built AFTER the previous attempt's write lands. */
  private codexDetectionChain: Promise<void> = Promise.resolve()

  /**
   * Async best-effort: after a Codex PTY has had a chance to start, find the
   * rollout file in ~/.codex/sessions whose session_meta cwd matches this
   * pane and whose activity began after the pane spawned, and persist its
   * uuid as `codexSessionId` so the next restart can `codex resume <id>`.
   * (Codex has no --session-id flag, so post-spawn detection is the only way
   * to learn the id.) Same cadence as the claude detector: +3s and +10s,
   * fire-and-forget.
   */
  scheduleCodexSessionDetection(
    tabId: string,
    paneId: string,
    ptySessionId: string,
    cwd: string,
  ): void {
    const attempt = async (): Promise<void> => {
      // Read the spawn time at attempt time, keyed by the CURRENT PTY — the
      // 15s sweep re-fires this for long-lived panes, where a schedule-time
      // Date.now() would filter out the very rollout we're looking for.
      const sinceMs = ptyManager.getSpawnedAt(ptySessionId)
      if (sinceMs === null) return // PTY gone
      // 269: the pane's own hook already said which conversation it is in; never second-guess it.
      if (this.findLeaf(tabId, paneId)?.codexSessionSource === 'hook') return
      // 269 (#133): any live unbound sibling in the same cwd can own the rollout this guess would take — Codex
      // writes a rollout lazily, at that pane's first turn, whenever that is — so its age proves nothing. Wait for
      // the hooks instead.
      if (this.unboundCodexSibling(paneId, cwd)) {
        logger.debug(`codexSessionId guess for ${ptySessionId} deferred: an unbound Codex sibling shares ${cwd}`)
        return
      }
      // Ids already claimed by OTHER panes — a second codex pane in the same
      // cwd must not alias onto the first one's session.
      const excludeIds = new Set<string>()
      for (const tab of this.cache.values()) {
        for (const leaf of leaves(tab.tree)) {
          if (leaf.id !== paneId && leaf.codexSessionId) excludeIds.add(leaf.codexSessionId)
        }
      }
      const found = await findCodexSessionForCwd({ cwd, sinceMs, excludeIds })
      if (!found) return
      // Never re-bind a pane that already holds a LIVE session to a different
      // id: after a restore, `codex resume <id>` may append to its old rollout
      // (whose session started before this PTY spawned, so detection can't see
      // it), and a different-id match here is a sibling/external session, not
      // ours. Same-id matches still land — `codex resume` can fork the
      // conversation into a fresh rollout file, and we track the new path.
      // When the held id's rollout is gone (the `resume --last` fallback), the
      // pane genuinely doesn't know what it resumed — adopt the match.
      const leafNow = this.findLeaf(tabId, paneId)
      // Detection may finish after a respawn or pane conversion.
      if (!leafNow || leafNow.sessionId !== ptySessionId || leafNow.paneKind !== 'codex') return
      if (
        leafNow.codexSessionId &&
        found.sessionId !== leafNow.codexSessionId &&
        resolveCodexRolloutPath(leafNow.codexRolloutPath, leafNow.codexSessionId) !== null
      ) {
        return
      }
      this.setLeafCodexSessionId(tabId, paneId, found.sessionId, found.rolloutPath)
      // Codex emits no OSC window-title, so derive a tab/pane title from the
      // session's first prompt now that we know its rollout. Best-effort and
      // self-latching; the sweep retries if the prompt isn't written yet.
      void this.maybeAutoTitleCodexPane(tabId, paneId)
    }
    const chained = (): Promise<void> => {
      this.codexDetectionChain = this.codexDetectionChain.then(() => this.detectionWork.run(ptySessionId, attempt), () => this.detectionWork.run(ptySessionId, attempt))
      return this.codexDetectionChain
    }
    ;(async () => {
      await new Promise((r) => setTimeout(r, 3000))
      await chained()
      const leafNow = this.findLeaf(tabId, paneId)
      if (!leafNow?.codexSessionId) {
        await new Promise((r) => setTimeout(r, 7000))
        await chained()
      }
    })().catch((err) => {
      logger.debug(`codexSessionId detection failed for ${ptySessionId}: ${err}`)
    })
  }

  /** 269: another live (PTY running), unbound Codex pane whose cwd is the same directory as `cwd` (canonicalCwd),
   *  whatever its age. `_spawnedAt` is unused and kept for callers of the r1 signature. */
  private unboundCodexSibling(paneId: string, cwd: string, _spawnedAt?: number): boolean {
    const want = canonicalCwd(cwd)
    for (const tab of this.cache.values()) {
      for (const leaf of leaves(tab.tree)) {
        if (leaf.id === paneId || leaf.paneKind !== 'codex' || leaf.codexSessionId) continue
        if (ptyManager.getSpawnedAt(leaf.sessionId) === null) continue
        // 715: a sibling on a Codex start screen (trust, restricted, hooks, update) has begun no conversation: no rollout
        // this guess could take is its own (the agent, 26 Nov: three such siblings deferred her guess for a day).
        if (ptyManager.codexOnStartScreen?.(leaf.sessionId)) continue
        if (canonicalCwd(leaf.cwd ?? tab.cwd) === want) return true
      }
    }
    return false
  }

  /**
   * 269 (#133): bind a Codex pane to the conversation its OWN Codex reported through the hook (the hook runs in
   * the pane's process: `HORMESIS_PANE_ID` is this PTY, `session_id` Codex's root session). Overrides a guess,
   * and clears that session from any other pane that only guessed it (that pane's own hook binds it). The
   * session is checked against its rollout — an interactive CLI session in this pane's cwd — so a nested
   * `codex exec` or a subagent thread never binds; while its rollout is not on disk yet, retried briefly.
   */
  bindCodexSessionFromHook(ptySessionId: string, codexSessionId: string, attempt = 0): 'bound' | 'same' | 'pending' | 'refused' {
    const found = this.findPaneBySessionId(ptySessionId)
    const leaf = found?.leaf
    if (!found || !leaf || leaf.paneKind !== 'codex' || !/^[0-9a-f-]{36}$/i.test(codexSessionId)) return 'refused'
    if (leaf.codexSessionId === codexSessionId && leaf.codexSessionSource === 'hook') {
      this.emitCodexHookBound(ptySessionId, codexSessionId)
      return 'same'
    }
    const meta = codexCliSessionMeta(codexSessionId)
    if (!meta) {
      const delay = CODEX_HOOK_BIND_RETRY_MS[attempt]
      if (delay === undefined) return 'refused'
      setTimeout(() => {
        if (this.findPaneBySessionId(ptySessionId)?.leaf.id === leaf.id) this.bindCodexSessionFromHook(ptySessionId, codexSessionId, attempt + 1)
      }, delay).unref?.()
      return 'pending'
    }
    const tab = this.cache.get(found.tabId)
    if (canonicalCwd(meta.cwd) !== canonicalCwd(leaf.cwd ?? tab?.cwd ?? '')) {
      logger.warn(`codex hook session ${codexSessionId} for ${ptySessionId} refused: rollout cwd ${meta.cwd} is not the pane's`)
      return 'refused'
    }
    // A guess elsewhere that took this conversation is wrong by construction: release it.
    for (const other of this.cache.values()) {
      for (const l of leaves(other.tree)) {
        if (l.id === leaf.id || l.paneKind !== 'codex' || l.codexSessionId?.toLowerCase() !== codexSessionId.toLowerCase()) continue
        if (l.codexSessionSource === 'hook') {
          logger.warn(`codex hook session ${codexSessionId} for ${ptySessionId} refused: pane ${l.id} holds it by its own hook`)
          return 'refused'
        }
        const nextTree = updateLeaf(other.tree, l.id, { codexSessionId: undefined, codexRolloutPath: undefined, codexSessionSource: undefined })
        const next: TabRow = { ...other, tree: nextTree }
        this.cache.set(next.id, next)
        this.persist(next)
        broadcastTabChange(next.id, 'updated')
        logger.warn(`codex pane ${l.id} had guessed session ${codexSessionId}, which pane ${leaf.id}'s own hook reports; unbound`)
        this.scheduleCodexSessionDetection(next.id, l.id, l.sessionId, l.cwd ?? next.cwd)
      }
    }
    try {
      this.setLeafCodexSessionId(found.tabId, leaf.id, codexSessionId, meta.rolloutPath, 'hook')
    } catch (err) {
      logger.warn(`codex hook session ${codexSessionId} for ${ptySessionId} not bound: ${err}`)
      return 'refused'
    }
    if (leaf.codexSessionId && leaf.codexSessionId !== codexSessionId) logger.warn(`codex pane ${leaf.id} rebound by its own hook: ${leaf.codexSessionId} (guessed) → ${codexSessionId}`)
    this.emitCodexHookBound(ptySessionId, codexSessionId)
    return 'bound'
  }

  /** 269 r2 (F1): told each time a pane's own hook binds or re-confirms its Codex conversation (the graph runner
   *  pins a briefed attempt to it). Listeners must not throw into the hook route. */
  private codexHookBoundListeners: Array<(ptySessionId: string, codexSessionId: string) => void> = []
  onCodexHookBound(fn: (ptySessionId: string, codexSessionId: string) => void): void {
    this.codexHookBoundListeners.push(fn)
  }
  private emitCodexHookBound(ptySessionId: string, codexSessionId: string): void {
    for (const fn of this.codexHookBoundListeners) {
      try { fn(ptySessionId, codexSessionId) } catch (err) { logger.warn(`codex hook-bound listener failed: ${err}`) }
    }
  }

  /** Panes we've already auto-titled from their codex rollout — in-memory,
   *  so a fresh process re-derives once on restore (a no-op write when the
   *  persisted title already matches) and then latches off. */
  private codexAutoTitled = new Set<string>()
  /** 521: each untitled Codex pane's last answer from its rollout; the next read is gated on it (readCodexTitleHead). */
  private codexTitleMisses = new Map<string, { path: string; head: CodexTitleHead }>()
  /** A pane that runs something else, closes or is resumed afresh is titled afresh. */
  private forgetCodexTitle(paneId: string): void {
    this.codexAutoTitled.delete(paneId)
    this.codexTitleMisses.delete(paneId)
  }

  /**
   * Give a codex pane a title derived from its session's first user prompt.
   * Claude gets this for free — it emits an OSC window-title sequence HW turns
   * into a rename — but codex emits nothing, so its tab would otherwise stay at
   * the generic "<project> • codex" default. Mirrors the Claude OSC path
   * (TerminalGrid.onTitleChange): set the pane title, and the tab title too
   * when this is the active pane, both via the OSC-level renamers that honor
   * the user-rename lock.
   *
   * Idempotent and self-latching. Returns without titling (leaving the pane to
   * be retried on the next detection sweep) when the rollout isn't known yet or
   * its head has no real prompt — a fresh pane's rollout carries the
   * session_meta well before the user's first turn is written.
   */
  private maybeAutoTitleCodexPane(tabId: string, paneId: string): Promise<void> {
    return this.titleWork.run(`codex:${paneId}`, () => this.readAutoTitleCodexPane(tabId, paneId))
  }

  private async readAutoTitleCodexPane(tabId: string, paneId: string): Promise<void> {
    if (this.codexAutoTitled.has(paneId)) return
    const tab = this.cache.get(tabId)
    if (!tab) return
    // User already named the tab — nothing to derive, and stop retrying.
    if (tab.userRenamed) {
      this.codexAutoTitled.add(paneId)
      return
    }
    const leaf = leaves(tab.tree).find((l) => l.id === paneId)
    if (!leaf || leaf.paneKind !== 'codex' || !leaf.codexSessionId) return
    // 521: asleep, queued or archived, the pane has no terminal and nothing writes its rollout. Checked here, when queued
    // work runs, as well as by the sweep; once the pane wakes, the next sweep reads it again.
    if (leaf.restoring || leaf.archived) return
    const rolloutPath = resolveCodexRolloutPath(leaf.codexRolloutPath, leaf.codexSessionId)
    if (!rolloutPath) return
    // 521: a rollout that gave no title is read again only once it changed; an append re-reads only the lines that decided a final answer.
    const miss = this.codexTitleMisses.get(paneId)
    const seen = miss?.path === rolloutPath ? miss.head : undefined
    const head = await readCodexTitleHead(rolloutPath, seen)
    if (!head) return
    const current = this.findLeaf(tabId, paneId)
    if (!current || current.sessionId !== leaf.sessionId || current.codexSessionId !== leaf.codexSessionId) return
    if ('unchanged' in head) {
      if (seen) this.codexTitleMisses.set(paneId, { path: rolloutPath, head: { ...seen, stamp: head.unchanged } })
      return
    }
    const title = head.title
    if (!title || isRoleGuideTitle(title)) {
      // Kept, final or not: a final answer is read again only if its file is replaced, truncated or rewritten.
      this.codexTitleMisses.set(paneId, { path: rolloutPath, head })
      return
    }
    this.codexTitleMisses.delete(paneId)
    this.codexAutoTitled.add(paneId)
    // setPaneTitle bubbles this to the tab itself (syncTabTitleFromPanes), and
    // by the rule that lives there rather than by "is this the active pane".
    this.setPaneTitle(tabId, paneId, title.slice(0, 60))
  }

  /** Route a pane to the right session detector: codex panes get the
   *  file-based rollout matcher; shell + claude panes get the process-based
   *  probe (which also PROMOTES shells someone ran `claude` inside). The two
   *  mechanisms stay separate on purpose — one is ps/lsof, the other is
   *  cwd+mtime over ~/.codex/sessions. Deliberate non-goal: no shell→codex
   *  promotion (see setLeafCodexSessionId). */
  private scheduleAgentSessionDetection(tabId: string, leaf: LeafNode, fallbackCwd: string): void {
    if (leaf.paneKind === 'ssh' || leaf.paneKind === 'view') return
    // A sign-in pane runs `claude` but is not an agent (193): never promoted.
    if (leaf.signInFor) return
    const cwd = leaf.cwd ?? fallbackCwd
    if (leaf.paneKind === 'antigravity') {
      void this.detectAntigravitySession(tabId, leaf, cwd).catch(err => logger.warn(`Antigravity discovery: ${err}`))
    } else if (leaf.paneKind === 'codex') {
      this.scheduleCodexSessionDetection(tabId, leaf.id, leaf.sessionId, cwd)
    } else {
      this.scheduleClaudeSessionDetection(tabId, leaf.id, leaf.sessionId, cwd)
    }
  }

  private async detectAntigravitySession(tabId: string, leaf: LeafNode, cwd: string): Promise<void> {
    if (leaf.antigravitySessionId || !FEATURES.antigravity) return
    const session = ptyManager.getSession(leaf.sessionId)
    if (!session || session.agentStartedAt == null) return
    const siblings = [...this.cache.values()].flatMap(tab => leaves(tab.tree)).filter(l => l.paneKind === 'antigravity' && l.id !== leaf.id)
    if (!session.antigravityLogPath && siblings.some(l => !l.antigravitySessionId && l.cwd === cwd && ptyManager.getSession(l.sessionId))) return
    const found = await discoverAntigravity({ cwd, since: session.agentStartedAt, logPath: session.antigravityLogPath, transcriptPath: leaf.antigravityTranscriptPath, excludeIds: new Set(siblings.flatMap(l => l.antigravitySessionId ? [l.antigravitySessionId] : [])) })
    const current = this.findLeaf(tabId, leaf.id)
    if (!found || current?.sessionId !== leaf.sessionId || current.antigravitySessionId) return
    this.assertRootBinding({ provider: 'antigravity', root: found.conversationId }, leaf.id, leaf.sessionId)
    const tab = this.cache.get(tabId)!
    const tree = updateLeaf(tab.tree, leaf.id, { antigravitySessionId: found.conversationId, antigravityTranscriptPath: found.transcriptPath })
    this.cache.set(tabId, { ...tab, tree })
    this.persist({ ...tab, tree })
    broadcastTabChange(tabId, 'updated')
  }

  private findLeaf(tabId: string, paneId: string): LeafNode | undefined {
    const tab = this.cache.get(tabId)
    return tab ? leaves(tab.tree).find((l) => l.id === paneId) : undefined
  }

  /**
   * Periodic sweep across every alive leaf, regardless of paneKind. Picks
   * up shells that someone ran `claude` inside (the title sticks but the
   * stored paneKind stayed 'shell'), promotes them to 'claude', and tracks
   * the conversation id so the next restart `--resume`s correctly.
   *
   * Cheap: one `ps -axo` pass per leaf (the helper caches nothing, but a
   * sweep is at most ~30 panes × ~50ms = 1.5s, off the main event loop).
   * Started from main/index.ts after the window opens.
   */
  private sweepHandle: NodeJS.Timeout | null = null

  /** Last detection probe per pane, tagged with the PTY it was probed against.
   *  See detectionProbeThrottled. */
  private lastDetectProbe = new Map<string, { ptySessionId: string; at: number }>()

  /**
   * Should this sweep tick SKIP probing this leaf?
   *
   * The sweep fired a probe for every leaf every 15s regardless of whether the
   * id was already known — and each probe is a process-tree walk plus an lsof,
   * twice over (the detector retries at +3s and +10s). At fleet scale that is
   * ~160 subprocess spawns per sweep to re-learn ids that have been settled for
   * hours. It was catastrophic while lsof itself took 30s (see 375009c); it is
   * merely wasteful now, but it is still waste proportional to the fleet.
   *
   * A pane with no id yet is probed every tick — that is the convergence path
   * and it stays as fast as it was. Once the id is known the cadence drops to
   * KNOWN_ID_REPROBE_MS, which still catches the case the sweep exists for: a
   * human exiting claude and starting it again INSIDE the same pane, where the
   * PTY is unchanged but the conversation is new. That now converges in ~2.5min
   * instead of 15s, which is invisible for a background title/resume-id.
   *
   * A PTY restart replaces leaf.sessionId, which invalidates the entry outright
   * — a respawned pane is probed immediately, not on the slow cadence.
   */
  private detectionProbeThrottled(leaf: LeafNode): boolean {
    const now = Date.now()
    const prev = this.lastDetectProbe.get(leaf.id)
    if (isDetectionProbeThrottled(leaf, prev, now)) return true
    this.lastDetectProbe.set(leaf.id, { ptySessionId: leaf.sessionId, at: now })
    return false
  }

  startClaudeDetectionSweep(intervalMs = 15_000): void {
    if (this.sweepHandle) return
    const tick = () => {
      this.indexPaneLookups()
      for (const tab of this.cache.values()) {
        for (const leaf of leaves(tab.tree)) {
          // Dispatcher self-filters ssh (no local pid to probe) + view (no
          // PTY at all), and routes codex panes to the file-based detector —
          // this sweep is the reliable convergence path for codex ids too
          // (the one-shot at spawn can fire before codex writes its rollout).
          if (!this.detectionProbeThrottled(leaf)) {
            this.scheduleAgentSessionDetection(tab.id, leaf, tab.cwd)
          }
          // And the reliable retry for codex auto-titling: the first prompt is
          // usually written after the id is detected, and resumed panes (known
          // id, no detection scheduled) only converge here. Self-latches. 521: not while it has no terminal.
          if (leaf.paneKind === 'codex' && !leaf.restoring && !leaf.archived) {
            void this.maybeAutoTitleCodexPane(tab.id, leaf.id)
          }
          // 211: and the conversation's title for a promoted (or prompt-titled) claude pane. Not latched: it follows the work.
          if (leaf.paneKind === 'claude') {
            void this.maybeTitleClaudeFromConversation(tab.id, leaf.id)
          }
        }
      }
    }
    // Run one tick now so the first sweep doesn't wait a full interval.
    tick()
    this.sweepHandle = setInterval(tick, intervalMs)
    this.startShellAgentPromotion()
  }

  /** Best-guess tabId for a claude pane in a given project + cwd. Used by
   *  the /api/toast endpoint to attach a source for click-through nav:
   *  when a Claude Notification hook fires from `cwd`, this finds the tab
   *  most likely to be that claude. Returns the active tab in the domain
   *  if its active pane's cwd matches; otherwise the first claude leaf
   *  whose cwd matches; otherwise null. */
  findClaudeTabByCwd(domainId: string, cwd: string): string | null {
    const tabIds = this.byDomain.get(keyFor(domainId)) ?? []
    // Normalize to forward slashes so Windows backslash cwds match, and on
    // Windows fold case too — the filesystem is case-insensitive there, so a
    // hook firing from `d:\proj` must still match a tab stored as `D:\proj`
    // (otherwise the notification's click-through lands nowhere). POSIX paths
    // stay case-sensitive.
    const isWin = process.platform === 'win32'
    const norm = (p: string) => {
      const s = p.replace(/\\/g, '/')
      return isWin ? s.toLowerCase() : s
    }
    const normCwd = norm(cwd)
    // Prefer the currently-active tab when it's a cwd match — usually the
    // pane the user is looking at and the hook actually fired in.
    const activeId = this.activeByDomain.get(keyFor(domainId)) ?? null
    if (activeId) {
      const tab = this.cache.get(activeId)
      const activeLeaf = tab ? leaves(tab.tree).find((l) => l.id === tab.activePaneId) : undefined
      if (activeLeaf?.paneKind === 'claude' && norm(activeLeaf.cwd ?? tab?.cwd ?? '') === normCwd) {
        return activeId
      }
    }
    // Fallback: any claude leaf in the domain whose cwd matches exactly.
    for (const tabId of tabIds) {
      const tab = this.cache.get(tabId)
      if (!tab) continue
      for (const leaf of leaves(tab.tree)) {
        if (leaf.paneKind !== 'claude') continue
        if (norm(leaf.cwd ?? tab.cwd) === normCwd) return tab.id
      }
    }
    return null
  }

  /** Final detection pass before quit. Walks every claude leaf, does a
   *  single lsof per PID in parallel, and synchronously updates leaves
   *  with the current session id. Closes the window between "user did
   *  something to change which session is open" and "the periodic sweep
   *  noticed" on a best-effort basis.
   *
   *  Best effort with a hard ceiling: capped per-leaf and overall by the
   *  caller so app shutdown can't hang on a borked lsof. Returns nothing —
   *  any detection failure is logged at debug and left for next boot. */
  async flushClaudeSessionsBeforeQuit(opts: { timeoutMs?: number } = {}): Promise<void> {
    const timeoutMs = opts.timeoutMs ?? 2500
    let acceptingResults = true
    const work: Promise<void>[] = []
    for (const tab of this.cache.values()) {
      for (const leaf of leaves(tab.tree)) {
        if (leaf.paneKind !== 'claude') continue
        const tabId = tab.id
        const paneId = leaf.id
        const cwd = leaf.cwd ?? tab.cwd
        work.push(
          (async () => {
            const shellPid = ptyManager.getPid(leaf.sessionId)
            if (!shellPid) return
            const claudePid = await findClaudeDescendantPid(shellPid)
            if (!claudePid) return
            // No mtime fallback here — single-pane lookup, exact lsof match
            // is the only signal we trust.
            const sid = await resolveSessionIdForPid(claudePid, cwd)
            if (sid && acceptingResults) this.setLeafClaudeSessionId(tabId, paneId, sid)
          })().catch((err) => {
            logger.debug(`flushClaudeSessionsBeforeQuit: ${paneId} skipped: ${err}`)
          }),
        )
      }
    }
    // Race a global timeout so a hung lsof can't stretch quit forever.
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        Promise.all(work),
        new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs) }),
      ])
    } finally {
      // Late discovery must not queue database writes after shutdown's flush.
      acceptingResults = false
      clearTimeout(timer)
    }
  }

  /** Create a fresh tab hosting a single view-pane leaf. View panes have
   *  no PTY; the leaf's `sessionId` is set to the same uuid as `id` to
   *  satisfy the schema's not-null contract, and never read at runtime.
   *  Returns the new tab so callers can immediately make it active. */
  createViewPane(params: {
    activate?: boolean
    viewKind: string
    domainId: string | null
    title?: string
    cwd?: string
    initialState?: Record<string, unknown>
    /** Layout region — 'right' puts the tab in the right-side preview panel. */
    region?: string
    /** For a region tab: the MAIN tab this belongs to (see TabRow.ownerTabId). */
    ownerTabId?: string
  }): TabRow {
    const paneId = randomUUID()
    const tabId = randomUUID()
    const key = keyFor(params.domainId)
    const cwd = params.cwd ?? homedir()
    const existingColors = (this.byDomain.get(key) ?? [])
      .map((id) => this.cache.get(id)?.colorId)
      .filter((c): c is string => !!c)
    const colorId = pickFreshColor(existingColors)
    const title = params.title ?? `${params.viewKind[0]?.toUpperCase()}${params.viewKind.slice(1)}`

    const tab: TabRow = {
      id: tabId,
      domainId: params.domainId,
      title,
      cwd,
      tree: makeLeaf(paneId, paneId, {
        paneKind: 'view',
        viewKind: params.viewKind,
        viewState: params.initialState,
      }),
      activePaneId: paneId,
      position: this.nextPosition(key),
      colorId,
      userRenamed: false,
      region: params.region,
      ownerTabId: params.ownerTabId,
    }
    this.cache.set(tabId, tab)
    const list = this.byDomain.get(key) ?? []
    list.push(tabId)
    this.byDomain.set(key, list)
    if (params.activate !== false) this.setActiveByDomain(key, tabId)
    this.persist(tab)
    broadcastTabChange(tabId, 'added')
    return tab
  }

  /**
   * Open a file preview in a layout region (the right-side panel). If a
   * `preview` view in that region already shows the same path, jump to it
   * (return the existing tab/pane) instead of opening a duplicate. Otherwise
   * create a fresh preview tab in the region. Drives both the agent
   * `openPreview` and a terminal file-path click.
   *
   * `ownerTabId` is the MAIN tab the preview belongs to — the agent's own tab
   * for an `openPreview`, the clicked terminal's tab for a path click. The dock
   * shows one owner's previews at a time, so this is what keeps an artefact
   * with the conversation that produced it.
   */
  openPreviewInRegion(
    path: string,
    region: string,
    line?: number,
    domainId: string | null = null,
    ownerTabId?: string,
  ): { tabId: string; paneId: string; reused: boolean } {
    for (const tab of this.cache.values()) {
      if (tab.region !== region) continue
      // Reuse only within the same OWNER. Two tabs previewing the same file
      // each get their own pane: sharing one would mean closing it in a tab you
      // are not looking at, and re-opening it from tab A would yank tab B's
      // dock to a different line. Owner implies project, but the domain check
      // stays for the ownerless legacy rows.
      if ((tab.ownerTabId ?? null) !== (ownerTabId ?? null)) continue
      if (tab.domainId !== domainId) continue
      for (const leaf of leaves(tab.tree)) {
        if (leaf.paneKind !== 'view' || leaf.viewKind !== 'preview') continue
        const p = (leaf.viewState as { path?: string } | undefined)?.path
        if (p && samePath(p, path)) {
          // Same file already open → jump to it. Update the line target so a
          // `file:line` re-open re-scrolls (clear it when no line was given).
          this.updateViewState(tab.id, leaf.id, { line })
          this.setActiveByDomain(keyFor(tab.domainId), tab.id)
          return { tabId: tab.id, paneId: leaf.id, reused: true }
        }
      }
    }
    const created = this.createViewPane({
      viewKind: 'preview',
      domainId,
      title: path.split(/[/\\]/).filter(Boolean).pop() ?? 'Preview',
      initialState: { path, line },
      region,
      ownerTabId,
    })
    return { tabId: created.id, paneId: created.activePaneId, reused: false }
  }

  /** Flat list of every tab the agent might want to activate. Filterable
   *  by project and by a case-insensitive substring against the tab title,
   *  any pane's cwd, or any pane's claudeSessionId / userTitle. Used by
   *  the layout MCP tools so an agent can "find my Telegram tab" without
   *  needing a separate index. Returns a flat row per tab — splits collapse
   *  to the most-relevant leaf per tab (the active pane). */
  listTabsForActivation(opts: {
    projectId?: string | null
    query?: string
  } = {}): Array<{
    tabId: string
    projectId: string | null
    title: string
    group: string | null
    userTitle?: string
    colorId?: string
    activePaneKind?: string
    activePaneCwd?: string
    activeClaudeSessionId?: string
    panes: number
  }> {
    const q = opts.query?.trim().toLowerCase() || null
    const onlyDomain = opts.projectId === undefined ? undefined : (opts.projectId ?? null)
    const out: ReturnType<typeof this.listTabsForActivation> = []
    for (const tab of this.cache.values()) {
      if (onlyDomain !== undefined && tab.domainId !== onlyDomain) continue
      const allLeaves = leaves(tab.tree)
      const activeLeaf = allLeaves.find((l) => l.id === tab.activePaneId) ?? allLeaves[0]
      const row = {
        tabId: tab.id,
        projectId: tab.domainId,
        title: tab.title,
        group: tab.group ?? null,
        userTitle: activeLeaf?.userTitle,
        colorId: tab.colorId,
        activePaneKind: activeLeaf?.paneKind,
        activePaneCwd: activeLeaf?.cwd ?? tab.cwd,
        activeClaudeSessionId: activeLeaf?.claudeSessionId,
        panes: allLeaves.length,
      }
      if (q) {
        const haystack = [
          row.title,
          row.group ?? '',
          row.userTitle ?? '',
          row.activePaneCwd ?? '',
          row.activeClaudeSessionId ?? '',
          ...allLeaves.map((l) => l.title ?? ''),
          ...allLeaves.map((l) => l.userTitle ?? ''),
          ...allLeaves.map((l) => l.cwd ?? ''),
          ...allLeaves.map((l) => l.claudeSessionId ?? ''),
        ].join(' ').toLowerCase()
        if (!haystack.includes(q)) continue
      }
      out.push(row)
    }
    return out
  }

  /** Resolve a tab id → its domainId, for the agent-driven "activate this
   *  tab" path. Returns null if the tab doesn't exist. */
  getTabDomainId(tabId: string): string | null | undefined {
    const tab = this.cache.get(tabId)
    if (!tab) return undefined
    return tab.domainId
  }

  /** Human-readable display name for a tab. Prefers the active leaf's
   *  userTitle (pane rename), then the tab's own title (tab rename).
   *  Returns undefined when the tabId is unknown. */
  getTabDisplayName(tabId: string): string | undefined {
    const tab = this.cache.get(tabId)
    if (!tab) return undefined
    const activeLeaf = leaves(tab.tree).find((l) => l.id === tab.activePaneId)
    return activeLeaf?.userTitle || tab.title || undefined
  }

  /** The tab's currently-active pane id, or null if the tab is unknown.
   *  Used by the move-into-pane endpoint to default the drop target. */
  getActivePaneId(tabId: string): string | null {
    return this.cache.get(tabId)?.activePaneId ?? null
  }

  /** First view pane of the given `viewKind` in the given project (or
   *  global tabs if `domainId === null`). Used by the Preview convenience
   *  endpoint to reuse an existing pane instead of accumulating one tab
   *  per file the user / agent opens. */
  findFirstViewPane(
    domainId: string | null,
    viewKind: string,
  ): { tabId: string; paneId: string } | null {
    const tabIds = this.byDomain.get(keyFor(domainId)) ?? []
    for (const tabId of tabIds) {
      const tab = this.cache.get(tabId)
      if (!tab) continue
      for (const leaf of leaves(tab.tree)) {
        if (leaf.paneKind === 'view' && leaf.viewKind === viewKind) {
          return { tabId, paneId: leaf.id }
        }
      }
    }
    return null
  }

  /** Like findFirstViewPane, but ONLY looks inside the project's currently
   *  active tab. Used by the Preview endpoint so a repeat openPreview from an
   *  agent refreshes the preview that's already split beside its terminal,
   *  instead of matching a stale detached preview tab elsewhere in the
   *  project (which would steal focus away from the terminal). */
  findViewPaneInActiveTab(
    domainId: string | null,
    viewKind: string,
  ): { tabId: string; paneId: string } | null {
    const activeTabId =
      this.activeByDomain.get(keyFor(domainId)) ??
      (this.byDomain.get(keyFor(domainId)) ?? [])[0] ??
      null
    if (!activeTabId) return null
    const tab = this.cache.get(activeTabId)
    if (!tab) return null
    for (const leaf of leaves(tab.tree)) {
      if (leaf.paneKind === 'view' && leaf.viewKind === viewKind) {
        return { tabId: activeTabId, paneId: leaf.id }
      }
    }
    return null
  }

  /** Find a `dynamic` view pane whose viewState.name matches (case-
   *  insensitive). Used by the /api/component endpoint so re-rendering a
   *  named tool ("my SEO tracker") updates the existing pane instead of
   *  spawning duplicates — the basis for the persistent Tools shelf. */
  findNamedDynamicPane(
    domainId: string | null,
    name: string,
  ): { tabId: string; paneId: string } | null {
    const target = name.trim().toLowerCase()
    if (!target) return null
    const tabIds = this.byDomain.get(keyFor(domainId)) ?? []
    for (const tabId of tabIds) {
      const tab = this.cache.get(tabId)
      if (!tab) continue
      for (const leaf of leaves(tab.tree)) {
        if (leaf.paneKind !== 'view' || leaf.viewKind !== 'dynamic') continue
        const nm = (leaf.viewState as { name?: string } | undefined)?.name
        if (typeof nm === 'string' && nm.trim().toLowerCase() === target) {
          return { tabId, paneId: leaf.id }
        }
      }
    }
    return null
  }

  /** Open a view pane as a SPLIT beside the active pane in the project's
   *  active tab — so an agent-rendered component appears "here, on top" of
   *  what the user is looking at, not buried in a new tab. Closeable like
   *  any pane (the ⋯ menu / ⌘W). Returns null if there's no active tab in
   *  the domain (caller should fall back to createViewPane → new tab).
   *  `direction` 'right' = beside, 'down' = stacked. */
  splitViewIntoActiveTab(
    domainId: string | null,
    viewKind: string,
    viewState: Record<string, unknown>,
    direction: SplitDirection = 'right',
  ): { tabId: string; paneId: string } | null {
    const key = keyFor(domainId)
    // Prefer the explicitly-active tab; if the project has never been
    // activated this session (common when an AGENT in another project calls
    // this), fall back to its first tab so the split still lands beside real
    // work instead of bailing to a detached tab.
    const activeTabId =
      this.activeByDomain.get(key) ?? (this.byDomain.get(key) ?? [])[0] ?? null
    if (!activeTabId) return null
    const tab = this.cache.get(activeTabId)
    if (!tab) return null
    const newPaneId = randomUUID()
    const branchId = randomUUID()
    const newTree = splitPaneInTree(
      tab.tree,
      tab.activePaneId,
      direction,
      newPaneId,
      newPaneId, // sessionId placeholder — view panes have no PTY
      branchId,
      { paneKind: 'view', viewKind, viewState },
    )
    const next: TabRow = { ...tab, tree: newTree, activePaneId: newPaneId }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
    return { tabId: next.id, paneId: newPaneId }
  }

  /** Find which tab+pane a PTY session belongs to (by leaf.sessionId). Used to
   *  route an agent-driven view into the CALLING agent's own tab — the API
   *  resolves the `x-hormesis-source-pane` header (the agent pane's session id)
   *  through this. Returns null when the session isn't a live leaf. */
  findLeafBySession(sessionId: string): { tabId: string; paneId: string } | null {
    if (!sessionId) return null
    for (const tab of this.cache.values()) {
      for (const leaf of leaves(tab.tree)) {
        if (leaf.sessionId === sessionId) return { tabId: tab.id, paneId: leaf.id }
      }
    }
    return null
  }

  /** Resolve a pane by the CLAUDE conversation id (the `.jsonl` session id
   *  claude reports on its hook stdin), not the PTY session id. This is the
   *  authoritative per-agent key that disambiguates multiple agents sharing
   *  one project cwd — where cwd-matching can't tell them apart and would
   *  misattribute a toast to the wrong tab. */
  findLeafByClaudeSession(claudeSessionId: string): { tabId: string; paneId: string } | null {
    if (!claudeSessionId) return null
    for (const tab of this.cache.values()) {
      for (const leaf of leaves(tab.tree)) {
        if (leaf.claudeSessionId === claudeSessionId) return { tabId: tab.id, paneId: leaf.id }
      }
    }
    return null
  }

  /** First view pane of `viewKind` within a specific tab (or null). Lets a
   *  repeat openPreview from an agent refresh the preview already in its tab. */
  findViewPaneInTab(tabId: string, viewKind: string): { tabId: string; paneId: string } | null {
    const tab = this.cache.get(tabId)
    if (!tab) return null
    for (const leaf of leaves(tab.tree)) {
      if (leaf.paneKind === 'view' && leaf.viewKind === viewKind) {
        return { tabId, paneId: leaf.id }
      }
    }
    return null
  }

  /** Split a view pane in beside a SPECIFIC pane (the agent's own pane), in
   *  whatever tab contains it. The precise form of splitViewIntoActiveTab used
   *  when we know exactly which pane asked. Returns null if the pane is gone. */
  splitViewBesidePane(
    tabId: string,
    besidePaneId: string,
    viewKind: string,
    viewState: Record<string, unknown>,
    direction: SplitDirection = 'right',
  ): { tabId: string; paneId: string } | null {
    const tab = this.cache.get(tabId)
    if (!tab) return null
    if (!leaves(tab.tree).some((l) => l.id === besidePaneId)) return null
    const newPaneId = randomUUID()
    const branchId = randomUUID()
    const newTree = splitPaneInTree(
      tab.tree,
      besidePaneId,
      direction,
      newPaneId,
      newPaneId, // sessionId placeholder — view panes have no PTY
      branchId,
      { paneKind: 'view', viewKind, viewState },
    )
    const next: TabRow = { ...tab, tree: newTree, activePaneId: newPaneId }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
    return { tabId: next.id, paneId: newPaneId }
  }

  /** Patch a view-pane leaf's `viewState`. Shallow merge; pass an empty
   *  object to no-op. Broadcasts `tab:changed` so the renderer re-renders.
   *  No effect on non-view leaves. */
  updateViewState(tabId: string, paneId: string, patch: Record<string, unknown>): void {
    const tab = this.cache.get(tabId)
    if (!tab) return
    const leaf = leaves(tab.tree).find((l) => l.id === paneId)
    if (!leaf || leaf.paneKind !== 'view') return
    const merged = { ...(leaf.viewState ?? {}), ...patch }
    const nextTree = updateLeaf(tab.tree, paneId, { viewState: merged })
    if (nextTree === tab.tree) return
    const next: TabRow = { ...tab, tree: nextTree }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
  }

  stopClaudeDetectionSweep(): void {
    if (this.sweepHandle) {
      clearInterval(this.sweepHandle)
      this.sweepHandle = null
    }
    if (this.shellAgentHandle) {
      clearInterval(this.shellAgentHandle)
      this.shellAgentHandle = null
    }
  }

  // ── 201: shell panes running an agent (shell-agent-promotion.ts) ──────────

  private shellAgentHandle: NodeJS.Timeout | null = null
  private shellAgentTicking = false
  private readonly shellAgentPromoter = new ShellAgentPromoter()

  /** One process-table observation per tick while a shell or promoted pane is live.
   * Windows limits background discovery to once per ten seconds. */
  startShellAgentPromotion(intervalMs = process.platform === 'win32' ? 10_000 : 1_000): void {
    if (this.shellAgentHandle) return
    this.shellAgentHandle = setInterval(() => { void this.shellAgentTick() }, intervalMs)
  }

  /** Exposed for tests; the interval calls it. */
  async shellAgentTick(): Promise<void> {
    if (this.shellAgentTicking) return
    this.shellAgentTicking = true
    try {
      const watched: Array<{ tabId: string; leaf: LeafNode; pid: number }> = []
      for (const tab of this.cache.values()) {
        for (const leaf of leaves(tab.tree)) {
          if (!watchesLeaf(leaf)) continue
          const pid = ptyManager.getPid(leaf.sessionId)
          if (pid) watched.push({ tabId: tab.id, leaf, pid })
        }
      }
      if (!watched.length) return
      const seen = await shellAgentObservations(watched.map((w) => w.pid))
      if (!seen) return
      for (const { tabId, leaf, pid } of watched) {
        const observation = seen.get(pid)
        const to = observation ? this.shellAgentPromoter.observe(leaf, observation) : null
        if (to) this.setLeafAgentKind(tabId, leaf.id, leaf.sessionId, to)
      }
    } catch (err) {
      logger.debug(`shell-agent promotion tick failed: ${err}`)
    } finally {
      this.shellAgentTicking = false
    }
  }

  /** Promote a shell pane to the agent running in it (it keeps its tab, project and group), or demote a promoted pane
   *  back to a shell. The PTY session changes kind with it, so the pane has an agent state (booting first), passes
   *  the input gate and counts against the budget. Its conversation id is detected as for any agent pane. */
  setLeafAgentKind(tabId: string, paneId: string, ptySessionId: string, kind: PaneAgentKind): void {
    const tab = this.cache.get(tabId)
    const leaf = tab ? leaves(tab.tree).find((l) => l.id === paneId) : undefined
    // A tick that read an older PTY must not rewrite its successor.
    if (!tab || !leaf || leaf.sessionId !== ptySessionId) return
    const patch: Partial<LeafNode> = kind === 'shell'
      // A shell again: no conversation to resume on restart, nothing to promote from.
      ? { paneKind: 'shell', promotedFrom: undefined, claudeSessionId: undefined, codexSessionId: undefined, codexRolloutPath: undefined, codexSessionSource: undefined, ...this.demotionTitle(leaf) }
      : { paneKind: kind, ...this.promotionIdentity(leaf), ...(kind === 'claude' ? { codexSessionId: undefined, codexRolloutPath: undefined, codexSessionSource: undefined } : { claudeSessionId: undefined }) }
    const nextTree = updateLeaf(tab.tree, paneId, patch)
    if (nextTree === tab.tree) return
    const next: TabRow = { ...tab, tree: nextTree }
    this.cache.set(next.id, next)
    ptyManager.setSessionKind(ptySessionId, kind)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
    logger.info(`[shell-agent] pane ${paneId} ${kind === 'shell' ? 'demoted to shell' : `promoted to ${kind}`}`)
    // A codex pane titles itself once per pane; a pane that changes what runs in it is titled afresh.
    this.forgetCodexTitle(paneId)
    if (kind === 'shell') this.syncTabTitleFromPanes(tabId)
    else this.retitlePromotedTab(tabId, paneId, leaf)
    if (kind === 'claude') this.scheduleClaudeSessionDetection(tabId, paneId, ptySessionId, leaf.cwd ?? tab.cwd)
    else if (kind === 'codex') this.scheduleCodexSessionDetection(tabId, paneId, ptySessionId, leaf.cwd ?? tab.cwd)
  }

  /** 211: a promoted pane is an agent like any spawned one: the same identity pipeline (allocateAgentName) names it,
   *  unless it already has an identity (a re-promotion keeps its name, a Lead role survives). The shell's title (its
   *  prompt) is held for demotion and never names the agent: until the conversation's title is read the pane has no
   *  title of its own, and its identity stands in. A provider switch (claude → codex) keeps the held shell title. */
  private promotionIdentity(leaf: LeafNode): Partial<LeafNode> {
    const first = leaf.promotedFrom !== 'shell'
    return {
      promotedFrom: 'shell',
      title: undefined,
      ...(first ? { shellTitle: leaf.title } : {}),
      ...(leaf.agentIdentity ? {} : { agentIdentity: this.allocateAgentName() }),
    }
  }

  /** 211c: the human picked a conversation for a shell pane (Home's "Resume" on a Lead with no agent running): the pane
   *  becomes that conversation's Claude agent, in place. It keeps its tab, group, place and identity like any promoted
   *  pane (promotedFrom 'shell': its shell title comes back when claude exits). The caller has checked that the shell
   *  holds its terminal and that the conversation is this project's. Refused, and nothing changes, when the pane is
   *  not a live shell or another pane already owns the conversation. */
  resumeConversationInShellPane(tabId: string, paneId: string, conversation: { sessionId: string; title: string; accountProfileId: string }): { ok: true; sessionId: string } | { ok: false; error: string } {
    const tab = this.cache.get(tabId)
    const leaf = tab ? leaves(tab.tree).find((l) => l.id === paneId) : undefined
    if (!tab || !leaf) return { ok: false, error: 'pane not found' }
    if ((leaf.paneKind ?? 'shell') !== 'shell' || leaf.archived || leaf.restoring || leaf.signInFor) return { ok: false, error: 'the pane is no longer a live shell' }
    try {
      this.assertProviderRootSpawn({ provider: 'claude', root: conversation.sessionId }, paneId)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
    // Checked before the shell is touched: a conversation that cannot resume here leaves the pane exactly as it was.
    const cwd = leaf.cwd ?? tab.cwd
    const projectsDir = accountStore().projectsDirFor(conversation.accountProfileId)
    if (!projectsDir || !ensureSessionResumableFromCwd(cwd, conversation.sessionId, projectsDir)) {
      return { ok: false, error: `that conversation cannot be resumed from ${cwd}` }
    }
    const agent: LeafNode = {
      ...leaf, ...this.promotionIdentity(leaf),
      paneKind: 'claude', claudeSessionId: conversation.sessionId, accountProfileId: conversation.accountProfileId,
      codexSessionId: undefined, codexRolloutPath: undefined, title: conversation.title.slice(0, 60),
    }
    try {
      ptyManager.kill(leaf.sessionId)
    } catch (err) {
      logger.debug(`resumeConversationInShellPane: kill of ${leaf.sessionId} failed (likely gone): ${err}`)
    }
    let sessionId: string
    try {
      // strictResume: this conversation or nothing; never a fresh claude the human did not ask for.
      sessionId = this.spawnLeafPty(tab, agent, { strictResume: true })
    } catch (err) {
      // The shell is gone and the agent did not start: the pane shows its error card and Retry resumes the conversation.
      const failed: TabRow = { ...tab, tree: updateLeaf(tab.tree, paneId, { ...agent, spawnFailed: true, spawnError: accountSpawnReason(err) }) }
      this.commitTab(failed)
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
    const next: TabRow = { ...tab, tree: updateLeaf(tab.tree, paneId, { ...agent, ...this.respawnIdentity(agent, sessionId) }) }
    this.commitTab(next)
    this.forgetCodexTitle(paneId)
    this.syncTabTitleFromPanes(tabId)
    // 451 r5: the human's pick (Home's Resume picker is the only caller) is human demand from its first trigger, like a
    // reveal: never a background wake the memory gate or earlier background waiters could hold; the new PTY has no
    // renderer visibility report yet to say so.
    ptyManager.triggerDeferredAutoCommand?.(sessionId, false, 'human')
    logger.info(`[lead-resume] pane ${paneId} resumes conversation ${conversation.sessionId}`)
    return { ok: true, sessionId }
  }

  /** 211: a demoted pane is the shell it was: its held shell title comes back. The identity stays on the leaf, unused
   *  by a shell, so the next promotion is the same named agent. */
  private demotionTitle(leaf: LeafNode): Partial<LeafNode> {
    return { title: leaf.shellTitle, shellTitle: undefined }
  }

  /** 211: the tab stops wearing the shell's prompt the moment its pane is an agent: the agent's name stands in until
   *  the conversation's own title arrives (maybeTitleClaudeFromConversation / maybeAutoTitleCodexPane). A tab titled
   *  anything else (a human's name, another agent's work) is left alone. */
  private retitlePromotedTab(tabId: string, paneId: string, before: LeafNode): void {
    const tab = this.cache.get(tabId)
    const leaf = this.findLeaf(tabId, paneId)
    if (!tab || !leaf?.agentIdentity) return
    const wearsShell = isShellPromptTitle(tab.title) || (!!before.title && stableTitleKey(tab.title) === stableTitleKey(before.title))
    if (wearsShell) this.applyTerminalTitle(tabId, (leaf.userTitle || leaf.agentIdentity.name).slice(0, 40))
  }

  /** 211: name a claude pane by its CONVERSATION where its terminal title cannot be trusted to: a pane promoted from a
   *  shell (the shell's words are its title until Claude's reach it, and Claude may never repaint one), or any claude
   *  pane still wearing a shell prompt. Re-read on every sweep, because the conversation's title follows the work;
   *  written only when the words change, so the sweep costs a tail read and no tab churn. */
  private maybeTitleClaudeFromConversation(tabId: string, paneId: string): Promise<void> {
    return this.titleWork.run(`claude:${paneId}`, () => this.readTitleClaudeFromConversation(tabId, paneId))
  }

  private async readTitleClaudeFromConversation(tabId: string, paneId: string): Promise<void> {
    const leaf = this.findLeaf(tabId, paneId)
    if (!leaf || leaf.paneKind !== 'claude' || !leaf.claudeSessionId || leaf.archived) return
    if (leaf.promotedFrom !== 'shell' && !isShellPromptTitle(leaf.title)) return
    const conversation = leaf.claudeSessionId
    let title: string | null
    try {
      title = await readClaudeConversationTitleForId(conversation)
    } catch (err) {
      logger.debug(`conversation title read failed for ${paneId}: ${err}`)
      return
    }
    const now = this.findLeaf(tabId, paneId)
    // The pane may have been demoted, re-bound or respawned while the file was read.
    if (!title || isRoleGuideTitle(title) || !now || now.paneKind !== 'claude' || now.claudeSessionId !== conversation) return
    if (now.title && stableTitleKey(now.title) === stableTitleKey(title)) return
    this.setPaneTitle(tabId, paneId, title.slice(0, 60))
  }

  // ── Reads (called from IPC handlers; no events fired) ──────────────────

  /** Every leaf paneId across every cached tab. Used by the scrollback
   *  journal to prune orphan files on boot. */
  listAllPaneIds(): string[] {
    const ids: string[] = []
    for (const tab of this.cache.values()) {
      for (const leaf of leaves(tab.tree)) ids.push(leaf.id)
    }
    return ids
  }

  list(): TabRow[] {
    return Array.from(this.cache.values())
  }

  get(id: string): TabRow | undefined {
    return this.cache.get(id)
  }

  snapshot(): TabSnapshot {
    const tabs: Record<string, TabRow> = {}
    for (const [id, t] of this.cache) tabs[id] = t
    const tabsByDomain: Record<string, string[]> = {}
    for (const [k, list] of this.byDomain) tabsByDomain[k] = [...list]
    const activeTabByDomain: Record<string, string | null> = {}
    for (const [k, v] of this.activeByDomain) activeTabByDomain[k] = v
    return { tabs, tabsByDomain, activeTabByDomain }
  }

  // ── Mutations ───────────────────────────────────────────────────────────
  // Every mutation: (1) updates the in-memory cache, (2) writes the row to
  // SQLite, (3) broadcasts a tab:changed event. Order matters — we write
  // before broadcasting so renderers fetching state see the new row.

  /** Next free position within a domain: max(existing positions)+1, not the
   *  list length. After a middle tab is closed the length no longer equals the
   *  highest position, so length-based inserts collided with a surviving tab
   *  and `init()` (order by position) could shuffle tabs across a restart. */
  private nextPosition(key: string): number {
    let max = -1
    for (const id of this.byDomain.get(key) ?? []) {
      const p = this.cache.get(id)?.position
      if (typeof p === 'number' && p > max) max = p
    }
    return max + 1
  }

  /** 441 r2: does this pane still exist — live, asleep or archived in a tab, or in a closed tab that can be reopened?
   *  A pane that is none of these is deleted for good (its "Allow for this agent" rules go with it). */
  paneKnown(paneId: string): boolean {
    for (const tab of [...this.cache.values(), ...this.recentlyClosed]) if (leaves(tab.tree).some((l) => l.id === paneId)) return true
    return false
  }

  /** 717: the pane is there and not archived (undo-close snapshots count): it may be running or start in place. */
  paneAwake(paneId: string): boolean {
    for (const tab of [...this.cache.values(), ...this.recentlyClosed]) if (leaves(tab.tree).some((l) => l.id === paneId && !l.archived)) return true
    return false
  }

  /** 611/717: the folders a worker-tree reclaim must leave, undo-close snapshots included. No state is changed. */
  reclaimPaneCwds(openParties: ReadonlySet<string>): string[] {
    return reclaimCwds([...this.cache.values(), ...this.recentlyClosed].map((tab) => ({ cwd: tab.cwd, leaves: leaves(tab.tree).map((l) => ({ id: l.id, cwd: l.cwd, archived: !!l.archived })) })), openParties)
  }

  /** Reserve across projects and undo-close snapshots, including existing human names. */
  private allocateAgentName(role?: string, person?: string): NonNullable<LeafNode['agentIdentity']> {
    const occupied: string[] = []
    for (const tab of [...this.cache.values(), ...this.recentlyClosed]) {
      occupied.push(tab.title)
      for (const leaf of leaves(tab.tree)) {
        occupied.push(leaf.agentIdentity?.name ?? '', leaf.userTitle ?? '', leaf.title ?? '')
      }
    }
    return allocateAgentIdentity(occupied, role, person)
  }

  /** Create a new tab with one initial leaf wrapping `sessionId`. */
  addTab(params: {
    sessionId: string
    domainId: string | null
    cwd: string
    title: string
    paneKind?: PaneKind
    /** Explicit configured role; unknown roles use the neutral Agent label. */
    agentRole?: string
    model?: string
    /** Explicit person from the assignment, subject to collision reservation. */
    agentName?: string
    /** Who set `agentRole`: 'user' when the caller assigned it explicitly
     *  (`openClaudePane({lead:true})`), so a Lead role is durable Leadership
     *  evidence. Default 'automatic'. */
    agentSource?: 'automatic' | 'user'
    tabId?: string
    paneId?: string
    colorId?: string
    /** Layout region — 'right' docks the tab in the right-side panel
     *  (alongside file previews) instead of the main grid. */
    region?: string
    /** For a region tab: the MAIN tab whose dock it belongs to. */
    ownerTabId?: string
    /** When the caller knows which Claude conversation this pane is attached
     *  to (e.g. the autocommand contains `--resume <id>`), pass it here so
     *  we persist it at creation time. Without this, the lsof-based detection
     *  sweep races and can converge multiple panes onto the same session id
     *  when they spawn into the same cwd. */
    claudeSessionId?: string
    /** Codex analog of claudeSessionId — pass when the autocommand contains
     *  `codex resume <id>` so the leaf is stamped at creation instead of
     *  waiting on post-spawn rollout detection. */
    antigravitySessionId?: string
    codexSessionId?: string
    /** Fleet membership stamped at creation (chief spawning a linked worker). */
    fleetId?: string
    fleetRole?: 'chief' | 'worker'
    /** 505: the Fable lead this Opus approvals helper serves (persisted on the leaf; only approval-helper-host sets it). */
    approvalHelperFor?: string
    /** GAPS 10: the agent pane that asked for this one (persisted on the leaf). */
    spawnedByPaneId?: string
    graphRun?: TabRow['graphRun']
    /** Background workers must not change the human's selection or recents. */
    activate?: boolean
    /** 480: Workspace or an agent opened this pane (a lane's standing reviewer, a role's successor). Like a pane with a
     *  `spawnedByPaneId`, it is not the human opening it: no "you engaged here" stamp. */
    openedBy?: 'agent'
    /** A plain sign-in pane for this account profile (see LeafNode.signInFor). */
    signInFor?: string
    /** Bind the pane to a perma-agent definition (LeafNode.permaAgentId). */
    permaAgentId?: string
    /** 435: the pane's own worktree, or why it shares the checkout (LeafNode.isolation). */
    isolation?: LeafNode['isolation']
    /** 727: the branch a fresh Codex spawn found checked out in its linked worktree (LeafNode.codexTrustedBranch). */
    codexTrustedBranch?: LeafNode['codexTrustedBranch']
  }): TabRow {
    // 435 S3 r2: no pane is ever made in a worker tree being removed (worker-trees/lock.ts; synchronous, so a pane made
    // before the mark is seen by the removal's last pane read and one after it is refused here).
    assertTreeFree(params.cwd)
    const tabId = params.tabId ?? randomUUID()
    const paneId = params.paneId ?? randomUUID()
    const key = keyFor(params.domainId)

    // Bind the scrollback journal to the just-spawned PTY now that we own its
    // persistent paneId — the create path spawns the PTY before this id exists,
    // so without this the pane would journal nothing until the next restart.
    if (params.paneKind !== 'view') {
      ptyManager.attachJournal(params.sessionId, paneId)
    }

    const existingColors = (this.byDomain.get(key) ?? [])
      .map((id) => this.cache.get(id)?.colorId)
      .filter((c): c is string => !!c)
    const colorId = params.colorId ?? pickFreshColor(existingColors)

    // Prefer the caller-supplied id (parsed from `--resume <id>`), else the
    // id HW assigned at spawn via `claude --session-id` (the modern path).
    const claudeSessionId =
      params.claudeSessionId ??
      (params.paneKind === 'claude'
        ? (ptyManager.getAssignedClaudeSessionId(params.sessionId) ?? undefined)
        : undefined)

    // 577: the record follows a Claude that was moved out of home; its conversation is kept under the folder it ran in.
    const startedIn = ptyManager.claudeMovedTo?.(params.sessionId) ?? params.cwd
    const tab: TabRow = {
      id: tabId,
      domainId: params.domainId,
      title: params.title,
      cwd: startedIn,
      tree: makeLeaf(paneId, params.sessionId, {
        paneKind: params.paneKind,
        model: params.model,
        approvalHelperFor: params.approvalHelperFor,
        agentIdentity: isAgentKind(params.paneKind)
          ? { ...this.allocateAgentName(params.agentRole, params.agentName), source: params.agentSource ?? 'automatic' }
          : undefined,
        cwd: startedIn,
        claudeSessionId,
        antigravitySessionId: params.antigravitySessionId,
        codexSessionId: params.codexSessionId,
        accountProfileId: params.paneKind === 'claude' ? ptyManager.getAccountProfileId?.(params.sessionId) ?? undefined : undefined,
        accountPlacement: params.paneKind === 'claude' ? ptyManager.getAccountPlacement?.(params.sessionId) ?? undefined : undefined,
        fleetId: params.fleetId,
        fleetRole: params.fleetId ? params.fleetRole ?? 'worker' : undefined,
        ...(params.spawnedByPaneId ? { spawnedByPaneId: params.spawnedByPaneId } : {}),
        ...(params.signInFor ? { signInFor: params.signInFor } : {}),
        ...(params.permaAgentId ? { permaAgentId: params.permaAgentId } : {}),
        ...(params.isolation ? { isolation: params.isolation } : {}),
        ...(params.codexTrustedBranch ? { codexTrustedBranch: params.codexTrustedBranch } : {}),
      }),
      activePaneId: paneId,
      position: this.nextPosition(key),
      colorId,
      userRenamed: false,
      region: params.region,
      ownerTabId: params.ownerTabId,
      graphRun: params.graphRun,
    }

    this.cache.set(tabId, tab)
    const list = this.byDomain.get(key) ?? []
    list.push(tabId)
    this.byDomain.set(key, list)
    // Persist active tab too — earlier this only updated the in-memory map,
    // so a "+ New Tab" wouldn't be remembered across restart.
    if (params.activate !== false) this.setActiveByDomain(key, tabId)

    this.persist(tab)
    broadcastTabChange(tabId, 'added')
    // Opening an agent counts as engaging with it — see markTabOpened. 480: only when the HUMAN opened it. An agent's
    // openClaudePane stamped its worker as "you typed here" at the minute it was briefed, a 24 h archive keep: on 24 Oct
    // the agent (2), the agent (2) and every lane reviewer the lead had spawned were kept by it.
    if (params.activate !== false && !params.spawnedByPaneId && params.openedBy !== 'agent' && (params.paneKind === 'claude' || params.paneKind === 'codex')) {
      this.markTabOpened(tabId)
    }
    if (params.paneKind === 'claude' && !claudeSessionId) {
      // Only fall back to detection when we have NO id at all — neither
      // caller-supplied nor spawn-assigned. Rare now (manual `claude` in a
      // shell pane the user then promoted). The lsof sweep races on
      // multiple Claudes per cwd; the --session-id path above avoids it.
      this.scheduleClaudeSessionDetection(tabId, paneId, params.sessionId, params.cwd)
    } else if (params.paneKind === 'codex' && !params.codexSessionId) {
      // Codex has no spawn-assigned id (no --session-id flag), so a fresh
      // codex pane ALWAYS needs post-spawn detection; only an explicit
      // `codex resume <id>` caller (api-server) skips it.
      this.scheduleCodexSessionDetection(tabId, paneId, params.sessionId, params.cwd)
    }
    // 505: a Fable lead (openClaudePane lead:true) gets its one Opus approvals helper; the attach re-checks membership.
    if (params.paneKind === 'claude' && params.agentSource === 'user' && /lead/i.test(params.agentRole ?? '') && isFable(params.model)) {
      void import('./approval-helper-host').then(h => h.attachApprovalHelper(paneId)).catch(() => {})
    }
    return tab
  }

  /** Split a pane within an existing tab, attaching a new leaf with `newSessionId`. */
  splitPane(params: {
    tabId: string
    paneId: string
    direction: SplitDirection
    newSessionId: string
    newPaneKind?: PaneKind
    agentRole?: string
    /** Explicit person from the assignment, subject to collision reservation. */
    agentName?: string
    newCwd?: string
    newPaneId?: string
    branchId?: string
    /** Caller-known provider root, stamped before asynchronous discovery. */
    claudeSessionId?: string
    antigravitySessionId?: string
    codexSessionId?: string
  }): TabRow | null {
    const tab = this.cache.get(params.tabId)
    if (!tab) return null
    // 435 S3 r3 (Quill Z., F2): a split never binds a pane to a worker tree being removed.
    assertTreeFree(params.newCwd ?? tab.cwd)
    const newPaneId = params.newPaneId ?? randomUUID()
    const branchId = params.branchId ?? randomUUID()
    // Bind the scrollback journal to the just-spawned PTY now that we own its
    // persistent paneId (the split spawns the PTY before this id exists).
    if (params.newPaneKind !== 'view') {
      ptyManager.attachJournal(params.newSessionId, newPaneId)
    }
    // Resume PTYs have no fresh assigned ID. Persist the caller-known root
    // immediately so archival before discovery cannot lose canonical identity.
    const assignedSid =
      params.newPaneKind === 'claude'
        ? (params.claudeSessionId ?? ptyManager.getAssignedClaudeSessionId(params.newSessionId) ?? undefined)
        : undefined
    const newTree = splitPaneInTree(
      tab.tree,
      params.paneId,
      params.direction,
      newPaneId,
      params.newSessionId,
      branchId,
      {
        paneKind: params.newPaneKind,
        agentIdentity: isAgentKind(params.newPaneKind) ? this.allocateAgentName(params.agentRole, params.agentName) : undefined,
        cwd: ptyManager.claudeMovedTo?.(params.newSessionId) ?? params.newCwd ?? tab.cwd,
        claudeSessionId: assignedSid,
        antigravitySessionId: params.antigravitySessionId,
        codexSessionId: params.codexSessionId,
        accountProfileId: params.newPaneKind === 'claude' ? ptyManager.getAccountProfileId?.(params.newSessionId) ?? undefined : undefined,
        accountPlacement: params.newPaneKind === 'claude' ? ptyManager.getAccountPlacement?.(params.newSessionId) ?? undefined : undefined,
      },
    )
    const next: TabRow = { ...tab, tree: newTree, activePaneId: newPaneId }
    this.cache.set(next.id, next)
    this.persist(next)
    // A split that adds an agent pane is the human opening an agent.
    if (params.newPaneKind === 'claude' || params.newPaneKind === 'codex') {
      this.markTabOpened(next.id)
    }
    broadcastTabChange(next.id, 'updated')
    if (params.newPaneKind === 'claude' && !assignedSid) {
      // Infer only when neither a caller-known nor a spawn-assigned root exists.
      this.scheduleClaudeSessionDetection(
        next.id,
        newPaneId,
        params.newSessionId,
        params.newCwd ?? tab.cwd,
      )
    } else if (params.newPaneKind === 'codex' && !params.codexSessionId) {
      // Codex never has a spawn-assigned id — always detect post-spawn.
      this.scheduleCodexSessionDetection(
        next.id,
        newPaneId,
        params.newSessionId,
        params.newCwd ?? tab.cwd,
      )
    }
    return next
  }

  /** Close a pane. If it was the last pane, removes the tab. Returns the
   *  resulting tab (or null if the tab was removed). Also kills any PTYs
   *  that were associated with leaves no longer in the tree. */
  closePane(tabId: string, paneId: string): TabRow | null {
    const tab = this.cache.get(tabId)
    if (!tab) return null
    this.rememberPaneConversations(tab)
    const beforeLeaves = leaves(tab.tree)
    const closedLeaf = beforeLeaves.find((l) => l.id === paneId)
    const nextTree = closePaneInTree(tab.tree, paneId)

    if (nextTree === null) {
      // Last pane → remove tab and kill its PTYs
      this.removeTab(tabId)
      return null
    }

    if (closedLeaf) {
      this.releaseParkedInbox(closedLeaf.id, null)
      ptyManager.kill(closedLeaf.sessionId)
      // Drop ✦ markers on any tasks that were attached to this pane.
      clearClaudePaneRef(closedLeaf.id)
      // The pane is permanently gone — drop its scrollback journal so
      // it doesn't linger on disk. (Tab moves / merges reuse paneIds
      // and never reach closePane.)
      dropScrollback(closedLeaf.id)
      this.forgetCodexTitle(closedLeaf.id)
      this.lastDetectProbe.delete(closedLeaf.id)
    }

    const remainingPanes = leaves(nextTree).map((l) => l.id)
    const newActive = remainingPanes.includes(tab.activePaneId)
      ? tab.activePaneId
      : remainingPanes[0]
    const next: TabRow = { ...tab, tree: nextTree, activePaneId: newActive }
    this.cache.set(next.id, next)
    try { if (closedLeaf && isAgentKind(closedLeaf.paneKind)) this.scratchGcTrigger?.('pane-closed') } catch { /* advisory */ }
    if (closedLeaf && isAgentKind(closedLeaf.paneKind)) this.notePaneGone('pane-closed')
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
    return next
  }

  /**
   * Flag a leaf as exited rather than removing it from the tree. Called when an
   * agent (Claude/Codex) pane's PTY dies *abnormally* (e.g. ConPTY crashing
   * under a window-resize storm). Collapsing such a pane out — and, for the
   * tab's last pane, dropping the whole tab — silently destroys a resumable
   * conversation. Instead we set `spawnFailed` so the renderer shows the
   * in-place "Retry" UI (which re-runs `claude --resume`). The PTY is already
   * dead, so nothing is killed and the scrollback journal is kept for replay.
   *
   * Returns the updated tab, or null if the tab/pane is gone.
   */
  markPaneExited(tabId: string, paneId: string): TabRow | null {
    const tab = this.cache.get(tabId)
    if (!tab) return null
    const leaf = leaves(tab.tree).find((l) => l.id === paneId)
    if (!leaf) return null
    if (leaf.spawnFailed) return tab // already flagged — nothing to do
    const nextTree = updateLeaf(tab.tree, paneId, { spawnFailed: true })
    const next: TabRow = { ...tab, tree: nextTree }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
    return next
  }

  /**
   * Set the split ratio of the branch that directly parents `paneId`.
   * `ratio` is the fraction (0..1) given to the side `paneId` is on —
   * i.e. setPaneSize(pane, 0.3) makes that pane 30% of its immediate
   * split. Persists `BranchNode.splitRatio` so it survives restart and
   * lets agents proportion the layout (e.g. Preview at 30%, terminals
   * at 70%). No-op if the pane is the tab's sole leaf (no parent branch).
   */
  setPaneSize(tabId: string, paneId: string, ratio: number): TabRow | null {
    const tab = this.cache.get(tabId)
    if (!tab) return null
    const clamped = Math.max(0.1, Math.min(0.9, ratio))
    let changed = false
    function recurse(node: SplitNode): SplitNode {
      if (node.kind === 'leaf') return node
      // Is paneId a direct child leaf of this branch?
      const aIsTarget = node.a.kind === 'leaf' && node.a.id === paneId
      const bIsTarget = node.b.kind === 'leaf' && node.b.id === paneId
      if (aIsTarget || bIsTarget) {
        // splitRatio is always the fraction for child `a`. If the target
        // is `b`, store the complement.
        const next = aIsTarget ? clamped : 1 - clamped
        if (node.splitRatio !== next) {
          changed = true
          return { ...node, splitRatio: next }
        }
        return node
      }
      const a = recurse(node.a)
      const b = recurse(node.b)
      if (a === node.a && b === node.b) return node
      return { ...node, a, b }
    }
    const nextTree = recurse(tab.tree)
    if (!changed) return tab
    const next: TabRow = { ...tab, tree: nextTree }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
    return next
  }

  /** Persist a branch's split ratio by branch id. Called by the renderer
   *  when the user drags a resize handle, so manual sizing survives
   *  restart (previously react-resizable-panels only saved to localStorage,
   *  which didn't round-trip through our DB-backed tree). `ratioA` is the
   *  fraction given to child `a` (0..1). */
  setBranchSplitRatio(tabId: string, branchId: string, ratioA: number): void {
    const tab = this.cache.get(tabId)
    if (!tab) return
    const clamped = Math.max(0.05, Math.min(0.95, ratioA))
    let changed = false
    function recurse(node: SplitNode): SplitNode {
      if (node.kind === 'leaf') return node
      if (node.id === branchId) {
        if (node.splitRatio !== clamped) {
          changed = true
          return { ...node, splitRatio: clamped, a: recurse(node.a), b: recurse(node.b) }
        }
        return node
      }
      const a = recurse(node.a)
      const b = recurse(node.b)
      if (a === node.a && b === node.b) return node
      return { ...node, a, b }
    }
    const nextTree = recurse(tab.tree)
    if (!changed) return
    const next: TabRow = { ...tab, tree: nextTree }
    this.cache.set(next.id, next)
    this.persist(next)
    // No broadcast — the renderer already has the new size visually (it
    // drove the drag). Broadcasting would cause a remount mid-drag.
  }

  /** Remove a tab entirely. Kills all PTYs in its tree. */
  removeTab(tabId: string): void {
    const tab = this.cache.get(tabId)
    if (!tab) return

    this.rememberPaneConversations(tab)

    // Snapshot for undo BEFORE we tear anything down. The tree (with each
    // leaf's paneKind, cwd, and claudeSessionId) is all reopenLastClosed needs
    // to rebuild the tab and resume conversations — the dead PTY sessionIds are
    // replaced on reopen. TabRow objects are treated immutably elsewhere, so
    // holding the reference is safe.
    this.recentlyClosed.push(tab)
    if (this.recentlyClosed.length > TabStore.MAX_RECENTLY_CLOSED) this.recentlyClosed.shift()

    for (const leaf of leaves(tab.tree)) {
      this.releaseParkedInbox(leaf.id, null)
      ptyManager.kill(leaf.sessionId)
      clearClaudePaneRef(leaf.id)
      this.forgetCodexTitle(leaf.id)
    }

    const key = keyFor(tab.domainId)
    this.cache.delete(tabId)
    this.dirtyTabs.delete(tabId)
    const list = (this.byDomain.get(key) ?? []).filter((id) => id !== tabId)
    this.byDomain.set(key, list)
    if (this.activeByDomain.get(key) === tabId) {
      this.setActiveByDomain(key, list[list.length - 1] ?? null)
    }

    getDb().delete(terminalTabs).where(eq(terminalTabs.id, tabId)).run()
    broadcastTabChange(tabId, 'removed')
    // 389: a tab closed with its last agent pane (closePane's last-pane path lands here too).
    if (leaves(tab.tree).some((l) => isAgentKind(l.paneKind))) this.notePaneGone('pane-closed')
  }

  /** Reopen the most-recently-closed tab: re-inserts it and respawns every
   *  pane's PTY (claude panes resume via their preserved claudeSessionId, the
   *  same path boot-restore uses). Returns the reopened tab's id + domain so
   *  the renderer can navigate to it, or null if nothing's on the undo stack. */
  reopenLastClosed(): { tabId: string; domainId: string | null } | null {
    const tab = this.recentlyClosed.pop()
    if (!tab) return null

    // Respawn non-view leaves, mirroring restoreLeafSessions. Pane ids and the
    // tree shape are preserved; only the ephemeral PTY sessionId changes.
    const nextTree = mapLeaves(tab.tree, (leaf) => {
      if (leaf.paneKind === 'view') return leaf
      try {
        const newSessionId = this.spawnLeafPty(tab, leaf)
        return { ...leaf, ...this.respawnIdentity(leaf, newSessionId) }
      } catch (err) {
        logger.error(`reopenLastClosed: failed to respawn pane ${leaf.id}`, err)
        return { ...leaf, spawnFailed: true, spawnError: accountSpawnReason(err) }
      }
    })

    const key = keyFor(tab.domainId)
    const list = this.byDomain.get(key) ?? []
    // Fresh trailing position — the old one may now collide with a tab created
    // or reordered since the close, which would reshuffle the strip on next
    // boot (init() orders by position; ties resolve arbitrarily in SQLite).
    const restored: TabRow = { ...tab, tree: nextTree, position: list.length }
    this.cache.set(restored.id, restored)
    if (!list.includes(restored.id)) list.push(restored.id)
    this.byDomain.set(key, list)
    this.setActiveByDomain(key, restored.id)
    this.persist(restored)
    broadcastTabChange(restored.id, 'added')

    for (const leaf of leaves(nextTree)) {
      if (isAgentKind(leaf.paneKind)) {
        this.scheduleAgentSessionDetection(restored.id, leaf, restored.cwd)
      }
    }
    return { tabId: restored.id, domainId: restored.domainId }
  }

  /** Whether there's a closed tab available to reopen (drives UI enablement). */
  hasRecentlyClosed(): boolean {
    return this.recentlyClosed.length > 0
  }

  /** Replace a tab's entire split tree (used by grid-tile operations).
   *  Any sessionIds in the old tree but not the new are killed. */
  replaceTabTree(tabId: string, newTree: SplitNode, activePaneId: string): TabRow | null {
    const tab = this.cache.get(tabId)
    if (!tab) return null
    // 318: the renderer sends LAYOUT; main owns which PTY a pane holds. A tree the renderer built before a respawn's
    // broadcast reached it names the pane's dead PTY: taken as-is it rebound the pane to that id, dropped its alias
    // history, and killed the live PTY as "removed". A pane that already exists keeps main's session fields.
    const current = new Map(leaves(tab.tree).map((l) => [l.id, l]))
    newTree = mapLeaves(newTree, (leaf) => {
      const mine = current.get(leaf.id)
      if (!mine || (leaf.sessionId === mine.sessionId && leaf.formerSessionIds === mine.formerSessionIds)) return leaf
      const { formerSessionIds: _theirs, ...rest } = leaf
      return { ...rest, sessionId: mine.sessionId, ...(mine.formerSessionIds?.length ? { formerSessionIds: mine.formerSessionIds } : {}) }
    })
    const oldSessions = new Set(leaves(tab.tree).map((l) => l.sessionId))
    const newSessions = new Set(leaves(newTree).map((l) => l.sessionId))
    for (const sid of oldSessions) {
      if (!newSessions.has(sid)) ptyManager.kill(sid)
    }
    const next: TabRow = { ...tab, tree: newTree, activePaneId }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
    return next
  }

  /**
   * Merge a source tab's entire split tree into a target tab as a new split
   * at the given pane. The source tab is removed afterward, but its PTYs are
   * preserved — they're now leaves in the target tree.
   *
   * `placement` picks which side of the target pane the source lands on:
   *   - 'after'  → right of (direction='right') or below (direction='down')
   *   - 'before' → left of (direction='right')  or above (direction='down')
   *
   * Source branchIds are re-keyed so they don't collide with IDs already in
   * the target tree. Leaf paneIds are PRESERVED (they're globally-unique
   * UUIDs) so each moved pane keeps its scrollback journal — re-keying them
   * would orphan the on-disk `<paneId>.log` and leave the live session
   * writing under an id the tree no longer references. PTY sessionIds are
   * untouched — they're owned by ptyManager, not the tree.
   *
   * Returns the updated target tab, or null if either tab is missing or the
   * source === target.
   */
  mergeTabIntoPane(params: {
    sourceTabId: string
    targetTabId: string
    targetPaneId: string
    direction: SplitDirection
    placement: 'before' | 'after'
  }): TabRow | null {
    return batchTabChanges(() => {
      if (params.sourceTabId === params.targetTabId) return null
      const source = this.cache.get(params.sourceTabId)
      const target = this.cache.get(params.targetTabId)
      if (!source || !target) return null

      // Keep leaf paneIds so each moved pane's scrollback journal stays with it;
      // only branch ids need fresh keys to avoid structural collisions.
      const graftedSubtree = rekeySubtree(source.tree, () => randomUUID(), {
        rekeyLeaves: false,
      })
      const nextTree = graftSubtree(
        target.tree,
        params.targetPaneId,
        params.direction,
        graftedSubtree,
        randomUUID(),
        params.placement,
      )

      // First leaf of the grafted subtree becomes the new active pane in target
      // — that's the pane the user just "dropped in".
      const graftedLeaves = leaves(graftedSubtree)
      const newActive = graftedLeaves[0]?.id ?? target.activePaneId

      const next: TabRow = { ...target, tree: nextTree, activePaneId: newActive }
      this.cache.set(next.id, next)
      this.persist(next)
      broadcastTabChange(next.id, 'updated')

      // Re-schedule session-id detection for agent leaves moved here — even if
      // the source had a tracked id, a fresh probe doesn't cost much and
      // catches drift if the conversation rolled over.
      for (const leaf of graftedLeaves) {
        if (isAgentKind(leaf.paneKind)) {
          this.scheduleAgentSessionDetection(next.id, leaf, target.cwd)
        }
      }

      // Drop the source tab from cache + DB without killing its PTYs — they're
      // alive in the target's tree now.
      this.removeTabPreservingPtys(params.sourceTabId)

      return next
    })
  }

  /**
   * Pull a single pane out of its split into a brand-new tab — the inverse of
   * a drag-merge. The pane's live PTY is preserved: the leaf is re-homed into
   * its own tab, not closed, so scrollback and any Claude conversation carry
   * over untouched.
   *
   * No-op (returns null) when the pane is already the sole leaf in its tab —
   * there's nothing to eject. The new tab is appended to the source tab's
   * domain strip and becomes its active tab. The source tab's collapsed tree
   * is broadcast as `updated`.
   *
   * Returns { newTab } for the freshly-created single-pane tab so the renderer
   * can navigate to it, or null if the tab/pane is missing or unsplittable.
   */
  ejectPane(tabId: string, paneId: string): { newTab: TabRow } | null {
    const source = this.cache.get(tabId)
    if (!source) return null
    const allLeaves = leaves(source.tree)
    // Already alone in its tab — nothing to eject.
    if (allLeaves.length <= 1) return null
    const leaf = allLeaves.find((l) => l.id === paneId)
    if (!leaf) return null

    // Remove the leaf from the source tree WITHOUT killing its PTY (unlike
    // closePane) — it's being re-homed. closePaneInTree collapses the now-
    // orphaned parent branch. The length>1 guard means this can't be null.
    const nextSourceTree = closePaneInTree(source.tree, paneId)
    if (nextSourceTree === null) return null

    const remaining = leaves(nextSourceTree).map((l) => l.id)
    const sourceActive = remaining.includes(source.activePaneId)
      ? source.activePaneId
      : remaining[0]
    const shrunkSource: TabRow = {
      ...source,
      tree: nextSourceTree,
      activePaneId: sourceActive,
    }
    this.cache.set(shrunkSource.id, shrunkSource)
    this.persist(shrunkSource)
    broadcastTabChange(shrunkSource.id, 'updated')

    // New tab in the same domain whose tree IS the ejected leaf — it's already
    // a valid single-node tree, so keep its id/sessionId/metadata intact.
    const key = keyFor(source.domainId)
    const newTab: TabRow = {
      id: randomUUID(),
      domainId: source.domainId,
      title: leaf.userTitle || leaf.title || source.title,
      cwd: leaf.cwd ?? source.cwd,
      tree: leaf,
      activePaneId: leaf.id,
      position: (this.byDomain.get(key) ?? []).length,
      colorId: leaf.colorId ?? source.colorId,
      userRenamed: false,
      region: source.region,
    }
    this.cache.set(newTab.id, newTab)
    const list = this.byDomain.get(key) ?? []
    list.push(newTab.id)
    this.byDomain.set(key, list)
    this.setActiveByDomain(key, newTab.id)
    this.persist(newTab)
    broadcastTabChange(newTab.id, 'added')

    // Re-probe the session id for a moved agent leaf — cheap, and catches
    // drift if the conversation rolled over (mirrors mergeTabIntoPane).
    if (isAgentKind(leaf.paneKind)) {
      this.scheduleAgentSessionDetection(newTab.id, leaf, newTab.cwd)
    }

    return { newTab }
  }

  /** Internal: remove a tab from cache + DB but leave its PTYs running.
   *  Used by mergeTabIntoPane after PTYs have been re-homed into another tab. */
  private removeTabPreservingPtys(tabId: string): void {
    const tab = this.cache.get(tabId)
    if (!tab) return
    const key = keyFor(tab.domainId)
    this.cache.delete(tabId)
    this.dirtyTabs.delete(tabId)
    const list = (this.byDomain.get(key) ?? []).filter((id) => id !== tabId)
    this.byDomain.set(key, list)
    if (this.activeByDomain.get(key) === tabId) {
      this.setActiveByDomain(key, list[list.length - 1] ?? null)
    }
    getDb().delete(terminalTabs).where(eq(terminalTabs.id, tabId)).run()
    broadcastTabChange(tabId, 'removed')
  }

  /** Set the active tab for a domain in BOTH the in-memory map and the
   *  persisted `domains.last_active_tab_id` column. Centralizes the write so
   *  every mutation path (addTab, close-active fallback, moveTabToDomain,
   *  explicit user click) stays in sync — earlier these wrote only memory
   *  and the DB drifted, so restart restored the wrong tab. Pass `null` to
   *  clear (e.g. closed the last tab in a domain). No-op for the synthetic
   *  GLOBAL key (no domains row to update). */
  private setActiveByDomain(domainKey: string, tabId: string | null): void {
    // A DOCK tab is never the project's active tab. The active tab is what the
    // main area shows and what the right dock is scoped to; letting a preview
    // take that slot blanks the grid (the main area filters region tabs out, so
    // nothing matches) and empties the dock (its owner is the main tab, not
    // itself). It also means an agent's openPreview would yank the human off
    // whatever they were reading — the precise hijack per-tab ownership exists
    // to prevent. createViewPane / openPreviewInRegion still call through here
    // for main-area views; this only refuses the docked ones.
    if (tabId && this.cache.get(tabId)?.region) return
    if (this.activeByDomain.get(domainKey) === tabId) return
    this.activeByDomain.set(domainKey, tabId)
    if (domainKey === GLOBAL_KEY) return
    try {
      getDb()
        .update(domains)
        .set({ lastActiveTabId: tabId })
        .where(eq(domains.id, domainKey))
        .run()
    } catch (err) {
      logger.warn(`failed to persist last active tab for ${domainKey}: ${err}`)
    }
  }

  /**
   * Focus a tab.
   *
   * `source` says WHO did it, and only the human counts as engagement. An agent
   * calling workspace.layout.activateTab moves the view but is not the human
   * looking at something — stamping it reshuffled Recent behind their back and
   * would order boot revival by what the agents did, not by what the human last
   * worked on. Back/forward IS the human navigating, so it stamps; the visit
   * stack it moves within is a renderer concern and never reaches here.
   * Anything without a source is a click (every existing caller).
   */
  setActiveTab(domainId: string | null, tabId: string, source?: string): void {
    const key = keyFor(domainId)
    // Stamp BEFORE the early return: re-activating the tab you are already on
    // (clicking back into it from elsewhere) is still engagement.
    if (source !== 'agent' && source !== 'restore') this.markTabInteraction(tabId)
    if (source !== 'restore') this.focusRestoring(tabId, source !== 'agent')
    if (this.activeByDomain.get(key) === tabId) return
    // Q2 r2 (review 3): a tab an agent brings on screen is not the human's choice (see `shownByAgent`).
    if (source === 'agent') this.agentShownTabs.add(tabId)
    this.setActiveByDomain(key, tabId)
    broadcastTabChange(tabId, 'updated')
  }

  /**
   * Q2 r2 (review 3): tabs an AGENT put on screen (workspace.layout.activateTab, source `agent`) that the human has not
   * chosen or typed in since. A pane on screen there is no human admission for the live-slot queue: an agent opening a
   * tab must not jump its panes ahead of every level (pty-manager `budgetTier`, `setSessionVisible`).
   */
  private agentShownTabs = new Set<string>()

  shownByAgent(sessionId: string): boolean {
    if (!this.agentShownTabs.size) return false
    const found = this.findLeafBySession(sessionId)
    return !!found && this.agentShownTabs.has(found.tabId)
  }

  /** The human chose (or typed in) a tab an agent had put on screen: its waiting agents become his requests now, as a
   *  click on a tab that was not shown would have made them. */
  private humanChoseTab(tab: TabRow): void {
    if (!this.agentShownTabs.delete(tab.id)) return
    for (const leaf of leaves(tab.tree)) if (leaf.sessionId && isAgentKind(leaf.paneKind) && !leaf.archived) ptyManager.humanReveal?.(leaf.sessionId)
  }

  /**
   * Record a pane's fitted geometry on its leaf so a future restore spawns its
   * PTY at ITS OWN size. Persisted (it exists to survive a restart) but written
   * only when the size actually changes, so a resize drag doesn't churn the DB.
   */
  setLeafGeometry(sessionId: string, cols: number, rows: number): void {
    if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols < 2 || rows < 2) return
    const found = this.findLeafBySession(sessionId)
    if (!found) return
    const tab = this.cache.get(found.tabId)
    if (!tab) return
    const leaf = leaves(tab.tree).find((l) => l.id === found.paneId)
    if (!leaf) return
    const c = Math.floor(cols)
    const r = Math.floor(rows)
    if (leaf.cols === c && leaf.rows === r) return
    const nextTree = updateLeaf(tab.tree, found.paneId, { cols: c, rows: r })
    if (nextTree === tab.tree) return
    const next: TabRow = { ...tab, tree: nextTree }
    this.cache.set(next.id, next)
    this.persist(next)
    // Deliberately NO broadcast: this is main-side bookkeeping for the next
    // spawn. A tab:changed per resize frame would have every pane refetch
    // mid-drag.
  }

  /**
   * Stamp "the human engaged with this tab" — typing into one of its panes, or
   * activating it. Throttled: keystrokes arrive at typing speed and each stamp
   * would otherwise dirty the tab and re-serialise its whole tree. A coarse
   * stamp is fine — this only has to ORDER tabs, not time them.
   */
  markTabInteraction(tabId: string, typed = false): void {
    const tab = this.cache.get(tabId)
    if (!tab) return
    this.humanChoseTab(tab)
    const now = Date.now()
    // 516 A: a keystroke also stamps the typed clock, on its own throttle (activating a tab then typing within 20 s).
    const engaged = now - (tab.lastInteractionAt ?? 0) >= TabStore.INTERACTION_THROTTLE_MS
    const keyed = typed && now - (tab.lastTypedAt ?? 0) >= TabStore.INTERACTION_THROTTLE_MS
    if (!engaged && !keyed) return
    const next: TabRow = {
      ...tab,
      ...(engaged ? { lastInteractionAt: now, interactionCount: (tab.interactionCount ?? 0) + 1 } : {}),
      ...(keyed ? { lastTypedAt: now } : {}),
    }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
  }

  /**
   * The human OPENED this pane (new tab, split, or workspace.openClaudePane from no agent pane; 480: an agent's is not).
   * That is at least as strong a signal as typing into it — it is the pane they
   * just asked for — so it enters Recent immediately rather than waiting for
   * keystrokes, and it is seeded above the displacement threshold so it can
   * take an occupied slot on its own.
   *
   * Bypasses the interaction throttle: creation happens once.
   */
  markTabOpened(tabId: string): void {
    const tab = this.cache.get(tabId)
    if (!tab) return
    const next: TabRow = {
      ...tab,
      lastInteractionAt: Date.now(),
      interactionCount: Math.max(
        tab.interactionCount ?? 0,
        TabStore.MIN_INTERACTIONS_TO_DISPLACE,
      ),
    }
    this.cache.set(next.id, next)
    this.persist(next)
  }

  /**
   * Forget which panes were used recently — the "Clear recent" menu item.
   *
   * This clears the INTERACTION RECORD (the stamps and counts), because that is
   * what Recent is: there is no separate list to empty. Say so where the user
   * can see it, since the same record also orders boot revival — cleared panes
   * revive last on the next start rather than in the order they were used.
   * Nothing is closed and no scrollback is touched.
   */
  clearRecentInteractions(): number {
    return batchTabChanges(() => {
      let cleared = 0
      for (const tab of [...this.cache.values()]) {
        if (!tab.lastInteractionAt && !tab.interactionCount) continue
        const next: TabRow = { ...tab, lastInteractionAt: undefined, interactionCount: undefined }
        this.cache.set(next.id, next)
        this.persist(next)
        broadcastTabChange(next.id, 'updated')
        cleared++
      }
      this.recentMembers = []
      return cleared
    })
  }

  /** Same, addressed by the PTY session the user typed into: also the typed clock (516 A). */
  markInteractionBySession(sessionId: string): void {
    const found = this.findLeafBySession(sessionId)
    if (found) this.markTabInteraction(found.tabId, true)
  }

  /**
   * The agent tabs the human most recently ENGAGED with, newest first — the
   * Recent list in the sidebar. Only tabs holding a claude/codex pane qualify
   * (a shell isn't an agent), and only ones actually interacted with: an
   * untouched tab has no stamp and never displaces one the user has used.
   */
  /**
   * The Recent list: recency decides WHO is in it, a stable key decides WHERE
   * each row sits.
   *
   * An MRU-ordered list reshuffles on every interaction, which destroys spatial
   * memory — you reach for the row that was third and it has moved, so you have
   * to re-read the whole list every time. Membership still comes from
   * interaction recency (that part is what makes the list useful), but rows are
   * ORDERED by project then title: stable, and agents of one project collate
   * into a block. Losing "most recent on top" costs little, because the most
   * recent pane is usually the one you are already looking at.
   *
   * Membership also has hysteresis, so the SET does not churn either — see
   * updateRecentMembership.
   */
  listRecentAgentTabs(limit: number): Array<{
    tabId: string
    domainId: string | null
    projectName: string | null
    title: string
    /** N3 (359): a role lead's row is named by its role (`leadRoleTitle`); its last task rides here, for the hover. */
    task?: string
    lastInteractionAt: number
    /** Session ids of this tab's agent panes — the status dot reads these. */
    sessionIds: string[]
  }> {
    const candidates: Array<{ tabId: string; lastInteractionAt: number; interactions: number }> = []
    for (const tab of this.cache.values()) {
      if (!tab.lastInteractionAt) continue
      const hasAgent = leaves(tab.tree).some(
        (l) => l.paneKind === 'claude' || l.paneKind === 'codex',
      )
      if (!hasAgent) continue
      candidates.push({
        tabId: tab.id,
        lastInteractionAt: tab.lastInteractionAt,
        interactions: tab.interactionCount ?? 1,
      })
    }

    const memberIds = this.updateRecentMembership(candidates, Math.max(0, limit))

    const rows = memberIds.flatMap((tabId) => {
      const tab = this.cache.get(tabId)
      if (!tab) return []
      const agentLeaves = leaves(tab.tree).filter(
        (l) => l.paneKind === 'claude' || l.paneKind === 'codex',
      )
      if (agentLeaves.length === 0) return []
      const role = leadRoleTitle(tab)
      return [
        {
          tabId: tab.id,
          domainId: tab.domainId,
          projectName: this.projectNameFor(tab.domainId),
          title: role?.label ?? this.getTabDisplayName(tab.id) ?? tab.title,
          ...(role?.task ? { task: role.task } : {}),
          lastInteractionAt: tab.lastInteractionAt ?? 0,
          sessionIds: agentLeaves.map((l) => l.sessionId),
        },
      ]
    })

    // THE stable order. Never recency — and never the SPINNER: agent titles
    // carry an animated leading glyph while working, so the raw title is a
    // string that changes several times a second. stableTitleKey strips that
    // decoration; without it this "stable" list rearranged itself whenever
    // agents were busy (i.e. exactly while the human typed).
    const key = (r: (typeof rows)[number]) =>
      `${(r.projectName ?? r.domainId ?? '~').toLowerCase()}\u0000${stableTitleKey(r.title)}\u0000${r.tabId}`
    rows.sort((a, b) => key(a).localeCompare(key(b)))
    return rows
  }

  /**
   * Decide the membership SET with hysteresis, and remember it.
   *
   * Rules:
   *  - A free slot is filled by any interacted tab (no cost to admitting it).
   *  - Taking an OCCUPIED slot requires the newcomer to have been used more
   *    than once (MIN_INTERACTIONS_TO_DISPLACE) AND to be more recent than the
   *    member it displaces, which is always the least-recently-used one.
   *  - Members whose tabs are gone drop out immediately.
   *
   * That is what stops two panes trading places on alternating clicks: the
   * incumbent is only displaced by something with a real usage history, and
   * whatever is displaced is the coldest row, never the one just used.
   */
  private updateRecentMembership(
    candidates: Array<{ tabId: string; lastInteractionAt: number; interactions: number }>,
    limit: number,
  ): string[] {
    const byId = new Map(candidates.map((c) => [c.tabId, c]))
    // Drop members whose tab is gone (closed, or no longer an agent tab).
    let members = this.recentMembers.filter((id) => byId.has(id))

    const pool = candidates
      .filter((c) => !members.includes(c.tabId))
      .sort((a, b) => b.lastInteractionAt - a.lastInteractionAt)

    for (const c of pool) {
      if (members.length < limit) {
        members.push(c.tabId)
        continue
      }
      if (c.interactions < TabStore.MIN_INTERACTIONS_TO_DISPLACE) continue
      // Coldest member is the one to lose its slot.
      let coldest = members[0]
      let coldestAt = byId.get(coldest)?.lastInteractionAt ?? 0
      for (const id of members) {
        const at = byId.get(id)?.lastInteractionAt ?? 0
        if (at < coldestAt) {
          coldest = id
          coldestAt = at
        }
      }
      if (c.lastInteractionAt <= coldestAt) continue
      members = members.filter((id) => id !== coldest)
      members.push(c.tabId)
    }

    if (members.length > limit) members = members.slice(members.length - limit)
    this.recentMembers = members
    return members
  }

  /** 546: the project name of a tab, or null. */
  projectNameOfTab(tabId: string): string | null {
    return this.projectNameFor(this.getTabDomainId(tabId) ?? null)
  }

  /** Project display name for a domain id, or null. */
  private projectNameFor(domainId: string | null): string | null {
    if (!domainId) return null
    try {
      const row = getDb()
        .select({ name: domains.name })
        .from(domains)
        .where(eq(domains.id, domainId))
        .get()
      return row?.name ?? null
    } catch {
      return null
    }
  }

  setActivePane(tabId: string, paneId: string): void {
    // Focusing a pane is engagement, exactly like activating its tab. Stamp
    // FIRST, then re-read: reading the row before stamping and writing it back
    // below would clobber the stamp with the pre-stamp copy.
    this.markTabInteraction(tabId)
    if (this.restoringPanes.get(paneId)?.suspend) this.wakeAsleep(paneId, 'human')
    else if (this.restoringPanes.has(paneId)) { this.humanRevealedRestores.add(paneId); startupScheduler().focus(paneId) }
    const tab = this.cache.get(tabId)
    if (!tab || tab.activePaneId === paneId) return
    const next: TabRow = { ...tab, activePaneId: paneId }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
  }

  /**
   * TERMINAL-level rename — the OSC title claude/codex/the shell paints.
   *
   * Weakest of the three owners (user > agent > terminal), and the only one
   * that refreshes continuously, so it yields to both of the others:
   *
   *  - `userRenamed` — a human named this tab. Permanent. A person naming a
   *    tab is making a decision, not reporting a status, and a decision does
   *    not go stale on its own.
   *  - `agentTitleBaseline` — an agent named this tab via renameTabByAgent.
   *    SOFT: it layers over the terminal title and yields back once the
   *    terminal says the work has moved on. See renameTabByAgent for why that
   *    is the expiry signal and not a timer.
   */
  renameTab(tabId: string, title: string): void {
    const tab = this.cache.get(tabId)
    if (!tab) return
    // OWNERSHIP GATE, not content sniffing: a terminal title from an agent
    // pane counts only once the AGENT has taken the screen. While the shell
    // owns it (booting, suspended, never woken), titles are prompt paths and
    // preexec command echoes — plumbing noise that must never replace the
    // persisted last-good name. Judged by who is SPEAKING, so a legitimate
    // lowercase title set by the agent itself always passes.
    const activeLeaf = leaves(tab.tree).find((l) => l.id === tab.activePaneId)
    if (
      activeLeaf &&
      isAgentKind(activeLeaf.paneKind) &&
      !ptyManager.hasAgentPainted(activeLeaf.sessionId)
    ) {
      return
    }
    this.applyTerminalTitle(tabId, title)
  }

  /** renameTab past the paint gate — for callers that have already applied it
   *  per-pane (syncTabTitleFromPanes), where the active-pane form of the gate
   *  could only ever discard a title an agent really did paint. */
  private applyTerminalTitle(tabId: string, title: string): void {
    const tab = this.cache.get(tabId)
    if (!tab || tab.userRenamed) return
    // Past the gate, this title is the live agent talking — so whatever we are
    // showing is confirmed current, whether or not we adopt these words.
    const confirmed = tab.titleUnconfirmed ? { titleUnconfirmed: undefined } : null

    if (tab.agentTitleBaseline !== undefined) {
      const key = stableTitleKey(title)
      if (key === tab.agentTitleBaseline) {
        // Same work the agent's label was layered over — absorb. Comparison is
        // by stable key, so the spinner animating several times a second is
        // not mistaken for the task changing.
        if (confirmed) this.commitTab({ ...tab, ...(confirmed ?? {}) })
        return
      }
      if (!tab.agentTitleAdopted) {
        // GRACE, and the reason the stickiness existed at all (api-server.ts:
        // "a plain OSC-level rename would be clobbered by claude's own title
        // updates on the very next turn"). An agent renames itself AT a task
        // boundary, and claude repaints its own title at that same boundary —
        // so the first materially-different terminal title after a rename is
        // that same boundary arriving late, not a new one. Adopt it as the new
        // baseline and keep the agent's words. The rename therefore always
        // survives claude's next turn; it is the turn AFTER the work moves on
        // again that takes the title back.
        this.commitTab({ ...tab, ...(confirmed ?? {}), agentTitleBaseline: key, agentTitleAdopted: true })
        return
      }
      // The work has moved on past what the agent labelled. Yield.
    }
    // Spinner frames carry no new work description. Do not dirty/publish a
    // whole tab tree several times a second for every working agent.
    if (stableTitleKey(tab.title) === stableTitleKey(title) && !confirmed && tab.agentTitleBaseline === undefined) return
    this.commitTab({
      ...tab,
      ...(confirmed ?? {}),
      title,
      agentTitleBaseline: undefined,
      agentTitleAdopted: undefined,
    })
  }

  /**
   * AGENT-level rename (workspace.layout.renameTab). Beats the terminal title
   * while fresh, loses to a human, and expires on its own.
   *
   * EXPIRY — ONE rule, deliberately: the agent's label holds until the
   * TERMINAL title materially changes away from what it was layered over
   * (`agentTitleBaseline`, plus the one-shot grace adoption in renameTab).
   * Rejected alternatives, so this is not relitigated:
   *
   *  - Wall-clock ("stale after T minutes") and turn-count ("after N turns")
   *    both need a number nobody has measured, and a wrong number is invisible
   *    — it just makes titles wrong at a different moment. That is how #95 got
   *    reported three times.
   *  - This rule has no constant. Its input is the agent's own description of
   *    its work, which is exactly the thing whose change makes the label stale,
   *    and it is already delivered to us continuously.
   *
   * It also fails safely: the worst case is yielding early, to a FRESH terminal
   * title. The old behaviour's worst case was a permanent lock — the first
   * self-rename discarded every OSC title forever.
   *
   * Empty title releases immediately, back to terminal titles.
   */
  renameTabByAgent(tabId: string, title: string): void {
    const tab = this.cache.get(tabId)
    if (!tab) return
    // A human's name outranks an agent's: the agent may not take the tab, and
    // may not release a lock it never held.
    if (tab.userRenamed) return
    const trimmed = title.trim()
    if (trimmed === '') {
      if (tab.agentTitleBaseline === undefined) return
      this.commitTab({ ...tab, agentTitleBaseline: undefined, agentTitleAdopted: undefined })
      return
    }
    // What the terminal is currently saying: while the agent owns the title
    // that is the baseline we are already holding, otherwise it is what is on
    // screen. Re-arm the grace — this rename announces a new boundary, so the
    // terminal update that accompanies it must not count as moving on.
    const baseline = tab.agentTitleBaseline ?? stableTitleKey(tab.title)
    this.commitTab({
      ...tab,
      title: trimmed,
      titleUnconfirmed: undefined,
      agentTitleBaseline: baseline,
      agentTitleAdopted: false,
    })
  }

  /** User-initiated rename. Sticks across OSC updates — permanently; this is
   *  the one level that never expires. Empty title releases the lock (and any
   *  agent claim under it) back to terminal titles. */
  renameTabByUser(tabId: string, title: string): void {
    const tab = this.cache.get(tabId)
    if (!tab) return
    const trimmed = title.trim()
    const next: TabRow =
      trimmed === ''
        ? { ...tab, userRenamed: false, agentTitleBaseline: undefined, agentTitleAdopted: undefined }
        : { ...tab, title: trimmed, userRenamed: true, titleUnconfirmed: undefined }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
  }

  /** cache + persist + broadcast, the shape every title mutation shares. */
  private commitTab(next: TabRow): void {
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
  }

  setPaneTitle(
    tabId: string,
    paneId: string,
    title: string,
    opts?: {
      /** True when the title came from the pane's TERMINAL (xterm OSC). Only
       *  those are ownership-gated — the codex title sweep and user renames
       *  are already the right speaker. */
      fromTerminal?: boolean
    },
  ): void {
    const tab = this.cache.get(tabId)
    if (!tab) return
    // Same ownership rule as renameTab, applied to the PANE title — this was
    // the second, ungated write path the launch echo leaked through. Here the
    // emitting pane is known exactly, so the gate is per-source, no
    // active-pane heuristics.
    if (opts?.fromTerminal) {
      const leaf = leaves(tab.tree).find((l) => l.id === paneId)
      if (leaf && isAgentKind(leaf.paneKind) && !ptyManager.hasAgentPainted(leaf.sessionId)) {
        return
      }
      // 211: an agent pane is never named by its shell's prompt (the shell still speaks after the agent painted, e.g.
      // between two runs), and a promoted pane whose conversation is known is named by that conversation alone.
      if (leaf && isAgentKind(leaf.paneKind) && (isShellPromptTitle(title) || (leaf.promotedFrom === 'shell' && !!(leaf.claudeSessionId || leaf.codexSessionId)))) {
        return
      }
      // 410: nor by the name of the role guide Workspace appended to its brief (title-key.ts `isRoleGuideTitle`).
      if (isRoleGuideTitle(title)) return
    }
    const currentLeaf = leaves(tab.tree).find(l => l.id === paneId)
    if (opts?.fromTerminal && currentLeaf && stableTitleKey(currentLeaf.title ?? '') === stableTitleKey(title)) {
      if (tab.titleUnconfirmed) this.syncTabTitleFromPanes(tabId)
      return
    }
    const nextTree = updateLeaf(tab.tree, paneId, { title })
    if (nextTree === tab.tree) return
    const next: TabRow = { ...tab, tree: nextTree }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
    // Every pane title feeds the tab title THROUGH here, including panes that
    // aren't the active one — see syncTabTitleFromPanes for why that matters.
    this.syncTabTitleFromPanes(tabId)
  }

  /**
   * Derive the tab's TERMINAL-level title from its panes.
   *
   * This used to live in the renderer, which bubbled a pane title to the tab
   * only when that pane was the tab's ACTIVE one. In an N-way split the tab
   * then wore whichever agent last painted while focused — three tabs in the
   * founder's workspace all reading `re-verify release checklist`, each
   * actually holding three different agents (#96). Background panes updated
   * their leaf and were never seen.
   *
   * The rule now:
   *
   *  - Several agent panes → a composite. A tab holding three agents does not
   *    HAVE one title, and borrowing one is not just arbitrary but invisibly
   *    arbitrary; the composite names more than one, so the strip stops
   *    presenting one agent's work as the tab's.
   *  - Exactly one agent pane → that agent's title, active or not. It is the
   *    only thing in the tab that can be described, so a shell split in beside
   *    it no longer takes the name away by being focused.
   *  - No agent panes → the active pane, as before. Shells describe themselves
   *    by cwd and there is nothing to arbitrate.
   *
   * Ownership still applies on top: this feeds renameTab, so a human's name
   * and a live agent claim both outrank whatever is derived here.
   */
  private syncTabTitleFromPanes(tabId: string): void {
    const tab = this.cache.get(tabId)
    if (!tab) return
    const all = leaves(tab.tree)
    const agents = all.filter((l) => isAgentKind(l.paneKind))
    const labelOf = (l: LeafNode | undefined) => l?.userTitle?.trim() || l?.title?.trim() || ''
    let derived: string
    if (agents.length > 1) {
      const labels = agents.map(labelOf).filter(Boolean)
      // Until more than one agent has said anything there is nothing to
      // compose — fall through to the single-agent form rather than dress one
      // label up as a composite.
      derived =
        labels.length > 1 ? composeSplitTabTitle(labels) : labels[0] ?? ''
    } else {
      derived = labelOf(agents[0] ?? all.find((l) => l.id === tab.activePaneId))
    }
    if (!derived) return
    this.applyTerminalTitle(tabId, derived.slice(0, 40))
  }

  setTabColor(tabId: string, colorId: string | null): void {
    const tab = this.cache.get(tabId)
    if (!tab || tab.colorId === colorId) return
    const next: TabRow = { ...tab, colorId: colorId ?? undefined }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
  }

  /** Assign (or clear, with null/'') a tab's group name. Trims; empty → clear.
   *  Persisted in meta.group; drives the sidebar's collapsible tab groups. */
  setTabGroup(tabId: string, group: string | null, opts: { byHuman?: boolean } = {}): void {
    const tab = this.cache.get(tabId)
    if (!tab) return
    const normalized = group?.trim() || undefined
    if (tab.group === normalized) return
    // 674 r2: an agent or the API moving a helper out of Lead stamps `leftLeadAt` on it (./left-lead.ts).
    const next: TabRow = { ...tab, group: normalized, tree: leftLeadTree(tab.tree, tab.group, normalized, !!opts.byHuman, Date.now()) }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
  }

  /**
   * Promote a live agent pane to a lead (#107): file its tab under the 'Lead'
   * group AND stamp a user-sourced 'Lead' identity role, in one persist and
   * one broadcast. The PTY is untouched — no restart, the conversation keeps
   * running. Leadership on Home keys on the group; the identity is the durable
   * record (survives a regroup) and what agents.list reports as `lead`.
   *
   * `name` replaces the identity's person label ("the agent" → "PROD"); without
   * it the existing person is kept and only the role changes
   * ("the agent — Agent" → "the agent — Lead"). An explicit pane rename
   * (userTitle) still wins for display, as everywhere else.
   *
   * Returns null for an unknown pane or a non-agent pane (shell/ssh/view).
   * Idempotent: promoting a lead again reports the current state without a
   * write.
   */
  promoteLead(paneId: string, opts: { name?: string; role?: string } = {}): {
    tabId: string
    paneId: string
    group: string
    agentIdentity: NonNullable<LeafNode['agentIdentity']>
    displayName: string
    changed: boolean
  } | null {
    const found = this.findPaneById(paneId)
    if (!found) return null
    const tab = this.cache.get(found.tabId)
    if (!tab || !isAgentKind(found.leaf.paneKind)) return null
    const leaf = found.leaf
    const role = opts.role?.trim() || LEAD_ROLE
    const person =
      opts.name?.trim() ||
      leaf.agentIdentity?.name.split(' — ')[0].trim() ||
      // A pane from before identities: allocate a person label as spawn would,
      // then keep only the person half (the role is set below).
      this.allocateAgentName(role).name.split(' — ')[0]
    // 335: remember what the promotion replaces (kept across re-promotes), so "Remove as lead" puts it back.
    const was = leaf.agentIdentity
    const promotedFrom = was?.promotedFrom ?? (leadMembership({ group: tab.group, agentIdentity: was, spawnedBy: leaf.spawnedByPaneId }) === null
      ? { ...(was?.role ? { role: was.role } : {}), group: tab.group ?? null } : undefined)
    const agentIdentity: NonNullable<LeafNode['agentIdentity']> = { name: `${person} — ${role}`, role, source: 'user', ...(promotedFrom ? { promotedFrom } : {}) }
    const sameIdentity =
      leaf.agentIdentity?.name === agentIdentity.name &&
      leaf.agentIdentity?.role === agentIdentity.role &&
      leaf.agentIdentity?.source === agentIdentity.source
    const sameGroup = tab.group === LEAD_GROUP
    const displayNameOf = (t: TabRow, l: LeafNode) =>
      l.userTitle ?? (t.userRenamed && leaves(t.tree).length === 1 ? t.title : undefined) ?? l.agentIdentity?.name ?? l.title ?? t.title
    // 505: promoting a Fable pane (again) attaches its approvals helper, or reuses / repairs the one it has.
    if (leaf.paneKind === 'claude' && isFable(leaf.model)) {
      void import('./approval-helper-host').then(h => h.attachApprovalHelper(paneId)).catch(() => {})
    }
    if (sameIdentity && sameGroup) {
      return { tabId: tab.id, paneId, group: LEAD_GROUP, agentIdentity, displayName: displayNameOf(tab, leaf), changed: false }
    }
    const next: TabRow = { ...tab, group: LEAD_GROUP, tree: updateLeaf(tab.tree, paneId, { agentIdentity }) }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
    const nextLeaf = leaves(next.tree).find((l) => l.id === paneId) ?? leaf
    return { tabId: next.id, paneId, group: LEAD_GROUP, agentIdentity, displayName: displayNameOf(next, nextLeaf), changed: true }
  }

  /**
   * 335 r2: persist a pane's genuine work clock (`LeafNode.lastWorkAt`) so it survives sleep and restarts. The archive pass
   * calls this for live panes; it writes only when the clock moved by more than a minute (no write per output burst) and
   * never moves it back. No broadcast: nothing on screen reads it. False for an unknown pane or no change.
   */
  /** 335 r4: mark exactly these panes as their projects' main leads (`LeafNode.mainLead`), clearing the flag everywhere
   *  else. Persists and broadcasts only the tabs that changed, so a pass that confirms the same leads writes nothing. */
  setMainLeads(paneIds: ReadonlySet<string>): number {
    return batchTabChanges(() => {
      let changed = 0
      for (const tab of [...this.cache.values()]) {
        let tree = tab.tree
        for (const leaf of leaves(tab.tree)) {
          if (!isAgentKind(leaf.paneKind)) continue
          const want = paneIds.has(leaf.id)
          if (!!leaf.mainLead === want) continue
          tree = updateLeaf(tree, leaf.id, { mainLead: want ? true : undefined })
        }
        if (tree === tab.tree) continue
        const next: TabRow = { ...tab, tree }
        this.cache.set(next.id, next)
        this.persist(next)
        broadcastTierChange(next.id) // 514: like the tier stamp, on the tiers channel
        changed++
      }
      return changed
    })
  }

  clearLimitNotice(paneId: string, at: number): boolean {
    const found = this.findPaneById(paneId)
    if (!found || !Number.isFinite(at) || at <= (found.leaf.limitNoticeClearedAt ?? 0)) return false
    const tab = this.cache.get(found.tabId)
    if (!tab) return false
    const next: TabRow = { ...tab, tree: updateLeaf(tab.tree, paneId, { limitNoticeClearedAt: at }) }
    this.cache.set(next.id, next)
    this.persist(next)
    return true
  }

  noteWorkAt(paneId: string, at: number): boolean {
    const found = this.findPaneById(paneId)
    if (!found || !(at > (found.leaf.lastWorkAt ?? 0) + 60_000)) return false
    const tab = this.cache.get(found.tabId)
    if (!tab) return false
    const next: TabRow = { ...tab, tree: updateLeaf(tab.tree, paneId, { lastWorkAt: at }) }
    this.cache.set(next.id, next)
    this.persist(next)
    return true
  }

  /**
   * 335: the card's one-click "Remove as lead", the inverse of promoteLead. The pane leaves the Lead group for the group it
   * was promoted from (Ungrouped when none was recorded), and its identity gets back the role it had (else 'Agent'), user
   * sourced so it is not re-derived. The PTY is untouched. Null for an unknown or non-agent pane; `changed: false` when
   * the pane was not a static lead (a run coordinator leads by its run, not by a group or role).
   */
  demoteLead(paneId: string): { tabId: string; paneId: string; group: string | null; agentIdentity: NonNullable<LeafNode['agentIdentity']>; changed: boolean } | null {
    const found = this.findPaneById(paneId)
    if (!found) return null
    const tab = this.cache.get(found.tabId)
    if (!tab || !isAgentKind(found.leaf.paneKind)) return null
    const leaf = found.leaf
    const was = leaf.agentIdentity ?? this.allocateAgentName()
    const from = was.promotedFrom
    // Any never-retire lead group (Lead, Leads, Orchestrator, @leadership): left in one, the card would sit in a sidebar
    // group that reads as a second "Leads" beside the map's Leadership.
    const inLeadGroup = (g?: string | null) => isLeadGroup(g) || LEAD_GROUPS.has((g ?? '').trim().toLowerCase())
    const groupLead = inLeadGroup(tab.group)
    // A lead role is 'Lead' or one promoteLead was given ("PROD Lead").
    const roleLead = /\blead\b/i.test(was.role)
    if (!groupLead && !roleLead) return { tabId: tab.id, paneId, group: tab.group ?? null, agentIdentity: was, changed: false }
    const role = from?.role?.trim() || (roleLead ? 'Agent' : was.role)
    // 674: a user-sourced role with the word "lead" IS a lead identity, so a restored role like "Plugin launch lead" (an
    // agent's label from before the promotion) goes back as the automatic label it was, or the demote would not demote.
    const agentIdentity: NonNullable<LeafNode['agentIdentity']> = { name: `${was.name.split(' — ')[0].trim()} — ${role}`, role, source: LEAD_ROLE_WORD.test(role) ? 'automatic' : 'user' }
    const group = groupLead ? (from?.group && !inLeadGroup(from.group) ? from.group : undefined) : tab.group
    const next: TabRow = { ...tab, group, tree: updateLeaf(tab.tree, paneId, { agentIdentity }) }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
    return { tabId: next.id, paneId, group: group ?? null, agentIdentity, changed: true }
  }

  /** Context caps: a successor keeps its predecessor's exact name and role (the
   *  allocator would suffix "(2)" while the archived pane is still in the cache).
   *  Null for an unknown or non-agent pane. */
  setAgentIdentity(paneId: string, identity: NonNullable<LeafNode['agentIdentity']>): boolean {
    const found = this.findPaneById(paneId)
    if (!found) return false
    const tab = this.cache.get(found.tabId)
    if (!tab || !isAgentKind(found.leaf.paneKind)) return false
    const next: TabRow = { ...tab, tree: updateLeaf(tab.tree, paneId, { agentIdentity: identity }) }
    this.cache.set(next.id, next)
    this.persist(next)
    broadcastTabChange(next.id, 'updated')
    return true
  }

  /**
   * Replace the order of tabs within a domain. `tabIds` must contain exactly
   * the same set of tabs currently in `byDomain[domainId]` — extra or missing
   * IDs are silently filtered to the intersection so the renderer can't
   * desync us with stale payloads. Each affected tab gets its `position`
   * updated to the new index and is broadcast as updated.
   */
  /**
   * Re-home a tab to a different project (domain). Used by cross-project
   * tab drag. PTYs and tree are preserved — only the tab's domain
   * affiliation changes. The tab is appended to the target domain's
   * strip and becomes its active tab; the source domain's active tab
   * shifts to the previous tab (or null if no tabs remain).
   *
   * Returns the updated tab row, or null when the tab is already in
   * the target domain or doesn't exist.
   */
  moveTabToDomain(tabId: string, targetDomainId: string | null): TabRow | null {
    const tab = this.cache.get(tabId)
    if (!tab) return null
    if ((tab.domainId ?? null) === (targetDomainId ?? null)) return null

    const fromKey = keyFor(tab.domainId)
    const toKey = keyFor(targetDomainId)

    // Detach from source domain list + clear active if it was the active tab.
    const fromList = (this.byDomain.get(fromKey) ?? []).filter((id) => id !== tabId)
    this.byDomain.set(fromKey, fromList)
    if (this.activeByDomain.get(fromKey) === tabId) {
      this.setActiveByDomain(fromKey, fromList[fromList.length - 1] ?? null)
    }

    // Append to target domain list, set as active, update position.
    const toList = this.byDomain.get(toKey) ?? []
    toList.push(tabId)
    this.byDomain.set(toKey, toList)
    this.setActiveByDomain(toKey, tabId)

    const next: TabRow = {
      ...tab,
      domainId: targetDomainId,
      position: toList.length - 1,
    }
    this.cache.set(tabId, next)
    this.persist(next)
    broadcastTabChange(tabId, 'updated')
    return next
  }

  reorderTabs(domainId: string | null, tabIds: string[]): void {
    return batchTabChanges(() => {
      const key = domainId ?? '__global__'
      const current = this.byDomain.get(key) ?? []
      if (current.length === 0) return
      const currentSet = new Set(current)
      // Keep only IDs we actually own; drop anything the renderer guessed at.
      const validated = tabIds.filter((id) => currentSet.has(id))
      if (validated.length === 0) return
      // Append any tabs the renderer forgot to include — keeps the set whole.
      for (const id of current) {
        if (!validated.includes(id)) validated.push(id)
      }
      // No-op if already in this order
      if (validated.every((id, i) => current[i] === id)) return

      this.byDomain.set(key, validated)
      validated.forEach((id, position) => {
        const tab = this.cache.get(id)
        if (!tab || tab.position === position) return
        const next: TabRow = { ...tab, position }
        this.cache.set(id, next)
        this.persist(next)
        broadcastTabChange(id, 'updated')
      })
    })
  }

  // ── Persistence (private) ───────────────────────────────────────────────
  //
  // SQLite writes via better-sqlite3 are synchronous. Streaming Claude
  // output can fire many OSC title updates per second, each of which
  // mutates a tab → previously each was its own transaction, stacking
  // sync writes on the main thread. The user-visible symptom was
  // keystroke lag during heavy output.
  //
  // We now COALESCE: mark tabs dirty in-memory, schedule a single
  // flush via setTimeout(50ms). N mutations in the same window =
  // 1 transaction. The 50ms window is tight enough that UI feels
  // immediate (broadcasts already fire synchronously via TAB_CHANGED;
  // the cache update is also synchronous — only the disk write is
  // deferred).

  private dirtyTabs = new Map<string, TabRow>()
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private readonly FLUSH_DELAY_MS = 50

  /**
   * Pane → the provider conversation it last ran, kept after the pane is gone.
   * Every tree change passes through persist(), so a pane cannot leave the
   * store (close, tab close, fleet close) without having been recorded here
   * first. The role watchdog reads it: a claim whose pane was closed before any
   * sweep stamped it must still be traceable to its conversation, or a living
   * holder in another pane reads as a death (verifier 07:26).
   */
  private paneConversations = new Map<string, { provider: 'claude' | 'codex'; root: string }>()
  private static readonly PANE_CONVERSATIONS_MAX = 4000

  private rememberPaneConversations(tab: TabRow): void {
    for (const leaf of leaves(tab.tree)) {
      if (leaf.claudeSessionId) {
        const role = `${tab.group ?? ''} ${leaf.agentIdentity?.role ?? ''} ${leaf.agentIdentity?.promotedFrom?.role ?? ''} ${leaf.agentIdentity?.promotedFrom?.group ?? ''}`
        resumeRoles().noteTranscriptIdentity?.(leaf.claudeSessionId, !!leaf.mainLead || leaf.fleetRole === 'chief' || /\b(lead|consultant)\b/i.test(role), ptyManager.getAssignedClaudeSessionId?.(leaf.sessionId) === leaf.claudeSessionId)
      }
      const root = leaf.paneKind === 'codex' ? leaf.codexSessionId : leaf.paneKind === 'claude' ? leaf.claudeSessionId : undefined
      if (!root || (leaf.paneKind !== 'codex' && leaf.paneKind !== 'claude')) continue
      const prev = this.paneConversations.get(leaf.id)
      if (prev?.provider === leaf.paneKind && prev.root === root) continue
      this.paneConversations.delete(leaf.id)
      this.paneConversations.set(leaf.id, { provider: leaf.paneKind, root })
      if (this.paneConversations.size > TabStore.PANE_CONVERSATIONS_MAX) {
        this.paneConversations.delete(this.paneConversations.keys().next().value!)
      }
      // This map dies with the process; the role claim on disk must not. Stamp
      // any claim this pane holds now, so close-then-restart before the first
      // watchdog sweep still leaves the claim traceable (verifier r2).
      try {
        resumeRoles().notePaneConversation?.(leaf.id, { provider: leaf.paneKind, root })
      } catch (err) {
        logger.warn(`roles: could not stamp conversation for pane ${leaf.id}: ${err}`)
      }
    }
  }

  /** The conversation a pane last ran — including a pane that no longer exists. */
  lastConversationOfPane(paneId: string): { provider: 'claude' | 'codex'; root: string } | null {
    return this.paneConversations.get(paneId) ?? null
  }

  private persist(tab: TabRow): void {
    this.rememberPaneConversations(tab)
    this.dirtyTabs.set(tab.id, tab)
    if (this.flushTimer === null) {
      this.flushTimer = setTimeout(() => this.flushDirty(), this.FLUSH_DELAY_MS)
    }
  }

  /** `limit`: the timer path writes TAB_FLUSH_CHUNK rows per transaction and schedules the rest on a later tick (508:
   *  1,161 rows in one synchronous transaction held the main thread); quit and confirmed flushes write everything. */
  private flushDirty(limit = TAB_FLUSH_CHUNK): void {
    this.flushTimer = null
    if (this.dirtyTabs.size === 0) return
    const snapshot: TabRow[] = []
    for (const [id, tab] of this.dirtyTabs) {
      if (snapshot.length >= limit) break
      snapshot.push(tab)
      this.dirtyTabs.delete(id)
    }
    const db = getDb()
    const now = new Date().toISOString()
    try {
      // Drizzle's transaction() takes a callback and runs it
      // synchronously — it does NOT return a function to invoke. The
      // trailing `()` here was leftover from a different driver shape
      // and threw "db.transaction(...) is not a function" at runtime.
      db.transaction((tx) => {
        for (const tab of snapshot) {
          tx.delete(terminalTabs).where(eq(terminalTabs.id, tab.id)).run()
          tx.insert(terminalTabs).values({
            id: tab.id,
            domainId: tab.domainId,
            title: tab.title,
            cwd: tab.cwd,
            tree: tab.tree as never,
            activePaneId: tab.activePaneId,
            position: tab.position,
            meta: {
              colorId: tab.colorId,
              userRenamed: tab.userRenamed,
              agentTitleBaseline: tab.agentTitleBaseline,
              agentTitleAdopted: tab.agentTitleAdopted,
              // titleUnconfirmed is deliberately NOT persisted: it is derived
              // at init from "this title was restored and nobody has spoken
              // since", so storing it could only ever contradict that.
              group: tab.group,
              graphRun: tab.graphRun,
              fleetPage: tab.fleetPage,
              region: tab.region,
              ownerTabId: tab.ownerTabId,
              lastInteractionAt: tab.lastInteractionAt,
              interactionCount: tab.interactionCount,
              lastTypedAt: tab.lastTypedAt,
            } as never,
            createdAt: now,
            updatedAt: now,
          }).run()
        }
      })
      if (this.dirtyTabs.size && this.flushTimer === null) this.flushTimer = setTimeout(() => this.flushDirty(), 0)
    } catch (err) {
      logger.error('flushDirty failed; re-queueing', err)
      // Put them back so the next flush retries. Don't clobber newer
      // versions if they've been written in the meantime.
      for (const tab of snapshot) {
        if (!this.dirtyTabs.has(tab.id)) this.dirtyTabs.set(tab.id, tab)
      }
      if (this.flushTimer === null) {
        this.flushTimer = setTimeout(() => this.flushDirty(), this.FLUSH_DELAY_MS * 4)
      }
    }
  }

  /** Synchronous flush for app quit — guarantees pending mutations land
   *  on disk before the process exits. */
  flushPendingSync(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    this.flushDirty(Infinity)
  }

  /** 383 r2: flush now and SAY whether every pending tab change is on disk. `flushDirty` re-queues what a failed write
   *  left behind, so anything still dirty after it means "not written". For callers that record a step as done only
   *  once its tab changes are durable (a project merge and its undo). */
  flushConfirmed(): boolean {
    this.flushPendingSync()
    return this.dirtyTabs.size === 0
  }
}

export const tabStore = new TabStore()
// 514: every tab change also publishes the tab's tier projection; tier-only changes publish nothing else.
setTierProjector((id) => tabTiersOf(tabStore.get(id) ?? { id, tree: null }))

/** L1 H: the rows only the work clock calls idle past the timer (`obligationScope` reads the old clock): their
 *  obligations are gathered so the shadow line names real keeps. */
function shadowScope(rows: ReadonlyArray<Omit<SuspensionRow, 'resumable'>>, prefs: { idleSuspendMinutes: number }, now: number, mode: SuspensionMode): string[] {
  const idleMs = Math.max(0, prefs.idleSuspendMinutes) * 60_000
  if (idleMs <= 0) return []
  return rows.filter((r) => r.idleClocks && !r.suspended && !r.gone && (!r.visible || mode.critical) && !r.busy && now - r.idleClocks.work >= idleMs).map((r) => r.sessionId)
}

