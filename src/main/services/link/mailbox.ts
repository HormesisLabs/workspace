import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { isFinalReceipt, type LinkReceiptState } from '../../../shared/link'
import { writeFileAtomic } from './atomic-file'

/**
 * The durable outbox and inbox of every link (529, plan §5 "Offline and reconnect"; brief §1 item 6).
 *
 * OUTBOX (sender): a message is `queued` until the peer says it holds it durably (`sent`), then takes the peer's
 * outcome: `typed`, `parked` (then `typed` or `expired`), `stale-target`, `refused`, `expired`, or `unknown`. A
 * `queued` item is (re)sent on every connect: the peer keys its inbox by opId, so a resend after a lost ack is
 * answered with the stored state and never typed twice. A `sent` item is only ever QUERIED (`rcpt-q`), never resent.
 *
 * INBOX (receiver): an item is saved (`received`) BEFORE the `sent` receipt goes out, and `typing` is saved BEFORE
 * any byte is typed. After a restart, `typing` and `parked` become `unknown` (the bytes may or may not have landed,
 * and a parked draft-inbox item does not survive a restart): they are NEVER retyped. `received` was never attempted
 * and is delivered then.
 *
 * Both boxes expire at 24 h and are bounded (MAX_ITEMS per box per link). A record goes only once it is final AND a
 * full retention period past its own expiry, so a resend inside its retry lifetime is always a duplicate; a full box
 * refuses new items by name and never evicts a record to make room (review r1).
 */

export const MESSAGE_TTL_MS = 24 * 60 * 60_000
export const RETENTION_MS = 24 * 60 * 60_000
export const MAX_ITEMS = 1000

export interface MailFrom { pane?: string; name: string }
export interface MailTo { pane: string; gen: string }

export interface OutItem {
  op: string
  linkId: string
  to: MailTo
  from: MailFrom
  /** Kept until the peer holds it (`sent`), then dropped: only its length stays. */
  text?: string
  length: number
  replyTo?: string
  createdAt: number
  exp: number
  state: LinkReceiptState
  reason?: string
  updatedAt: number
}

export type InState = 'received' | 'typing' | 'parked' | 'typed' | 'stale-target' | 'expired' | 'refused' | 'unknown'

export interface InItem {
  op: string
  linkId: string
  to: MailTo
  from: MailFrom
  /** Kept until the item is final. */
  text?: string
  replyTo?: string
  receivedAt: number
  exp: number
  state: InState
  reason?: string
  updatedAt: number
}

const FINAL_IN: InState[] = ['typed', 'stale-target', 'expired', 'refused', 'unknown']
export const isFinalIn = (s: InState) => FINAL_IN.includes(s)

/** The receipt a sender gets for an inbox state. */
export function receiptOf(s: InState): LinkReceiptState {
  return s === 'received' || s === 'typing' ? 'sent' : s
}

interface MailFile { v: 1; outbox: OutItem[]; inbox: InItem[] }

export class Mailbox {
  private outbox: OutItem[] = []
  private inbox: InItem[] = []
  private readonly file: string | null
  /** Inbox items that a restart turned `unknown` (the service reports them once). */
  readonly recovered: InItem[] = []

  /** `dir` null: in memory only (tests and probes). */
  constructor(dir: string | null, private readonly now: () => number = Date.now) {
    this.file = dir ? join(dir, 'mailbox.json') : null
    if (!this.file || !existsSync(this.file)) return
    const f = JSON.parse(readFileSync(this.file, 'utf8')) as MailFile
    if (f?.v !== 1) return
    this.outbox = Array.isArray(f.outbox) ? f.outbox : []
    this.inbox = Array.isArray(f.inbox) ? f.inbox : []
    let changed = false
    for (const i of this.inbox) {
      if (i.state === 'typing' || i.state === 'parked') {
        i.state = 'unknown'
        i.reason = 'Workspace restarted while this message was being delivered; it may or may not have been typed, so it is not typed again'
        i.updatedAt = this.now()
        delete i.text
        this.recovered.push({ ...i })
        changed = true
      }
    }
    if (changed) this.save()
  }

  private save(): void {
    if (this.file) writeFileAtomic(this.file, JSON.stringify({ v: 1, outbox: this.outbox, inbox: this.inbox } satisfies MailFile))
  }

  /**
   * Drop only what can no longer matter: a FINAL item whose own expiry is a full retention period behind us. The
   * opId record is what makes a resend after a lost receipt a duplicate, so an inbox record lives at least as long as
   * its sender may still retry it (its 24 h expiry) plus a day for skewed clocks; it is never evicted to make room
   * (review r1). A full box refuses the NEW item instead.
   */
  private prune<T extends { exp: number }>(box: T[], final: (x: T) => boolean): T[] {
    const cutoff = this.now() - RETENTION_MS
    return box.filter((x) => !(final(x) && x.exp < cutoff))
  }

  // ── outbox ──

  enqueue(input: { linkId: string; to: MailTo; from: MailFrom; text: string; replyTo?: string }): OutItem | { refused: 'outbox-full' } {
    this.outbox = this.prune(this.outbox, (x) => isFinalReceipt(x.state))
    // Per link: one busy link never starves another.
    if (this.outbox.filter((x) => x.linkId === input.linkId).length >= MAX_ITEMS) return { refused: 'outbox-full' }
    const at = this.now()
    const item: OutItem = { op: `op-${randomUUID()}`, linkId: input.linkId, to: input.to, from: input.from, text: input.text, length: input.text.length, ...(input.replyTo ? { replyTo: input.replyTo } : {}), createdAt: at, exp: at + MESSAGE_TTL_MS, state: 'queued', updatedAt: at }
    this.outbox.push(item)
    this.save()
    return { ...item }
  }

  out(op: string): OutItem | null {
    const i = this.outbox.find((x) => x.op === op)
    return i ? { ...i } : null
  }

  outFor(linkId: string): OutItem[] { return this.outbox.filter((x) => x.linkId === linkId).map((x) => ({ ...x })) }

  /** Items to (re)send on this link now: queued, unexpired, text still held. */
  toSend(linkId: string): OutItem[] {
    const now = this.now()
    return this.outbox.filter((x) => x.linkId === linkId && x.state === 'queued' && x.exp > now && x.text !== undefined).map((x) => ({ ...x }))
  }

  /** Items whose outcome we wait for after a reconnect: the peer has them; ask, never resend. */
  toQuery(linkId: string): string[] {
    return this.outbox.filter((x) => x.linkId === linkId && (x.state === 'sent' || x.state === 'parked')).map((x) => x.op)
  }

  /**
   * A receipt from the peer, for an op THIS box sent on THAT link only (any other is ignored and reported false).
   * Never moves a final state, never moves back to `sent` from an outcome.
   */
  applyReceipt(linkId: string, op: string, state: LinkReceiptState, reason?: string): boolean {
    const i = this.outbox.find((x) => x.op === op && x.linkId === linkId)
    if (!i) return false
    if (isFinalReceipt(i.state)) return true
    if (state === 'queued') return true
    if (state === 'sent' && i.state !== 'queued') return true
    i.state = state
    if (reason) i.reason = reason.slice(0, 200)
    else delete i.reason
    // The peer holds it now: the text is never needed here again (a `sent` item is queried, never resent).
    delete i.text
    i.updatedAt = this.now()
    this.save()
    return true
  }

  /** Refuse an outbox item locally (scope off, revoked, the target unknown) before it ever leaves. */
  refuseOut(op: string, reason: string): void {
    const i = this.outbox.find((x) => x.op === op)
    if (!i || isFinalReceipt(i.state)) return
    i.state = 'refused'
    i.reason = reason.slice(0, 200)
    delete i.text
    i.updatedAt = this.now()
    this.save()
  }

  // ── inbox ──

  /** A message frame from the peer. A known opId answers with the stored state and is never processed again. */
  receive(input: { linkId: string; op: string; to: MailTo; from: MailFrom; text: string; exp: number; replyTo?: string }): { duplicate: true; item: InItem } | { duplicate: false; item: InItem } | { refused: 'inbox-full' } {
    const known = this.inbox.find((x) => x.op === input.op && x.linkId === input.linkId)
    if (known) return { duplicate: true, item: { ...known } }
    this.inbox = this.prune(this.inbox, (x) => isFinalIn(x.state))
    if (this.inbox.filter((x) => x.linkId === input.linkId).length >= MAX_ITEMS) return { refused: 'inbox-full' }
    const at = this.now()
    // A sender's clock may be ahead; the receiver never keeps an item longer than its own 24 h.
    const exp = Math.min(input.exp, at + MESSAGE_TTL_MS)
    const item: InItem = { op: input.op, linkId: input.linkId, to: input.to, from: input.from, text: input.text, ...(input.replyTo ? { replyTo: input.replyTo } : {}), receivedAt: at, exp, state: exp <= at ? 'expired' : 'received', updatedAt: at }
    if (item.state === 'expired') delete item.text
    this.inbox.push(item)
    this.save()
    return { duplicate: false, item: { ...item } }
  }

  in(linkId: string, op: string): InItem | null {
    const i = this.inbox.find((x) => x.op === op && x.linkId === linkId)
    return i ? { ...i } : null
  }

  /** Inbox items received but never attempted (after a restart, or while the pane was being resolved). */
  undelivered(): InItem[] {
    const now = this.now()
    return this.inbox.filter((x) => x.state === 'received' && x.exp > now).map((x) => ({ ...x }))
  }

  setIn(linkId: string, op: string, state: InState, reason?: string): InItem | null {
    const i = this.inbox.find((x) => x.op === op && x.linkId === linkId)
    if (!i || isFinalIn(i.state)) return i ? { ...i } : null
    i.state = state
    if (reason) i.reason = reason.slice(0, 200)
    if (isFinalIn(state)) delete i.text
    i.updatedAt = this.now()
    this.save()
    return { ...i }
  }

  /** Expire both boxes; returns what changed so the service can tell senders and receivers. */
  expire(): { out: OutItem[]; in: InItem[] } {
    const now = this.now()
    const out: OutItem[] = []
    const inn: InItem[] = []
    for (const o of this.outbox) {
      if (!isFinalReceipt(o.state) && o.exp <= now) { o.state = 'expired'; o.reason = 'not delivered within 24 h'; delete o.text; o.updatedAt = now; out.push({ ...o }) }
    }
    for (const i of this.inbox) {
      if ((i.state === 'received' || i.state === 'parked') && i.exp <= now) { i.state = 'expired'; i.reason = 'not delivered within 24 h'; delete i.text; i.updatedAt = now; inn.push({ ...i }) }
    }
    if (out.length || inn.length) this.save()
    return { out, in: inn }
  }

  /** Revocation: every live outbox item of that link fails `peer-revoked`; its inbox items are refused. */
  failLink(linkId: string, reason: string): void {
    const now = this.now()
    for (const o of this.outbox) if (o.linkId === linkId && !isFinalReceipt(o.state)) { o.state = 'refused'; o.reason = reason; delete o.text; o.updatedAt = now }
    for (const i of this.inbox) if (i.linkId === linkId && i.state === 'received') { i.state = 'refused'; i.reason = reason; delete i.text; i.updatedAt = now }
    this.save()
  }
}
