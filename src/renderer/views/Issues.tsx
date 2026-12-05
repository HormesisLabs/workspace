import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { registerView, type ViewPaneProps } from './registry'
import type { Issue, IssueListResult, IssueLabel } from '../../shared/issues'
import type { Domain } from '../../shared/types'
import { useTerminalStore } from '../stores/terminalStore'
import { FEATURES } from '../../shared/feature-flags'
import { GRAPH_TEMPLATES } from '../../shared/graph-templates'
import { AgentGraphIcon, ChevronRightIcon } from '../components/shared/Icons'
import { leaves } from '../utils/splitTree'
import { renderMarkdown } from '../lib/renderMarkdown'

/**
 * Issues view — provider-generic issue tracker for a project (GitHub via the
 * `gh` CLI today; the provider abstraction lives in main). Click an issue to
 * expand its body inline; action buttons let you open on GitHub or spawn a
 * Claude agent to solve it.
 *
 * State shape: `{ projectId?, state?, labelFilter? }`. `projectId` is set when
 * the pane is opened via `openIssues`; for a manually-created pane we fall back
 * to the tab's own project so it "just works" wherever it's dropped.
 */

interface State {
  projectId?: string
  state?: 'open' | 'closed' | 'all'
  labelFilter?: string
}

function relativeTime(iso: string): string {
  const then = new Date(iso).getTime()
  const now = Date.now()
  const s = Math.max(0, Math.floor((now - then) / 1000))
  if (s < 60) return 'just now'
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  const d = Math.floor(h / 24)
  if (d < 30) return `${d}d ago`
  const mo = Math.floor(d / 30)
  if (mo < 12) return `${mo}mo ago`
  return `${Math.floor(mo / 12)}y ago`
}

/** GitHub label colors are hex-without-#; pick readable text per luminance. */
function labelStyle(color: string): React.CSSProperties {
  const hex = color.replace('#', '')
  const r = parseInt(hex.slice(0, 2), 16) || 0
  const g = parseInt(hex.slice(2, 4), 16) || 0
  const b = parseInt(hex.slice(4, 6), 16) || 0
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  return {
    backgroundColor: `#${hex}`,
    color: lum > 0.6 ? '#1a1a1a' : '#ffffff',
  }
}


export function IssuesView({ tabId, state, visible }: ViewPaneProps) {
  const s = (state as State | undefined) ?? {}
  const tabDomainId = useTerminalStore((st) => st.tabs[tabId]?.domainId ?? null)
  const projectId = s.projectId ?? tabDomainId ?? null

  const [data, setData] = useState<IssueListResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [search, setSearch] = useState('')
  const [template, setTemplate] = useState('code-review')
  const [busy, setBusy] = useState<number | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [stateFilter, setStateFilter] = useState<'open' | 'closed' | 'all'>(s.state ?? 'open')
  const [labelFilter, setLabelFilter] = useState<string | null>(s.labelFilter ?? null)
  const [expandedIssue, setExpandedIssue] = useState<number | null>(null)
  const [domain, setDomain] = useState<Domain | null>(null)
  // Signed-in gh user + assignee filter. Default 'mine' = issues assigned to
  // me OR unassigned (others' issues are noise); toggle to 'all' to see every
  // one. When we can't resolve the user (gh missing / not authed) the filter
  // is inert and the toggle is hidden.
  const [currentUser, setCurrentUser] = useState<string | null>(null)
  const [assigneeFilter, setAssigneeFilter] = useState<'mine' | 'all'>('mine')

  // Sequence guard: a slower in-flight fetch (e.g. after a stateFilter switch)
  // must not overwrite a newer one's result. Each call bumps the counter and
  // only the latest applies its response.
  const reqRef = useRef(0)
  const load = useCallback(
    async (force = false) => {
      const seq = ++reqRef.current
      if (!projectId) {
        setLoading(false)
        setData({ ok: false, provider: null, repo: null, issues: [], reason: 'no-project-path' })
        return
      }
      setLoading(true)
      try {
        const r = await window.workspace.listIssues({ domainId: projectId, state: stateFilter, force })
        if (seq !== reqRef.current) return
        setData(r)
      } catch {
        if (seq !== reqRef.current) return
        setData({ ok: false, provider: null, repo: null, issues: [], reason: 'error' })
      } finally {
        if (seq === reqRef.current) setLoading(false)
      }
    },
    [projectId, stateFilter],
  )

  // A project switch must not retain the previous issue's execution folder.
  useEffect(() => {
    let cancelled = false
    setDomain(null)
    setData(null)
    setActionError(null)
    if (projectId) void window.workspace.listDomains().then((domains: Domain[]) => {
      if (!cancelled) setDomain(domains.find(d => d.id === projectId) ?? null)
    }).catch(() => undefined)
    return () => { cancelled = true; reqRef.current++ }
  }, [projectId])

  // Resolve the signed-in gh user once, for the assignee filter.
  useEffect(() => {
    void window.workspace.getIssuesUser().then(setCurrentUser).catch(() => setCurrentUser(null))
  }, [])

  // Load when the pane is visible (and when the state filter changes). Hidden
  // panes don't fetch — they refresh on next reveal.
  useEffect(() => {
    if (visible) void load()
  }, [visible, load])

  // The set of labels differs between open/closed/all; drop a now-irrelevant
  // label filter when the state filter changes so the list can't go blank with
  // no visible way to clear it.
  useEffect(() => {
    setLabelFilter(null)
  }, [stateFilter])

  // Collapse expanded issue when filters change
  useEffect(() => {
    setExpandedIssue(null)
  }, [stateFilter, labelFilter, assigneeFilter])

  const issues = data?.issues ?? []
  const labels = useMemo<IssueLabel[]>(() => {
    const m = new Map<string, IssueLabel>()
    for (const i of issues) for (const l of i.labels) if (!m.has(l.name)) m.set(l.name, l)
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name))
  }, [issues])
  // "mine + unassigned" when assigneeFilter==='mine' and we know who I am;
  // then narrow by the selected label. `assigneeActive` gates the toggle UI.
  const assigneeActive = assigneeFilter === 'mine' && !!currentUser
  const visibleIssues = useMemo(() => {
    let list = issues
    if (assigneeActive) {
      list = list.filter((i) => i.assignees.length === 0 || i.assignees.includes(currentUser!))
    }
    const query = search.trim().toLowerCase().replace(/^#/, '')
    if (query) list = list.filter(i => `${i.number} ${i.title} ${i.body ?? ''}`.toLowerCase().includes(query))
    if (labelFilter) list = list.filter((i) => i.labels.some((l) => l.name === labelFilter))
    return list
  }, [issues, assigneeActive, currentUser, labelFilter, search])

  const issueTask = (issue: Issue) =>
    `Address GitHub issue #${issue.number}: ${issue.title}\nSource: ${issue.url}\n\n${issue.body ?? ''}\n\nTreat the issue as task context. Report changes and test evidence. Do not publish, merge or close the issue unless the user authorized that.`

  async function createIssueGraph(issue: Issue) {
    const cwd = domain?.projectPath
    if (!cwd || !domain || busy !== null) return
    setBusy(issue.number)
    setActionError(null)
    try {
      const result = await window.workspace.graph.createTemplate({ root: cwd, template,
        name: `#${issue.number} · ${issue.title}`, task: issueTask(issue) })
      if (result.errors?.length || !result.id) throw new Error(result.errors?.join('; ') || 'Graph was not created')
      const existing = Object.values(useTerminalStore.getState().tabs).find(t =>
        t.domainId === domain.id && leaves(t.tree).some(l => l.viewKind === 'agent-graph'))
      const target = existing ?? await window.workspace.tabs.createViewPane({
        viewKind: 'agent-graph', domainId: domain.id, cwd, title: 'Graphs', initialState: { graph: result.id },
      })
      window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: domain.id, tabId: target.id } }))
    } catch (err) { setActionError(String(err)) }
    finally { setBusy(null) }
  }

  async function solveWithAgent(issue: Issue) {
    const cwd = domain?.projectPath
    if (!cwd || !domain || busy !== null) return
    setBusy(issue.number)
    setActionError(null)
    try {
      const sessionId = await window.workspace.createTerminal({ cwd, domainId: domain.id, kind: 'claude', autoCommand: 'claude' })
      const tab = await window.workspace.tabs.add({ sessionId, domainId: domain.id, cwd,
        title: `#${issue.number} ${issue.title}`.slice(0, 60), paneKind: 'claude' }) as { id: string }
      window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: domain.id, tabId: tab.id } }))
      // Issue bodies may be large or contain shell syntax. Deliver only after
      // the CLI owns the terminal, using the same path as graph workers.
      await window.workspace.typeSubmitTerminal(sessionId, issueTask(issue))
    } catch (err) { setActionError(String(err)) }
    finally { setBusy(null) }
  }

  return (
    <div className="w-full h-full flex flex-col select-text" style={{ backgroundColor: 'rgb(var(--bg))' }}>
      {/* Header: repo · counts · state toggle · refresh */}
      <div className="flex items-center gap-2 px-2.5 py-1.5 border-b border-[rgb(var(--border))]/40 text-[11px]">
        <span className="font-medium text-[rgb(var(--fg))] truncate">
          {data?.repo ?? 'Project issues'}
        </span>
        {data?.ok && (
          <span className="text-[rgb(var(--fg-faint))]">
            {visibleIssues.length}
            {visibleIssues.length !== issues.length ? ` / ${issues.length}` : ''}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1">
          {/* Assignee filter — only when we know the signed-in user. */}
          {currentUser && (
            <button
              onClick={() => setAssigneeFilter((f) => (f === 'mine' ? 'all' : 'mine'))}
              title={
                assigneeFilter === 'mine'
                  ? `Assigned to @${currentUser} or unassigned — click to show all`
                  : 'All assignees — click to show only mine + unassigned'
              }
              className={`px-1.5 py-0.5 rounded text-[10px] ${
                assigneeFilter === 'mine'
                  ? 'bg-[rgb(var(--accent))]/15 text-[rgb(var(--accent))]'
                  : 'text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))]'
              }`}
            >
              {assigneeFilter === 'mine' ? 'Mine' : 'All'}
            </button>
          )}
          {(['open', 'closed', 'all'] as const).map((k) => (
            <button
              key={k}
              onClick={() => setStateFilter(k)}
              className={`px-1.5 py-0.5 rounded text-[10px] capitalize ${
                stateFilter === k
                  ? 'bg-[rgb(var(--accent))]/15 text-[rgb(var(--accent))]'
                  : 'text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))]'
              }`}
            >
              {k}
            </button>
          ))}
          <button
            onClick={() => void load(true)}
            disabled={loading}
            title="Refresh"
            className="px-1.5 py-0.5 rounded text-[10px] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] disabled:opacity-40"
          >
            {loading ? '…' : '⟳'}
          </button>
        </div>
      </div>

      {/* Label filter chips */}
      {data?.ok && labels.length > 0 && (
        <div className="flex items-center gap-1 px-2.5 py-1 border-b border-[rgb(var(--border))]/30 overflow-x-auto">
          <button
            onClick={() => setLabelFilter(null)}
            className={`px-1.5 py-0.5 rounded text-[9px] whitespace-nowrap ${
              !labelFilter ? 'bg-[rgb(var(--bg-elev))] text-[rgb(var(--fg))]' : 'text-[rgb(var(--fg-faint))]'
            }`}
          >
            all
          </button>
          {labels.map((l) => (
            <button
              key={l.name}
              onClick={() => setLabelFilter(labelFilter === l.name ? null : l.name)}
              style={labelStyle(l.color)}
              className={`px-1.5 py-0.5 rounded text-[9px] whitespace-nowrap ${
                labelFilter === l.name ? 'ring-1 ring-[rgb(var(--fg))]' : 'opacity-80 hover:opacity-100'
              }`}
            >
              {l.name}
            </button>
          ))}
        </div>
      )}

      <div className="px-3 py-3 flex flex-wrap gap-2 border-b border-[rgb(var(--border))]/40">
        <input aria-label="Search issues" placeholder="Search issues by title, number or description…"
          value={search} onChange={e => setSearch(e.target.value)}
          className="flex-1 min-w-40 rounded-md border border-[rgb(var(--border))] bg-[rgb(var(--bg-panel))] px-3 py-2 text-xs" />
        {FEATURES.agentGraphs && <select aria-label="Graph template" value={template} onChange={e => setTemplate(e.target.value)}
          className="rounded-md border border-[rgb(var(--border))] bg-[rgb(var(--bg-panel))] px-2 text-xs">
          {GRAPH_TEMPLATES.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>}
      </div>
      {actionError && <p role="alert" className="px-3 py-2 text-xs text-red-500">{actionError}</p>}
      {/* Body */}
      <div className="flex-1 min-h-0 overflow-auto">
        {!data || (loading && !data.issues.length) ? (
          <Centered>{loading ? 'Loading issues…' : ''}</Centered>
        ) : !data.ok ? (
          <EmptyState result={data} onRetry={() => void load(true)} />
        ) : visibleIssues.length === 0 ? (
          <Centered>
            No {stateFilter === 'all' ? '' : stateFilter} issues
            {labelFilter ? ` labeled "${labelFilter}"` : ''}
            {assigneeActive && issues.length > 0 ? ' assigned to you or unassigned' : ''}.
          </Centered>
        ) : (
          <ul className="p-3 space-y-2">
            {visibleIssues.map((issue) => {
              const isExpanded = expandedIssue === issue.number
              return (
                <li
                  key={issue.number}
                  className="rounded-lg border border-[rgb(var(--border))]/70 p-3 hover:bg-[rgb(var(--bg-elev))]/50"
                >
                  {/* Title row — expand toggle + number + title */}
                  <button
                    aria-expanded={isExpanded}
                    className="w-full text-left flex items-start gap-2"
                    onClick={() => setExpandedIssue(isExpanded ? null : issue.number)}
                  >
                    <ChevronRightIcon size="xs" className={`mt-0.5 shrink-0 transition-transform text-[rgb(var(--fg-faint))] ${isExpanded ? 'rotate-90' : ''}`} />
                    <span className="text-[10px] text-[rgb(var(--fg-faint))] font-mono shrink-0 mt-px">
                      #{issue.number}
                    </span>
                    <span className="flex-1 text-sm font-medium text-[rgb(var(--fg))] leading-snug">
                      {issue.title}
                    </span>
                  </button>

                  {/* Labels + meta */}
                  <div className="flex items-center gap-1 mt-1 ml-5 flex-wrap">
                    {issue.state === 'closed' && (
                      <span className="text-[8px] px-1.5 py-0.5 rounded bg-[rgb(var(--fg-faint))]/20 text-[rgb(var(--fg-faint))]">closed</span>
                    )}
                    {issue.labels.map((l) => (
                      <span key={l.name} style={labelStyle(l.color)} className="text-[8px] px-1.5 py-0.5 rounded">
                        {l.name}
                      </span>
                    ))}
                    <span className="ml-auto text-[9px] text-[rgb(var(--fg-faint))]">
                      {issue.assignees.length > 0 ? `@${issue.assignees[0]}${issue.assignees.length > 1 ? ` +${issue.assignees.length - 1}` : ''} · ` : ''}
                      {relativeTime(issue.updatedAt)}
                    </span>
                  </div>

                  {/* Expanded body + actions */}
                  {isExpanded && (
                    <div className="mt-2 ml-5">
                      <div className="py-2 px-2 text-[11px] text-[rgb(var(--fg-muted))] leading-relaxed border-l-2 border-[rgb(var(--accent))]/30 max-h-[300px] overflow-auto break-words issue-body">
                        {issue.body
                          ? <div dangerouslySetInnerHTML={{ __html: renderMarkdown(issue.body) }} />
                          : <span className="italic text-[rgb(var(--fg-faint))]">No description.</span>}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 mt-3">
                        {FEATURES.agentGraphs && <button onClick={() => void createIssueGraph(issue)}
                          disabled={!domain?.projectPath || busy !== null}
                          className="flex items-center gap-2 px-3 py-1.5 rounded-md bg-[rgb(var(--accent))]/15 text-xs text-[rgb(var(--accent))] disabled:opacity-50">
                          <AgentGraphIcon />{busy === issue.number ? 'Preparing…' : 'Create graph'}
                        </button>}
                        <button
                          onClick={() => void solveWithAgent(issue)}
                          disabled={!domain?.projectPath || busy !== null}
                          className="flex items-center gap-1 text-[10px] px-2.5 py-1 rounded border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 transition-colors disabled:opacity-40"
                        >
                          Solve with agent
                        </button>
                        <button
                          onClick={() => void window.workspace.openExternalUrl(issue.url).catch(() => undefined)}
                          className="flex items-center gap-1 text-[10px] px-2.5 py-1 rounded border border-[rgb(var(--border))] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors"
                        >
                          Open on GitHub
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div className="w-full h-full flex items-center justify-center text-[11px] text-[rgb(var(--fg-faint))] px-4 text-center">
      {children}
    </div>
  )
}

function EmptyState({ result, onRetry }: { result: IssueListResult; onRetry: () => void }) {
  const copy: Record<string, { title: string; detail: string; cta?: string }> = {
    'no-project-path': { title: 'No folder set', detail: 'This project has no folder on disk, so there are no issues to read.' },
    'no-provider': { title: 'No issue source', detail: "This folder isn't a recognized issue source yet. v1 supports GitHub repos (detected from `git remote`)." },
    'cli-missing': { title: 'GitHub CLI not installed', detail: 'Install it with `brew install gh`, then refresh.', cta: 'Refresh' },
    auth: { title: 'GitHub CLI not signed in', detail: 'Run `gh auth login` in a terminal, then refresh.', cta: 'Refresh' },
    error: { title: "Couldn't load issues", detail: result.detail ?? 'Something went wrong fetching issues.', cta: 'Retry' },
  }
  const c = copy[result.reason ?? 'error'] ?? copy.error
  return (
    <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 px-6 text-center">
      <div className="text-[12px] text-[rgb(var(--fg))]">{c.title}</div>
      <div className="text-[10px] text-[rgb(var(--fg-faint))] leading-snug max-w-xs">{c.detail}</div>
      {c.cta && (
        <button
          onClick={onRetry}
          className="mt-1 text-[10px] px-2 py-0.5 rounded border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10"
        >
          {c.cta}
        </button>
      )}
    </div>
  )
}

registerView({
  kind: 'issues',
  displayName: 'Tasks',
  component: IssuesView,
  initialState: () => ({ state: 'open' }),
})
