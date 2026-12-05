import { WALL_LET_FINISH, WALL_LET_WAIT, WALL_PAUSE_NOW } from '../../../shared/capacity-levels'
import { fmt } from './model'
import { personOf, type WallCardInput } from './host'

const namesOf = (names: string[]) => names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`

/**
 * 450 · what the wall card says (live.ts posts it). The host raises it only when there is a choice (agents on the account
 * other than its leads). It says only what is known: an unknown budget is left out (never "budget unknown"), and with no
 * lane running the default is "let them wait", never "let the 0 running lanes finish".
 */
export function wallCardText(input: WallCardInput): { title: string; question: string; text: string; picks: [string, string]; defaultPick: string } {
  const { account: a, level: v, running } = input
  const known = [a.tokensLeft !== null ? `${fmt(a.tokensLeft)} weighted tokens left` : null, a.hoursToReset !== null ? `reset in ${a.hoursToReset.toFixed(1)} h` : null].filter((x): x is string => x !== null)
  const waiting = input.idle.map((p) => personOf(p.name))
  const lanes = running.length > 0
  const keep = lanes ? WALL_LET_FINISH : WALL_LET_WAIT
  const text = [
    `**${a.label}** is at its wall: ${v.why}${known.length ? `, ${known.join(', ')}` : ''}.`,
    '',
    `The harness already paused new turns on this account except the lead's and the running lanes'${waiting.length ? ` (${waiting.length} agent${waiting.length === 1 ? '' : 's'} waiting)` : ''}. Over-cap agents rotate at their boundaries; no new lane starts on it.`,
    '',
    lanes ? `Running lanes: ${running.map((r) => `${personOf(r.name)} (${r.lanes.join(', ')})`).join(' · ')}` : 'No lane is running on it.',
    '',
    lanes
      ? `- **${WALL_LET_FINISH}** (default, applies in 30 min): the running lanes complete; everything else waits for the reset.`
      : `- **${WALL_LET_WAIT}** (default, applies in 30 min): they keep their state; nothing new runs on the account until the reset.`,
    `- **${WALL_PAUSE_NOW}**: every agent on the account except the lead stops at its current tool call and waits.`,
  ].join('\n')
  return {
    title: lanes ? `${a.label} at its wall — let the running lanes finish, or pause now?` : `${a.label} at its wall — let its agents wait for the reset, or pause them now?`,
    question: lanes
      ? `${a.label}: ${v.why}. Let the ${running.length} running lane${running.length === 1 ? '' : 's'} finish (default in 30 min), or pause every agent on it now?`
      : `${a.label}: ${v.why}. No lane runs on it; ${namesOf(waiting)} ${waiting.length === 1 ? 'waits' : 'wait'} for the reset. Let them wait (default in 30 min), or pause every agent on it now?`,
    text,
    picks: [keep, WALL_PAUSE_NOW],
    defaultPick: keep,
  }
}
