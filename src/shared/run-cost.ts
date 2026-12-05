/**
 * Types for F1 run costing, shared by main (agent-graph/run-ledger*.ts,
 * measures.ts) and the renderer (run card cost chip, Overview measures).
 * Money is USD; Codex is an API-equivalent estimate carried separately.
 */

/** Token counts (mirrors main/services/resources/token-usage TokenCounts). */
export interface TokenCounts {
  freshIn: number
  cacheWrite: number
  cacheRead: number
  out: number
  turns: number
}

export type AttemptOutcome = 'running' | 'delivered' | 'passed' | 'sent-back' | 'failed' | 'stopped'

export interface AttemptSpan {
  nodeId: string
  attemptId: string
  agent: 'claude' | 'codex'
  sessionId: string | null
  from: number
  /** null while the attempt is still running (counted up to `now`). */
  to: number | null
  outcome: AttemptOutcome
}

export interface JudgeSpan {
  cardId: string
  nodeId: string | null
  createdAt: number
  viewedAt: number | null
  decidedAt: number | null
}


export interface LedgerEntry {
  nodeId: string
  attemptId: string
  agent: 'claude' | 'codex'
  from: number
  to: number | null
  outcome: AttemptOutcome
  /** An attempt after the node's first: work that had to be done again. */
  rework: boolean
  tokens: TokenCounts
  /** USD for the priced part; null when nothing in the window could be priced. */
  usd: number | null
  apiEquivalent: boolean
  unpricedModels: string[]
  /** Turns of an unknown model: "price unknown", left out of `usd`. */
  unpricedTurns: number
}

export interface RunLedger {
  version: 1
  runId: string
  computedAt: number
  entries: LedgerEntry[]
  judge: Array<JudgeSpan & { waitMs: number | null; usd: number | null }>
  tools: Array<{ label: string; usd: number }>
  totals: {
    claudeUsd: number
    codexApiEquivalentUsd: number
    peopleUsd: number | null
    toolsUsd: number
    /** Claude + Codex (API-equivalent) + people (when known) + tools. */
    totalUsd: number
    /** AI turns with no listed price, excluded from every USD total above (label: "excludes N unpriced turns"). */
    unpricedTurns: number
  }
  measures: {
    approved: boolean
    attempts: number
    reworkAttempts: number
    /** Rework attempts' share of AI cost (0–1). */
    reworkShare: number
    /** Request → last signature (run finish or last judge decision), approved runs only. */
    timeToApprovalMs: number | null
    /** Time spent waiting for a person on this run's judge cards (not capped). */
    waitingForPersonMs: number
    judgeCards: number
  }
  notes: string[]
}

export interface ProjectMeasures {
  runs: number
  approvedResults: number
  totalUsd: number
  /** Of totalUsd, the Codex part — an API-equivalent estimate (subscription). */
  codexApiEquivalentUsd: number
  costPerApprovedResultUsd: number | null
  medianTimeToApprovalMs: number | null
  reworkRate: number
  needsPerson: { runs: number; of: number }
  /** ISO weeks (Monday, UTC), oldest first. */
  weeks: Array<{ weekStart: string; runs: number; needsPersonRuns: number }>
  /** Some run had judge cards but no people rate: the total leaves people out. */
  peopleCostUnknown: boolean
  /** AI turns with no listed price across these runs, excluded from the USD totals. */
  unpricedTurns: number
  /** F1c: runs of the project's support graphs (e.g. monitors): in totalUsd, not in runs/results/needsPerson. */
  supportRuns: number
  supportUsd: number
}

/** Measures as the API returns them: USD figures plus how to show them. */
export interface ProjectMeasuresView extends ProjectMeasures {
  currency: string
  /** USD per one unit of `currency`; null = cannot convert (shown in USD). */
  usdPerUnit: number | null
  baseline: MeasuresBaseline | null
}

/** A project's stated "today" figures (`.hormesis/measures.json` baseline), shown beside the measured ones. */
export interface MeasuresBaseline { label: string; costPerResult?: number; minutesPerResult?: number; needsPerson?: { runs: number; of: number }; source?: string }

/** F1b: one project's measures inside the org view. */
export interface OrgProjectMeasures { domainId: string | null; name: string; root: string; measures: ProjectMeasuresView }

/**
 * F1b: every active project's F1 measures, and the org's. `org` is computed
 * from all the projects' run ledgers together (a median over every approved
 * run, not a median of medians); each project's support runs are split out by
 * its own `supportGraphs` first. `org.projects` = projects with any run.
 */
export interface OrgMeasuresView { org: ProjectMeasuresView & { projects: number }; projects: OrgProjectMeasures[] }
