/**
 * C1 (357): the pass behind `never-briefed.ts`, run after each liveness sweep (`agent-liveness-wiring.ts`), so the
 * conversation-file fact is the sweep's own reading of the same minute. Per pane:
 *  1. prove it (pure `neverBriefedProof`; the ledger is read only for a pane every other fact already proves, and the
 *     PTY's facts are read again after that read);
 *  2. release it (`ptyManager.releaseUnbriefed`): no live slot until a brief, turn, key, message or relaunch, which
 *     pty-manager checks on every count. r2 (review r1): the release holds only while EACH sweep freshly and
 *     successfully reads no transcript for this run; a sweep that finds one, or cannot read, revokes it;
 *  3. tell its spawner ONE line, draft-safe. r2 (founder, card 802123df): an asleep or archived spawner is woken by
 *     that line (queueInput's own wake) and re-briefs or closes the pane; once delivered nothing is left to keep it up.
 *     Only a spawner that cannot be woken to act (closed, stopped at a limit or sign-in, never briefed, its agent gone:
 *     `spawnerReach`) leaves it to the human: one Needs-you row, beside Health's "its agent is up but has no
 *     conversation".
 *     r2: a line the spawner's inbox could never deliver (rejected or withdrawn) becomes the founder's row at the next
 *     sweep: the spawner is not woken again for this run (no wake every minute for a lead that cannot take it); a line
 *     still waiting or delivered is told nothing more.
 *     r2 (Fable, EVALUATION.md §3–4; PM 3 Dec): "told" is not "handled". After the line, each sweep follows the pane up
 *     (`followUp`): the founder's row, once and with no second wake, when the spawner's state shows it cannot act (its
 *     wake waits for a slot, a limit, a sign-in, a resume that never armed its hook, closed, exited) or, by age, when the
 *     line is still undelivered or the pane still unbriefed after delivery (`NEVER_BRIEFED_UNHEARD_MS`/`_ACT_MS`). Before
 *     telling, the ledger is read (`priorLine`): a line about this pane already sent (an earlier app run) is not sent
 *     again, so a restart never wakes the spawner again. The line names the pane's start, role and any failed message to
 *     it the ledger holds (`failedAttempt`).
 *     r3 (review r2): the line is written to the ledger BEFORE anything is sent (`LineNotRecorded`: nothing sent, nobody
 *     woken), under its own sender key per pane, so a restart finds it exactly however many messages followed. A row
 *     taken down because the proof lapsed comes back when the same run is proven again (`rowResolved`).
 * The row is taken down when the pane counts again or closes. Nothing here closes, sleeps or types into the pane.
 *
 * Ports are injected so the pass runs in tests without Electron, tab-store or the database.
 */
import { NEVER_BRIEFED_EVENT } from '../../shared/agent-notice-presentation'
import { getLogger } from './logger'
import {
  NEVER_BRIEFED_ACT_MS, NEVER_BRIEFED_UNHEARD_MS, neverBriefedNote, neverBriefedProof, neverBriefedRow, NeverBriefedTeller,
  type CannotTell, type NeverBriefedPane, type NeverBriefedPtyFacts, type RowWhy, type SpawnerReach,
} from './never-briefed'

const log = getLogger('never-briefed')

/** The founder's row's producer stamp (`sourceEvent`). */
export const NEVER_BRIEFED_SOURCE = NEVER_BRIEFED_EVENT
/** Who the spawner sees as the sender of its line (the hook envelope's "from"), naming the check so it can verify
 *  rather than trust it, as the judge's reply does (`judge-reply.ts` `judgeReplySource`). */
export const NEVER_BRIEFED_FROM = 'Hormesis Workspace never-briefed check (a pane you started never got its brief; verify with workspace.agents.list)'

export interface NeverBriefedLeaf {
  spawnedByPaneId?: string
  formerSessionIds?: string[]
  previousConversation?: unknown
  promotedFrom?: string
  signInFor?: string
  agentIdentity?: { role?: string }
}

/** The spawner as a port reads it now: how a line reaches it, and (once told) whether its state shows it cannot act. */
export interface NeverBriefedSpawner {
  sessionId: string; paneId: string; name: string; reach: SpawnerReach
  /** Its wake waits for a live slot (`budgetHold`). */
  slotQueued?: boolean
  /** Its resume never armed its wake hook, so a waiting line cannot reach it (`HOOK_REASON.resumeNoHook`). */
  resumeFailed?: boolean
}

/** What C1 reads of a liveness verdict (`LivenessVerdict`). */
export interface NeverBriefedVerdict {
  liveness: string
  cause: string | null
  observedAt?: number
  transcript?: 'absent' | 'present' | 'unread'
}

export interface NeverBriefedHostPorts {
  /** Live agent panes (tab-store `listActiveAgentPanes`). */
  panes(): ReadonlyArray<{ sessionId: string; paneId: string; tabId: string; kind: string; displayName: string; restoring?: true }>
  leaf(paneId: string): NeverBriefedLeaf | null
  /** The liveness sweep's verdict for this PTY, as just computed. */
  verdict(sessionId: string): NeverBriefedVerdict | undefined
  ptyFacts(sessionId: string, now: number): NeverBriefedPtyFacts | null
  /** Has the ledger a record addressed to this pane (by pane id or any PTY id it had) that may have reached it? null:
   *  unread. */
  addressed(paneId: string, sessionIds: readonly string[]): Promise<boolean | null>
  release(sessionId: string, run: number, now: number): boolean
  /** Take a release back (the pane counts again); a no-op when there is none. */
  revoke(sessionId: string, why: string): void
  /** Since when this PTY holds no slot as never briefed, or null. */
  unbriefedSince(sessionId: string, now: number): number | null
  /** The spawner's pane (live, asleep or archived: `sessionId` is the id queueInput wakes it by) and how a line can
   *  reach it (`spawnerReach`); null: closed. */
  spawner(paneId: string): NeverBriefedSpawner | null
  /** Record the line about `line.paneId` in the ledger, then hand it to the spawner's inbox (draft-safe). Resolves once
   *  the inbox took it; rejects when it could not; rejects with `LineNotRecorded`, before anything is sent or woken,
   *  when the record could not be written. `delivered` / `undelivered` are called when the inbox settles it. */
  tellSpawner(spawner: NeverBriefedSpawner, line: { paneId: string; text: string }, on: { delivered(at: number): void; undelivered(): void }): Promise<void>
  /** A line about this pane already sent to this spawner, from the ledger (its own sender key, exact): delivered,
   *  pending or uncertain, else one that failed (`failed`); false if none, null if the ledger could not be read. */
  priorLine(spawnerPaneId: string, paneId: string): Promise<{ at: number; deliveredAt?: number; failed?: true } | false | null>
  /** The newest failed message to the pane in the ledger, or null. */
  failedAttempt(paneId: string, sessionIds: readonly string[]): Promise<{ at: number; error?: string } | null>
  /** Raise the human's Needs-you row; true once it is up (a window showed it, or his attention policy placed it). */
  raiseRow(pane: NeverBriefedPane & { sessionId: string; run: number }, row: { title: string; detail: string }): boolean
  resolveRow(paneId: string, run: number): void
  now?(): number
}

/** What `tellThroughInbox` needs of `ptyManager.queueInput`: the draft inbox's handle. */
/** r3 (review r2 item 2): the line could not be written to the ledger, so it was not sent and nobody was woken. Without
 *  the record a restart could not know it was sent: no record, no wake. Tried again at the next sweep. */
export class LineNotRecorded extends Error {
  constructor(cause: unknown) { super(`the line could not be recorded (${cause}); not sent`) }
}

type QueueInput = (sessionId: string, text: string, meta: { source: string }) => { decided: Promise<unknown>; delivery: Promise<{ withdrawn?: boolean }> }

/** The spawner's line through queueInput, which wakes an asleep (`wakeSuspended`) or archived (`archivedWaker`) pane
 *  and types only when its composer is free. `decided` resolves before dispatch (review r1), so a delivery that later
 *  fails or is withdrawn calls `undelivered`, and one that lands calls `delivered`. Rejects when the pane cannot take it
 *  at all. */
export async function tellThroughInbox(queue: QueueInput, sessionId: string, text: string, on: { delivered(at: number): void; undelivered(): void }, now: () => number = Date.now): Promise<void> {
  const handle = queue(sessionId, text, { source: NEVER_BRIEFED_FROM })
  void handle.delivery.then((r) => { if (r.withdrawn) on.undelivered(); else on.delivered(now()) }, () => on.undelivered())
  await handle.decided
}

/** A successful reading of no transcript, by this sweep (`sweptAt`, when the sweep says which it is) and after `run`. */
export function freshlyNoTranscript(v: NeverBriefedVerdict | undefined, run: number, sweptAt?: number): boolean {
  if (v?.liveness !== 'stuck' || v.cause !== 'no-session' || v.transcript !== 'absent' || v.observedAt === undefined) return false
  return v.observedAt >= run && (sweptAt === undefined || v.observedAt === sweptAt)
}

export class NeverBriefedHost {
  private teller = new NeverBriefedTeller()
  /** Panes whose Needs-you row is up, by pane id → run. */
  private rows = new Map<string, number>()
  private telling = new Set<string>()
  /** Panes whose line the spawner's inbox settled as never delivered, by pane id → its run and when it was told: the
   *  row instead, this run. */
  private unreached = new Map<string, { run: number; at: number }>()
  private passing = false

  constructor(private ports: NeverBriefedHostPorts) {}

  /** `sweptAt`: the liveness pass's time, which every verdict it wrote carries; a verdict from an earlier pass (its
   *  probe failed this time) is then not fresh. */
  async pass(sweptAt?: number): Promise<void> {
    if (this.passing) return
    this.passing = true
    try { await this.run(sweptAt) } finally { this.passing = false }
  }

  private async run(sweptAt?: number): Promise<void> {
    const now = this.ports.now?.() ?? Date.now()
    const released = new Map<string, number>()
    const panes = this.ports.panes()
    for (const pane of panes) {
      if (pane.kind !== 'claude' || pane.restoring) continue
      const v = this.ports.verdict(pane.sessionId)
      // Cheapest first: only a pane this sweep just read with no transcript is read further. Anything else holds no
      // release (a transcript found, or the reading failed or is old).
      if (!freshlyNoTranscript(v, -Infinity, sweptAt)) { this.ports.revoke(pane.sessionId, `the liveness sweep read ${v?.transcript ?? 'no verdict'}`); continue }
      let facts = this.ports.ptyFacts(pane.sessionId, now)
      if (!facts) continue
      if (!freshlyNoTranscript(v, facts.run, sweptAt)) { this.ports.revoke(pane.sessionId, 'no fresh reading for this run'); continue }
      if (this.ports.unbriefedSince(pane.sessionId, now) === null) {
        if (!(await this.prove(pane, facts, now, sweptAt))) { this.ports.revoke(pane.sessionId, 'no longer proven'); continue }
        facts = this.ports.ptyFacts(pane.sessionId, now)
        if (!facts || !this.ports.release(pane.sessionId, facts.run, now)) continue
        log.info(`[never-briefed] ${pane.paneId} "${pane.displayName}": no brief, turn, key or conversation ${Math.round((now - facts.run) / 60_000)} min after start; holds no live slot`)
      }
      released.set(pane.paneId, facts.run)
      if (this.telling.has(pane.paneId)) continue
      if (this.teller.due(pane.paneId, facts.run)) await this.tell(pane, facts.run, now)
      else this.followUp(pane, facts.run, now)
    }
    const alive = new Set(panes.map((p) => p.paneId))
    this.teller.retain(alive)
    for (const paneId of [...this.unreached.keys()]) if (!alive.has(paneId)) this.unreached.delete(paneId)
    for (const [paneId, run] of [...this.rows]) {
      if (released.get(paneId) === run) continue
      this.rows.delete(paneId)
      // r3 (review r2 item 1): the row came down because the proof lapsed (a brief, a key, an unreadable sweep). If the
      // same run is proven again, its row comes back: never a second line or wake, only the row.
      this.teller.rowResolved(paneId, run)
      try { this.ports.resolveRow(paneId, run) } catch (err) { log.warn(`[never-briefed] could not take down the row of ${paneId}: ${err}`) }
    }
  }

  /** Every fact, the ledger last (it is the only read that costs anything); then the PTY's own facts again. */
  private async prove(pane: { sessionId: string; paneId: string }, facts: NeverBriefedPtyFacts, now: number, sweptAt?: number): Promise<boolean> {
    const leaf = this.ports.leaf(pane.paneId)
    if (!leaf) return false
    const base = {
      ...facts,
      spawnedBy: leaf.spawnedByPaneId,
      earlierLife: !!leaf.formerSessionIds?.length || leaf.previousConversation !== undefined || leaf.promotedFrom !== undefined || leaf.signInFor !== undefined,
      noSession: freshlyNoTranscript(this.ports.verdict(pane.sessionId), facts.run, sweptAt),
    }
    if (!neverBriefedProof({ ...base, addressed: false }, now)) return false
    let addressed: boolean | null
    try { addressed = await this.ports.addressed(pane.paneId, [pane.sessionId, ...(leaf.formerSessionIds ?? [])]) } catch { addressed = null }
    const again = this.ports.ptyFacts(pane.sessionId, now)
    return !!again && !!neverBriefedProof({ ...base, ...again, addressed }, now)
  }

  private about(pane: { paneId: string; tabId: string; displayName: string }, run: number, now: number): NeverBriefedPane {
    return { paneId: pane.paneId, tabId: pane.tabId, name: pane.displayName, upMs: now - run, startedAt: run, role: this.ports.leaf(pane.paneId)?.agentIdentity?.role }
  }

  private async tell(pane: { sessionId: string; paneId: string; tabId: string; displayName: string }, run: number, now: number): Promise<void> {
    const leaf = this.ports.leaf(pane.paneId)
    const spawnerId = leaf?.spawnedByPaneId
    if (!spawnerId) return
    const about = this.about(pane, run, now)
    const spawner = this.ports.spawner(spawnerId)
    this.telling.add(pane.paneId)
    try {
      let unreached = this.unreached.get(pane.paneId)
      const prior = spawner?.reach === 'wake' && spawner.paneId !== pane.paneId && unreached?.run !== run
        ? await this.ports.priorLine(spawner.paneId, pane.paneId) : undefined
      // r2 (Fable §3.2): told before (an earlier app run, or an earlier run of this pane) → not again: a restart never
      // wakes the spawner a second time. The ledger unread proves nothing: nobody is woken, asked again next sweep.
      if (prior === null) return
      if (prior && !prior.failed) {
        this.teller.noteTold(pane.paneId, run, { at: prior.at, spawnerPaneId: spawner!.paneId, ...(prior.deliveredAt !== undefined ? { deliveredAt: prior.deliveredAt } : {}) })
        log.info(`[never-briefed] ${pane.paneId}: its spawner ${spawner!.paneId} was told at ${new Date(prior.at).toISOString()} (ledger); not again`)
        return
      }
      // The earlier line never arrived: the founder's row, not a second wake.
      if (prior && prior.failed) this.unreached.set(pane.paneId, (unreached = { run, at: prior.at }))
      if (spawner && prior === false) {
        let failed: { at: number; error?: string } | null = null
        try { failed = await this.ports.failedAttempt(pane.paneId, [pane.sessionId, ...(leaf.formerSessionIds ?? [])]) } catch { failed = null }
        let undelivered = false
        let deliveredAt: number | undefined
        try {
          await this.ports.tellSpawner(spawner, { paneId: pane.paneId, text: neverBriefedNote({ ...about, ...(failed ? { failed } : {}) }) }, {
            delivered: (at) => { deliveredAt ??= at; this.teller.delivered(pane.paneId, run, at) },
            undelivered: () => {
              undelivered = true
              this.unreached.set(pane.paneId, { run, at: now })
              this.teller.forget(pane.paneId, run)
              log.warn(`[never-briefed] ${pane.paneId}: the line to its spawner ${spawner.paneId} was never delivered; the founder's row at the next sweep`)
            },
          })
        } catch (err) {
          if (err instanceof LineNotRecorded) {
            log.warn(`[never-briefed] ${pane.paneId}: ${err.message}; nobody was woken, tried again next sweep`)
            return
          }
          // r2 (Fable): its pane could not take the line at all (the wake threw): not retried by waking it again.
          this.unreached.set(pane.paneId, { run, at: now })
          log.warn(`[never-briefed] ${pane.paneId}: its spawner ${spawner.paneId} could not take the line (${err}); the founder's row at the next sweep`)
          return
        }
        if (undelivered) return
        this.teller.noteTold(pane.paneId, run, { at: now, spawnerPaneId: spawner.paneId, ...(deliveredAt !== undefined ? { deliveredAt } : {}) })
        log.info(`[never-briefed] ${pane.paneId}: told its spawner ${spawner.paneId}`)
        return
      }
      const who = spawner?.name ?? `pane ${spawnerId.slice(0, 8)}`
      const why: CannotTell = !spawner ? 'closed' : unreached?.run === run ? 'unreached' : spawner.reach === 'wake' ? 'unbriefed' : spawner.reach
      const at = why === 'unreached' ? { told: unreached!.at } : {}
      if (!this.ports.raiseRow({ ...about, sessionId: pane.sessionId, run }, neverBriefedRow(about, who, why, at))) return
      this.rows.set(pane.paneId, run)
      this.teller.noteTold(pane.paneId, run, { at: now, row: true })
      log.info(`[never-briefed] ${pane.paneId}: its spawner ${spawnerId} cannot be woken to hear it (${why}); Needs-you row raised`)
    } catch (err) {
      log.warn(`[never-briefed] telling about ${pane.paneId} failed: ${err}; tried again next sweep`)
    } finally {
      this.telling.delete(pane.paneId)
    }
  }

  /** r2 (Fable §3.1, PM): after the line, the founder's row once if the spawner's state shows it cannot act, or by age.
   *  Never a second line, never a second wake. */
  private followUp(pane: { sessionId: string; paneId: string; tabId: string; displayName: string }, run: number, now: number): void {
    const rec = this.teller.get(pane.paneId)
    if (!rec || rec.run !== run || rec.row || !rec.spawnerPaneId || this.rows.has(pane.paneId)) return
    const s = this.ports.spawner(rec.spawnerPaneId)
    let why: RowWhy | null = null
    if (!s) why = 'closed'
    else if (s.reach !== 'wake') why = s.reach
    else if (rec.deliveredAt === undefined) why = s.slotQueued ? 'slot' : s.resumeFailed ? 'resume' : now - rec.at >= NEVER_BRIEFED_UNHEARD_MS ? 'unheard' : null
    else if (now - rec.deliveredAt >= NEVER_BRIEFED_ACT_MS) why = 'not-acted'
    if (!why) return
    const about = this.about(pane, run, now)
    const row = neverBriefedRow(about, s?.name ?? `pane ${rec.spawnerPaneId.slice(0, 8)}`, why, { told: rec.at, ...(rec.deliveredAt !== undefined ? { delivered: rec.deliveredAt } : {}) })
    if (!this.ports.raiseRow({ ...about, sessionId: pane.sessionId, run }, row)) return
    this.rows.set(pane.paneId, run)
    this.teller.rowRaised(pane.paneId, run)
    log.info(`[never-briefed] ${pane.paneId}: its spawner ${rec.spawnerPaneId} was told but has not handled it (${why}); Needs-you row raised`)
  }
}
