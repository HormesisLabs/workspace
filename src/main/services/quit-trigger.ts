/**
 * 654 · who asked this instance to quit, and whether a human may be asked about it.
 *
 * The founder kept getting "Quit Hormesis Workspace?" out of nowhere. They were the soak and real-app rigs' secondary
 * instances: a rig stops its app with SIGTERM, Electron turns that into an ordinary quit (Node never sees the signal,
 * docs/startup-and-quit.md), the busy-agent guard held the quit and showed its sheet on the founder's screen (a rig
 * window is transparent, its sheet is not), and the rig SIGKILLed the app 30 s later. Nothing logged which instance
 * asked, or why it was quitting, so the prompts looked random.
 *
 * Two things live here, both pure so they can be tested without Electron:
 *  - RIG QUIT CONSENT: a rig launches its instance with HORMESIS_RIG_QUIT_CONSENT=1. It counts only in a SECONDARY
 *    instance (the founder's app is the primary and ignores it, whatever its env says), it is read once at start-up and
 *    removed from the environment (no pane, agent or relaunch inherits it), and nothing at runtime can set it.
 *  - THE TRIGGER: every quit logs one line naming what started it and which instance it is.
 */

import { isSecondaryInstance } from './instance'

type Env = Record<string, string | undefined>

export const RIG_QUIT_CONSENT_ENV = 'HORMESIS_RIG_QUIT_CONSENT'

/**
 * Read (and remove) the rig's launch-time quit consent. True only for a secondary instance launched with
 * HORMESIS_RIG_QUIT_CONSENT=1. The variable is deleted either way, so nothing this process starts inherits it — and a
 * primary started from one of this instance's panes could not use it anyway.
 */
export function takeRigQuitConsent(env: Env = process.env): boolean {
  const said = env[RIG_QUIT_CONSENT_ENV] === '1'
  delete env[RIG_QUIT_CONSENT_ENV]
  return said && isSecondaryInstance(env)
}

/** What a quit's log line says about the instance quitting. */
export interface InstanceFacts {
  pid: number
  secondary: boolean
  rigQuitConsent: boolean
  apiPort: number
  userData: string
  packaged: boolean
}

export function describeInstance(f: InstanceFacts): string {
  const kind = f.secondary ? (f.rigQuitConsent ? 'secondary (rig, launched with quit consent)' : 'secondary') : 'primary'
  return `${kind} pid ${f.pid}, API port ${f.apiPort}, ${f.packaged ? 'packaged' : 'dev'} build, data ${f.userData}`
}

/** The app.quit() call in progress, if any: Electron emits before-quit synchronously inside app.quit(). */
export interface QuitCall {
  at: number
  /** The first stack frame outside this module and Electron: the function that called app.quit(). */
  caller: string
}

/** The caller of app.quit() from an Error stack: the first frame that is not the wrapper (found by its function name:
 *  the main bundle puts every module in one file), Node or Electron internals, or a builtin. */
export function callerFromStack(stack: string | undefined): string {
  const frames = (stack ?? '').split('\n').slice(1).map((l) => l.trim()).filter((l) => l.startsWith('at '))
  const own = frames.find((l) => !/hwTrackedQuit|node:internal|node:electron|electron\/js2c|\(<anonymous>\)$/.test(l))
  return own ? own.replace(/^at /, '').replace('file://', '').slice(0, 300) : 'unknown caller'
}

/**
 * Wrap `app.quit` so a before-quit can tell an in-app call (and which one) from a quit Electron started natively. The
 * wrapper keeps the original's behaviour exactly; it only notes the caller for the length of the call.
 */
export function trackQuitCalls(app: { quit: () => void }, now: () => number = Date.now): { current: () => QuitCall | null } {
  const original = app.quit.bind(app)
  let current: QuitCall | null = null
  app.quit = function hwTrackedQuit() {
    const outer = current
    current = { at: now(), caller: callerFromStack(new Error().stack) }
    try { original() } finally { current = outer }
  }
  return { current: () => current }
}

export type QuitTrigger =
  | { kind: 'window-close' }
  | { kind: 'app-quit'; caller: string; intent: 'quit' | 'restart' }
  | { kind: 'native'; appInFront: boolean }
  | { kind: 'session-end' }

/**
 * The words for a trigger. A quit Electron started itself (no app.quit() caller) is ⌘Q / the app menu's Quit, the
 * Dock's Quit, an Apple Event, or a signal — Electron cannot tell them apart. Whether the app was in front narrows it:
 * ⌘Q needs it in front; a rig's SIGTERM reaches a background (never-focused) instance.
 */
export function describeTrigger(t: QuitTrigger): string {
  switch (t.kind) {
    case 'window-close': return 'window close (its close button, ⌘W or the window menu)'
    case 'session-end': return 'OS shutdown, restart or logout'
    case 'app-quit': return `app.quit() from ${t.caller}${t.intent === 'restart' ? ' (a restart: relaunch or update install)' : ''}`
    case 'native': return t.appInFront
      ? 'no app.quit() caller, app in front: ⌘Q / app menu Quit, or a signal or Apple Event'
      : 'no app.quit() caller, app in background: Dock Quit, an Apple Event or a signal (a rig stops its instance with SIGTERM)'
  }
}

/** What the guard did with a quit: asked, or why it did not. */
export type QuitGuardOutcome = 'asking' | 'rig-consent' | 'nothing-to-ask' | 'session-end'

/** The one log line a quit writes at the busy-agent guard. */
export function quitGuardLine(opts: { outcome: QuitGuardOutcome; trigger: QuitTrigger; instance: string; busy: number; runs: number }): string {
  const what = opts.outcome === 'asking' ? 'asking the human (sheet)'
    : opts.outcome === 'rig-consent' ? 'not asking: rig instance launched with quit consent'
    : opts.outcome === 'session-end' ? 'not asking: the OS is ending the session'
    : 'not asking: nothing busy'
  return `quit guard: ${what}; trigger: ${describeTrigger(opts.trigger)}; ${opts.busy} busy agent(s), ${opts.runs} run(s) in flight; instance: ${opts.instance}`
}
