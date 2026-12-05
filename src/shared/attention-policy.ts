/**
 * Attention policy (docs/PLAN-ATTENTION.md): WHAT reaches the human and HOW.
 * s0 (`attention-routing.ts`) decides who an ask is for; this decides the
 * channel of everything that would become a notification: now, next-sitting,
 * digest, board or mute — by the human's rules (most specific first), the
 * current mode (normal / focus / sitting), off-hours, and the defaults from
 * the brief. Pure: an item, the policy and the clock in; a decision with a
 * rule id and a one-sentence "why" out.
 */

export const ATTENTION_CLASSES = ['permission', 'judge', 'escalation', 'question', 'parked', 'lane', 'release', 'health', 'capacity', 'failure', 'routine'] as const
export type AttentionItemClass = (typeof ATTENTION_CLASSES)[number]

export const ATTENTION_CHANNELS = ['now', 'next-sitting', 'digest', 'board', 'mute'] as const
export type AttentionChannel = (typeof ATTENTION_CHANNELS)[number]

export type AttentionMode = 'normal' | 'focus' | 'sitting'

export interface AttentionSource {
  projectId?: string | null
  paneId?: string | null
  laneId?: string | null
}

export interface AttentionItem {
  class: AttentionItemClass
  source: AttentionSource
  severity?: 'info' | 'warn' | 'error'
  /** Release publication metadata; publication itself is not human-action authority. */
  published?: boolean
  /** The app's own updater identifies its release notice. */
  appUpdate?: boolean
  /** Health red vs amber; capacity: the wall is under 30 min. */
  red?: boolean
  /** Capacity: the item is the one wall card (a decision), not a notice. */
  decision?: boolean
  /** A UI confirmation the human's own click produced ("Copied", "Saved"): not attention, never routed. */
  local?: boolean
  /** Producer-verified human action, not a class inferred from wording. */
  humanAction?: { rule: string; urgent: boolean }
}

export interface AttentionRule {
  id: string
  match: { class: AttentionItemClass } & AttentionSource
  channel: AttentionChannel
  /** Epoch ms; absent = always. */
  until?: number | null
  createdAt: number
  /** How many items this rule absorbed (the Settings row shows it). */
  hits: number
  /** Who wrote it: the human (toast button, settings, route menu) or an agent (MCP, own items only). */
  by?: string
}

export interface AttentionOffHours {
  enabled: boolean
  /** Local `HH:MM`. */
  start: string
  end: string
}

export interface AttentionPolicy {
  rules: AttentionRule[]
  mode: AttentionMode
  offHours: AttentionOffHours
  /** Local `HH:MM` times the digest card goes out. */
  digestTimes: string[]
}

export const ATTENTION_DEFAULTS: AttentionPolicy = {
  rules: [],
  mode: 'normal',
  offHours: { enabled: true, start: '22:00', end: '08:00' },
  digestTimes: ['09:00', '13:00', '18:00'],
}

export interface AttentionDecision {
  channel: AttentionChannel
  /** `default:<class>` | the rule id | `mode:focus` | `off-hours` | `permission` … */
  rule: string
  why: string
  mode: AttentionMode
  offHours: boolean
}

/** The brief's defaults per class. */
export function defaultChannel(item: AttentionItem): { channel: AttentionChannel; why: string } {
  switch (item.class) {
    case 'permission': return { channel: 'now', why: 'a native permission prompt: only you can answer it' }
    case 'escalation': return { channel: 'board', why: 'an escalation needs a declared human action before it interrupts' }
    case 'judge': return { channel: 'next-sitting', why: 'a judge card waits for your next sitting (default)' }
    case 'question': return { channel: 'board', why: 'a question stays on its board unless it needs a human action' }
    case 'parked': return { channel: 'board', why: 'a parked message stays with its sender' }
    case 'lane': return { channel: 'board', why: 'a lane event: on the board, not a notification (default)' }
    case 'release': return { channel: 'digest', why: 'release notices are rolled into the digest' }
    case 'capacity': return { channel: 'digest', why: 'capacity notices are rolled into the digest' }
    case 'health': return { channel: 'digest', why: 'health findings are kept in Health and the digest' }
    case 'failure': return { channel: 'digest', why: 'failure notices are rolled into the digest' }
    case 'routine': return { channel: 'board', why: 'routine progress: on the board (default)' }
  }
}

const specificity = (r: AttentionRule): number => (r.match.projectId ? 1 : 0) + (r.match.paneId ? 2 : 0) + (r.match.laneId ? 2 : 0)

/** The matching rule, most specific first, then newest; expired rules never match. */
export function matchRule(item: AttentionItem, rules: AttentionRule[], now: number): AttentionRule | null {
  const live = rules.filter((r) => r.match.class === item.class && (r.until == null || r.until > now)
    && (!r.match.projectId || r.match.projectId === item.source.projectId)
    && (!r.match.paneId || r.match.paneId === item.source.paneId)
    && (!r.match.laneId || r.match.laneId === item.source.laneId))
  live.sort((a, b) => specificity(b) - specificity(a) || b.createdAt - a.createdAt)
  return live[0] ?? null
}

const minutesOf = (hhmm: string): number => { const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim()); return m ? Math.min(23, Number(m[1])) * 60 + Math.min(59, Number(m[2])) : -1 }

/** Local-time window that may cross midnight. */
export function inOffHours(off: AttentionOffHours, now: Date): boolean {
  if (!off.enabled) return false
  const s = minutesOf(off.start), e = minutesOf(off.end)
  if (s < 0 || e < 0 || s === e) return false
  const m = now.getHours() * 60 + now.getMinutes()
  return s < e ? m >= s && m < e : m >= s || m < e
}

/** Never quieter than this, whatever the rule or mode: the human's own guard rails. */
const HARD_NOW: ReadonlySet<AttentionItemClass> = new Set(['permission'])
/** Off-hours/Focus preserve urgency for admitted native prompts and explicit human actions.
 * Admission is checked before this preference; a question class alone grants nothing. */
const OFF_HOURS_PASS: ReadonlySet<AttentionItemClass> = new Set(['permission', 'escalation', 'question'])

export function decideAttention(item: AttentionItem, policy: AttentionPolicy, now: number, localNow: Date = new Date(now)): AttentionDecision {
  const off = inOffHours(policy.offHours, localNow)
  const base = { mode: policy.mode, offHours: off }
  if (HARD_NOW.has(item.class) && item.humanAction?.rule === 'human:native-permission') return { channel: 'now', rule: 'permission', why: defaultChannel(item).why, ...base }
  const rule = matchRule(item, policy.rules, now)
  let channel: AttentionChannel = rule ? rule.channel : item.humanAction ? (item.humanAction.urgent ? 'now' : 'next-sitting') : defaultChannel(item).channel
  let ruleId = rule ? rule.id : item.humanAction?.rule ?? `default:${item.class}`
  let why = rule ? `your rule: ${describeRule(rule)}` : item.humanAction ? `human action admitted by ${item.humanAction.rule}` : defaultChannel(item).why
  if ((channel === 'now' || channel === 'next-sitting') && !item.humanAction) return { channel: 'board', rule: 'admission:no-human-action', why: `${why}; no human-only action is established`, ...base }
  if (channel === 'mute' || channel === 'board') return { channel, rule: ruleId, why, ...base }
  if (off && !OFF_HOURS_PASS.has(item.class) && channel === 'now') {
    return { channel: 'next-sitting', rule: 'off-hours', why: `${why}; it is off-hours (${policy.offHours.start}–${policy.offHours.end}), so it waits for your next sitting`, ...base }
  }
  if (policy.mode === 'focus' && channel === 'now' && !OFF_HOURS_PASS.has(item.class)) {
    return { channel: 'next-sitting', rule: 'mode:focus', why: `${why}; you are in Focus, so it waits for your next sitting`, ...base }
  }
  if (policy.mode === 'sitting' && item.humanAction && channel === 'next-sitting') {
    return { channel: 'now', rule: `mode:sitting(${ruleId})`, why: `${why}; you are in a sitting, so it comes to you now (in-app)`, ...base }
  }
  return { channel, rule: ruleId, why, ...base }
}

export function describeRule(r: AttentionRule): string {
  const scope = [r.match.laneId ? `lane ${r.match.laneId}` : null, r.match.paneId ? 'this agent' : null, r.match.projectId ? 'this project' : null].filter(Boolean).join(', ') || 'everywhere'
  const until = r.until ? ` until ${new Date(r.until).toTimeString().slice(0, 5)}` : ''
  return `${r.match.class}s → ${r.channel} (${scope}${until})`
}

/** Parse a rule request from the human's route menu or an agent's MCP call; null when malformed. */
export function parseRuleInput(raw: unknown, now: number, by: string): Omit<AttentionRule, 'id' | 'createdAt' | 'hits'> | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const cls = typeof o.class === 'string' && (ATTENTION_CLASSES as readonly string[]).includes(o.class) ? (o.class as AttentionItemClass) : null
  const channel = typeof o.channel === 'string' && (ATTENTION_CHANNELS as readonly string[]).includes(o.channel) ? (o.channel as AttentionChannel) : null
  if (!cls || !channel) return null
  const str = (k: string) => (typeof o[k] === 'string' && (o[k] as string).trim() ? (o[k] as string).trim().slice(0, 120) : undefined)
  let until: number | null = null
  const f = o.for ?? o.until
  if (typeof f === 'number' && Number.isFinite(f) && f > now) until = f
  else if (f === '2h') until = now + 2 * 3_600_000
  else if (f === 'today') { const d = new Date(now); d.setHours(23, 59, 59, 999); until = d.getTime() }
  else if (f === 'always' || f == null) until = null
  else return null
  return { match: { class: cls, ...(str('projectId') ? { projectId: str('projectId') } : {}), ...(str('paneId') ? { paneId: str('paneId') } : {}), ...(str('laneId') ? { laneId: str('laneId') } : {}) }, channel, until, by }
}

/** Drop expired rules; keep at most 200, newest last. */
export function pruneRules(rules: AttentionRule[], now: number): AttentionRule[] {
  return rules.filter((r) => r.until == null || r.until > now).slice(-200)
}
