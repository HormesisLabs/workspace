/**
 * F1 host: builds a run's ledger from what is on disk — the run file
 * (userData/graph-runs/<runId>.json, with its attempt log), each attempt's
 * Claude transcript or Codex rollout, the run's judge cards and the project's
 * `.hormesis/measures.json` — and writes it next to the run file as
 * `<runId>.ledger.json`. The arithmetic is in run-ledger.ts / measures.ts.
 *
 * `.hormesis/measures.json` (all optional, project currency):
 *   { "currency": "EUR", "usdPerUnit": 1.08, "peopleRatePerHour": 60,
 *     "toolsPerRun": [{ "label": "screening calls", "cost": 0.25 }],
 *     "supportGraphs": ["monitors"],
 *     "baseline": { "label": "today", "costPerResult": 18, "minutesPerResult": 42, "needsPerson": { "runs": 6, "of": 6 }, "source": "demo figures" } }
 * `supportGraphs` (F1c): graph ids (file names without .json) whose runs are
 * spend without a result of their own — costed into the total, not counted as
 * runs or results (see measures.ts).
 * Kept in the project so the numbers a customer is shown are versioned with
 * the work, not buried in one machine's settings.
 */

import { existsSync, readFileSync, readdirSync, writeFileSync, renameSync } from 'fs'
import { join } from 'path'
import { computeRunLedger, type JudgeSpan, type RunLedger } from './run-ledger'
import { attemptSpans, restoredAttemptLog, type AttemptStart } from './attempt-log'
import { aggregateMeasures, type ProjectMeasures } from './measures'
import { parseClaudeTranscript, parseCodexRollout, splitLines, type ClaudeMessageUsage, type CodexTotalSample } from '../resources/token-usage'
import type { NodeRun } from './engine'
import { aggregateOrg, type OrgPart } from './org-measures'
import type { MeasuresBaseline, OrgMeasuresView } from '../../../shared/run-cost'

export interface MeasuresConfig {
  currency: string
  usdPerUnit: number | null
  peopleRatePerHour: number | null
  toolsPerRun: Array<{ label: string; cost: number }>
  supportGraphs: string[]
  baseline: MeasuresBaseline | null
}

export interface LedgerHostDeps {
  runsDir: () => string
  readText: (path: string) => Promise<string | null>
  claudePath: (start: AttemptStart) => Promise<string | null>
  codexPath: (start: AttemptStart) => Promise<string | null>
  judgeForRun: (runId: string) => JudgeSpan[]
  now: () => number
}

const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : null)
/** "runs of of": whole numbers, runs ≤ of, of > 0; anything else is not a baseline. */
function needsPersonOf(x: unknown): { runs: number; of: number } | null {
  if (!x || typeof x !== 'object') return null
  const { runs, of } = x as Record<string, unknown>
  return Number.isInteger(runs) && Number.isInteger(of) && (runs as number) >= 0 && (of as number) > 0 && (runs as number) <= (of as number) ? { runs: runs as number, of: of as number } : null
}

export function readMeasuresConfig(root: string | undefined): MeasuresConfig {
  const empty: MeasuresConfig = { currency: 'USD', usdPerUnit: 1, peopleRatePerHour: null, toolsPerRun: [], supportGraphs: [], baseline: null }
  if (!root) return empty
  const p = join(root, '.hormesis', 'measures.json')
  if (!existsSync(p)) return empty
  try {
    const c = JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>
    const currency = typeof c.currency === 'string' && /^[A-Z]{3}$/.test(c.currency) ? c.currency : 'USD'
    const b = c.baseline && typeof c.baseline === 'object' ? (c.baseline as Record<string, unknown>) : null
    return {
      currency,
      // A non-USD project without a stated rate cannot convert: amounts stay unknown rather than guessed.
      usdPerUnit: currency === 'USD' ? 1 : num(c.usdPerUnit),
      peopleRatePerHour: num(c.peopleRatePerHour),
      toolsPerRun: Array.isArray(c.toolsPerRun)
        ? c.toolsPerRun.flatMap((t) => (t && typeof t.label === 'string' && num(t.cost) !== null ? [{ label: t.label, cost: t.cost as number }] : []))
        : [],
      supportGraphs: Array.isArray(c.supportGraphs) ? c.supportGraphs.filter((g): g is string => typeof g === 'string' && /^[A-Za-z0-9._-]+$/.test(g) && !g.startsWith('.')) : [],
      baseline: b ? {
        label: typeof b.label === 'string' ? b.label : 'baseline',
        ...(num(b.costPerResult) !== null ? { costPerResult: b.costPerResult as number } : {}),
        ...(num(b.minutesPerResult) !== null ? { minutesPerResult: b.minutesPerResult as number } : {}),
        ...(needsPersonOf(b.needsPerson) ? { needsPerson: needsPersonOf(b.needsPerson)! } : {}),
        ...(typeof b.source === 'string' ? { source: b.source } : {}),
      } : null,
    }
  } catch {
    return empty
  }
}

const ms = (iso: unknown): number | null => (typeof iso === 'string' && Number.isFinite(Date.parse(iso)) ? Date.parse(iso) : null)

export function judgeSpansFrom(cards: Array<{ id: string; createdAt: string; viewedAt?: string | null; decision?: { decidedAt?: string } | null; provenance?: { runId?: string | null; nodeId?: string | null } }>, runId: string): JudgeSpan[] {
  return cards
    .filter((c) => c.provenance?.runId === runId)
    .flatMap((c) => {
      const createdAt = ms(c.createdAt)
      return createdAt === null ? [] : [{ cardId: c.id, nodeId: c.provenance?.nodeId ?? null, createdAt, viewedAt: ms(c.viewedAt), decidedAt: ms(c.decision?.decidedAt) }]
    })
}

export async function computeLedgerForRun(runId: string, deps: LedgerHostDeps): Promise<RunLedger | null> {
  if (!/^[\w.-]+$/.test(runId)) return null
  const file = join(deps.runsDir(), `${runId}.json`)
  const raw = await deps.readText(file)
  if (!raw) return null
  let run: Record<string, any>
  try { run = JSON.parse(raw) } catch { return null }
  const log = restoredAttemptLog(run.attemptLog)
  const nodes = (run.nodes ?? {}) as Record<string, NodeRun>
  const finished = run.finished && Number.isFinite(run.finished.at) ? { ok: run.finished.ok === true, at: run.finished.at as number } : undefined

  const claudeBySession: Record<string, ClaudeMessageUsage[]> = {}
  const codexBySession: Record<string, CodexTotalSample[]> = {}
  const keyOf = new Map<AttemptStart, string>()
  for (const starts of Object.values(log ?? {})) {
    for (const s of starts) {
      const path = s.agent === 'claude' ? await deps.claudePath(s) : await deps.codexPath(s)
      if (!path) continue
      keyOf.set(s, path)
      if (path in claudeBySession || path in codexBySession) continue
      const text = await deps.readText(path)
      if (text === null) continue
      if (s.agent === 'claude') claudeBySession[path] = parseClaudeTranscript(splitLines(text)).messages
      else codexBySession[path] = parseCodexRollout(splitLines(text)).samples
    }
  }

  const cfg = readMeasuresConfig(typeof run.root === 'string' ? run.root : undefined)
  const toUsd = (amount: number) => (cfg.usdPerUnit === null ? null : amount * cfg.usdPerUnit)
  const tools = cfg.toolsPerRun.flatMap((t) => { const usd = toUsd(t.cost); return usd === null ? [] : [{ label: t.label, usd }] })
  const peopleRateUsdPerHour = cfg.peopleRatePerHour === null ? null : toUsd(cfg.peopleRatePerHour)

  const ledger = computeRunLedger({
    runId,
    startedAt: Number.isFinite(run.startedAt) ? run.startedAt : finished?.at ?? deps.now(),
    finishedAt: finished?.at ?? null,
    finishedOk: finished ? finished.ok : null,
    attempts: attemptSpans(log, nodes, finished, (s) => keyOf.get(s) ?? null),
    claudeBySession,
    codexBySession,
    judge: deps.judgeForRun(runId),
    peopleRateUsdPerHour,
    tools,
    now: finished?.at ?? deps.now(),
  })
  if (cfg.usdPerUnit === null) ledger.notes.push(`no usdPerUnit for ${cfg.currency}: people and tool costs left out`)
  const target = join(deps.runsDir(), `${runId}.ledger.json`)
  try {
    writeFileSync(`${target}.tmp`, JSON.stringify(ledger, null, 2), 'utf8')
    renameSync(`${target}.tmp`, target)
  } catch {
    /* the ledger is derived data; a failed write only costs a recompute */
  }
  return ledger
}

/** Measures for every run of a project (by its root), in a window of run start times. */
/** A run of one of the project's support graphs: its graph file's name (without .json) is listed. */
function isSupportRun(graphId: unknown, ids: Set<string>): boolean {
  if (!ids.size || typeof graphId !== 'string') return false
  const file = graphId.split(/[\\/]/).pop() ?? ''
  return file.endsWith('.json') && ids.has(file.slice(0, -'.json'.length))
}

/** Every run whose root `wants` accepts and whose start is in [from, to), with its ledger (cached once finished). */
async function runLedgersInWindow(from: number, to: number, deps: LedgerHostDeps, wants: (root: unknown) => boolean): Promise<Array<{ root: string; graphId: unknown; ledger: RunLedger }>> {
  const out: Array<{ root: string; graphId: unknown; ledger: RunLedger }> = []
  let names: string[] = []
  try { names = readdirSync(deps.runsDir()).filter((n) => n.endsWith('.json') && !n.endsWith('.ledger.json')) } catch { /* no runs yet */ }
  for (const name of names) {
    const raw = await deps.readText(join(deps.runsDir(), name))
    if (!raw) continue
    let run: Record<string, any>
    try { run = JSON.parse(raw) } catch { continue }
    if (!wants(run.root) || !(run.startedAt >= from && run.startedAt < to)) continue
    const runId = name.slice(0, -'.json'.length)
    // A finished run's ledger is final once written; a live one is recomputed.
    const cached = run.finished ? await deps.readText(join(deps.runsDir(), `${runId}.ledger.json`)) : null
    let l: RunLedger | null = null
    if (cached) { try { l = JSON.parse(cached) } catch { l = null } }
    l ??= await computeLedgerForRun(runId, deps)
    if (l) out.push({ root: run.root, graphId: run.graphId, ledger: l })
  }
  return out
}

export async function measuresForProject(root: string, from: number, to: number, deps: LedgerHostDeps): Promise<ProjectMeasures & { currency: string; usdPerUnit: number | null; baseline: MeasuresConfig['baseline'] }> {
  const cfg = readMeasuresConfig(root)
  const supportIds = new Set(cfg.supportGraphs)
  const ledgers: RunLedger[] = []
  const support: RunLedger[] = []
  for (const r of await runLedgersInWindow(from, to, deps, (x) => x === root)) (isSupportRun(r.graphId, supportIds) ? support : ledgers).push(r.ledger)
  return { ...aggregateMeasures(ledgers, support), currency: cfg.currency, usdPerUnit: cfg.usdPerUnit, baseline: cfg.baseline }
}

/**
 * F1b: every project's measures and the org's, over one scan of the runs.
 * Only runs under one of `projects`' roots count; a root listed twice counts
 * once (the first listing names it). Each project splits its own support runs.
 */
export async function orgMeasures(projects: Array<{ domainId: string | null; name: string; root: string }>, from: number, to: number, deps: LedgerHostDeps): Promise<OrgMeasuresView> {
  const parts = new Map<string, OrgPart>()
  const support = new Map<string, Set<string>>()
  for (const p of projects) {
    if (!p.root || parts.has(p.root)) continue
    const cfg = readMeasuresConfig(p.root)
    parts.set(p.root, { domainId: p.domainId, name: p.name, root: p.root, ledgers: [], support: [], currency: cfg.currency, usdPerUnit: cfg.usdPerUnit, baseline: cfg.baseline })
    support.set(p.root, new Set(cfg.supportGraphs))
  }
  for (const r of await runLedgersInWindow(from, to, deps, (x) => typeof x === 'string' && parts.has(x))) {
    const part = parts.get(r.root)!
    ;(isSupportRun(r.graphId, support.get(r.root)!) ? part.support : part.ledgers).push(r.ledger)
  }
  return aggregateOrg([...parts.values()])
}
