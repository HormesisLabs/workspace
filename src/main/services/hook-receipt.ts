/**
 * 327: a message handed to a Claude PostToolUse/Stop hook counts as delivered only on a RECEIPT, like a wake (277).
 *
 * The audit (325 messaging P1 1): the inbox resolved a hook handover as delivered the moment the hook's HTTP request
 * reached Workspace, before the reply was written. Claude killing the hook (its timeout, the human's Esc), or the
 * connection breaking, lost the message while its sender was told it was delivered. Now each handover waits for:
 *  - the transcript entry the model got: `attachment` { type: 'hook_additional_context', content } holding the
 *    envelope's token (isModelFacingReceipt; measured on 2.1.285–2.1.287) → delivered;
 *  - the reply never reaching Claude (the response closed unfinished) → not delivered, at once;
 *  - neither within HOOK_RECEIPT.receiptMs → not delivered.
 * Not delivered sends the messages back to the head of the inbox for the agent's next hook (DraftInbox.settleHook).
 * With no transcript to read, the reply having been fully written to the hook is the best evidence there is: it counts.
 *
 * Pure state over injected effects (timers, the transcript probe, the settle), so it is tested without a terminal.
 */

export const HOOK_RECEIPT = {
  /** A handover with no receipt within this window goes back to the inbox. The entry is written as the hook ends. */
  receiptMs: 30_000,
  receiptCheckMs: 1_000,
  finalProbeMs: 2_000,
}

export interface HookReceiptDeps {
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(t: unknown): void
  /** The transcript's size now (0 when unreadable): the receipt is looked for from there on. */
  mark(path: string): number
  /** Does the transcript show this token in a model-facing entry from byte `from` on? */
  receipt(path: string, token: string, from: number): boolean | Promise<boolean>
  /** The handover's verdict (DraftInbox.settleHook). */
  settle(paneId: string, handoverId: string, delivered: boolean): void
  log?(msg: string): void
}

interface Pending {
  paneId: string
  handoverId: string
  token: string
  path?: string
  from: number
  check: unknown
  deadline: unknown
  finalizing?: boolean
  reading?: Promise<boolean>
}

export class HookReceipts {
  private pending = new Map<string, Pending>()

  constructor(private readonly deps: HookReceiptDeps) {}

  /** A handover went into a hook's reply; `token` is its envelope's boundary, which the receipt holds. */
  begin(paneId: string, handoverId: string, token: string, transcriptPath: string | undefined): void {
    let from = 0
    try { from = transcriptPath ? this.deps.mark(transcriptPath) : 0 } catch { from = 0 }
    const p: Pending = { paneId, handoverId, token, path: transcriptPath, from, check: null, deadline: null }
    this.pending.set(handoverId, p)
    // Without a transcript the reply's fate (sent) decides; with one, the receipt. Either way the deadline bounds it.
    const check = async (): Promise<void> => {
      if (this.pending.get(handoverId) !== p) return
      const seen = await this.probe(p)
      if (this.pending.get(handoverId) !== p) return
      if (seen) return this.finish(handoverId, true)
      if (p.finalizing) return
      p.check = this.deps.setTimer(() => { void check() }, HOOK_RECEIPT.receiptCheckMs)
    }
    if (transcriptPath) p.check = this.deps.setTimer(() => { void check() }, HOOK_RECEIPT.receiptCheckMs)
    p.deadline = this.deps.setTimer(() => {
      if (this.pending.get(handoverId) !== p) return
      p.finalizing = true
      this.deps.clearTimer(p.check)
      // Join a poll already reading, or start the final read. Keep its result
      // eligible until the bounded grace expires; a stalled disk cannot hold forever.
      p.deadline = this.deps.setTimer(() => {
        if (this.pending.get(handoverId) === p) this.finish(handoverId, false)
      }, HOOK_RECEIPT.finalProbeMs)
      void this.probe(p).then(seen => {
        if (this.pending.get(handoverId) !== p) return
        if (!seen) this.deps.log?.(`[hook] ${paneId}: no receipt after final probe; its messages go again at the next hook`)
        this.finish(handoverId, seen)
      })
    }, HOOK_RECEIPT.receiptMs)
  }

  /** The hook's reply is done: `written` true when it was fully written to the hook, false when the connection closed
   *  first (the hook never got it). Without a transcript this is the verdict. */
  sent(handoverId: string, written: boolean): void {
    const p = this.pending.get(handoverId)
    if (!p) return
    if (!written) {
      this.deps.log?.(`[hook] ${p.paneId}: a hook's reply did not reach it; its messages go again at the next hook`)
      return this.finish(handoverId, false)
    }
    if (!p.path) return this.finish(handoverId, true)
    void this.probe(p).then(seen => {
      if (this.pending.get(handoverId) === p && seen) this.finish(handoverId, true)
    })
  }

  private probe(p: Pending): Promise<boolean> {
    if (p.reading) return p.reading
    try {
      p.reading = Promise.resolve(p.path ? this.deps.receipt(p.path, p.token, p.from) : false).catch(() => false)
    } catch { p.reading = Promise.resolve(false) }
    const read = p.reading
    void read.then(() => { if (p.reading === read) p.reading = undefined })
    return read
  }

  /** The pane is gone: forget its handovers (the inbox drops their messages). */
  drop(paneId: string): void {
    for (const [id, p] of this.pending) {
      if (p.paneId !== paneId) continue
      this.deps.clearTimer(p.check)
      this.deps.clearTimer(p.deadline)
      this.pending.delete(id)
    }
  }

  private finish(handoverId: string, delivered: boolean): void {
    const p = this.pending.get(handoverId)
    if (!p) return
    this.pending.delete(handoverId)
    this.deps.clearTimer(p.check)
    this.deps.clearTimer(p.deadline)
    this.deps.settle(p.paneId, handoverId, delivered)
  }
}
