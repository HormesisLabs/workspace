import { termsAcceptAllLabel, termsAcceptHow, termsAcceptLabel } from '../../../shared/terms-accept'
import type { HomeIconId } from '../icons/home-icons'
import { workOwnerName, type WorkRow } from '../../views/home-work-model'
import { askSourceWords, calmLead } from '../../views/home/human-actions'
import type { InteractionAgent } from '../../../shared/agent-interactions'
import type { NeedsYouAction } from './NeedsYouRow'

/** Pure helpers for the Work panel: ordering, ages and glyphs. */

export type WorkSort = 'newest' | 'oldest' | 'stable'
export const WORK_SORTS: readonly WorkSort[] = ['newest', 'oldest', 'stable']
export const WORK_SORT_LABELS: Record<WorkSort, string> = { newest: 'Newest', oldest: 'Oldest', stable: 'Stable' }
export const WORK_SORT_HINTS: Record<WorkSort, string> = {
  newest: 'Most recent first inside each group',
  oldest: 'Longest waiting first inside each group',
  stable: 'The order work arrived in; rows never move as they update',
}
export const readWorkSort = (raw: unknown): WorkSort => (WORK_SORTS as readonly unknown[]).includes(raw) ? raw as WorkSort : 'newest'

/** The square work-family glyph for a row (§3.3). */
export const WORK_GLYPH: Record<WorkRow['glyph'], HomeIconId> = {
  // §14: Working reads as live work — the pulse, neutral — so Needs you (hand, alert) never looks like it.
  working: 'working', monitoring: 'monitoring', waiting: 'pending', review: 'awaiting-verify', accepted: 'passed', 'needs-you': 'held', failed: 'failed', pending: 'pending', idle: 'pending', unknown: 'pending',
}

export const workAge = (at: number | undefined, now: number): string =>
  !at ? '' : at > now || now - at < 60_000 ? 'now' : now - at < 3_600_000 ? `${Math.floor((now - at) / 60_000)}m` : now - at < 86_400_000 ? `${Math.floor((now - at) / 3_600_000)}h` : `${Math.floor((now - at) / 86_400_000)}d`

/** Rows in the chosen order. `stable` keeps the model's order (arrival); rows
 *  with no recorded time go last either way, in arrival order. */
export function sortWorkRows(rows: WorkRow[], sort: WorkSort): WorkRow[] {
  if (sort === 'stable') return rows
  const indexed = rows.map((row, i) => ({ row, i }))
  indexed.sort((a, b) => {
    if (!a.row.at || !b.row.at) return (a.row.at ? -1 : b.row.at ? 1 : 0) || a.i - b.i
    return (sort === 'newest' ? b.row.at - a.row.at : a.row.at - b.row.at) || a.i - b.i
  })
  return indexed.map(x => x.row)
}

/** The one word the meta line says about a row (§16.2 vocabulary). The model's
 *  `state` strings carry internal facts ("responder not recorded", attempt
 *  counts, delivery mechanics); the panel says only what the person can act on
 *  and leaves the rest to the glyph and the tooltip. Needs-you rows have a
 *  headline instead and get no word. */
export const PANE_CLOSED_NO_RESULT = 'Pane closed, no result recorded'
export function workStateWord(row: WorkRow): string {
  // E1 (357): a lane whose debtor is not working says what it does instead (lane-debtor.ts), never "Working".
  if (row.debtor) return row.debtor.word
  const s = row.state
  if (/not delivered|couldn't finish/i.test(s)) return 'Not delivered'
  if (/delivered|^finished/i.test(s)) return 'Finished'
  // 417: a hand-off that ended only because its pane was archived recorded no result: never "Done".
  if (/^pane closed/i.test(s)) return PANE_CLOSED_NO_RESULT
  if (/^replaced/i.test(s)) return 'Replaced'
  if (/^reported, not marked done/i.test(s)) return 'Reported, not marked done'
  if (row.group === 'Done today') return /^replied/i.test(s) ? 'Replied' : 'Done'
  if (row.glyph === 'failed') return 'Failed'
  if (/^in repair/i.test(s)) return 'Retrying'
  if (/^needs resume/i.test(s)) return 'Stopped'
  if (/^tracking paused/i.test(s)) return 'Paused'
  if (/^reviewing/i.test(s)) return 'Reviewing'
  if (row.glyph === 'review' || /review/i.test(s)) return 'In review'
  if (/^starting/i.test(s)) return 'Starting'
  if (/^monitoring/i.test(s)) return 'Monitoring'
  if (/^idle/i.test(s)) return 'Idle'
  if (row.glyph === 'working' || /^working/i.test(s)) return 'Working'
  if (/^sent/i.test(s) || row.glyph === 'pending') return 'Sent'
  return 'Waiting'
}

/** A name the person would recognise, or nothing: never a placeholder sentence. */
export function workAgentName(agent: InteractionAgent | undefined): string | undefined {
  if (!agent) return undefined
  const name = workOwnerName(agent)
  return /not recorded/i.test(name) ? undefined : name
}

/** Needs-you second line (§16.4): `project · group or run`; the age sits at the right. */
/** 375: who acts on the answer when the asker is not running. Short, and FIRST on the meta line: the Work rail is
 *  ~240 px wide and cuts the line's tail (rig, 8 Oct), so this must never be the part that is cut. Before Open is
 *  tried it states only what is true (the agent is not running; Open resumes it or shows who answers, said by Open's
 *  toast); once main found it cannot be resumed (r2) it names the lead the ask was transferred to, or says nobody can
 *  take the answer. `askerGoneDetail` is the full sentence, for the row's tooltip. */
export function askerGoneLine(row: WorkRow): string | undefined {
  if (row.answerTo) return `Answer goes to ${row.answerTo.name}`
  if (row.answerTo === null) return 'No one can take the answer'
  return row.askerGone || row.agentGone ? 'Agent gone' : undefined
}
export function askerGoneDetail(row: WorkRow): string | undefined {
  const who = row.owner?.title || 'Its agent'
  if (row.answerTo) return `${who} has finished and cannot be resumed. This ask now belongs to ${row.answerTo.name}: Open goes to their pane. Nothing typed there closes it: press Mark answered when you have answered.`
  if (row.answerTo === null) return `${who} has finished and cannot be resumed, and its project has no lead. Decide it yourself, then press Mark answered.`
  return row.askerGone ? `${who} is not running. Open resumes it to answer; if it cannot be resumed, Open shows who takes the answer.` : undefined
}
export function needsYouMeta(row: WorkRow, project: string | undefined): string {
  const where = (row.owner as (InteractionAgent & { group?: string }) | undefined)?.group?.trim() || row.runName
  // 438: a failing monitor's row says how often and when it last failed ("Failed 3 times · last 14:32").
  // 671: where the ask came from, and for a calm item why it came without an alert (the same words as Home's).
  return [calmLead(row), askerGoneLine(row), row.monitor ? row.reason : undefined, project, where, askSourceWords(row)].filter(Boolean).join(' · ')
}

/** One button on a Needs-you row. `clears`: pressing it can take the item away (answering it where it is asked counts). */
export interface NeedsYouButton { act: NeedsYouAction; label: string; primary?: boolean; title: string; clears: boolean }
/**
 * 438 (PM ruling 5): the Needs-you row's buttons, as data, so a test can enumerate every row kind and hold that each has
 * an enabled way to clear it ("it's impossible to get rid of these": a monitor's row offered only "Open to answer", to a
 * pane that does not exist). WorkPanel draws exactly these.
 */
/** 713: the link back to a gone asker, in the words of what Open does for it. */
export const wakeLabel = (row: WorkRow): string | undefined => row.agentGone ? row.agentGone === 'asleep' ? 'Wake agent' : 'Reopen agent' : undefined
export function needsYouButtons(row: WorkRow): NeedsYouButton[] {
  const wake = wakeLabel(row)
  if (row.freshStart) return row.freshStart.map((a, i) => ({ act: `fresh-start:${i}`, label: a.label, primary: i === 0, clears: true, title: row.details ?? a.label }))
  if (row.limitRecovery) return row.limitRecovery.map((a, i) => ({ act: `limit-recovery:${i}`, label: a.label, primary: i === 0, clears: true, title: a.label }))
  // 519: Claude's terms screen: the answer with each choice of training, side by side and neither the default (card v3),
  // All N with the same pair when several wait, or the pane. In itemClears' order (HomeWorkRail runs `terms-accept:i`).
  if (row.termsAccept) {
    const { all } = row.termsAccept
    const pair = ['ON', 'OFF'] as const
    return [
      ...pair.map((t, i): NeedsYouButton => ({ act: `terms-accept:${i}`, label: termsAcceptLabel(t), clears: true, title: `${termsAcceptHow(t)} A screen it does not recognise gets nothing.` })),
      ...(all ? pair.map((t, i): NeedsYouButton => ({ act: `terms-accept:${i + 2}`, label: termsAcceptAllLabel(all.count, t), clears: true,
        title: `${termsAcceptHow(t)} For all ${all.count} panes on this screen, one at a time; it stops at the first that is not as expected.` })) : []),
      { act: 'answer', label: 'Open pane', clears: true, title: 'Answer it yourself in the pane.' }]
  }
  // 478: a decision card is answered in its viewer, so its agent is one more button (never clears it). 433: a secret row keeps
  // only Enter secret… and Decline (ruling, 24 Oct).
  const goTo: NeedsYouButton[] = row.owner?.paneId && row.judgeCardId ? [{ act: 'go-to-agent', label: wake ?? 'Go to agent', clears: false, title: `Open ${row.owner.title ?? 'the agent'} that asked. Nothing is decided.` }] : []
  const notAsk: NeedsYouButton[] = row.notAsk ? [{ act: 'not-ask', label: 'Not a question', clears: true,
    title: row.judgeCardId ? 'Nothing for you to decide. The card is withdrawn (the agent is told to decide it or ask its lead), and later decision cards from this agent will not ask you.' : 'Nothing to answer here. Items like this from this agent will no longer ask you.' }] : []
  // §14: a decision is made on its card, in place — one Decide, never the agent's pane.
  if (row.orphaned) return [{ act: 'decide', label: 'View card', clears: false, title: 'See what it asked. The request ended with its agent: nothing can be granted.' }, ...goTo,
    { act: 'dismiss', label: 'Dismiss', primary: true, clears: true, title: 'Remove this record from Needs you.' }]
  if (row.judgeCardId) return [{ act: 'decide', label: 'Decide', primary: true, clears: true, title: 'Open the card (the deck when several wait)' }, ...goTo, ...notAsk]
  // 433: a secret is typed in the masked dialog, never in the agent's terminal; Decline tells the agent no.
  if (row.secret) return [
    { act: 'enter-secret', label: 'Enter secret…', primary: true, clears: true, title: 'Type it in the masked dialog. The agent never sees the value.' },
    { act: 'decline-secret', label: 'Decline', clears: true, title: 'The agent is told you declined' }]
  // 438: a failing monitor: no asker, no pane. Its next valid run clears it too.
  if (row.monitor) return [
    { act: 'monitor-pause', label: 'Pause monitor', clears: true, title: 'Stop running this monitor (resume it in Settings → Monitors). Its rows go.' },
    { act: 'monitor-snooze', label: 'Snooze 2 h', clears: true, title: 'Hide this for 2 hours. If the monitor is still failing then, it comes back.' },
    { act: 'monitor-dismiss', label: 'Dismiss', clears: true, title: 'Close this incident. If the monitor recovers and fails again later, a new one is raised.' }]
  // An item asked in a pane (or a step's run, or a component) is answered there.
  const reachable = !!row.owner?.paneId || !!row.component || row.source === 'graph' || row.source === 'obligation' || row.source === 'inbox'
  return [
    // 713: a gone asker's one way back is Wake / Reopen: it decides and closes nothing.
    ...(wake ? [{ act: 'go-to-agent' as const, label: wake, primary: true, clears: false, title: `${row.owner?.title ?? 'The agent'} is ${row.agentGone === 'asleep' ? 'asleep' : 'closed'}. Nothing is decided; this stays here until you answer or dismiss it.` }]
      : reachable ? [{ act: 'answer' as const, label: row.aboutAgent ? 'Open' : row.source === 'prompt' ? 'Open to answer' : 'Go to agent', primary: true, clears: true, title: row.aboutAgent ? 'Open the agent. It asked nothing: the row says what it needs from you.' : row.source === 'prompt' ? 'The agent asks in its terminal.' : 'Go where you decide.' }] : []),
    // 375 r5: its agent could not be resumed, so nothing typed anywhere closes this item: he closes it here.
    ...(row.markAnswered ? [{ act: 'mark-answered' as const, label: 'Mark answered', clears: true,
      title: row.answerTo ? `You have answered it (in ${row.answerTo.name}'s pane or elsewhere): close this item. ${row.answerTo.name} can also close it once it has acted.` : 'You have decided it: close this item.' }] : []),
    ...notAsk,
    // 438: no pane to answer in and nothing else that closes it: the founder dismisses it. K1: Workspace's own notice about
    // an agent (row.aboutAgent) has its pane AND main's Dismiss: closing it sends the agent nothing.
    // N1: on an ask with a pane it is his Discard: this one item goes, whether or not he answered it.
    ...(row.dismiss ? [row.dismiss.discard
      ? { act: 'dismiss' as const, label: 'Discard', clears: true, title: 'Close this item. Nothing is sent to the agent, and its later asks still reach you.' }
      : { act: 'dismiss' as const, label: 'Dismiss', primary: !reachable, clears: true, title: reachable && !wake ? 'Close this item. Nothing is sent to the agent.' : 'Nothing here to answer in: close this item.' }] : []),
  ]
}
