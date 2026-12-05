import type { HomeContainer } from '../home-containers'
import type { JoinHit } from '../useHomeLayout'

/**
 * 200: the map's tools (Figma / tldraw, GUIDELINES §5 "Tools", §6.2, §8.2). Pure: which tool a key picks, what the
 * pointer shows for each, and where an agent added by a click goes.
 *
 * - Select (V), the default: click selects; a drag on empty canvas draws the selection box (⇧ adds).
 * - Hand (H): every drag pans; nothing moves or selects. Space held is a temporary Hand from any tool.
 * - Add agent (A): a click on the map opens the add-agent popover there (right-click → "Add agent here" is the same).
 */
export type MapTool = 'select' | 'hand' | 'add-agent'

export const MAP_TOOLS: readonly { id: MapTool; key: string; label: string; hint: string }[] = [
  { id: 'select', key: 'V', label: 'Select', hint: 'Click selects · drag on empty canvas selects an area (⇧ adds)' },
  { id: 'hand', key: 'H', label: 'Hand', hint: 'Drag to pan · hold Space for the hand from any tool' },
  { id: 'add-agent', key: 'A', label: 'Add agent', hint: 'Click where the new agent should go' },
]

/** Typing somewhere: a field, a select, editable text, or a terminal (xterm's input is a textarea, but its host counts
 *  too, so a key that lands on the terminal element itself is still the terminal's). */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (target instanceof HTMLElement && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return true
  return !!target.closest('.xterm, [contenteditable="true"], [role="textbox"]')
}

/** V / H / A with no modifier, outside anything that types. A held key's repeats are ignored. */
export function toolShortcut(e: { key: string; code?: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; repeat?: boolean; target: EventTarget | null }): MapTool | undefined {
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.repeat || isTypingTarget(e.target)) return undefined
  const k = e.key.toLowerCase()
  if (k === 'v' || e.code === 'KeyV') return 'select'
  if (k === 'h' || e.code === 'KeyH') return 'hand'
  if (k === 'a' || e.code === 'KeyA') return 'add-agent'
  return undefined
}

/** The tool in force: Space held is the hand, whatever is picked. */
export const effectiveTool = (tool: MapTool, spaceHeld: boolean): MapTool => spaceHeld ? 'hand' : tool

/** §8.2: the map's cursor for a tool. `blocked`: the add-agent pointer is somewhere an agent can't go. */
export function toolCursor(tool: MapTool, state: { grabbing?: boolean; blocked?: boolean } = {}): string {
  if (tool === 'hand') return state.grabbing ? 'grabbing' : 'grab'
  if (tool === 'add-agent') return state.blocked ? 'not-allowed' : 'crosshair'
  return state.grabbing ? 'grabbing' : 'default'
}

/** Where a new agent goes: its project, and its sidebar group (none = loose in the project, "Ungrouped" on the map). */
export interface SpawnTarget { projectKey: string; projectId: string; projectTitle: string; group?: string; groupTitle?: string; groupKey: string }
export type SpawnTargetResult = { ok: true; target: SpawnTarget } | { ok: false; reason: string }

/**
 * Where a new agent goes, from what the map found at the click (`joinTargetAt`, 203's drop rule on the layout tree — the
 * same group a card dropped there would join). A group's name is the part of its key after the project
 * (`<project>::<name>`): Leadership files the agent under "Lead" (what Leadership keys on), "Ungrouped" is loose, and
 * bare project space is loose. Refused, in the words the ghost card shows: no project, a project without an id (no
 * folder to start in), a run (it holds its own steps), a group's header or a collapsed group (a drop there would not
 * join the group either).
 */
export function spawnTargetOf(hit: JoinHit, containers: Pick<HomeContainer, 'key' | 'title'>[], projects: { key: string; projectId?: string | null; title: string }[]): SpawnTargetResult {
  if (!hit.project) return { ok: false, reason: 'Click inside a project to add an agent there' }
  const titleOf = (key: string) => containers.find(c => c.key === key)?.title
  if (hit.blocked?.why === 'run') return { ok: false, reason: 'Runs hold their own steps · click outside the run' }
  if (hit.blocked?.why === 'collapsed') return { ok: false, reason: `${titleOf(hit.blocked.key) ?? 'This group'} is collapsed · open it to add an agent there` }
  if (hit.blocked) return { ok: false, reason: `Click below ${titleOf(hit.blocked.key) ?? 'the group'}'s header to add an agent in it` }
  const project = projects.find(p => headerKey('project', p.key) === hit.project)
  if (!project?.projectId) return { ok: false, reason: `${project?.title ?? 'This project'} has no folder to start an agent in` }
  const base = { projectKey: project.key, projectId: project.projectId, projectTitle: project.title }
  const loose = { ...base, groupKey: `${project.key}::Ungrouped` }
  const name = hit.group === undefined ? undefined : groupNameOf(hit.group, project.key)
  if (name === undefined || name === 'Ungrouped') return { ok: true, target: loose }
  if (name === '@leadership') return { ok: true, target: { ...base, group: 'Lead', groupTitle: 'Leadership', groupKey: `${project.key}::@leadership` } }
  return { ok: true, target: { ...base, group: name, groupTitle: titleOf(hit.group!) || name, groupKey: `${project.key}::${name}` } }
}

type Box = { left: number; top: number; right: number; bottom: number }
/** The room a card not drawn yet is given when a spot is picked for it (world px), when the project has no card to copy. */
export const NEW_CARD_ROOM = { width: 300, height: 120 }

/**
 * 665: the click the project's "+ Agent" button makes for the human: a point inside the project's box where the Add agent
 * tool takes a click (`accepts`: 'loose' = filed in the project itself, 'group' = in one of its groups, false = refused
 * there or another project's). Loose space first, so the button never picks a group for the human, and a spot clear of
 * the drawn cards (`taken`) first, so the new card is not put on top of one. Undefined: the tool takes no click anywhere
 * in the box (the caller shows the tool's own refusal). Pure.
 */
export function addAgentSpot(box: Box, taken: Box[], accepts: (at: { x: number; y: number }) => 'loose' | 'group' | false, room = NEW_CARD_ROOM): { x: number; y: number } | undefined {
  const w = taken[0] ? taken[0].right - taken[0].left : room.width, h = taken[0] ? taken[0].bottom - taken[0].top : room.height
  // The scan is finer than a card: the loose space of a project whose groups fill it is a strip a few px high. At most
  // about 4,000 probes, whatever the project's size.
  const step = Math.max(12, Math.sqrt(Math.max(0, (box.right - box.left) * (box.bottom - box.top)) / 4000)), stepX = step, stepY = step
  const clear = (p: { x: number; y: number }) => !taken.some(t => p.x - w / 2 < t.right && p.x + w / 2 > t.left && p.y - h / 2 < t.bottom && p.y + h / 2 > t.top)
  // Best first: loose and clear, loose, a group and clear, a group.
  const best: ({ x: number; y: number } | undefined)[] = [undefined, undefined, undefined, undefined]
  for (let y = box.top + stepY; y < box.bottom; y += stepY) for (let x = box.left + stepX; x < box.right; x += stepX) {
    const p = { x: Math.round(x), y: Math.round(y) }, kind = accepts(p)
    if (!kind) continue
    const rank = (kind === 'loose' ? 0 : 2) + (clear(p) ? 0 : 1)
    if (rank === 0) return p
    best[rank] ??= p
  }
  return best.find(Boolean)
}

const headerKey = (kind: 'project' | 'group', key: string) => `header:${JSON.stringify([kind, key])}`

/** `header:["group","<project>::<name>"]` → `<name>`. */
export function groupNameOf(containerKey: string, projectKey: string): string | undefined {
  try {
    const [kind, key] = JSON.parse(containerKey.slice('header:'.length)) as [string, string]
    if (kind !== 'group' || !key.startsWith(`${projectKey}::`)) return undefined
    return key.slice(projectKey.length + 2)
  } catch { return undefined }
}

/** "BirdBite › Backend", or the project alone for a loose agent. */
export const spawnTargetLabel = (t: SpawnTarget) => t.groupTitle ? `${t.projectTitle} › ${t.groupTitle}` : t.projectTitle
