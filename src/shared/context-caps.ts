/**
 * Context caps (tmp/next165/context-caps): rotate agents before their context
 * bloats — but never mid-work (founder, 07:50). Shared between main, the
 * renderer (card hover, Inspector, Health) and the MCP server.
 */

export type AgentRole = 'worker' | 'reviewer' | 'lead' | 'monitor'

export interface ContextCaps {
  /**
   * Share of the context window the harness REPORTS for the session (never a
   * constant, never an estimate) at which `atCap` applies, by the
   * account's capacity level: `normal` below watch, `watch` at watch and above
   * — where the cost of re-submitting a large context is what matters (191).
   */
  compactShare: { normal: number; watch: number }
  /** Soft cap on input tokens per hour, per agent (cost, independent of the window). */
  hourlyInput: number
  /** Hard = soft × this, for the hourly cap; for the context share it is capped at `HARD_SHARE_MAX` of the window. */
  hardFactor: number
  /**
   * What happens at the threshold — the founder's decision (191), measured as an A/B (236):
   * - `handoff`: the agent is told, writes its own hand-off note, and a fresh session with its
   *   name and role picks it up at its next boundary (rotation; needs Rotate live or the human's OK).
   * - `compact`: `/compact` is typed into the pane at its next boundary; rotation only when
   *   `compactAttempts` compactions left it over the threshold.
   * - `handoff-compact`: the agent first writes or refreshes its hand-off note, then `/compact` continues
   *   from that note (5 min for the note, else plain compaction); rotation as for `compact`.
   * - `ab` (default for the 236 trial): per pane, `compact` and `handoff-compact` alternate by cap episode,
   *   the first picked at random, so every agent gets both arms (`scripts/cap-ab-report.mjs` compares them).
   */
  atCap: ContextAtCap
  /** `compact` mode: compactions that left the context over its threshold before a rotation is proposed. */
  compactAttempts: number
  /** One rotation per agent per this long. */
  minRotationGapMs: number
  /** Idle with no open work (lanes, hand-offs, obligations, waits) for this long counts as a boundary. */
  idleBoundaryMs: number
  /** 725: when a lead or the founder's own long-running agent is due a fresh conversation, and whether his leads get one by themselves. */
  freshStart: { transcriptBytes: number; autoLeads: boolean }
  /** Rotate the founder's own panes / perma-agents too (off by default). */
  includeProtected: boolean
  enabled: boolean
}

export type ContextAtCap = 'handoff' | 'compact' | 'handoff-compact' | 'ab'
export const CONTEXT_AT_CAP: readonly ContextAtCap[] = ['ab', 'handoff-compact', 'compact', 'handoff']
/** A stored value: any known mode is kept; unset or unknown is the default (the 236 A/B). */
export const normalizeAtCap = (v: unknown): ContextAtCap => CONTEXT_AT_CAP.includes(v as ContextAtCap) ? v as ContextAtCap : DEFAULT_CONTEXT_CAPS.atCap

/** The two arms of the 236 A/B: what one cap episode (a breach and its compactions) does. */
export type CapArm = 'compact' | 'handoff-compact'

/** The hard context level never sits closer to the window than this share (the harness auto-compacts near the window itself). */
export const HARD_SHARE_MAX = 0.9

export const DEFAULT_CONTEXT_CAPS: ContextCaps = {
  compactShare: { normal: 0.6, watch: 0.35 },
  hourlyInput: 40_000_000,
  hardFactor: 1.5,
  atCap: 'ab',
  compactAttempts: 2,
  minRotationGapMs: 3600_000,
  idleBoundaryMs: 10 * 60_000,
  // 725, calibrated 28 Nov on 172 conversations written in 24 h: 5 were over 200 MB (3 %); 3 over 500 MB.
  freshStart: { transcriptBytes: 200 * 1_000_000, autoLeads: false },
  includeProtected: false,
  enabled: true,
}

/** Where a session's context window came from: the harness said so, or nobody did. */
export type ContextWindowSource = 'claude-statusline' | 'codex-rollout'

/** Live context facts for one agent pane. */
export interface AgentContextMetrics {
  paneId: string
  sessionId: string | null
  /** 725: the conversation these numbers are of. A fresh start is never suggested from another one's (absent = unknown, skipped). */
  conversationId?: string | null
  name: string
  role: AgentRole
  projectId: string | null
  /** Input tokens of the last API message (fresh + cache write + cache read): the context it re-submitted. */
  contextPerTurn: number | null
  /** The model's context window as the harness reported it for this session; null = not reported (no context cap then). */
  contextWindow: number | null
  contextWindowSource: ContextWindowSource | null
  /** Input tokens over the last hour. */
  tokensPerHour: number | null
  /** Fresh (uncached) input over the last hour. */
  freshPerHour: number | null
  outputPerHour: number | null
  turnsPerHour: number | null
  /** 0–1: cached share of the last hour's input. */
  cacheHitShare: number | null
  lastTurnAt: number | null
}

export type CapLevel = 'ok' | 'soft' | 'hard'

export interface CapVerdict {
  level: CapLevel
  /** Which caps are breached, with the numbers. */
  reasons: string[]
  /** The compaction threshold in tokens (share × reported window); null when the window is not reported. */
  perTurnCap: number | null
  /** The share of the window it is compared at (normal or watch+). */
  share: number
  hourlyCap: number
}

export type RotationWhen =
  /** A boundary is here: rotate now. */
  | 'now'
  /** Rotate when the current lane reaches delivered / passed / fixes done. */
  | 'at-boundary'
  /** No open lane, not yet idle long enough. */
  | 'wait-idle'
  /** Working right now, mid-lane or in review: told, nothing more. */
  | 'blocked-mid-work'

/** What the harness does at the boundary: compact in place (default) or, when compaction could not help, rotate. */
export type ContextAction = 'compact' | 'rotate'

export interface RotationProposal {
  paneId: string
  action: ContextAction
  name: string
  role: AgentRole
  level: 'soft' | 'hard'
  when: RotationWhen
  /** Why now / why not yet, in the agent's terms. */
  why: string
  /** The line typed to the agent (draft-safe inbox) the first time. */
  notice: string
  deferred: boolean
  /** Hard cap AND it would exhaust the account before its reset: a decision for the lead/founder, never an automatic rotation. */
  emergency: { tokensPerHour: number; tokensLeft: number; hoursToReset: number } | null
  /** Never rotated automatically (founder pane, perma-agent) unless the setting says so. */
  protectedPane: boolean
  /** Compactions already typed that left it over the threshold. */
  compactions: number
}

export interface ContextCapsSnapshot {
  at: number
  caps: ContextCaps
  agents: Array<AgentContextMetrics & { verdict: CapVerdict }>
  proposals: RotationProposal[]
  /** Top contexts by tokens per turn, for Health. */
  top: Array<{ paneId: string; name: string; role: AgentRole; contextPerTurn: number; contextWindow: number | null; tokensPerHour: number | null; level: CapLevel }>
  rotationsToday: number
}

export const CONTEXT_CAPS_IPC = { snapshot: 'context-caps:snapshot', dryRun: 'context-caps:dry-run', setCaps: 'context-caps:set', prefs: 'context-caps:prefs', freshStarts: 'context-caps:fresh-starts', freshStart: 'context-caps:fresh-start', freshStartAuto: 'context-caps:fresh-start-auto', freshStartClose: 'context-caps:fresh-start-close' } as const

/** 725: the Needs-you item's per-agent button is this plus the pane id; its one attention key is `FRESH_START_KEY`. */
export const FRESH_START_ACTION = 'fresh-start:start:'
export const FRESH_START_KEY = 'fresh-start'

/** `suggested` is due and untouched; the rest is a requested fresh start on its way; `failed` can be asked again. */
export type FreshStartPhase = 'suggested' | 'queued' | 'writing' | 'clearing' | 'unconfirmed' | 'failed'

export interface FreshStartRow {
  paneId: string
  name: string
  phase: FreshStartPhase
  /** The chip's words. */
  chip: string
  /** The numbers behind the suggestion, for the Needs-you line and the chip's tooltip. */
  why: string
  /** Fresh-starts by itself at a boundary (the per-agent choice, else the global one for leads). */
  auto: boolean
  /** N4 r3: the conversation the suggestion was measured on; the × sends it back, and main closes only that one. */
  conversationId?: string | null
}

/** ≤ 300 tokens ≈ 1 200 chars for the hand-off note. */
export const HANDOFF_NOTE_MAX_CHARS = 1_200
