/**
 * E1 (357, founder 3 Dec: "Are these shown here actually being done? It seems they're all stuck."): a lane's Work row
 * reads the lifecycle of its DEBTOR, the party who owes the lane's next move, and says "running" only while that party
 * is working now. Before, `lane-rows.ts` put assigned, working and failed lanes under Working from the lane's own state,
 * and the Tasks drawer printed that group as "running" (721, 715, 612 and 539 on 3 Dec, owners asleep for 5 to 34 days).
 *
 * Otherwise the row says what is true, in plain words (BRIEF-E1, LIFECYCLE-FABLE §5):
 *   - "stopped: <reason>"                     the lane is held (`lanes.hold`), and nobody works it;
 *   - "needs you"                             it is the founder's turn (an escalated lane, or its debtor's Needs-you ask);
 *   - "waiting: <name> asleep since <time>"   no process; the archive stamp says since when;
 *   - "waiting: <name> archived since <date>" in the Archived tier (main's tier stamp, `archiveTierStore`);
 *   - "waiting: <name> idle" (monitoring, starting, …) a live debtor that is not working: the card's own word.
 * A debtor with no process (asleep, archived, stopped, exited, closed, queued) or a held lane moves the row to Waiting. A
 * live debtor between turns keeps its group and only changes its words: a live pane can flap idle ↔ working on output, and
 * a row must not jump groups under the pointer (GUIDELINES §30).
 *
 * No new clock: liveness is the one display state (`lib/display-state.ts` `displayStateOf`, from the agent rows), the sleep
 * time is the leaf's archive stamp (`archived.at`), the tier time is main's tier stamp. Without a lookup at all (the
 * Needs-you count, Pulse) nothing is claimed; with one, "running" needs positive evidence (r2). Pure.
 */
import { displayStateOf, type DisplayState, type DisplayStateInput } from '../../lib/display-state'
import { leaves, type SplitNode } from '../../utils/splitTree'
import { textAllowed } from '../../../shared/text-allowed'
import { laneWaitingOn } from '../../../shared/lane-waiting-on'
import type { AgentAvailability, ReportBlock } from '../../../shared/agent-visible-status'
import type { LaneParty, LaneRecord } from '../../../shared/lanes'

/** What one party is doing now, as Home can read it. */
export interface PartyFacts {
  /** Live: its display state. No process: asleep, archived (the Archived tier), closed (in no tab). */
  state: DisplayState | 'archived' | 'closed'
  /** asleep: when it was put to sleep (`archived.at`); archived: when it entered the Archived tier. */
  since?: number
  /** Up, but stopped at a usage limit or a sign-in prompt (its own status report). */
  block?: ReportBlock
}
export type PartyLookup = (paneId: string) => PartyFacts | undefined

export type LaneDebtorKind = 'held' | 'needs-you' | 'idle' | 'monitoring' | 'starting' | 'waiting' | 'unknown'
  | 'queued' | 'asleep' | 'archived' | 'stopped' | 'exited' | 'closed'

/** A lane row's debtor read, when its debtor is not working now (a working debtor leaves the row as it was). */
export interface LaneDebtor {
  kind: LaneDebtorKind
  /** Who owes the next move, short ("the agent (3)"); absent when nobody's pane does (a held lane waiting on a gate). */
  name?: string
  since?: number
  /** The sentence the Tasks drawer and the row's tooltip say ("waiting: the agent (3) asleep since 28 Nov"). */
  text: string
  /** The Work list's word, short ("Asleep since 28 Nov"). */
  word: string
  /** Nobody can act on it until someone wakes, signs in or releases it: the row waits (group Waiting). */
  stalled: boolean
}

/** Lane states whose next move is the owner's, and the reviewer's (the gate's while it runs). */
const OWNER_OWES = new Set<LaneRecord['state']>(['assigned', 'working', 'failed'])
const REVIEWER_OWES = new Set<LaneRecord['state']>(['delivered', 'reviewing'])
const CLOSED_STATES = new Set<LaneRecord['state']>(['shipped', 'dropped'])

/** The party that owes the lane's next move, when a pane does. */
export function laneDebtorParty(l: Pick<LaneRecord, 'state' | 'owner' | 'reviewer' | 'gate' | 'gateResult'>): LaneParty | undefined {
  const p = OWNER_OWES.has(l.state) ? l.owner
    : REVIEWER_OWES.has(l.state) && !(l.state === 'delivered' && l.gate && !l.gateResult) ? l.reviewer : undefined
  return p?.paneId && !p.paneId.startsWith('pending:') ? p : undefined
}

/** "the agent (3) — Builder: shared conversation store" → "the agent (3)": the row names a person, not their role. */
export function partyName(p: Pick<LaneParty, 'paneId' | 'name'>): string {
  const name = (p.name ?? '').split(' — ')[0].replace(/\s+/g, ' ').trim()
  return name && textAllowed(name) ? name.slice(0, 40) : `Agent ${p.paneId.slice(0, 8)}`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const pad = (n: number) => String(n).padStart(2, '0')
const NBSP = '\u00a0'
/** A hold's date as the lane service words it ("8 Dec", the UTC day: `src/main/services/lanes/open-work.ts:70` holdDate),
 *  so the row and the lead's line name the same day: a hold ends at the end of a UTC day (`service.ts:1630`). */
export const holdDay = (ms: number): string => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).replace(' ', NBSP)
/** "28 Nov" (local), with the year when it is not this one. Day and month never part at a line end (a no-break space):
 *  the drawer wraps a long sentence, and "28 / Nov" read as two facts in the judge render. */
export function dayWord(at: number, now: number): string {
  const d = new Date(at)
  return `${d.getDate()}${NBSP}${MONTHS[d.getMonth()]}${d.getFullYear() !== new Date(now).getFullYear() ? ` ${d.getFullYear()}` : ''}`
}
/** "14:02" today, else the day. */
export function timeWord(at: number, now: number): string {
  const d = new Date(at), n = new Date(now)
  return d.toDateString() === n.toDateString() ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : dayWord(at, now)
}

/** A live debtor that is not working: its card's word (`DISPLAY_WORD`), as a phrase after its name, and the list's word. */
const LIVE: Partial<Record<DisplayState, { kind: LaneDebtorKind; phrase: string; word: string }>> = {
  idle: { kind: 'idle', phrase: 'idle', word: 'Idle' },
  monitoring: { kind: 'monitoring', phrase: 'monitoring', word: 'Monitoring' },
  starting: { kind: 'starting', phrase: 'starting', word: 'Starting' },
  waiting: { kind: 'waiting', phrase: 'awaiting a reply', word: 'Awaiting a reply' },
  unknown: { kind: 'unknown', phrase: 'no updates yet', word: 'No updates yet' },
}

/**
 * The debtor read for one lane. `undefined`: no lookup, its debtor is working now, or no pane owes the next move (the
 * gate runs, an integrator merges); the row stays as the lane state built it. Order: a working debtor runs (a hold does
 * not stop work in progress); then the founder's turn; then a hold; then what the debtor is doing ("no updates yet" when
 * Home cannot read it).
 */
export function laneDebtor(l: LaneRecord, now: number, facts: PartyLookup | undefined, founderTurn = false): LaneDebtor | undefined {
  if (!facts || CLOSED_STATES.has(l.state)) return undefined
  if (l.state === 'escalated') return founderTurn ? { kind: 'needs-you', text: 'needs you', word: 'Needs you', stalled: false } : undefined
  // r2 (Codex r1, item 3): a passed lane whose next move no agent can make (no integrator, or its judge card is open) is
  // the founder's: the board's own rule (`shared/lane-waiting-on.ts`), so Home and the lead's board agree.
  if (l.state === 'passed' && laneWaitingOn(l) === 'human') return { kind: 'needs-you', text: 'needs you', word: 'Needs you', stalled: false }
  const party = laneDebtorParty(l)
  const f = party ? facts(party.paneId) : undefined
  if (f?.state === 'working') return undefined
  const name = party ? partyName(party) : undefined
  if (f?.state === 'needs-you') return { kind: 'needs-you', name, text: 'needs you', word: 'Needs you', stalled: false }
  const hold = l.hold && l.hold.until > now ? l.hold : undefined
  if (hold) {
    // 417's Work-row rule (LANE-RULES L294): free text shows only if it passes the allow test; else a fixed sentence.
    const reason = hold.reason?.trim()
    return { kind: 'held', name, text: reason && textAllowed(reason) ? `stopped: ${reason}` : `stopped: held until ${holdDay(hold.until)}`, word: 'Stopped', stalled: true }
  }
  if (!party) return undefined
  const says = (kind: LaneDebtorKind, phrase: string, word: string, stalled: boolean, since?: number): LaneDebtor =>
    ({ kind, name, ...(since != null ? { since } : {}), text: `waiting: ${name} ${phrase}`, word, stalled })
  // r2 (Codex r1, item 2): "running" needs positive evidence. A debtor Home cannot read (the live rows have not arrived,
  // or say nothing of it) is "no updates yet", the card's own word for a pane that has not reported; the row keeps its
  // group, so nothing moves when the rows arrive.
  if (!f) return says('unknown', 'no updates yet', 'No updates yet', false)
  if (f.block) return says('stopped', f.block === 'limit' ? 'stopped at a usage limit' : 'stopped at sign-in', f.block === 'limit' ? 'Stopped: usage limit' : 'Stopped: sign-in', true)
  switch (f.state) {
    case 'asleep': return f.since != null ? says('asleep', `asleep since ${timeWord(f.since, now)}`, `Asleep since ${timeWord(f.since, now)}`, true, f.since) : says('asleep', 'asleep', 'Asleep', true)
    case 'archived': return f.since != null ? says('archived', `archived since ${dayWord(f.since, now)}`, `Archived since ${dayWord(f.since, now)}`, true, f.since) : says('archived', 'archived', 'Archived', true)
    case 'queued': return says('queued', 'queued for a slot', 'Queued for a slot', true)
    case 'gone': return says('exited', 'exited', 'Exited', true)
    case 'closed': return { kind: 'closed', name, text: `waiting: ${name}, pane closed`, word: 'Pane closed', stalled: true }
    default: {
      const live = LIVE[f.state]
      return live ? says(live.kind, live.phrase, live.word, false) : undefined
    }
  }
}

/** One live agent row, as the agent-pane poll (or a map card) carries it. */
export interface LivePartyRow {
  /** Optional as a map card's is (`HomeAgent`); a row without one is skipped. */
  paneId?: string
  state: string
  availability?: AgentAvailability | null
  handoffWait?: unknown
  reportBlock?: ReportBlock | null
  /** A map card of a pane with no process (a sleeper drawn on the map), or a saved pane not reported yet: not a live row. */
  asleep?: boolean
  pending?: boolean
}

/**
 * What every open lane's debtor is doing, from what Home already reads: the live agent rows, every tab's leaves (a folded
 * or Archived-tier pane is not on the map), main's tier stamps and the panes with a Needs-you item. Only debtors are read.
 * Before any live row has arrived, a pane that is neither live nor asleep is not known yet: no claim about it.
 */
export function lanePartyFacts(input: {
  lanes: readonly LaneRecord[]
  live: readonly LivePartyRow[]
  tabs: readonly { tree?: SplitNode | null }[]
  tierAt: Readonly<Record<string, number>>
  /** The pane has an open Needs-you item (the hand set): the founder's turn. */
  needsYou: (paneId: string) => boolean
}): Map<string, PartyFacts> {
  const wanted = new Set<string>()
  for (const l of input.lanes) { const p = laneDebtorParty(l); if (p) wanted.add(p.paneId) }
  const out = new Map<string, PartyFacts>()
  if (!wanted.size) return out
  const liveById = new Map<string, LivePartyRow>()
  for (const r of input.live) if (r.paneId && !r.asleep && !r.pending && !liveById.has(r.paneId)) liveById.set(r.paneId, r)
  const asleepAt = new Map<string, number | undefined>(), inTab = new Set<string>()
  for (const t of input.tabs) if (t.tree) for (const leaf of leaves(t.tree)) {
    if (!wanted.has(leaf.id)) continue
    inTab.add(leaf.id)
    if (leaf.archived) asleepAt.set(leaf.id, leaf.archived.at)
  }
  for (const paneId of wanted) {
    const row = liveById.get(paneId)
    const tier = input.tierAt[paneId]
    if (row) {
      const state = displayStateOf({ state: row.state as DisplayStateInput['state'], availability: row.availability ?? undefined, handoffWait: row.handoffWait ? true : undefined }, input.needsYou(paneId))
      if (row.reportBlock && state !== 'needs-you' && state !== 'working') out.set(paneId, { state, block: row.reportBlock })
      else if (state === 'asleep') out.set(paneId, tier != null ? { state: 'archived', since: tier } : { state, ...(asleepAt.get(paneId) != null ? { since: asleepAt.get(paneId) } : {}) })
      else out.set(paneId, { state })
    } else if (asleepAt.has(paneId)) {
      out.set(paneId, tier != null ? { state: 'archived', since: tier } : { state: 'asleep', ...(asleepAt.get(paneId) != null ? { since: asleepAt.get(paneId) } : {}) })
    } else if (inTab.has(paneId)) {
      if (input.live.length) out.set(paneId, { state: 'unknown' })
    } else if (input.tabs.length) out.set(paneId, { state: 'closed' })
  }
  return out
}

/** The part of the agent-pane rows the debtor read uses, so Home re-reads only when one of these changes. */
export const livePartyRows = (rows: readonly LivePartyRow[]): LivePartyRow[] =>
  rows.map(r => ({ paneId: r.paneId, state: r.state, ...(r.availability ? { availability: r.availability } : {}), ...(r.handoffWait ? { handoffWait: true } : {}), ...(r.reportBlock ? { reportBlock: r.reportBlock } : {}) }))
export const sameLivePartyRows = (a: readonly LivePartyRow[], b: readonly LivePartyRow[]): boolean =>
  a.length === b.length && a.every((r, i) => { const o = b[i]; return r.paneId === o.paneId && r.state === o.state && r.availability === o.availability && !!r.handoffWait === !!o.handoffWait && r.reportBlock === o.reportBlock })
