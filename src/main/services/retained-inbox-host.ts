/**
 * 532 item 4 (ToneHill lead f7f26988, 28–29 Oct): 7 messages parked at a resumed Claude whose wake hook never started
 * were failed at the 326 install's quit ("the app quit before this message could be delivered"), and the pane came back
 * under a new session id with an empty inbox. A parked message with a receipt now survives the quit: DraftInbox keeps it
 * by pane (retained-inbox-state.ts), and this delivers it to that pane's CURRENT session after the restart, through the
 * same inbox (a resumed Claude takes it at its SessionStart poll, never typed), and settles the original receipt. One
 * that cannot be delivered (its pane is gone, or never comes back within RETAINED_RECOVERY_MAX_MS) fails with a reason
 * that says so; `finish(…, 'failed')` files the durable notice its sender is told through: never silence.
 */
import { interactions } from './agent-interactions'
import { autoReplies } from './agent-auto-reply'
import { transcriptTargetForPane, watchAgentTranscript } from './agent-receipt'
import { ptyManager, sanitizePasteBody } from './pty-manager'
import { queueInputOutcome, watchForLateReceipt } from './queue-input-confirm'
import { tabStore } from './tab-store'
import { getLogger } from './logger'
import type { AgentInteraction } from '../../shared/agent-interactions'
import type { SavedRetained } from './retained-inbox-state'

/** How long after this run started a kept message waits for a pane that cannot start (its wake refused, a spawn error on
 *  it) before it is dropped (with a notice). 669: a pane that is only asleep or still in the startup queue is never
 *  dropped on time: the message wakes it, as any message does, and the startup queue starts the rest. */
export const RETAINED_RECOVERY_MAX_MS = 30 * 60_000

export interface RetainedHostPorts {
  list(after: number): Promise<SavedRetained[]>
  remove(id: string): Promise<void>
  interaction(id: string): Promise<AgentInteraction | undefined>
  /** Settle the original receipt as failed; the store files the sender's durable notice. */
  drop(interactionId: string, reason: string): Promise<void>
  /** The pane's current PTY session, if the pane exists; `gone` when the pane itself is closed; `cannotStart` when it has
   *  no session and cannot get one by itself (a spawn error on the pane: a missing drive, a refused account). */
  paneSession(paneId: string | undefined, sessionId: string): { sessionId?: string; gone: boolean; cannotStart?: string }
  /** 669: wake a pane that has no session (asleep since the restart, or archived), as a message to it does
   *  (`tabStore.wakeArchivedSession`): its new live session id, or null when it has none yet (still in the startup queue);
   *  throws when the wake is refused. Without it, a pane with no session is only waited for, up to the bound. */
  wake?(paneId: string | undefined, sessionId: string): string | null
  /** Queue it at that session (DraftInbox, through pty-manager.queueInput), now: throws if the session cannot take it.
   *  `settled` resolves once its delivery has settled the receipt (it may wait hours behind a draft or a hook);
   *  `retained` = Workspace quit before it went; 669 r2 `kept` = it did not reach a turn (typed with the Enter withheld):
   *  the receipt stays pending and the row stays, for the next start (never sent twice in one run). */
  deliver(row: SavedRetained, sessionId: string, original: AgentInteraction): { settled: Promise<'settled' | 'retained' | 'kept'> }
  /** 669 r2: did an earlier run's hand-over (`item.handedAt`) reach the pane's conversation? `unknown`: nothing to tell it
   *  by (a hook hand-over, a Codex pane, no conversation to read). Without the port a handed row is treated as unknown. */
  reconcile?(row: SavedRetained): Promise<'delivered' | 'not-delivered' | 'unknown'>
  /** 669 r2: the receipt of a brief its conversation shows arrived (reconciled at start). */
  delivered?(interactionId: string): Promise<void>
  now(): number
}

/** One pass over the kept messages. A row stays until its delivery settles; at most one delivery per row per run. */
export class RetainedInbox {
  private readonly started: number
  private readonly inFlight = new Set<string>()
  /** 669: rows whose pane this run woke (or found still in the startup queue): one wake per message per run. A wake that
   *  was refused is not counted (r2: tried again on the next pass, so it goes once capacity returns). */
  private readonly wakeTried = new Set<string>()
  /** 669 r2: rows whose delivery this run ended without a turn (`kept`): left for the next start, never sent twice here. */
  private readonly keptThisRun = new Set<string>()
  private running: Promise<void> | null = null
  constructor(private readonly ports: RetainedHostPorts) { this.started = ports.now() }

  recover(): Promise<void> {
    this.running ??= this.pass().finally(() => { this.running = null })
    return this.running
  }

  private async pass(): Promise<void> {
    let after = 0
    for (;;) {
      const page = await this.ports.list(after)
      for (const row of page) await this.one(row).catch(error => getLogger('retained-inbox').warn(`kept message ${row.item.id}: ${error}`))
      if (page.length < 200) return
      after = page[page.length - 1].seq
    }
  }

  /**
   * One kept row (669 r2: its delivery state, explicitly):
   *   kept     never handed over (no `handedAt`)          → wake the pane if needed and send it
   *   handed   a run pasted it with its Enter, or gave it  → read the conversation since then FIRST:
   *            to a hook, and never recorded the receipt      arrived → settle the receipt delivered; never arrived →
   *                                                           send it again; cannot tell → fail it with that reason
   *   ended    its receipt settled (delivered, failed, withdrawn) → the row goes
   * A delivery that ends without a turn (Enter withheld) goes back to `kept`, for the next start only.
   */
  private async one(row: SavedRetained): Promise<void> {
    if (this.inFlight.has(row.item.id) || this.keptThisRun.has(row.item.id)) return
    const original = await this.ports.interaction(row.item.interactionId)
    // Settled meanwhile (withdrawn by its sender, delivered, failed): nothing left to deliver.
    if (!original || original.status !== 'pending') { await this.ports.remove(row.item.id); return }
    const pane = this.ports.paneSession(row.paneId, row.sessionId)
    const late = this.ports.now() - this.started >= RETAINED_RECOVERY_MAX_MS
    let sessionId = pane.sessionId
    if (!pane.gone && row.item.handedAt !== undefined) {
      const verdict = row.item.handedVia === 'hook' || !this.ports.reconcile ? 'unknown' : await this.ports.reconcile(row)
      if (verdict === 'delivered') {
        await this.ports.delivered?.(original.id)
        await this.ports.remove(row.item.id)
        return
      }
      if (verdict === 'unknown') {
        await this.ports.drop(original.id, `failed: Workspace restarted after it handed this over${row.item.handedVia === 'hook' ? ' to the agent\'s hook' : ''}, and it cannot tell whether it arrived; check the pane before resending`)
        await this.ports.remove(row.item.id)
        return
      }
      // not-delivered: it never reached a turn; it is sent again below, under a fresh mark.
    }
    // 669: a pane restored asleep (or archived) has no PTY until a reveal or a message wakes it, and this IS its message:
    // waiting for it to come back by itself dropped 12 on the founder's app at the bound (20 Nov). One wake per row per
    // run, in the background like any message's (the live-agent budget may hold it: the message then waits for the slot).
    if (!pane.gone && !sessionId && this.ports.wake && !this.wakeTried.has(row.item.id)) {
      try {
        sessionId = this.ports.wake(row.paneId, row.sessionId) ?? undefined
        this.wakeTried.add(row.item.id)
      } catch (error) { getLogger('retained-inbox').warn(`kept message ${row.item.id}: its pane could not be woken (tried again on the next pass): ${error instanceof Error ? error.message : String(error)}`) }
    }
    // Only a pane that is gone, or one that cannot start (or, with no way to wake it, never came back), drops on time.
    const mayDrop = !this.ports.wake || pane.cannotStart !== undefined
    if (pane.gone || (!sessionId && late && mayDrop)) {
      await this.ports.drop(original.id, pane.gone
        ? 'dropped: Workspace restarted while it waited, and its pane is gone'
        : `dropped: Workspace restarted while it waited, and its pane did not come back within ${RETAINED_RECOVERY_MAX_MS / 60_000} min${pane.cannotStart ? ` (${pane.cannotStart})` : ''}`)
      await this.ports.remove(row.item.id)
      return
    }
    if (!sessionId) return // asleep and not yet woken, or still in the startup queue: the next pass
    let settled: Promise<'settled' | 'retained' | 'kept'>
    try { settled = this.ports.deliver(row, sessionId, original).settled }
    catch (error) {
      if (late) { await this.ports.drop(original.id, `dropped: Workspace restarted while it waited, and its pane could not take it (${error instanceof Error ? error.message : String(error)})`); await this.ports.remove(row.item.id) }
      return
    }
    // Queued: the pass moves on. `retained` again means Workspace quit again before it went (the quit kept it under the
    // same id, for the next start); anything else settled the receipt, and the row goes.
    const id = row.item.id
    this.inFlight.add(id)
    void settled.then(outcome => { if (outcome === 'kept') this.keptThisRun.add(id); return outcome === 'settled' ? this.ports.remove(id) : undefined })
      .catch(error => getLogger('retained-inbox').warn(`kept message ${id}: ${error}`))
      .finally(() => this.inFlight.delete(id))
  }
}

let host: RetainedInbox | null = null

/** Production ports: the interaction store, the tab store and pty-manager's queueInput, as recoverCodexInbox uses them. */
export function startRetainedInbox(): RetainedInbox {
  ptyManager.setInboxRetention(async (sessionId, item) => {
    const paneId = tabStore.findPaneBySessionId(sessionId)?.leaf.id
    await interactions().retainParked(paneId, sessionId, item)
    return true
  })
  // 669 r2: the durable mark of a hand-over, written BEFORE the paste or the hook hand-over (so a restart at any later
  // point reconciles instead of sending blind), and cleared when the delivery ended without a turn. Same id: one row.
  const mark = async (row: SavedRetained, via: 'typed' | 'hook' | null): Promise<void> => {
    const { handedAt: _at, handedVia: _via, ...item } = row.item
    await interactions().retainParked(row.paneId, row.sessionId, via ? { ...item, handedAt: Date.now(), handedVia: via } : item)
  }
  host ??= new RetainedInbox({
    list: after => interactions().retainedParked(after),
    remove: id => interactions().removeRetained(id),
    interaction: id => interactions().get(id),
    // 326.1 union (524 × 532): `finish` now answers whether it recorded (false for a withdrawn receipt, 524 RC327 R1);
    // a drop has nothing to do with that answer: the retained row goes either way.
    drop: async (id, reason) => { await interactions().finish(id, 'failed', reason) },
    paneSession: (paneId, sessionId) => {
      const pane = paneId ? tabStore.findPaneById(paneId) : tabStore.findPaneBySessionId(sessionId)
      if (!pane) return { gone: true }
      const current = pane.leaf.sessionId
      if (current && ptyManager.getSession(current)) return { gone: false, sessionId: current }
      // 669: a spawn error on the pane (a drive not connected, a refused account) means it cannot start by itself.
      const cannotStart = pane.leaf.spawnError ?? (pane.leaf.spawnFailed ? 'its start failed' : undefined)
      return { gone: false, ...(cannotStart ? { cannotStart } : {}) }
    },
    // 669: the wake a message to the pane gets (`queueInput` → archivedWaker → `wakeArchivedSession`): an asleep pane opens
    // its PTY and fires its resume in the background (never held by the memory gate), an archived one unarchives. A pane
    // still in the startup queue has no live id yet (null); a refused wake throws.
    wake: (paneId, sessionId) => {
      const woke = tabStore.wakeArchivedSession(paneId ?? sessionId)
      return woke && ptyManager.getSession(woke) ? woke : null
    },
    // 669 r2: an earlier run handed it over and never recorded the receipt: its conversation since then decides.
    reconcile: async (row) => {
      const pane = row.paneId ? tabStore.listActiveAgentPanes().find(p => p.paneId === row.paneId) : undefined
      const target = transcriptTargetForPane(pane, pane ? ptyManager.getAssignedClaudeSessionId(pane.sessionId) : undefined)
      if (!target || 'codexSessionId' in target) return 'unknown'
      const sent = sanitizePasteBody(row.item.text.replace(/[\r\n]+$/, ''))
      try {
        const c = await (await watchAgentTranscript(target, { since: row.item.handedAt })).confirm(sent, { timeoutMs: 1_500 })
        // A fragment of it is a turn too (mismatch): sending again would make a second one.
        return c.status === 'confirmed' || c.status === 'mismatch' ? 'delivered' : 'not-delivered'
      } catch { return 'unknown' }
    },
    delivered: async (id) => { await interactions().finish(id, 'delivered', undefined, 'transcript') },
    deliver: (row, sessionId, original) => {
      const pane = tabStore.listActiveAgentPanes().find(p => p.sessionId === sessionId)
      const target = transcriptTargetForPane(pane, ptyManager.getAssignedClaudeSessionId(sessionId))
      let watch: Awaited<ReturnType<typeof watchAgentTranscript>> | null = null
      // R1 (Kip's review, X1): queued under its KEPT id, so another quit keeps this same row (one per message), never a
      // second copy beside it. The row stays until the delivery settles: it is the only durable copy until then.
      const handle = ptyManager.queueInput(sessionId, row.item.text, {
          itemId: row.item.id, interactionId: original.id, source: row.item.source, sender: row.item.sender, replaceKey: row.item.replaceKey,
          onHandover: () => {
            void mark(row, 'hook').catch(error => getLogger('retained-inbox').warn(`kept message ${row.item.id}: hand-over not marked: ${error}`))
            void autoReplies()?.handed(original, Date.now())
          },
          beforeDeliver: async () => {
            await mark(row, 'typed')
            watch = target ? await watchAgentTranscript(target).catch(() => null) : null
            await autoReplies()?.handed(original, Date.now())
          },
          onUndeliverable: async reason => { await interactions().finish(original.id, 'failed', `${reason} — not delivered`) },
      })
      // A Codex pane journals its briefs itself (codex_brief_inbox, same id). The transfer is ONE transaction: the Codex
      // journal's save deletes this row (`saveCodexBrief`), so no separate delete can fail between the two (Kip's X6). If a
      // restart still finds both, the inbox keeps one copy (`ownedElsewhere`) and this row goes when that is seen.
      return { settled: new Promise<'settled' | 'retained' | 'kept'>(resolve => { handle.delivery.then(async result => {
        if (result.retained) return resolve('retained')
        if (result.ownedElsewhere) return resolve('settled') // its other journal's copy owns it and settles its receipt
        const sent = sanitizePasteBody(row.item.text.replace(/[\r\n]+$/, ''))
        const w = watch as Awaited<ReturnType<typeof watchAgentTranscript>> | null
        const confirmation = result.submitted && w ? await w.confirm(sent) : null
        const outcome = queueInputOutcome(original.id, result, confirmation)
        // 669 r2: it did not reach a turn (typed with its Enter withheld, or not typed at all): the receipt stays pending and
        // the row stays, for the next start (never sent twice in this run). Before r2 the row went anyway and the brief was
        // lost at the next restart. Typed: its mark stays, because the human may still send it from the composer; the next
        // start reads the conversation (sent → settled, not → sent once). Not typed: nothing reached the pane, mark cleared.
        if (outcome.interaction === 'pending' && !result.submitted && result.method !== 'hook') {
          if (!result.typed) await mark(row, null).catch(error => getLogger('retained-inbox').warn(`kept message ${row.item.id}: mark not cleared: ${error}`))
          return resolve('kept')
        }
        if (outcome.interaction === 'withdrawn') await interactions().withdraw(original.id, (outcome.body.withdrawnBy ?? 'workspace') as 'sender' | 'human' | 'workspace')
        else if (outcome.interaction !== 'pending') await interactions().finish(original.id, outcome.interaction, outcome.error, outcome.body.confirmation as AgentInteraction['confirmation'])
        if (result.submitted || result.method === 'hook') await autoReplies()?.replied(original.source, original.target)
        resolve('settled')
        if (confirmation?.status === 'unconfirmed' && w && await watchForLateReceipt(w, sent)) await interactions().upgradeConfirmation(original.id, 'transcript')
      }, async (error: unknown) => {
        // Never silence: a rejection the inbox did not settle through onUndeliverable (a delivery that threw) fails the
        // receipt here, which files its sender's notice.
        const now = await interactions().get(original.id)
        if (now?.status === 'pending') await interactions().finish(original.id, 'failed', `${error instanceof Error ? error.message : String(error)} — not delivered`)
        resolve('settled')
      }).catch(error => { getLogger('retained-inbox').warn(String(error)); resolve('settled') }) }) }
    },
    now: () => Date.now(),
  })
  void host.recover()
  return host
}

export function recoverRetainedInbox(): Promise<void> { return host?.recover() ?? Promise.resolve() }
