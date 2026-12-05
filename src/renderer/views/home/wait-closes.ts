/**
 * What closes a "waiting on agent" (founder, 152 §5). Pure: no React, no IO.
 *
 * Workers answer their lead through files, not `queueInput(replyTo)`: a `DELIVERED:` / `VERDICT:` /
 * `ACK` line in `tmp/orchestrator-inbox/INBOX.md` under a heading that names them. Any such line
 * closes every open hand-off to that agent that is older than the line. The Work rail's final-line
 * closes (last message of the recipient pane) use the same recognisers.
 */
import { findAgentByAnyId } from '../../lib/pane-identity'
import type { HomeAgent } from '../home-map-model'
import type { InteractionAgent } from '../../../shared/agent-interactions'

/** 398: the answer-line rule lives in `shared/answer-line.ts`, where the ledger's close logic reads it too. */
import { answerLine } from '../../../shared/answer-line'
export { ANSWER_LINE, answerLine } from '../../../shared/answer-line'

/** Inbox entry headings: `## 20:31 hr-icons (the agent) → Orchestrator: …`, `## 15:10 usage-ledger worker (Claude) → …`, `## the agent → Orchestrator …`. */
const HEADING = /^#{2,3}\s+(?:(\d{4})-(\d{2})-(\d{2})\s+)?(?:(\d{1,2}):(\d{2})\s+)?([^→\n]+?)\s*(?:→|->)\s*([^:\n]*)(?::\s*(.*))?$/
export interface InboxAnswer { author: string; at: number; kinds: Array<'delivered' | 'not-delivered' | 'verdict' | 'ack'>; text: string }

/**
 * The answers in an inbox file: one per entry (`## [date] [HH:MM] author → …`). Any entry an agent writes
 * answers its lead (152 §5.2); `kinds` records the explicit DELIVERED / VERDICT / ACK lines it carries.
 * `fileAt` (mtime) anchors the day for time-only headings; a time later than the file's clock rolls to
 * the previous day.
 */
export function inboxAnswers(text: string, fileAt: number): InboxAnswer[] {
  const out: InboxAnswer[] = []
  const lines = text.split('\n')
  let current: { author: string; at: number; head: string; body: string[] } | undefined
  const flush = () => {
    if (!current) return
    const kinds = [...new Set([current.head, ...current.body].map(answerLine).filter((a): a is NonNullable<typeof a> => !!a).map(a => a.kind))]
    out.push({ author: current.author, at: current.at, kinds, text: current.head })
    current = undefined
  }
  const day = new Date(fileAt); day.setHours(0, 0, 0, 0)
  for (const line of lines) {
    const h = line.match(HEADING)
    if (h) {
      flush()
      let at = fileAt
      const base = h[1] ? new Date(+h[1], +h[2] - 1, +h[3]).getTime() : day.getTime()
      if (h[4]) { at = base + (+h[4]) * 3_600_000 + (+h[5]) * 60_000; if (!h[1] && at > fileAt + 5 * 60_000) at -= 86_400_000 }
      current = { author: h[6].trim(), at, head: h[8] ?? '', body: [] }
    } else if (current) current.body.push(line)
  }
  flush()
  return out
}

/** Names an inbox author can go by: "hr-icons (the agent)" → lane and agent; "the agent" → agent. */
export function authorNames(author: string): string[] {
  const names = new Set<string>()
  const paren = author.match(/^(.*?)\s*\(([^)]+)\)\s*$/)
  if (paren) { names.add(paren[1].trim()); names.add(paren[2].trim()) } else names.add(author.trim())
  const generic = new Set(['claude', 'codex', 'agent', 'orchestrator'])
  return [...names].map(n => n.replace(/\s+(worker|lead|reviewer|integrator)\s*\(.*$/i, '').toLowerCase()).filter(n => n && !generic.has(n))
}
const norm = (s: string | null | undefined) => (s ?? '').trim().toLowerCase()
/** The names a live agent answers to on the map: display name, identity name, pane title, group lane. */
export function agentNames(a: Partial<HomeAgent>): string[] {
  return [a.displayName, a.agentIdentity?.name, a.title].map(norm).filter(Boolean)
}
/** Latest answer time per live pane, from inbox answers matched by name. */
export function answersByPane(answers: InboxAnswer[], agents: HomeAgent[]): Map<string, number> {
  const out = new Map<string, number>()
  if (!answers.length) return out
  // Normalize the fleet once, then resolve each distinct inbox author once.
  // Keep this cache local: renamed agents must match their current identities.
  const fleet = agents.filter(a => !!a.paneId).map(a => ({ paneId: a.paneId!, names: agentNames(a) }))
  const authors = new Map<string, string[]>()
  for (const ans of answers) {
    let panes = authors.get(ans.author)
    if (!panes) {
      const names = authorNames(ans.author)
      panes = fleet.filter(a => names.some(n => a.names.some(m => m === n || (n.length > 3 && m.startsWith(n)) || (m.length > 3 && n.includes(m))))).map(a => a.paneId)
      authors.set(ans.author, panes)
    }
    for (const paneId of panes) out.set(paneId, Math.max(out.get(paneId) ?? 0, ans.at))
  }
  return out
}

/** A "pre-assignment" is not a wait: a review request that names no artifact (no path, no SHA, no round). */
const ARTIFACT = /(?:[\w.-]+\/)+[\w.-]+\.(?:md|patch|diff|ts|tsx|js|mjs|json|png|html)\b|\b[0-9a-f]{7,40}\b|\bround\s*\d|\bcandidate\b|\bmanifest\b/i
const PREASSIGN = /\bpre-?assign|\bstandby\b|\bwhen (?:it|the patch|delivery) lands\b|\bI'?ll ping you\b|\bprepare (?:your )?checks\b/i
/** 334: a hand-off's text never changes, and `agentWaits` asks again for every row on every poll and clock tick (the
 *  ARTIFACT scan over long briefs was ~35 ms per map render on the founder's 200 interactions). Bounded: cleared when full. */
const assignmentMemo = new Map<string, boolean>()
export const ASSIGNMENT_MEMO_MAX = 4000
const ASSIGNMENT_MEMO_KEY_CHARS = 256 * 1024
let assignmentKeyChars = 0
/** Two mixed 32-bit hashes plus length: fixed-size memo identity, not a security hash.
 * Full text keys retained whole briefs after their interactions disappeared. */
function assignmentKey(kind: string, text: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    a = Math.imul(a ^ c, 2654435761)
    b = Math.imul(b ^ c, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return `${kind}\u0001${text.length}\u0001${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`
}
/** 355 test hook. */
export const __assignmentMemoSize = () => assignmentMemo.size
export function isAssignment(kind: string, text: string): boolean {
  if (kind !== 'review' && kind !== 'delegation') return false
  const key = assignmentKey(kind, text)
  const known = assignmentMemo.get(key)
  if (known !== undefined) return known
  const result = PREASSIGN.test(text) || (kind === 'review' && !ARTIFACT.test(text))
  if (assignmentMemo.size >= ASSIGNMENT_MEMO_MAX || assignmentKeyChars + key.length > ASSIGNMENT_MEMO_KEY_CHARS) {
    assignmentMemo.clear()
    assignmentKeyChars = 0
  }
  assignmentMemo.set(key, result)
  assignmentKeyChars += key.length
  return result
}

/** Resolve a hand-off endpoint to a live pane: by paneId, else by any PTY id the pane has had (318), else by name +
 *  project (an endpoint recorded with neither). */
export function resolvePane(endpoint: InteractionAgent, agents: HomeAgent[]): HomeAgent | undefined {
  const byId = findAgentByAnyId(agents, endpoint.paneId) ?? findAgentByAnyId(agents, endpoint.sessionId)
  if (byId) return byId
  const name = norm(endpoint.title)
  if (!name) return undefined
  return agents.find(x => (endpoint.projectId == null || (x.projectId ?? null) === endpoint.projectId) && agentNames(x).includes(name))
}

/** A recipient whose turn ENDED after the hand-off has come back to its lead, DELIVERED line or not
 *  (152 §5): the lead is no longer waiting on that agent, it has a report to read. `turnStartedAt`
 *  guards against a turn that was already running when the hand-off landed. */
export function turnAnswered(report: { turnEnded: boolean | null; timestamp: number | null; turnStartedAt?: number | null } | undefined, handoffAt: number): number | undefined {
  if (!report?.turnEnded || !report.timestamp || report.timestamp < handoffAt) return undefined
  if (report.turnStartedAt != null && report.turnStartedAt < handoffAt) return undefined
  return report.timestamp
}
