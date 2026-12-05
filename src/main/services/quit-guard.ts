/**
 * "Quit Hormesis Workspace?" decision logic, kept out of the
 * app-lifecycle wiring so it can be tested.
 *
 * The rule that matters: the SAME decision governs closing the window and
 * quitting the app, and confirming once covers the whole teardown. Before this,
 * only `before-quit` asked — but closing the window destroys the renderer
 * first, so a cancel had to rebuild the window, and a fresh renderer remounts
 * every pane and replays every journal. Cancelling a shutdown therefore looked
 * exactly like the workspace restarting itself.
 */

import type { AgentPaneState } from '../../shared/agent-busy'

/** One pane worth warning about: what it is doing, and what to call it. */
export interface BusyAgent {
  sessionId: string
  state: AgentPaneState
  /** The agent's name as Home shows it (243: `agentShortName`, never the tab title). Absent when the pane can't be
   *  resolved (it still gets counted; it just can't be named). */
  name?: string
  /** 373: the startup screen holding it (agent-dialogs kind), when that is what makes it `blocked`. */
  dialog?: string
}

/**
 * 373: a pane on its CLI's first-run setup screens — sign in, and Claude's text-style picker that comes before it on a
 * restored pane — loses nothing on quit: the agent is restored and the CLI asks again. It is not "waiting on you (its
 * question is dropped)" and never a reason to ask (369: 3 of 3 quits before signing in asked). Other startup screens
 * keep the warning: a brief may be held behind folder trust.
 */
const SETUP_SCREENS: ReadonlySet<string> = new Set(['login', 'theme'])
export const losesWorkOnQuit = (a: BusyAgent): boolean => !a.dialog || !SETUP_SCREENS.has(a.dialog)

/** One graph run worth warning about: still scheduling, with nodes in flight
 *  (D44: an install restart cut a scheduled report mid-node). */
export interface RunningRun {
  runId: string
  graph: string
  /** Nodes running or awaiting review. */
  nodes: string[]
  /** Started by the graph's schedule (a watcher, an hourly brief): recurring work that never "finishes", so it is
   *  never waited for (243). */
  scheduled: boolean
}

/** What the human chose in the modal. */
export type TeardownChoice = 'proceed' | 'cancel' | 'wait'

export interface TeardownDecision {
  /** Let the close / quit proceed. */
  proceed: boolean
  /** True when this call is what obtained the user's consent — the caller
   *  records it so the next stage of teardown doesn't ask again. */
  consentGiven: boolean
  /** "Quit when replies finish": the teardown is deferred, not cancelled — the
   *  caller arms the watcher that performs it once the finite work is done. */
  wait?: boolean
}

export function decideTeardown(opts: {
  /** Panes mid-response or paused at a prompt. */
  busy: readonly BusyAgent[]
  /** Graph runs still scheduling with nodes in flight. */
  runs?: readonly RunningRun[]
  /** Has the user already said "Quit" during this teardown? */
  alreadyConfirmed: boolean
  /** OS shutdown/restart/logout must never wait for a human answer. */
  sessionEnding?: boolean
  /** Shows the modal. Returns true (or 'proceed') for "Quit", 'wait' for
   *  "Quit when … finish". Not called when there is nothing to warn
   *  about — no dialog for an idle workspace. */
  ask: (busy: readonly BusyAgent[], runs: readonly RunningRun[]) => boolean | TeardownChoice
}): TeardownDecision {
  const runs = opts.runs ?? []
  if (!teardownNeedsAsking({ ...opts, runs })) return { proceed: true, consentGiven: false }
  return teardownOutcome(opts.ask(opts.busy, runs))
}

/** Whether a teardown has anything to ask about: busy agents or runs in flight, and no "Quit" yet. */
export function teardownNeedsAsking(opts: { busy: readonly BusyAgent[]; runs?: readonly RunningRun[]; alreadyConfirmed: boolean; sessionEnding?: boolean }): boolean {
  return !opts.sessionEnding && !opts.alreadyConfirmed && (opts.busy.some(losesWorkOnQuit) || (opts.runs ?? []).length > 0)
}

function teardownOutcome(said: boolean | TeardownChoice): TeardownDecision {
  if (said === 'wait') return { proceed: false, consentGiven: false, wait: true }
  const proceed = said === true || said === 'proceed'
  return { proceed, consentGiven: proceed }
}

/**
 * 232 · the same decision, with the question asked WITHOUT holding the main thread (a sheet on the window). The
 * synchronous modal held it: an instance asked to quit while an agent was busy — by SIGTERM, which nobody sees — sat in
 * the dialog, could not answer the single-instance handshake, and the next launch hung invisibly (QA-14, 5/5 relaunches).
 * With the main thread live, a relaunch hands off to this instance, which comes forward with its question showing.
 */
export async function decideTeardownAsync(opts: {
  busy: readonly BusyAgent[]
  runs?: readonly RunningRun[]
  alreadyConfirmed: boolean
  /** OS shutdown/restart/logout must never wait for a human answer. */
  sessionEnding?: boolean
  ask: (busy: readonly BusyAgent[], runs: readonly RunningRun[]) => Promise<boolean | TeardownChoice>
}): Promise<TeardownDecision> {
  const runs = opts.runs ?? []
  if (!teardownNeedsAsking({ ...opts, runs })) return { proceed: true, consentGiven: false }
  return teardownOutcome(await opts.ask(opts.busy, runs))
}

/**
 * 243 · the name the dialog calls an agent: a name the human gave the pane stays as is; an automatic identity
 * ("the agent — Agent") drops its role suffix. Never the tab title of a split tab, which described the tab, not the agent.
 */
export function agentShortName(p: { displayName: string; identityName?: string }): string | undefined {
  const name = p.displayName.trim()
  if (!name) return undefined
  return name === p.identityName?.trim() ? name.split(' — ')[0].trim() || name : name
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** A bulleted list of up to five names, then "and N more". */
const LIST_CAP = 5
function bullets(names: readonly string[]): string[] {
  const shown = names.length <= LIST_CAP ? names : [...names.slice(0, LIST_CAP), `and ${names.length - LIST_CAP} more`]
  return shown.map((n) => `•  ${n}`)
}

const agentName = (a: BusyAgent): string => a.name?.trim() || 'Untitled pane'

/**
 * The finite work a teardown could wait for — replies in progress and one-shot runs mid-step — worded for the
 * "Waiting for … to finish" toast; '' when there is none. Scheduled runs never count: a watcher or an hourly brief
 * has no end to wait for, so "when done" would never come (243).
 */
export function finiteWorkRemaining(busy: readonly BusyAgent[], runs: readonly RunningRun[]): string {
  const replies = busy.filter((a) => a.state === 'working').length
  const oneShot = runs.filter((r) => !r.scheduled).length
  return [replies ? plural(replies, 'reply', 'replies') : '', oneShot ? plural(oneShot, 'run', 'runs') : ''].filter(Boolean).join(' and ')
}

export interface TeardownQuestion {
  message: string
  detail: string
  /** Electron order: the first button is the primary one on macOS. */
  buttons: string[]
  defaultId: number
  cancelId: number
  proceedId: number
  /** The "Quit when … finish" button, or -1 when there is no finite work to wait for. */
  waitId: number
  /** What that button waits for ('' when there is none): the deferred-quit toast says the same words. */
  waitsFor: '' | 'replies' | 'runs' | 'replies and runs'
}

/**
 * 243 · the question, its facts and its buttons. The founder: "this quit menu needs to be improved" — it was two
 * paragraphs of mechanism, graph ids with step ids, tab titles, and "Wait for runs to finish" offered for scheduled
 * runs that never finish. Now a question; one short bulleted list per kind (the founder's judge note on the
 * three-line version: "a nice list"), capped at five with "and N more"; one line on what reopening does; and a third
 * button only when there is finite work, named for what it waits for.
 *
 * Kept from #102: a pane waiting on you is not called working; it loses a question, not a reply.
 */
export function teardownQuestion(
  busy: readonly BusyAgent[],
  runs: readonly RunningRun[],
  opts: { intent: 'quit' | 'restart'; autoContinue?: boolean },
): TeardownQuestion {
  const working = busy.filter((a) => a.state === 'working')
  const waiting = busy.filter((a) => a.state !== 'working' && losesWorkOnQuit(a))
  const oneShot = runs.filter((r) => !r.scheduled)
  const recurring = runs.filter((r) => r.scheduled)
  // 154: auto-continue is the default; scheduled runs resume on their own either way.
  const auto = opts.autoContinue ?? true

  // One short list per kind (the founder's judge note: "a nice list"): a heading with the count, then the names.
  // Runs by graph name only, never their step ids.
  const sections: string[] = []
  const list = (heading: string, names: readonly string[]) => {
    if (names.length) sections.push([heading, ...bullets(names)].join('\n'))
  }
  list(`${plural(working.length, 'agent', 'agents')} mid-reply`, working.map(agentName))
  list(`${plural(waiting.length, 'agent', 'agents')} waiting on you (${waiting.length === 1 ? 'its question is' : 'their questions are'} dropped)`, waiting.map(agentName))
  list(`${plural(oneShot.length, 'run', 'runs')} mid-step`, oneShot.map((r) => r.graph))
  list(`${plural(recurring.length, 'scheduled run', 'scheduled runs')}, paused until you reopen`, recurring.map((r) => r.graph))
  const cutOff = working.length > 0 || waiting.length > 0 || oneShot.length > 0
  sections.push(
    auto || !cutOff ? 'Everything resumes when you reopen.'
    : recurring.length ? 'Scheduled runs resume when you reopen; the rest waits for Continue.'
    : 'Cut-off work waits for Continue when you reopen.',
  )

  const verb = opts.intent === 'restart' ? 'Restart' : 'Quit'
  const waitsFor: TeardownQuestion['waitsFor'] = working.length && oneShot.length ? 'replies and runs' : working.length ? 'replies' : oneShot.length ? 'runs' : ''
  const buttons = waitsFor ? [verb, `${verb} when ${waitsFor} finish`, 'Cancel'] : [verb, 'Cancel']
  return {
    message: `${verb} Hormesis Workspace?`,
    detail: sections.join('\n\n'),
    buttons,
    defaultId: 0,
    proceedId: 0,
    cancelId: buttons.length - 1,
    waitId: waitsFor ? 1 : -1,
    waitsFor,
  }
}
