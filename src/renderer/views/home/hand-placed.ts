/** 266 A4 (FINDINGS §5): Arrange keeps hand-placed containers as fixed blocks and Tidy keeps hand-placed cards, so on the
 *  founder's layout both could do nothing and say nothing. These say why, in words the human can act on. */
import type { HomeLayout } from '../home-layout'

/** Hand-placed cards and containers. With `inside`, only those under a key in it: a selected item itself is never held by
 *  its own anchor (it was chosen to be arranged), only the hand-placed things inside it are. */
export function handPlaced(layout: Pick<HomeLayout, 'positions'>, inside?: ReadonlySet<string>): { cards: number; containers: number } {
  let cards = 0, containers = 0
  for (const [key, e] of Object.entries(layout.positions)) {
    if (e?.manual !== true) continue
    if (inside && (inside.has(key) || !e.parents?.some(p => inside.has(p)))) continue
    if (key.startsWith('header:')) containers++; else if (key.startsWith('node:')) cards++
  }
  return { cards, containers }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** What a Layout action acted on, for a notice: the one selected item's name, or the selection. */
export interface NoticeScope { label: string; many?: boolean }
export const noticeScope = (keys: ReadonlySet<string>, nameOf: (key: string) => string): NoticeScope => keys.size === 1 ? { label: nameOf([...keys][0]) } : { label: `the ${keys.size} selected items`, many: true }

/** A selection Tidy / Arrange that changed nothing: why. Hand-placed things inside it are kept (266 A4: the reason and the
 *  way out); or, 430, it is simply in order already (`scope` names it). Before 430 the second case said nothing (235), and
 *  on an arranged map every Arrange was a click with no answer (the founder, 13 Oct: "None of the layout options work").
 *  Undefined only without a `scope`. */
export function nothingToArrangeNotice(mode: 'arrange' | 'tidy', placed: { cards: number; containers: number }, scope?: NoticeScope): string | undefined {
  const kept = [placed.cards && plural(placed.cards, 'card', 'cards'), placed.containers && plural(placed.containers, 'container', 'containers')].filter(Boolean).join(' and ')
  if (kept) return `Nothing to ${mode}: ${kept} inside ${placed.cards + placed.containers === 1 ? 'is' : 'are'} placed by hand and kept. Reset re-lays them.`
  return scope ? `Nothing to ${mode}: ${scope.label} ${scope.many ? 'are' : 'is'} already ${mode === 'tidy' ? 'tidy' : 'arranged'}.` : undefined
}
/** 430: Arrange map on a map that is already arranged (it still frames the map). */
export const NOTHING_TO_ARRANGE_MAP = 'Nothing to arrange: the map is already arranged.'
/** 430: a Reset within the selection after which every box and card is drawn where it was. */
export const nothingMovedNotice = (scope: NoticeScope): string => `Nothing moved: ${scope.label} ${scope.many ? 'are' : 'is'} already at ${scope.many ? 'their' : 'its'} default layout.`

/** 266c r3 (PM ruling on VERDICT-266c-r2 note 1): Arrange whole map re-packs hand-placed CARDS inside their group (the agent's
 *  refit, judge v3), keeps hand-placed groups in their columns and hand-placed projects in place (one only moves to make room).
 *  The toast says what it did to each, from the layouts before and after, and never says "kept" of something it moved.
 *  Empty when nothing was placed by hand. */
export function arrangeHandSuffix(before: Pick<HomeLayout, 'positions'>, after: Pick<HomeLayout, 'positions'>): string {
  let cards = 0, groupsKept = 0, groupsAside = 0, projectsKept = 0, projectsMoved = 0
  for (const [key, e] of Object.entries(before.positions)) {
    if (e?.manual !== true) continue
    const a = after.positions[key]
    if (!a) continue
    const dx = Math.abs(a.x - e.x) > .5, dy = Math.abs(a.y - e.y) > .5
    if (key.startsWith('node:')) { if (dx || dy) cards++ }
    else if (key.startsWith('header:["group"')) {
      // r4 (VERDICT-266c-r3 F3): a group's column is relative to its project; carried with a moved project, it kept its column.
      const project = e.parents?.[0], p0 = project ? before.positions[project] : undefined, p1 = project ? after.positions[project] : undefined
      const shift = p0 && p1 ? p1.x - p0.x : 0
      if (Math.abs(a.x - e.x - shift) > .5) groupsAside++; else groupsKept++
    }
    else if (key.startsWith('header:["project"')) { if (dx || dy) projectsMoved++; else projectsKept++ }
  }
  const parts = [
    cards && `${plural(cards, 'hand-placed card', 'hand-placed cards')} re-packed in ${cards === 1 ? 'its group' : 'their groups'}`,
    groupsKept && `${plural(groupsKept, 'hand-placed group', 'hand-placed groups')} kept in ${groupsKept === 1 ? 'its column' : 'their columns'}`,
    groupsAside && `${plural(groupsAside, 'hand-placed group', 'hand-placed groups')} moved aside to make room`,
    projectsKept && `${plural(projectsKept, 'hand-placed project', 'hand-placed projects')} kept in place`,
    projectsMoved && `${plural(projectsMoved, 'hand-placed project', 'hand-placed projects')} moved to make room`,
  ].filter(Boolean)
  const held = groupsKept + groupsAside + projectsKept + projectsMoved
  return parts.length ? ` · ${parts.join(' · ')}${held ? ' (Re-arrange all re-flows them)' : ''}` : ''
}
