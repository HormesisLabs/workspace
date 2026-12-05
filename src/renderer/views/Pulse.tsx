import { useCallback, useEffect, useState } from 'react'
import { registerView, type ViewPaneProps } from './registry'
import { swatchForColorId } from '../../shared/tabColors'
import { ProviderMark } from '../components/shared/ProviderMark'
import { useProviderOf } from '../lib/provider-of'

/**
 * Pulse — the calm "what's on my plate" view. The anti-saturation surface:
 * one headline number line, three collapsible sections, status dots so you
 * scan in 200ms. Never overflow-scroll a section — show "N more →" that
 * jumps you to the kanban / project instead.
 *
 * This is the "orchestrate more agents with less attention" bet: instead of
 * ten terminals screaming at you, one quiet pane that tells you what's
 * running, what's due this week, and roughly where you are.
 *
 * Sections:
 *   - Active Agents  — one line per running claude pane (project + title)
 *   - This Week      — top in-flight / todo tasks by priority
 *   - Trajectory     — quiet counts: in flight / todo / done-this-week
 *
 * Collapse state persists in viewState.sections so the layout the user
 * (or an agent) sets sticks across restarts.
 */

interface Agent {
  tabId: string
  paneId: string
  domainId: string | null
  title: string | null
  tabTitle: string
  tabColorId: string | null
}
interface Task {
  id: string
  domainId: string
  title: string
  column: string
  priority: number
  completedAt: string | null
}
interface Domain {
  id: string
  name: string
}

interface SectionsState {
  agents?: { open?: boolean }
  week?: { open?: boolean }
  trajectory?: { open?: boolean }
}

function startOfWeekISO(): number {
  // Monday 00:00 of the current week, as epoch ms. Computed once per render;
  // Pulse refreshes often enough that the boundary staleness is irrelevant.
  const now = new Date()
  const day = (now.getDay() + 6) % 7 // 0 = Monday
  const monday = new Date(now)
  monday.setHours(0, 0, 0, 0)
  monday.setDate(now.getDate() - day)
  return monday.getTime()
}

function PulseView({ paneId, tabId, state }: ViewPaneProps) {
  const sections = ((state as { sections?: SectionsState } | undefined)?.sections ?? {}) as SectionsState
  const [agents, setAgents] = useState<Agent[]>([])
  const providerOf = useProviderOf()
  const [tasks, setTasks] = useState<Task[]>([])
  const [domains, setDomains] = useState<Domain[]>([])

  const refresh = useCallback(async () => {
    try {
      const [a, t, d] = await Promise.all([
        window.workspace.agents.active() as Promise<Agent[]>,
        window.workspace.listTasks() as Promise<Task[]>,
        window.workspace.listDomains() as Promise<Domain[]>,
      ])
      setAgents(a)
      setTasks(t)
      setDomains(d)
    } catch {
      /* main not ready / HMR race — next refresh reconciles */
    }
  }, [])

  useEffect(() => {
    void refresh()
    // Reconcile on tab changes (agents come/go) without polling hard.
    const unsub = window.workspace.tabs.onChange(() => void refresh())
    // Light periodic refresh for task/plan changes that don't broadcast.
    const t = setInterval(() => void refresh(), 15_000)
    return () => {
      unsub()
      clearInterval(t)
    }
  }, [refresh])

  const domainName = (id: string | null) =>
    id ? domains.find((d) => d.id === id)?.name ?? '—' : '—'

  const inFlight = tasks.filter((t) => t.column === 'in_progress')
  const todo = tasks.filter((t) => t.column === 'todo' || t.column === 'backlog')
  const weekStart = startOfWeekISO()
  const doneThisWeek = tasks.filter(
    (t) => t.completedAt && new Date(t.completedAt).getTime() >= weekStart,
  ).length

  // "This week" = in-flight first, then todo, by priority desc. Show top 3
  // by default; "N more" expands inline (no kanban dependency — the work
  // panel is hidden in this build, so expanding in place is the calm move).
  const [weekExpanded, setWeekExpanded] = useState(false)
  const weekSorted = [...inFlight, ...todo].sort((a, b) => b.priority - a.priority)
  const weekItems = weekExpanded ? weekSorted : weekSorted.slice(0, 3)
  const weekOverflow = weekSorted.length - weekItems.length

  async function toggle(section: keyof SectionsState) {
    const next: SectionsState = {
      ...sections,
      [section]: { open: !sections[section]?.open },
    }
    await window.workspace.tabs
      .updateViewState(tabId, paneId, { sections: next })
      .catch(() => undefined)
  }

  return (
    <div
      className="w-full h-full overflow-auto select-none text-[rgb(var(--fg))]"
      style={{ backgroundColor: 'rgb(var(--bg))' }}
    >
      {/* Headline — numbers only, never a list. */}
      <div className="px-3 py-2.5 border-b border-[rgb(var(--border))]/40">
        <div className="text-[10px] uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))]">
          Pulse
        </div>
        <div className="text-[13px] mt-1 text-[rgb(var(--fg))]">
          <span className="text-[rgb(var(--accent))]">{agents.length}</span> agent
          {agents.length === 1 ? '' : 's'} ·{' '}
          <span>{inFlight.length}</span> in flight ·{' '}
          <span>{doneThisWeek}</span> done this week
        </div>
      </div>

      <Section
        label="Active agents"
        count={agents.length}
        open={sections.agents?.open ?? false}
        onToggle={() => void toggle('agents')}
      >
        {agents.length === 0 ? (
          <Empty>No agents running.</Empty>
        ) : (
          agents.map((a) => (
            <Row key={a.paneId} colorId={a.tabColorId}>
              <span className="text-[rgb(var(--fg-muted))] flex-shrink-0">
                {domainName(a.domainId)}
              </span>
              <span className="truncate">{providerOf(a.paneId) && <ProviderMark provider={providerOf(a.paneId)} className="pm-gap" />}{a.title || a.tabTitle || 'claude'}</span>
            </Row>
          ))
        )}
      </Section>

      <Section
        label="This week"
        count={inFlight.length + todo.length}
        open={sections.week?.open ?? false}
        onToggle={() => void toggle('week')}
      >
        {weekItems.length === 0 ? (
          <Empty>Nothing queued.</Empty>
        ) : (
          <>
            {weekItems.map((t) => (
              <Row key={t.id}>
                <span
                  className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${
                    t.column === 'in_progress'
                      ? 'bg-[rgb(var(--accent))]'
                      : 'bg-[rgb(var(--fg-faint))]'
                  }`}
                  aria-hidden
                />
                <span className="text-[rgb(var(--fg-muted))] flex-shrink-0 text-[9px]">
                  {domainName(t.domainId)}
                </span>
                <span className="truncate">{t.title}</span>
              </Row>
            ))}
            {weekOverflow > 0 && (
              <button
                onClick={() => setWeekExpanded(true)}
                className="text-[10px] text-[rgb(var(--accent))] hover:underline px-2 py-1"
              >
                {weekOverflow} more →
              </button>
            )}
            {weekExpanded && weekSorted.length > 3 && (
              <button
                onClick={() => setWeekExpanded(false)}
                className="text-[10px] text-[rgb(var(--fg-faint))] hover:underline px-2 py-1"
              >
                show less
              </button>
            )}
          </>
        )}
      </Section>

      <Section
        label="Trajectory"
        count={null}
        open={sections.trajectory?.open ?? false}
        onToggle={() => void toggle('trajectory')}
      >
        <Row>
          <span className="text-[rgb(var(--fg-muted))]">In flight</span>
          <span className="ml-auto tabular-nums">{inFlight.length}</span>
        </Row>
        <Row>
          <span className="text-[rgb(var(--fg-muted))]">Queued</span>
          <span className="ml-auto tabular-nums">{todo.length}</span>
        </Row>
        <Row>
          <span className="text-[rgb(var(--fg-muted))]">Done this week</span>
          <span className="ml-auto tabular-nums">{doneThisWeek}</span>
        </Row>
      </Section>
    </div>
  )
}

function Section({
  label,
  count,
  open,
  onToggle,
  children,
}: {
  label: string
  count: number | null
  open: boolean
  onToggle: () => void
  children: React.ReactNode
}) {
  return (
    <div className="border-b border-[rgb(var(--border))]/30">
      <button
        onClick={onToggle}
        className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-[rgb(var(--bg-elev))]/40 transition-colors"
      >
        <span
          className={`text-[9px] text-[rgb(var(--fg-faint))] transition-transform ${open ? 'rotate-90' : ''}`}
          aria-hidden
        >
          ▶
        </span>
        <span className="text-[11px] font-medium">{label}</span>
        {count !== null && (
          <span className="ml-auto text-[10px] text-[rgb(var(--fg-faint))] tabular-nums">
            {count}
          </span>
        )}
      </button>
      {open && <div className="pb-1.5">{children}</div>}
    </div>
  )
}

function Row({
  children,
  colorId,
}: {
  children: React.ReactNode
  colorId?: string | null
}) {
  return (
    <div className="flex items-center gap-1.5 px-3 py-1 text-[11px]">
      {colorId && (
        <span
          className="w-1.5 h-1.5 rounded-full flex-shrink-0"
          style={{ backgroundColor: swatchForColorId(colorId) }}
          aria-hidden
        />
      )}
      {children}
    </div>
  )
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="px-3 py-1.5 text-[10px] text-[rgb(var(--fg-faint))]">{children}</div>
}

registerView({
  kind: 'pulse',
  displayName: 'Pulse',
  component: PulseView,
  initialState: () => ({
    sections: { agents: { open: true }, week: { open: true }, trajectory: { open: false } },
  }),
})
