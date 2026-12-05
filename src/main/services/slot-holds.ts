/**
 * 640 (founder, 14 Nov: "What are 30 agents filled with since they're doing nothing"): why each live agent slot is held,
 * in words, for `workspace.heavy.status` (`agentSlots`). Before, the only way to answer was an archive dry run per pane.
 *
 * Pure: the caller (tab-store `agentSlotHolds`) passes the live rows, each pane's state and what the last budget pass
 * found keeping it (`SlotKeepMemory`). Nothing here reads a transcript or decides anything; it explains.
 */

import { QUEUE_YIELD_MIN, QUEUE_YIELD_MS, type SlotHold, type SlotHolds } from '../../shared/slot-holds'
export type { SlotHold, SlotHolds }

export interface SlotHoldRow {
  sessionId: string
  paneId?: string
  tabId?: string
  projectId?: string | null
  name: string
  group?: string | null
  state: string
  visible: boolean
  suspended: boolean
  /** The composer holds the human's text (`ptyManager.composerDraft` is true): the row says so. */
  draft?: boolean
  /** Since the pane's last own activity (agent output or the human's keys). */
  idleMs: number
  /** Stopped at a usage limit or a sign-in prompt: up, holding no slot (`ptyManager.capacityStopOf`). */
  stop?: { kind: 'usage' | 'model' | 'login'; at: number }
  /** 716: its agent exited to the shell (`SuspensionRow.gone`): holding no slot. */
  gone?: true
  /** C1 (357): never briefed since this time (`ptyManager.unbriefedSince`): up at an empty prompt, holding no slot. */
  unbriefedSince?: number
}

/** What the last budget pass that evaluated a pane found keeping it, by PTY session. */
export type SlotKeepMemory = ReadonlyMap<string, {
  at: number
  keeps: readonly string[]
  /** 709: the pass's own first reason it did not sleep the row (`holdVerdictOf`), set for every row it judged, owing or not. */
  verdict?: readonly string[]
  /** 709: why the archive policy refused a row the pass offered, when it gave no keep code. */
  refused?: string
}>

const BUSY_WHY: Record<string, [string, string]> = {
  working: ['working', 'working on a turn'],
  starting: ['starting', 'starting up'],
  blocked: ['blocked', 'blocked at a prompt only a human can answer'],
  awaiting: ['awaiting', 'asked a question and waits for the answer'],
  monitoring: ['monitoring', 'a monitor, loop or wakeup of its own is running'],
  hung: ['hung', 'hung: it keeps its slot until a human presses Restart or Dismiss in Health'],
  unknown: ['unknown', 'its state is unknown'],
}

const minutes = (ms: number) => Math.max(0, Math.round(ms / 60_000))
const clock = (at: number) => new Date(at).toISOString().slice(11, 16) + 'Z'

const DRAFT_HINT = 'may hold your draft: open it to check'

const VERDICT_WHY: Record<string, string> = {
  'not-resumable': 'no saved conversation (never started, or it is gone), so no pass may sleep it: open it to restart or close',
  'recent-human-input': 'you typed here recently, so the pass leaves it alone',
  'obligations-unread': 'the pass could not read what it owes, so it stays up',
}

const JUDGED_WHY: Record<string, string> = {
  busy: 'it was working when the pass looked',
  visible: 'it is on screen, so the pass leaves it',
  'under-floor': 'it was too recently active for the pass to take',
  candidate: 'offered to sleep, not taken yet',
}

export function describeSlotHolds(rows: readonly SlotHoldRow[], kept: SlotKeepMemory, opts: { budget: number; idleSuspendMinutes: number; queued: number; now: number }): SlotHolds {
  const held: SlotHold[] = []
  const stopped: SlotHold[] = []
  const byReason: Record<string, number> = {}
  for (const r of rows) {
    if (r.suspended) continue
    const idleMin = minutes(r.idleMs)
    const base = { sessionId: r.sessionId, ...(r.paneId ? { paneId: r.paneId } : {}), ...(r.tabId ? { tabId: r.tabId } : {}), ...(r.projectId !== undefined ? { projectId: r.projectId } : {}), name: r.name, ...(r.group !== undefined ? { group: r.group } : {}), state: r.state, idleMin }
    const hold = (reason: string, why: string) => {
      byReason[reason] = (byReason[reason] ?? 0) + 1
      held.push({ ...base, why, reason })
    }
    if (r.gone) {
      stopped.push({ ...base, reason: 'stopped', why: 'stopped: its agent exited; open to restart or close' })
      continue
    }
    if (r.unbriefedSince !== undefined) {
      stopped.push({ ...base, reason: 'stopped', why: `never briefed: no slot since ${clock(r.unbriefedSince)}; open it to brief it, or close it` })
      continue
    }
    if (r.stop) {
      stopped.push({ ...base, reason: 'stopped', why: `${r.stop.kind === 'login' ? 'stopped at a sign-in prompt' : `stopped at its ${r.stop.kind} limit`} since ${clock(r.stop.at)}: holds no slot; move it to an account with room, or archive it` })
      continue
    }
    const busy = BUSY_WHY[r.state]
    if (busy) {
      const draftKeep = kept.get(r.sessionId)?.keeps.find((k) => k.startsWith('human-input'))
      // 709: a pane that may hold the human's draft says so, whatever its state: the list never acts, a human opens it.
      if ((r.state === 'unknown' || r.state === 'hung' || r.state === 'blocked') && (draftKeep || r.draft === true)) {
        hold('kept:human-input', `${busy[1]}; ${DRAFT_HINT}`)
        continue
      }
      hold(busy[0], busy[1])
      continue
    }
    if (r.visible) { hold('on-screen', 'on screen'); continue }
    const memory = kept.get(r.sessionId)
    const checked = memory ? `checked ${minutes(opts.now - memory.at)} min ago` : ''
    if (memory?.keeps.length) {
      const list = memory.keeps.slice(0, 3).join('; ')
      hold(`kept:${memory.keeps[0].split(':')[0]}`, `idle ${idleMin} min, ${memory.keeps.some((k) => k.startsWith('human-input')) ? `${DRAFT_HINT}; ` : ''}kept (${checked}): ${list}${memory.keeps.length > 3 ? `; +${memory.keeps.length - 3} more` : ''}`)
      continue
    }
    const verdict = memory?.verdict?.[0]
    // 709: judged and owing nothing is NOT "not yet checked": say what stopped the pass (the agent, idle 578 min, read unchecked).
    if (memory && verdict && VERDICT_WHY[verdict]) {
      hold(`checked:${verdict}`, `idle ${idleMin} min (${checked}): ${VERDICT_WHY[verdict]}`)
      continue
    }
    if (opts.idleSuspendMinutes > 0 && r.idleMs < opts.idleSuspendMinutes * 60_000 && verdict !== 'candidate') {
      // 709: under queue pressure the row quotes the same rule as its group header (QUEUE_YIELD_MIN), never the 20 min timer.
      const why = opts.queued <= 0 ? `idle ${idleMin} min: sleeps after ${opts.idleSuspendMinutes} min idle unless something keeps it`
        : r.idleMs >= QUEUE_YIELD_MS ? `idle ${idleMin} min: next to sleep for a waiting agent`
          : `idle ${idleMin} min: yields to a waiting agent after ${QUEUE_YIELD_MIN} min idle`
      hold('idle-under-timer', why)
      continue
    }
    if (memory && (verdict === 'candidate' || memory.refused)) {
      hold('refused', `idle ${idleMin} min (${checked}): offered to sleep${memory.refused ? `, refused: ${memory.refused}` : ', not taken yet'}`)
      continue
    }
    // 709 r2: "not yet checked" only for a pane no pass has recorded; one judged busy, visible or under the floor says what the pass found.
    if (memory && verdict) { hold(`judged:${verdict}`, `idle ${idleMin} min (${checked}): ${JUDGED_WHY[verdict] ?? verdict}`); continue }
    hold('idle-unchecked', `idle ${idleMin} min: not yet checked by a budget pass`)
  }
  return { live: held.length, budget: opts.budget, queued: opts.queued, stopped, held, byReason }
}
