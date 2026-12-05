import type { PaneIsolationRecord } from './pane-isolation'
import type { AccountPlacement } from './accounts'
import { evenRows } from './fleet-tiling'

// Recursive binary split tree for terminal panes.
// Each tab holds one tree. Leaves wrap a single PTY session; branches split
// the available area either right (left|right) or down (top/bottom).

export type SplitDirection = 'right' | 'down'

export type PaneKind = 'shell' | 'claude' | 'codex' | 'antigravity' | 'ssh' | 'view'

/** Pane kinds that host a CLI agent (busy-confirm before close, session
 *  resume across restarts, spawn curtain, deferred auto-command). One
 *  source of truth — the ad-hoc `=== 'claude' || === 'codex'` checks
 *  scattered across the renderer should all go through this. */
export const AGENT_KINDS = ['claude', 'codex', 'antigravity'] as const
export type AgentKind = (typeof AGENT_KINDS)[number]

export function isAgentKind(kind: PaneKind | undefined | null): kind is AgentKind {
  return kind === 'claude' || kind === 'codex' || kind === 'antigravity'
}

export interface LeafNode {
  /** 505: this pane is the Opus approvals helper of that Fable lead pane (routine asks, Pulse, delivery-watch go to it).
   *  Only Workspace sets it (approval-helper-host); the lead keeps no inverse pointer. */
  approvalHelperFor?: string
  /** Explicit Claude model, retained across resume/restart. */
  model?: string
  id: string                // pane ID (UI identity, stable across splits)
  kind: 'leaf'
  sessionId: string         // PTY session ID — a process handle, replaced by every respawn.
                            //   Never an identity: key on `id` (318, shared/pane-identity).
                            //   For paneKind='view' there is no PTY; sessionId is
                            //   the same uuid as `id` and is unused except as a
                            //   non-null placeholder for legacy consumers.
  /** 318: every PTY id this pane had before its current one, oldest first (capped, see shared/pane-identity). Each
   *  stays an alias of the pane for its lifetime: queueInput, find, inbox, wakes and the renderer resolve it. Written
   *  only by tab-store `respawnIdentity`. */
  formerSessionIds?: string[]
  paneKind?: PaneKind       // persisted; tells the restore layer how to re-spawn
  cwd?: string              // persisted; per-pane cwd (overrides tab.cwd if present)
  sshTarget?: string        // for paneKind=ssh: "user@host" or alias
  /** For paneKind='view' — registry name of the React component that renders
   *  this pane (e.g. 'pulse'). Restore re-mounts the same view with the same
   *  state instead of spawning a PTY. */
  viewKind?: string
  /** For paneKind='view' — semantic state the view component reads/writes.
   *  Persisted as JSON on the leaf. Schema is per-viewKind; the view is
   *  responsible for migrating its own state across versions. */
  viewState?: Record<string, unknown>
  /** Last geometry this pane was fitted to, persisted so a restored PTY spawns
   *  at ITS OWN size. Spawning at a globally-shared "last resized pane" size
   *  meant a narrow split's dimensions became the spawn size for a full-width
   *  pane: `claude --resume` painted the whole transcript at the wrong width and
   *  the real fit then reflowed it, which is what garbled scrollback alignment.
   *  Absent for panes that have never been fitted (first ever spawn). */
  cols?: number
  rows?: number
  title?: string            // dynamic title from xterm OSC 0/1/2 (e.g. running command)
  /** User-supplied label for this pane. Persists and takes precedence over
   *  the dynamic `title` in any per-pane UI (corner badge, tab strip when
   *  the pane is the sole leaf). Set via the pane right-click menu. */
  userTitle?: string
  /** Allocated once for a new agent; independent of terminal titles and sessions. */
  /** Durable person label + role. `source` records who set the role:
   *  'automatic' for the identity allocated at spawn, 'user' once the human
   *  (or an agent on their behalf, via promoteLead) assigned the role
   *  explicitly — a user-sourced 'Lead' role counts as Leadership membership
   *  on Home even if the tab is later regrouped. */
  /** 335: `promotedFrom` is what promoteLead replaced (the role, the tab's group), so a demote restores it. */
  agentIdentity?: { name: string; role: string; source: 'automatic' | 'user'; promotedFrom?: { role?: string; group?: string | null } }
  /** User-supplied color id from the 12-color project palette (amber, sage,
   *  rose, …). Drives a small swatch on the pane chrome and — when this is
   *  the sole leaf in a tab — propagates to the tab's color too. */
  colorId?: string
  /** For Claude panes — the specific conversation id this pane was attached
   *  to at save time. On restore we run `claude --resume <id>` to land back
   *  in the exact same conversation, even when multiple Claude panes share
   *  the same cwd. */
  /** Conversation retained when limit recovery starts a different provider. Never auto-resumed. */
  previousConversation?: { provider: 'claude' | 'codex'; sessionId: string; accountProfileId?: string; rolloutPath?: string }
  claudeSessionId?: string
  /** Antigravity's verified UUID and canonical transcript, kept separate from other providers. */
  antigravitySessionId?: string
  antigravityTranscriptPath?: string
  /** For Codex panes — the rollout session uuid this pane was detected in
   *  (Codex has no --session-id flag, so the id is discovered post-spawn
   *  from ~/.codex/sessions). On restore we run `codex resume <id>`. */
  codexSessionId?: string
  /** Last known rollout file for codexSessionId — an O(1) existence check
   *  at restore time before falling back to a bounded filename scan. */
  codexRolloutPath?: string
  /** 269: 'hook' when codexSessionId was reported by Codex's own hook from inside this pane's process (its
   *  HORMESIS_PANE_ID + session_id), rather than guessed from cwd + start time. A hook-proven id is never
   *  replaced by a guess; a guessed one is replaced by the hook's. Absent = guessed, resumed or legacy. */
  codexSessionSource?: 'hook'
  /** Account profile (S4) this agent was spawned on. Pinned at spawn and reused
   *  by every respawn — restore, restart, unarchive — so a conversation never
   *  silently changes subscription. Absent = the implicit default profile
   *  (panes that predate accounts). Changed only by an explicit account move. */
  accountProfileId?: string
  /** 511: how `accountProfileId` was chosen at spawn (explicit, resume, lineage, default or spread), with the why line. */
  accountPlacement?: AccountPlacement
  /** When this pane last MOVED to its account (epoch ms). A conversation keeps
   *  its session id across a move, so plan readings observed before this
   *  belong to the previous account and must not be shown as this one's. */
  /** Latest limit incident cleared by recovery or the human; survives restart. */
  limitNoticeClearedAt?: number
  accountMovedAt?: number
  /** This pane was opened to sign in to that account profile (plain `claude`,
   *  not an agent). Drives the in-pane steps card; cleared once signed in. */
  signInFor?: string
  /** 201: this agent pane is a SHELL pane someone ran claude/codex inside — promoted while the agent holds the tty's
   *  foreground (tab-store shell-agent promotion), demoted back to a shell when it exits. Absent = born an agent. */
  promotedFrom?: 'shell'
  /** 211: the shell's own title when the pane was promoted (its prompt), held so demotion can give it back. While
   *  promoted the pane is titled by its conversation, never by this. */
  shellTitle?: string
  /** Fleet membership — links a "chief" agent pane to its "worker" panes so
   *  they can be tiled together on demand (see tab-store `tileFleet`). All
   *  members of one fleet share the same `fleetId`; exactly one carries
   *  `fleetRole: 'chief'`. Membership is per-PANE (workers may live in other
   *  tabs) and rides inside the persisted tree — no dedicated column. */
  fleetId?: string
  fleetRole?: 'chief' | 'worker'
  /** GAPS 10: the pane that created this one (the caller of POST /api/panes / openClaudePane). A structural fact that
   *  outlives fleets and messages: Home draws the creator → created trace from it. */
  spawnedByPaneId?: string
  /** 674 r2: when this agent's tab was moved out of the Lead group while it was a helper there (an agent's pane filed under
   *  Lead without `lead:true`: `shared/lead-membership.ts`) by an agent or the API, as the approved one-time regroup does.
   *  Home still draws it beside the lead that spawned it, and routing still makes it the owner of the agents it spawned. */
  leftLeadAt?: number
  /** 435: where this agent works. `tree`: its own git worktree and branch (`cwd` is the tree); `shared`: the shared
   *  checkout, with the reason in words. Absent: isolation was never asked for (every pane before 435). */
  isolation?: PaneIsolationRecord
  /** 727: the only branch a Codex here may write (its ref and reflog), recorded by Workspace when the pane was spawned
   *  fresh in the linked worktree `tree`, before its agent ever ran. A tree Workspace made trusts `isolation.branch`
   *  first (`main/services/codex-worktree-roots.ts`). Absent: no branch is writable without a prompt. */
  codexTrustedBranch?: { tree: string; branch: string; at: number }
  /** Set by restore when this leaf's PTY couldn't be re-spawned (e.g. the
   *  shell binary is missing). The renderer shows an error state with a
   *  "retry" button instead of a blank pane. Cleared on a successful spawn. */
  spawnFailed?: boolean
  /** RESTORING: queued behind the startup scheduler (main/startup-scheduler.ts),
   *  no PTY yet — its sessionId names the previous process's. The renderer
   *  shows the restoring glyph and mounts nothing against it; a click
   *  restores it at once. Cleared by the spawn. */
  restoring?: boolean
  /** Why the spawn was refused, when the human must act (e.g. an account's
   *  folder is missing). Shown on the error card; cleared with spawnFailed. */
  spawnError?: string
  /** ARCHIVED: this agent pane holds no PTY and no process. The leaf keeps its
   *  identity (title, group, cwd, kind, conversation id, place in the layout)
   *  and `sessionId` keeps naming its last, now dead, PTY so a caller holding
   *  that id can still find the pane. Revealing it, or queueing input to it,
   *  spawns a fresh PTY that resumes the same conversation. Restore spawns
   *  nothing for it. */
  archived?: PaneArchive
  /** Explicit keep-alive (a human's tab menu, or an agent's
   *  workspace.agents.keepAlive): the archive GC never archives this pane
   *  while it is in force. */
  keepAlive?: { reason: string; until?: number; at: number; by: 'agent' | 'human' }
  /** PERMA AGENT binding (docs/PLAN-PERMA-AGENTS.md P1): the id of the
   *  `.hormesis/agents/<id>.json` definition this pane embodies, scoped by its
   *  tab's project. The supervisor finds the pane by this id across restarts
   *  (PTY and session ids change; this does not); the archive GC and the
   *  prune never remove a bound pane while the definition exists. */
  permaAgentId?: string
  /** 335 r2: the last GENUINE work in this pane (its agent's output after the restore repaint, or the human's input),
   *  persisted so it survives sleep and restarts (`shared/work-activity`). Never the archive or sleep clock: the archive
   *  stamp (`archived.at`) is when it was put to sleep, not when it worked. The main-lead pick reads this. */
  lastWorkAt?: number
  /** 335 r4 (founder 6 Oct: "main leads … should not be hidden even if asleep"): this pane is its project's MAIN lead, as
   *  main's archive tier pass decided (`mainLeads`, by work evidence). The map never folds it away unless it was archived by
   *  hand; 331's slot cap reads it so both pick the same lead. Set and cleared by `tabStore.setMainLeads`. */
  mainLead?: boolean
}

export type ArchiveReason = 'manual' | 'idle' | 'budget' | 'suspend' | 'startup' | 'api' | 'retire'

export interface ArchiveRestoreReview {
  at: number
  keeps: Array<{ code: string; detail: string }>
}

export interface PaneArchive {
  at: number
  reason: ArchiveReason
  /** Unresolved work evidence; preservation does not authorize execution. */
  restoreReview?: ArchiveRestoreReview
  /** 711: put to sleep as a start that never ran a turn: there is no conversation, so a wake starts a fresh Codex. */
  failedStart?: boolean
  /**
   * Retired by a context rotation: a successor took over under the same name.
   * Input addressed to this pane (session id, queued message, wake) goes to the
   * successor; the pane itself never resumes on its own (191: 35 of 98 rotated
   * agents were woken back with their whole context while their successor ran).
   */
  rotatedTo?: { paneId: string; at: number }
  /**
   * 319 ARCHIVED TIER: asleep for the archive-tier window (setting, default 24 h) with no open work and no hard keep
   * (main/services/pane-archive.ts `planArchiveTier`). Such a pane leaves the sidebar's main list for its project's
   * Archived section and the map's drawer lists it apart; nothing else changes (it resumes by click, search or message).
   * Lives inside the archive stamp, so a wake clears it with the stamp.
   */
  archivedTierAt?: number
}

export interface BranchNode {
  id: string
  kind: 'branch'
  direction: SplitDirection
  /** Optional 0..1 fraction of the branch given to `a`. Persists through
   *  drag-resize and is settable from the agent via the MCP layout tools.
   *  When absent, the renderer falls back to the legacy balancedSplitPercent
   *  heuristic (depth-weighted), preserving behaviour for trees written
   *  before this field landed. */
  splitRatio?: number
  a: SplitNode
  b: SplitNode
}

export type SplitNode = LeafNode | BranchNode

export function makeLeaf(
  paneId: string,
  sessionId: string,
  meta?: {
    paneKind?: PaneKind
    model?: string
    cwd?: string
    sshTarget?: string
    claudeSessionId?: string
    antigravitySessionId?: string
    antigravityTranscriptPath?: string
    codexSessionId?: string
    accountProfileId?: string
    accountPlacement?: AccountPlacement
    agentIdentity?: LeafNode['agentIdentity']
    viewKind?: string
    viewState?: Record<string, unknown>
    fleetId?: string
    fleetRole?: 'chief' | 'worker'
    signInFor?: string
    permaAgentId?: string
    approvalHelperFor?: string
    spawnedByPaneId?: string
    isolation?: PaneIsolationRecord
    codexTrustedBranch?: LeafNode['codexTrustedBranch']
  },
): LeafNode {
  return { id: paneId, kind: 'leaf', sessionId, ...(meta ?? {}) }
}

/**
 * Extract `--resume <UUID>` from a shell autocommand. When set, the caller
 * already knows which Claude conversation this pane is attached to — we can
 * persist that on the leaf immediately and skip the lsof-based detection
 * sweep entirely. Critical: multiple Claude panes spawning into the same
 * cwd race the detection's mtime-based fallback and converge on whichever
 * .jsonl was written last, silently aliasing every pane to one session.
 */
export function extractResumeSessionId(command: string | undefined): string | undefined {
  if (!command) return undefined
  // Tolerate -- before/after other flags, and either bare UUID or surrounded
  // by whitespace/quotes. Anchored on the canonical UUID v4 shape.
  const m = command.match(/--resume[=\s]+(['"]?)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\1/i)
  return m?.[2]
}

export function isLeaf(node: SplitNode): node is LeafNode {
  return node.kind === 'leaf'
}

/** Walk the tree, collect all leaves in left-to-right / top-to-bottom order. */
export function leaves(node: SplitNode): LeafNode[] {
  if (isLeaf(node)) return [node]
  return [...leaves(node.a), ...leaves(node.b)]
}

/** Find a leaf by paneId. Returns null if not present. */
export function findLeaf(node: SplitNode, paneId: string): LeafNode | null {
  if (isLeaf(node)) return node.id === paneId ? node : null
  return findLeaf(node.a, paneId) ?? findLeaf(node.b, paneId)
}

/**
 * Split the pane identified by `paneId` in `direction`, creating a new leaf
 * that wraps `newSessionId`. The original leaf becomes the "a" side, the new
 * one becomes the "b" side.
 *
 * Returns the new tree (immutable update). Throws if paneId not found.
 */
export function splitPane(
  tree: SplitNode,
  paneId: string,
  direction: SplitDirection,
  newPaneId: string,
  newSessionId: string,
  branchId: string,
  newPaneMeta?: {
    paneKind?: PaneKind
    model?: string
    cwd?: string
    sshTarget?: string
    claudeSessionId?: string
    antigravitySessionId?: string
    antigravityTranscriptPath?: string
    codexSessionId?: string
    accountProfileId?: string
    accountPlacement?: AccountPlacement
    agentIdentity?: LeafNode['agentIdentity']
    viewKind?: string
    viewState?: Record<string, unknown>
    fleetId?: string
    fleetRole?: 'chief' | 'worker'
  },
): SplitNode {
  function recurse(node: SplitNode): SplitNode {
    if (isLeaf(node)) {
      if (node.id !== paneId) return node
      const branch: BranchNode = {
        id: branchId,
        kind: 'branch',
        direction,
        a: node,
        b: makeLeaf(newPaneId, newSessionId, newPaneMeta),
      }
      return branch
    }
    const a = recurse(node.a)
    const b = recurse(node.b)
    if (a === node.a && b === node.b) return node
    return { ...node, a, b }
  }
  const next = recurse(tree)
  if (next === tree) {
    throw new Error(`splitPane: pane ${paneId} not found`)
  }
  return next
}

/**
 * Remove the pane identified by `paneId`. If it was the sibling of a branch,
 * the branch collapses to the remaining sibling. If `paneId` is the root leaf,
 * returns null (caller should close the tab).
 */
export function closePane(tree: SplitNode, paneId: string): SplitNode | null {
  if (isLeaf(tree)) return tree.id === paneId ? null : tree

  function recurse(node: SplitNode): SplitNode | null {
    if (isLeaf(node)) return node.id === paneId ? null : node

    const a = recurse(node.a)
    const b = recurse(node.b)

    if (a === null && b === null) return null
    if (a === null) return b
    if (b === null) return a
    if (a === node.a && b === node.b) return node
    return { ...node, a, b }
  }

  return recurse(tree)
}

/**
 * Linear traversal order — left-to-right, top-to-bottom. Used for Cmd+[/]
 * "previous/next pane" navigation.
 */
export function paneOrder(tree: SplitNode): string[] {
  return leaves(tree).map((l) => l.id)
}

export function neighborPane(
  tree: SplitNode,
  currentPaneId: string,
  direction: 'prev' | 'next',
): string | null {
  const order = paneOrder(tree)
  const idx = order.indexOf(currentPaneId)
  if (idx === -1) return order[0] ?? null
  if (direction === 'next') return order[(idx + 1) % order.length] ?? null
  return order[(idx - 1 + order.length) % order.length] ?? null
}

/**
 * Build a rows×cols grid of panes. Panes are placed row-major: panes[r*cols+c]
 * lives at row r, column c. The resulting tree is composed of right-splits
 * within each row and a down-stack of those rows.
 *
 * The number of `panes` must equal rows*cols. Caller is responsible for
 * allocating pane/session IDs and branch IDs (passed via `branchIds` — a
 * supplier that returns a fresh ID each call).
 */
export function buildGrid(
  rows: number,
  cols: number,
  panes: Array<{ paneId: string; sessionId: string }>,
  nextBranchId: () => string,
): SplitNode {
  if (rows < 1 || cols < 1) throw new Error('buildGrid: rows and cols must be >= 1')
  if (panes.length !== rows * cols) {
    throw new Error(`buildGrid: expected ${rows * cols} panes, got ${panes.length}`)
  }

  const buildRow = (rowPanes: typeof panes): SplitNode => {
    if (rowPanes.length === 1) {
      return makeLeaf(rowPanes[0].paneId, rowPanes[0].sessionId)
    }
    // Left-leaning right-splits within the row
    const [head, ...tail] = rowPanes
    return {
      id: nextBranchId(),
      kind: 'branch',
      direction: 'right',
      a: makeLeaf(head.paneId, head.sessionId),
      b: buildRow(tail),
    }
  }

  const rowTrees: SplitNode[] = []
  for (let r = 0; r < rows; r++) {
    rowTrees.push(buildRow(panes.slice(r * cols, (r + 1) * cols)))
  }

  const stackDown = (rs: SplitNode[]): SplitNode => {
    if (rs.length === 1) return rs[0]
    const [head, ...tail] = rs
    return {
      id: nextBranchId(),
      kind: 'branch',
      direction: 'down',
      a: head,
      b: stackDown(tail),
    }
  }

  return stackDown(rowTrees)
}

/**
 * Compose a near-square grid from INTACT leaf objects, preserving every leaf
 * field (paneKind, sessionId, claudeSessionId, fleetId, …) — unlike `buildGrid`,
 * which rebuilds bare leaves from {paneId,sessionId}. Leaves are placed
 * row-major into `ceil(sqrt(n))` rows that differ by at most one leaf
 * (`evenRows`: 31 → 6, 5, 5, 5, 5, 5). A3 (358): every branch carries its
 * `splitRatio`, so the rows are of equal height and each row's panes split its
 * width evenly; the renderer's equal-AREA default (`balancedSplitPercent`) made
 * a lone last pane a full-width strip. Caller supplies a fresh-branch-id
 * generator. Used by fleet tiling to lay a chief + its workers side by side
 * without losing their live-session metadata.
 */
export function buildGridFromLeaves(leafNodes: LeafNode[], nextBranchId: () => string): SplitNode {
  if (leafNodes.length === 0) throw new Error('buildGridFromLeaves: need at least one leaf')
  if (leafNodes.length === 1) return leafNodes[0]

  // A chain of k nodes, each given an equal share: the first branch gives its `a` 1/k, the next 1/(k-1), …
  const chain = (nodes: SplitNode[], direction: SplitDirection): SplitNode => {
    if (nodes.length === 1) return nodes[0]
    const [head, ...tail] = nodes
    return { id: nextBranchId(), kind: 'branch', direction, splitRatio: 1 / nodes.length, a: head, b: chain(tail, direction) }
  }

  const rowTrees: SplitNode[] = []
  let at = 0
  for (const count of evenRows(leafNodes.length)) {
    rowTrees.push(chain(leafNodes.slice(at, at + count), 'right'))
    at += count
  }
  return chain(rowTrees, 'down')
}

/**
 * Update a single leaf by paneId, returning a new tree. Used to mutate
 * per-pane metadata (title, cwd, etc.) without rebuilding the whole tree.
 * Returns the same tree reference if no leaf matched.
 */
export function updateLeaf(
  tree: SplitNode,
  paneId: string,
  patch: Partial<Omit<LeafNode, 'id' | 'kind'>>,
): SplitNode {
  function recurse(node: SplitNode): SplitNode {
    if (isLeaf(node)) {
      if (node.id !== paneId) return node
      return { ...node, ...patch }
    }
    const a = recurse(node.a)
    const b = recurse(node.b)
    if (a === node.a && b === node.b) return node
    return { ...node, a, b }
  }
  return recurse(tree)
}

/**
 * Map every leaf in the tree through `fn`, returning a new tree (or the same
 * one if `fn` returned referentially-equal nodes for every leaf). Used by
 * restore-spawn to swap dead sessionIds for live ones across an entire tree
 * in one immutable update.
 */
export function mapLeaves(node: SplitNode, fn: (leaf: LeafNode) => LeafNode): SplitNode {
  if (isLeaf(node)) return fn(node)
  const a = mapLeaves(node.a, fn)
  const b = mapLeaves(node.b, fn)
  if (a === node.a && b === node.b) return node
  return { ...node, a, b }
}

/**
 * Re-key nodes in a subtree, returning a structural copy with fresh IDs. PTY
 * sessionIds are preserved — they're owned by the pty-manager, not the tree.
 *
 * Used before grafting a subtree from one tab into another, so branch IDs
 * don't collide across the merged tree.
 *
 * `opts.rekeyLeaves` (default true) controls whether leaf paneIds are also
 * re-keyed. Pass false to KEEP them: leaf paneIds are globally-unique UUIDs
 * (they never collide across tabs), and other subsystems key off the paneId —
 * notably the scrollback journal (`<paneId>.log`) and the live session's
 * journalKey. Re-keying a leaf would orphan its journal (its history would no
 * longer be found under the new id, and the old file gets pruned), so a merge
 * that moves live panes preserves their paneIds.
 */
export function rekeySubtree(
  node: SplitNode,
  freshId: () => string,
  opts?: { rekeyLeaves?: boolean },
): SplitNode {
  const rekeyLeaves = opts?.rekeyLeaves ?? true
  if (isLeaf(node)) return rekeyLeaves ? { ...node, id: freshId() } : node
  return {
    ...node,
    id: freshId(),
    a: rekeySubtree(node.a, freshId, opts),
    b: rekeySubtree(node.b, freshId, opts),
  }
}

/**
 * Replace the leaf at `paneId` with a new branch whose two sides are the
 * original leaf and the given `subtree`. `placement` chooses which side
 * `subtree` lands on:
 *   - 'after'  → subtree on the `b` side  (right of, or below, the original)
 *   - 'before' → subtree on the `a` side  (left of, or above, the original)
 *
 * Like `splitPane`, but with an arbitrary subtree instead of a fresh leaf.
 * Caller is responsible for ensuring no ID collisions (run `rekeySubtree`
 * first on subtrees from other trees).
 */
export function graftSubtree(
  tree: SplitNode,
  paneId: string,
  direction: SplitDirection,
  subtree: SplitNode,
  branchId: string,
  placement: 'before' | 'after',
): SplitNode {
  function recurse(node: SplitNode): SplitNode {
    if (isLeaf(node)) {
      if (node.id !== paneId) return node
      return {
        id: branchId,
        kind: 'branch',
        direction,
        a: placement === 'before' ? subtree : node,
        b: placement === 'before' ? node : subtree,
      }
    }
    const a = recurse(node.a)
    const b = recurse(node.b)
    if (a === node.a && b === node.b) return node
    return { ...node, a, b }
  }
  const next = recurse(tree)
  if (next === tree) throw new Error(`graftSubtree: pane ${paneId} not found`)
  return next
}

/**
 * Suggested panel size (in %) for the `a` subtree of a branch, computed
 * so each pane gets equal absolute area regardless of how the binary tree
 * is structured.
 */
export function balancedSplitPercent(branch: BranchNode): { a: number; b: number } {
  const total = leaves(branch).length
  const aCount = leaves(branch.a).length
  const pct = (aCount / total) * 100
  return { a: pct, b: 100 - pct }
}
