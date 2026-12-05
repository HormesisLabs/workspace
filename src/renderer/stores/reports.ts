import { useMemo, useSyncExternalStore } from 'react'
import { FEATURES } from '../../shared/feature-flags'
import { localDay, stripHighlights, type Report, type ReportRules } from '../../shared/reports'
import { isMonitorReport, monitorsSummary } from '../components/reports/monitors-chip-model'

/**
 * The renderer's copy of main's reports (lane 338). Main decides everything
 * and PUSHES one compact summary per changed report; this store only merges
 * them. A `version` counter is the one thing selectors memoise on. Nothing on
 * the map subscribes here, so a revision never re-renders a card.
 */

interface State { version: number; byId: ReadonlyMap<string, Report>; rules: ReportRules; loaded: boolean }

let state: State = { version: 0, byId: new Map(), rules: {}, loaded: false }
const listeners = new Set<() => void>()
let unsubs: Array<() => void> = []

function emit(next: State): void {
  state = next
  for (const l of listeners) l()
}

/** Newer revision wins, so a slow `list` reply can't put an older summary back over a pushed one. */
function merge(reports: readonly Report[]): void {
  const byId = new Map(state.byId)
  let changed = false
  for (const r of reports) {
    const cur = byId.get(r.id)
    if (cur && cur.lastRev > r.lastRev) continue
    if (cur && cur.lastRev === r.lastRev && cur.seenRev === r.seenRev && cur.owner === r.owner && cur.updatedAt === r.updatedAt) continue
    byId.set(r.id, r)
    changed = true
  }
  if (changed) emit({ ...state, version: state.version + 1, byId })
}

function connect(): void {
  if (unsubs.length || !FEATURES.reports) return
  const api = typeof window !== 'undefined' ? window.workspace?.reports : undefined
  if (!api) return
  unsubs = [
    api.onUpdated(({ report }) => merge([report])),
    api.onRules(({ rules }) => emit({ ...state, version: state.version + 1, rules })),
  ]
  void api.list({}).then((r) => {
    merge(r.reports)
    emit({ ...state, version: state.version + 1, rules: r.rules, loaded: true })
  }).catch(() => {})
}

function subscribe(cb: () => void): () => void {
  connect()
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}

export function useReportsState(): State {
  return useSyncExternalStore(subscribe, () => state)
}

/** Today's strip, memoised on the store version and the day. 453 r3: never a monitor's run — monitors have their own
 *  chip (MonitorsChip), so a failing monitor's raw error never takes the bar's notice segment. */
export function useStripHighlights(today = localDay(new Date())): ReturnType<typeof stripHighlights> {
  const s = useReportsState()
  return useMemo(() => stripHighlights([...s.byId.values()].filter((r) => !isMonitorReport(r)), today, s.rules), [s.version, today]) // eslint-disable-line react-hooks/exhaustive-deps
}

/** 453 r3: every monitor's latest state, for the status bar's Monitors chip. */
export function useMonitorsSummary(): ReturnType<typeof monitorsSummary> {
  const s = useReportsState()
  return useMemo(() => monitorsSummary([...s.byId.values()], s.rules), [s.version]) // eslint-disable-line react-hooks/exhaustive-deps
}

/** Reports of one project (or all), newest first. */
export function useReportList(projectId: string | null): Report[] {
  const s = useReportsState()
  return useMemo(() => [...s.byId.values()].filter((r) => !projectId || r.projectId === projectId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [s.version, projectId]) // eslint-disable-line react-hooks/exhaustive-deps
}

export const reportsStore = {
  get: () => state,
  merge,
  setRules(rules: ReportRules): void { emit({ ...state, version: state.version + 1, rules }) },
  /** Test seam. */
  reset(): void {
    for (const u of unsubs) u()
    unsubs = []
    state = { version: 0, byId: new Map(), rules: {}, loaded: false }
    listeners.clear()
  },
}
