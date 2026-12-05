import { AREA_LABEL, STATE_LABEL, THREAD_AREAS, ageWords, etaWords, type ThreadArea, type ThreadRecord, type ThreadState } from '../../../shared/pulse'
import { groupAsks, threadKey, waitingThreadKeys, type AskGroup, type AskLike } from '../../../shared/pulse-asks'
import type { WorkPrompt, WorkRow } from '../../views/home-work-model'

/**
 * Project Pulse view model (lane 360): which Needs-you rows belong to the project and which thread each holds up, the
 * state the board shows, grouping and order, the summary counts and the "while you were away" line. Pure.
 */

export type PulseAsk = AskLike & { row: WorkRow; kind: 'judge' | 'stall' | 'prompt' | 'other' }
export type PulseGroupBy = 'area' | 'state' | 'owner'
export const DONE_TODAY_MS = 24 * 3_600_000

/** `pulse:<projectId>:<threadId>:<kind>`: the incident Pulse's own stall escalation carries (main/services/pulse/host.ts). */
export function stallIncident(incidentId: string | undefined): { projectId: string; threadId: string; kind: string } | null {
  const m = incidentId ? /^pulse:([^:]+):([^:]+):([a-z-]+)$/.exec(incidentId) : null
  return m ? { projectId: m[1]!, threadId: m[2]!, kind: m[3]! } : null
}

/**
 * The project's slice of Needs you: prompt rows (questions, escalations, permissions, Pulse stalls) and judge cards whose
 * project is this one, plus any row a thread of this project explicitly links. Each becomes an AskLike for the shared
 * dedupe. `prompts` gives each prompt row its incident id and declared need.
 */
export function projectAsks(rows: readonly WorkRow[], prompts: readonly WorkPrompt[], threads: readonly ThreadRecord[], projectId: string): PulseAsk[] {
  const byKey = new Map(prompts.map((p) => [`prompt:${p.attentionKey ?? p.id}`, p]))
  const linkedCards = new Set(threads.flatMap((t) => t.asks.filter((a) => a.kind === 'judge').map((a) => a.id)))
  const linkedIncidents = new Set(threads.flatMap((t) => t.asks.filter((a) => a.kind === 'incident').map((a) => a.id)))
  const out: PulseAsk[] = []
  for (const row of rows) {
    if (row.group !== 'Needs you') continue
    const prompt = byKey.get(row.id)
    const notice = prompt?.agentNotice
    const incidentId = notice?.incidentId
    const stall = stallIncident(incidentId)
    const mine = row.projectId === projectId || (stall?.projectId === projectId) || (!!row.judgeCardId && linkedCards.has(row.judgeCardId)) || (!!incidentId && linkedIncidents.has(incidentId))
    if (!mine) continue
    const need = stall ? 'unstick' : row.judgeCardId ? 'decision' : row.approval ? 'permission' : (notice?.needsYou && 'need' in notice.needsYou ? notice.needsYou.need : undefined) ?? (row.source === 'obligation' ? 'blocker' : row.source === 'lane' ? 'lane' : 'question')
    out.push({
      id: row.id, row, need, at: row.at ?? 0,
      kind: stall ? 'stall' : row.judgeCardId ? 'judge' : row.source === 'prompt' ? 'prompt' : 'other',
      ...(row.owner?.paneId ? { paneId: row.owner.paneId } : {}),
      ...(row.judgeCardId ? { judgeCardId: row.judgeCardId } : {}),
      ...(incidentId ? { incidentId } : {}),
      ...(stall ? { red: true, threadKey: `${stall.projectId}/${stall.threadId}` } : {}),
    })
  }
  return out
}

export function pulseAskGroups(rows: readonly WorkRow[], prompts: readonly WorkPrompt[], threads: readonly ThreadRecord[], projectId: string): AskGroup<PulseAsk>[] {
  return groupAsks(projectAsks(rows, prompts, threads, projectId), threads)
}

/** What the board says a thread is doing: an open ask on it reads Waiting on you, whatever its owner last said. */
export function shownState(t: ThreadRecord, waiting: ReadonlySet<string>): ThreadState {
  if (t.state === 'done' || t.state === 'paused') return t.state
  return waiting.has(threadKey(t)) ? 'waiting-you' : t.state
}

const rankOf = (t: ThreadRecord, s: ThreadState): number =>
  s === 'waiting-you' ? 0 : t.stall?.tone === 'red' ? 1 : t.stall ? 2 : s === 'blocked' ? 3 : s === 'working' ? 4 : s === 'paused' ? 5 : 6

export interface BoardRowModel { thread: ThreadRecord; state: ThreadState; quiet: boolean }
export interface BoardGroupModel { key: string; label: string; rows: BoardRowModel[] }
export interface PulseBoardModel {
  groups: BoardGroupModel[]
  /** Paused threads and those done in the last day, folded under one line. */
  quiet: BoardRowModel[]
  olderDone: number
  counts: { waiting: number; stalled: number; blocked: number; working: number; doneToday: number }
}

export type PulseFilter = 'waiting' | 'stalled' | 'blocked' | 'working' | 'done' | null

export function boardModel(threads: readonly ThreadRecord[], waiting: ReadonlySet<string>, by: PulseGroupBy, filter: PulseFilter, now: number): PulseBoardModel {
  const rows: BoardRowModel[] = threads.map((t) => { const state = shownState(t, waiting); return { thread: t, state, quiet: state === 'paused' || state === 'done' } })
  const doneToday = (r: BoardRowModel) => r.state === 'done' && now - r.thread.stateSince < DONE_TODAY_MS
  const counts = {
    waiting: rows.filter((r) => r.state === 'waiting-you').length,
    stalled: rows.filter((r) => !r.quiet && !!r.thread.stall).length,
    blocked: rows.filter((r) => r.state === 'blocked').length,
    working: rows.filter((r) => r.state === 'working').length,
    doneToday: rows.filter(doneToday).length,
  }
  const pass = (r: BoardRowModel) => filter === null || (filter === 'waiting' ? r.state === 'waiting-you' : filter === 'stalled' ? !r.quiet && !!r.thread.stall : filter === 'done' ? doneToday(r) : r.state === filter)
  const active = rows.filter((r) => !r.quiet && pass(r)).sort((a, b) => rankOf(a.thread, a.state) - rankOf(b.thread, b.state) || (a.thread.etaAt ?? Infinity) - (b.thread.etaAt ?? Infinity) || b.thread.saidAt - a.thread.saidAt)
  const quiet = rows.filter((r) => r.quiet && (r.state === 'paused' || doneToday(r)) && pass(r)).sort((a, b) => b.thread.stateSince - a.thread.stateSince)
  const olderDone = rows.filter((r) => r.state === 'done' && !doneToday(r)).length
  let groups: BoardGroupModel[]
  if (by === 'state') {
    groups = (['waiting-you', 'blocked', 'working'] as ThreadState[]).map((s) => ({ key: s, label: STATE_LABEL[s], rows: active.filter((r) => r.state === s) }))
  } else if (by === 'owner') {
    const names = [...new Set(active.map((r) => r.thread.owner.name))].sort((a, b) => a.localeCompare(b))
    groups = names.map((n) => ({ key: n, label: n, rows: active.filter((r) => r.thread.owner.name === n) }))
  } else {
    groups = (THREAD_AREAS as readonly ThreadArea[]).map((a) => ({ key: a, label: AREA_LABEL[a], rows: active.filter((r) => r.thread.area === a) }))
  }
  return { groups: groups.filter((g) => g.rows.length), quiet, olderDone, counts }
}

/** "said 18 min ago" / "alive 1 min ago": the two clocks, in words. */
export const agoWords = (at: number | null | undefined, now: number): string => (at ? (now - at < 60_000 ? 'now' : `${ageWords(now - at)} ago`) : '—')
/** The "seen alive" line: what Workspace measured, with the owner's state when it explains the clock. */
export function aliveWords(t: ThreadRecord, now: number): { text: string; tone: '' | 'old' | 'dead' } {
  if (t.ownerState === 'gone') return { text: 'owner gone', tone: 'dead' }
  if (t.stall?.kind === 'hung-turn') return { text: `no progress ${t.seenAt ? agoWords(t.seenAt, now).replace(/ ago$/, '') : ''}`.trim(), tone: 'dead' }
  if (t.ownerState === 'asleep') return { text: `asleep · alive ${agoWords(t.seenAt, now)}`, tone: '' }
  if (t.seenAt === null) return { text: 'alive —', tone: '' }
  const quiet = now - t.seenAt >= 3 * 3_600_000 && t.state === 'working'
  return { text: `alive ${agoWords(t.seenAt, now)}`, tone: quiet ? 'old' : '' }
}

/** "late 2 h 20 min" once the ETA passed (the agent's own words are shown as written). */
export function lateWords(t: ThreadRecord, now: number): string | null {
  if (t.etaAt === null || t.state === 'done' || t.state === 'paused' || now <= t.etaAt + 15 * 60_000) return null
  return `late ${ageWords(now - t.etaAt)}`
}

/** "While you were away" (design §6): what moved since the human last opened this project's Pulse (over 2 h ago). */
export function awayLine(threads: readonly ThreadRecord[], waiting: ReadonlySet<string>, lastSeenAt: number | null, now: number): string | null {
  if (lastSeenAt === null || now - lastSeenAt < 2 * 3_600_000) return null
  const done = threads.filter((t) => t.state === 'done' && t.stateSince > lastSeenAt)
  const nowWaiting = threads.filter((t) => waiting.has(threadKey(t)) || (t.state === 'waiting-you' && t.stateSince > lastSeenAt))
  const stalled = threads.filter((t) => t.stall && t.stall.since > lastSeenAt && t.state !== 'done' && t.state !== 'paused')
  const blocked = threads.filter((t) => t.state === 'blocked' && t.stateSince > lastSeenAt)
  const parts = [
    done.length ? `${done.length} done` : '',
    nowWaiting.length ? `${nowWaiting.slice(0, 2).map((t) => t.title).join(' and ')}${nowWaiting.length > 2 ? ` +${nowWaiting.length - 2}` : ''} wait${nowWaiting.length === 1 ? 's' : ''} on you` : '',
    blocked.length ? `${blocked.length} newly blocked` : '',
    stalled.length ? `${stalled.slice(0, 2).map((t) => `${t.title}: ${t.stall!.text}`).join(' · ')}` : '',
  ].filter(Boolean)
  if (!parts.length) return null
  const d = new Date(lastSeenAt)
  return `since ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}: ${parts.join(' · ')}`
}

/** Live agents of the project on no running thread (design §2): no running work is ever invisible on the board. */
export function unthreadedAgents(agents: ReadonlyArray<{ paneId: string; name: string }>, threads: readonly ThreadRecord[]): Array<{ paneId: string; name: string }> {
  const on = new Set(threads.filter((t) => t.state !== 'done' && t.state !== 'paused').flatMap((t) => [t.owner.paneId, ...t.helpers.map((h) => h.paneId)]))
  return agents.filter((a) => !on.has(a.paneId))
}

export { etaWords, threadKey, waitingThreadKeys }
