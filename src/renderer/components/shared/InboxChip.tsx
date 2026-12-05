import { useEffect, useRef, useState } from 'react'
import { inboxGuidance } from '../../../shared/inbox-guidance'
import type { DeliverNowOutcome } from '../../../shared/inbox-outcome'
import { requestTerminalFocus } from '../../lib/terminal-focus'
import { countdownLabel, deliverInbox, INBOX_FOCUS_EVENT, keepInboxParked, touchInbox, useInbox } from '../../stores/inboxStore'

/** 595: the draft choices beside the chip's label: the same pill segment as Keep parked. */
const CHOICE_CLASS = 'px-2 py-0.5 rounded-full border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/12 transition focus-visible:outline focus-visible:outline-1 focus-visible:outline-[rgb(var(--accent))]'
/** 595: the chip's frame: one pill, or (with the draft choices) a label row over a row of the two choices. */
const GROUP_CLASS = 'absolute bottom-2 left-1/2 -translate-x-1/2 z-10 flex max-w-[90%] justify-center items-center gap-1 text-[10px] font-medium bg-[rgb(var(--bg-elev))]/90 backdrop-blur-sm border border-[rgb(var(--accent))]/45 text-[rgb(var(--accent))] shadow-sm'

/** 287: how long the answer to a Deliver now click stays on the chip. */
export const INBOX_NOTICE_MS = 8_000
/** 287: the prompt row shown on the chip itself (the full row is in its tooltip). */
const PROMPT_ROW_CHIP_CHARS = 60

/** 287: what to SAY after a click, from every pane's outcome: a hold or a failure outranks a delivery. `focus`: a
 *  prompt or one of Claude's screens is up — the pane's terminal takes the keyboard so the human can answer it.
 *  r2 (F1): `short` is the few words the sidebar badge shows VISIBLY; `status` its data-inbox-status; `index` the
 *  outcome (= session) that decided it, so the badge can focus THAT pane. */
export interface ClickNotice { text: string; short: string; status: 'held' | 'failed' | 'inserted' | 'busy' | 'delivered' | 'empty'; warn: boolean; focus: boolean; index: number }
export function clickNotice(outcomes: DeliverNowOutcome[]): ClickNotice {
  const at = (kind: DeliverNowOutcome['outcome']) => outcomes.findIndex((o) => o.outcome === kind)
  const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1)
  let i = at('held')
  const held = outcomes[i]
  if (held?.outcome === 'held') {
    // 595: the human chose to keep their draft: nothing more to do, the message follows it.
    if (held.afterDraft) return { text: 'Kept: the message goes in right after you send or clear your draft', short: 'goes after your draft', status: 'held', warn: false, focus: true, index: i }
    // 595: a likely draft: never a dead end, the chip offers the two ways on.
    if (held.draftChoice) return { text: 'Your draft is in the composer: send it first, or keep it and the message follows it', short: 'your draft: choose on the pane', status: 'held', warn: false, focus: true, index: i }
    if (held.prompt || held.dialog === 'answer a prompt') {
      return { text: `Answer the prompt in this pane first${held.prompt?.line ? `: "${held.prompt.line}"` : ''}`, short: 'answer the prompt first', status: 'held', warn: true, focus: true, index: i }
    }
    if (held.dialog) return { text: `Answer Claude's "${held.dialog}" screen in this pane first`, short: 'answer its screen first', status: 'held', warn: true, focus: true, index: i }
    const guidance = inboxGuidance(held.reason)
    if (guidance) return { ...guidance, status: 'held', warn: true, focus: false, index: i }
    return { text: `Not delivered yet: ${held.reason}`, short: held.reason, status: 'held', warn: true, focus: false, index: i }
  }
  i = at('failed')
  const failed = outcomes[i]
  if (failed?.outcome === 'failed') return { text: `Not delivered: ${failed.reason}`, short: 'not delivered', status: 'failed', warn: true, focus: false, index: i }
  i = at('inserted')
  const inserted = outcomes[i]
  if (inserted?.outcome === 'inserted') return { text: cap(inserted.reason), short: 'inserted, not sent', status: 'inserted', warn: true, focus: false, index: i }
  i = at('busy')
  const busy = outcomes[i]
  if (busy?.outcome === 'busy') return { text: cap(busy.reason), short: 'sending…', status: 'busy', warn: false, focus: false, index: i }
  i = at('delivered')
  const delivered = outcomes[i]
  // 320: typed because no wake hook was listening — say so, and what happens to the rest.
  if (delivered?.outcome === 'delivered' && delivered.typedNoHook) {
    const rest = delivered.typedNoHook.rest
    const after = rest ? `; the other ${rest === 1 ? 'message goes' : `${rest} go`} to the agent through its hooks during the turn this starts` : ''
    return { text: `Typed into the agent's empty composer and sent, because no wake hook was listening in this pane${after}`, short: 'typed and sent', status: 'delivered', warn: false, focus: false, index: i }
  }
  if (i >= 0) return { text: 'Delivered', short: 'delivered', status: 'delivered', warn: false, focus: false, index: i }
  return { text: 'Nothing was waiting any more', short: 'nothing waiting', status: 'empty', warn: false, focus: false, index: -1 }
}

/**
 * "Message waiting" (WS-027): another agent's message was NOT typed into this
 * pane because a human has used its composer. A working Claude agent receives
 * it at its next hook boundary; otherwise it waits for the human's click,
 * which inserts it without sending.
 *
 * r8: a touched pane with no likely draft shows a countdown — "delivers in
 * 4:32" — and a "Keep parked" control; hovering the pane or a key press starts
 * the countdown over. A likely draft shows "draft in composer" and never
 * counts down. Home's Needs-you item opens the pane and focuses this chip.
 *
 * `pane`: a labelled button inside the terminal. `badge`: a compact count for
 * the sidebar row (still a button, so the row's own click is not triggered).
 */
export function InboxChip({ sessionIds, variant, paneId, paneIds, onReveal }: {
  sessionIds: string[]
  variant: 'pane' | 'badge'
  /** The pane variant's own pane: focused when a prompt holds the click. */
  paneId?: string
  /** 287 r2 (F1): the badge's pane id per session, to focus the pane whose prompt held the click. */
  paneIds?: Record<string, string>
  /** 287 r2 (F1): the badge's tab is shown first (the row's own select), so the held pane can take the keyboard. */
  onReveal?: () => void
}) {
  const inbox = useInbox(sessionIds)
  const ref = useRef<HTMLButtonElement>(null)
  const group = useRef<HTMLSpanElement>(null)
  const sending = useRef(false)
  const [now, setNow] = useState(() => Date.now())
  // 287: the answer to the last click — shown even after the chip's messages are gone (delivered, failed).
  const [notice, setNotice] = useState<Pick<ClickNotice, 'text' | 'short' | 'status' | 'warn'> | null>(null)
  useEffect(() => {
    if (!notice || sending.current) return
    const t = setTimeout(() => setNotice(null), INBOX_NOTICE_MS)
    return () => clearTimeout(t)
  }, [notice])
  const counting = inbox?.redeliverAt !== undefined
  // The countdown ticks once a second; nothing else about the chip needs a clock.
  useEffect(() => {
    if (!counting) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [counting])
  // The pointer over the pane resets the countdown (r8 #2): the chip listens on its pane, throttled.
  useEffect(() => {
    if (variant !== 'pane' || !counting) return
    const host = group.current?.parentElement // the pane the chip sits in
    if (!host) return
    let last = 0
    const touch = () => {
      const t = Date.now()
      if (t - last < 5_000) return
      last = t
      for (const id of inbox!.sessionIds) touchInbox(id)
    }
    host.addEventListener('pointerenter', touch)
    host.addEventListener('pointermove', touch)
    return () => {
      host.removeEventListener('pointerenter', touch)
      host.removeEventListener('pointermove', touch)
    }
  }, [variant, counting, inbox?.sessionIds.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps
  // Home's Needs-you item: open the pane, focus the chip (r8 #3).
  useEffect(() => {
    if (variant !== 'pane') return
    const onFocus = (e: Event) => {
      const id = (e as CustomEvent<{ sessionId: string }>).detail?.sessionId
      if (id && sessionIds.includes(id)) ref.current?.focus()
    }
    window.addEventListener(INBOX_FOCUS_EVENT, onFocus)
    return () => window.removeEventListener(INBOX_FOCUS_EVENT, onFocus)
  }, [variant, sessionIds.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps
  // 287 r2 (F1): the badge's visible answer — a few words beside the ✉, the full sentence in its tooltip.
  const badgeNotice = notice && (
    <span role="status" data-testid="inbox-badge-notice" data-inbox-status={notice.status} title={notice.text}
      className={`flex-shrink-0 max-w-[9rem] whitespace-normal text-[9px] font-medium leading-4 ${notice.warn ? 'text-[rgb(var(--warn))]' : 'text-[rgb(var(--fg-muted))]'}`}>
      {notice.short}
    </span>
  )
  if (!inbox) {
    if (!notice) return null
    return variant === 'pane'
      ? <span className="absolute bottom-2 left-1/2 -translate-x-1/2 z-10 max-w-[90%] whitespace-normal rounded-full px-2 py-0.5 text-[10px] font-medium bg-[rgb(var(--bg-elev))]/90 border border-[rgb(var(--border))]/60 text-[rgb(var(--fg-muted))] shadow-sm" role="status" data-testid="inbox-notice" title={notice.text}>{notice.text}</span>
      : badgeNotice
  }
  const label = `${inbox.count} message${inbox.count === 1 ? '' : 's'} waiting`
  // 595: a likely draft shows its two ways on (below) instead of a dead-end Deliver now; "after your draft" once chosen.
  const choosing = !!inbox.draft && !inbox.dialog
  const status = inbox.dialog ? `waiting for "${inbox.dialog}"`
    : inbox.afterDraft ? 'goes after your draft'
    : inbox.own ? 'sending the earlier one'
    : inbox.draft ? 'your draft is in the composer'
    : inbox.kept ? 'kept parked'
    : inbox.redeliverAt !== undefined ? `delivers in ${countdownLabel(inbox.redeliverAt, now)}`
    : inbox.noHook ? 'no wake hook' // 320: the agent cannot be woken; the click types it (if its composer is empty)
    : undefined
  const promptRow = inbox.dialog && inbox.prompt?.line ? inbox.prompt.line : undefined
  const title = `${label}: not typed because ${inbox.reason}. `
    + (promptRow ? `The screen row read as a prompt (rule ${inbox.prompt!.rule}): "${promptRow}". ` : '')
    + (inbox.afterDraft ? 'It goes in right after you send or clear your draft. '
      : inbox.draft ? 'Send your draft first and it follows, or keep writing and it goes in right after you send. '
      : inbox.redeliverAt !== undefined ? 'Once this pane has been quiet for a while it is typed for the agent; a key press or the pointer here starts the wait over. '
      : '')
    + (inbox.dialog
      ? `Answer Claude's "${inbox.dialog}" screen in the pane first; the message is typed as soon as it is gone. Deliver now cannot send it past that screen.`
      // 320: a pane that takes messages through Claude's hooks: say what the click really does there.
      : inbox.noHook ? 'Deliver now types the first message into the agent\'s composer and sends it, only if the agent is idle, its composer is empty and no prompt is showing; the rest reach it through its hooks during that turn.'
      : inbox.viaHook ? 'Deliver now hands it to the agent through its wake hook (nothing is typed).'
      : 'A working Claude agent receives it at its next step without touching your composer. Deliver now inserts it into your composer for you to send.')
  const deliverWith = (e: React.MouseEvent, choice?: 'send-draft' | 'after-draft') => {
    e.stopPropagation()
    e.preventDefault()
    // 287: every click is answered on the chip; a prompt still up takes the keyboard to the pane to answer it.
    if (sending.current) return
    sending.current = true
    setNotice({ text: choice === 'send-draft' ? 'Sending your draft…' : 'Checking delivery…', short: choice === 'send-draft' ? 'sending your draft…' : 'checking delivery…', status: 'busy', warn: false })
    const ids = inbox.sessionIds
    void Promise.all(ids.map((id) => deliverInbox(id, choice))).then((outcomes) => {
      sending.current = false
      const n = clickNotice(outcomes)
      // 595: "Keep my draft" is answered by the chip's own status ("goes after your draft"): no second line saying it.
      if (outcomes.some((o) => o.outcome === 'held' && o.afterDraft)) { setNotice(null); return }
      setNotice({ text: n.text, short: n.short, status: n.status, warn: n.warn })
      // r2 (F1): the pane whose prompt held the click — from the sidebar, its tab is shown first.
      const target = n.focus ? (variant === 'pane' ? paneId : paneIds?.[ids[n.index]]) : undefined
      if (target) {
        if (variant === 'badge') onReveal?.()
        requestTerminalFocus(target)
      }
    })
  }
  const deliver = (e: React.MouseEvent) => deliverWith(e)
  const keep = (e: React.MouseEvent) => {
    e.stopPropagation()
    e.preventDefault()
    for (const id of inbox.sessionIds) void keepInboxParked(id)
  }
  if (variant === 'badge') {
    return (
      <span
        role="button"
        tabIndex={0}
        onClick={deliver}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') deliver(e as unknown as React.MouseEvent) }}
        title={notice ? `${notice.text}. ${title}` : status ? `${label} · ${status}. ${title.slice(label.length + 2)}` : title}
        aria-label={notice ? `${label}, ${notice.text}` : status ? `${label}, ${status}` : label}
        data-testid="inbox-badge"
        data-inbox-status={notice?.status === 'held' || notice?.status === 'failed' ? notice.status : inbox.draft ? 'draft' : inbox.kept ? 'kept' : counting ? 'countdown' : 'waiting'}
        className={`flex-shrink-0 inline-flex items-center gap-0.5 px-1 rounded-full text-[9px] font-semibold leading-4 ${notice?.warn ? 'bg-[rgb(var(--warn))]/15 text-[rgb(var(--warn))]' : 'bg-[rgb(var(--accent))]/15 text-[rgb(var(--accent))]'}`}
      >
        <span aria-hidden>✉</span>
        {inbox.count}
        {badgeNotice}
      </span>
    )
  }
  return (
    <span
      ref={group}
      className={`${GROUP_CLASS} ${choosing ? 'flex-col rounded-xl px-1.5 py-1' : 'flex-wrap rounded-full'}`}
      data-testid="inbox-chip-group"
    >
      <button
        ref={ref}
        type="button"
        onClick={deliver}
        title={title}
        data-testid="inbox-chip"
        data-inbox-status={inbox.draft ? 'draft' : inbox.kept ? 'kept' : counting ? 'countdown' : 'waiting'}
        className="flex items-center gap-1 pl-2 pr-1.5 py-0.5 rounded-full hover:bg-[rgb(var(--accent))]/12 transition focus-visible:outline focus-visible:outline-1 focus-visible:outline-[rgb(var(--accent))]"
      >
        <span aria-hidden>✉</span>
        {label}{status ? ` · ${status}` : ''}
        {promptRow && <span className="max-w-[18rem] truncate text-[rgb(var(--fg-muted))]" data-testid="inbox-prompt-row"> · “{promptRow.length > PROMPT_ROW_CHIP_CHARS ? `${promptRow.slice(0, PROMPT_ROW_CHIP_CHARS)}…` : promptRow}”</span>}
        {/* 595: nothing to ask while a draft offers its choices, or while Workspace sends its own earlier message (a click still sends it). */}
        {choosing || inbox.own ? '' : ' — Deliver now'}
      </button>
      {choosing && (
        <span className="flex flex-wrap justify-center gap-1" data-testid="inbox-draft-choices">
          <button
            type="button"
            onClick={(e) => deliverWith(e, 'send-draft')}
            title="Workspace presses Enter on your draft for you (only where Enter goes to the composer, never to a prompt), then the waiting message follows."
            data-testid="inbox-send-draft"
            className={CHOICE_CLASS}
          >
            Send my draft first, then deliver
          </button>
          {!inbox.afterDraft && (
            <button
              type="button"
              onClick={(e) => deliverWith(e, 'after-draft')}
              title="Keep writing: nothing is typed into your composer. The message goes in right after you send or clear your draft."
              data-testid="inbox-after-draft"
              className={CHOICE_CLASS}
            >
              Keep my draft, deliver after it
            </button>
          )}
        </span>
      )}
      {notice && (
        <span
          role="status"
          data-testid="inbox-notice"
          title={notice.text}
          className={`max-w-[22rem] whitespace-normal pr-2 ${notice.warn ? 'text-[rgb(var(--warn))]' : 'text-[rgb(var(--fg-muted))]'}`}
        >
          {notice.status === 'held' ? notice.short : notice.text}
        </span>
      )}
      {counting && !inbox.kept && (
        <button
          type="button"
          onClick={keep}
          title="Keep it waiting: no automatic delivery until you click Deliver now, the agent reaches its next step, or you send your own line."
          data-testid="inbox-keep"
          className="pl-1.5 pr-2 py-0.5 rounded-full border-l border-[rgb(var(--accent))]/30 text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/12 transition"
        >
          Keep parked
        </button>
      )}
    </span>
  )
}
