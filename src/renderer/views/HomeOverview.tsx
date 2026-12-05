import { useRef, useState } from 'react'
import { ProjectIdentity } from '../components/shared/ProjectIdentity'
import { ProviderMark } from '../components/shared/ProviderMark'
import { cardKey } from '../lib/pane-identity'
import { useProviderOf } from '../lib/provider-of'
import { HomeGroupCounts } from './HomeGroupCounts'
import { HomeIcon, IconCount, IconRow } from '../components/icons/HomeIcon'
import { STATE_WORD, activityIconItems } from './home/home-copy'
import { DEFAULT_OVERVIEW_DISCLOSURE, OVERVIEW_DISCLOSURE_KEY, readOverviewDisclosure, writeOverviewDisclosure,
  type HomeOverview as HomeOverviewDescriptor, type OverviewAgent, type OverviewAgentInput, type OverviewDisclosure, type OverviewProject } from './home-overview-model'
import './home-overview.css'

/** Disclosure is the user's explicit choice, remembered across reloads. */
export function useOverviewDisclosure() {
  const [value, setValue] = useState<OverviewDisclosure>(() => { try { return readOverviewDisclosure(localStorage.getItem(OVERVIEW_DISCLOSURE_KEY)) } catch { return DEFAULT_OVERVIEW_DISCLOSURE } })
  const current = useRef(value); current.current = value
  const update = (patch: Partial<OverviewDisclosure>) => {
    const next = readOverviewDisclosure(writeOverviewDisclosure({ ...current.current, ...patch }))
    current.current = next; setValue(next)
    try { localStorage.setItem(OVERVIEW_DISCLOSURE_KEY, writeOverviewDisclosure(next)) } catch { /* keep the session preference */ }
  }
  const flip = (list: string[], key: string) => (list.includes(key) ? list.filter(k => k !== key) : [...list, key])
  return {
    value,
    toggleGroup: (key: string) => update({ expandedGroups: flip(current.current.expandedGroups, key) }),
    revealGroup: (key: string) => update({ revealedGroups: [...new Set([...current.current.revealedGroups, key])], expandedGroups: [...new Set([...current.current.expandedGroups, key])] }),
    toggleDoneToday: () => update({ doneTodayOpen: !current.current.doneTodayOpen }),
  }
}

const stateLabel = (state: string) => STATE_WORD[state] ?? STATE_WORD.unknown
const age = (at: number | undefined, now: number) => at === undefined ? '' : now - at < 60_000 ? 'just now' : now - at < 3_600_000 ? `${Math.floor((now - at) / 60_000)}m ago` : `${Math.floor((now - at) / 3_600_000)}h ago`

export interface HomeOverviewCallbacks {
  /** A real recorded pane, exactly as the registry reported it. */
  onSelectAgent: (agent: OverviewAgentInput) => void
  /** Host: the existing Add project menu (pick a folder or scan). */
  onAddProject: () => void
  /** Host: with a project, `requestAgentSpawn(overviewSpawnRequest(id))`; without, the New agent in folder flow. */
  onStartAgent: (projectId?: string) => void
  onToggleGroup: (groupKey: string) => void
  onRevealGroup: (groupKey: string) => void
  onToggleDoneToday: () => void
  /** Optional: only present where a map can centre the target. */
  onShowOnMap?: (target: string) => void
}

function AgentRow({ member, now, selected, onSelect }: { member: OverviewAgent; now: number; selected: boolean; onSelect: (a: OverviewAgentInput) => void }) {
  const when = age(member.lastInteractionAt, now)
  const provider = useProviderOf()(cardKey(member.agent))
  return <li><button type="button" className="home-overview-agent" data-activity={member.activity} data-state={member.agent.state} aria-pressed={selected} onClick={() => onSelect(member.agent)}>
    <span className="home-overview-dot" aria-hidden />
    <span className="home-overview-agent-title">{provider && <ProviderMark provider={provider} className="pm-gap" />}{member.title}</span>
    <span className="home-overview-agent-state">{stateLabel(member.agent.state)}{when ? ` · ${when}` : ''}</span>
  </button></li>
}

function ProjectCard({ project, now, selectedPaneId, callbacks }: { project: OverviewProject; now: number; selectedPaneId?: string; callbacks: HomeOverviewCallbacks }) {
  return <li className="home-overview-project" data-archived={project.archived}>
    <header className="home-overview-project-header">
      <ProjectIdentity project={project.identity} size="sm" className="home-overview-project-name" />
      <span className="home-overview-project-summary">{project.archived && <HomeIcon id="archived" size={12} label="Archived" />}<IconRow items={activityIconItems(project.counts)} subject={project.identity?.name ?? undefined} /></span>
    </header>
    {project.groups.length === 0
      ? <div className="home-overview-empty-project"><span>No agents recorded in this project</span>{project.id && <button type="button" className="home-overview-action" onClick={() => callbacks.onStartAgent(project.id!)}>Start an agent</button>}</div>
      : <ul className="home-overview-groups">{project.groups.map(g => <li key={g.key} className="home-overview-group">
        <HomeGroupCounts groupKey={g.key} title={g.title} counts={g.counts} expanded={g.expanded} reveal={g.reveal} showOnMap={g.showOnMap}
          onToggle={callbacks.onToggleGroup} onReveal={callbacks.onRevealGroup} onShowOnMap={callbacks.onShowOnMap} />
        {g.expanded && (g.shown.length
          ? <ul className="home-overview-agents" aria-label={`${g.title} agents`}>{g.shown.map(m => <AgentRow key={m.key} member={m} now={now} selected={!!selectedPaneId && m.agent.paneId === selectedPaneId} onSelect={callbacks.onSelectAgent} />)}</ul>
          : <p className="home-overview-note">No active or recent agents</p>)}
      </li>)}</ul>}
  </li>
}

/** Home when nothing is running: the real projects and panes, never an empty
 *  canvas. Pure presentation over a `homeOverview` descriptor and callbacks. */
export function HomeOverview({ overview, now, selectedPaneId, ...callbacks }: { overview: HomeOverviewDescriptor; now: number; selectedPaneId?: string } & HomeOverviewCallbacks) {
  const active = overview.activeWork.agents + overview.activeWork.runs
  const done = overview.doneToday
  return <section className="home-overview-panel" aria-label="Home overview">
    {overview.kind === 'no-projects'
      ? <div className="home-overview-start">
        <strong>No projects yet</strong>
        <p>Home shows your projects and their agents once a project exists.</p>
        <div className="home-overview-start-actions">{overview.actions.map(a => <button key={a.id} type="button" className="home-overview-action" data-primary={a.id === 'add-project'}
          onClick={() => (a.id === 'add-project' ? callbacks.onAddProject() : callbacks.onStartAgent())}><span>{a.label}</span><small>{a.detail}</small></button>)}</div>
      </div>
      : <p className="home-overview-status">{active ? <IconRow items={[{ icon: 'working', n: overview.activeWork.agents }, { icon: 'graph', n: overview.activeWork.runs }, { icon: 'project', n: overview.projects.length }]} /> : <>Nothing open. <IconCount icon="project" n={overview.projects.length} /></>}</p>}

    {overview.recent.length > 0 && <section className="home-overview-section" aria-label="Recent agents">
      <h3 className="home-overview-heading">Recent agents</h3>
      <ul className="home-overview-agents">{overview.recent.map(m => <AgentRow key={m.key} member={m} now={now} selected={!!selectedPaneId && m.agent.paneId === selectedPaneId} onSelect={callbacks.onSelectAgent} />)}</ul>
    </section>}

    {(overview.projects.length > 0 || overview.unassigned) && <ul className="home-overview-projects" aria-label="Projects">
      {overview.projects.map(p => <ProjectCard key={p.key} project={p} now={now} selectedPaneId={selectedPaneId} callbacks={callbacks} />)}
      {overview.unassigned && <ProjectCard project={overview.unassigned} now={now} selectedPaneId={selectedPaneId} callbacks={callbacks} />}
    </ul>}

    {done.count > 0 && <section className="home-overview-section home-overview-done" aria-label="Done today">
      <button type="button" className="home-overview-disclosure" aria-expanded={done.open} onClick={callbacks.onToggleDoneToday}>
        <svg className="home-group-chevron" width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden><path d="m6 4 4 4-4 4" /></svg>
        Done today · {done.count}
      </button>
      {done.open && <ul className="home-overview-done-list">{done.items.map(d => <li key={d.id}>{d.task}</li>)}</ul>}
    </section>}
  </section>
}
