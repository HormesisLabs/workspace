import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { registerView, type ViewPaneProps } from './registry'
import { FEATURES } from '../../shared/feature-flags'
import type { DailyTodo, DailySummaryDay, Domain } from '../../shared/types'
import type { Issue, IssueListResult } from '../../shared/issues'
import { claudeEnvPrefix, claudeThemeFlag, shellQuote } from '../../shared/claude'
import { currentAppliedTheme } from '../lib/theme'
import { renderMarkdown } from '../lib/renderMarkdown'

/**
 * Daily log — the founder's personal, cross-project day tracker (separate from
 * the project Kanban). Left: the selected day's list (quick add + check off)
 * plus a collapsible cross-project GitHub issues tracker.
 * Right: a month calendar; click any day to look back at what you did. Agents
 * can auto-append accomplishments (source='agent'), shown with a ✦ marker.
 */

function ymd(y: number, m1: number, d: number): string {
  return `${y}-${String(m1).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}
function todayStr(): string {
  const d = new Date()
  return ymd(d.getFullYear(), d.getMonth() + 1, d.getDate())
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']

function prettyDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dt.getDay()]
  return `${wd} ${MONTHS[m - 1]} ${d}`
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


type ProjectIssues = { domain: Domain; result: IssueListResult }

interface State {
  selectedDate?: string
  issuesCollapsed?: boolean
  /** When set, Daily scopes its Issues section to this project only (the tab
   *  is opened per-project from the sidebar). Absent = show all projects. */
  domainId?: string
}

function DailyView({ tabId, paneId, state, visible }: ViewPaneProps) {
  const s = (state as State | undefined) ?? {}
  const scopeDomainId = typeof s.domainId === 'string' ? s.domainId : undefined
  // Guard against a corrupted persisted value (would yield NaN month math).
  const initialSelected =
    s.selectedDate && /^\d{4}-\d{2}-\d{2}$/.test(s.selectedDate) ? s.selectedDate : todayStr()
  const [selected, setSelected] = useState(initialSelected)
  // Calendar cursor (which month is shown), derived initially from selected.
  const [cursor, setCursor] = useState(() => {
    const [y, m] = selected.split('-').map(Number)
    return { y, m: m - 1 } // m is 0-based here
  })
  const [todos, setTodos] = useState<DailyTodo[]>([])
  const [summary, setSummary] = useState<Map<string, DailySummaryDay>>(new Map())
  const [draft, setDraft] = useState('')

  // --- Issues state ---
  const [projectIssues, setProjectIssues] = useState<ProjectIssues[]>([])
  const [issuesLoading, setIssuesLoading] = useState(false)
  const [issuesCollapsed, setIssuesCollapsed] = useState(s.issuesCollapsed ?? false)
  // Composite key `${domainId}-${issueNumber}` — Daily lists issues from several
  // projects at once, so a bare issue number would expand the same-numbered
  // issue in every project.
  const [expandedIssue, setExpandedIssue] = useState<string | null>(null)
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(new Set())
  // Signed-in gh user + assignee filter. Default 'mine' = assigned to me OR
  // unassigned (others' issues are noise); toggle to 'all'. Inert + hidden
  // when we can't resolve the user (gh missing / not authed).
  const [currentUser, setCurrentUser] = useState<string | null>(null)
  const [assigneeFilter, setAssigneeFilter] = useState<'mine' | 'all'>('mine')

  const monthRange = useMemo(() => {
    const from = ymd(cursor.y, cursor.m + 1, 1)
    const to = ymd(cursor.y, cursor.m + 1, new Date(cursor.y, cursor.m + 1, 0).getDate())
    return { from, to }
  }, [cursor])

  const loadDay = useCallback(async () => {
    setTodos(await window.workspace.daily.list(selected).catch(() => []))
  }, [selected])

  const loadSummary = useCallback(async () => {
    const rows = await window.workspace.daily.summary(monthRange.from, monthRange.to).catch(() => [])
    setSummary(new Map(rows.map((r) => [r.date, r] as const)))
  }, [monthRange])

  // Sequence guard: a slower fetch (e.g. after a scope change) must not
  // overwrite a newer one's result.
  const issuesReqRef = useRef(0)
  const loadIssues = useCallback(async (force = false) => {
    const seq = ++issuesReqRef.current
    setIssuesLoading(true)
    try {
      const domains: Domain[] = await window.workspace.listDomains().catch(() => [])
      const withPath = domains.filter(
        (d) => d.projectPath && (!scopeDomainId || d.id === scopeDomainId),
      )
      const results = await Promise.allSettled(
        withPath.map(async (domain) => {
          const result = await window.workspace.listIssues({ domainId: domain.id, state: 'open', force })
          return { domain, result } as ProjectIssues
        }),
      )
      if (seq !== issuesReqRef.current) return
      const successful = results
        .filter((r): r is PromiseFulfilledResult<ProjectIssues> => r.status === 'fulfilled')
        .map((r) => r.value)
        .filter((pi) => pi.result.ok && pi.result.issues.length > 0)
      setProjectIssues(successful)
    } catch {
      if (seq !== issuesReqRef.current) return
      setProjectIssues([])
    } finally {
      if (seq === issuesReqRef.current) setIssuesLoading(false)
    }
  }, [scopeDomainId])

  // Resolve the signed-in gh user once, for the assignee filter.
  useEffect(() => {
    void window.workspace.getIssuesUser().then(setCurrentUser).catch(() => setCurrentUser(null))
  }, [])

  useEffect(() => {
    void loadDay()
  }, [loadDay])
  useEffect(() => {
    void loadSummary()
  }, [loadSummary])
  useEffect(() => {
    if (visible) void loadIssues()
  }, [visible, loadIssues])

  // Live-refresh on any daily mutation (e.g. an agent auto-captured something).
  useEffect(() => {
    if (!visible) return
    const off = window.workspace.daily.onChanged(() => {
      void loadDay()
      void loadSummary()
    })
    return off
  }, [visible, loadDay, loadSummary])

  // Persist the selected day + issues collapsed state.
  useEffect(() => {
    void window.workspace.tabs.updateViewState(tabId, paneId, { selectedDate: selected, issuesCollapsed }).catch(() => undefined)
  }, [selected, issuesCollapsed, tabId, paneId])

  async function add() {
    const text = draft.trim()
    if (!text) return
    try {
      // Clear the draft only AFTER the write succeeds — clearing first meant a
      // failed add (main not ready / write error, swallowed by the old .catch)
      // silently lost the just-typed todo with nothing persisted.
      await window.workspace.daily.add({ date: selected, text })
      setDraft('')
      await loadDay()
      await loadSummary()
    } catch {
      // Keep the draft so the user doesn't lose what they typed.
    }
  }
  async function toggle(t: DailyTodo) {
    await window.workspace.daily.update({ id: t.id, done: !t.done }).catch(() => undefined)
    await loadDay()
    await loadSummary()
  }
  async function remove(t: DailyTodo) {
    await window.workspace.daily.delete(t.id).catch(() => undefined)
    await loadDay()
    await loadSummary()
  }

  async function solveWithAgent(issue: Issue, domain: Domain) {
    const cwd = domain.projectPath
    if (!cwd) return
    const prompt = `Fix GitHub issue #${issue.number}: ${issue.title}${issue.body ? '\n\n' + issue.body : ''}`
    const autoCommand = [
      claudeEnvPrefix(currentAppliedTheme()),
      `claude ${claudeThemeFlag(currentAppliedTheme())} ${shellQuote(prompt)}`,
    ].filter(Boolean).join(' ')

    const sessionId = await window.workspace.createTerminal({
      cwd,
      domainId: domain.id,
      kind: 'claude',
      autoCommand,
    })
    const tab = (await window.workspace.tabs.add({
      sessionId,
      domainId: domain.id,
      cwd,
      title: `# ${issue.number} ${issue.title}`.slice(0, 60),
      paneKind: 'claude',
    })) as { id: string } | null
    if (tab) {
      window.dispatchEvent(
        new CustomEvent('workspace-navigate', { detail: { domainId: domain.id, tabId: tab.id } }),
      )
    }
  }

  function toggleProject(domainId: string) {
    setCollapsedProjects((prev) => {
      const next = new Set(prev)
      if (next.has(domainId)) next.delete(domainId)
      else next.add(domainId)
      return next
    })
  }

  // Build the month grid (Monday-first).
  const cells = useMemo(() => {
    const firstDow = (new Date(cursor.y, cursor.m, 1).getDay() + 6) % 7 // 0=Mon
    const days = new Date(cursor.y, cursor.m + 1, 0).getDate()
    const out: (string | null)[] = []
    for (let i = 0; i < firstDow; i++) out.push(null)
    for (let d = 1; d <= days; d++) out.push(ymd(cursor.y, cursor.m + 1, d))
    return out
  }, [cursor])

  const today = todayStr()
  const doneCount = todos.filter((t) => t.done).length
  // "mine + unassigned" filter applied per project; projects that end up empty
  // are dropped. Inert unless we know the signed-in user.
  const assigneeActive = assigneeFilter === 'mine' && !!currentUser
  const filteredProjectIssues = useMemo(() => {
    if (!assigneeActive) return projectIssues
    return projectIssues
      .map((pi) => ({
        ...pi,
        result: {
          ...pi.result,
          issues: pi.result.issues.filter(
            (i) => i.assignees.length === 0 || i.assignees.includes(currentUser!),
          ),
        },
      }))
      .filter((pi) => pi.result.issues.length > 0)
  }, [projectIssues, assigneeActive, currentUser])
  const totalIssues = filteredProjectIssues.reduce((n, pi) => n + pi.result.issues.length, 0)

  return (
    <div className="w-full h-full overflow-y-auto select-text" style={{ backgroundColor: 'rgb(var(--bg))' }}>
      {/* Top — month calendar (full width). The dock is narrow, so the old
          side-by-side calendar squeezed the list to nothing; stacking it above
          the list lets both use the full width and scroll vertically. */}
      <div className="flex-shrink-0 border-b border-[rgb(var(--border))]/40">
        <div className="px-3 py-2 flex items-center justify-between">
          <button
            onClick={() => setCursor((c) => (c.m === 0 ? { y: c.y - 1, m: 11 } : { y: c.y, m: c.m - 1 }))}
            className="w-5 h-5 text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))]"
          >
            ‹
          </button>
          <span className="text-[11px] font-medium text-[rgb(var(--fg))]">
            {MONTHS[cursor.m]} {cursor.y}
          </span>
          <button
            onClick={() => setCursor((c) => (c.m === 11 ? { y: c.y + 1, m: 0 } : { y: c.y, m: c.m + 1 }))}
            className="w-5 h-5 text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))]"
          >
            ›
          </button>
        </div>
        <div className="px-2 pb-2">
          <div className="grid grid-cols-7 gap-0.5 mb-1">
            {WEEKDAYS.map((w) => (
              <div key={w} className="text-center text-[8px] text-[rgb(var(--fg-faint))]">
                {w}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-0.5">
            {cells.map((date, i) => {
              if (!date) return <div key={`b${i}`} />
              const day = Number(date.split('-')[2])
              const sum = summary.get(date)
              const isToday = date === today
              const isSelected = date === selected
              const allDone = sum && sum.total > 0 && sum.done === sum.total
              return (
                <button
                  key={date}
                  onClick={() => setSelected(date)}
                  className={`relative h-7 rounded text-[10px] flex flex-col items-center justify-center transition-colors ${
                    isSelected
                      ? 'bg-[rgb(var(--accent))]/20 text-[rgb(var(--accent))] ring-1 ring-[rgb(var(--accent))]/50'
                      : isToday
                        ? 'text-[rgb(var(--fg))] ring-1 ring-[rgb(var(--border-strong))]'
                        : 'text-[rgb(var(--fg-muted))] hover:bg-[rgb(var(--bg-elev))]'
                  }`}
                  title={sum ? `${sum.done}/${sum.total} done` : undefined}
                >
                  <span>{day}</span>
                  {sum && (
                    <span
                      className={`absolute bottom-0.5 w-1 h-1 rounded-full ${
                        allDone ? 'bg-emerald-500' : 'bg-[rgb(var(--fg-faint))]'
                      }`}
                    />
                  )}
                </button>
              )
            })}
          </div>
          {selected !== today && (
            <button
              onClick={() => {
                setSelected(today)
                setCursor({ y: Number(today.split('-')[0]), m: Number(today.split('-')[1]) - 1 })
              }}
              className="mt-2 w-full text-[10px] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]"
            >
              ↩ back to today
            </button>
          )}
        </div>
      </div>

      {/* Below — selected day's list + issues. No inner scroll region: the
          whole view scrolls as one, so the narrow dock never squeezes this to
          zero height (which is what killed scrolling before). */}
      <div>
        <div className="px-3 py-2 border-b border-[rgb(var(--border))]/40 flex items-baseline gap-2">
          <span className="text-[13px] font-medium text-[rgb(var(--fg))]">{prettyDate(selected)}</span>
          {selected === today && (
            <span className="text-[9px] px-1 rounded bg-[rgb(var(--accent))]/15 text-[rgb(var(--accent))]">today</span>
          )}
          {todos.length > 0 && (
            <span className="ml-auto text-[10px] text-[rgb(var(--fg-faint))]">
              {doneCount}/{todos.length}
            </span>
          )}
        </div>

        {/* todos + issues (flow inside the single outer scroll) */}
        <div>
          {/* Todos */}
          <div className="py-1">
            {todos.length === 0 ? (
              <div className="px-3 py-6 text-[11px] text-[rgb(var(--fg-faint))]">
                Nothing logged for this day. Add what you did or need to do below.
              </div>
            ) : (
              <ul>
                {todos.map((t) => (
                  <li
                    key={t.id}
                    className="group flex items-start gap-2 px-3 py-1 hover:bg-[rgb(var(--bg-elev))]"
                  >
                    <button
                      onClick={() => void toggle(t)}
                      className={`mt-0.5 flex-shrink-0 w-3.5 h-3.5 rounded-sm border flex items-center justify-center transition-colors ${
                        t.done
                          ? 'border-emerald-500 bg-emerald-500'
                          : 'border-gray-600 hover:border-emerald-400'
                      }`}
                      title={t.done ? 'Mark not done' : 'Mark done'}
                    >
                      {t.done && (
                        <svg width="8" height="8" viewBox="0 0 8 8" fill="none">
                          <path d="M1.5 4L3.25 5.5L6.5 2.5" stroke="#0a0a0f" strokeWidth="1.4" strokeLinecap="round" />
                        </svg>
                      )}
                    </button>
                    <span
                      className={`flex-1 text-[12px] leading-snug ${
                        t.done ? 'text-[rgb(var(--fg-faint))] line-through' : 'text-[rgb(var(--fg))]'
                      }`}
                    >
                      {t.text}
                      {t.source === 'agent' && (
                        <span className="ml-1 text-[9px] text-[rgb(var(--accent))]" title="logged by an agent">✦</span>
                      )}
                    </span>
                    <button
                      onClick={() => void remove(t)}
                      title="Delete"
                      className="flex-shrink-0 w-4 text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--err))] opacity-0 group-hover:opacity-100"
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Issues section */}
          <div className="border-t border-[rgb(var(--border))]/30">
            {/* Collapsible header */}
            <button
              onClick={() => setIssuesCollapsed((v) => !v)}
              className="w-full px-3 py-1.5 flex items-center gap-1.5 text-[10px] font-medium text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))]"
            >
              <svg
                width="8" height="8" viewBox="0 0 8 8" fill="none"
                className={`transition-transform ${issuesCollapsed ? '' : 'rotate-90'}`}
              >
                <path d="M2 1L6 4L2 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <svg width="10" height="10" viewBox="0 0 16 16" fill="none" aria-hidden>
                <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.2" />
                <path d="M8 5V8.5M8 10.5V11" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
              </svg>
              Issues
              {totalIssues > 0 && (
                <span className="text-[rgb(var(--fg-faint))]">{totalIssues}</span>
              )}
              {currentUser && (
                <span
                  onClick={(e) => { e.stopPropagation(); setAssigneeFilter((f) => (f === 'mine' ? 'all' : 'mine')) }}
                  title={
                    assigneeFilter === 'mine'
                      ? `Assigned to @${currentUser} or unassigned — click to show all`
                      : 'All assignees — click to show only mine + unassigned'
                  }
                  className={`ml-auto text-[9px] px-1 rounded ${
                    assigneeFilter === 'mine'
                      ? 'text-[rgb(var(--accent))]'
                      : 'text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))]'
                  }`}
                >
                  {assigneeFilter === 'mine' ? 'Mine' : 'All'}
                </span>
              )}
              <span
                onClick={(e) => { e.stopPropagation(); void loadIssues(true) }}
                title="Refresh issues"
                className={`${currentUser ? '' : 'ml-auto '}text-[9px] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))]`}
              >
                {issuesLoading ? '...' : '⟳'}
              </span>
            </button>

            {!issuesCollapsed && (
              <div className="pb-1">
                {issuesLoading && filteredProjectIssues.length === 0 ? (
                  <div className="px-3 py-3 text-[10px] text-[rgb(var(--fg-faint))] text-center">
                    Loading issues...
                  </div>
                ) : filteredProjectIssues.length === 0 ? (
                  <div className="px-3 py-3 text-[10px] text-[rgb(var(--fg-faint))] text-center">
                    {assigneeActive && projectIssues.length > 0
                      ? 'No issues assigned to you or unassigned.'
                      : scopeDomainId
                        ? 'No open issues for this project.'
                        : 'No open issues across projects.'}
                  </div>
                ) : (
                  filteredProjectIssues.map((pi) => {
                    const isProjectCollapsed = collapsedProjects.has(pi.domain.id)
                    return (
                      <div key={pi.domain.id}>
                        {/* Project group header */}
                        <button
                          onClick={() => toggleProject(pi.domain.id)}
                          className="w-full px-3 py-1 flex items-center gap-1.5 text-[9px] font-medium text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))]"
                        >
                          <svg
                            width="6" height="6" viewBox="0 0 8 8" fill="none"
                            className={`transition-transform ${isProjectCollapsed ? '' : 'rotate-90'}`}
                          >
                            <path d="M2 1L6 4L2 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                          <span className="truncate">{pi.domain.name}</span>
                          <span className="text-[rgb(var(--fg-faint))]">({pi.result.issues.length})</span>
                          {pi.result.repo && (
                            <span className="ml-auto text-[8px] text-[rgb(var(--fg-faint))] font-normal truncate max-w-[100px]">
                              {pi.result.repo}
                            </span>
                          )}
                        </button>

                        {!isProjectCollapsed && (
                          <ul>
                            {pi.result.issues.map((issue) => {
                              const issueKey = `${pi.domain.id}-${issue.number}`
                              const isExpanded = expandedIssue === issueKey
                              return (
                                <li
                                  key={issueKey}
                                  className="px-3 pl-5 py-1.5 hover:bg-[rgb(var(--bg-elev))]"
                                >
                                  {/* Title row — expand toggle + number + title */}
                                  <div
                                    className="flex items-start gap-1.5 cursor-pointer"
                                    onClick={() => setExpandedIssue(isExpanded ? null : issueKey)}
                                  >
                                    <svg
                                      width="10" height="10" viewBox="0 0 8 8" fill="none"
                                      className={`mt-0.5 shrink-0 transition-transform text-[rgb(var(--fg-faint))] ${isExpanded ? 'rotate-90' : ''}`}
                                    >
                                      <path d="M2 1L6 4L2 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
                                    </svg>
                                    <span className="text-[10px] text-[rgb(var(--fg-faint))] font-mono shrink-0 mt-px">
                                      #{issue.number}
                                    </span>
                                    <span className="flex-1 text-[11px] text-[rgb(var(--fg))] leading-snug">
                                      {issue.title}
                                    </span>
                                  </div>

                                  {/* Labels + time */}
                                  <div className="flex items-center gap-1 mt-1 ml-5 flex-wrap">
                                    {issue.labels.map((l) => (
                                      <span key={l.name} style={labelStyle(l.color)} className="text-[8px] px-1.5 py-0.5 rounded">
                                        {l.name}
                                      </span>
                                    ))}
                                    <span className="text-[9px] text-[rgb(var(--fg-faint))]">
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
                                      <div className="flex items-center gap-2 mt-2">
                                        <button
                                          onClick={() => void solveWithAgent(issue, pi.domain)}
                                          className="flex items-center gap-1 text-[10px] px-2.5 py-1 rounded border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 transition-colors"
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
                    )
                  })
                )}
              </div>
            )}
          </div>
        </div>

        <div className="sticky bottom-0 px-3 py-2 border-t border-[rgb(var(--border))]/40 bg-[rgb(var(--bg))]">
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void add()
            }}
            placeholder={`+ add to ${selected === today ? 'today' : prettyDate(selected)}…`}
            spellCheck={false}
            className="w-full bg-[rgb(var(--bg))] border border-[rgb(var(--border))] rounded px-2 py-1.5 text-[12px] text-[rgb(var(--fg))] placeholder-[rgb(var(--fg-faint))] focus:outline-none focus:border-[rgb(var(--accent))]/50"
          />
        </div>
      </div>
    </div>
  )
}

// Gate the REGISTRATION, not just the entry points — same lesson as Subagents.
// TerminalSplitTree side-effect-imports this module unconditionally, so leaving
// the kind in the registry means a persisted leaf from a build where Daily was
// on still mounts and polls with the feature "off". A tab holding one now shows
// the registry's "unknown view" placeholder instead, and its row survives
// untouched for when the flag flips back.
if (FEATURES.daily) {
  registerView({
    kind: 'daily',
    displayName: 'Daily',
    component: DailyView,
    initialState: () => ({}),
  })
}
