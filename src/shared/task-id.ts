/**
 * 414: the id of a TASK, the unit a Work row stands for. Pure: no IO.
 *
 * Workspace mints it when a delegation or review is sent; the agent never has to invent or remember one. It is short
 * enough to sit in one line of a brief and be copied back in a closing line (`DELIVERED T-4F2A9K: …`), and its
 * alphabet has no letter a model or a person confuses with a digit (no I, L, O, U).
 */
import type { AgentInteraction } from './agent-interactions'

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
/** A task id anywhere in a text. Case-sensitive: an id is always written in upper case. */
export const TASK_ID = /\bT-[0-9A-HJKMNP-TV-Z]{6}\b/
export const taskIdIn = (text: string | null | undefined): string | undefined => (text ?? '').match(TASK_ID)?.[0]
/** Every distinct task id in a text, in order. A reader that needs ONE id asks for all and refuses two. */
export const taskIdsIn = (text: string | null | undefined): string[] => [...new Set((text ?? '').match(new RegExp(TASK_ID.source, 'g')) ?? [])]

/** A fresh id from a source of randomness (a UUID): six characters of it, 32^6 ≈ 10^9 values. */
export function mintTaskId(random: () => string, taken: (id: string) => boolean): string {
  for (let tries = 0; tries < 50; tries++) {
    const hex = random().replace(/[^0-9a-f]/gi, '')
    let id = 'T-'
    for (let i = 0; i < 6; i++) id += ALPHABET[parseInt(hex.slice(i * 2, i * 2 + 2) || '0', 16) % 32]
    if (!taken(id)) return id
  }
  throw new Error('no free task id')
}

const endpoint = (a: { paneId?: string; sessionId: string }) => a.paneId ?? a.sessionId
const sameText = (a: string, b: string) => { const n = (t: string) => t.replace(/\s+/g, ' ').trim(); return n(a).length > 0 && n(a) === n(b) }
/**
 * The task a new delegation / review belongs to:
 *   1. the task its sender names (`taskId`: a retry, a Health resend, a follow-up on the same work), when that is a
 *      task this sender gave this pane and it has not ended. A name that is not is ignored: an id is never taken on
 *      trust, and a finished task is not reopened by naming it;
 *   2. the same brief (the same text) sent again by the same sender to the same pane while that task has not ended;
 *   3. a new id.
 * "Has not ended": no receipt of the task is closed or replied to. A receipt whose DELIVERY failed has not ended its
 * task: the retry of a brief that never arrived is the same task (r2), by its name or by its text.
 */
export function taskIdFor(items: readonly AgentInteraction[], input: Pick<AgentInteraction, 'kind' | 'source' | 'target' | 'text' | 'taskId'>, random: () => string): string {
  const replied = new Set(items.filter(r => r.kind === 'reply' && r.replyTo && r.status === 'delivered').map(r => r.replyTo!))
  const ended = new Set(items.filter(r => !!r.taskId && (!!r.closed || replied.has(r.id))).map(r => r.taskId!))
  const mine = items.filter(r => !!r.taskId && !ended.has(r.taskId) && (r.kind === 'delegation' || r.kind === 'review') && r.kind === input.kind && endpoint(r.source) === endpoint(input.source) && endpoint(r.target) === endpoint(input.target))
  if (input.taskId && mine.some(r => r.taskId === input.taskId)) return input.taskId
  const again = mine.findLast(r => sameText(r.text, input.text))
  if (again) return again.taskId!
  return mintTaskId(random, id => items.some(r => r.taskId === id))
}

/**
 * The line Workspace adds to the end of a brief it delivers. It puts the id in front of the agent and shows the exact
 * closing line, so answering with it is copying, not remembering. It is an offer, never a condition: a turn that ends
 * with a plain `DELIVERED: …` is still bound by what Workspace knows about the turn (`delegation-close.ts`).
 */
export function taskLine(taskId: string): string {
  return `[Hormesis Workspace] This is task ${taskId}. When it is finished, end your last message with a line that starts "DELIVERED ${taskId}:" (or "NOT DELIVERED ${taskId}:" if it could not be done), so Workspace closes this task and no other.`
}
/** The brief as delivered: its text, a blank line, the task line. Idempotent. */
export function withTaskLine(prompt: string, taskId: string): string {
  return prompt.includes(`This is task ${taskId}.`) ? prompt : `${prompt.replace(/[\r\n]+$/, '')}\n\n${taskLine(taskId)}`
}
