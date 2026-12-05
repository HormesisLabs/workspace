import type { LaneRecord } from '../../../shared/lanes'
import type { PaneIsolationRecord, SharedReason } from '../../../shared/pane-isolation'
import { CARD_PX } from './card-layout'
import { laneChipPx } from './card-row-fit'

/**
 * 435 S6 (the founder's pick "Build as shown", the agent's rulings): what the map says about isolated workers. Pure.
 *  - `laneChipFor`: ONE chip per card: "merged → <base> · <sha7>" on the lead's card for a while after a merge, else
 *    "reviewing <worker>" on a reviewer with a delivery waiting (or its FAIL being fixed), else the worker's own "isolated · <branch>" or
 *    "shared · <why>". `laneChipText` fits it into a budgeted row inside the card (471); a long branch takes a middle ellipsis first; with no room it is not drawn.
 *  - `laneVerdictFor`: PASS or FAIL · r<round> on the worker ↔ reviewer line only, while that verdict stands.
 */

export type LaneChipTone = 'isolated' | 'shared' | 'reviewing' | 'merged'
export interface LaneChip { tone: LaneChipTone; text: string; /** The full words (tooltip and aria-label). */ full: string; /** An isolated pane's branch (it may be shortened). */ branch?: string }
// S6 r4: the line's verdict is the reviewer's own record, selected in shared code (main tests drive the machine into it).
export { laneVerdictFor, reviewOutcome, type LaneVerdict } from '../../../shared/lane-verdict'

/** How long the lead's card says "merged → …" after the merge. */
export const MERGED_CHIP_MS = 2 * 60 * 60_000

/** A shared pane's chip words, short. A lead, a side role, a non-agent pane and a pane isolation was never asked for show
 *  no chip: nothing changed for them. */
const SHARED_SHORT: Partial<Record<SharedReason, string>> = {
  'not-a-repo': 'not a git project',
  'project-off': 'off for this project',
  'not-a-plain-repo': 'no main checkout',
  'no-commits': 'no commit yet',
  'detached-head': 'main checkout on no branch',
  'disk-low': 'disk nearly full',
  'git-refused': 'tree could not be made',
  resume: 'resumed conversation',
  'custom-command': 'custom command',
}

export function isolationChip(iso: PaneIsolationRecord | null | undefined): LaneChip | null {
  if (!iso) return null
  if (iso.mode === 'tree') return { tone: 'isolated', text: `isolated · ${iso.branch}`, branch: iso.branch, full: `Isolated: works in its own tree on ${iso.branch}, branched from ${iso.baseBranch}` }
  const short = SHARED_SHORT[iso.reason]
  if (!short) return null
  return { tone: 'shared', text: `shared · ${short}`, full: `${iso.why.replace(/^shared: /, 'Shared: ')}${iso.detail ? ` (${iso.detail})` : ''}` }
}

const nameOf = (p: { paneId: string; name?: string }) => p.name ?? p.paneId

/** P1 (358, the founder's 4 Dec capture: `laneChipFor` 0.94 s of 30 s): the map asks for every card's chip, for its paint,
 *  its wire ends and its obstacle box, on every render, and each ask filtered all of his ~1,000+ lanes twice. The lanes a
 *  pane leads and reviews are indexed once per lane list (the store replaces the array on every change), in list order,
 *  so each chip reads only that pane's own lanes and says exactly what the full scan said. */
interface LaneIndex { byLead: Map<string, LaneRecord[]>; byReviewer: Map<string, LaneRecord[]> }
const laneIndexes = new WeakMap<readonly LaneRecord[], LaneIndex>()
let laneIndexBuilds = 0
/** Test hook: how many lane lists have been indexed. */
export const __laneIndexBuilds = (): number => laneIndexBuilds
function laneIndex(lanes: readonly LaneRecord[]): LaneIndex {
  let ix = laneIndexes.get(lanes)
  if (ix) return ix
  laneIndexBuilds++
  ix = { byLead: new Map(), byReviewer: new Map() }
  const push = (m: Map<string, LaneRecord[]>, id: string | null | undefined, l: LaneRecord) => { if (id == null) return; const list = m.get(id); if (list) list.push(l); else m.set(id, [l]) }
  for (const l of lanes) { push(ix.byLead, l.lead?.paneId, l); push(ix.byReviewer, l.reviewer?.paneId, l) }
  laneIndexes.set(lanes, ix)
  return ix
}
const NO_LANES: readonly LaneRecord[] = []

export function reviewingChip(paneId: string, lanes: readonly LaneRecord[]): LaneChip | null {
  // While a delivery waits on it, and through the fix round after its FAIL (the approved still: the reviewer keeps it).
  const mine = (laneIndex(lanes).byReviewer.get(paneId) ?? NO_LANES).filter(l => l.reviewer.paneId === paneId && (l.state === 'delivered' || l.state === 'reviewing' || l.state === 'failed') && l.owner.paneId !== paneId)
    .sort((a, b) => a.stateSince - b.stateSince)
  if (!mine.length) return null
  const first = nameOf(mine[0].owner), more = mine.length - 1
  return { tone: 'reviewing', text: `reviewing ${first}${more ? ` +${more}` : ''}`, full: `Reviewing ${mine.map(l => `${nameOf(l.owner)}'s ${l.title}`).join(', ')}` }
}

export function mergedChip(paneId: string, lanes: readonly LaneRecord[], now: number): LaneChip | null {
  const recent = (laneIndex(lanes).byLead.get(paneId) ?? NO_LANES).filter(l => l.lead?.paneId === paneId && l.artifacts.merged && now - l.artifacts.merged.at < MERGED_CHIP_MS)
    .sort((a, b) => b.artifacts.merged!.at - a.artifacts.merged!.at)
  const m = recent[0]?.artifacts.merged
  if (!m) return null
  const sha = m.commit.slice(0, 7)
  return { tone: 'merged', text: `merged → ${m.into} · ${sha}`, full: `Merged ${recent[0].title} into ${m.into} at ${sha}` }
}

/** The one lane chip a card shows: merged (on the lead), then reviewing, then the worker's own isolation. */
export function laneChipFor(a: { paneId?: string | null; isolation?: PaneIsolationRecord | null } | undefined, lanes: readonly LaneRecord[], now: number): LaneChip | null {
  if (!a?.paneId) return null
  return mergedChip(a.paneId, lanes, now) ?? reviewingChip(a.paneId, lanes) ?? isolationChip(a.isolation)
}

/** 471: one budgeted content row. */
export const LANE_CHIP_H = CARD_PX.laneChip

/** "hw/settings-writer" → "hw/settings-w…r": the first and last characters kept, the middle given up, `keep` in all. */
export function middleEllipsis(s: string, keep: number): string {
  const c = [...s]
  if (keep >= c.length) return s
  const tail = Math.max(1, Math.floor(keep / 8)), head = Math.max(1, keep - tail)
  return `${c.slice(0, head).join('')}…${c.slice(c.length - tail).join('')}`
}

/** Fit the lane words to their row; the row budget owns vertical placement. */
export function laneChipText(chip: LaneChip, room: number): string | null {
  let text: string | null = laneChipPx(chip.text) <= room ? chip.text : null
  if (!text && chip.branch) for (let keep = [...chip.branch].length - 1; keep >= 4; keep--) {
    const t = `isolated · ${middleEllipsis(chip.branch, keep)}`
    if (laneChipPx(t) <= room) { text = t; break }
  }
  if (!text) return null
  return text
}
