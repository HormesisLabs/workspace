import type { HomeContainer } from '../home-containers'
import type { HomeAgent, HomeMapModel, HomeMapNode } from '../home-map-model'
import type { FitMode } from '../home-layout'
import type { AgentWait, HumanAction } from './human-actions'
import type { IconCountItem } from '../../components/icons/home-icons'

/**
 * Pure models behind the inspector, the scope chip and Find (mock board 1,
 * GUIDELINES §2.1, §2.6, §8.5). No rendering, no layout writes.
 */

export interface InspectorSubject {
  key: string
  kind: 'project' | 'group' | 'run' | 'agent'
  title: string
  projectId?: string | null
  /** Agents: their pane, so the header can show the provider mark (196). */
  paneId?: string
  /** World units, rounded. Agents report their card box. */
  rect: { x: number; y: number; w: number; h: number }
  /** Containers: the smallest size that still shows every card. */
  minSize?: { w: number; h: number }
  fitMode?: FitMode
  collapsed?: boolean
  /** Icon counts of the members (containers) or the agent's own state. */
  members: IconCountItem[]
  pinned: boolean
  locked: boolean
  human: HumanAction[]
  waits: AgentWait[]
  /** L8: several selected — rect fields that disagree are NaN and show "—". */
  mixed?: true
  /** Containers: the saved-size key (`<key>:expanded|collapsed`) a resize writes to. */
  sizeKey?: string
}

export const KIND_WORD: Record<InspectorSubject['kind'], string> = { project: 'Project', group: 'Group', run: 'Run', agent: 'Agent' }

const round = (n: number) => Math.round(n)

/** What the inspector shows for the current selection: the selected container
 *  (one key) or the active card. Nothing when nothing is selected. */
export function inspectorSubject(input: {
  active?: HomeMapNode
  selectedKeys: ReadonlySet<string>
  containers: HomeContainer[]
  nodes: HomeMapModel['nodes']
  fitMode: (key: string) => FitMode
  collapsedGroups: readonly string[]
  constraints: { locked: ReadonlySet<string>; pinned: ReadonlySet<string> }
  badges: { human: Map<string, HumanAction[]>; waits: Map<string, AgentWait[]> }
  contentBox: (n: HomeMapNode) => { left: number; top: number; right: number; bottom: number }
}): InspectorSubject | undefined {
  const { active, selectedKeys, containers, constraints, badges } = input
  if (selectedKeys.size > 1) return mixedSubject(containers, selectedKeys)
  const key = selectedKeys.size === 1 ? [...selectedKeys][0] : undefined
  const container = key ? containers.find(c => c.key === key) : undefined
  if (container) {
    const ckey = constraintKey(container)
    return {
      key: container.key, kind: container.kind, title: container.title, projectId: container.projectKey,
      rect: { x: round(container.left), y: round(container.top), w: round(container.right - container.left), h: round(container.bottom - container.top) },
      minSize: { w: round(container.minWidth), h: round(container.minHeight) }, sizeKey: container.sizeKey,
      fitMode: input.fitMode(container.key),
      collapsed: container.kind === 'group' ? input.collapsedGroups.includes(headerKeyOf(container.key) ?? '') : undefined,
      members: stateCounts(memberStates(container, input.nodes)),
      pinned: !!ckey && constraints.pinned.has(ckey), locked: !!ckey && constraints.locked.has(ckey),
      human: ckey ? badges.human.get(ckey) ?? [] : [], waits: ckey ? badges.waits.get(ckey) ?? [] : [],
    }
  }
  if (!active || active.kind === 'group') return undefined
  const box = input.contentBox(active)
  const paneId = active.agent?.paneId ?? active.node?.paneId
  const pk = paneId ? `pane:${paneId}` : undefined
  return {
    key: active.id, kind: active.kind === 'run' ? 'run' : 'agent', title: active.title, projectId: active.projectId,
    ...(active.kind !== 'run' && paneId ? { paneId } : {}),
    rect: { x: round(box.left), y: round(box.top), w: round(box.right - box.left), h: round(box.bottom - box.top) },
    members: stateCounts([active.agent?.state ?? active.state]),
    pinned: pk ? constraints.pinned.has(pk) : false, locked: pk ? constraints.locked.has(pk) : false,
    human: pk ? badges.human.get(pk) ?? [] : [], waits: pk ? badges.waits.get(pk) ?? [] : [],
  }
}

/** `header:["group","<key>"]` → `<key>`; anything else → undefined. */
export function headerKeyOf(layoutKey: string): string | undefined {
  if (!layoutKey.startsWith('header:')) return undefined
  try { const [, key] = JSON.parse(layoutKey.slice('header:'.length)) as [string, string]; return key } catch { return undefined }
}

/** The badge/constraint key of a container: `project:<projectKey>` or `group:<groupKey>` (runs have none). */
export function constraintKey(c: Pick<HomeContainer, 'kind' | 'key' | 'projectKey'>): string | undefined {
  if (c.kind === 'project') return `project:${c.projectKey}`
  if (c.kind === 'group') { const k = headerKeyOf(c.key); return k ? `group:${k}` : undefined }
  return undefined
}

const OTHER_AGENTS = 'Ungrouped'
/** The live states of a container's agents: the group's members, or every agent of the project. */
export function memberStates(c: Pick<HomeContainer, 'kind' | 'key' | 'projectKey'>, nodes: HomeMapModel['nodes']): string[] {
  const groupKey = c.kind === 'group' ? headerKeyOf(c.key) : undefined
  return nodes.filter(n => n.kind === 'agent' && n.agent && (c.kind === 'project' ? n.projectKey === c.projectKey
    : groupKey !== undefined && `${n.projectKey}::${n.leadership ? '@leadership' : n.agent.group?.trim() || OTHER_AGENTS}` === groupKey))
    // 298: a pane suspended until shown is asleep: not 'no updates yet' (stateCounts names no count for it).
    .map(n => n.agent!.availability === 'suspended' ? 'asleep' : n.agent!.state ?? n.state)
}

/** Live states → the §18.4 icon row. Blocked/awaiting are the hand badge's.
 *  422: monitoring and starting are their own counts (416: "working" is mid-task only), shown when there is one. */
export function stateCounts(states: string[]): IconCountItem[] {
  let working = 0, monitoring = 0, starting = 0, idle = 0, unknown = 0
  for (const s of states) {
    if (s === 'working') working++
    else if (s === 'monitoring') monitoring++
    else if (s === 'starting') starting++
    else if (s === 'idle') idle++
    else if (s === 'unknown' || s === 'gone') unknown++
  }
  return [{ icon: 'working', n: working }, ...(monitoring ? [{ icon: 'monitoring' as const, n: monitoring }] : []), ...(starting ? [{ icon: 'starting' as const, n: starting }] : []),
    { icon: 'idle', n: idle }, { icon: 'no-updates', n: unknown }]
}

export type HomeScope =
  | { kind: 'selection'; count: number; title?: string }
  | { kind: 'project'; projectId: string; title: string; focused: true }
  | { kind: 'all'; projects: number }

/** §2.1: the selection if any, else the focused project, else all projects. */
export function resolveScope(input: { selectedKeys: ReadonlySet<string>; containers: HomeContainer[]; active?: HomeMapNode; focusedProject?: { id: string; name: string }; projects: number }): HomeScope {
  const keys = input.selectedKeys
  if (keys.size === 1) {
    const key = [...keys][0]
    const c = input.containers.find(x => x.key === key)
    return { kind: 'selection', count: 1, title: c?.title ?? input.active?.title }
  }
  if (keys.size > 1) return { kind: 'selection', count: keys.size }
  if (input.active && input.active.kind !== 'group') return { kind: 'selection', count: 1, title: input.active.title }
  if (input.focusedProject) return { kind: 'project', projectId: input.focusedProject.id, title: input.focusedProject.name, focused: true }
  return { kind: 'all', projects: input.projects }
}

export function scopeLabel(scope: HomeScope): string {
  if (scope.kind === 'selection') return scope.count === 1 && scope.title ? scope.title : `${scope.count} selected`
  if (scope.kind === 'project') return scope.title
  return 'All projects'
}

export function scopeQualifier(scope: HomeScope): string | undefined {
  if (scope.kind === 'selection') return scope.count === 1 && scope.title ? 'selected' : undefined
  if (scope.kind === 'project') return 'focused'
  return undefined
}

/** Words that live outside a map item and Find still reads: its lane records and its current task (477). */
export type FindExtra = (paneId: string) => readonly (string | null | undefined)[]

/** 477: the words Find on map reads for an agent: what its card and its group header say (name, title, role, project,
 *  group as drawn, lane chip), plus `extra` for its pane. Before 477 it read title, name, project and run only, so a
 *  group ("Backend") counted only agents whose title happened to say it and a lane id found nothing. */
export function agentFindWords(a: HomeAgent | undefined, leadership: boolean | undefined, extra?: FindExtra): (string | null | undefined)[] {
  if (!a) return []
  const group = a.group?.trim()
  return [a.title, a.displayName, a.agentIdentity?.name, a.agentIdentity?.role, a.projectName, leadership ? 'Leads' : group || 'Other agents', group,
    a.isolation?.mode === 'tree' ? a.isolation.branch : undefined, a.paneId, ...(a.paneId && extra ? extra(a.paneId) : [])]
}

const findHit = (words: readonly (string | null | undefined)[], q: string) => words.some(w => !!w && w.toLowerCase().includes(q))
/** 477: Find's query, trimmed and lower-cased; shorter than 2 characters it finds nothing (one letter names half the map). */
export const findTerm = (query: string) => { const q = query.trim().toLowerCase(); return q.length >= 2 ? q : '' }

/** 477: whether the query names this agent (the map's matcher, the model's lift and the sleeper reveal share it). */
export function agentFound(a: HomeAgent, query: string, extra?: FindExtra, leadership?: boolean): boolean {
  const q = findTerm(query)
  return !!q && findHit(agentFindWords(a, leadership, extra), q)
}

/** The one match Find counts, steps through and marks (§8.5): every agent or run item whose words contain the query. */
export function findMatches(nodes: HomeMapModel['nodes'], query: string, extra?: FindExtra): HomeMapNode[] {
  const q = findTerm(query)
  if (!q) return []
  return nodes.filter(n => n.kind !== 'group' && findHit([n.title, n.project, n.run?.graph, ...agentFindWords(n.agent, n.leadership, extra)], q))
}

/** 477: agents the map holds back (a slot's "+N more", another page) that the query names. They are matches too. */
export function findHidden(agents: readonly HomeAgent[], query: string, extra?: FindExtra, leads?: ReadonlySet<string>): HomeAgent[] {
  return agents.filter(a => agentFound(a, query, extra, !!a.paneId && !!leads?.has(a.paneId)))
}

export type HomeShortcut = 'find' | 'inspector' | 'undo' | 'select-all' | 'arrange-selection' | 'tidy-selection' | 'zoom-in' | 'zoom-out' | 'zoom-100' | 'zoom-fit' | 'zoom-selection' | 'layout-menu' | undefined

/** ⌘F / ⌥⌘I / ⌘Z / ⌘A on the map shell (Ctrl elsewhere); ⌃⌥A / ⌃⌥T act on the selection (§2); ⇧⌘L opens the Layout menu (447).
 *  Inputs keep their own keys. */
export function homeShortcut(e: { key: string; code?: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; target: EventTarget | null }, platform: string = navigator.platform): HomeShortcut {
  const mod = /mac/i.test(platform) ? e.metaKey : e.ctrlKey
  const k = e.key.toLowerCase()
  const inField = e.target instanceof HTMLElement && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable)
  if (e.ctrlKey && e.altKey && !e.metaKey && !e.shiftKey && !inField) { if (k === 'a' || e.code === 'KeyA') return 'arrange-selection'; if (k === 't' || e.code === 'KeyT') return 'tidy-selection' }
  // §30.9 view keys (Figma / tldraw): ⇧1 fit all, ⇧2 frame the selection; ⌘+ / ⌘− / ⌘0 zoom about the centre.
  if (e.shiftKey && !mod && !e.altKey && !inField) { if (e.code === 'Digit1' || k === '!') return 'zoom-fit'; if (e.code === 'Digit2' || k === '@') return 'zoom-selection' }
  if (!mod) return undefined
  if (!e.altKey && !inField) { if (k === '=' || k === '+' || e.code === 'Equal' || e.code === 'NumpadAdd') return 'zoom-in'; if (k === '-' || k === '_' || e.code === 'Minus' || e.code === 'NumpadSubtract') return 'zoom-out'; if (k === '0' || e.code === 'Digit0') return 'zoom-100' }
  if (k === 'f' && !e.altKey && !e.shiftKey) return 'find'
  if (k === 'i' && e.altKey) return 'inspector'
  if (k === 'z' && !e.shiftKey && !inField) return 'undo'
  if (k === 'a' && !e.altKey && !e.shiftKey && !inField) return 'select-all'
  if ((k === 'l' || e.code === 'KeyL') && e.shiftKey && !e.altKey && !inField) return 'layout-menu'
  return undefined
}

/**
 * L8 cad-inspector-precision: the x / y / w / h fields are inputs (world units). Enter or blur commits, Esc reverts,
 * ↑ / ↓ step ±1 (⇧ ±10). A commit is the same write a drag makes — a move for x / y, a resize for w / h — so it is
 * one undo entry. Mixed values (several selected) show "—" and take no edit. Pure.
 */
export type InspectorField = 'x' | 'y' | 'w' | 'h'
export type InspectorEdit = { kind: 'move'; dx: number; dy: number } | { kind: 'resize'; w: number; h: number } | { kind: 'none' }

/** Parse a typed value: an integer in world units, or undefined when it is not a number. */
export function parseInspectorValue(text: string): number | undefined {
  const n = Number(text.trim().replace(/px$/i, ''))
  return Number.isFinite(n) ? Math.round(n) : undefined
}

/** ↑ / ↓ from the current value: ±1, ⇧ ±10. */
export function stepInspectorValue(value: number, key: 'ArrowUp' | 'ArrowDown', shift: boolean): number {
  return value + (key === 'ArrowUp' ? 1 : -1) * (shift ? 10 : 1)
}

/** What committing `value` into `field` means for the subject. A size never goes under the container's minimum;
 *  agents and runs have a fixed card size (w / h take no edit); a locked subject takes none. */
export function inspectorEdit(subject: Pick<InspectorSubject, 'kind' | 'rect' | 'minSize' | 'locked'>, field: InspectorField, value: number | undefined): InspectorEdit {
  if (value === undefined || subject.locked || !Number.isFinite(subject.rect[field])) return { kind: 'none' }
  if (field === 'x' || field === 'y') {
    const dx = field === 'x' ? value - subject.rect.x : 0, dy = field === 'y' ? value - subject.rect.y : 0
    return dx || dy ? { kind: 'move', dx, dy } : { kind: 'none' }
  }
  if (subject.kind !== 'project' && subject.kind !== 'group') return { kind: 'none' }
  const min = subject.minSize ?? { w: 0, h: 0 }
  const w = field === 'w' ? Math.max(min.w, value) : subject.rect.w, h = field === 'h' ? Math.max(min.h, value) : subject.rect.h
  return w === subject.rect.w && h === subject.rect.h ? { kind: 'none' } : { kind: 'resize', w, h }
}

/** Several selected: one subject whose rect is "mixed" (NaN) where the selection disagrees; x / y edits move the whole
 *  selection by the delta from the common value, w / h are not editable. */
export function mixedSubject(containers: HomeContainer[], selectedKeys: ReadonlySet<string>): InspectorSubject | undefined {
  const picked = containers.filter(c => selectedKeys.has(c.key))
  if (selectedKeys.size < 2 || !picked.length) return undefined
  const same = (f: (c: HomeContainer) => number) => { const v = round(f(picked[0])); return picked.every(c => round(f(c)) === v) ? v : NaN }
  return {
    key: [...selectedKeys].join('\n'), kind: picked[0].kind, title: `${selectedKeys.size} selected`, projectId: null,
    rect: { x: same(c => c.left), y: same(c => c.top), w: same(c => c.right - c.left), h: same(c => c.bottom - c.top) },
    members: stateCounts([]), pinned: false, locked: false, human: [], waits: [], mixed: true,
  }
}
