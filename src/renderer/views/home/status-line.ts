import type { WorkState } from '../home-overview-model'

/**
 * The card's status line (GUIDELINES §18.4, fixed 2026-09-18 — the "bare circle" question; card-icons r5).
 * The state glyph is the first slot and is never alone: it is always followed by the state WORD, then, when there is
 * one, the thing the state is about — the tool or step while working, the action asked of you, who the agent waits for,
 * why it failed — then the "since" time (monospace). So an idle card reads `○ Idle · 12m`, a working one
 * `● Working · Bash · 12s`, needs-you `✋ Needs you · approve · 3m`, waiting `⌛ Waiting · the agent · 14m`, blocked
 * `! Failed · tests red · 2m`. Names only as text; the hover carries the full line. Pure: no React.
 *
 * R-FLOOR (founder, 24 Sep: "we shouldn't lose information"; fix-C, 25 Sep): the WORD is part of the line, not only the
 * glyph's colour and shape. Before 25 Sep an idle card painted `○` and a time, and a working card with no tool
 * reported painted `●` alone — 55 of 56 cards on the founder's layout showed no state in words.
 */
export const STATUS_WHAT_MAX = 24

/** The state word per work state (CARD-RULES R-FLOOR: working / needs you / idle / asleep …). */
export const STATE_WORD: Record<WorkState, string> = {
  working: 'Working', monitoring: 'Monitoring', 'needs-you': 'Needs you', waiting: 'Waiting', failed: 'Failed', idle: 'Idle',
  accepted: 'Done', review: 'In review', pending: 'Not started', unknown: 'No updates yet',
}

export interface StatusInput {
  work: WorkState
  /** The tool or step (working), the ask (needs you), who it waits for (waiting), the reason (failed). */
  what?: string | null
  /** When the current state began (ms) — the working step's start, the ask's time, the last activity for idle. */
  since?: number | null
  /** `since` is only the pane's last output, not when this state began (a working pane with no step or tool time):
   *  the line says "5s ago", a moment, rather than "5s", which would read as how long it has been working. */
  sinceAgo?: boolean
  /** The pane is suspended: at rest (idle / no updates) it is ASLEEP in the rulebook's words (CARD-RULES R-FLOOR). */
  asleep?: boolean
  /** The word for a state the work state doesn't name itself (an availability, review, accepted, pending, unknown). */
  label?: string | null
  /** 701: a word that replaces the work state's own (an agent's report says limit or sign-in, which is neither Waiting nor Needs you). Asleep still wins. */
  word?: string
}
export interface StatusLine {
  /** The state word, always present. */
  word: string
  /** The text after the word, ≤ STATUS_WHAT_MAX characters (ellipsis), or '' (idle: the word and time alone). */
  text: string
  /** The since time, or '' when unknown. */
  since: string
  /** The untruncated line for the hover / aria. */
  full: string
}

export const clipWhat = (s: string, max = STATUS_WHAT_MAX): string => { const t = s.trim(); return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t }

/** `since` as the map writes it: 12s · 3m · 2h · 1d. */
export function sinceShort(fromMs: number | null | undefined, now: number): string {
  if (fromMs == null || !Number.isFinite(fromMs) || fromMs <= 0) return ''
  const s = Math.max(0, Math.round((now - fromMs) / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60); if (m < 60) return `${m}m`
  const h = Math.floor(m / 60); if (h < 24) return `${h}h`
  return `${Math.floor(h / 24)}d`
}

export const ASLEEP = 'Asleep'
/** 270: the one hover every asleep surface carries (map card, sidebar row, dock header, the woken-on-click placeholder). */
export const ASLEEP_HINT = 'Asleep: its conversation is saved. Click to wake.'

/** The glyph a state wears. 270: an asleep agent wears the moon, never the idle ring it used to share with live idle
 *  agents. Asleep = archived (no terminal, conversation saved) or suspended until shown (no process yet). r2 (PM ruling,
 *  1 Oct): ALWAYS, whatever its last work state — live glyphs are only for panes with a running process. */
export type StateGlyphKind = WorkState | 'asleep'
export function glyphKind(work: WorkState, asleep: { archived?: boolean; suspended?: boolean }): StateGlyphKind {
  // 416 (Reviewer r1 P2-2; 298: "an obligation outranks any availability"): an open item he can answer is not a live state
  // but a recorded ask, and the pane wakes when shown; it wears Needs you like on every other surface. Live states stay asleep.
  // Suspended only (the agent, 11 Oct): an archived pane's asks went to its lead (286), so archived is always the moon.
  return asleep.archived ? 'asleep' : work === 'needs-you' ? work : asleep.suspended ? 'asleep' : work
}
/** 422: what a Monitoring card waits on. A fixed table over main's two kinds; never a command, a path or a time. */
export const MONITORING_ON: Record<import('../../../shared/agent-busy').MonitoringWait, string> = {
  'background-task': 'background task', 'scheduled-check': 'scheduled check',
}
export const monitoringSubject = (on: string | null | undefined): string | undefined =>
  on && Object.prototype.hasOwnProperty.call(MONITORING_ON, on) ? MONITORING_ON[on as keyof typeof MONITORING_ON] : undefined
/** States whose word is fixed by the work state; any other takes its label (an availability, a run-step state). */
const OWN_WORD: ReadonlySet<WorkState> = new Set(['working', 'monitoring', 'needs-you', 'waiting', 'failed', 'idle'])
export function statusLine(input: StatusInput, now: number): StatusLine {
  const short = sinceShort(input.since, now), since = short && input.sinceAgo ? `${short} ago` : short
  const label = (input.label ?? '').trim()
  // 270 r2: asleep is asleep whatever the work state it last reported (no process runs to be working or asking).
  const word = input.asleep ? ASLEEP
    : input.word ? input.word
    : OWN_WORD.has(input.work) ? STATE_WORD[input.work] : label || STATE_WORD[input.work]
  const subject = (input.what ?? '').trim()
  // `○ Idle · 12m`: an idle card has no subject. Every other state names what it is about, when that is known and says
  // more than the word itself (a needs-you with no ask reads `✋ Needs you · 3m`, never "Needs you · needs you").
  // 270 r2: an asleep card names no tool or ask: `☾ Asleep · 5h`.
  const text = input.asleep || input.work === 'idle' || subject.toLowerCase() === word.toLowerCase() ? '' : subject
  const full = [word, text, since].filter(Boolean).join(' · ')
  return { word, text: clipWhat(text), since, full }
}
