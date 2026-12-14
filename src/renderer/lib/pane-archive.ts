import type { SplitNode, LeafNode, ArchiveReason } from '../../shared/splitTree'
import { keepAliveActive, type KeepAlive } from '../../shared/pane-archive'
import type { AgentPaneRow } from '../stores/agentPaneStates'

/**
 * Renderer-side reading of a tab's archive state — ONE predicate for every
 * surface that has to answer "is this tab archived?" (the sidebar tree, Recent,
 * the tab menu, the status bar), so no two of them can disagree about the same
 * tab.
 *
 * An archived pane holds no PTY. Its leaf keeps a `sessionId`, but that id
 * names a DEAD PTY — anything reading live state for it gets 'gone', which is
 * exactly the red "not running" treatment an archived pane must never wear. So
 * callers ask this module which sessions are archived and leave them out of
 * any live-state question.
 */

/**
 * leaves(), tolerant of a missing or malformed tree. These helpers run inside
 * store selectors (the status bar reads every tab), where one bad row must
 * not take the bar down with it — it simply contributes no leaves.
 */
function safeLeaves(node: SplitNode | null | undefined): LeafNode[] {
  if (!node) return []
  if (node.kind === 'leaf') return [node]
  if (node.kind === 'branch') return [...safeLeaves(node.a), ...safeLeaves(node.b)]
  return []
}

/** Pane kinds the archive GC can archive. View panes hold no process; an SSH
 *  session cannot be resumed, so it is never archived. */
export const ARCHIVABLE_KINDS = ['claude', 'codex', 'antigravity', 'shell'] as const

/** A leaf with no paneKind is a shell — the same default PaneFrame applies. */
export function isArchivableLeaf(l: LeafNode): boolean {
  const kind = l.paneKind ?? 'shell'
  return (ARCHIVABLE_KINDS as readonly string[]).includes(kind)
}

function isAgentLeaf(l: LeafNode): boolean {
  return l.paneKind === 'claude' || l.paneKind === 'codex' || l.paneKind === 'antigravity'
}

export interface TabArchiveState {
  /** claude / codex / shell leaves — what Archive and Unarchive act on. */
  archivable: LeafNode[]
  /** The archivable leaves currently archived. */
  archived: LeafNode[]
  /** The archivable leaves still holding a PTY. */
  live: LeafNode[]
  /**
   * The tab reads as ARCHIVED: its agent leaves are all archived (or, for a
   * tab with no agent, its shells are). A live helper shell beside an archived
   * agent does not make the tab live — the agent is what the row stands for.
   * Mixed agent tabs are NOT archived: they keep the live state dot.
   */
  fullyArchived: boolean
  /** Some archivable leaf is archived. */
  anyArchived: boolean
  /** Every archivable leaf is archived — nothing left for "Archive" to do. */
  allArchivableArchived: boolean
  /** The keep-alive in force on any leaf (the first found), else null. */
  keepAlive: KeepAlive | null
  /** Session ids of archived leaves — dead PTYs, excluded from live state. */
  archivedSessionIds: Set<string>
}

export function tabArchiveState(tree: SplitNode | null | undefined, now: number = Date.now()): TabArchiveState {
  const all = safeLeaves(tree)
  const archivable = all.filter(isArchivableLeaf)
  const archived = archivable.filter((l) => !!l.archived)
  const live = archivable.filter((l) => !l.archived)
  const agents = archivable.filter(isAgentLeaf)
  const primary = agents.length > 0 ? agents : archivable
  const fullyArchived = primary.length > 0 && primary.every((l) => !!l.archived)
  let keepAlive: KeepAlive | null = null
  for (const l of archivable) {
    if (keepAliveActive(l.keepAlive, now)) {
      keepAlive = l.keepAlive!
      break
    }
  }
  return {
    archivable,
    archived,
    live,
    fullyArchived,
    anyArchived: archived.length > 0,
    allArchivableArchived: archivable.length > 0 && archived.length === archivable.length,
    keepAlive,
    archivedSessionIds: new Set(archived.map((l) => l.sessionId)),
  }
}

/** The most recent archive stamp among a tab's archived leaves. */
export function latestArchive(state: TabArchiveState): { at: number; reason: ArchiveReason } | null {
  let best: { at: number; reason: ArchiveReason } | null = null
  for (const l of state.archived) {
    if (l.archived && (!best || l.archived.at > best.at)) best = l.archived
  }
  return best
}

/** Plain words for why a pane was archived — the "· <reason>" half of the
 *  placeholder and tooltip. */
export const ARCHIVE_REASON_LABELS: Record<ArchiveReason, string> = {
  manual: 'by you',
  idle: 'idle',
  budget: 'terminal budget',
  // The live-agent budget sweep, agent-gc prune 'suspend' and the lazy-boot
  // restore tier — all the live-agent budget, never system sleep.
  suspend: 'live-agent budget',
  startup: 'at startup',
  api: 'by an agent',
  // Auto-retire (docs/PLAN-AUTO-RETIRE.md): idle past the retire window, with a record written first.
  retire: 'retired',
}

export function archiveReasonLabel(reason: ArchiveReason | string): string {
  return ARCHIVE_REASON_LABELS[reason as ArchiveReason] ?? reason
}

/** "just now" / "5m ago" / "3h ago" / "2d ago". */
export function formatArchivedAgo(at: number, now: number = Date.now()): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 45) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.floor(h / 24)}d ago`
}

/** Compact duration for idle times: "45s", "12m", "3h", "2d". */
export function formatIdle(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h`
  return `${Math.floor(h / 24)}d`
}

/** 270: the agent leaves an ASLEEP row stands for: a fully archived tab's archived claude/codex leaves. Empty for a
 *  live or mixed tab, and for a tab of archived shells only (a shell has no conversation to keep: it stays "archived"). */
export function asleepAgentLeaves(state: TabArchiveState): LeafNode[] {
  return state.fullyArchived ? state.archived.filter(isAgentLeaf) : []
}

/** 732: a tab's agent leaves (claude, codex and, r2, antigravity) when NONE of them has a process: each is archived, or its
 *  session is suspended until shown (`suspended`, 270 r2: no process yet, conversation saved). Empty when any agent leaf runs
 *  (r2, review: a running Antigravity pane beside a suspended Claude pane keeps its tab in place), or the tab has none. The
 *  sidebar's age rule reads these (lib/asleep-age.ts `inAsleepRow`), as it reads `asleepAgentLeaves` for archived tabs. */
export function noProcessAgentLeaves(tree: SplitNode | null | undefined, suspended: ReadonlySet<string>): LeafNode[] {
  const agents = safeLeaves(tree).filter((l) => l.paneKind === 'claude' || l.paneKind === 'codex' || l.paneKind === 'antigravity')
  return agents.length > 0 && agents.every((l) => !!l.archived || suspended.has(l.sessionId)) ? agents : []
}

/** One-line tooltip for an archived tab row. 270: an agent row is ASLEEP (founder, 1 Oct: not "no process"). */
export function archivedRowTitle(title: string, state: TabArchiveState, now: number = Date.now()): string {
  const last = latestArchive(state)
  const when = last ? ` ${formatArchivedAgo(last.at, now)} · ${archiveReasonLabel(last.reason)}` : ''
  if (asleepAgentLeaves(state).length > 0) return `${title} — asleep${when}. Its conversation is saved. Click to wake.`
  return `${title} — archived${when}. Open it to resume it in a fresh terminal.`
}

/**
 * Every archived pane in the renderer's trees, as a stable string key
 * ("tabId:paneId" joined by newlines, sorted). Meant for a store SELECTOR: the
 * string only changes when the set of archived panes does, so a subscriber
 * re-renders on an archive / resume and not on every title tick.
 */
export function archivedPaneKey(tabs: Record<string, { tree?: SplitNode | null } | undefined>): string {
  // 456 s2: a selector runs on EVERY store update; most leave `tabs` as it was, and a tab change replaces one tab.
  if (tabs === lastKeyTabs) return lastKey
  const out: string[] = []
  for (const [tabId, tab] of Object.entries(tabs)) {
    if (!tab) continue
    let ids = archivedLeafIds.get(tab)
    if (!ids) { ids = safeLeaves(tab.tree).filter((l) => l.archived).map((l) => l.id); archivedLeafIds.set(tab, ids) }
    for (const id of ids) out.push(`${tabId}:${id}`)
  }
  lastKeyTabs = tabs
  lastKey = out.sort().join('\n')
  return lastKey
}
/** Per tab object (a changed tab is a new object), its archived leaf ids. */
const archivedLeafIds = new WeakMap<object, string[]>()
let lastKeyTabs: object | null = null
let lastKey = ''

/**
 * Drop pane rows whose leaf is archived (per archivedPaneKey).
 *
 * Main's pane list already omits archived panes, but it is polled every 2s and
 * the tab-changed broadcast lands sooner — for that window a just-archived
 * pane could still be counted as idle. Returns the SAME array when nothing is
 * filtered, so identity-keyed consumers do not re-render.
 */
export function excludeArchivedRows(rows: AgentPaneRow[], archivedKey: string): AgentPaneRow[] {
  if (!archivedKey) return rows
  const archived = new Set(archivedKey.split('\n'))
  const kept = rows.filter((r) => !archived.has(`${r.tabId}:${r.paneId}`))
  return kept.length === rows.length ? rows : kept
}

/**
 * 319 (founder pick 4 Oct, option B): which fully archived tabs the sidebar files under its project's "Archived" section.
 * An ASLEEP agent tab stays in the main list, in its group, with the moon (search and the tree still find it where it
 * works); it moves to Archived only once main's tier pass has stamped every agent it stands for (a day asleep, nothing
 * open, no hard keep). A tab of archived shells has no conversation to keep: it goes to Archived as before.
 * 514: the stamps come from archiveTierStore (`tierAt`), never from the leaf: rows reach the renderer without them.
 */
export function inArchivedSection(state: TabArchiveState, tierAt: Readonly<Record<string, number>>): boolean {
  if (!state.fullyArchived) return false
  const agents = asleepAgentLeaves(state)
  return agents.length === 0 || agents.every((l) => !!tierAt[l.id])
}
