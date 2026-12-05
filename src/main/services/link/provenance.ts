import { AsyncLocalStorage } from 'async_hooks'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { writeFileAtomic } from './atomic-file'

/**
 * Link provenance (529, plan §5 "Who decides", §9 point 4; brief §1 item 7): a message from another machine carries
 * NO authority, and that is enforced where effects happen, not in labels.
 *
 * A pane that has had a cross-link message typed into it is LINK-TAINTED, stickily: across turns, PTY restarts and
 * app restarts (persisted here), until the human clears it. Taint spreads with the work it could shape:
 *   - delegation: a tainted pane's queueInput taints its target (`noteDelivery`), and a pane it spawns is tainted
 *     through the spawner chain (`spawnedByPaneId`, read at check time);
 *   - git: a lane delivered by a tainted pane is tainted (`markLane`), so its review, stage, merge and ship are an
 *     agent's to refuse and the human's to do.
 * The effect boundary (effect-boundary.ts) asks `taintedAny(...)` for every identity a request can be traced to.
 *
 * Persisted: `<userData>/link/taint.json` (0600). Bounded: 2000 panes, 2000 lanes. A full store refuses new link work
 * (`LinkTaintFull`) and never deletes a record by itself; only the human clears one.
 */

export type TaintCause = 'message' | 'delegation' | 'lane'

export interface TaintRecord {
  since: number
  cause: TaintCause
  /** The link and peer the message came from (names only, for the human's notice). */
  peer?: string
  op?: string
  /** For delegation: the tainted pane it came from. */
  from?: string
}

interface TaintFile { v: 1; panes: Record<string, TaintRecord>; lanes: Record<string, TaintRecord> }

/** Records per kind. A full store never forgets a restriction: it refuses the NEW work (`LinkTaintFull`), so nothing is
 *  typed or delivered unrecorded, and raises a Health item (lead ruling, round 4: no automatic pruning at all). */
export const TAINT_MAX = 2000

export class LinkTaintFull extends Error {
  constructor(readonly kind: 'pane' | 'lane') { super(`the link's record of restricted ${kind}s is full (${TAINT_MAX}); nothing more from another machine is accepted until some are cleared`) }
}

export class LinkTaint {
  private panes: Record<string, TaintRecord> = {}
  private lanes: Record<string, TaintRecord> = {}
  private readonly file: string | null
  /** Pane slots held for spawns in flight (the spawn route reserves BEFORE it spawns). */
  private reserved = 0
  /** Set while the store refuses new work (the Health item, lead ruling r3); cleared once a record fits again. */
  private full: { kind: 'pane' | 'lane'; since: number } | null = null

  /** For Workspace Health: refusing since when, and the counts. Null while new work fits. */
  fullSince(): { kind: 'pane' | 'lane'; since: number; panes: number; lanes: number } | null {
    return this.full ? { ...this.full, panes: Object.keys(this.panes).length, lanes: Object.keys(this.lanes).length } : null
  }

  constructor(dir: string | null, private readonly now: () => number = Date.now) {
    this.file = dir ? join(dir, 'taint.json') : null
    if (this.file && existsSync(this.file)) {
      const f = JSON.parse(readFileSync(this.file, 'utf8')) as TaintFile
      if (f?.v === 1) { this.panes = f.panes ?? {}; this.lanes = f.lanes ?? {} }
    }
  }

  private save(): void {
    if (this.file) writeFileAtomic(this.file, JSON.stringify({ v: 1, panes: this.panes, lanes: this.lanes } satisfies TaintFile))
  }

  any(): boolean { return Object.keys(this.panes).length > 0 || Object.keys(this.lanes).length > 0 }

  /** A pane is tainted when it is, or any pane up its spawner chain is (`spawnerOf`, Workspace's own record). */
  paneTaint(paneId: string | null | undefined, spawnerOf?: (paneId: string) => string | null | undefined): (TaintRecord & { pane: string }) | null {
    let p = paneId ?? null
    for (let hops = 0; p && hops < 32; hops++) {
      const t = this.panes[p]
      if (t) return { ...t, pane: p }
      p = spawnerOf?.(p) ?? null
    }
    return null
  }

  laneTaint(laneId: string | null | undefined): TaintRecord | null {
    return laneId ? this.lanes[laneId] ?? null : null
  }

  /** Throws `LinkTaintFull` when the store is full of records that may still matter: the caller refuses its work. */
  markPane(paneId: string, rec: Omit<TaintRecord, 'since'>): void {
    if (this.panes[paneId]) return
    this.room('pane')
    this.panes[paneId] = { since: this.now(), ...rec }
    this.save()
  }

  markLane(laneId: string, rec: Omit<TaintRecord, 'since'>): void {
    if (this.lanes[laneId]) return
    this.room('lane')
    this.lanes[laneId] = { since: this.now(), ...rec }
    this.save()
  }

  /**
   * Hold one pane slot for a spawn in flight (security review: no check-then-act gap). Throws `LinkTaintFull` when
   * there is none; `mark` records the new pane in the held slot, `release` gives it back if no pane came of it.
   */
  hasRoom(kind: 'pane' | 'lane'): boolean {
    try { this.room(kind); return true } catch { return false }
  }

  reservePane(): { mark(paneId: string, rec: Omit<TaintRecord, 'since'>): void; release(): void } {
    this.room('pane')
    this.reserved += 1
    let held = true
    const free = () => { if (held) { held = false; this.reserved -= 1 } }
    return {
      mark: (paneId, rec) => {
        free()
        if (this.panes[paneId]) return
        this.panes[paneId] = { since: this.now(), ...rec }
        this.save()
      },
      release: free,
    }
  }

  /**
   * Room for one more. NOTHING is ever removed to make room (lead ruling, round 4): capacity pressure only refuses the
   * NEW work (`LinkTaintFull`) and raises the Health item. A record leaves only by an explicit human action
   * (`clearPane` / `clearLane`).
   */
  private room(kind: 'pane' | 'lane'): void {
    const map = kind === 'pane' ? this.panes : this.lanes
    const held = kind === 'pane' ? this.reserved : 0
    if (Object.keys(map).length + held < TAINT_MAX) { this.full = null; return }
    this.full = this.full ?? { kind, since: this.now() }
    throw new LinkTaintFull(kind)
  }

  /** Delegation: a message from a tainted pane taints its target. */
  noteDelivery(fromPaneId: string | null | undefined, toPaneId: string | null | undefined, spawnerOf?: (paneId: string) => string | null | undefined): void {
    if (!fromPaneId || !toPaneId || fromPaneId === toPaneId) return
    const t = this.paneTaint(fromPaneId, spawnerOf)
    if (t) this.markPane(toPaneId, { cause: 'delegation', from: t.pane, ...(t.peer ? { peer: t.peer } : {}) })
  }

  /** The human's "trust this pane again" (top-frame IPC only). Lanes it delivered stay tainted. */
  clearPane(paneId: string): boolean {
    if (!this.panes[paneId]) return false
    delete this.panes[paneId]
    this.full = null
    this.save()
    return true
  }

  clearLane(laneId: string): boolean {
    if (!this.lanes[laneId]) return false
    delete this.lanes[laneId]
    this.save()
    return true
  }

  listPanes(): Array<TaintRecord & { pane: string }> {
    return Object.entries(this.panes).map(([pane, t]) => ({ ...t, pane }))
  }

}

/** Process-wide holder, so pty-manager's delivery path can note delegation without importing the link service. */
let current: LinkTaint | null = null
let spawner: ((paneId: string) => string | null | undefined) | undefined
let paneOf: ((sessionId: string) => string | null | undefined) | undefined
export function setLinkTaint(t: LinkTaint | null, deps: { spawnerOf?: (paneId: string) => string | null | undefined; paneOfSession?: (sessionId: string) => string | null | undefined } = {}): void {
  current = t
  spawner = deps.spawnerOf
  paneOf = deps.paneOfSession
}
export function linkTaint(): LinkTaint | null { return current }
export function linkSpawnerOf(): ((paneId: string) => string | null | undefined) | undefined { return spawner }

/**
 * pty-manager's queueInput calls this for every agent-to-agent delivery (the DELEGATION path): when the sending
 * pane is link-tainted, the target is tainted before its bytes are typed. Never throws; a no-op while nothing is
 * tainted, so it costs nothing on a machine without a link.
 */
export function noteLinkDelegation(fromSessionId: string | null | undefined, toSessionId: string): void {
  const t = current
  if (!t) return
  // The request this delivery runs in was traced at the effect boundary (process tree, token, env): the FINAL target
  // the route resolved is marked here, whatever addressing it used (security review: no second resolver). That mark
  // FAILS CLOSED: a target that cannot be named or a mark that cannot be saved throws, and nothing is typed.
  const traced = originContext.getStore()
  if (traced) {
    traced.marked = true
    const to = paneOf?.(toSessionId) ?? null
    if (!to) throw new Error('not delivered: Workspace could not tell which pane this message from linked work goes to')
    t.markPane(to, traced.rec)
  }
  if (!fromSessionId || !t.any()) return
  // A tainted sender whose target cannot be recorded throws too: nothing is typed (security review).
  t.noteDelivery(paneOf?.(fromSessionId), paneOf?.(toSessionId), spawner)
}

/** The traced origin of the request a delivery runs in (set by the effect boundary for queue-input). */
interface TracedOrigin { rec: Omit<TaintRecord, 'since'>; marked: boolean }
const originContext = new AsyncLocalStorage<TracedOrigin>()
/** Run `fn` (the route) inside the traced origin; `marked()` says whether any delivery in it reached the hook. */
export function runWithLinkOrigin<T>(origin: Omit<TaintRecord, 'since'>, fn: () => T): { result: T; marked: () => boolean } {
  const store: TracedOrigin = { rec: origin, marked: false }
  const result = originContext.run(store, fn)
  return { result, marked: () => store.marked }
}
