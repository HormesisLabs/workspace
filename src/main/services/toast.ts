import { founderKeeps } from '../../shared/founder-ask'
import { attentionMetrics } from './attention-metrics'
import { isSilentMode } from './silent-mode'
import { createHash } from 'node:crypto'
import { getRunStatus } from './agent-graph/runner'
import { moveDroppedKey, moveDroppedBatchKey } from './accounts/move-notices'
import { AgentNoticeDedup, intendedResponder, isCardOnlyHookNotice, notificationContext, quietAgentNotice, type AgentNotice, type NotificationRun, type IntendedResponder } from '../../shared/agent-notification-policy'
import { paneOwnership } from './lead-ownership'
import { attentionPolicyHost } from './attention-policy-host'
import { BrowserWindow, Notification, app, nativeImage } from 'electron'
import { eq } from 'drizzle-orm'
import { IPC } from '../../shared/ipc-channels'
import { getNotificationPrefsSync } from './settings'
import { OS_NOTIFICATION_TITLE_CHARS, osNotificationTitle, shapeOsNotification, summarizeNotificationBody, distinctBody } from '../../shared/notification-text'
import { presentAgentNotice, unresolvedAgentName, SHOW_AGENT_ACTION, type NotificationPresentation } from '../../shared/agent-notice-presentation'
import { notifyQuestionSettled } from './question-settle'
import { getLogger } from './logger'
import { judgeAttentionKey } from '../../shared/judge'
import { isDeliveryPlumbing } from '../../shared/delivery-plumbing'
import { FOUNDER_ALERT_DISMISSED, FounderAlertWindow, askFingerprint } from '../../shared/founder-alert-window'
import { registerToastActionPrefix } from './toast-actions'
import { redactDeep } from './secrets/redactor'
import { askSource, askText, wouldBeAsk, MARK_ANSWERED_ACTION, NEEDS_YOU_DISCARD_ACTION, NEEDS_YOU_DISMISS_ACTION, type AskSource } from '../../shared/needs-you-class'
import { learnNotAQuestion, notAQuestionButton, rerouteNonAsk, verdictFor, NOT_A_QUESTION_ACTION } from './needs-you-reroute'
import { FounderView } from '../../shared/founder-view'
import { REFUSAL_RULE } from '../../shared/permission-refusal'
import { isSecretAsk, SECRET_INCIDENT_PREFIX } from '../../shared/secrets'
import { noteOsBannerShown, osBannerHold } from './sign-in-banner-hold'
// STATIC imports, deliberately — these used to be `require('./tab-store')` /
// `require('./database')` to dodge the toast ↔ tab-store ↔ pty-manager import
// cycle. That require CANNOT resolve in a built app: electron-vite bundles
// main into `dist/main/index.js` and there is no sibling `tab-store.js` on
// disk, so createRequire threw MODULE_NOT_FOUND into a silent catch and every
// toast lost its tab name + project branding (agent `workspace.toast` calls
// rendered with no project chip at all). The cycle is function-level only —
// nothing here runs at module-eval time — so plain ESM imports are safe and,
// unlike require, are resolved by the bundler.
import { tabStore } from './tab-store'
import { ptyManager } from './pty-manager'
import { getDb, domains } from './database'

const SEVERITY_RANK = { info: 0, warn: 1, error: 2 } as const

/**
 * Push a toast notification from main → all renderers. Triage helper for
 * surfaces that were previously silent (PTY exits, MCP failures,
 * restore-spawn errors, Railway hiccups, etc.). Cheap to call — does
 * nothing if no windows are mounted yet.
 *
 * Severity drives the renderer's color treatment and (when relevant) the
 * default dismiss timer.
 *
 * Native OS notifications fire IN ADDITION to the in-app toast when:
 *   - No workspace window is currently focused (user is in another app)
 *   - The caller didn't opt out via `nativeFallback: false`
 *   - The OS supports Notification (Electron's Notification.isSupported())
 *   - The severity isn't 'info' with a short ttl (chatty success toasts
 *     shouldn't fire OS notifications — only meaningful ones do)
 * Clicking the native notification focuses the workspace.
 */

export type ToastSeverity = 'info' | 'warn' | 'error'

export interface ToastAction {
  /** Display label for the button. */
  label: string
  /** Identifier the renderer sends back via TOAST_ACTION so main can
   *  dispatch. Keep these unique per-toast and stable across releases —
   *  the handler switches on this string. */
  action: string
  /** Accent the button (default false = neutral button styling). */
  accent?: boolean
}

export interface ToastSource {
  /** Project this toast originated from. Drives the project-level
   *  navigation when the user clicks the toast body. */
  domainId?: string
  /** Specific tab within the project. When present, the renderer also
   *  activates this tab so the user lands directly on the originating
   *  pane (vs. just on the project). */
  tabId?: string
  /** 222: a specific pane in that tab (a component opened for the human): a click lands on it. */
  paneId?: string
  /** Human-readable tab name resolved by pushToast so the renderer can
   *  display it without an extra IPC round-trip. */
  tabName?: string
  /** Human-readable project name, so the toast + OS notification can name
   *  WHICH agent needs attention (e.g. "BirdBite · agent-3") instead of a
   *  bare "Claude needs you". */
  domainName?: string
  /** Project's emoji/char icon (domains.icon), resolved by pushToast. */
  projectIcon?: string
  /** Project's auto-detected image icon as a data: URL (domains.icon_data_url),
   *  resolved by pushToast. Renderer shows it in the toast card; the native
   *  path attaches it as the OS notification image. */
  projectIconDataUrl?: string
}

export interface ToastPayload {
  updateOnly?: boolean
  /** Main-only origin/action presentation of an actionable agent notice. */
  presentation?: NotificationPresentation
  agentNotice?: AgentNotice
  intendedResponder?: IntendedResponder
  attentionKey?: string
  /** Main-only matched native completion, never accepted from authored JSON. */
  resolvedAttentionKey?: string
  waitingFor?: 'lead' | 'unknown'
  quiet?: boolean
  /** 297, main-only: an exact repeat of the ask on the founder's screen (FOUNDER_ALERT_WINDOW_MS), sent as an in-place
   *  update of that card (`updateOnly`, its `attentionKey`): no new card, no sound, no OS banner. */
  noFlash?: boolean
  /** 362, main-only: about the pane the founder is looking at (shared/founder-view.ts). Recorded (Needs you, the bell
   *  history), never a card, a sound or an OS banner. */
  muted?: boolean
  /** 671, main-only: a calm ask (`NeedsYouVerdict.calm`, `osc7501:<state>`): the agent's own report says it is not blocked,
   *  so this ask Workspace inferred from its words is recorded muted in Needs you, with its text, and never alerts: not
   *  now, not on look-away (PM ruling D1: "not lost"). */
  calm?: string
  /** 671 r1 (D3), main-only: where an agent's ask came from, for its Needs-you row: a prompt in its pane, read from its last
   *  message, or sent through Workspace (`askSource`, shared/needs-you-class.ts). */
  askSource?: AskSource
  /** 362 r4, main-only: he looked away from this pane: the renderer alerts every ask of it still pending in Needs you and not
   *  yet alerted (its `muted` records), each once, and reports them back for the OS banner (lookAwayNative). */
  lookAwayPane?: string
  coordinatorSessionId?: string
  id: string
  /** Wall-clock ms when this toast was emitted from main. Stamped once in
   *  pushToast so the renderer's "time ago" label anchors to the true send
   *  time — surviving the main→renderer hop, folding into the button, and an
   *  app restart-with-requeue rather than resetting on arrival. */
  createdAt: number
  severity: ToastSeverity
  /** Short headline (1 line). */
  title: string
  /** Optional second line, ~120 chars max. */
  detail?: string
  /** Auto-dismiss after this many ms. Default 5000. Pass 0 to stick
   *  until the user clicks to dismiss. */
  ttlMs?: number
  /** Suppress the native OS notification even when the workspace isn't
   *  focused. Use for chatty per-action confirmations. Default false. */
  nativeFallback?: false
  /** 516: a card without a sound: routine housekeeping the human may want to undo (with `nativeFallback: false`). */
  silent?: boolean
  /** 516: an automatic act on the human's own agents, reported with its Undo action. Undo is a human-only action: the
   *  attention policy admits the notice by it (`human:undo-automatic`) and routes it, so Focus and off-hours apply. */
  offersUndo?: boolean
  /** Optional action buttons rendered inside the toast. The renderer
   *  fires TOAST_ACTION when one is clicked, with the action string +
   *  the toast id; main dispatches based on the string. */
  actions?: ToastAction[]
  /** Where this toast came from. When set, clicking the toast body
   *  (not an action button) navigates the workspace to that project
   *  / tab before dismissing. Click-through is what makes a flood of
   *  "Claude needs you" notifications actionable — without it the user
   *  has to alt-tab through panes hunting for the right one. */
  source?: ToastSource
  /** A judge card behind this notification: the renderer shows the thumbnail
   *  and choices on the card and opens the viewer instead of navigating. */
  judge?: JudgeNotice
  /** Attention: who it is for (s0: `to`) and how it reaches you (policy: `channel`), with the rule and a one-sentence why. */
  attention?: { admission?: string; to?: 'founder' | 'lead' | 'board'; rule: string; why: string; lead?: string; class?: import('../../shared/attention-policy').AttentionItemClass; channel?: import('../../shared/attention-policy').AttentionChannel; mode?: import('../../shared/attention-policy').AttentionMode }
  /** Producer stamp for the attention policy (class of item); derived from the payload when absent. */
  attentionClass?: import('../../shared/attention-policy').AttentionItemClass
  /** 373, main-only producer stamp: the app's own updater ("Update available", "Update ready"): shown at once, in the app. */
  appUpdate?: true
  /** 555, main-only producer stamp: one account's agents are stopped at its usage limit and automatic moves cannot move
   *  them (limit-stop-host): the one capacity notice per account the founder must act on. Never from authored JSON. */
  capacityStop?: true
  /** 725: the one grouped "Fresh start suggested" item (agents only the founder may restart a conversation for). */
  freshStart?: true
  /** 529 a r5, main-only producer stamp, set by `link/cards.ts` alone: a Workspace-link step only this machine's human can
   *  take (`consent`: link or share, with its link:yes button; `code`: carry the pairing code to the other machine). */
  linkHuman?: 'consent' | 'code'
}

export interface JudgeNotice {
  cardId: string
  version: number
  /** Absolute snapshot path of the first image; served over hw-file://. */
  thumbnail?: string
  choices: string[]
}

const agentDedup = new AgentNoticeDedup()
/** 671 r2: the last alert decision per ask (its key without the calm marker): true = calm. An ask that turns loud again
 *  after a calm copy is news: neither dedupe window (the 20 s key, 297's founder-alert fold) may swallow it. */
const lastCalm = new Map<string, boolean>()
/** 297: a pane's exact repeat of the ask on the founder's screen does not flash again (shared/founder-alert-window.ts). */
const founderAlerts = new FounderAlertWindow()
/** 297 r2 (F2): he dismissed or cleared that card in the renderer, so it is no longer on his screen: the pane's next ask alerts. */
registerToastActionPrefix(FOUNDER_ALERT_DISMISSED, (action) => { const key = action.slice(FOUNDER_ALERT_DISMISSED.length); founderAlerts.release(key); founderSettledAsk(key) })
/** 341 (5): "Not a question" teaches the classifier for that agent and kind, and closes the item it was pressed on. */
registerToastActionPrefix(NOT_A_QUESTION_ACTION, async (action) => { await learnNotAQuestion(action, resolveAttentionKey) })
let nextId = 1
function freshId(): string {
  return `toast-${Date.now()}-${nextId++}`
}

function anyWindowFocused(): boolean {
  return BrowserWindow.getAllWindows().some((w) => w.isFocused() && !w.isMinimized())
}

/**
 * 362: what the founder is looking at (shared/founder-view.ts). The renderer reports its pane (IPC FOUNDER_VIEW), main
 * reports window focus/minimise (handlers.ts) and the screen lock (index.ts). pushToast mutes a notice about that pane at
 * emit and notes the pane. r4: when he looks away from it (after LOOK_AWAY_GRACE_MS), the alerts are derived from Needs you
 * as it is then — the renderer's pending records, the source of truth — never from anything stored here per ask.
 */
export const founderView = new FounderView({ windowAttended: anyWindowFocused, realertPane: (paneId) => lookAwayPaneAlert(paneId) })

/**
 * 362 r5 (the agent's r4 P2): a look-away sent to the renderer and not yet reported back → the keys main resolved since it was
 * sent. The renderer's report is a snapshot taken before those resolutions reached it, so lookAwayNative drops them: an ask
 * answered while the report was in flight never becomes a banner. Past LOOK_AWAY_RESOLVED_MAX resolutions in flight the
 * banner is skipped (the in-app alert already carried it), never fired from a snapshot main cannot check.
 * r6 (the agent's r5 P1): each request has its own id (the `{lookAwayPane}` message's id), echoed by the renderer's report, and
 * its own entry: a report acts only on the entry with its id, so a delayed report of an earlier look-away can neither take
 * a newer one's entry nor be checked against the wrong resolutions. Each entry is consumed by its first report (a second
 * window's copy finds none) and expires after LOOK_AWAY_REPORT_MS; at most LOOK_AWAY_PER_PANE per pane (bounded by the pane
 * count), the oldest dropped first.
 */
export const LOOK_AWAY_REPORT_MS = 30_000
const LOOK_AWAY_RESOLVED_MAX = 1000
const LOOK_AWAY_PER_PANE = 4
const lookAwayInFlight = new Map<string, { paneId: string; at: number; resolved: Set<string>; overflow: boolean }>()

function lookAwayPaneAlert(paneId: string): void {
  const wins = BrowserWindow.getAllWindows()
  if (!wins.length || getNotificationPrefsSync().muteAll) return
  getLogger('toast').info(`look-away: open asks from pane ${paneId.slice(0, 8)} alert now (from Needs you)`)
  const rebuild: ToastPayload = { id: freshId(), createdAt: Date.now(), severity: 'info', title: '', quiet: true, lookAwayPane: paneId }
  expireInFlight(rebuild.createdAt)
  const ofPane = [...lookAwayInFlight].filter(([, e]) => e.paneId === paneId)
  for (const [id] of ofPane.slice(0, Math.max(0, ofPane.length - LOOK_AWAY_PER_PANE + 1))) lookAwayInFlight.delete(id)
  lookAwayInFlight.set(rebuild.id, { paneId, at: rebuild.createdAt, resolved: new Set(), overflow: false })
  for (const win of wins) win.webContents.send(IPC.TOAST_PUSH, rebuild)
}

function expireInFlight(now: number): void {
  for (const [id, e] of lookAwayInFlight) if (now - e.at > LOOK_AWAY_REPORT_MS) lookAwayInFlight.delete(id)
}

function noteResolvedInFlight(attentionKey: string): void {
  expireInFlight(Date.now())
  for (const e of lookAwayInFlight.values()) {
    if (e.resolved.size >= LOOK_AWAY_RESOLVED_MAX) e.overflow = true
    else e.resolved.add(attentionKey)
  }
}

/**
 * 362 r4: the renderer alerted these asks on look-away (each still pending in Needs you, each for the first time). When he
 * is away from the window, the OS banner says so: one banner, naming the newest, closed like any banner when it is answered
 * (by attentionKey). Built only from what is open now, so an answered ask never reaches the OS.
 */
export interface LookAwayAlerted {
  paneId: string
  /** r6: the id of the `{lookAwayPane}` message this report answers. */
  requestId: string
  asks: Array<{ attentionKey?: string; title: string; detail?: string; severity?: ToastSeverity; source?: ToastSource; judge?: JudgeNotice }>
}
export function lookAwayNative(report: unknown): void {
  const r = report as Partial<LookAwayAlerted> | null
  // r5/r6: only the report of the look-away main sent with this id, for this pane, once, and only its asks main has not
  // resolved since that request (see lookAwayInFlight). Any other report touches no entry.
  const inFlight = typeof r?.requestId === 'string' ? lookAwayInFlight.get(r.requestId) : undefined
  if (!inFlight || inFlight.paneId !== r!.paneId) return
  lookAwayInFlight.delete(r!.requestId!)
  if (inFlight.overflow || Date.now() - inFlight.at > LOOK_AWAY_REPORT_MS) return
  const asks = Array.isArray(r?.asks)
    ? r!.asks.filter(a => a && typeof a.title === 'string' && a.title.length > 0 && !(typeof a.attentionKey === 'string' && inFlight.resolved.has(a.attentionKey)))
    : []
  if (!asks.length) return
  for (const ask of asks) {
    if (!ask.attentionKey) continue
    try { attentionMetrics().record({ kind: 'shown', key: ask.attentionKey, source: 'look-away', rule: 'look-away:pending-human-request', admission: 'renderer:pending-human-request' }) }
    catch (err) { getLogger('toast').warn('look-away audit failed', err) }
  }
  const newest = asks[asks.length - 1]
  const str = (v: unknown, max: number) => typeof v === 'string' ? v.slice(0, max) : undefined
  const src = newest.source && typeof newest.source === 'object' ? newest.source : undefined
  const payload: ToastPayload = {
    id: freshId(), createdAt: Date.now(), severity: newest.severity === 'error' ? 'error' : 'warn', ttlMs: 0,
    title: str(newest.title, 200)!,
    detail: asks.length > 1 ? `${asks.length} open asks from this agent` : str(newest.detail, 500),
    attentionKey: str(newest.attentionKey, 1000),
    source: src ? { domainId: str(src.domainId, 200), tabId: str(src.tabId, 200), paneId: str(src.paneId, 200), tabName: str(src.tabName, 200), domainName: str(src.domainName, 200), projectIcon: str(src.projectIcon, 16) } : undefined,
    judge: newest.judge && typeof newest.judge.cardId === 'string' ? { cardId: newest.judge.cardId, version: Number(newest.judge.version) || 0, choices: [] } : undefined,
  }
  if (shouldFireNative(payload)) fireNative(redactDeep(payload))
}

function shouldFireNative(payload: Omit<ToastPayload, 'id' | 'createdAt'>): boolean {
  if (payload.nativeFallback === false) return false
  // 553: a rig/test instance (HW_SILENT=1) never posts an OS notification: each one plays the system sound.
  if (isSilentMode()) return false
  const prefs = getNotificationPrefsSync()
  if (!prefs.nativeEnabled) return false
  // 362: a locked screen is not "at the Workspace", whatever the window's focus says.
  if (founderView.attended()) return false
  if (!Notification.isSupported()) return false
  // Suppress noisy "Copied to clipboard" / "Queued → X" / "Added Project"
  // info-severity toasts that have a short ttl. Anything with severity
  // 'warn'/'error' or `ttlMs: 0` (sticky) is signal-bearing enough to
  // surface natively.
  if (payload.severity === 'info' && (payload.ttlMs ?? 5000) <= 3000) return false
  // 557: the first banner of an install brings up macOS's "allow notifications?" prompt: never in the middle of a sign-in.
  const held = osBannerHold()
  if (held) { getLogger('toast').info(`[native] held: ${held}; the in-app card carries it`); return false }
  return true
}

/** Retain live Notification instances so their 'click' handlers survive GC.
 *  Electron/macOS keep the toast on screen (and in Notification Center) after
 *  fireNative returns; if the JS object is collected the click does nothing —
 *  so a stack of notifications stops navigating after the first one. Released
 *  on click or close. */
const liveNativeNotifications = new Set<Notification>()
const nativeByAttention = new Map<string, Set<Notification>>()

function fireNative(payload: ToastPayload): void {
  if (isSilentMode()) return // 553: the one place a Notification is made; a silent instance never makes one
  try {
    // ONE shape for every notification — see shapeOsNotification. The project
    // goes in the TITLE, not only in `subtitle`: Electron supports subtitle on
    // macOS alone, so a project that lived there vanished on Windows and Linux.
    // An agent headline names its agent, not its project (201: every in-app
    // surface shows the project as the prefix), so the OS title composes the
    // same "<project> · <headline>" line the status bar reads.
    const shaped = payload.presentation ? {
      title: osNotificationTitle(payload.presentation.headline, payload.presentation.agent.project, OS_NOTIFICATION_TITLE_CHARS),
      subtitle: undefined,
      body: summarizeNotificationBody(distinctBody(payload.presentation.headline, payload.detail)),
    } : shapeOsNotification({
      title: payload.title,
      detail: payload.detail,
      projectName: payload.source?.domainName,
      tabName: payload.source?.tabName,
      // Optional-called: a notification is far more important than its
      // fallback source label, and fireNative's catch would otherwise swallow
      // the whole thing if this ever threw.
      appName: app?.getName?.() ?? 'Hormesis Workspace',
    })
    const title = shaped.title
    let subtitle = shaped.subtitle
    // Project branding: attach the project's image icon to the notification
    // (macOS shows it beside the content; Windows as the toast image). When
    // the project only has an emoji icon, prefix the subtitle with it —
    // emoji can't be a NativeImage but reads just as well inline.
    let icon: Electron.NativeImage | undefined
    if (payload.source?.projectIconDataUrl) {
      try {
        const img = nativeImage.createFromDataURL(payload.source.projectIconDataUrl)
        if (!img.isEmpty()) icon = img
      } catch { /* malformed data URL — skip the image, keep the toast */ }
    } else if (payload.source?.projectIcon && subtitle) {
      subtitle = `${payload.source.projectIcon} ${subtitle}`
    }
    const n = new Notification({
      title,
      subtitle,
      // Summarised AND de-duplicated: the OS clips a body to ~2 lines, so it
      // must not spend one of them repeating the title. No distinct detail →
      // no body at all, which reads better than an echo.
      body: shaped.body,
      silent: false,
      ...(icon ? { icon } : {}),
    })
    // Keep a reference (see liveNativeNotifications) so the click handler below
    // isn't garbage-collected while the toast is still actionable.
    liveNativeNotifications.add(n)
    if (payload.attentionKey) {
      const notices = nativeByAttention.get(payload.attentionKey) ?? new Set<Notification>()
      notices.add(n); nativeByAttention.set(payload.attentionKey, notices)
    }
    const release = () => {
      liveNativeNotifications.delete(n)
      if (payload.attentionKey) {
        const notices = nativeByAttention.get(payload.attentionKey)
        notices?.delete(n)
        if (!notices?.size) nativeByAttention.delete(payload.attentionKey)
      }
    }
    n.on('close', release)
    n.on('click', () => {
      release()
      // Bring the workspace to the front when the user clicks the OS toast.
      const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
      if (win) {
        if (win.isMinimized()) win.restore()
        win.show()
        win.focus()
        app.focus({ steal: true })
        // A judge card opens the decisions (§14): the deck when several wait,
        // starting on this card — the decision is made there, not in the pane.
        if (payload.judge?.cardId) {
          win.webContents.send(IPC.JUDGE_OPEN, { cardId: payload.judge.cardId })
        // Navigate to the originating project/tab so the user lands on
        // the pane that raised this notification — same as the in-app
        // toast click-through path.
        } else if (payload.source?.domainId || payload.source?.tabId) {
          // The originating agent's pane, never its coordinator.
          const paneId = payload.presentation?.showAgent?.paneId
          win.webContents.send(IPC.WINDOW_REQUEST_NAVIGATE, paneId ? { ...payload.source, paneId } : payload.source)
        }
      }
    })
    n.show()
    noteOsBannerShown()
  } catch {
    /* native notification subsystem unavailable */
  }
}

/** Clear only the exact recorded request. This is state reconciliation, not a
 * new alert, and must work even if the user has muted subsequent notifications. */
export function resolveAgentRequestNotice(paneId: string, sessionId: string, toolUseId: string): void {
  resolveAttentionKey(JSON.stringify([`pane:${paneId}`, `${sessionId}:${toolUseId}`]))
}
/** Clear a judge card's Needs-you notice once it is decided, superseded or
 *  expired. The key mirrors the one pushToast derived at post time. */
export function resolveJudgeNotice(card: Parameters<typeof judgeAttentionKey>[0]): void {
  resolveAttentionKey(judgeAttentionKey(card))
}
/** Clear a dropped-move notice once the move is queued again or the pane moved. A plain Workspace
 *  notice since 193 (never an agent ask), keyed by `moveDroppedKey`. */
export function resolveMoveDroppedNotice(paneId: string, toId: string): void {
  resolveAttentionKey(moveDroppedKey(paneId, toId))
}
/** 263: clear the grouped "N agents couldn't move to X" notice (`moveDroppedBatchKey`). */
export function resolveMoveDroppedBatchNotice(toId: string): void {
  resolveAttentionKey(moveDroppedBatchKey(toId))
}
/** 193: clear an approval's "waiting on <lead>" record (incident `approval:<id>`, see permission-approvals-host). */
export function resolveApprovalNotice(paneId: string, approvalId: string): void {
  resolveAttentionKey(JSON.stringify([`pane:${paneId}`, `approval:${approvalId}`]))
}
/** 230: clear a pane's incident notice (pushToast keys it `[pane:<paneId>, incidentId]`), e.g. a Claude dialog he answered. */
export function resolveIncidentNotice(paneId: string, incidentId: string): void {
  resolveAttentionKey(JSON.stringify([`pane:${paneId}`, incidentId]))
}
export function resolveLegacyCodexPermission(paneId: string, sessionId: string): void {
  resolveAttentionKey(JSON.stringify(['codex-native-permission', `pane:${paneId}`, sessionId]))
}
/**
 * The attention key of the QUESTION a pane is currently stopped on, if any.
 *
 * A notice with no incident id gets a PANE-WIDE attention key (`pane:<id>`, see
 * pushToast) — which is all Claude's Notification hook can produce, since it
 * carries no tool_use id. Nothing ever resolved that key, so an answered
 * question kept asking until it aged out two hours later.
 * `clearNativePermissionSlot` looks like the fix but is not: it only frees the
 * dedup slot so the NEXT prompt can fire.
 *
 * Only questions are tracked, and the reason is R2-C: a SIBLING tool finishing
 * says nothing about an open permission prompt, which can sit there while other
 * tools run. A question cannot — an AskUserQuestion stops the turn, so nothing
 * else in that pane completes until it has been answered. That makes the next
 * tool boundary an honest "it was answered" for a question and a false one for
 * a permission, which is why this is keyed to the question alone.
 */
const paneQuestionAttention = new Map<string, { key: string; at: number; turnEnd: boolean; refusal?: string }>()
/**
 * 397 r4 (review, probe P18): the card is the PANE's, so the map above is keyed by the pane a PTY belongs to. A pane
 * gets another PTY on a sleep and wake, a respawn or an account switch; a card registered against the PTY that asked
 * was then out of reach of the founder's answer typed in the pane's current terminal. A PTY no pane holds (or a pane
 * list that cannot be read) is its own key, as before.
 */
function questionPane(sessionId: string): string {
  try { return tabStore.findPaneBySessionId(sessionId)?.leaf.id ?? sessionId } catch { return sessionId }
}

/** Remember a pane-wide question card so the answer can retire it. */
function rememberQuestion(notice: AgentNotice, attentionKey: string | undefined, at: number): void {
  // An escalation is not a question the pane is stopped on (222): tasks.escalate
  // returns at once and the agent goes on working, so its very next tool
  // boundary — the escalate call's own PostToolUse — is no answer to it.
  if (notice.kind !== 'question' || !notice.sessionId || !attentionKey || escalationRef(notice)) return
  const pane = questionPane(notice.sessionId)
  const superseded = paneQuestionAttention.get(pane)?.key
  // 297 r2 (F4): an ask the turn ENDED on, as opposed to an AskUserQuestion that blocks the turn.
  // 397 r4: so is a question its owner's window (or its owner) handed to the founder: the asking pane is not stopped
  // on a prompt for it (after a restart it may be working), and the coordinator closes its own side on his typing only.
  // 421: and a permission refusal (raised at the turn's end, or on its second time while the turn still runs): the
  // agent running other tools, or writing more, is no answer to it.
  const refusal = notice.turnWait?.rule === REFUSAL_RULE ? notice.turnWait.tail : undefined
  const turnEnd = (!!notice.turnWait && (/-hook:stop$/.test(notice.sourceEvent ?? '') || !!refusal)) || notice.questionCoordinator?.stage === 'handed-to-human'
  paneQuestionAttention.set(pane, { key: attentionKey, at, turnEnd, ...(refusal ? { refusal } : {}) })
  if (paneQuestionAttention.size > 1000) paneQuestionAttention.delete(paneQuestionAttention.keys().next().value!)
  // 297: a pane is parked on its LATEST turn only (the question coordinator's rule for owners). The ask it superseded
  // is retired once the newer one is on screen. A held repeat carries the visible card's own key (r2, F3), so the card
  // it repeats is never retired from under it.
  if (superseded && superseded !== attentionKey) resolveAttentionKey(superseded)
}

/**
 * The pane answered its question — clear the card it left behind. Claude Code
 * emits no hook for the answer itself, so the callers are the pane's next tool
 * boundary and the end of its turn, which already retire the blocked latch for
 * exactly this reason. A no-op for a pane with no question outstanding.
 */
export function resolvePaneQuestion(paneId: string, _boundary: 'tool' | 'turn-end' = 'tool'): void {
  // Question routing hears it here too: an OWNED question is closed by the same
  // boundary, whether or not this pane left a card behind.
  notifyQuestionSettled(paneId)
  settleEscalations(paneId)
  // 397 r4: `paneId` is the PTY the boundary came from; the card is looked up by the pane that PTY belongs to now.
  // (A card registered while its pane could not be read sits under the PTY itself.)
  const pane = paneQuestionAttention.has(questionPane(paneId)) ? questionPane(paneId) : paneId
  const q = paneQuestionAttention.get(pane)
  if (!q) return
  // 297 r2 (F4): a tool boundary answers an AskUserQuestion (it blocks the turn), but not an ask the turn ENDED on: a
  // lead woken by another agent's message runs tools and is still parked on the founder. That card stays until he
  // typed in the pane after it (his answer, as for escalations).
  // 397: nor does a turn END answer it. A turn Workspace started (a worker's routed ask, a hook-delivered message, a
  // delivery typed for another agent) ends without asking and the founder has still not answered: the row was lost
  // (393 item 6). Either boundary retires such an ask only once he typed there after it; otherwise it stays until a
  // newer ask from the pane replaces it (rememberQuestion) or he closes the card.
  if (q.turnEnd) {
    let typedAt: number | undefined
    try { typedAt = ptyManager.humanKeyAt?.(paneId) } catch { /* unknown: keep the card */ }
    if (typedAt === undefined || typedAt <= q.at) return
  }
  paneQuestionAttention.delete(pane)
  resolveAttentionKey(q.key)
}
/**
 * 421: the call a permission refusal was about has now run in the pane (its retry worked): the item raised for THAT
 * refusal closes. A newer ask of the pane's, or another refusal's item, is left alone.
 */
/** 441 r3: is the founder's card for this refusal of the pane up (not held by an owner)? */
export function paneRefusalShown(paneId: string, refusal: string): boolean {
  const pane = paneQuestionAttention.has(questionPane(paneId)) ? questionPane(paneId) : paneId
  return paneQuestionAttention.get(pane)?.refusal === refusal
}
export function resolvePaneRefusal(paneId: string, refusal: string): boolean {
  const pane = paneQuestionAttention.has(questionPane(paneId)) ? questionPane(paneId) : paneId
  const q = paneQuestionAttention.get(pane)
  if (!q || q.refusal !== refusal) return false
  paneQuestionAttention.delete(pane)
  resolveAttentionKey(q.key)
  return true
}
/**
 * 222: explicit escalations (workspace.tasks.escalate, a stopped agent) are the
 * founder's until the founder acts. The renderer closes one when he clicks or
 * clears it; main closes it here when he has TYPED in that pane since it was
 * raised — his answer — at the pane's next tool boundary or turn end. Viewing
 * the pane, or the agent simply carrying on, closes nothing.
 */
/**
 * N1 (founder, 3 Dec: "I've already responded to him btw and the notification stayed"): the entry is the PANE's, keyed
 * like `paneQuestionAttention` (`questionPane`). It was keyed by the PTY that raised it, and only Needs you's Open moved
 * it (`rebindEscalations`): an asker archived and woken any other way (a budget wake, a click, a message, a restart, an
 * account move) had a new PTY id, and nothing typed in its pane could close its ask again. Each entry keeps the PTY it
 * was raised under, for a reopened asker whose pane id changed (`rebindEscalations`).
 */
const paneEscalations = new Map<string, Array<{ key: string; at: number; ref: string; sessionId: string }>>()

/** The escalation's reference (its incident id) when this notice is one. */
export function escalationRef(notice: AgentNotice | undefined): string | undefined {
  if (notice?.humanRequest?.basis !== 'explicit-escalation') return undefined
  return notice.incidentId ?? `pane:${notice.paneId ?? notice.sessionId ?? '?'}`
}
function escalateLog() { return getLogger('escalate') }

/** 489 s2: where the founder's attention policy sent an escalation that did not reach Needs you (boards only, a
 *  digest, mute), keyed by its `escalationRef`, read by its route (`pushAttributedAgentToast`). Kept until the policy
 *  decides that incident again: a retry inside the dedup window is `updateOnly`, skips the policy and adds no card, so
 *  it answers the first one's channel (review s2, the agent (2)). */
type EscalationHold = { surfaced: 'board' | 'digest' | 'muted'; rule: string; cls: 'attention'; note: string }
const escalationHolds = new Map<string, EscalationHold>()
export function escalationHold(ref: string): EscalationHold | undefined {
  return escalationHolds.get(ref)
}
function noteEscalationHold(ref: string, decision: { channel: string; rule: string; why?: string } | undefined): void {
  escalationHolds.delete(ref)
  if (!decision) return
  const surfaced = decision.channel === 'board' ? 'board' : decision.channel === 'digest' ? 'digest' : decision.channel === 'mute' ? 'muted' : undefined
  if (!surfaced) return
  const where = surfaced === 'board' ? 'on the boards only (no Needs-you row, no notification)' : surfaced === 'digest' ? 'in his next digest' : 'on mute: he will not see it'
  escalationHolds.set(ref, { surfaced, rule: `attention:${decision.rule}`, cls: 'attention', note: `The founder's attention policy put this ${where}${decision.why ? `: ${decision.why}` : ''}. Escalate again only if it cannot wait.` })
  if (escalationHolds.size > 1000) escalationHolds.delete(escalationHolds.keys().next().value!)
}

function rememberEscalation(t: ToastPayload): void {
  const sessionId = t.agentNotice?.sessionId
  if (!sessionId || !t.attentionKey || t.updateOnly) return
  // 443 r2 (PM ruling 1): a secret card settles ONLY when the secret is set, declined or expires (secrets/host.ts).
  // Typing in the asker's pane is not its answer, so settleEscalations never holds one.
  if (isSecretAsk(t.agentNotice) || t.agentNotice?.limitStop) return
  dropPaneEscalation(t.attentionKey)
  const pane = questionPane(sessionId)
  const open = paneEscalations.get(pane) ?? []
  open.push({ key: t.attentionKey, at: t.createdAt, ref: escalationRef(t.agentNotice)!, sessionId })
  paneEscalations.set(pane, open.slice(-20))
  if (paneEscalations.size > 1000) paneEscalations.delete(paneEscalations.keys().next().value!)
}

/** 375: the asker came back under a new PTY id (woken or resumed from Needs you): its open escalations follow it, so
 *  typing the answer there closes the card at its next boundary, as in the pane that raised it.
 *  N1: a woken pane needs no call (the entry is its pane's). This still moves the asks of a CLOSED asker that Open
 *  resumed in a pane with another id, and of an entry raised while its pane could not be read. */
export function rebindEscalations(oldSessionId: string, newSessionId: string): void {
  if (!oldSessionId || !newSessionId || oldSessionId === newSessionId) return
  const to = questionPane(newSessionId)
  const moved: Array<{ key: string; at: number; ref: string; sessionId: string }> = []
  for (const [pane, list] of [...paneEscalations]) {
    const mine = list.filter(e => e.sessionId === oldSessionId)
    if (!mine.length) continue
    moved.push(...mine)
    if (pane === to) continue
    const rest = list.filter(e => e.sessionId !== oldSessionId)
    if (rest.length) paneEscalations.set(pane, rest); else paneEscalations.delete(pane)
  }
  if (moved.length) {
    const there = (paneEscalations.get(to) ?? []).filter(e => !moved.includes(e))
    paneEscalations.set(to, [...there, ...moved.map(e => ({ ...e, sessionId: newSessionId }))].slice(-20))
  }
  for (const e of openEscalations.values()) if (e.sessionId === oldSessionId) { e.sessionId = newSessionId; e.pane = to }
}

/**
 * 375 r2: every escalation the founder holds, by attention key, so ONE named ask can be closed or moved on evidence:
 * - superseded: a later escalation names it (`supersedes`), from its own asker or from the same graph node in a later
 *   run (`supersedeEscalation`). A later ask that does not name it closes nothing: arrival order is not a resolution.
 * - transferred: its asker cannot be resumed, so its lead takes the answer (`transferEscalation`). r5: it is then
 *   closed only explicitly (`closeTransferredEscalation`: the founder's "Mark answered", or the lead resolving it),
 *   never by anything typed or submitted in any pane.
 * Nothing here closes by age, by its pane closing or by its pane being archived (222, 279; PM ruling 8 Oct: when in
 * doubt, never auto-close an ask).
 */
type OpenEscalation = { key: string; sessionId: string; /** N1: the asker's pane (`questionPane`) when it was raised. */ pane?: string; ref: string; lineage?: string; payload: ToastPayload; asked?: AskedPayload; transferred?: { paneId: string; name: string }; unanswerable?: boolean }
const openEscalations = new Map<string, OpenEscalation>()

/** "project|graph|node" of a graph-node pane: who may declare a node's earlier ask superseded (never evidence by itself). */
function escalationLineage(sessionId: string | undefined): string | undefined {
  if (!sessionId) return undefined
  try {
    const found = tabStore.findPaneBySessionId(sessionId)
    const tab = found ? tabStore.get(found.tabId) : undefined
    return tab?.graphRun ? `${tab.domainId ?? '-'}|${tab.graphRun.name}|${tab.graphRun.nodeId}` : undefined
  } catch { return undefined }
}

function rememberOpenEscalation(t: ToastPayload, asked?: AskedPayload): void {
  const sessionId = t.agentNotice?.sessionId
  if (!sessionId || !t.attentionKey || t.updateOnly || t.quiet || t.intendedResponder?.kind !== 'human') return
  openEscalations.delete(t.attentionKey)
  openEscalations.set(t.attentionKey, { key: t.attentionKey, sessionId, pane: questionPane(sessionId), ref: escalationRef(t.agentNotice)!, lineage: escalationLineage(sessionId), payload: t, asked })
  if (openEscalations.size > 1000) openEscalations.delete(openEscalations.keys().next().value!)
}

/** Is this incident an open founder escalation? (The escalate route supersedes only once the newer ask is one.) */
export function escalationOpen(ref: string): boolean {
  for (const e of openEscalations.values()) if (e.ref === ref) return true
  return false
}

/** No pane's typing refers to this ask any more (an attention key is one ask, wherever its entry sits). */
function dropPaneEscalation(key: string): void {
  for (const [pane, list] of paneEscalations) {
    if (!list.some(e => e.key === key)) continue
    const rest = list.filter(e => e.key !== key)
    if (rest.length) paneEscalations.set(pane, rest); else paneEscalations.delete(pane)
  }
}

/**
 * Explicit supersession: the escalation `by` declares that it replaces the open incident `olderRef`. Honoured only from
 * the older ask's own asker, or from the same graph node (a later scheduled run's report replacing the item it carried
 * over). Anyone else's declaration is refused and journalled; the older ask stays.
 */
export function supersedeEscalation(olderRef: string, by: { ref: string; sessionId?: string }): { ok: boolean; reason: string } {
  if (!olderRef || olderRef === by.ref) return { ok: false, reason: 'an ask cannot supersede itself' }
  const candidates = [...openEscalations.values()].filter(e => e.ref === olderRef)
  if (!candidates.length) return { ok: false, reason: 'no open ask has that id' }
  // 443 r2 (PM ruling 1): nor does an agent's declaration close a secret card.
  if (olderRef.startsWith(SECRET_INCIDENT_PREFIX)) {
    escalateLog().warn(`[escalate] ${olderRef} NOT closed: ${by.ref} declared it superseded, but a secret request settles only when it is set, declined or expires`)
    return { ok: false, reason: 'a secret request settles only when the secret is set, declined or expires' }
  }
  const lineage = escalationLineage(by.sessionId)
  // N1: its own asker is the same PANE, whichever PTY it has now (a woken asker declares under a new PTY id).
  const byPane = by.sessionId ? questionPane(by.sessionId) : undefined
  const mine = candidates.find(e => !!by.sessionId && (e.sessionId === by.sessionId || (!!e.pane && e.pane !== e.sessionId && e.pane === byPane)))
  const node = mine ? undefined : candidates.find(e => !!lineage && e.lineage === lineage)
  const older = mine ?? node
  if (!older) {
    escalateLog().warn(`[escalate] ${olderRef} NOT closed: ${by.ref} declared it superseded, but comes from neither its asker nor its graph node`)
    return { ok: false, reason: 'only the asker of that ask, or the same graph node in a later run, can supersede it' }
  }
  escalateLog().info(`[escalate] ${olderRef} closed: superseded by ${by.ref}, declared by ${mine ? 'its own asker' : `the same graph node (${lineage})`}`)
  dropPaneEscalation(older.key)
  resolveAttentionKey(older.key)
  return { ok: true, reason: mine ? 'declared by its asker' : 'declared by the same graph node' }
}

/** Refresh the founder's card in place (same attention key): who takes the answer now. */
function updateEscalationCard(e: OpenEscalation, askerRecovery: NonNullable<AgentNotice['askerRecovery']>): void {
  e.payload = { ...e.payload, agentNotice: { ...e.payload.agentNotice!, askerRecovery } }
  // r3: the renderer keeps the newest id of the ask it shows; this update's id is that ask too.
  const update = { ...e.payload, id: freshId(), updateOnly: true as const }
  noteAskCard(update)
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.TOAST_PUSH, update)
}

/**
 * 375: the selected ask's asker cannot be resumed, so its lead takes the answer. That ONE ask is handed to the lead
 * (the asker's other asks, and the lead's own, are untouched) and its card names the recipient.
 * r5 (PM ruling 8 Oct, after four rounds of "which ask was this answer for"): a transferred ask is NEVER resolved by
 * answer evidence. It leaves the pane-evidence table entirely (no keystroke, submit or turn boundary in any pane can
 * close it) and closes only by an explicit act: `closeTransferredEscalation`. Returns the ask for the lead's context
 * line; `ok: false` when the key is not an open escalation.
 */
export function transferEscalation(attentionKey: string, to: { sessionId: string; paneId: string; name: string }): { ok: true; ref: string; question: string; already: boolean } | { ok: false } {
  const e = openEscalations.get(attentionKey)
  if (!e || !to.sessionId) return { ok: false }
  // 713: an ask of the founder's is never given to a lead, whatever happened to its asker: it stays his, in his list.
  if (founderKeeps({ kind: 'escalation', question: e.payload.agentNotice?.humanRequest?.reason ?? '', payloads: [e.asked, e.payload] })) return { ok: false }
  // Open pressed again on an ask this lead already holds: nothing moves. r6: one state at a time (live | lead | none);
  // an ask that had nobody (even one this same lead held before) is a new transfer and its card is refreshed.
  const already = !e.unanswerable && e.transferred?.paneId === to.paneId
  if (!already) {
    dropPaneEscalation(e.key)
    e.unanswerable = undefined
    e.transferred = { paneId: to.paneId, name: to.name }
    updateEscalationCard(e, { state: 'lead', paneId: to.paneId, name: to.name })
    escalateLog().info(`[escalate] ${e.ref} transferred: its asker cannot be resumed; ${to.name} (pane ${to.paneId.slice(0, 8)}) takes the answer; it closes only when marked answered or resolved by ${to.name}`)
  }
  return { ok: true, ref: e.ref, question: e.payload.agentNotice?.humanRequest?.reason ?? e.payload.detail ?? e.payload.title, already }
}

/** 375 r2: nobody can take the answer (no resumable conversation, no lead): the card says so; the ask stays his. r5: it
 *  leaves the pane-evidence table too (its pane is gone; it closes when he marks it answered). r6: a lead that held it
 *  holds it no longer (it cannot close it; only the founder can until a lead takes it again). */
export function markEscalationUnanswerable(attentionKey: string): boolean {
  const e = openEscalations.get(attentionKey)
  if (!e) return false
  if (e.unanswerable && !e.transferred) return true
  dropPaneEscalation(e.key)
  const was = e.transferred
  e.transferred = undefined
  e.unanswerable = true
  updateEscalationCard(e, { state: 'none' })
  if (was) escalateLog().info(`[escalate] ${e.ref} has nobody to take the answer: ${was.name} no longer holds it; it closes only when marked answered`)
  return true
}

/** The open ask whose asker could not be resumed (transferred to a lead, or with nobody to take it), by attention key
 *  or incident id. */
export function recoveredEscalation(id: string): { key: string; ref: string; holder?: { paneId: string; name: string } } | undefined {
  for (const e of openEscalations.values()) {
    if ((e.key === id || e.ref === id) && (e.transferred || e.unanswerable)) return { key: e.key, ref: e.ref, ...(e.transferred ? { holder: e.transferred } : {}) }
  }
  return undefined
}

/**
 * r5: the ONLY way such an ask closes. `founder`: he pressed "Mark answered" on the item. `lead`: the lead that holds it
 * resolved it through workspace.questions.answer after acting on his answer. The journal says who, and for a lead what
 * it reported. False for anything that is not a transferred / unanswerable ask (a live asker's ask is not closed here).
 */
export function closeTransferredEscalation(id: string, by: { who: 'founder' } | { who: 'lead'; name: string; note?: string }): boolean {
  const found = recoveredEscalation(id)
  if (!found) return false
  escalateLog().info(by.who === 'founder' ? `[escalate] ${found.ref} closed: marked answered by the founder${found.holder ? ` (it was with ${found.holder.name})` : ''}`
    : `[escalate] ${found.ref} closed: resolved by ${by.name} (workspace.questions.answer)${by.note ? `: ${by.note.replace(/\s+/g, ' ').slice(0, 200)}` : ''}`)
  if (by.who === 'founder') {
    try { attentionMetrics().record({ kind: 'acted', key: found.key, source: 'human', rule: 'human:mark-answered' }) } catch { /* completion still closes */ }
  }
  resolveAttentionKey(found.key)
  return true
}
/** The founder's "Mark answered" on a transferred / unanswerable item (the renderer's toast action). */
registerToastActionPrefix(MARK_ANSWERED_ACTION, (action) => { closeTransferredEscalation(decodeURIComponent(action.slice(MARK_ANSWERED_ACTION.length)), { who: 'founder' }) })
/** 438: the founder's "Dismiss" on an item with no pane to answer in (a source with no agent): it closes, journalled.
 *  r2: its answer is the real result (toast-actions.ts): an unreadable item is refused, a throw reaches the row. */
registerToastActionPrefix(NEEDS_YOU_DISMISS_ACTION, (action) => {
  let key: string
  try { key = decodeURIComponent(action.slice(NEEDS_YOU_DISMISS_ACTION.length)) } catch { return { ok: false, reason: 'the item could not be read' } }
  if (!key) return { ok: false, reason: 'the item could not be read' }
  const finish = () => {
    escalateLog().info(`[escalate] ${key.slice(0, 120)} closed: dismissed by the founder (no pane to answer in)`)
    resolveAttentionKey(key)
    return true
  }
  if (key.startsWith('limit-stop-account:') || key.includes('limit-stop:')) {
    return import('./limit-stop-host').then(({ dismissLimitNotice }) => { dismissLimitNotice(key); return finish() })
  }
  return finish()
})

/**
 * N1 (founder, 3 Dec: "this remains and I can't close it … I've already done it, it should be some sort of generic
 * discard"): the founder's Discard on ONE ask he holds: an escalation or a question, its asker live, asleep or gone.
 * The item closes and is journalled; nothing is typed into any pane, no rule is learned (that is "Not a question"), and
 * no later evidence refers to it (its pane entries go, so his typing there closes nothing a second time). An ask that
 * had come back to him from a lead is settled for good (`founderSettledAsk`, as for any close of his): a restart does
 * not show it again.
 * Refused (each has its own way out, and this must not be a way around it): a secret card (Decline), a decision card
 * (its buttons), a permission prompt (Allow / Deny), a limit stop (its recovery choices and Dismiss).
 * r2 (Codex review 1): the answer is ok only once the item is durably closed. r3: `toastId` is the card he pressed it
 * on, and it must be the ask open under the key now (`askCardIds`).
 */
export function discardFounderAsk(attentionKey: string, toastId?: string): DiscardResult | Promise<DiscardResult> {
  if (!attentionKey) return { ok: false, reason: 'the item could not be read' }
  const e = openEscalations.get(attentionKey), card = openCards.get(attentionKey)
  const notice = e?.payload.agentNotice
  let incident = ''
  try { const parts: unknown = JSON.parse(attentionKey); if (Array.isArray(parts)) incident = String(parts[parts.length - 1] ?? '') } catch { /* a key that is not a pane's: no incident to read */ }
  const refuse = (reason: string) => {
    escalateLog().warn(`[escalate] ${(e?.ref ?? attentionKey).slice(0, 120)} NOT discarded: ${reason}`)
    return { ok: false as const, reason }
  }
  if (e?.payload.judge || incident.startsWith('judge:')) return refuse('a decision card is decided on its card')
  if (isSecretAsk(notice) || incident.startsWith(SECRET_INCIDENT_PREFIX)) return refuse('a secret request is closed with Decline')
  if (card?.permission || notice?.kind === 'permission') return refuse('a permission prompt is answered with Allow or Deny')
  if (notice?.limitStop || attentionKey.startsWith('limit-stop-account:') || attentionKey.includes('limit-stop:')) return refuse('a limit stop has its own choices')
  // r3 (review 4): the click is for ONE ask: the one whose card it names. It closes only while that ask is the one
  // open under this key. An ask that already closed (answered, superseded), one a newer question replaced, or an id
  // main never issued for this key closes nothing: the key may now belong to a different ask.
  const his = () => !!toastId && !!askCardIds.get(attentionKey)?.has(toastId)
  if (!his()) return refuse(askCardIds.has(attentionKey) ? 'a newer ask took its place: this one is already gone' : 'this item is already closed')
  const finish = (): DiscardResult => {
    // Things moved while its settlement was being recorded: the item he pressed is gone; whatever is there now is not his click's.
    if (!his()) return { ok: true }
    escalateLog().info(`[escalate] ${(e?.ref ?? attentionKey).slice(0, 120)} closed: discarded by the founder (nothing typed into any pane, no rule learned)`)
    dropPaneEscalation(attentionKey)
    for (const [pane, q] of paneQuestionAttention) if (q.key === attentionKey) paneQuestionAttention.delete(pane)
    try { attentionMetrics().record({ kind: 'acted', key: attentionKey, source: 'human', rule: 'human:discard' }) } catch { /* the item still closes */ }
    for (const fn of discardedListeners) { try { fn(attentionKey) } catch { /* the item still closes */ } }
    resolveAttentionKey(attentionKey)
    return { ok: true }
  }
  // r2 (review 1): an ask that came back to him from a lead is shown again after a restart until its `settled` record
  // exists. Discard answers ok only once that record is written; a failed write leaves the item open, saying why.
  let gate: ReturnType<DiscardGate> | undefined
  try { gate = discardGate?.(attentionKey) } catch (err) { return refuse(`it could not be recorded as closed (${err instanceof Error ? err.message : String(err)}); it is still open`) }
  if (!gate) return finish()
  if (discarding.has(attentionKey)) return { ok: false, reason: 'it is already being discarded' }
  discarding.add(attentionKey)
  return gate.then((r) => r.ok ? finish() : refuse(r.reason), (err) => refuse(`it could not be recorded as closed (${err instanceof Error ? err.message : String(err)}); it is still open`))
    .finally(() => { discarding.delete(attentionKey) })
}
type DiscardResult = { ok: true } | { ok: false; reason: string }
/** r2: a durable step that must succeed before a Discard is acknowledged (archived-asks: the `settled` record of an ask
 *  that came back from a lead). Undefined: nothing to record for this item. */
type DiscardGate = (attentionKey: string) => Promise<DiscardResult> | undefined
let discardGate: DiscardGate | null = null
export function setFounderDiscardGate(fn: DiscardGate | null): void { discardGate = fn }
const discarding = new Set<string>()
/** r2 (review 2): told when the founder discards an item, before its card is retired: whoever else still holds a way
 *  to answer that ask (the question coordinator's handed-over episode) gives it up. */
const discardedListeners = new Set<(attentionKey: string) => void>()
export function onFounderDiscarded(fn: (attentionKey: string) => void): () => void {
  discardedListeners.add(fn)
  return () => { discardedListeners.delete(fn) }
}
/**
 * r3 (review 4, round 2): the toast ids that ARE the ask now open under an attention key. A pane's questions without an
 * incident id share one key, and a key is reused after its ask closes, so the key alone does not say which ask a click
 * was for. A new question under the key starts a new set (the older card's ids are no longer it); an in-place update,
 * or the same incident raised again, is the same ask under one more id; closing the ask drops the set. Discard closes
 * only an ask one of whose ids the click names.
 */
const askCardIds = new Map<string, Set<string>>()
function noteAskCard(t: Pick<ToastPayload, 'id' | 'attentionKey' | 'agentNotice' | 'updateOnly' | 'quiet' | 'intendedResponder'>): void {
  const n = t.agentNotice
  if (!n || !t.attentionKey || n.kind !== 'question') return
  const ids = askCardIds.get(t.attentionKey)
  if (ids && (t.updateOnly || n.incidentId)) { ids.add(t.id); return }
  // An update whose card main no longer holds is drawn by the renderer as a card of its own: that id is the ask.
  if (t.quiet || (!t.updateOnly && t.intendedResponder?.kind !== 'human')) return
  askCardIds.delete(t.attentionKey); askCardIds.set(t.attentionKey, new Set([t.id]))
  if (askCardIds.size > 1000) askCardIds.delete(askCardIds.keys().next().value!)
}
registerToastActionPrefix(NEEDS_YOU_DISCARD_ACTION, (action, toastId) => {
  let key: string
  try { key = decodeURIComponent(action.slice(NEEDS_YOU_DISCARD_ACTION.length)) } catch { return { ok: false, reason: 'the item could not be read' } }
  return discardFounderAsk(key, toastId)
})

function settleEscalations(sessionId: string): void {
  // N1: `sessionId` is the PTY the boundary came from; the asks are looked up by the pane that PTY belongs to NOW (a
  // dead PTY's late boundary belongs to no pane and finds nothing). An entry raised while its pane could not be read
  // sits under the PTY itself: both places are read.
  const places = [...new Set([questionPane(sessionId), sessionId])].filter(k => paneEscalations.get(k)?.length)
  if (!places.length) return
  let typedAt: number | undefined
  try { typedAt = ptyManager.humanKeyAt?.(sessionId) } catch { return }
  if (typedAt === undefined) return
  for (const place of places) {
    const open = paneEscalations.get(place)!
    const answered = open.filter(e => typedAt! > e.at)
    if (!answered.length) continue
    const rest = open.filter(e => typedAt! <= e.at)
    if (rest.length) paneEscalations.set(place, rest); else paneEscalations.delete(place)
    for (const e of answered) {
      escalateLog().info(`[escalate] ${e.ref} closed: you typed in that pane after it was raised`)
      resolveAttentionKey(e.key)
    }
  }
}

/**
 * 341 r2 (the agent 6 Oct, the founder's morning screenshot: Needs you held permission prompts 11–16 h old whose agents
 * had long moved on). Every permission or question card that reached the founder is held here until it is retired, and a
 * sweep retires the ones nobody is waiting on any more:
 * - a permission whose pane is closed (every PTY id a pane ever had resolves to it, 269: none means closed). A question
 *   from a closed pane is NOT retired (389 r2): it is handed to the agent's lead, or stays his;
 * - a permission whose PTY is gone (the agent exited, slept or restarted: that prompt died with it), or whose agent has
 *   ended its turn (idle or awaiting) on two sweeps in a row. A prompt that is still open keeps its turn running;
 *   `working` alone proves nothing, because a sibling tool can finish while the prompt waits (221's R2-C).
 * An escalation is never swept: it is the founder's until someone answers it (222, 279; question-coordinator closes a
 * handed-over one when its owner answers). An unknown state keeps the card.
 */
/** 389: what the producer asked `pushToast` to show (before routing and presentation): pushed again, it is the same ask. */
type AskedPayload = Omit<ToastPayload, 'id' | 'createdAt'>
type OpenCard = { sessionId: string; permission: boolean; turnOver: number; payload?: ToastPayload; asked?: AskedPayload }
const openCards = new Map<string, OpenCard>()
let staleSweepTimer: ReturnType<typeof setInterval> | undefined
export const STALE_CARD_SWEEP_MS = 60_000

function rememberOpenCard(t: ToastPayload, asked?: AskedPayload): void {
  const n = t.agentNotice
  if (!n?.sessionId || !t.attentionKey || t.quiet || t.updateOnly || t.intendedResponder?.kind !== 'human') return
  if ((n.kind !== 'permission' && n.kind !== 'question') || escalationRef(n) || t.judge) return
  openCards.delete(t.attentionKey); openCards.set(t.attentionKey, { sessionId: n.sessionId, permission: n.kind === 'permission', turnOver: 0, ...(n.kind === 'question' ? { payload: t, asked } : {}) })
  if (openCards.size > 1000) openCards.delete(openCards.keys().next().value!)
  if (!staleSweepTimer) { staleSweepTimer = setInterval(() => { sweepStaleCards() }, STALE_CARD_SWEEP_MS); staleSweepTimer.unref?.() }
}

/** Retire the cards nobody is waiting on any more; returns how many. */
export function sweepStaleCards(): number {
  let retired = 0
  let states: Record<string, string> | undefined
  try { states = ptyManager.getAgentStates?.() } catch { /* unknown: keep */ }
  for (const [key, card] of [...openCards]) {
    let why: string | undefined
    // 389 r2: a QUESTION whose pane closed is still unanswered: it goes to the agent's lead (archived-asks.ts) or stays
    // with the founder; only a permission prompt died with its terminal.
    try { if (card.permission && !tabStore.findPaneBySessionId(card.sessionId)) why = 'its pane is closed' } catch { /* unknown: keep */ }
    if (!why && card.permission) {
      let alive: boolean | undefined
      try { const at = ptyManager.getSpawnedAt?.(card.sessionId); alive = at === undefined ? undefined : at !== null } catch { /* unknown */ }
      const state = states?.[card.sessionId]
      if (alive === false || state === 'gone') why = 'its agent is no longer running'
      else if (state === 'idle' || state === 'awaiting') { if (++card.turnOver >= 2) why = 'its agent ended its turn: nothing waits on this prompt' }
      else card.turnOver = 0
    }
    if (!why) continue
    getLogger('toast').info(`stale card retired: ${why}`, { session: card.sessionId.slice(0, 8), kind: card.permission ? 'permission' : 'question' })
    resolveAttentionKey(key)
    retired++
  }
  if (!openCards.size && staleSweepTimer) { clearInterval(staleSweepTimer); staleSweepTimer = undefined }
  return retired
}

/** 711: is the founder's permission card for this PTY open (his Needs-you item for the prompt is raised)? */
export function permissionCardOpen(sessionId: string): boolean {
  for (const c of openCards.values()) if (c.permission && c.sessionId === sessionId) return true
  return false
}

/**
 * 389: the asks the founder holds (question cards and escalations; a judge card is read from the judge store), for the
 * hand-over of an archived agent's asks to its lead (archived-asks.ts).
 */
export interface FounderAsk { key: string; sessionId: string; kind: 'escalation' | 'question'; ref?: string; payload: ToastPayload; asked?: Omit<ToastPayload, 'id' | 'createdAt'> }
export function founderAsks(): FounderAsk[] {
  const out: FounderAsk[] = []
  for (const e of openEscalations.values()) if (!e.payload.judge) out.push({ key: e.key, sessionId: e.sessionId, kind: 'escalation', ref: e.ref, payload: e.payload, asked: e.asked })
  for (const [key, c] of openCards) if (!c.permission && c.payload && !openEscalations.has(key)) out.push({ key, sessionId: c.sessionId, kind: 'question', payload: c.payload, asked: c.asked })
  return out
}

/** 389: this ask leaves the founder: its lead holds it now. His card is retired and no pane evidence (typing, a tool
 *  boundary, a turn end) refers to it any more; the lead closes or re-raises it (archived-asks.ts). */
export function takeAskFromFounder(attentionKey: string): boolean {
  const sessionId = openEscalations.get(attentionKey)?.sessionId ?? openCards.get(attentionKey)?.sessionId
  if (!sessionId) return false
  dropPaneEscalation(attentionKey)
  // r4: by its key, whichever PTY its pane has now.
  for (const [pane, q] of paneQuestionAttention) if (q.key === attentionKey) paneQuestionAttention.delete(pane)
  resolveAttentionKey(attentionKey, true)
  return true
}

/** 389 r2: told when an ask the founder held is over by his own act or its answer (answered, marked answered,
 *  superseded, dismissed), never when it merely moved to a lead: an ask that came back to him from a lead is then
 *  settled for good (archived-asks.ts keeps it across restarts until this). */
let askSettledListener: ((attentionKey: string) => void) | null = null
export function setFounderAskSettledListener(fn: ((attentionKey: string) => void) | null): void { askSettledListener = fn }
function founderSettledAsk(attentionKey: string): void {
  try { askSettledListener?.(attentionKey) } catch { /* the card is closed all the same */ }
}

/** 341 r2: retire a card by the attention key `pushToast` returned for it (a question answered after its hand-over). */
export function resolveAttentionNotice(attentionKey: string): void {
  resolveAttentionKey(attentionKey)
}

/** 443 r1: told whenever a card's attention key is retired, by anyone (an answer, a hand-over, a sweep), so a producer
 *  that remembers its cards (the secrets host) never believes a retired one is still on the founder's surfaces. */
const attentionResolvedListeners = new Set<(attentionKey: string) => void>()
export function onAttentionResolved(fn: (attentionKey: string) => void): () => void {
  attentionResolvedListeners.add(fn)
  return () => { attentionResolvedListeners.delete(fn) }
}

function resolveAttentionKey(attentionKey: string, moved = false): void {
  const ask = openEscalations.has(attentionKey) || (openCards.get(attentionKey)?.permission === false)
  try { attentionMetrics().record({ kind: 'closed', key: attentionKey, source: 'toast', rule: 'source-settled' }) } catch { /* closure must still complete */ }
  openCards.delete(attentionKey)
  openEscalations.delete(attentionKey)
  askCardIds.delete(attentionKey)
  if (ask && !moved) founderSettledAsk(attentionKey)
  founderAlerts.release(attentionKey)
  noteResolvedInFlight(attentionKey)
  for (const notice of nativeByAttention.get(attentionKey) ?? []) {
    try { notice.close() } catch { /* native subsystem may already have closed it */ }
    liveNativeNotifications.delete(notice)
  }
  nativeByAttention.delete(attentionKey)
  for (const fn of attentionResolvedListeners) { try { fn(attentionKey) } catch { /* the card is retired all the same */ } }
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.TOAST_PUSH, {
    id: freshId(), createdAt: Date.now(), severity: 'info', title: '', quiet: true,
    resolvedAttentionKey: attentionKey,
  })
}

// Native legacy prompts have no call ID. Hold one content slot per live PTY
// until an explicit Stop/PostToolUse or changed prompt, never generic activity.
const nativePermissionSlots = new Map<string, string>()
export function clearNativePermissionSlot(sessionId: string): void {
  nativePermissionSlots.delete(sessionId)
}

// Workspace Health's notification-noise invariant: what reached the human in
// the last hour, and how much of it had no known responder. A bounded ring of
// three fields per toast, never the text.
const NOTIFICATION_STATS_MAX = 2000
const notificationStatLog: Array<{ at: number; alerted: boolean; agent: boolean; unknownRecipient: boolean }> = []
function recordNotificationStat(t: ToastPayload): void {
  if (!t.title && t.quiet) return // attention-resolution echoes, not notifications
  notificationStatLog.push({ at: t.createdAt, alerted: !t.quiet && !t.muted, agent: !!t.agentNotice, unknownRecipient: !!t.agentNotice && (t.intendedResponder?.kind ?? 'unknown') === 'unknown' })
  if (notificationStatLog.length > NOTIFICATION_STATS_MAX) notificationStatLog.splice(0, notificationStatLog.length - NOTIFICATION_STATS_MAX)
}

export function notificationStats(windowMs: number, now = Date.now()): { windowMs: number; alerts: number; agentAlerts: number; unknownRecipient: number } {
  let alerts = 0, agentAlerts = 0, unknownRecipient = 0
  for (const s of notificationStatLog) {
    if (now - s.at > windowMs || !s.alerted) continue
    alerts++
    if (s.agent) { agentAlerts++; if (s.unknownRecipient) unknownRecipient++ }
  }
  // Count over the time actually observed, so a fresh boot's first minutes
  // are not extrapolated from a single burst.
  const oldest = notificationStatLog.find((s) => now - s.at <= windowMs)?.at
  return { windowMs: oldest != null ? Math.max(Math.min(windowMs, now - oldest), 10 * 60_000) : windowMs, alerts, agentAlerts, unknownRecipient }
}

/** Returns the attention key of the card it emitted (341 r2: so a later answer can retire it); undefined when nothing was. */
export function pushToast(payload: Omit<ToastPayload, 'id' | 'createdAt'>): string | undefined {
  // 306: a stored secret value never reaches a card, the bell, history or an OS banner.
  payload = redactDeep(payload)
  const asked = payload
  // 282: delivery plumbing is the sending agent's (delivery-plumbing.ts tells it), never a founder toast or Needs-you.
  if (isDeliveryPlumbing(payload)) {
    getLogger('toast').warn(`delivery plumbing refused (${payload.agentNotice?.sourceEvent}): ${payload.title.slice(0, 120)}`)
    return
  }
  // 294: a routine raw Claude hook (idle-input notice, turn-done Stop) is card state only, whichever producer sends it.
  if (isCardOnlyHookNotice(payload.agentNotice)) {
    getLogger('toast').debug(`card-only hook kept off the founder (${payload.agentNotice?.sourceEvent}) pane=${payload.agentNotice?.sessionId?.slice(0, 8) ?? '-'}`)
    return
  }
  const wins = BrowserWindow.getAllWindows()
  let escalation = escalationRef(payload.agentNotice)
  if (wins.length === 0) { if (escalation) escalateLog().warn(`[escalate] ${escalation} NOT emitted: no window`); return }
  // User preference gating — applies to both in-app AND native paths.
  const prefs = getNotificationPrefsSync()
  if (prefs.muteAll || SEVERITY_RANK[payload.severity] < SEVERITY_RANK[prefs.minSeverity]) {
    if (escalation) escalateLog().warn(`[escalate] ${escalation} NOT emitted: ${prefs.muteAll ? 'all notifications muted' : `below minimum severity ${prefs.minSeverity}`}`)
    return
  }

  let routeKey: string | undefined
  let routeReason: string | undefined
  let needsYou: ReturnType<typeof verdictFor> | undefined
  /** 671 r2: this ask was calm last time and is loud now (`lastCalm`). */
  let turnedLoud = false
  const originalTitle = payload.title
  // Only typed lifecycle/graph notices enter this policy. Generic/system toasts
  // keep their original behavior, regardless of title or source tab.
  if (payload.agentNotice) {
    let runs: NotificationRun[] = []
    try { runs = getRunStatus() as NotificationRun[] } catch { /* boot: fail open */ }
    // 282: a graph notice names its node's agent. Its pane comes from the run record, never from cwd or a title.
    const graphNode = !payload.agentNotice.sessionId && payload.agentNotice.runId && payload.agentNotice.nodeId
      ? runs.find(r => r.runId === payload.agentNotice!.runId)?.nodes[payload.agentNotice.nodeId] : undefined
    if (graphNode) payload = { ...payload, agentNotice: { ...payload.agentNotice, sessionId: graphNode.liveSessionId ?? graphNode.sessionId, paneId: payload.agentNotice.paneId ?? graphNode.paneId } }
    const origin = payload.agentNotice!.sessionId ? tabStore.findPaneBySessionId?.(payload.agentNotice!.sessionId) : undefined
    payload = { ...payload, agentNotice: { ...payload.agentNotice!, paneId: origin?.leaf.id ?? payload.agentNotice!.paneId } }
    // 282: the agent's own tab and project, when the producer had only its session: the headline names both.
    if (origin && !payload.source?.tabId) {
      let domainId: string | undefined
      try { domainId = tabStore.getTabDomainId?.(origin.tabId) ?? undefined } catch { /* name only */ }
      payload = { ...payload, source: { ...payload.source, tabId: origin.tabId, ...(domainId && !payload.source?.domainId ? { domainId } : {}) } }
    }
    // 341: only a DECLARED kind of ask reaches Needs you (shared/needs-you-class.ts). An item the old pipeline would have
    // made an ask, classed otherwise, goes where its class belongs and never alerts: Health, the owner lead, nowhere,
    // or a quiet routine row (card state and history).
    needsYou = verdictFor(payload.agentNotice, payload) ?? undefined
    if (needsYou && !needsYou.ask && wouldBeAsk(payload.agentNotice)) {
      let tabName = payload.source?.tabName
      try { tabName ??= payload.source?.tabId ? tabStore.getTabDisplayName(payload.source.tabId) ?? undefined : undefined } catch { /* named by its key */ }
      if (escalation) escalateLog().info(`[escalate] ${escalation} not an ask: ${needsYou.cls} [${needsYou.rule}]`)
      if (rerouteNonAsk({ ...payload, source: { ...payload.source, ...(tabName ? { tabName } : {}) } }, needsYou)) return
      const was = payload.agentNotice!
      payload = { ...payload, quiet: true, nativeFallback: false, ttlMs: payload.ttlMs === 0 ? 20_000 : payload.ttlMs, severity: payload.severity === 'error' ? 'error' : 'info',
        agentNotice: { ...was, kind: was.kind === 'failure' ? 'failure' : 'routine', humanRequest: undefined, turnWait: undefined } }
      escalation = undefined
    }
    const context = notificationContext(payload.agentNotice!, runs, sessionId => !!tabStore.findPaneBySessionId?.(sessionId), paneOwnership)
    // Recorded delegation still quiets routine work, but an absent lead must
    // not strand an actionable request. Keep ownership unknown and fail open.
    if (context.responsibleLeadSessionId && tabStore.findPaneBySessionId) {
      try {
        if (!tabStore.findPaneBySessionId(context.responsibleLeadSessionId)) context.responsibleLeadSessionId = undefined
      } catch { context.responsibleLeadSessionId = undefined }
    }
    if (!payload.agentNotice!.humanRequest && context.agentKey && prefs.agentRelationships?.[context.agentKey] === 'user') {
      payload = { ...payload, agentNotice: { ...payload.agentNotice!, humanRequest: { basis: 'direct-user', reason: 'Explicit persistent direct-user relationship' } } }
    }
    const responder = intendedResponder(payload.agentNotice!, context)
    const quiet = quietAgentNotice(payload.agentNotice!, context, prefs.agentModes)
    const notice = payload.agentNotice!
    const originKey = context.agentKey ?? notice.sessionId ?? notice.runId ?? payload.source?.tabId ?? payload.source?.domainId ?? freshId()
    // 671 r1: whether it alerts is part of what it is. A calm copy must never swallow the same ask arriving loud (its agent
    // now blocked on a question), nor a loud one the calm repeat.
    const calmKey = needsYou?.ask && needsYou.calm ? ':calm' : ''
    const askKey = notice.incidentId ? JSON.stringify([originKey, notice.incidentId, notice.kind, responder.kind]) : `${originKey}:${notice.kind}:${responder.kind}`
    const wasCalm = lastCalm.get(askKey)
    if (notice.kind !== 'routine') {
      lastCalm.delete(askKey)
      lastCalm.set(askKey, !!calmKey)
      if (lastCalm.size > 2000) lastCalm.delete(lastCalm.keys().next().value!)
    }
    turnedLoud = wasCalm === true && !calmKey
    // 671 r3: any change of the alert decision is news (calm again inside the window too), but the filters still RECORD it,
    // so an identical repeat of the renewed alert is folded as before (no second banner).
    const changedCalm = wasCalm !== undefined && wasCalm !== !!calmKey
    const key = notice.incidentId
      ? JSON.stringify([originKey, notice.incidentId, notice.kind, responder.kind, ...(calmKey ? ['calm'] : [])])
      : `${originKey}:${notice.kind}:${responder.kind}${calmKey}:${payload.detail ?? payload.title}`
    const replay = notice.delivery === 'snapshot' || notice.delivery === 'replay'
    // Identified requests repeat throughout a native approval cycle. Twenty
    // seconds is not a new prompt. Unknown identity keeps the short fail-open
    // window so identical text cannot indefinitely hide a later human question.
    const retention = notice.incidentId && notice.kind !== 'routine' ? 24 * 60 * 60 * 1000 : 20_000
    const legacyPermission = !!origin && notice.kind === 'permission' && !notice.incidentId &&
      (notice.legacyCodexPermission || notice.humanRequest?.basis === 'native-permission' || notice.sourceEvent === 'claude-hook:notification') && notice.sessionId
    let heldPermission = false
    if (legacyPermission && !quiet && !replay) {
      for (const sessionId of nativePermissionSlots.keys()) {
        if (!tabStore.findPaneBySessionId?.(sessionId)) nativePermissionSlots.delete(sessionId)
      }
      heldPermission = nativePermissionSlots.get(legacyPermission) === key
      if (!heldPermission) {
        nativePermissionSlots.set(legacyPermission, key)
        if (nativePermissionSlots.size > 1000) nativePermissionSlots.delete(nativePermissionSlots.keys().next().value!)
      }
    }
    const seenBefore = !quiet && !replay && !legacyPermission && agentDedup.duplicate(key, Date.now(), retention)
    const duplicate = heldPermission || (seenBefore && !changedCalm)
    routeKey = createHash('sha256').update(key).digest('hex')
    routeReason = replay ? 'replay' : quiet ? 'policy' : duplicate ? 'duplicate' : 'alert'
    let title = payload.title
    const waitingFor = notice.kind !== 'routine' && responder.kind !== 'human' ? responder.kind : undefined
    if (waitingFor) {
      const lead = responder.kind === 'lead' ? tabStore.findPaneBySessionId?.(responder.sessionId) : undefined
      const label = lead && tabStore.getTabDisplayName(lead.tabId)
      title = waitingFor === 'lead' ? `Waiting for lead${label ? ` · ${label}` : ''}` : 'Unresolved request · responder unknown'
    }
    payload = {
      ...payload, updateOnly: payload.updateOnly || duplicate, title, quiet: !!payload.quiet || quiet || duplicate || replay,
      intendedResponder: responder, waitingFor,
      attentionKey: notice.legacyCodexPermission
        ? JSON.stringify(['codex-native-permission', originKey, notice.sessionId])
        : notice.incidentId ? JSON.stringify([originKey, notice.incidentId]) : originKey,
      coordinatorSessionId: context.coordinatorSessionId,
    }
  }

  // Sticky-toast dedup (Claude's Notification hook fires every prompt cycle, so
  // a waiting tab would flood the stack with identical "Claude needs you" cards)
  // lives in the RENDERER (ToastContainer), keyed by source tab/domain against
  // the currently-visible toasts. Doing it there — not via a main-side map —
  // means dismissing a sticky immediately unblocks the next one, and a renderer
  // reload can't strand a permanent block. main forwards every toast.
  // Resolve tab name so the renderer can show the originating tab without
  // an extra IPC round-trip.
  if (payload.source?.tabId && !payload.source.tabName) {
    try {
      const name = tabStore.getTabDisplayName(payload.source.tabId)
      if (name) {
        payload = {
          ...payload,
          source: { ...payload.source, tabName: name },
        }
      }
    } catch (err) {
      // Never silent: a swallowed failure here is exactly how the toasts lost
      // their labels for months. Only reachable if tab-store isn't evaluated
      // yet (boot-order TDZ) — worth knowing about.
      getLogger('toast').warn('tab name lookup failed', err)
    }
  }
  // Resolve the source project's name + icon so both the in-app card and
  // the OS notification can show WHICH project's agent is talking. One
  // indexed sqlite get — cheap enough to run per toast, and centralizing
  // it here means every producer (escalate, hooks, agent-exit, …) gets
  // the branding without each resolving it themselves.
  if (
    payload.source?.domainId &&
    (!payload.source.domainName || (!payload.source.projectIcon && !payload.source.projectIconDataUrl))
  ) {
    try {
      const row = getDb()
        .select({ name: domains.name, icon: domains.icon, iconDataUrl: domains.iconDataUrl })
        .from(domains)
        .where(eq(domains.id, payload.source.domainId))
        .get()
      if (row) {
        payload = {
          ...payload,
          source: {
            ...payload.source,
            domainName: payload.source.domainName ?? row.name ?? undefined,
            projectIcon: payload.source.projectIcon ?? row.icon ?? undefined,
            projectIconDataUrl: payload.source.projectIconDataUrl ?? row.iconDataUrl ?? undefined,
          },
        }
      }
    } catch (err) {
      getLogger('toast').warn('project branding lookup failed', err)
    }
  }
  if (payload.agentNotice && payload.agentNotice.kind !== 'routine') {
    const notice = payload.agentNotice
    const leaf = notice.sessionId ? tabStore.findPaneBySessionId?.(notice.sessionId)?.leaf : undefined
    const leadPane = payload.coordinatorSessionId ? tabStore.findPaneBySessionId?.(payload.coordinatorSessionId) : undefined
    // A recorded, still-resolvable lead only; never "unknown" in the headline.
    const lead = notice.permissionCoordinator?.name ?? (leadPane ? leadPane.leaf.userTitle ?? leadPane.leaf.agentIdentity?.name ?? tabStore.getTabDisplayName(leadPane.tabId) : undefined)
    // 341 (4): the item shows the ask itself, never a routing reason (`why:` lives on `attention.why`).
    if (needsYou?.ask) payload = { ...payload, detail: askText(payload.detail) }
    const shaped = presentAgentNotice({
      notice, title: originalTitle, detail: payload.detail, project: payload.source?.domainName, coordinator: lead ?? undefined,
      // 282: never nameless. Without a resolvable pane the notice is named by its session (or graph node), not "An agent".
      agent: { name: leaf?.userTitle ?? leaf?.agentIdentity?.name ?? payload.source?.tabName ?? unresolvedAgentName(notice), role: leaf?.agentIdentity?.role, provider: leaf?.paneKind },
      waitingForLead: notice.permissionCoordinator?.stage === 'waiting', source: payload.source,
      waitingOn: notice.questionCoordinator?.stage === 'waiting' ? `waiting on ${notice.questionCoordinator.name}` : undefined,
    })
    if (shaped) {
      const responder = payload.intendedResponder
      payload = { ...payload, title: shaped.title, detail: shaped.detail, presentation: shaped.presentation,
        actions: shaped.presentation.showAgent && !payload.actions?.some(a => a.action === SHOW_AGENT_ACTION)
          ? [...(payload.actions ?? []), { label: 'Show agent', action: SHOW_AGENT_ACTION }] : payload.actions,
        // Plain-language reason for native approvals; producer evidence stays on agentNotice.
        // The fallback follows the card, not the hook: an AskUserQuestion also
        // arrives as a native prompt, and "Only you can approve this request"
        // is not true of a question — there is nothing to approve.
        intendedResponder: responder?.kind === 'human' && responder.basis === 'native-permission'
          ? { ...responder, reason: shaped.presentation.explanation
              ?? (shaped.presentation.kind === 'answer' ? 'Only you can answer this' : 'Only you can approve this request') } : responder }
    }
  }
  // Attention policy (docs/PLAN-ATTENTION.md): HOW this reaches the human — now / next-sitting / digest / board / mute.
  // Runs after the agent-notice policy (who it is for) and the presentation; a failure here never loses an item.
  if (!payload.updateOnly) {
    try {
      const applied = attentionPolicyHost().apply(payload)
      // The poster's report only: it never changes what reaches the founder.
      if (escalation) { try { noteEscalationHold(escalation, applied.decision) } catch { /* no decision to report */ } }
      if (!applied.payload) {
        getLogger('toast').info(`attention: ${applied.item.class} → ${applied.decision.channel} [${applied.decision.rule}] held/dropped: ${payload.title.slice(0, 80)}`)
        if (escalation) escalateLog().warn(`[escalate] ${escalation} held by the attention policy: ${applied.decision.channel} [${applied.decision.rule}]`)
        return
      }
      payload = applied.payload
    } catch (err) { getLogger('toast').warn('attention policy failed; retaining quietly', err); payload = { ...payload, quiet: true, nativeFallback: false } }
  }
  // 341 (5): every ask carries one-click "Not a question" (the card and its Needs-you row).
  if (needsYou?.ask && payload.agentNotice && !payload.agentNotice.limitStop && !payload.quiet && !payload.updateOnly) {
    const button = notAQuestionButton(payload.agentNotice, needsYou, payload.attentionKey)
    if (button && !payload.actions?.some(a => a.action.startsWith(NOT_A_QUESTION_ACTION))) payload = { ...payload, actions: [...(payload.actions ?? []), button] }
  }
  const full: ToastPayload = { id: freshId(), createdAt: Date.now(), ttlMs: 5000, ...payload }
  // 671: a calm ask is recorded like a muted one and never alerts. First: it is never a card on his screen for 297 to fold
  // a repeat into, and never noted for 362's look-away alert (the renderer skips `calm` there too). Counted as `calm`.
  if (needsYou?.ask && needsYou.calm && !full.quiet && !full.updateOnly) {
    full.muted = true
    full.calm = needsYou.calm
    try { attentionMetrics().record({ kind: 'calm', key: full.attentionKey ?? full.id, source: full.agentNotice?.sourceEvent ?? 'agent', rule: needsYou.calm, ...(full.agentNotice?.paneId ? { agent: `pane:${full.agentNotice.paneId}` } : {}) }) }
    catch (err) { getLogger('toast').warn('calm audit failed', err) }
  }
  if (needsYou?.ask && full.agentNotice) full.askSource = askSource(needsYou)
  // 297: an exact repeat of the ask the founder can still see is folded into that card (an in-place update, no flash);
  // anything else, a different ask or one whose card he dismissed, alerts as usual.
  const ask = full.agentNotice
  if (ask?.kind === 'question' && full.title && !full.quiet && !full.waitingFor && !full.updateOnly && !full.calm) {
    const pane = ask.paneId ?? ask.sessionId ?? (ask.conversationId ? `conversation:${ask.conversationId}` : undefined)
    const d = pane ? founderAlerts.decide(pane, askFingerprint(ask, full), full.attentionKey, full.createdAt) : { flash: true as const }
    // 671 r3: a renewed (calm -> loud) ask is decided here too, so the window knows it is on his screen, but never folded.
    if (!d.flash && !turnedLoud) Object.assign(full, { noFlash: true, updateOnly: true, attentionKey: d.visibleKey })
  }
  // 362: a notice about the agent on the founder's screen (window focused, its pane shown) is recorded, never flashed: no
  // card, no sound, no OS banner. For an ask (sticky) its pane is noted: on look-away its still-open asks alert once.
  const aboutPane = full.agentNotice?.paneId
  if (aboutPane && !full.quiet && !full.updateOnly && !full.noFlash && !full.calm && founderView.mutes(aboutPane)) {
    full.muted = true
    if ((full.ttlMs ?? 5000) === 0) founderView.noteMuted(aboutPane)
  }
  // 460: count an actual new interruption after dedup and foreground suppression.
  if (!full.quiet && !full.updateOnly && !full.noFlash && !full.muted && (full.attention?.channel === 'now' || full.attention?.channel === 'next-sitting')) {
    try { attentionMetrics().record({ kind: 'shown', key: full.attentionKey ?? full.id, source: full.agentNotice?.sourceEvent ?? full.attention.class ?? 'system', rule: full.attention.rule, admission: full.attention.admission, channel: full.attention.channel }) }
    catch (err) { getLogger('toast').warn('interrupt audit failed', err) }
  }
  recordNotificationStat(full)
  noteAskCard(full)
  if (full.agentNotice) rememberQuestion(full.agentNotice, full.attentionKey, full.createdAt)
  rememberOpenCard(full, asked)
  if (escalation) {
    rememberEscalation(full)
    rememberOpenEscalation(full, asked)
    escalateLog().info(`[escalate] ${escalation} emitted toast=${full.id} key=${full.attentionKey ?? '-'} decision=${routeReason ?? '-'} quiet=${!!full.quiet} sticky=${full.ttlMs === 0} recipient=${full.intendedResponder?.kind ?? 'unknown'}${full.updateOnly ? ' updateOnly' : ''}${full.muted ? ' muted (his pane on screen)' : ''}`)
  }
  if (full.agentNotice) getLogger('toast').info('agent-notification-route', {
    id: full.id, processId: process.pid, runtime: process.env.VITEST ? 'test' : 'app',
    // An agent headline carries requested-command text; log only who/what, never the command.
    title: (full.presentation ? `${full.presentation.agent.name ?? 'Unnamed agent'} · ${full.presentation.label}` : full.title).slice(0, 200), originalTitle: originalTitle.slice(0, 200), sourceEvent: full.agentNotice.sourceEvent ?? (full.agentNotice.scope === 'graph' ? 'graph-lifecycle' : 'unspecified-agent-event'),
    dedupeKey: routeKey, decision: routeReason, delivery: full.agentNotice.delivery ?? 'live',
    idScope: full.agentNotice.incidentId ? 'incident' : 'content-window',
    scope: full.agentNotice.scope ?? 'agent', kind: full.agentNotice.kind,
    paneId: full.agentNotice.paneId ?? null, sessionId: full.agentNotice.sessionId ?? null, tabId: full.source?.tabId,
    provenance: full.agentNotice.recordedDelegation?.kind ?? (full.agentNotice.runId ? 'graph' : 'unknown'),
    recipient: full.intendedResponder?.kind ?? 'unknown', quiet: !!full.quiet,
    ...(needsYou ? { needsYou: needsYou.ask ? `ask:${needsYou.kind}${needsYou.need ? `:${needsYou.need}` : ''}` : needsYou.cls, needsYouRule: needsYou.rule } : {}), ...(full.noFlash ? { flash: 'held: exact repeat of the card on screen, updated in place' } : {}), ...(full.calm ? { flash: `calm: its agent reported it is not blocked (${full.calm}); in Needs you, no alert` } : full.muted ? { flash: 'muted: its pane is on the founder\'s screen' } : {}),
  }) // Bounded title requested for diagnosis; no detail/body, draft or raw dedupe input.


  for (const win of wins) {
    win.webContents.send(IPC.TOAST_PUSH, full)
  }

  // Native (OS) notifications fire only when no window is focused — exactly the
  // flood scenario, since Claude's Notification hook re-fires each prompt cycle.
  // Throttle repeated NATIVE fires from the same sticky source to one per 20s.
  // Time-bounded (not a permanent slot) so it self-heals and can never strand
  // future escalations the way a dismiss-keyed map did. The in-app card flood
  // is deduped separately in the renderer (ToastContainer).
  if (!payload.quiet && !full.noFlash && !full.muted && shouldFireNative(payload)) {
    const srcKey = payload.source?.tabId ?? payload.agentNotice?.paneId ?? payload.agentNotice?.sessionId ?? payload.source?.domainId
    const isSticky = (payload.ttlMs ?? 5000) === 0
    let fire = true
    if (isSticky && srcKey) {
      const now = Date.now()
      for (const [key, at] of lastNativeBySource) if (now - at >= 20_000) lastNativeBySource.delete(key)
      if (now - (lastNativeBySource.get(srcKey) ?? 0) < 20_000) fire = false
      else lastNativeBySource.set(srcKey, now)
    }
    if (fire) fireNative(full)
  }
  return full.attentionKey
}

/** Last native-notification fire time (ms) per source tab/domain — throttles
 *  repeated OS notifications from a tab whose Notification hook keeps firing. */
const lastNativeBySource = new Map<string, number>()
