import { useSyncExternalStore } from 'react'
import type { DeliverNowOutcome, HoldPrompt } from '../../shared/inbox-outcome'

/**
 * Agent messages waiting per pane because a human is at it (WS-027) — polled
 * once for the whole window, like agentPaneStates. Empty almost always, so a
 * tick with no news changes nothing and re-renders nothing.
 *
 * r8: an entry also says WHY it waits — a likely draft in the composer (no
 * countdown, ever), "Keep parked", or a touched pane whose idle countdown
 * (`redeliverAt`) will type it once the pane has been quiet long enough.
 */

export interface InboxEntry {
  count: number
  oldestAt: number
  reason: string
  /** When the head message was parked (r8 #3: older than 2 min → a Needs-you item). */
  parkedSince?: number
  /** When the idle countdown ends and the head is typed — absent for a draft, "Keep parked", or redelivery off. */
  redeliverAt?: number
  /** The human's own keys left a likely draft in the composer: nothing is typed until they send or clear it. */
  draft?: boolean
  /** The human chose "Keep parked". */
  kept?: boolean
  /** 230-r2 F4: waiting behind one of Claude's own screens ("trust this folder"). */
  dialog?: string
  /** 287: the prompt rule and the screen row the head waits behind (shown on the chip, so a false hold names itself). */
  prompt?: HoldPrompt
  /** 282b: only delivery notes for the agent itself are waiting (never a Needs-you item; the pane chip still shows them). */
  plumbing?: boolean
  /** 277/320: the head waits for the agent's own hook (never typed on its own). */
  viaHook?: boolean
  /** 320: and no wake hook is listening in the pane (its poll ended): Deliver now types it, if the composer is empty. */
  noHook?: boolean
  /** 595: the human chose "Keep my draft, deliver after it": it goes once their draft is sent or cleared. */
  afterDraft?: boolean
  /** 595: Workspace's own typed message is still in the composer and Workspace sends it itself (nothing for the human). */
  own?: boolean
}

export interface InboxSummary extends InboxEntry {
  /** The sessions that actually have messages waiting. */
  sessionIds: string[]
}

const POLL_MS = 2000
const EMPTY: Record<string, InboxEntry> = {}

let entries: Record<string, InboxEntry> = EMPTY
let subscriberCount = 0
let timer: ReturnType<typeof setInterval> | null = null
const listeners = new Set<() => void>()

function same(a: Record<string, InboxEntry>, b: Record<string, InboxEntry>): boolean {
  const ak = Object.keys(a)
  if (ak.length !== Object.keys(b).length) return false
  return ak.every((k) => b[k] && a[k].count === b[k].count && a[k].reason === b[k].reason && a[k].oldestAt === b[k].oldestAt
    && a[k].parkedSince === b[k].parkedSince && a[k].redeliverAt === b[k].redeliverAt && !!a[k].draft === !!b[k].draft && !!a[k].kept === !!b[k].kept && a[k].dialog === b[k].dialog && a[k].prompt?.line === b[k].prompt?.line && a[k].prompt?.rule === b[k].prompt?.rule && !!a[k].plumbing === !!b[k].plumbing
    && !!a[k].viaHook === !!b[k].viaHook && !!a[k].noHook === !!b[k].noHook && !!a[k].afterDraft === !!b[k].afterDraft && !!a[k].own === !!b[k].own)
}

export async function pollInbox(): Promise<void> {
  try {
    const next = (await window.workspace.terminalInbox?.()) ?? EMPTY
    if (same(entries, next)) return
    entries = Object.keys(next).length ? next : EMPTY
    for (const l of listeners) l()
  } catch {
    /* main not ready / window closing */
  }
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb)
  if (++subscriberCount === 1) {
    void pollInbox()
    timer = setInterval(() => void pollInbox(), POLL_MS)
  }
  return () => {
    listeners.delete(cb)
    if (--subscriberCount === 0 && timer) {
      clearInterval(timer)
      timer = null
    }
  }
}

const getSnapshot = (): Record<string, InboxEntry> => entries

/** Every pane's waiting messages, keyed by session id (Home's Needs-you items read this). */
export function useInboxEntries(): Record<string, InboxEntry> {
  return useSyncExternalStore(subscribe, getSnapshot)
}

/** Waiting messages for these sessions, summed; null when none. The countdown
 *  is the earliest one; `draft` / `kept` when any of them is. */
export function useInbox(sessionIds: string[]): InboxSummary | null {
  const all = useSyncExternalStore(subscribe, getSnapshot)
  let count = 0
  let oldestAt = Infinity
  let reason = ''
  let parkedSince: number | undefined
  let redeliverAt: number | undefined
  let draft = false
  let kept = false
  let dialog: string | undefined
  let prompt: HoldPrompt | undefined
  let viaHook = false
  let noHook = false
  let afterDraft = false
  let own = false
  const waiting: string[] = []
  for (const id of sessionIds) {
    const e = all[id]
    if (!e) continue
    waiting.push(id)
    count += e.count
    if (e.oldestAt < oldestAt) {
      oldestAt = e.oldestAt
      reason = e.reason
    }
    if (e.parkedSince !== undefined && (parkedSince === undefined || e.parkedSince < parkedSince)) parkedSince = e.parkedSince
    if (e.redeliverAt !== undefined && (redeliverAt === undefined || e.redeliverAt < redeliverAt)) redeliverAt = e.redeliverAt
    draft ||= !!e.draft
    kept ||= !!e.kept
    viaHook ||= !!e.viaHook
    noHook ||= !!e.noHook
    afterDraft ||= !!e.afterDraft
    own ||= !!e.own
    if (!dialog && e.dialog) { dialog = e.dialog; prompt = e.prompt }
  }
  return count ? { count, oldestAt, reason, sessionIds: waiting, parkedSince, redeliverAt, draft: draft || undefined, kept: kept || undefined, ...(dialog ? { dialog } : {}), ...(prompt ? { prompt } : {}), ...(viaHook ? { viaHook } : {}), ...(noHook ? { noHook } : {}), ...(afterDraft ? { afterDraft } : {}), ...(own ? { own } : {}) } : null
}

/** Deliver a pane's waiting messages now, then refresh the chip. 287: resolves to what main says the click did (held and
 *  why, failed and why, delivered, inserted), or a `failed` outcome when the call itself failed — never nothing. */
export async function deliverInbox(sessionId: string, choice?: 'send-draft' | 'after-draft'): Promise<DeliverNowOutcome> {
  try {
    // 595: a likely draft: the human's choice rides along (send their draft first, or keep it and deliver after it).
    const out: unknown = choice ? await window.workspace.deliverTerminalInbox?.(sessionId, choice) : await window.workspace.deliverTerminalInbox?.(sessionId)
    return out && typeof out === 'object' && 'outcome' in out ? (out as DeliverNowOutcome) : { outcome: 'empty' }
  } catch (err) {
    return { outcome: 'failed', reason: `Workspace could not deliver it (${err instanceof Error ? err.message : String(err)})` }
  } finally {
    void pollInbox()
  }
}

/** r8 #2: "Keep parked" — no idle redelivery for this pane until the human clicks or the pane goes clean. */
export async function keepInboxParked(sessionId: string): Promise<void> {
  try {
    await window.workspace.keepTerminalInbox?.(sessionId)
  } finally {
    void pollInbox()
  }
}

/** r8 #2: the pointer is over the pane — its countdown starts over. Throttled by the caller. */
export function touchInbox(sessionId: string): void {
  try {
    window.workspace.touchTerminalInbox?.(sessionId)
  } catch {
    /* main not ready */
  }
}

/** "4:32" — the time until `at`, never negative. */
export function countdownLabel(at: number, now: number): string {
  const s = Math.max(0, Math.ceil((at - now) / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** Focus a pane's chip after Home opened the pane for it (r8 #3). */
export const INBOX_FOCUS_EVENT = 'workspace-inbox-focus'
export function focusInboxChip(sessionId: string): void {
  window.dispatchEvent(new CustomEvent(INBOX_FOCUS_EVENT, { detail: { sessionId } }))
}

/** Test seam. */
export function __resetInboxStore(): void {
  entries = EMPTY
  listeners.clear()
  subscriberCount = 0
  if (timer) clearInterval(timer)
  timer = null
}

/** 416: non-React readers (the app-level hand set, views/home/hand-set.ts). `subscribeInbox` keeps the poll running. */
export const subscribeInbox = (cb: () => void): (() => void) => subscribe(cb)
export const inboxEntriesNow = (): Record<string, InboxEntry> => entries
