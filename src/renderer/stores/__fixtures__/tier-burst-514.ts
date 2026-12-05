/**
 * 514: the archive TIER burst, renderer side. Main's first tier pass after start-up (pane-archive-host
 * `runArchiveTierPass`) stamps `archived.archivedTierAt` on every asleep agent leaf past the tier window and publishes the
 * main-lead pick (`leaf.mainLead`), in one `batchTabChanges`: ONE tabs-changed message naming every stamped tab (1,161 on
 * the 498 fixture). The renderer fetches those rows (`tabs.getMany`) and `reconcileTabs` applies them.
 *
 * The fixture is that shape at test scale: per project a lead, live workers, asleep workers and a shell; the burst is the
 * same rows as fresh objects (IPC never returns the renderer's own) with only the tier stamps added. 514: main now sends
 * those stamps as `tiers` (one shared/tab-tiers projection per stamped tab) instead of the rows.
 */
import type { LeafNode, SplitNode } from '../../../shared/splitTree'
import { tabTiersOf, type TabTiers } from '../../../shared/tab-tiers'
import type { Domain } from '../../../shared/types'
import type { TabChange, TerminalTab } from '../terminalStore'

export const NOW = Date.UTC(2026, 9, 26, 22, 0)

export interface TierBurstFixture {
  domains: Domain[]
  tabs: Record<string, TerminalTab>
  tabsByDomain: Record<string, string[]>
  activeTabByDomain: Record<string, string | null>
  /** Live agent panes as main's pane poll reports them (`window.workspace.agentPanes`). */
  liveAgents: Array<Record<string, unknown>>
  /** The tab on Home's dock (a live lead): `{ tabId, paneId }`. */
  dock: { tabId: string; paneId: string }
  /** The tier pass's rows: fresh objects, every asleep agent leaf stamped, the dock lead picked as main lead; `tiers` is
   *  what main's tiers channel carries for them (514), `changes` what the pre-514 tabs-changed batch named. */
  burst: () => { rows: Record<string, TerminalTab>; changes: TabChange[]; tiers: TabTiers[] }
  /** Asleep tab ids (the ones the burst moves to Archived). */
  asleepTabIds: string[]
}

const leaf = (id: string, extra: Partial<LeafNode> = {}): LeafNode =>
  ({ kind: 'leaf', id, sessionId: `${id}-s`, paneKind: 'claude', cwd: '/w', ...extra }) as LeafNode

/** `working`: how many of a project's live workers are working (the rest idle, as a fleet mostly is: the founder's runs
 *  13 working of 246 live); default every worker, as the 514 tests expect. */
export function tierBurstFixture({ projects = 2, live = 3, asleep = 30, working = live }: { projects?: number; live?: number; asleep?: number; working?: number } = {}): TierBurstFixture {
  const domains: Domain[] = []
  const tabs: Record<string, TerminalTab> = {}
  const tabsByDomain: Record<string, string[]> = {}
  const activeTabByDomain: Record<string, string | null> = {}
  const liveAgents: Array<Record<string, unknown>> = []
  const asleepTabIds: string[] = []
  const add = (domainId: string, t: Omit<TerminalTab, 'domainId' | 'cwd'>) => {
    tabs[t.id] = { domainId, cwd: '/w', ...t } as TerminalTab
    ;(tabsByDomain[domainId] ??= []).push(t.id)
  }
  for (let p = 0; p < projects; p++) {
    const d = `d-${p}`
    domains.push({ id: d, name: `Project ${p}`, isActive: true, projectPath: `/p${p}` } as Domain)
    const lead = `${d}-lead`
    add(d, { id: lead, title: `Lead ${p}`, group: 'Lead', activePaneId: `${lead}-p`, tree: leaf(`${lead}-p`, { userTitle: `Lead ${p}` }) })
    liveAgents.push({ sessionId: `${lead}-p-s`, paneId: `${lead}-p`, tabId: lead, title: `Lead ${p}`, projectId: d, projectName: `Project ${p}`, group: 'Lead', state: 'idle', kind: 'claude' })
    for (let i = 0; i < live; i++) {
      const id = `${d}-live-${i}`
      add(d, { id, title: `Worker ${p}.${i}`, group: 'Backend', activePaneId: `${id}-p`, tree: leaf(`${id}-p`, { userTitle: `Worker ${p}.${i}` }) })
      liveAgents.push({ sessionId: `${id}-p-s`, paneId: `${id}-p`, tabId: id, title: `Worker ${p}.${i}`, projectId: d, projectName: `Project ${p}`, group: 'Backend', state: i < working ? 'working' : 'idle', kind: 'claude' })
    }
    for (let i = 0; i < asleep; i++) {
      const id = `${d}-asleep-${i}`
      add(d, { id, title: `Sleeper ${p}.${i}`, group: 'Backend', activePaneId: `${id}-p`,
        tree: leaf(`${id}-p`, { userTitle: `Sleeper ${p}.${i}`, archived: { at: Date.now() - 2 * 3_600_000 - i * 60_000, reason: 'idle' } }) })
      // 674: asleep under a day by the real clock (the sidebar reads Date.now()), so each sleeper is still listed in its
      // group before the tier burst; a day or more would put it in the collapsed Asleep row (lib/asleep-age.ts).
      asleepTabIds.push(id)
    }
    const shell = `${d}-shell`
    add(d, { id: shell, title: 'zsh', activePaneId: `${shell}-p`, tree: leaf(`${shell}-p`, { paneKind: 'shell' }) })
    activeTabByDomain[d] = lead
  }
  const dock = { tabId: 'd-0-lead', paneId: 'd-0-lead-p' }
  const burst = () => {
    const rows: Record<string, TerminalTab> = {}
    const stamp = (node: SplitNode): SplitNode => node.kind === 'branch' ? { ...node, a: stamp(node.a), b: stamp(node.b) }
      : node.archived && node.paneKind === 'claude' ? { ...node, archived: { ...node.archived, archivedTierAt: NOW } } : node
    for (const id of asleepTabIds) {
      const row = structuredClone(tabs[id])
      rows[id] = { ...row, tree: stamp(row.tree) }
    }
    const lead = structuredClone(tabs[dock.tabId])
    rows[dock.tabId] = { ...lead, tree: { ...(lead.tree as LeafNode), mainLead: true } }
    return { rows, changes: Object.keys(rows).map((id) => ({ id, kind: 'updated' as const })), tiers: Object.values(rows).map(tabTiersOf) }
  }
  return { domains, tabs, tabsByDomain, activeTabByDomain, liveAgents, dock, burst, asleepTabIds }
}
