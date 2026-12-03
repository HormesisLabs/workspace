import type { AgentPaneState } from '../../../shared/agent-busy'
import { addCounts, zeroCounts, type TimeWindow, type TokenCounts } from './token-usage'
import { pathKey } from '../../../shared/cwd-domain'

/**
 * The per-project resource ledger (R1a): project → group → agent, over a
 * window. Pure: `ledger-host.ts` gathers the inputs, this only aggregates.
 *
 * Attribution. A conversation's usage belongs to the pane that owns that
 * conversation id (live or archived), and through it to the pane's group and
 * project. A conversation no pane owns any more (closed pane, a `claude` run
 * outside Workspace) is attributed to the project whose path is the longest
 * prefix of its cwd, under the project's `unowned` bucket, so project totals
 * stay complete without inventing agents. Anything else lands in the
 * `(other)` project.
 *
 * Panes, states and terminals are the live picture at `generatedAt`; tokens
 * and working time are sums over the window.
 */

export type LedgerWindowKind = 'today' | '7d' | 'since'

export interface LedgerWindow extends TimeWindow {
  kind: LedgerWindowKind
}

export interface LedgerProjectInput {
  id: string
  name: string
  path: string | null
}

/** Structural subset of perf-awareness's ResourcePaneInput, so one gathered
 *  fleet can feed both the snapshot and the ledger. */
export interface LedgerPaneInput {
  sessionId: string
  paneId: string
  kind: 'claude' | 'codex'
  projectId: string | null
  group: string | null
  displayName: string
  role: string | null
  /** Archived panes have no state and are never counted as panes. */
  state: AgentPaneState | 'archived'
  /** The pane's provider conversation id (claudeSessionId / codexSessionId). */
  conversationId: string | null
  accountProfileId: string | null
}

/** One live PTY of any kind; `sessionId` matches a pane's for agent panes. */
export interface LedgerTerminalInput {
  sessionId: string
  projectId: string | null
  kind: string
}

export interface LedgerUsageInput {
  provider: 'claude' | 'codex'
  conversationId: string
  cwd: string | null
  /** Claude: the account whose transcript root held the file. */
  accountProfileId: string | null
  tokens: TokenCounts
  workingMs: number
}

export interface LedgerInput {
  window: LedgerWindow
  now: number
  projects: LedgerProjectInput[]
  panes: LedgerPaneInput[]
  terminals: LedgerTerminalInput[]
  usage: LedgerUsageInput[]
  /** Kernel-level PTY picture, when the host knows it. */
  ptys?: { live: number; ptmxMax: number | null } | null
}

export type StateCounts = Partial<Record<AgentPaneState, number>>

export interface ProviderTokens {
  claude: TokenCounts
  codex: TokenCounts
}

export interface LedgerAgent {
  sessionId: string
  paneId: string
  kind: 'claude' | 'codex'
  name: string
  role: string | null
  state: AgentPaneState | 'archived'
  accountProfileId: string | null
  terminals: number
  tokens: TokenCounts
  workingMs: number
  workingHours: number
}

export interface LedgerGroup {
  group: string | null
  panes: number
  byState: StateCounts
  terminals: number
  tokens: ProviderTokens
  workingMs: number
  workingHours: number
  agents: LedgerAgent[]
}

export interface LedgerProject {
  projectId: string | null
  name: string
  panes: number
  byState: StateCounts
  /** Live PTYs of this project, agent panes and shells alike. */
  terminals: number
  tokens: ProviderTokens
  /** Claude tokens by account profile. */
  byAccount: Record<string, TokenCounts>
  workingMs: number
  workingHours: number
  groups: LedgerGroup[]
  /** Usage attributed to the project by cwd only (no pane owns it now). */
  unowned: { conversations: number; tokens: ProviderTokens; workingMs: number }
}

export interface ResourceLedger {
  version: 1
  window: LedgerWindow
  generatedAt: number
  source: 'transcripts-undocumented'
  totals: {
    panes: number
    byState: StateCounts
    terminals: number
    ptys: { live: number; ptmxMax: number | null } | null
    tokens: ProviderTokens
    workingMs: number
    workingHours: number
  }
  projects: LedgerProject[]
  notes: string[]
}

export const OTHER_PROJECT = '(other)'
const DAY_MS = 24 * 3600_000

/** The window for a spec. `sinceAt` is required for 'since'; `dayStart` is
 *  the host's local midnight (a pure function cannot know the zone). */
export function resolveLedgerWindow(
  spec: { kind: LedgerWindowKind; sinceAt?: number | null },
  now: number,
  dayStart: number,
): LedgerWindow | { error: string } {
  if (spec.kind === 'today') return { kind: 'today', start: dayStart, end: now + 1 }
  if (spec.kind === '7d') return { kind: '7d', start: now - 7 * DAY_MS, end: now + 1 }
  if (spec.kind === 'since') {
    const at = spec.sinceAt
    if (typeof at !== 'number' || !Number.isFinite(at)) return { error: "window 'since' needs since=<ISO timestamp or epoch ms>" }
    if (at > now) return { error: 'since is in the future' }
    return { kind: 'since', start: at, end: now + 1 }
  }
  return { error: `unknown window '${String(spec.kind)}'; expected today, 7d or since` }
}

/** `2026-09-15T10:00:00Z`, `1757930400000` or `1757930400` → epoch ms. */
export function parseSinceParam(raw: unknown): number | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const s = raw.trim()
  if (/^\d+$/.test(s)) {
    const n = Number(s)
    return n < 1e12 ? n * 1000 : n
  }
  const t = Date.parse(s)
  return Number.isFinite(t) ? t : null
}

const hours = (ms: number): number => Math.round((ms / 3600_000) * 100) / 100
const providerTokens = (): ProviderTokens => ({ claude: zeroCounts(), codex: zeroCounts() })
const addProvider = (into: ProviderTokens, from: ProviderTokens): void => {
  addCounts(into.claude, from.claude)
  addCounts(into.codex, from.codex)
}
const bump = (counts: StateCounts, state: AgentPaneState): void => {
  counts[state] = (counts[state] ?? 0) + 1
}

/** Longest project path that is the cwd itself or a parent of it. */
export function projectForCwd(cwd: string | null, projects: LedgerProjectInput[]): string | null {
  if (!cwd) return null
  const c = pathKey(cwd)
  let best: { len: number; id: string } | null = null
  for (const p of projects) {
    if (!p.path) continue
    const root = pathKey(p.path)
    if (!root) continue
    if (c === root || c.startsWith(root + '/')) {
      if (!best || root.length > best.len) best = { len: root.length, id: p.id }
    }
  }
  return best?.id ?? null
}

interface AgentAcc extends LedgerAgent { }
interface GroupAcc {
  group: string | null
  panes: number
  byState: StateCounts
  terminals: number
  tokens: ProviderTokens
  workingMs: number
  agents: Map<string, AgentAcc>
}
interface ProjectAcc {
  projectId: string | null
  name: string
  panes: number
  byState: StateCounts
  terminals: number
  tokens: ProviderTokens
  byAccount: Record<string, TokenCounts>
  workingMs: number
  groups: Map<string, GroupAcc>
  unowned: { conversations: number; tokens: ProviderTokens; workingMs: number }
}

export function buildResourceLedger(input: LedgerInput): ResourceLedger {
  const names = new Map(input.projects.map((p) => [p.id, p.name]))
  const projects = new Map<string, ProjectAcc>()
  const project = (id: string | null): ProjectAcc => {
    const key = id ?? OTHER_PROJECT
    let p = projects.get(key)
    if (!p) {
      p = {
        projectId: id, name: id ? names.get(id) ?? id : OTHER_PROJECT, panes: 0, byState: {}, terminals: 0,
        tokens: providerTokens(), byAccount: {}, workingMs: 0, groups: new Map(),
        unowned: { conversations: 0, tokens: providerTokens(), workingMs: 0 },
      }
      projects.set(key, p)
    }
    return p
  }
  const group = (p: ProjectAcc, name: string | null): GroupAcc => {
    const key = name ?? ''
    let g = p.groups.get(key)
    if (!g) {
      g = { group: name, panes: 0, byState: {}, terminals: 0, tokens: providerTokens(), workingMs: 0, agents: new Map() }
      p.groups.set(key, g)
    }
    return g
  }

  // Terminals: every live PTY, counted on its project; agent panes also get theirs.
  const terminalsBySession = new Map<string, number>()
  for (const t of input.terminals) {
    terminalsBySession.set(t.sessionId, (terminalsBySession.get(t.sessionId) ?? 0) + 1)
    project(t.projectId).terminals += 1
  }

  // Panes: the live fleet, plus archived panes for attribution only.
  const byConversation = new Map<string, { agent: AgentAcc; group: GroupAcc; project: ProjectAcc }>()
  for (const pane of input.panes) {
    const p = project(pane.projectId)
    const g = group(p, pane.group)
    const terminals = terminalsBySession.get(pane.sessionId) ?? 0
    const agent: AgentAcc = {
      sessionId: pane.sessionId, paneId: pane.paneId, kind: pane.kind, name: pane.displayName, role: pane.role,
      state: pane.state, accountProfileId: pane.accountProfileId, terminals, tokens: zeroCounts(), workingMs: 0, workingHours: 0,
    }
    g.agents.set(pane.sessionId, agent)
    if (pane.state !== 'archived') {
      p.panes += 1
      g.panes += 1
      bump(p.byState, pane.state)
      bump(g.byState, pane.state)
      g.terminals += terminals
    }
    if (pane.conversationId) {
      const key = `${pane.kind}:${pane.conversationId}`
      // Two panes on one conversation (a moved agent's frozen original and its
      // live copy): the live one owns the usage.
      const prev = byConversation.get(key)
      if (!prev || (prev.agent.state === 'archived' && pane.state !== 'archived')) byConversation.set(key, { agent, group: g, project: p })
    }
  }

  // Usage: onto the owning agent, else onto the project by cwd.
  for (const u of input.usage) {
    const owner = byConversation.get(`${u.provider}:${u.conversationId}`)
    const p = owner?.project ?? project(projectForCwd(u.cwd, input.projects))
    addCounts(p.tokens[u.provider], u.tokens)
    p.workingMs += u.workingMs
    if (u.provider === 'claude') {
      const acct = u.accountProfileId ?? owner?.agent.accountProfileId ?? 'unknown'
      p.byAccount[acct] = addCounts(p.byAccount[acct] ?? zeroCounts(), u.tokens)
    }
    if (owner) {
      addCounts(owner.agent.tokens, u.tokens)
      owner.agent.workingMs += u.workingMs
      addCounts(owner.group.tokens[u.provider], u.tokens)
      owner.group.workingMs += u.workingMs
    } else {
      p.unowned.conversations += 1
      addCounts(p.unowned.tokens[u.provider], u.tokens)
      p.unowned.workingMs += u.workingMs
    }
  }

  const totals: ResourceLedger['totals'] = {
    panes: 0, byState: {}, terminals: input.terminals.length, ptys: input.ptys ?? null,
    tokens: providerTokens(), workingMs: 0, workingHours: 0,
  }
  const outProjects: LedgerProject[] = []
  for (const p of projects.values()) {
    totals.panes += p.panes
    for (const [s, n] of Object.entries(p.byState)) totals.byState[s as AgentPaneState] = (totals.byState[s as AgentPaneState] ?? 0) + (n ?? 0)
    addProvider(totals.tokens, p.tokens)
    totals.workingMs += p.workingMs
    const groups: LedgerGroup[] = [...p.groups.values()]
      .map((g) => ({
        group: g.group, panes: g.panes, byState: g.byState, terminals: g.terminals, tokens: g.tokens,
        workingMs: g.workingMs, workingHours: hours(g.workingMs),
        agents: [...g.agents.values()]
          .map((a) => ({ ...a, workingHours: hours(a.workingMs) }))
          .sort((a, b) => b.tokens.out - a.tokens.out || b.workingMs - a.workingMs || a.name.localeCompare(b.name)),
      }))
      .filter((g) => g.panes > 0 || g.agents.some((a) => a.tokens.turns > 0 || a.workingMs > 0))
      .sort((a, b) => (b.tokens.claude.out + b.tokens.codex.out) - (a.tokens.claude.out + a.tokens.codex.out) || (a.group ?? '').localeCompare(b.group ?? ''))
    outProjects.push({
      projectId: p.projectId, name: p.name, panes: p.panes, byState: p.byState, terminals: p.terminals, tokens: p.tokens,
      byAccount: p.byAccount, workingMs: p.workingMs, workingHours: hours(p.workingMs), groups, unowned: p.unowned,
    })
  }
  totals.workingHours = hours(totals.workingMs)
  outProjects.sort((a, b) => (b.tokens.claude.out + b.tokens.codex.out) - (a.tokens.claude.out + a.tokens.codex.out) || b.panes - a.panes || a.name.localeCompare(b.name))

  return {
    version: 1,
    window: input.window,
    generatedAt: input.now,
    source: 'transcripts-undocumented',
    totals,
    projects: outProjects.filter((p) => p.panes > 0 || p.terminals > 0 || p.tokens.claude.turns > 0 || p.tokens.codex.turns > 0),
    notes: [
      'Tokens and working time are read from Claude and Codex transcripts (undocumented formats). Claude messages are deduplicated by message.id; Codex uses cumulative total_token_usage deltas. freshIn = input not read from the cache (fresh input + cache writes).',
      'Working time is the union of the agent turns inside the window (Claude turn_duration, Codex task_started..task_complete), capped at wall-clock time per agent.',
      'Panes, states and terminals are live at generatedAt; archived panes are listed for attribution but not counted. unowned = conversations no open pane owns, attributed to the project by cwd.',
    ],
  }
}
