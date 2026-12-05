/**
 * Toast action registry. A toast's buttons come back to main as
 * TOAST_ACTION with the action string; the dispatcher (update-notifier.ts
 * owns the IPC handler) tries these first, so a feature can offer a button
 * without adding a case there. Actions are namespaced `feature:verb`.
 */
import { MONITOR_INCIDENT_ACTION } from '../../shared/monitor-incident'
import { NEEDS_YOU_DISCARD_ACTION, NEEDS_YOU_DISMISS_ACTION } from '../../shared/needs-you-class'
import { LIMIT_STOP_ACTION } from '../../shared/limit-stop'

/** 438 r2: what a handler may answer. Nothing or true: done. false, or `{ ok: false, reason }`: it did not happen. */
export type ToastActionOutcome = void | boolean | { ok: true } | { ok: false; reason: string }
export type ToastActionResult = { ok: true } | { ok: false; reason: string }
type Handler<A extends unknown[]> = (...args: A) => ToastActionOutcome | Promise<ToastActionOutcome>

const handlers = new Map<string, Handler<[toastId: string]>>()
/** `feature:verb:` prefixes for actions that carry ids; the handler gets the whole action. */
const prefixes = new Map<string, Handler<[action: string, toastId: string]>>()
/** 438 r2: the Needs-you clearing actions. Their answer is the handler's real completion (a throw, false or a reason is
 *  a failure the row shows, and its buttons come back); every other action is started and acknowledged at once. */
const COMPLETION_PREFIXES = [MONITOR_INCIDENT_ACTION, NEEDS_YOU_DISMISS_ACTION, NEEDS_YOU_DISCARD_ACTION]
/** 439 s1 r2 (the agent's review #1): prefixes whose handler must see WHO sent the action (the IPC event), because the action
 *  answers for the human (secrets). Tried before every other handler; without an event they are refused, never run,
 *  and never fall through to a plain handler. */
const senderChecked = new Map<string, Handler<[action: string, toastId: string, event: unknown]>>()
/** 519: sender-checked prefixes whose answer is the handler's real completion (the row shows a refusal's reason). */
const senderCompletion = new Set<string>([LIMIT_STOP_ACTION])

export function registerToastActionPrefix(prefix: string, fn: Handler<[action: string, toastId: string]>): () => void {
  prefixes.set(prefix, fn)
  return () => { if (prefixes.get(prefix) === fn) prefixes.delete(prefix) }
}

/** A prefix whose handler checks the sender itself (it receives the TOAST_ACTION IPC event). */
export function registerSenderCheckedToastActionPrefix(prefix: string, fn: Handler<[action: string, toastId: string, event: unknown]>, opts: { completion?: boolean } = {}): () => void {
  senderChecked.set(prefix, fn)
  if (opts.completion) senderCompletion.add(prefix)
  return () => { if (senderChecked.get(prefix) === fn) { senderChecked.delete(prefix); if (prefix !== LIMIT_STOP_ACTION) senderCompletion.delete(prefix) } }
}

export function registerToastAction(action: string, fn: Handler<[toastId: string]>): () => void {
  handlers.set(action, fn)
  return () => { if (handlers.get(action) === fn) handlers.delete(action) }
}

const reasonOf = (err: unknown) => (err instanceof Error ? err.message : String(err)) || 'it failed'
const resultOf = (out: ToastActionOutcome): ToastActionResult =>
  out === undefined || out === true ? { ok: true } : out === false ? { ok: false, reason: 'it was refused' }
    : out.ok ? { ok: true } : { ok: false, reason: out.reason || 'it was refused' }

/** Runs the handler that takes `action`; null when none does. A completion action's handler is called at once and its
 *  answer is what it did (synchronous when the handler is); any other is started on a microtask and answers ok.
 *  `event` is the TOAST_ACTION IPC event, for sender-checked prefixes (439). */
export function runToastAction(action: string, toastId: string, event?: unknown): ToastActionResult | Promise<ToastActionResult> | null {
  for (const [prefix, sf] of senderChecked) {
    if (!action.startsWith(prefix)) continue
    if (event === undefined) return { ok: false, reason: 'not sent from the app window' }
    if (senderCompletion.has(prefix)) {
      try { return Promise.resolve(sf(action, toastId, event)).then(resultOf, err => ({ ok: false, reason: reasonOf(err) })) }
      catch (err) { return { ok: false, reason: reasonOf(err) } }
    }
    void Promise.resolve().then(() => sf(action, toastId, event)).catch(() => undefined)
    return { ok: true }
  }
  const fn = handlers.get(action)
  if (fn) {
    void Promise.resolve().then(() => fn(toastId)).catch(() => undefined)
    return { ok: true }
  }
  for (const [prefix, pf] of prefixes) {
    if (!action.startsWith(prefix)) continue
    if (!COMPLETION_PREFIXES.includes(prefix)) {
      void Promise.resolve().then(() => pf(action, toastId)).catch(() => undefined)
      return { ok: true }
    }
    try {
      const out = pf(action, toastId)
      return out instanceof Promise ? out.then(resultOf, (err) => ({ ok: false, reason: reasonOf(err) })) : resultOf(out)
    } catch (err) {
      return { ok: false, reason: reasonOf(err) }
    }
  }
  return null
}

/** True when a registered handler took the action. A completion action (above) answers with its real result instead:
 *  false when it threw or refused, a promise of that when its handler is asynchronous. */
export function dispatchToastAction(action: string, toastId: string, event?: unknown): boolean | Promise<boolean> {
  const r = runToastAction(action, toastId, event)
  if (!r) return false
  return r instanceof Promise ? r.then((x) => x.ok) : r.ok
}
