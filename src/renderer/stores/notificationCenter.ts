import type { AgentNotice, IntendedResponder } from '../../shared/agent-notification-policy'
import type { NotificationPresentation } from '../../shared/agent-notice-presentation'
import { useSyncExternalStore } from 'react'
import { awakeNow, type Asleep } from '../../shared/awake-age'
import { asleepMs } from './sleepSpans'

/**
 * The workspace's single record of "what has the system told me".
 *
 * Two surfaces read it:
 *   - ToastContainer — the transient cards + the expandable backlog stack.
 *   - StatusBar — the always-on bottom strip: one line for a transient notice,
 *     the Needs-you count chip and the backlog opener (275 r3).
 *
 * It lives outside React (same useSyncExternalStore idiom as the agent-count
 * store in ActiveAgentsPill) so both surfaces see one truth without either
 * owning the other. Before this, the backlog lived in ToastContainer's local
 * state, which is why the count could only ever be shown floating over the
 * terminal — exactly on top of Claude's composer.
 */

export type NotificationSeverity = 'info' | 'warn' | 'error'

export interface NotificationSource {
  domainId?: string
  tabId?: string
  /** 222: the pane to land on (a component opened for the human). */
  paneId?: string
  tabName?: string
  domainName?: string
  /** Project's emoji/char icon (resolved main-side by pushToast). */
  projectIcon?: string
  /** Project's image icon as a data: URL (resolved main-side by pushToast). */
  projectIconDataUrl?: string
}

export interface NotificationAction {
  label: string
  action: string
  accent?: boolean
}

export interface WorkspaceNotification {
  id: string
  severity: NotificationSeverity
  title: string
  detail?: string
  /** Action buttons the card renders (e.g. "Restart now"). Carried here so a
   *  notification stays actionable after it folds into the backlog. */
  actions?: NotificationAction[]
  /** True wall-clock send time, stamped by the producer. */
  createdAt: number
  /**
   * Sticky notifications (ttlMs === 0 — "Claude needs you") stay PENDING until
   * the user deals with them: they carry the bell count and outrank everything
   * on the bar's line. Transient confirmations ("Copied", "Build finished")
   * are recorded but never pending — they show on the line and fade from the
   * count entirely, which is the whole point of demoting routine notices to
   * the bar instead of stacking them over the composer.
   */
  pending: boolean
  intendedResponder?: IntendedResponder
  waitingFor?: 'lead' | 'unknown'
  attention?: { admission?: string; class?: string; channel?: string; rule: string; why: string; mode?: string }
  attentionKey?: string
  updateOnly?: boolean
  resolvedAttentionKey?: string
  resolvedAt?: number
  /** Retain exact native/graph origin for projections; titles are not ownership. */
  agentNotice?: AgentNotice
  /** Main-owned origin/action presentation for actionable agent notices. */
  presentation?: NotificationPresentation
  quiet?: boolean
  /** 362: it arrived about the pane he was looking at: recorded (Needs you, history) without a card or a sound. Viewing
   *  its tab never sweeps it; main alerts it once if it is still open when he looks away. */
  muted?: boolean
  /** 671: main's `calm` (an ask it inferred from the agent's words while the agent's own OSC 7501 report said it was not
   *  blocked: `osc7501:<state>`). Recorded muted, and look-away never alerts it: it is in Needs you only to be found. */
  calm?: string
  /** 671 r1 (D3): main's `askSource`: where an agent's ask came from (its row says so, `askSourceWords`). */
  askSource?: 'prompt' | 'last-message' | 'declared'
  /** N1 r3: the newest toast id of the ask this row shows. A repeat or a newer question refreshes the row in place and
   *  keeps the row's own `id`; main closes an ask only by an id that is that ask (toast.ts `askCardIds`), so Discard
   *  sends this one. Absent: the row's `id` is it. */
  askId?: string
  coordinatorSessionId?: string
  source?: NotificationSource
  /** A judge card behind this notification (J1): thumbnail + choices on the
   *  card, and the click opens the viewer instead of navigating. */
  judge?: { cardId: string; version: number; thumbnail?: string; choices: string[] }
}

export interface NotificationState {
  /** Bounded audit trail, including quiet delegated notices. */
  history?: WorkspaceNotification[]
  /** Unresolved non-human requests; separate from Needs you / bell count. */
  waiting?: WorkspaceNotification[]
  /** Unresolved sticky notifications, oldest first. */
  pending: WorkspaceNotification[]
  /** Most recent notification of ANY kind — the bar's fallback line. */
  latest: WorkspaceNotification | null
  /** Whether the backlog stack is expanded (the bell's toggle). */
  expanded: boolean
}

const SEVERITY_RANK: Record<NotificationSeverity, number> = { info: 0, warn: 1, error: 2 }

/**
 * How long a notification stays newsworthy.
 *
 * A 12-hour-old "Claude needs you" is residue, not news — and worse, it is a
 * PAST EVENT masquerading as CURRENT STATE. If that pane is still blocked, the
 * blocked COUNT says so: it is derived from live PTY state, updates every 2s,
 * and is clickable. A notification only ever means "this happened once".
 *
 * Two hours is long enough to survive lunch and short enough that nothing on
 * the bar is ever stale by the time you read it.
 */
export const NOTIFICATION_STALE_AFTER_MS = 2 * 60 * 60 * 1000

/** Past its lifetime — never shown, and swept from the backlog. An explicit
 *  escalation (workspace.tasks.escalate, a stopped agent, a Look-at item) has
 *  none: it stays until the founder acts on it, overnight included (222 r2 F1).
 *  431: the lifetime is time AWAKE. A sleep longer than it used to sweep every item within seconds of the wake, unseen;
 *  the sleep inside an item's life is not counted (the label beside it still says its real age). */
export function isStale(
  n: Pick<WorkspaceNotification, 'createdAt'> & { agentNotice?: Pick<NonNullable<WorkspaceNotification['agentNotice']>, 'humanRequest'> },
  now: number,
  maxAgeMs: number = NOTIFICATION_STALE_AFTER_MS,
  asleep: Asleep = asleepMs,
): boolean {
  if (n.agentNotice?.humanRequest?.basis === 'explicit-escalation') return false
  return awakeNow(asleep, n.createdAt, now) - n.createdAt >= maxAgeMs
}

/**
 * What the status bar shows: the most severe unresolved notification (newest
 * wins a tie), else the last thing that happened. Pure so the ranking is
 * testable without a DOM.
 */
export function pickBarNotification(
  state: NotificationState,
  now: number = Date.now(),
  maxAgeMs: number = NOTIFICATION_STALE_AFTER_MS,
  /** Drop a notification outright — used for ones CONTRADICTED by live state,
   *  and for ones about the pane the human is already looking at. Applied
   *  before ranking, so a suppressed entry doesn't hide a valid one behind it. */
  suppress: (n: WorkspaceNotification) => boolean = () => false,
): WorkspaceNotification | null {
  // Live output/inspection is not resolution of a recorded request. Only the
  // exact completion/action path removes it. Generic past notices keep the
  // existing presentation suppression behavior.
  // A delegated notice (`waitingFor`) never reaches this function any more — it
  // is not `latest` and never `pending` — so the exemption is for a recorded
  // HUMAN request only. It used to include `n.waitingFor`, which made a
  // lead-addressed item the one thing live state could not clear off the bar.
  const hidden = (n: WorkspaceNotification) => !(n.attentionKey && n.intendedResponder && n.pending) && suppress(n)
  const fresh = state.pending.filter((n) => !isStale(n, now, maxAgeMs) && !hidden(n))
  if (fresh.length === 0) {
    const l = state.latest
    return l && !isStale(l, now, maxAgeMs) && !hidden(l) ? l : null
  }
  let best = fresh[0]
  for (const n of fresh) {
    const bySeverity = SEVERITY_RANK[n.severity] - SEVERITY_RANK[best.severity]
    if (bySeverity > 0 || (bySeverity === 0 && n.createdAt > best.createdAt)) best = n
  }
  return best
}

/**
 * 275 (founder, 1 Oct): the status bar never carries a needs-you item's TEXT — no item, no agent name, no ticker; it
 * shows a count chip that opens Needs you (views/home/needs-you.ts). 275 r3 (PM): its text line carries no agent notice
 * at all (no agent names, no project names; those live in toasts and Work) and nothing sticky: only a transient system
 * notice ("Copied", "Build finished").
 */
export function isAgentNotice(n: Pick<WorkspaceNotification, 'agentNotice' | 'presentation' | 'coordinatorSessionId' | 'source'>): boolean {
  return !!(n.agentNotice || n.presentation || n.coordinatorSessionId || n.source?.paneId)
}

/** The status bar's text line under the 275 rule: `pickBarNotification` over the transient, non-agent notices only. */
export function pickBarLine(
  state: NotificationState,
  now: number = Date.now(),
  maxAgeMs: number = NOTIFICATION_STALE_AFTER_MS,
  suppress: (n: WorkspaceNotification) => boolean = () => false,
): WorkspaceNotification | null {
  const line = pickBarNotification({ ...state, pending: [] }, now, maxAgeMs, suppress)
  return line && !line.pending && !isAgentNotice(line) ? line : null
}

/**
 * 275 r3 (PM): sticky notices that are NOT Needs-you items ("Update ready — Restart now", digests, Capacity, "Graph …
 * stopped") fold out of the toast stack after their flash; the bar's quiet backlog opener (an icon with this count, no
 * text) is their way back. `needsYou` is Needs you's own rule (home-work-model `promptNeedsYou`), passed in so this
 * store stays free of view code.
 */
export function backlogCount(
  state: NotificationState,
  needsYou: (n: WorkspaceNotification) => boolean,
  now: number = Date.now(),
  maxAgeMs: number = NOTIFICATION_STALE_AFTER_MS,
): number {
  return state.pending.filter((n) => !isStale(n, now, maxAgeMs) && !needsYou(n)).length
}

/**
 * The delegated audit trail: every notice main addressed to someone other than
 * the human at this workspace, newest first.
 *
 * This is the other half of the rule in `record`. Keeping a lead's request off
 * the founder's bar is only honest if it is still readable SOMEWHERE — and an
 * `unknown` especially, because "we could not work out who this is for" is a
 * real fault the founder may want to chase. It says so here, as `unresolved`,
 * instead of arriving as a "Needs you".
 *
 * Pure, and stale-swept on the same clock as everything else, so a delegated
 * item cannot sit in the audit view pretending to be current either.
 */
export interface DelegatedAuditItem {
  notification: WorkspaceNotification
  /** `lead`: a recipient was recorded. `unresolved`: none could be resolved. */
  state: 'lead' | 'unresolved'
  /** The recorded lead's live session, when there is one. */
  leadSessionId?: string
}

export function delegatedAudit(
  state: NotificationState,
  now: number = Date.now(),
  maxAgeMs: number = NOTIFICATION_STALE_AFTER_MS,
): { items: DelegatedAuditItem[]; unresolved: number } {
  const items: DelegatedAuditItem[] = []
  for (const n of state.waiting ?? []) {
    if (isStale(n, now, maxAgeMs)) continue
    const responder = n.intendedResponder
    const lead = n.waitingFor === 'lead' && responder?.kind === 'lead' ? responder.sessionId : undefined
    items.push({ notification: n, state: lead ? 'lead' : 'unresolved', leadSessionId: lead })
  }
  items.reverse()
  return { items, unresolved: items.filter((i) => i.state === 'unresolved').length }
}

const EMPTY: NotificationState = { pending: [], latest: null, expanded: false }

let state: NotificationState = EMPTY
const listeners = new Set<() => void>()
/** 297 r2 (F2): who hears that the founder dismissed or cleared an agent's ask (ToastContainer tells main). */
const dismissListeners = new Set<(n: WorkspaceNotification) => void>()
function dismissed(items: Array<WorkspaceNotification | undefined>): void {
  for (const n of items) if (n?.attentionKey && n.agentNotice?.kind === 'question') for (const l of dismissListeners) l(n)
}

function set(next: NotificationState): void {
  if (next === state) return
  state = next
  for (const l of listeners) l()
}

export const notificationCenter = {
  getState: (): NotificationState => state,

  /** Update a repeated prompt in place without creating a second alert/history item. */
  updateAttention(key: string, n: Partial<WorkspaceNotification>): void {
    const refresh = (old: WorkspaceNotification) => old.attentionKey === key
      ? { ...old, title: n.title ?? old.title, detail: n.detail ?? old.detail, presentation: n.presentation ?? old.presentation, actions: n.actions ?? old.actions,
          // 671 r1: an update that says whether it is calm (the muted path always does) sets it, either way.
          ...('calm' in n ? { calm: n.calm } : {}), ...('askSource' in n ? { askSource: n.askSource } : {}),
          // N1 r3: the row now shows THIS question: its id is the one Discard names.
          ...(n.id && n.agentNotice?.kind === 'question' ? { askId: n.id } : {}),
          // 375 r2: main moved the ask (its asker cannot be resumed): the card now names who takes the answer.
          // 438: a failing monitor's repeat carries its row's new count and last time.
          ...((n.agentNotice?.askerRecovery || n.agentNotice?.monitor) && old.agentNotice ? { agentNotice: { ...old.agentNotice,
            ...(n.agentNotice.askerRecovery ? { askerRecovery: n.agentNotice.askerRecovery } : {}), ...(n.agentNotice.monitor ? { monitor: n.agentNotice.monitor } : {}) } } : {}) } : old
    set({ ...state, pending: state.pending.map(refresh), waiting: state.waiting?.map(refresh),
      latest: state.latest ? refresh(state.latest) : state.latest, history: state.history?.map(refresh) })
  },

  /** 362: main alerted a muted ask he looked away from: it is an ordinary open item from now on. */
  unmute(key: string): void {
    const plain = (n: WorkspaceNotification) => n.attentionKey === key && n.muted ? { ...n, muted: false } : n
    if (!state.pending.some(n => n.attentionKey === key && n.muted)) return
    set({ ...state, pending: state.pending.map(plain), history: state.history?.map(plain), latest: state.latest ? plain(state.latest) : state.latest })
  },

  /**
   * 297 r2 (F2): hear the founder dismissing (the card's ×) or clearing (`resolve`, `resolveWhere`) an agent's ask. Main
   * folds a pane's exact repeat into the card still on his screen; once he has sent that card away, the repeat must alert.
   */
  onDismissed(cb: (n: WorkspaceNotification) => void): () => void {
    dismissListeners.add(cb)
    return () => { dismissListeners.delete(cb) }
  },

  /** The flash card's × (ToastContainer.dismissCard): the record stays in the backlog, but he sent the card away. */
  cardDismissed(n: Pick<WorkspaceNotification, 'attentionKey' | 'agentNotice'> & { id?: string }): void {
    dismissed([n as WorkspaceNotification])
  },

  subscribe(cb: () => void): () => void {
    listeners.add(cb)
    return () => {
      listeners.delete(cb)
    }
  },

  /**
   * Record an incoming notification. Sticky ones join the pending backlog.
   *
   * ONE RULE decides whether the human at this workspace ever sees it:
   * a notice is theirs only when it is not quiet AND carries no `waitingFor`.
   *
   * `waitingFor` is main's statement that this request is addressed to someone
   * else — a recorded lead, or nobody it could resolve. Such a notice is still
   * recorded, in `waiting` (the delegated audit trail) and `history`, and main
   * delivers it to the lead's own pane. What it must never do is become
   * `latest` or `pending`, because those two are the founder's surfaces: the
   * status bar's line and the bell. Before this, a QUIET lead-addressed notice
   * was still promoted to `latest`, so "Waiting for lead · BirdBite BigLead"
   * and an agent's own question to its lead both landed on the founder's bar —
   * the whole of "why are agents still notifying me directly".
   */
  record(n: WorkspaceNotification): void {
    const delegated = !!n.waitingFor
    const pending = n.pending && !delegated
      ? state.pending.some((p) => p.id === n.id)
        ? state.pending
        : [...state.pending, n]
      : state.pending
    const key = n.attentionKey ?? n.id
    // A pane-wide attention key is shared by everything that pane ever says,
    // routine progress included. Only another REQUEST is a new state of the one
    // being tracked — a "Claude done" from the same pane used to evict the open
    // delegated entry and put nothing in its place, quietly emptying the audit
    // trail this rule exists to keep.
    const supersedes = delegated || (n.agentNotice?.kind ?? 'routine') !== 'routine'
    const waiting = supersedes
      ? (state.waiting ?? []).filter(w => (w.attentionKey ?? w.id) !== key)
      : (state.waiting ?? [])
    if (delegated) waiting.push(n)
    set({ ...state, pending, waiting: waiting.slice(-500), latest: n.quiet || delegated ? state.latest : n, history: [...(state.history ?? []), n].slice(-500) })
  },

  /** Explicit resolution from evidence/action, never merely viewing a worker. */
  resolveWaiting(attentionKey: string): void {
    const waiting = (state.waiting ?? []).filter(n => n.attentionKey !== attentionKey)
    const history = state.history?.map(n => n.attentionKey === attentionKey ? { ...n, pending: false, resolvedAt: Date.now() } : n)
    set({ ...state, history, waiting, pending: state.pending.filter(n => n.attentionKey !== attentionKey), latest: state.latest?.attentionKey === attentionKey ? null : state.latest })
  },

  /** The user dealt with it (clicked, dismissed, or acted on it). */
  resolve(id: string): void {
    dismissed([state.pending.find(n => n.id === id) ?? state.history?.find(n => n.id === id && n.pending && !n.resolvedAt)])
    const resolvedKey = state.pending.find(n => n.id === id)?.attentionKey ?? state.waiting?.find(n => n.id === id)?.attentionKey
    const waiting = (state.waiting ?? []).filter(n => n.id !== id && (!resolvedKey || n.attentionKey !== resolvedKey))
    // 222 r2: an item only history still holds (a Home row) closes too.
    const inHistory = !!state.history?.some(n => n.id === id && n.pending && !n.resolvedAt)
    if (!state.pending.some(n => n.id === id) && waiting.length === (state.waiting ?? []).length && !inHistory) return
    const latest = state.latest?.waitingFor && (state.latest.id === id || (resolvedKey && state.latest.attentionKey === resolvedKey)) ? null : state.latest
    // 222: the Home Needs-you row reads history too; the one the user dealt with closes there as well.
    const history = inHistory && state.history
      ? state.history.map(n => n.id === id ? { ...n, pending: false, resolvedAt: Date.now() } : n) : state.history
    set({ ...state, history, waiting, latest, pending: state.pending.filter(n => n.id !== id) })
  },

  /** Bulk-resolve — e.g. every notification from the tab the user just opened. */
  resolveWhere(pred: (n: WorkspaceNotification) => boolean): void {
    if (!state.pending.some(pred)) return
    dismissed(state.pending.filter(pred))
    // 222 r2: what is swept from the bell closes on Home too (its row reads history).
    const swept = new Set(state.pending.filter(pred).map(n => n.id))
    const history = state.history?.map(n => swept.has(n.id) && n.pending && !n.resolvedAt ? { ...n, pending: false, resolvedAt: Date.now() } : n)
    set({ ...state, history, pending: state.pending.filter((n) => !pred(n)) })
  },

  /**
   * Drop anything past its lifetime — from the backlog (so the bell stops
   * counting it) and from `latest`. Called on the status bar's slow tick.
   * Live state is the count's job; this keeps history from pretending to be it.
   */
  expireStale(now: number = Date.now(), maxAgeMs: number = NOTIFICATION_STALE_AFTER_MS): void {
    const pending = state.pending.filter((n) => !isStale(n, now, maxAgeMs))
    const latest = state.latest && isStale(state.latest, now, maxAgeMs) ? null : state.latest
    const waiting = (state.waiting ?? []).filter(n => !isStale(n, now, maxAgeMs))
    if (pending.length === state.pending.length && latest === state.latest && waiting.length === (state.waiting ?? []).length) return
    set({ ...state, pending, latest, waiting })
  },

  setExpanded(expanded: boolean): void {
    if (state.expanded === expanded) return
    set({ ...state, expanded })
  },

  toggleExpanded(): void {
    set({ ...state, expanded: !state.expanded })
  },

  /** Test hook — drops all state. */
  reset(): void {
    set(EMPTY)
  },
}

/** Subscribe a component to the whole notification state. */
export function useNotificationState(): NotificationState {
  return useSyncExternalStore(notificationCenter.subscribe, notificationCenter.getState)
}
