import { useEffect, useRef, useState } from 'react'
import { promptNeedsYou } from '../../views/home-work-model'
import { isToastForVisibleTab } from '../../../shared/toast-suppression'
import { FOUNDER_ALERT_DISMISSED } from '../../../shared/founder-alert-window'
import { useTerminalStore } from '../../stores/terminalStore'
import {
  notificationCenter,
  useNotificationState,
  type NotificationSeverity,
  type WorkspaceNotification,
} from '../../stores/notificationCenter'
import { STATUS_BAR_HEIGHT_PX } from './StatusBar'
import { distinctBody } from '../../../shared/notification-text'
import { stableTitleKey } from '../../../shared/title-key'
import { SHOW_AGENT_ACTION } from '../../../shared/agent-notice-presentation'
import { COMPONENT_FOR_HUMAN_EVENT } from '../../../shared/component-for-human'
import { openDecisions } from '../judge/JudgeHost'
import { SECRET_ENTER_ACTION } from '../../../shared/secrets'
import { enterSecret, secretAskOf } from '../../lib/secret-ask'
import { unlockFromAction } from '../../views/home/constraints-store'
import { judgeFileUrl } from '../judge/judge-model'
import { ProviderMark } from './ProviderMark'
import { useNotificationProvider } from '../../lib/provider-of'
import type { Domain } from '../../../shared/types'
import { noticePaneId } from '../../../shared/notice-pane'
import { MovableStack, useStackPosition } from './MovableStack'

/**
 * Bottom-right toast stack. Subscribes to TOAST_PUSH broadcasts from main
 * and renders each as a short-lived card. Severity controls color; ttlMs
 * controls auto-dismiss (pass 0 to make it stick until clicked).
 *
 * Sticky notifications ("Claude needs you") flash as a live card, then —
 * instead of piling into a redundant wall — fold into the notification center
 * (see stores/notificationCenter.ts), which the bottom StatusBar surfaces as
 * the bell + unread count. Expanding the bell re-opens the exact same card
 * stack here. A folded notification stays counted until the user clicks it OR
 * opens/focuses the tab it came from (same suppression predicate that drops
 * on-screen toasts). Non-sticky toasts (ttl > 0, e.g. "Copied to clipboard")
 * are untouched: they flash and vanish, never folded.
 *
 * The stack sits ABOVE the status bar, never over it — the bar is the one
 * surface guaranteed not to cover Claude's composer.
 *
 * Mounted once at the app root.
 */

type Severity = NotificationSeverity

interface Toast extends Omit<WorkspaceNotification, 'createdAt' | 'pending'> {
  ttlMs?: number
  /** 297: main held this ask to the record (its pane already flashed an open ask of the same kind, inside the window). */
  noFlash?: boolean
  /** 362 r4: he looked away from this pane: alert every ask of it still pending here and not yet alerted, each once. */
  lookAwayPane?: string
  /** 516: flash the card without a sound (the budget sweep's "Slept N idle agents" notice). */
  silent?: boolean
  /** Wall-clock ms when this toast was emitted (main's pushToast or the
   *  renderer-local toast() both stamp it). The "time ago" label anchors to
   *  this true send time, so it survives the main→renderer hop and folding
   *  into the backlog. Falls back to arrival time if a sender omitted it. */
  createdAt?: number
}

const SEVERITY_STYLES: Record<Severity, { ring: string; dot: string; label: string }> = {
  info: {
    ring: 'border-[rgb(var(--border))]',
    dot: 'bg-[rgb(var(--fg-muted))]',
    label: 'text-[rgb(var(--fg-muted))]',
  },
  warn: {
    ring: 'border-[rgb(var(--warn))]/40',
    dot: 'bg-[rgb(var(--warn))]',
    label: 'text-[rgb(var(--warn))]',
  },
  error: {
    ring: 'border-[rgb(var(--err))]/50',
    dot: 'bg-[rgb(var(--err))]',
    label: 'text-[rgb(var(--err))]',
  },
}


/** 222: an explicit escalation (workspace.tasks.escalate, a stopped agent) — never swept by merely viewing its tab.
 *  A component opened for the human is the exception: its tab on screen IS him seeing it. */
const isEscalation = (t: Pick<Toast, 'agentNotice'>) =>
  t.agentNotice?.humanRequest?.basis === 'explicit-escalation' && t.agentNotice.sourceEvent !== COMPONENT_FOR_HUMAN_EVENT

// How long a sticky notification flashes as a live card before folding into
// the button. Matches the default non-sticky flash so the two read the same.
const FOLD_FLASH_MS = 5000
/** 362 r4: on look-away, at most this many of the pane's open asks flash as cards (newest); every one is alerted in the bell. */
const LOOK_AWAY_CARDS = 3

// Compact "how long ago" label: "now", "3m", "2h", "1d". Kept terse so it
// fits in the card's meta row next to the source label.
function formatAgo(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  // Only the very first moment reads "now"; after that the seconds count up
  // visibly each tick, so the label never looks frozen while you watch it.
  if (s < 1) return 'now'
  if (s < 60) return `${s}s ago`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  const d = Math.floor(h / 24)
  return `${d}d ago`
}

/**
 * Live-updating "time ago" label. Re-renders on a shared 1s tick so a folded
 * notification's age visibly climbs while it sits in the corner. The interval
 * only runs while at least one card is mounted (cards unmount when resolved).
 */
function TimeAgo({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  const elapsed = now - since
  return (
    <span
      // leading-none, deliberately: without it the 10px text inherits the
      // body's line-height and sits ~7px below the message it belongs beside.
      className="flex-shrink-0 text-[10px] leading-none text-[rgb(var(--fg-faint))] tabular-nums"
      title={new Date(since).toLocaleString()}
    >
      {formatAgo(elapsed)}
    </span>
  )
}

// One shared AudioContext, lazily created. Browsers cap concurrent contexts
// (~6) and a new one per toast both wastes resources and can throw under a
// flood; reuse a single context and just disconnect the per-beep nodes.
// Not forever, though: after an audio-device error (a Windows output switch, a
// headset or monitor coming and going) Chromium leaves the context dead and
// every later beep is silent. `getAudioCtx` replaces one that errored, closed
// or was interrupted, and a context idle for 10 s is closed so the next beep
// opens on the current default device.
const AUDIO_IDLE_CLOSE_MS = 10_000
let sharedAudioCtx: AudioContext | null = null
let audioIdleTimer: ReturnType<typeof setTimeout> | null = null

/** Drop `ctx` if it is still the shared one; `why` = an unexpected loss, warned once. */
function retireAudioCtx(ctx: AudioContext, why?: string) {
  if (sharedAudioCtx !== ctx) return
  sharedAudioCtx = null
  if (audioIdleTimer) clearTimeout(audioIdleTimer)
  audioIdleTimer = null
  if (why) console.warn(`[toast] notification sound: ${why}; the next sound opens a new audio context`)
  if (ctx.state !== 'closed') void ctx.close().catch(() => {})
}

function getAudioCtx(): AudioContext {
  const current = sharedAudioCtx
  if (current && (current.state === 'closed' || current.state === 'interrupted')) retireAudioCtx(current, `audio context ${current.state}`)
  if (sharedAudioCtx) return sharedAudioCtx
  const ctx = new AudioContext()
  // `error` is not in TS's lib.dom yet (Chromium fires it on a device/renderer failure).
  ctx.addEventListener?.('error', () => retireAudioCtx(ctx, 'audio device error'))
  ctx.addEventListener?.('statechange', () => {
    if (ctx.state === 'closed' || ctx.state === 'interrupted') retireAudioCtx(ctx, `audio context ${ctx.state}`)
  })
  sharedAudioCtx = ctx
  return ctx
}

export function playNotificationSound() {
  try {
    const ctx = getAudioCtx()
    if (audioIdleTimer) clearTimeout(audioIdleTimer)
    audioIdleTimer = setTimeout(() => retireAudioCtx(ctx), AUDIO_IDLE_CLOSE_MS)
    if (ctx.state === 'suspended') void ctx.resume()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.frequency.value = 880
    osc.type = 'sine'
    gain.gain.setValueAtTime(0.15, ctx.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3)
    osc.start(ctx.currentTime)
    osc.stop(ctx.currentTime + 0.3)
    // Reuse the context until it idles out. Free just this beep's nodes on end.
    osc.onended = () => {
      osc.disconnect()
      gain.disconnect()
    }
  } catch { /* audio unavailable */ }
}

/**
 * A single toast card. Extracted so the live stack and the folded/expanded
 * stack render the EXACT same markup — click-to-navigate, dismiss, and action
 * buttons.
 *
 * Two callbacks, because dismissing and resolving are different acts:
 *   - `onResolve` — the user DEALT with it (clicked through to the tab, pressed
 *     an action, or cleared it from the notification center). Destructive: the
 *     entry leaves the bell for good.
 *   - `onDismiss` — the user waved the banner away. The card goes; the
 *     notification stays outstanding. Defaults to `onResolve` so the panel's
 *     cards, where × means "clear this", keep their behaviour with no caller
 *     change.
 */
function ToastCard({
  t,
  onResolve,
  onDismiss,
}: {
  t: Toast
  onResolve: (id: string) => void
  onDismiss?: (id: string) => void
}) {
  const dismiss = onDismiss ?? onResolve
  const s = SEVERITY_STYLES[t.severity]
  // ONE COLUMN GRID, the same rule the sidebar rows use.
  //
  // Every row is [gutter][text]. The gutter is a fixed 16px slot that a row
  // either draws into (severity dot, project icon) or leaves empty — it never
  // collapses. So the message, the project name and the detail all start at the
  // SAME x in every state, instead of each row finding its own origin because
  // of what happens to precede it. That raggedness is what made the card read
  // as unfinished.
  //
  // Ordering is message-first: the message is the only thing most notifications
  // need to deliver, provenance is context, detail is for when there's more.
  // No internal rules; separation is spacing and weight.
  const clean = (v?: string | null) => v?.trim().replace(/^[·•|,\-\s]+/, '').trim() || null
  const project = clean(t.source?.domainName)
  const tab = clean(t.source?.tabName)
  const showTab = !!tab && tab !== project
  const hasSource = !!(project || tab)
  const provider = useNotificationProvider(t)
  const tabMark = provider ? <ProviderMark provider={provider} className="pm-gap" /> : null
  const navigable = !!(t.source?.domainId || t.source?.tabId)
  const body = distinctBody(t.title, t.detail)
  // The reserved leading slot. Fixed width + fixed gap = one text column.
  const GUTTER = 'w-4 flex-shrink-0 flex justify-center'
  // 433: a secret request's card opens the masked dialog wherever it is clicked. Its body used to navigate to the
  // project and RESOLVE the card while the request stayed pending in main: the bell then had nothing to enter it from.
  const secret = secretAskOf(t)
  const navigate = () => {
    if (secret) {
      enterSecret(secret)
      onDismiss?.(t.id)
      return
    }
    // A judge card opens its viewer: the decision is made there, and the
    // notification stays pending until it is.
    if (t.judge) {
      openDecisions({ cardId: t.judge.cardId })
      dismiss(t.id)
      return
    }
    // Click-through to the originating project/tab. Without it, a stack of
    // "Claude needs you" toasts from 10 panes is unactionable — the user has
    // to alt-tab through them hunting for the right one.
    if (navigable) {
      window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { ...t.source, origin: 'notification' } }))
    }
    onResolve(t.id)
  }
  return (
    <div
      // Grows UPWARD from the bottom-right — the stack is bottom-anchored above
      // the status bar, so extra height goes away from Claude's composer, never
      // over it. Capped against the viewport so a narrow window can't push it
      // off-screen. Severity tints the border for warn/error only: on screen
      // that edge is what separates a failure from "Copied to clipboard" at a
      // glance, and it is the card's own boundary, not an internal rule.
      className={`pointer-events-auto w-[min(400px,calc(100vw-2rem))] bg-[rgb(var(--bg-elev))] border ${s.ring} rounded-[10px] shadow-lg overflow-hidden animate-in fade-in slide-in-from-right-2 duration-200`}
    >
      {/*
        A div, not a <button>, so the dismiss × can be a real button on the same
        row — nested buttons are invalid HTML, which is why × used to be
        absolutely positioned and could never share a right edge with the time.
        Keyboard parity is kept explicitly below.
      */}
      <div
        role={navigable || t.judge || secret ? 'button' : undefined}
        tabIndex={navigable || t.judge || secret ? 0 : undefined}
        onClick={navigate}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            navigate()
          }
        }}
        className={`w-full text-left px-3.5 py-3 transition-colors ${
          navigable
            ? 'hover:bg-[rgb(var(--accent))]/10 cursor-pointer'
            : 'hover:bg-[rgb(var(--bg-panel))]/40'
        }`}
        title={t.judge ? 'Open the judge card' : navigable ? 'Jump to source' : undefined}
      >
        {/* ROW 1 — the message, plus the two right-aligned controls. Time and ×
            sit in one run so they share a right edge by construction. */}
        <div className="flex items-start gap-2">
          {/* Gutter: severity dot, nudged to sit on the message's first line. */}
          <span aria-hidden className={`${GUTTER} pt-[6px]`}>
            <span className={`w-1.5 h-1.5 rounded-full ${s.dot}`} />
          </span>
          <div className="flex-1 min-w-0 text-[13px] font-semibold text-[rgb(var(--fg))] leading-snug break-words line-clamp-2">
            {t.title}
          </div>
          {/* The two right-hand controls live in ONE cluster, centred on the
              message's first line (h-[18px] = 13px at leading-snug). Separately
              positioned, the age floated below the × and the pair read as
              debris; together they share a right edge and a centre line. */}
          <div className="flex-shrink-0 flex items-center gap-1 h-[18px] leading-none">
            {t.createdAt != null && <TimeAgo since={t.createdAt} />}
            <button
              onClick={(e) => {
                e.stopPropagation()
                dismiss(t.id)
              }}
              className="w-5 h-5 flex items-center justify-center rounded text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-panel))]/60 transition-colors text-xs leading-none"
              title={onDismiss ? 'Hide this — it stays in the bell' : 'Dismiss'}
              aria-label="Dismiss toast"
            >
              ×
            </button>
          </div>
        </div>
        {/* ROW 2 — provenance. The project ICON draws into the same gutter the
            dot used, so the project name starts exactly under the message. */}
        {hasSource && (
          <div className="flex items-center gap-2 mt-1 min-w-0 text-[11px] text-[rgb(var(--fg-muted))]">
            <span aria-hidden className={GUTTER}>
              {t.source?.projectIconDataUrl ? (
                <img
                  src={t.source.projectIconDataUrl}
                  alt=""
                  className="w-3.5 h-3.5 rounded-[3px] object-cover"
                />
              ) : t.source?.projectIcon ? (
                <span className="text-[11px] leading-none">{t.source.projectIcon}</span>
              ) : null}
            </span>
            <span className="flex items-center gap-1.5 min-w-0">
              <span className="truncate flex-shrink-0 max-w-[55%]">{!project && tabMark}{project ?? tab}</span>
              {project && showTab && (
                <>
                  {/* ONE separator, owned by the layout — it used to be baked
                      into the tab string as well, hence the "· ·". */}
                  <span aria-hidden className="text-[rgb(var(--fg-faint))] flex-shrink-0">·</span>
                  <span className="truncate text-[rgb(var(--fg-faint))]">{tabMark}{tab}</span>
                </>
              )}
            </span>
          </div>
        )}
        {/* ROW 3 — the detail, when it says something the title doesn't. Empty
            gutter, same text column. Clamped by LINE COUNT
            (-webkit-line-clamp cuts at a whole line; a hand-rolled max-height
            is what leaves a sliver of a cut-off row). Omitted entirely when
            there's nothing to say — no reserved space, no stray gap. */}
        {body && (
          <div className="flex gap-2 mt-1">
            <span aria-hidden className={GUTTER} />
            <div className="flex-1 min-w-0 text-[12px] text-[rgb(var(--fg-muted))] leading-[1.45] break-words line-clamp-3">
              {body}
            </div>
          </div>
        )}
        {/* ROW 4 — a judge card's thumbnail and choices (J1), same text column. */}
        {t.judge && (
          <div className="flex gap-2">
            <span aria-hidden className={GUTTER} />
            <div className="judge-card-row flex-1 min-w-0" data-testid="judge-card-row">
              {t.judge.thumbnail && <span className="judge-card-thumb"><img src={judgeFileUrl(t.judge.thumbnail)} alt="" /></span>}
              <span className="judge-card-choices" aria-label={`Choices: ${t.judge.choices.join(', ')}`}>{t.judge.choices.map((c) => <span key={c}>{c}</span>)}</span>
            </div>
          </div>
        )}
      </div>
      {t.actions && t.actions.length > 0 && (
        <div className="flex items-center justify-end gap-3 px-3.5 pb-3 pt-2.5">
          {t.actions.map((a) => (
            <button
              key={a.action}
              onClick={async (e) => {
                e.stopPropagation()
                if (unlockFromAction(a.action)) { dismiss(t.id); return }
                if (a.action.startsWith('judge:open:')) {
                  // The decision happens in the viewer; the card stays pending
                  // in the bell until main resolves it.
                  openDecisions({ cardId: a.action.slice('judge:open:'.length) })
                  dismiss(t.id)
                  return
                }
                if (a.action.startsWith(SECRET_ENTER_ACTION)) {
                  // 306: the masked dialog decides. Hide the banner only; the card stays in the bell until main
                  // resolves it (set, declined or expired), so "Later" never loses the request.
                  void window.workspace.toastAction({ toastId: t.id, action: a.action }).catch(() => undefined)
                  onDismiss?.(t.id)
                  return
                }
                const origin = a.action === SHOW_AGENT_ACTION ? t.presentation?.showAgent : undefined
                if (origin) {
                  // The originating agent through the existing notification
                  // navigation (Home inspects it in place, keeping drafts). The
                  // request is still open, so hide the banner only; it stays in
                  // the bell until the permission resolves.
                  window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: origin.domainId ?? t.source?.domainId, tabId: origin.tabId ?? t.source?.tabId, paneId: origin.paneId, origin: 'notification' } }))
                  onDismiss?.(t.id)
                  return
                }
                try {
                  await window.workspace.toastAction({
                    toastId: t.id,
                    action: a.action,
                  })
                } catch {
                  /* main isn't required to be listening for every action */
                }
                onResolve(t.id)
              }}
              // Text buttons, no borders or fills: a bordered pill inside the
              // card reads as another internal rule, which is exactly what this
              // pass is removing.
              className={`text-[12px] leading-none transition-colors ${
                a.accent
                  ? 'text-[rgb(var(--accent))] hover:text-[rgb(var(--fg))]'
                  : 'text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]'
              }`}
            >
              {a.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function ToastContainer({
  currentTabId,
  activeDomain,
}: {
  currentTabId?: string | null
  /** The project whose tab is currently on screen. Used to brand renderer-local
   *  toasts (toast()/toastError()) with the active tab's "Project · Tab" label +
   *  icon, so an in-app confirmation names where it came from just like an agent
   *  notification does. */
  activeDomain?: Domain | null
}) {
  // Live = currently flashing cards (rendered exactly as before). The backlog
  // of unresolved sticky notifications lives in the shared notification center
  // so the status bar's bell can count and expand it.
  const [live, setLive] = useState<Toast[]>([])
  const { pending, expanded } = useNotificationState()
  const setExpanded = notificationCenter.setExpanded
  // Mirror for synchronous reads inside the (once-bound) toast listener and
  // the fold timer — those closures can't see fresh state otherwise. The
  // backlog needs no mirror: notificationCenter.getState() is always current.
  const liveRef = useRef<Toast[]>([])
  useEffect(() => { liveRef.current = live }, [live])

  // "Already looking at it" suppression. A "Claude needs you" toast is
  // redundant — even annoying — when the user is already focused on the very
  // pane that raised it (Claude's prompt is right there on screen). We track
  // window focus + the currently-visible tab and (a) drop incoming toasts
  // sourced from that tab, and (b) auto-clear any that arrived while the user
  // was elsewhere once they switch to / refocus that tab. Refs mirror the
  // values so the TOAST_PUSH closure (mounted once) reads fresh state.
  const [focused, setFocused] = useState(() => document.hasFocus())
  const focusedRef = useRef(focused)
  const currentTabIdRef = useRef<string | null | undefined>(currentTabId)
  // Mirror the active project so the once-bound local-toast handler can brand
  // an auto-stamped source with the project's name + icon.
  const activeDomainRef = useRef<Domain | null | undefined>(activeDomain)
  useEffect(() => { focusedRef.current = focused }, [focused])
  useEffect(() => { currentTabIdRef.current = currentTabId }, [currentTabId])
  useEffect(() => { activeDomainRef.current = activeDomain }, [activeDomain])
  useEffect(() => {
    const onFocus = () => setFocused(true)
    const onBlur = () => setFocused(false)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
    }
  }, [])
  // Being on (or refocusing) the source tab means the notification is FULLY
  // handled — the prompt is on screen. Clear it from BOTH the live cards and
  // the bell backlog, so acknowledging a "Claude needs you" (clicking its
  // toast → landing on the tab, or just switching there) doesn't leave a
  // stale count sitting in the bell. Scoped to sticky ("Claude needs you")
  // so the auto-tab-stamped "Copied"/"Saved" flashes aren't swept.
  // Not an explicit escalation (222): the agent has already moved on, so its ask
  // is not on screen in that pane — it stays until the founder acts on it.
  // 362 r2 (the agent): nor an ask main tied to an agent's PANE. Looking at a tab
  // answers nothing (a split shows another pane's ask nowhere, and a muted or
  // look-away ask is still open); only its answer, or the agent no longer
  // waiting, resolves it (main: resolveAttentionKey), or he clears it himself.
  useEffect(() => {
    if (!focused || !currentTabId) return
    const isSticky = (t: Toast) => (t.ttlMs ?? 5000) === 0
    // A component opened for him is the exception (222): its tab on screen IS him seeing it, the answer it asks for.
    // K1: a pane's notice by the shared rule (shared/notice-pane.ts): Workspace's "moved and is waiting" names its pane in
    // `source` only, and looking at its tab says carry on to nobody.
    const paneAsk = (t: Pick<Toast, 'agentNotice' | 'source'>) => !!noticePaneId(t) && t.agentNotice?.sourceEvent !== COMPONENT_FOR_HUMAN_EVENT
    const matches = (t: Toast) => isSticky(t) && t.source?.tabId === currentTabId && !isEscalation(t) && !paneAsk(t)
    setLive((curr) => (curr.some(matches) ? curr.filter((t) => !matches(t)) : curr))
    // Everything in the backlog is sticky by construction, so the tab match is
    // the only test that matters there.
    notificationCenter.resolveWhere((n) => n.source?.tabId === currentTabId && !isEscalation(n) && !paneAsk(n))
  }, [focused, currentTabId])

  // 297 r2 (F2): tell main when he dismisses or clears an agent's ask, so its pane's next ask alerts instead of being
  // folded into a card he no longer has. Over the existing TOAST_ACTION channel (toast.ts registers the prefix).
  useEffect(() => notificationCenter.onDismissed((n) => {
    void window.workspace?.toastAction?.({ toastId: n.id, action: `${FOUNDER_ALERT_DISMISSED}${n.attentionKey}` })?.catch?.(() => undefined)
  }), [])

  useEffect(() => {
    const appendToast = (raw: Toast) => {
      // 362 r4: he looked away from that pane. Needs you as it is NOW is the source of truth: every ask of that pane still
      // pending and still muted (not yet alerted) alerts once: unmuted, one sound, its card flashes (the newest few; the
      // rest are in the bell, alerted), and main hears which, for the OS banner when he is away from the window. Asks
      // answered or cleared are gone from pending, so they never alert.
      if (raw.lookAwayPane) {
        // 671: a calm ask (its agent reported it was not blocked) is never alerted, here or anywhere: it waits to be found.
        const open = notificationCenter.getState().pending.filter(n => n.muted && !n.calm && n.agentNotice?.paneId === raw.lookAwayPane && promptNeedsYou(n))
        if (!open.length) return
        for (const n of open) if (n.attentionKey) notificationCenter.unmute(n.attentionKey)
        playNotificationSound()
        const cards: Toast[] = open.slice(-LOOK_AWAY_CARDS).map(n => ({ ...n, muted: false, ttlMs: 0 }))
        const ids = new Set(cards.map(c => c.id))
        setLive((curr) => [...curr.filter(t => !ids.has(t.id)), ...cards])
        setTimeout(() => { setLive((curr) => curr.filter((t) => !ids.has(t.id))) }, FOLD_FLASH_MS)
        try {
          window.workspace?.reportLookAwayAlerted?.({ paneId: raw.lookAwayPane, requestId: raw.id, asks: open.map(n => ({
            attentionKey: n.attentionKey, title: n.title, detail: n.detail, severity: n.severity, source: n.source,
            judge: n.judge ? { cardId: n.judge.cardId, version: n.judge.version } : undefined })) })
        } catch { /* the in-app alert stands */ }
        return
      }
      if (raw.resolvedAttentionKey) {
        notificationCenter.resolveWaiting(raw.resolvedAttentionKey)
        setLive(prev => prev.filter(n => n.attentionKey !== raw.resolvedAttentionKey))
        return
      }
      // Anchor the "time ago" label to the true send time. Both sender paths
      // stamp createdAt; fall back to arrival time only if one didn't.
      const payload: Toast = { ...raw, createdAt: raw.createdAt ?? Date.now() }
      // 297 r2: main folded an exact repeat into the card it believes is on his screen. If that card is gone (he cleared it
      // while the repeat was in flight), the repeat is news again: it falls through and alerts like any new ask.
      const heldRepeatLost = payload.noFlash && !!payload.attentionKey &&
        !notificationCenter.getState().pending.some(n => n.attentionKey === payload.attentionKey)
      if (heldRepeatLost) {
        payload.updateOnly = payload.noFlash = undefined
        // A flash still fading out for the record he cleared must not swallow it as an identical card (the dedup below).
        const gone = (t: Toast) => t.attentionKey !== payload.attentionKey
        liveRef.current = liveRef.current.filter(gone)
        setLive((curr) => curr.filter(gone))
      }
      // 671 r2: an update for a row that is calm, arriving loud (its agent blocked on the ask again), is news: it goes on to
      // retire the calm row and alert below, never folded into the "No alert" row.
      const calmRowTurnsLoud = !!payload.attentionKey && !payload.muted && !payload.calm &&
        notificationCenter.getState().pending.some(n => n.attentionKey === payload.attentionKey && !!n.calm)
      if (calmRowTurnsLoud) payload.updateOnly = payload.noFlash = undefined
      if (payload.updateOnly && payload.attentionKey) {
        notificationCenter.updateAttention(payload.attentionKey, payload)
        setLive(prev => prev.map(n => n.attentionKey === payload.attentionKey ? { ...n, title:payload.title, detail:payload.detail, presentation:payload.presentation ?? n.presentation, actions:payload.actions ?? n.actions } : n))
        return
      }
      // Quiet, or addressed to someone else: record it, never flash it.
      //
      // `waitingFor` is main saying this request is a lead's, or that it could
      // not work out whose. Keeping such a notice off the bell while still
      // flashing a card over the terminal would fix the count and leave the
      // interruption, which is the half the founder actually complained about.
      // An unknown one is deliberately NOT quiet upstream, so it has to be
      // caught here too.
      //
      // NOTE: until the delegated audit view lands (its own patch — it is a new
      // visible surface and needs a judge card), such a notice is recorded in
      // `waiting` and `history` with NO reader. An unresolved request is
      // therefore silent, not merely quiet. That is the deliberate trade for
      // shipping the leak fix on its own; see the DELIVERED note.
      if (payload.quiet || payload.waitingFor) {
        notificationCenter.record({ ...payload, createdAt: payload.createdAt!, pending: false })
        return
      }
      const isSticky = (payload.ttlMs ?? 5000) === 0
      // 362: main muted it (about the pane he is looking at, window focused): record it where it belongs (Needs you,
      // history) with no card and no sound. A repeat of one already recorded updates it in place.
      if (payload.muted) {
        if (payload.attentionKey && notificationCenter.getState().pending.some(n => n.attentionKey === payload.attentionKey)) {
          // 671 r1: the update says whether it is calm, so a calm replacement is never alerted on look-away and a muted ask
          // that replaces a calm one is.
          notificationCenter.updateAttention(payload.attentionKey, { ...payload, calm: payload.calm })
          return
        }
        notificationCenter.record({
          agentNotice: payload.agentNotice, attention: payload.attention, presentation: payload.presentation, intendedResponder: payload.intendedResponder,
          attentionKey: payload.attentionKey, coordinatorSessionId: payload.coordinatorSessionId, id: payload.id,
          severity: payload.severity, title: payload.title, detail: payload.detail, actions: payload.actions,
          createdAt: payload.createdAt ?? Date.now(), pending: isSticky, muted: true, source: payload.source, judge: payload.judge,
          ...(payload.calm ? { calm: payload.calm } : {}), ...(payload.askSource ? { askSource: payload.askSource } : {}),
        })
        return
      }
      // Suppress a toast the user is already looking at: focused on the exact
      // tab it came from. Skips the card AND the sound. Scoped to STICKY toasts
      // ("Claude needs you" et al) — those are redundant when the prompt is
      // already on screen. Non-sticky confirmations are now auto-stamped with
      // the active tab for labeling (see localHandler); they'd all match the
      // current tab, so suppressing them would swallow every "Copied"/"Saved"
      // toast. They flash briefly and vanish regardless.
      const srcKey = payload.source?.tabId ?? payload.source?.domainId
      // 362: a notice main can tie to an agent's pane is main's to mute, by PANE (above); this tab-wide drop is for the
      // rest only. It used to drop such an ask outright (no Needs-you row), and another pane's ask in a split with it.
      if (
        isSticky && !isEscalation(payload) && !noticePaneId(payload) &&
        isToastForVisibleTab(payload.source?.tabId, focusedRef.current, currentTabIdRef.current)
      ) {
        // You're already on the tab it came from — the prompt is right there,
        // so drop the notification entirely (no card, no beep, no bell count).
        // Its hook re-fires every prompt cycle; folding each into the bell just
        // made a stale count pile up on the very tab you're looking at.
        return
      }
      // Sticky-escalation dedup: keep at most one sticky ("Claude needs you")
      // card per source tab/domain so a tab's repeated Notification hooks don't
      // flood the stack. Checked against BOTH the live cards and the backlog —
      // otherwise a source whose card already stopped flashing would let every
      // repeat hook through and bloat the badge. Skip BOTH the
      // card and the sound when deduped (the sound otherwise floods even when
      // capped). Dismissing / resolving the existing one lets the next through.
      //
      // A DIFFERENT title SUPERSEDES rather than being dropped (from an earlier contributor’s
      // f643e79, the one part of it main didn't already have). A pane's state
      // changes: "Claude needs you" becomes "Claude asked you something" when
      // the turn ends on a question. Both are sticky and share a source, so the
      // plain dedup threw the NEW one away and left the stale card standing —
      // the bell then described a state the pane had already left. Identical
      // repeats still collapse to one card, which is what the dedup is for.
      if (isSticky && srcKey) {
        const sameSource = [...liveRef.current, ...notificationCenter.getState().pending].filter(
          (t) => (t.source?.tabId ?? t.source?.domainId) === srcKey &&
            (payload.attentionKey ? t.attentionKey === payload.attentionKey : !t.attentionKey),
        )
        // 671 r1: a calm row is not the same news as the same ask arriving loud (its agent is now blocked on it): it retires
        // and the ask alerts, sound and card.
        // r3: when the pending row is calm, a card of the same ask still flashing from before is stale too.
        const rowIsCalm = !!payload.attentionKey && notificationCenter.getState().pending.some(n => n.attentionKey === payload.attentionKey && !!n.calm)
        const stale = sameSource.filter((t) => stableTitleKey(t.title) !== stableTitleKey(payload.title) || ((!!t.calm || rowIsCalm) && !payload.muted && !payload.calm))
        if (sameSource.length > stale.length) {
          if (payload.attentionKey) {
            notificationCenter.updateAttention(payload.attentionKey, payload)
            setLive(prev=>prev.map(n=>n.attentionKey===payload.attentionKey?{...n,detail:payload.detail}:n))
          }
          return
        }
        // Only a changed title reaches here: retire the old cards and let the
        // new state through, sound included — it is news.
        for (const t of stale) {
          setLive((curr) => curr.filter((c) => c.id !== t.id))
          notificationCenter.resolve(t.id)
        }
      }
      // 297: an ask main held to the record (same pane, an open ask already flashed) gets no sound and no card below.
      if (!payload.noFlash && !payload.silent) playNotificationSound()
      // Record it centrally BEFORE it flashes, so the status bar reflects it
      // the moment it arrives — a routine "done" notice reaches the bar even
      // though its card vanishes in five seconds.
      notificationCenter.record({
        agentNotice: payload.agentNotice,
        attention: payload.attention,
        presentation: payload.presentation,
        waitingFor: payload.waitingFor,
        intendedResponder: payload.intendedResponder,
        attentionKey: payload.attentionKey,
        coordinatorSessionId: payload.coordinatorSessionId,
        id: payload.id,
        severity: payload.severity,
        title: payload.title,
        detail: payload.detail,
        actions: payload.actions,
        createdAt: payload.createdAt ?? Date.now(),
        pending: isSticky,
        source: payload.source,
        judge: payload.judge,
        ...(payload.askSource ? { askSource: payload.askSource } : {}),
      })
      if (payload.noFlash) return
      const ttl = payload.ttlMs ?? 5000
      if (ttl > 0) {
        // Non-sticky: flash then vanish, exactly as before. Never folded.
        setLive((curr) => [...curr, payload])
        setTimeout(() => {
          setLive((curr) => curr.filter((t) => t.id !== payload.id))
        }, ttl)
      } else {
        // Sticky: flash for the fold window, then drop the card — the entry
        // stays in the notification center, so it's still counted by the bell
        // and still shown when the stack is expanded. The flash lands at the
        // BOTTOM of the stack — below any already-folded (older) notifications
        // — so newer ones are always lowest and older ones stay higher. If it
        // was resolved during the flash (clicked / source tab viewed /
        // dismissed) it's already gone from both lists and this is a no-op.
        setLive((curr) => [...curr, payload])
        setTimeout(() => {
          setLive((curr) => curr.filter((t) => t.id !== payload.id))
        }, FOLD_FLASH_MS)
      }
    }
    // Source 1: main-process broadcasts (claude hooks, restore failures, ...)
    const unsub = window.workspace.onToast(appendToast)
    // Source 2: renderer-local emissions from src/renderer/lib/toast.ts.
    // These bypass the main-process notification-pref filtering that governs
    // main broadcasts (source 1), so apply muteAll / minSeverity here too —
    // otherwise "Mute all" still let in-app toast()/toastError() calls show and
    // beep. Only the local path is filtered; main toasts are already filtered
    // in main, so we don't risk over-dropping them.
    const SEVERITY_RANK: Record<Severity, number> = { info: 0, warn: 1, error: 2 }
    const localHandler = async (e: Event) => {
      const payload = (e as CustomEvent<Toast>).detail
      try {
        const { notifications: n } = await window.workspace.settings.get()
        if (n.muteAll || SEVERITY_RANK[payload.severity] < SEVERITY_RANK[n.minSeverity]) return
      } catch {
        /* prefs unavailable — fall through and show the toast */
      }
      // Auto-stamp the active tab so an in-app toast names where it came from,
      // matching agent notifications' "Project · Tab" label. Only when the
      // caller didn't set an explicit source and there's an active tab to
      // attribute it to (global toasts fired with no tab on screen stay bare).
      let toShow = payload
      if (!payload.source?.tabId) {
        const tabId = currentTabIdRef.current
        if (tabId) {
          const tab = useTerminalStore.getState().tabs[tabId]
          const dom = activeDomainRef.current
          // Only borrow the project's name/icon when it actually owns this tab,
          // so a toast never reads as coming from the wrong project.
          const domMatches = !!dom && !!tab && dom.id === tab.domainId
          toShow = {
            ...payload,
            source: {
              ...payload.source,
              tabId,
              tabName: tab?.title,
              domainId: payload.source?.domainId ?? tab?.domainId ?? undefined,
              domainName: domMatches ? dom!.name : undefined,
              projectIcon: domMatches ? (dom!.icon ?? undefined) : undefined,
              projectIconDataUrl: domMatches ? (dom!.iconDataUrl ?? undefined) : undefined,
            },
          }
        }
      }
      appendToast(toShow)
    }
    window.addEventListener('workspace-local-toast', localHandler)
    return () => {
      unsub()
      window.removeEventListener('workspace-local-toast', localHandler)
    }
  }, [])

  // Resolve a notification: drop it from both the live stack and the backlog.
  // Gone from the bell count for good. This is the ACTED-ON path — clicking
  // through to the source tab, pressing an action button, or clearing it from
  // the notification center panel.
  const resolve = (id: string) => {
    setLive((curr) => curr.filter((t) => t.id !== id))
    notificationCenter.resolve(id)
  }

  /**
   * Dismiss the CARD only — the notification stays in the backlog.
   *
   * The × on a flashing card used to call `resolve`, which meant swatting a
   * banner away discarded the notification behind it. A "Claude needs you" from
   * another tab would arrive while you were working, you'd flick it off to see
   * what it was covering, and nothing would remember that tab still wanted you.
   *
   * That conflates two different acts. Dismissing a BANNER means "not now, get
   * off my screen"; clearing it from the notification CENTER means "I'm done
   * with this". Every notification surface worth copying separates them, and
   * only the second one is destructive. So the flash card gets this, and the
   * panel's card keeps `resolve` — clearing from the center is the deliberate
   * act, made in the place that exists to show you what's outstanding.
   *
   * Non-sticky toasts ("Copied", "Saved") never enter the backlog, so for them
   * this is identical to the old behaviour.
   */
  const dismissCard = (id: string) => {
    // 297 r2 (F2): he sent the card away, so main must not fold this pane's next repeat into it.
    const card = liveRef.current.find((t) => t.id === id)
    if (card) notificationCenter.cardDismissed(card)
    setLive((curr) => curr.filter((t) => t.id !== id))
  }

  // Nothing left in the backlog → collapse.
  useEffect(() => {
    if (expanded && pending.length === 0) setExpanded(false)
  }, [expanded, pending.length, setExpanded])

  // Click away collapses the expanded panel. The status bar's bell is exempt:
  // it toggles on click, and a mousedown-collapse landing first would leave it
  // permanently unable to close the panel.
  const panelRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!expanded) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (target?.closest?.('[data-notification-bell]')) return
      if (panelRef.current && !panelRef.current.contains(target as Node)) {
        setExpanded(false)
      }
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [expanded, setExpanded])

  // A backlog entry still flashing as a live card must not also render from the
  // backlog — it's one notification, recorded centrally the moment it arrives.
  const backlog = pending.filter((n) => !live.some((l) => l.id === n.id))
  // 225: the stack is movable and tuckable; its spot is remembered per display size.
  const stackPos = useStackPosition()
  const newest = [...pending, ...live].reduce<Toast | undefined>((a, t) => (!a || (t.createdAt ?? 0) >= (a.createdAt ?? 0) ? t : a), undefined)

  // Nothing to show → render nothing. The bell itself now lives in the status
  // bar, so this component contributes exactly zero pixels when idle. A tucked
  // stack keeps its tab while anything is outstanding or flashing.
  const tuckedTab = !!stackPos.pos.tucked && (pending.length > 0 || live.length > 0)
  if (!tuckedTab && live.length === 0 && (!expanded || backlog.length === 0)) return null

  return (
    <>
      {/* One bottom-right column, bottom-anchored, holds everything in a single
          chronological stack: oldest on top, newest at the bottom. Backlog
          cards (older, already flashed) sit above the live flashes (newer), so
          a fresh notification always lands at the bottom of the stack, never on
          top of ones you're already reading.

          Anchored ABOVE the status bar (never over it): the bar is the surface
          that's guaranteed not to cover the terminal, so the cards must not
          cover the bar in turn. */}
      {/* 225: wherever the human moved it (default: bottom-right, above the bar). */}
      <MovableStack {...stackPos} panelRef={panelRef} bottomInset={STATUS_BAR_HEIGHT_PX} count={pending.length} newest={newest?.title}
        onUntuck={() => { if (live.length === 0 && backlog.length > 0) setExpanded(true) }}>
        {/* Backlog cards (older) — shown only when expanded, above the flashes.
            These ARE the notification center, so their × clears for good. */}
        {expanded &&
          backlog.map((t) => <ToastCard key={t.id} t={t} onResolve={resolve} />)}
        {/* Live flashing cards (newer) — always shown, below the backlog stack.
            Their × dismisses the banner and leaves the entry in the bell; the
            notification outlives the glance you gave it. */}
        {live.map((t) => (
          <ToastCard key={t.id} t={t} onDismiss={dismissCard} onResolve={resolve} />
        ))}
      </MovableStack>
    </>
  )
}
