/**
 * 421: the open permission refusals of each pane (see shared/permission-refusal.ts).
 *
 * Claude Code's `PermissionDenied` hook reports each refusal; `PostToolUse` reports each call that ran. A refusal is
 * OPEN until the human typed in the pane after it (his go), or (441 r3, the founder's ruling of 18 Oct, after an ask sat
 * 43 min while its agent had moved on) the agent moved on: it completed a later tool call, or ended its turn on a final
 * message that no longer asks for what was refused. It becomes an ask when the turn ends with it still open and asked
 * for (the 12 Oct case: a turn that ends on the refused request still reaches a person), or at once on its second
 * refusal. A refused call whose ask is over is never raised again.
 *
 * r3: a pane holds ONE ask, so its item names EVERY action of the pane that is still refused (`also`). A refusal counts
 * as told only once an item that names it was handed out; nothing is marked told on behalf of an item that left it out.
 *
 * In memory, keyed by the pane's PTY session: after a restart the items already raised stay as they are (they are
 * ordinary asks), and only the "same call ran" close is lost with the ledger.
 */
import { refusalIsReadOnly, refusalNamed, repeatsRefusal, type PermissionRefusal, type RefusalPart } from '../../shared/permission-refusal'

/**
 * `ids`: the refusals already counted, by the hash of their tool_use id (r2: one refusal may be heard twice).
 * `told`: the count an item last showed (0: never shown). `inTurn`: refused, or seen refused, since the last turn end.
 */
interface Open extends RefusalPart { act: string; count: number; firstAt: number; lastAt: number; told: number; ids: string[]; inTurn: boolean }
/**
 * `open` is keyed by the action (`act`, the hook's call hash). `shown`: the incident key of the pane's item, while that
 * item is up. 441 r3: `retired`: the refused calls (their id hashes) whose ask is over: one is never counted, so never
 * raised, again (ruling d). `asked`: how many asks of an action are over: a NEW refusal of it after one is a new ask,
 * filed under its own incident (`<act>-<n>`), never an update of the closed card's.
 */
interface Pane { retiredIncidents?: string[]; open: Map<string, Open>; shown?: string; retired: string[]; asked: Map<string, number> }

/**
 * The pane's item. `replaces`: the action its previous item was filed under, when this one is filed under another (the
 * old one is retired). `standing`: nothing new to tell; the item already up is still this turn's ask.
 */
export interface RefusalItem extends PermissionRefusal { replaces?: string; standing?: true }

const MAX_PANES = 500
const MAX_PER_PANE = 20
const MAX_IDS = 60
const byPane = new Map<string, Pane>()

/** Count `callIds` (or one unnamed refusal) on this action's entry; undefined when every one was counted before. */
function count(paneId: string, r: RefusalPart, now: number, callIds: readonly string[] | undefined): Open | undefined {
  let pane = byPane.get(paneId)
  const prior = pane?.open.get(r.key)
  const ids = callIds ? [...new Set(callIds)] : undefined
  // 441 r3 (ruling d): a call whose ask is over is never counted again (a later Stop's transcript read still lists it).
  if (ids && pane && ids.every((id) => pane!.retired.includes(id))) return undefined
  const fresh = ids ? ids.filter((id) => !prior?.ids.includes(id) && !pane?.retired.includes(id)) : undefined
  if (fresh && fresh.length === 0) {
    // Heard before (the hook said so, or an earlier Stop of this turn read it): still this turn's refusal.
    if (prior) prior.inTurn = true
    return undefined
  }
  if (!pane) {
    pane = { open: new Map(), retired: [], asked: new Map() }
    byPane.set(paneId, pane)
    if (byPane.size > MAX_PANES) byPane.delete(byPane.keys().next().value!)
  }
  const added = fresh ? fresh.length : 1
  const over = pane.asked.get(r.key) ?? 0
  const entry: Open = prior
    ? { ...prior, ...r, key: prior.key, act: r.key, count: prior.count + added, lastAt: now, ids: [...prior.ids, ...(fresh ?? [])].slice(-MAX_IDS), inTurn: true }
    : { ...r, key: over ? `${r.key}-${over}` : r.key, act: r.key, count: added, firstAt: now, lastAt: now, told: 0, ids: (fresh ?? []).slice(-MAX_IDS), inTurn: true }
  pane.open.delete(r.key)
  pane.open.set(r.key, entry)
  if (pane.open.size > MAX_PER_PANE) pane.open.delete(pane.open.keys().next().value!)
  return entry
}

/** A refusal the agent is stopped on: any, except a read-only call refused once (it normally carries on another way). */
function asks(e: Open): boolean {
  return e.count >= 2 || !refusalIsReadOnly(e)
}

/** Newest first; of two noted in the same millisecond (one Stop's transcript read), the one noted last. */
function newestFirst(list: readonly Open[]): Open[] {
  return [...list].reverse().sort((a, b) => b.lastAt - a.lastAt)
}

function part(e: Open): RefusalPart {
  return { tool: e.tool, key: e.key, ...(e.action ? { action: e.action } : {}), ...(e.label ? { label: e.label } : {}) }
}

/**
 * `primary` with the others its item NAMES (r4): those not yet shown first, then newest first, and only as many as the
 * item's text really names (`refusalNamed`; in practice all of them).
 */
function named(primary: Open, list: readonly Open[]): Open[] {
  const others = newestFirst(list.filter((e) => e !== primary))
  const order = [...others.filter((e) => e.count > e.told), ...others.filter((e) => e.count <= e.told)]
  const keys = new Set(refusalNamed(part(primary), order.map(part)).map((p) => p.key))
  return order.filter((e) => keys.has(e.key))
}

function view(e: Open, also: readonly Open[] = []): PermissionRefusal {
  return { ...part(e), count: e.count, ...(also.length ? { also: also.map(part) } : {}) }
}

/**
 * The item filed under `primary`, naming the refusals of `list`. r4: told are EXACTLY the ones it names; one its text
 * has no room for stays untold and is raised at the next turn end.
 */
function hand(pane: Pane, primary: Open, list: readonly Open[]): RefusalItem {
  const replaces = pane.shown && pane.shown !== primary.key ? pane.shown : undefined
  pane.shown = primary.key
  const also = named(primary, list)
  for (const e of [primary, ...also]) e.told = e.count
  return { ...view(primary, also), ...(replaces ? { replaces } : {}) }
}

/**
 * A tool call of this pane's own Claude was refused (the PermissionDenied hook). Returns the item to raise NOW (its
 * second time), if any. `callId` names this one refusal: heard again (the Stop's transcript read), it is not counted.
 */
export function noteRefused(paneId: string, r: RefusalPart, now = Date.now(), callId?: string): RefusalItem | undefined {
  const entry = count(paneId, r, now, callId ? [callId] : undefined)
  if (!entry || entry.count < 2 || entry.count <= entry.told) return undefined
  const pane = byPane.get(paneId)!
  return hand(pane, entry, [...pane.open.values()].filter(asks))
}

/**
 * r2: the turn's transcript shows these refusals of one action, still not done (the Stop hook read it). Those the hook
 * already reported change nothing; the others are counted. Nothing is raised here: the Stop that carries them does it.
 */
export function noteRefusedInTranscript(paneId: string, r: RefusalPart, callIds: readonly string[], now = Date.now()): void {
  if (callIds.length) count(paneId, r, now, callIds)
}

/** 441 r3: every open refusal of the pane is over: its calls are remembered as retired (ruling d), and the item that
 *  was up, if any, is returned to be closed. */
function retireAll(pane: Pane): { closes?: string; retired: PermissionRefusal[] } {
  const retired = [...pane.open.values()].map((e) => view(e))
  for (const e of [...pane.open.values()]) over(pane, e)
  const closes = pane.shown
  pane.shown = undefined
  return { ...(closes ? { closes } : {}), retired }
}

/** This refusal's ask is over: its calls are never counted again, and a later refusal of its action is a new ask. */
function over(pane: Pane, e: Open): void {
  ;(pane.retiredIncidents ??= []).push(e.key)
  if (pane.retiredIncidents.length > MAX_PER_PANE * 5) pane.retiredIncidents.shift()
  pane.open.delete(e.act)
  pane.retired.push(...e.ids)
  if (pane.retired.length > MAX_IDS * MAX_PER_PANE) pane.retired.splice(0, pane.retired.length - MAX_IDS * MAX_PER_PANE)
  pane.asked.delete(e.act)
  pane.asked.set(e.act, (Number(e.key.slice(e.act.length + 1)) || 0) + 1)
  if (pane.asked.size > MAX_PER_PANE * 5) pane.asked.delete(pane.asked.keys().next().value!)
}

/** The open refusal filed under this incident key. */
function filed(pane: Pane, key: string | undefined): Open | undefined {
  return key ? [...pane.open.values()].find((e) => e.key === key) : undefined
}

/**
 * A call of this pane's own Claude ran (PostToolUse). 441 r3 (founder, 18 Oct, ruling a): the agent completed a later
 * tool call, so it has moved on: EVERY refusal open in the pane is over, not only the same call's retry, and the item
 * that was up closes (`closes`). `ran`: that call was itself one of them (its retry worked). Undefined: nothing open.
 */
export function noteToolRan(paneId: string, key: string): { ran: boolean; closes?: string; retired: PermissionRefusal[] } | undefined {
  const pane = byPane.get(paneId)
  if (!pane || pane.open.size === 0) return undefined
  const ran = pane.open.has(key)
  return { ran, ...retireAll(pane) }
}

/**
 * 441 r3 (ruling a): the turn ended. When its final message no longer asks for what was refused (`repeatsRefusal`),
 * the agent has moved on: every open refusal is over and the item that was up closes. Undefined when the message is
 * unknown (nothing is dropped), still asks, or nothing is open.
 */
export function noteMovedOnAtStop(paneId: string, lastMessage: unknown): { closes?: string; retired: PermissionRefusal[] } | undefined {
  const pane = byPane.get(paneId)
  if (!pane || pane.open.size === 0 || typeof lastMessage !== 'string' || !lastMessage.trim()) return undefined
  if (repeatsRefusal(lastMessage, [...pane.open.values()])) return undefined
  return retireAll(pane)
}

/** The action the pane's item is filed under while it is up (its incident key), if any. */
export function shownRefusal(paneId: string): string | undefined {
  return byPane.get(paneId)?.shown
}

/** Exact retirement witnessed in this process; false includes unknown after restart. */
export function refusalWasRetired(paneId: string, key: string): boolean {
  return byPane.get(paneId)?.retiredIncidents?.includes(key) ?? false
}

/** The item that is up, as it stands now (what it names), without marking anything told. */
export function shownItem(paneId: string): PermissionRefusal | undefined {
  const pane = byPane.get(paneId)
  const up = pane ? filed(pane, pane.shown) : undefined
  return pane && up ? view(up, named(up, [...pane.open.values()].filter(asks))) : undefined
}

/**
 * The turn ended. The pane's item, when a refusal is open that no item has shown at its count: filed under the newest
 * of those, naming every open refusal. With nothing new but a refusal of THIS turn already shown, the same item comes
 * back as `standing` (r3: the turn's closing words do not become a second, ordinary question). `typedAt` is when the
 * human last typed in the pane: a refusal older than that has had his answer and is dropped.
 */
export function refusalAtStop(paneId: string, typedAt?: number): RefusalItem | undefined {
  const pane = byPane.get(paneId)
  if (!pane) return undefined
  if (typedAt !== undefined) {
    for (const e of [...pane.open.values()]) if (e.lastAt < typedAt) over(pane, e)
    if (!filed(pane, pane.shown)) pane.shown = undefined
    if (pane.open.size === 0) return undefined
  }
  const list = [...pane.open.values()].filter(asks)
  const due = list.filter((e) => e.count > e.told)
  const inTurn = list.some((e) => e.inTurn)
  for (const e of pane.open.values()) e.inTurn = false
  if (due.length) return hand(pane, newestFirst(due)[0], list)
  const up = filed(pane, pane.shown)
  return inTurn && up ? { ...view(up, named(up, list)), standing: true } : undefined
}

/** The pane is gone. */
export function forgetRefusals(paneId: string): void {
  byPane.delete(paneId)
}

export function openRefusals(paneId: string): PermissionRefusal[] {
  return [...(byPane.get(paneId)?.open.values() ?? [])].map((e) => view(e))
}

/** Test seam. */
export function _resetRefusalsForTests(): void {
  byPane.clear()
}
