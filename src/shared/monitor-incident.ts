/**
 * 438 (founder, 17 Oct: "it's impossible to get rid of these"): a failing monitor's Needs-you item. It is not an
 * agent's question: it has no asker and no pane. Main (monitors/delivery.ts) raises it once per incident, keeps its
 * count and last time up to date in place, and clears it when the next valid run recovers. The founder can take it
 * away himself: Pause monitor, Snooze 2 h, Dismiss. Shared by main (the toast actions) and the renderer (the row).
 */

/** What the notice carries about its incident (`agentNotice.monitor`). */
export interface MonitorIncidentNotice {
  /** `<projectId>:<name>` */
  monitorKey: string
  projectName: string
  /** The manifest's name ("errors"): the row's title names it. */
  name: string
  /** `<monitorKey>|run` or `<monitorKey>|cond:<rule>|<entity>`. */
  incidentId: string
  episode: number
  /** 438 r6: the row's round in its episode (absent = 0): with the episode it names the row (`needsYouKey`), so an older
   *  episode's buttons still clear exactly that row. */
  round?: number
  kind: 'run' | 'condition'
  entity?: string | null
  /** Failing runs in this episode, and when the last one finished. */
  failures: number
  lastFailAt: number
}

export type MonitorIncidentVerb = 'pause' | 'snooze' | 'dismiss'
export const MONITOR_INCIDENT_ACTION = 'monitor-incident:'
export const MONITOR_SNOOZE_MS = 2 * 3_600_000
/** The raw script error is details, never a title, and never a wall of text. */
export const MONITOR_DETAIL_MAX = 300

export const MONITOR_INCIDENT_LABEL: Record<MonitorIncidentVerb, string> = { pause: 'Pause monitor', snooze: 'Snooze 2 h', dismiss: 'Dismiss' }

/** `monitor-incident:<verb>:<episode>[~<round>]:<incidentId>`; round 0 keeps the pre-r6 form. */
export function monitorIncidentAction(verb: MonitorIncidentVerb, incidentId: string, episode: number, round = 0): string {
  return `${MONITOR_INCIDENT_ACTION}${verb}:${episode}${round ? `~${round}` : ''}:${encodeURIComponent(incidentId)}`
}

export function parseMonitorIncidentAction(action: string): { verb: MonitorIncidentVerb; episode: number; round?: number; incidentId: string } | null {
  if (!action.startsWith(MONITOR_INCIDENT_ACTION)) return null
  const m = action.slice(MONITOR_INCIDENT_ACTION.length).match(/^(pause|snooze|dismiss):(\d+)(?:~(\d+))?:(.+)$/)
  if (!m) return null
  try {
    return { verb: m[1] as MonitorIncidentVerb, episode: Number(m[2]), ...(m[3] ? { round: Number(m[3]) } : {}), incidentId: decodeURIComponent(m[4]) }
  } catch { return null }
}

/** The monitor an incident belongs to: its id starts with the monitor key, up to the first `|`. */
export function monitorKeyOfIncident(incidentId: string): string {
  const bar = incidentId.indexOf('|')
  return bar < 0 ? incidentId : incidentId.slice(0, bar)
}

/** "Roboshop monitor 'errors' failing" (run health) · "Roboshop monitor 'sales': pay:4818" (one entity). */
export function monitorIncidentTitle(n: Pick<MonitorIncidentNotice, 'projectName' | 'name' | 'kind' | 'entity'>): string {
  return n.kind === 'condition' && n.entity ? `${n.projectName} monitor '${n.name}': ${n.entity}` : `${n.projectName} monitor '${n.name}' failing`
}

/** The script's error, on one line and cut: it belongs in the details. */
export function monitorIncidentDetail(detail: string): string {
  const one = detail.replace(/\s+/g, ' ').trim()
  return one.length <= MONITOR_DETAIL_MAX ? one : `${one.slice(0, MONITOR_DETAIL_MAX - 1).trimEnd()}…`
}

/** "Failed 3 times · last 14:32" (the renderer passes its own clock). */
export function monitorIncidentCount(n: Pick<MonitorIncidentNotice, 'failures' | 'lastFailAt'>, clock: (ms: number) => string): string {
  const times = n.failures === 1 ? 'Failed once' : `Failed ${n.failures} times`
  return `${times} · last ${clock(n.lastFailAt)}`
}
