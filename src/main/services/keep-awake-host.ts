import { powerMonitor, powerSaveBlocker } from 'electron'
import { visibleAgentStatus, type AgentExecutionVerdict } from '../../shared/agent-visible-status'
import { listRunsForRestore } from './agent-graph/runner'
import { setSleepSpanSource, sleepSpansChanged } from './awake-clock'
import { readBatteryLevel } from './battery-level'
import { KEEP_AWAKE_TICK_MS, KeepAwake, belowBatteryFloor, formatPaused, leadNote, lowBatteryLine, pausedNotice, type BatteryLevel, type FleetAgent, type SleepReport, type SleepSpan } from './keep-awake'
import { lanes } from './lanes/host'
import { getLogger } from './logger'
import { ptyManager } from './pty-manager'
import { questionsHeldByOwners } from './question-coordinator'
import { getRestorePrefsSync } from './settings'
import { tabStore } from './tab-store'
import { pushToast } from './toast'

/**
 * The one wired KeepAwake (428): the readers over the live services, Electron's idle-sleep lock and power events,
 * and the notice. Separate from keep-awake.ts so the decision is tested without Electron.
 */

/** queueInput `source` of the note a lead gets after a sleep. */
export const SLEEP_NOTICE_SOURCE = 'sleep-watch'

const log = () => getLogger('keep-awake')
let service: KeepAwake | undefined
let timer: ReturnType<typeof setInterval> | undefined
let unhook: (() => void) | undefined
const spanListeners = new Set<() => void>()
/** 428c: the battery's last reading, taken only on battery (pmset is a process; the decision stays synchronous). */
let battery: BatteryLevel | null = null
let batteryReading = false

/**
 * The Mac's sleeps of the last seven days (wall-clock ms, oldest first, the last one open while it sleeps), for
 * lane 431's `awakeAge`. Empty before the service starts: its readers then subtract nothing, which is the old behaviour.
 */
export function sleepSpans(): SleepSpan[] {
  return service?.sleepSpans() ?? []
}

/** Called when a sleep has just begun (at `suspend`) and when it has just ended (at `resume` itself, not after the
 *  notice's settle). Returns its unsubscribe. */
export function onSleepSpansChanged(fn: () => void): () => void {
  spanListeners.add(fn)
  return () => { spanListeners.delete(fn) }
}

/** Each pane's liveness verdict (agent-liveness-wiring), once that module has loaded; until then no verdict, which the
 *  projection reads as "nothing known against this pane". Loaded on demand so this file does not pull the liveness
 *  host's own dependencies into every importer. */
let livenessOf: ((sessionId: string) => AgentExecutionVerdict | undefined) | undefined

/**
 * The fleet as the map shows it: panes that still exist (an archived pane is not listed), each with the main-owned
 * VISIBLE status (shared/agent-visible-status), the one agents.list and the cards read. The raw terminal state is not
 * enough: a pane waiting on the live-agent budget is raw `idle` and visibly `queued`; one asleep or stuck is raw
 * `idle` and visibly `unknown`.
 */
function fleetAgents(): FleetAgent[] {
  const panes = tabStore.listActiveAgentPanes()
  const activity = ptyManager.getAgentActivity()
  const inbox = ptyManager.getInboxSnapshot()
  const live = new Set(panes.map((p) => p.paneId))
  return panes.map((p) => {
    const waiting = inbox[p.sessionId]
    let verdict: AgentExecutionVerdict | undefined
    try { verdict = livenessOf?.(p.sessionId) } catch { verdict = undefined }
    const state = visibleAgentStatus(
      activity.get(p.sessionId)?.state ?? 'gone',
      p.restoringAsleep ? 'asleep' : p.restoring,
      ptyManager.getSession?.(p.sessionId),
      verdict,
    ).state
    return {
      paneId: p.paneId,
      state,
      // "Monitoring" is also said of an agent with only a wakeup or a cron due later (agent-monitoring.ts). Only a
      // process of its own running now holds the Mac awake; the tracker names that first when there is one.
      ...(state === 'monitoring' && ptyManager.monitoringWaitOf?.(p.sessionId) === 'background-task' ? { backgroundTask: true } : {}),
      // A message held behind the human's draft, his "Keep parked" or a setup screen moves only when he does.
      parked: !!waiting && waiting.count > 0 && !waiting.draft && !waiting.kept && !waiting.dialog,
      ...(p.spawnedByPaneId && live.has(p.spawnedByPaneId) ? { leadPaneId: p.spawnedByPaneId } : {}),
    }
  })
}

function tellHumanAndLeads(report: SleepReport): void {
  const hhmm = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
  try {
    const floor = report.lowBattery !== undefined ? ` Workspace had stopped keeping it awake at ${report.lowBattery} % battery.` : ''
    pushToast({ severity: 'info', title: pausedNotice(report.count, report.ms), detail: `Asleep from ${hhmm(report.from)} to ${hhmm(report.to)}.${floor}`, ttlMs: 0 })
  } catch (err) {
    log().warn(`could not raise the sleep notice: ${err}`)
  }
  // One draft-safe note per lead whose own agents were paused; a lead that is gone or asleep is not woken for it.
  const panes = tabStore.listActiveAgentPanes()
  for (const [leadPaneId, own] of Object.entries(report.leads)) {
    try {
      const lead = panes.find((p) => p.paneId === leadPaneId)
      if (!lead || !ptyManager.getSession?.(lead.sessionId)) continue
      const handle = ptyManager.queueInput(lead.sessionId, `[workspace] ${leadNote(report, own)}`, { source: SLEEP_NOTICE_SOURCE })
      void handle.delivery.catch(() => {}) // parked or typed, the inbox owns it now
      void handle.decided.catch(() => {})
    } catch (err) {
      log().warn(`could not tell lead ${leadPaneId} of the sleep: ${err}`)
    }
  }
  log().info(`[keep-awake] told the human: ${report.count} paused for ${formatPaused(report.ms)}; leads told: ${Object.keys(report.leads).length}`)
}

export function startKeepAwake(): void {
  if (service) return
  const ka = new KeepAwake({
    readers: {
      agents: fleetAgents,
      leadQuestions: questionsHeldByOwners,
      // The record with the two panes that can move it: whether one of them can is decided with the fleet (laneHolds).
      lanes: () => lanes().list({ open: true }).map((l) => ({ state: l.state, ownerPaneId: l.owner?.paneId ?? null, reviewerPaneId: l.reviewer?.paneId ?? null })),
      // A run between nodes or one that only has a schedule ahead of it has nothing in flight.
      runs: () => listRunsForRestore().filter((r) => !r.finished && !r.interrupted && r.running.length > 0).length,
    },
    blocker: { start: () => powerSaveBlocker.start('prevent-app-suspension'), stop: (id) => { if (powerSaveBlocker.isStarted(id)) powerSaveBlocker.stop(id) } },
    onAC: () => !powerMonitor.isOnBatteryPower(),
    battery: () => battery,
    lowBattery: (percent) => {
      try { pushToast({ severity: 'warn', title: lowBatteryLine(percent), ttlMs: 0 }) } catch (err) { log().warn(`could not raise the low-battery line: ${err}`) }
    },
    // The one switch (key name kept from 428 so saved preferences carry over): on AC and on battery alike.
    enabled: () => getRestorePrefsSync().keepAwakeOnPower,
    now: () => Date.now(),
    log: (line) => log().info(line),
    notify: tellHumanAndLeads,
    setTimer: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t) },
    spansChanged: () => {
      sleepSpansChanged() // 428b: 431's rules set their clocks again when a sleep begins or ends
      for (const fn of [...spanListeners]) { try { fn() } catch (err) { log().warn(`a sleep-span listener failed: ${err}`) } }
    },
  })
  service = ka
  // 428b: the record of sleeps is what 431's "long enough?" rules subtract (awake-clock.ts reads it on every question).
  setSleepSpanSource(() => ka.sleepSpans())
  void import('./agent-liveness-wiring')
    .then((m) => { livenessOf = (id) => m.agentLivenessHost().livenessOf(id) })
    .catch((err) => log().warn(`no liveness verdicts for the keep-awake fleet: ${err}`))
  const look = () => { try { ka.tick() } catch (err) { log().warn(`tick failed: ${err}`) } }
  // 428c: decide on the last reading at once, then read the battery again (on battery only) and decide again when the
  // new reading lands on the other side of the floor.
  const refreshBattery = () => {
    if (!powerMonitor.isOnBatteryPower()) { battery = null; return }
    if (batteryReading) return
    batteryReading = true
    void readBatteryLevel().then((next) => {
      batteryReading = false
      if (service !== ka) return
      const crossed = belowBatteryFloor(next) !== belowBatteryFloor(battery)
      battery = next
      if (crossed) look()
    }, () => { batteryReading = false })
  }
  const tick = () => { look(); refreshBattery() }
  const onSuspend = () => ka.suspend()
  const onResume = () => { ka.resume(); tick() }
  powerMonitor.on('suspend', onSuspend)
  powerMonitor.on('resume', onResume)
  powerMonitor.on('on-ac', tick)
  powerMonitor.on('on-battery', tick)
  unhook = () => {
    powerMonitor.off('suspend', onSuspend)
    powerMonitor.off('resume', onResume)
    powerMonitor.off('on-ac', tick)
    powerMonitor.off('on-battery', tick)
  }
  timer = setInterval(tick, KEEP_AWAKE_TICK_MS)
  timer.unref?.()
  tick()
}

/** The Settings switch changed: act on it now rather than at the next tick. */
export function keepAwakeSettingChanged(): void {
  try { service?.tick() } catch (err) { log().warn(`tick failed: ${err}`) }
}

export function stopKeepAwake(): void {
  if (timer) clearInterval(timer)
  timer = undefined
  unhook?.()
  unhook = undefined
  service?.stop()
  service = undefined
  battery = null
  setSleepSpanSource(() => [])
}
