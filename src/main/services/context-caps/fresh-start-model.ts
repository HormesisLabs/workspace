/**
 * 725 (founder, 28 Nov: "suggest/create a new conversation from time to time with a hand off"): the pure rules of a
 * fresh start. The agents it is for are the ones no other cap acts on: leads (never rotated, 682) and the founder's own
 * panes (never compacted or rotated). It is `/clear` in the SAME pane, so everything keyed to the pane (asks, lane
 * roles, parked messages, monitors, delegation links, keep-alive, account, model) stays where it is by construction;
 * only the conversation changes, and the old transcript stays on disk.
 */
import type { AgentContextMetrics, ContextCaps, FreshStartPhase } from '../../../shared/context-caps'
import { fmt } from './model'

export const sizeText = (bytes: number): string => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`

export interface FreshStartMetrics extends Pick<AgentContextMetrics, 'contextPerTurn' | 'contextWindow' | 'tokensPerHour'> {
  transcriptBytes: number | null
}

/** Due when ANY of: context at the compaction share of the reported window, hourly input at the hourly cap (both the
 *  caps already in Settings), or a conversation file past the calibrated size. Unknown numbers never make it due. */
export function freshStartDue(m: FreshStartMetrics, caps: ContextCaps): boolean {
  if (m.contextPerTurn !== null && m.contextWindow !== null && m.contextWindow > 0 && m.contextPerTurn >= m.contextWindow * caps.compactShare.normal) return true
  if (m.tokensPerHour !== null && m.tokensPerHour >= caps.hourlyInput) return true
  return m.transcriptBytes !== null && m.transcriptBytes >= caps.freshStart.transcriptBytes
}

/** N4 (359, founder on founder.358: "this suggestion should be closable"): a suggestion closed with its × stays closed for
 *  that conversation until a measured cost grows one more step past where it stood at the close. The step is the caps' own:
 *  × `hardFactor` (Settings; 1.5), the step from their soft to their hard level. A cost still below its due line at the close
 *  steps from that line (context: `compactShare.normal` of the window; input/h: `hourlyInput`; the conversation file:
 *  `freshStart.transcriptBytes`), so a cost that was 0 does not reopen it on its first token. Unknown now = not grown. */
export function freshStartReopens(atClose: FreshStartMetrics, now: FreshStartMetrics, caps: ContextCaps): boolean {
  const grew = (was: number | null, is: number | null, line: number | null): boolean => {
    const from = Math.max(was ?? 0, line ?? 0)
    return is !== null && from > 0 && is >= from * caps.hardFactor
  }
  const window = now.contextWindow ?? atClose.contextWindow
  return grew(atClose.contextPerTurn, now.contextPerTurn, window ? window * caps.compactShare.normal : null)
    || grew(atClose.tokensPerHour, now.tokensPerHour, caps.hourlyInput)
    || grew(atClose.transcriptBytes, now.transcriptBytes, caps.freshStart.transcriptBytes)
}

export function freshStartWhy(m: FreshStartMetrics): string {
  return [
    m.contextPerTurn !== null ? `re-reads ${fmt(m.contextPerTurn)} tokens a reply${m.contextWindow ? ` (${Math.round(m.contextPerTurn / m.contextWindow * 100)} % of its window)` : ''}` : null,
    m.tokensPerHour ? `${fmt(m.tokensPerHour)} tokens/h` : null,
    m.transcriptBytes !== null ? `conversation file ${sizeText(m.transcriptBytes)}` : null,
  ].filter(Boolean).join(' · ')
}

export function freshStartChip(phase: FreshStartPhase, m: FreshStartMetrics, note: string | null): string {
  if (phase === 'unconfirmed') return 'Fresh start: waiting to confirm'
  if (phase === 'queued') return `Fresh start: ${note ?? 'waiting for a boundary'}`
  if (phase === 'writing') return `Fresh start: ${note ?? 'writing its hand-off note'}`
  if (phase === 'clearing') return `Fresh start: ${note ?? 'opening the new conversation'}`
  if (phase === 'failed') return `Fresh start failed: ${note ?? 'unknown reason'}`
  const cost = m.contextPerTurn !== null ? `each reply re-reads ${fmt(m.contextPerTurn)} tokens` : m.transcriptBytes !== null ? `conversation file ${sizeText(m.transcriptBytes)}` : null
  return cost ? `Fresh start suggested · ${cost}` : 'Fresh start suggested'
}

/** The line that asks for the note. A lead's note points to files instead of copying them. */
export function freshStartAsk(name: string, notePath: string, lead: boolean): string {
  const what = lead
    ? 'the goal, each open thread (who you wait on, who waits on you), open founder asks and cards, promises made, and the next steps. Point to files (STATUS, rules, follow-ups, lane folders) instead of copying them; as long as a successor needs, no longer'
    : 'the task and its state, who you wait on and who waits on you, files touched, report paths and the next step (≤ 300 tokens)'
  return `[fresh start] ${name}: Workspace will start a new conversation in this pane. Finish nothing new. Write your hand-off note at ${notePath}: ${what}. Also list every background shell, loop, Monitor, cron and wake-up you started, with how to re-arm it (they may not survive; Workspace's own monitors, queued messages and lanes do). Then stop at your prompt.`
}

/** The pointer the new conversation gets (its SessionStart context, and once as a message): short, safe to read twice. */
export function freshStartContext(input: { name: string; roleLabel: string; notePath: string; transcriptPath: string | null; rolePackPath: string | null; lanes: Array<{ id: string; role: string; state: string }>; jobs: string[] }): string {
  return [
    `[fresh start] You are ${input.name}, ${input.roleLabel}. Your conversation was cleared for a fresh start.`,
    `Read your hand-off note at ${input.notePath} before anything else, then re-arm any jobs it lists.`,
    ...(input.rolePackPath ? [`Role pack: ${input.rolePackPath}`] : []),
    `Still yours, nothing to re-register: this pane's asks and cards, lane roles, queued messages, monitors and the agents you spawned.`,
    input.lanes.length ? `Lanes: ${input.lanes.map((l) => `${l.id} (${l.role}, ${l.state})`).join('; ')}` : 'Lanes: none open',
    ...(input.jobs.length ? [`Started by the old conversation; re-arm each you still need (they may not survive): ${input.jobs.join('; ')}`] : []),
    ...(input.transcriptPath ? [`Old conversation, kept: ${input.transcriptPath} (read its tail only if the note lacks something, or for anything that arrived after the note)`] : []),
  ].join('\n').slice(0, 2_000)
}
