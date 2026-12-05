import { visibleAgentStatus, type AgentSessionFacts, type AgentAvailability } from '../../shared/agent-visible-status'
import { rowLeadMembership } from '../../shared/lead-membership'
import type { AgentPaneState } from '../../shared/agent-busy'
import type { AgentActivitySnapshot } from './pty-manager'
import type { LivenessVerdict, PaneLiveness } from './agent-liveness'
import type { tabStore } from './tab-store'
import type { SetupNeedFields } from './agent-setup-need'

/**
 * The coordinator's view of the fleet: `/api/agents/active` and
 * `workspace.agents.list` (D3/D4).
 *
 * D3: a coordinator could not tell working from blocked from idle, nor whether
 * a human had just typed into a pane — though the status bar computes both.
 * Every row now carries that same answer (`state`, from agentStateOf) and the
 * two attribution stamps.
 *
 * D4: at 184 panes the full listing was 125k characters, over the tool-result
 * limit. Filters narrow the set server-side, and `compact` renders each agent
 * as ONE line of text: the MCP server pretty-prints results, so an object per
 * row cost ~360 chars on the real fleet (71.8k at 196 panes, still over the
 * limit). A line is ~133 (26k for the same live fleet at 197 panes). Get the
 * full row by filtering to its sessionId.
 *
 * Pure: the route hands in the panes, the activity snapshot and a name resolver.
 */

export type ActiveAgentPane = ReturnType<typeof tabStore.listActiveAgentPanes>[number]

/** 437: `asleep` = a pane with no agent running that wakes on reveal or input (state unknown + availability suspended);
 *  agents.list says so instead of "unknown". */
export type ListedAgentState = AgentPaneState | 'asleep'
export const AGENT_STATES: readonly ListedAgentState[] = ['starting', 'working', 'blocked', 'awaiting', 'idle', 'monitoring', 'asleep', 'unknown', 'hung', 'gone']

export interface AgentListFilters {
  /** Project name (case-insensitive) or exact project id. */
  project?: string
  /** Tab group name, case-insensitive. */
  group?: string
  /** Any of these states. */
  states?: ListedAgentState[]
  /** Case-insensitive substring over name, role, title, project, cwd and ids. */
  query?: string
  compact?: boolean
  /** Archived panes (no PTY): 'include' (default), 'exclude' or 'only'. */
  archived?: 'include' | 'exclude' | 'only'
}

const str = (v: unknown): string | undefined => {
  const first = Array.isArray(v) ? v[0] : v
  return typeof first === 'string' && first.trim() ? first.trim() : undefined
}

/** Query string (GET) → filters. States accept `working,blocked` or a repeated param. */
export function parseAgentListQuery(q: Record<string, unknown>): AgentListFilters | { error: string } {
  const rawStates = ([] as unknown[]).concat(q.state ?? [])
    .flatMap((v) => (typeof v === 'string' ? v.split(',') : []))
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean)
  const bad = rawStates.filter((v) => !AGENT_STATES.includes(v as ListedAgentState))
  if (bad.length) return { error: `unknown state ${bad.map((b) => `'${b}'`).join(', ')}; expected one of ${AGENT_STATES.join(', ')}` }
  const compact = str(q.compact)?.toLowerCase()
  const archived = str(q.archived)?.toLowerCase()
  if (archived && !['include', 'exclude', 'only'].includes(archived)) return { error: "archived must be 'include', 'exclude' or 'only'" }
  return {
    project: str(q.project),
    group: str(q.group),
    states: rawStates.length ? (rawStates as ListedAgentState[]) : undefined,
    query: str(q.query),
    compact: compact === 'true' || compact === '1',
    archived: archived as AgentListFilters['archived'],
  }
}

export interface AgentRow {
  sessionId: string
  tabId: string
  paneId: string
  kind: ActiveAgentPane['kind']
  group: string | null
  projectId: string | null
  claudeSessionId: string | null
  codexSessionId: string | null
  project: string | null
  cwd: string
  title: string
  /** GAPS 10 / context caps: the agent pane that spawned this one; absent for a human-created pane (never rotated automatically). */
  spawnedByPaneId?: string
  displayName: string
  agentIdentity: ActiveAgentPane['agentIdentity']
  /** Stable role label: the role allocated with the pane's identity. Renaming a
   *  pane changes displayName, never this. Null for panes from before identities. */
  role: string | null
  /** #107 gap 3: explicit Leadership membership — true when the tab is in
   *  the 'Lead' group or the identity is a user-sourced 'Lead' role
   *  (promoteLead / openClaudePane lead:true). The automatic role label
   *  ('Agent') never decides this; `leadVia` says which key applied. */
  lead: boolean
  leadVia: 'lead-group' | 'lead-identity' | null
  /** The status bar's answer. A listed pane with no agent-kind PTY session
   *  (a shell promoted to an agent after spawn) is 'gone', exactly as
   *  TERMINAL_AGENT_PANES reports it to the status bar. */
  state: ListedAgentState
  availability?: AgentAvailability
  lastHumanInputAt: number | null
  lastAgentOutputAt: number | null
  /** Legacy epoch milliseconds, NOT a duration. */
  lastActivityMs: number
  lastActivityAt: number | null
  /** Milliseconds since lastActivityAt at the response clock; null if unknown. */
  idleForMs: number | null
  isSelf: boolean
  /** Is this pane a REAL target (agent-liveness.ts)? `state` says what the
   *  agent is DOING; this says whether there is an agent to do it. A `stuck`
   *  pane reads `idle` in `state` — that is exactly how 29 Codex panes looked
   *  healthy for 15 hours. Absent until the liveness sweep has seen the pane. */
  runtimeCapability?: LivenessVerdict['capability']
  liveness?: PaneLiveness
  /** Why, in one sentence, when it is not `live`. */
  livenessDetail?: string
  /** Claude panes: the account the session RUNS on (account-truth) — `observed`
   *  from its process/transcript when there is evidence, else the record's pin. */
  accountProfileId?: string
  accountSource?: 'pinned' | 'observed'
  accountLabel?: string | null
  /** True for an archived pane: no PTY and no process; queueInput to its
   *  sessionId wakes it (resumes the conversation, then delivers). */
  archived?: true
  archivedAt?: number
  archiveReason?: string
  /** 415: the pane sits on a setup screen only the human can clear ('trust-folder' with `folder`, 'sign-in', 509 'accept-terms');
   *  `needsDetail` says so in plain words. Absent otherwise. */
  needs?: SetupNeedFields['needs']
  folder?: string
  needsDetail?: string
  /** 579/671: 'osc7501' when the agent's own status report decided `state`; 'inferred' when a hook, the screen, a transcript,
   *  a boot or the listing itself (restoring, queued: r1) did. Absent for a pane with no live agent session (archived). */
  statusSource?: AgentActivitySnapshot['statusSource']
  /** The current run's report, in the protocol's words (`state` reads `idle` for both done and error; this tells them
   *  apart). Present whenever the run has reported, also when `statusSource` is 'inferred'. */
  programStatus?: AgentActivitySnapshot['programStatus']
}

/** Column order of a compact line. Ages are time since the stamp, '-' for never. */
export const COMPACT_COLUMNS = 'sessionId | state | kind | project/group | name | human input age | agent output age | account(source) [| self] [| runtime:status] [| needs:trust-folder, sign-in, accept-terms or codex-update] [| osc7501:reported state, "(inferred)" when Workspace\'s own reading decided state; none: never reported]'

const COMPACT_NAME_MAX = 60

/** Leading spinner/status glyphs Claude animates in its title: noise, and not stable. */
const TITLE_GLYPHS_RE = /^[\u2800-\u28FF\u2733\u273B\u273D\u2736\u2722\u00B7*\s]+/

export function formatAge(at: number | null, now: number): string {
  if (!at) return '-'
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 48 * 3600) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86400)}d`
}

/** One agent as one line — see COMPACT_COLUMNS. `|` inside values becomes `/`. */
export function compactAgentLine(row: AgentRow, now: number): string {
  const clean = (v: string) => v.replace(/\|/g, '/').replace(/\s+/g, ' ').trim()
  let name = clean(row.displayName.replace(TITLE_GLYPHS_RE, ''))
  // The role is usually already in an identity name ("the agent — Reviewer").
  if (row.role && !name.includes(row.role)) name = `${name} (${clean(row.role)})`
  if (name.length > COMPACT_NAME_MAX) name = `${name.slice(0, COMPACT_NAME_MAX - 1)}…`
  const where = row.project || row.group ? clean([row.project ?? '-', row.group].filter(Boolean).join('/')) : '-'
  const account = row.accountProfileId ? `${clean(row.accountLabel ?? row.accountProfileId)}(${row.accountSource === 'observed' ? 'obs' : 'pin'})` : '-'
  const cols = [row.sessionId, row.archived ? 'archived' : row.state, row.kind, where, name || '-', formatAge(row.lastHumanInputAt, now), formatAge(row.lastAgentOutputAt, now), account]
  if (row.isSelf) cols.push('self')
  if (row.runtimeCapability?.state === 'runtime-unavailable') cols.push('runtime:unavailable')
  if (row.needs) cols.push(`needs:${row.needs}`)
  // 671 D3: the report, and `(inferred)` when Workspace's own reading decided `state` instead. No column: never reported.
  if (row.programStatus) cols.push(`osc7501:${row.programStatus.state}${row.programStatus.kind ? `/${row.programStatus.kind}` : ''}${row.statusSource === 'osc7501' ? '' : ' (inferred)'}`)
  return cols.join(' | ')
}

function matches(row: AgentRow, f: AgentListFilters): boolean {
  if (f.project) {
    const p = f.project.toLowerCase()
    if (row.projectId !== f.project && row.project?.toLowerCase() !== p) return false
  }
  if (f.group && row.group?.toLowerCase() !== f.group.toLowerCase()) return false
  if (f.archived === 'exclude' && row.archived) return false
  if (f.archived === 'only' && !row.archived) return false
  if (f.states && !f.states.includes(row.state)) return false
  if (f.query) {
    const q = f.query.toLowerCase()
    const hay = [row.displayName, row.role, row.title, row.agentIdentity?.name, row.project, row.group, row.cwd, row.sessionId, row.paneId]
    if (!hay.some((h) => typeof h === 'string' && h.toLowerCase().includes(q))) return false
  }
  return true
}

export type ArchivedAgentPane = ActiveAgentPane & { archived: true; archivedAt: number; archiveReason: string }

function activityTimes(stamp: number | undefined, now: number): Pick<AgentRow, 'lastActivityAt' | 'idleForMs'> {
  const lastActivityAt = typeof stamp === 'number' && Number.isFinite(stamp) && stamp > 0 ? stamp : null
  return { lastActivityAt, idleForMs: lastActivityAt === null ? null : Math.max(0, now - lastActivityAt) }
}

/** 437: the row's state: an asleep pane (unknown + suspended) reads `asleep`, never "unknown". */
function listedStatus<T extends { state: AgentPaneState; availability?: AgentAvailability }>(v: T): Omit<T, 'state'> & { state: ListedAgentState } {
  return v.state === 'unknown' && v.availability === 'suspended' ? { ...v, state: 'asleep' } : v
}

export function buildAgentList(input: {
  panes: ActiveAgentPane[]
  /** Archived agent panes, listed with `archived: true` and state 'idle'. */
  archived?: ArchivedAgentPane[]
  sessionFacts?: (sessionId: string) => AgentSessionFacts | undefined
  activity: Map<string, AgentActivitySnapshot>
  selfSession: string | null
  resolveProjectName: (projectId: string | null) => string | null
  /** account-truth: the effective account of a Claude pane and where it came
   *  from (null: not a Claude pane / unknown → the record's pin). */
  accountFacts?: (paneId: string, pinned: string | null | undefined) => { accountProfileId: string; accountSource: 'pinned' | 'observed' }
  accountLabel?: (profileId: string) => string | null
  /** The liveness sweep's verdict for a pane, when it has one. */
  liveness?: (sessionId: string) => LivenessVerdict | undefined
  /** 415: the setup screen a live pane sits on, when only the human can clear it. */
  setupNeed?: (sessionId: string, pane: ActiveAgentPane) => SetupNeedFields | null
  filters?: AgentListFilters
  now?: number
}): AgentListResult {
  const filters = input.filters ?? {}
  const now = input.now ?? Date.now()
  const rows: AgentRow[] = input.panes.map((p) => {
    const a = input.activity.get(p.sessionId)
    const status = listedStatus(visibleAgentStatus(a?.state ?? 'gone', p.restoringAsleep ? 'asleep' : p.restoring, input.sessionFacts?.(p.sessionId), input.liveness?.(p.sessionId), now))
    return {
      sessionId: p.sessionId,
      tabId: p.tabId,
      paneId: p.paneId,
      kind: p.kind,
      group: p.group,
      projectId: p.domainId,
      claudeSessionId: p.claudeSessionId,
      codexSessionId: p.codexSessionId,
      project: input.resolveProjectName(p.domainId),
      cwd: p.cwd,
      title: p.title ?? p.tabTitle,
      ...(p.spawnedByPaneId ? { spawnedByPaneId: p.spawnedByPaneId } : {}),
      displayName: p.displayName,
      agentIdentity: p.agentIdentity,
      role: p.agentIdentity?.role ?? null,
      lead: rowLeadMembership(p) !== null,
      leadVia: rowLeadMembership(p),
      ...status,
      // 671 r1: who decided the row. A listing that replaced `state` (restoring, queued) decided it itself, so `inferred`; the
      // run's report, when there is one, still rides along.
      ...(a?.statusSource ? { statusSource: status.state === a.state ? a.statusSource : 'inferred' as const, ...(a.programStatus ? { programStatus: a.programStatus } : {}) } : {}),
      lastHumanInputAt: a?.lastHumanInputAt ?? null,
      lastAgentOutputAt: a?.lastAgentOutputAt ?? null,
      lastActivityMs: p.lastActivityMs, ...activityTimes(p.lastActivityMs, now),
      isSelf: input.selfSession != null && p.sessionId === input.selfSession,
      ...livenessFields(input.liveness?.(p.sessionId)),
      ...accountFields(p, input),
      ...(input.setupNeed?.(p.sessionId, p) ?? {}),
    }
  })
  for (const p of input.archived ?? []) {
    rows.push({
      sessionId: p.sessionId, tabId: p.tabId, paneId: p.paneId, kind: p.kind, group: p.group, projectId: p.domainId,
      claudeSessionId: p.claudeSessionId, codexSessionId: p.codexSessionId, project: input.resolveProjectName(p.domainId),
      cwd: p.cwd, title: p.title ?? p.tabTitle, displayName: p.displayName, agentIdentity: p.agentIdentity,
      role: p.agentIdentity?.role ?? null, lead: rowLeadMembership(p) !== null, leadVia: rowLeadMembership(p),
      state: 'idle', lastHumanInputAt: null, lastAgentOutputAt: null,
      lastActivityMs: p.lastActivityMs, ...activityTimes(p.lastActivityMs, now), isSelf: false,
      archived: true, archivedAt: p.archivedAt, archiveReason: p.archiveReason,
      ...accountFields(p, input),
    })
  }
  const kept = rows.filter((r) => matches(r, filters)).sort((a, b) => b.lastActivityMs - a.lastActivityMs)
  if (filters.compact) {
    return { total: rows.length, matched: kept.length, now, columns: COMPACT_COLUMNS, agents: kept.map((r) => compactAgentLine(r, now)) }
  }
  return { agents: kept, total: rows.length, matched: kept.length, now }
}

/** A row's liveness, when the sweep has a verdict. `live` carries no detail —
 *  the common case must not cost a line in a fleet-sized listing. */
function livenessFields(v: LivenessVerdict | undefined): Pick<AgentRow, 'liveness' | 'livenessDetail'> & { runtimeCapability?: LivenessVerdict['capability'] } {
  if (!v) return {}
  return { ...(v.liveness === 'live' ? { liveness: v.liveness } : { liveness: v.liveness, livenessDetail: v.detail }), ...(v.capability ? { runtimeCapability: v.capability } : {}) }
}

/** The account fields of a Claude row: observed truth when the host has it,
 *  else the record's pin. Non-Claude panes carry none. */
function accountFields(p: { kind: string; paneId: string; accountProfileId?: string | null }, input: { accountFacts?: (paneId: string, pinned: string | null | undefined) => { accountProfileId: string; accountSource: 'pinned' | 'observed' }; accountLabel?: (id: string) => string | null }): Pick<AgentRow, 'accountProfileId' | 'accountSource' | 'accountLabel'> {
  if (p.kind !== 'claude') return {}
  const facts = input.accountFacts ? input.accountFacts(p.paneId, p.accountProfileId) : { accountProfileId: p.accountProfileId ?? 'acct_default_claude', accountSource: 'pinned' as const }
  return { accountProfileId: facts.accountProfileId, accountSource: facts.accountSource, accountLabel: input.accountLabel?.(facts.accountProfileId) ?? null }
}

export type AgentListResult =
  | { agents: AgentRow[]; total: number; matched: number; now: number }
  | { agents: string[]; total: number; matched: number; now: number; columns: string }
