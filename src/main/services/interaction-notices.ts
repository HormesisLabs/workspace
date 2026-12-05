import { NO_REPLY_CAPTURED, NO_TURN_REPLY, UNROUTED_TURN } from './agent-auto-reply-state'
import type { InteractionStore } from './agent-interactions'

export interface InteractionNoticePort {
  /** False only when the durable pane is gone; an offline or sleeping pane still exists. */
  paneExists?(paneId: string): boolean
  sessionForPane(paneId: string): string | undefined
  /** Resolves only on delivery evidence, never merely on a parked decision. */
  deliver(sessionId: string, text: string): Promise<boolean>
  log(text: string): void
}

/** Durable outbox. In-flight items remain obligations across quit/crash. At-least-once notice delivery. */
export class InteractionNoticePump {
  private inFlight = new Set<string>()
  private timer?: ReturnType<typeof setInterval>
  private ticking = false
  private stopped = false
  private retirementCursor = ''
  constructor(private store: InteractionStore, private port: InteractionNoticePort) {}
  start() { this.stopped = false; void this.tick(); this.timer = setInterval(() => void this.tick(), 30_000); this.timer.unref() }
  stop() { this.stopped = true; if (this.timer) clearInterval(this.timer); this.timer = undefined }
  async tick(): Promise<void> {
    if (this.ticking || this.stopped) return
    this.ticking = true
    try {
      // Include already-delivered notices: their human obligation also ends when the sender is gone.
      const retirement = await this.store.notices({ after: this.retirementCursor, limit: 100 })
      for (const notice of retirement) {
        const pane = notice.item.source.paneId
        if (!pane || this.port.paneExists?.(pane) === false) await this.store.acknowledgeNotice(notice.interactionId, notice.revision)
      }
      this.retirementCursor = retirement.length === 100 ? retirement[retirement.length - 1].interactionId : ''
      const stats = await this.store.stats()
      if (stats.unresolvedNotices || stats.pending >= stats.cap * .8 || (stats.oldestPendingAt && Date.now() - stats.oldestPendingAt > 3600000)) {
        this.port.log(`[interactions] ${stats.path}: ${stats.pending} pending, oldest ${stats.oldestPendingAt ?? 'none'}, ${stats.unresolvedNotices} durable failure notices`)
      }
      // Due ordering rotates unavailable senders instead of letting them starve later obligations.
      for (const notice of await this.store.notices({ due: true, limit: 100 })) {
        if (this.stopped) break
        if (this.inFlight.has(notice.interactionId)) continue
        const pane = notice.item.source.paneId
        if (!pane || this.port.paneExists?.(pane) === false) {
          await this.store.acknowledgeNotice(notice.interactionId, notice.revision)
          continue
        }
        await this.store.noticeAttempt(notice.interactionId)
        const session = notice.item.source.paneId ? this.port.sessionForPane(notice.item.source.paneId) : undefined
        if (!session || this.inFlight.size >= 20) continue
        this.inFlight.add(notice.interactionId)
        const item = notice.item
        const outcome = notice.currentStatus === 'delivered' ? 'It has since been marked delivered; do not resend.' : 'Its text is preserved in interaction history. Check the latest outcome and resend only if still needed.'
        const text = item.error === UNROUTED_TURN ? `[workspace] ${item.target.title.split('\n')[0].slice(0, 60)} ${UNROUTED_TURN}.` : (item.error === NO_REPLY_CAPTURED || item.error === NO_TURN_REPLY)
          ? `[workspace] Message ${item.id} to ${item.target.title}: ${item.error}. Its text is preserved in interaction history.\n${item.text}`
          : `[workspace] Message ${item.id} to ${item.target.title} had a delivery failure: ${item.error ?? 'delivery failed'}. ${outcome}\n${item.text}`
        void this.port.deliver(session, text).then(async delivered => {
          if (delivered) await this.store.noticeDelivered(item.id, notice.revision)
        }).catch(e => this.port.log(`[interactions] notice ${item.id}: ${String(e)}`)).finally(() => this.inFlight.delete(item.id))
      }
    } catch (e) { this.port.log(`[interactions] notice retry: ${String(e)}`) }
    finally { this.ticking = false }
  }
}
