/**
 * F1 — what a graph run cost, and whether it produced an approved result
 * (deck slide 8: "cost per approved result — people, AI, tools and retries,
 * all counted, including the attempts that didn't work").
 *
 * Pure: the host (run-ledger-host.ts) reads the run file, the node sessions'
 * transcripts / rollouts and the run's judge cards, and hands them in; this
 * returns numbers. Every attempt is costed over its own window, so a retry is
 * counted on its own and a message outside the window (a pane reused later)
 * is never charged to the run.
 *
 * Money is USD. Claude is metered at list price (shared/model-pricing). Codex
 * runs on a subscription, so it is an API-EQUIVALENT estimate, carried in its
 * own total and labelled as such. An unknown model is reported unpriced, never
 * guessed; a missing people rate makes people cost unknown, never zero.
 */

import { turnCostUsd, codexApiEquivalentUsd } from '../../../shared/model-pricing'
import type { ClaudeMessageUsage, CodexTotalSample, TokenCounts } from '../resources/token-usage'
import type { AttemptOutcome, AttemptSpan, JudgeSpan, LedgerEntry, RunLedger } from '../../../shared/run-cost'

export type { AttemptOutcome, AttemptSpan, JudgeSpan, LedgerEntry, RunLedger }

export interface LedgerInput {
  runId: string
  startedAt: number
  finishedAt: number | null
  finishedOk: boolean | null
  attempts: AttemptSpan[]
  claudeBySession: Record<string, ClaudeMessageUsage[]>
  codexBySession: Record<string, CodexTotalSample[]>
  judge: JudgeSpan[]
  peopleRateUsdPerHour: number | null
  tools: Array<{ label: string; usd: number }>
  now: number
}

/** People time charged per decision is capped: a card left open over lunch is not 2 h of work. */
export const PEOPLE_WAIT_CAP_MS = 15 * 60_000

const zero = (): TokenCounts => ({ freshIn: 0, cacheWrite: 0, cacheRead: 0, out: 0, turns: 0 })

function claudeEntry(messages: ClaudeMessageUsage[], from: number, to: number): { tokens: TokenCounts; usd: number | null; unpriced: string[]; unpricedTurns: number } {
  const tokens = zero()
  let usd = 0
  let priced = 0
  let unpricedTurns = 0
  const unpriced = new Set<string>()
  for (const m of messages) {
    if (m.at < from || m.at >= to) continue
    tokens.freshIn += m.freshIn
    tokens.cacheWrite += m.cacheWrite
    tokens.cacheRead += m.cacheRead
    tokens.out += m.out
    tokens.turns += 1
    const cost = m.model
      ? turnCostUsd(m.model, { input: m.freshIn - m.cacheWrite, output: m.out, cacheRead: m.cacheRead, cacheWrite: m.cacheWrite, cacheWrite1h: m.cacheWrite1h, speed: m.speed })
      : null
    if (cost === null) { unpriced.add(m.model ?? 'unknown'); unpricedTurns += 1 }
    else { usd += cost; priced += 1 }
  }
  return { tokens, usd: priced > 0 ? usd : null, unpriced: [...unpriced], unpricedTurns }
}

/** Codex totals are cumulative per process: each sample's delta over the previous one is its usage. */
function codexEntry(samples: CodexTotalSample[], from: number, to: number): { tokens: TokenCounts; usd: number | null; unpriced: string[]; unpricedTurns: number } {
  const tokens = zero()
  let usd = 0
  let priced = 0
  let unpricedTurns = 0
  const unpriced = new Set<string>()
  let prev: CodexTotalSample | null = null
  for (const s of samples) {
    const base = prev && s.input >= prev.input && s.out >= prev.out ? prev : null
    prev = s
    if (s.at < from || s.at >= to) continue
    const dIn = s.input - (base?.input ?? 0)
    const dOut = s.out - (base?.out ?? 0)
    if (dIn === 0 && dOut === 0) continue
    const dCached = Math.max(0, Math.min(s.cached - (base?.cached ?? 0), dIn))
    tokens.freshIn += dIn - dCached
    tokens.cacheRead += dCached
    tokens.out += dOut
    tokens.turns += 1
    const cost = codexApiEquivalentUsd(s.model, { input: dIn, cached: dCached, out: dOut })
    if (cost === null) { unpriced.add(s.model ?? 'unknown'); unpricedTurns += 1 }
    else { usd += cost; priced += 1 }
  }
  return { tokens, usd: priced > 0 ? usd : null, unpriced: [...unpriced], unpricedTurns }
}

export function computeRunLedger(input: LedgerInput): RunLedger {
  const notes: string[] = []
  const seen = new Set<string>()
  const entries: LedgerEntry[] = [...input.attempts]
    .sort((a, b) => a.from - b.from)
    .map((a) => {
      const rework = seen.has(a.nodeId)
      seen.add(a.nodeId)
      const to = a.to ?? input.now
      const src = a.sessionId
        ? a.agent === 'claude'
          ? claudeEntry(input.claudeBySession[a.sessionId] ?? [], a.from, to)
          : codexEntry(input.codexBySession[a.sessionId] ?? [], a.from, to)
        : { tokens: zero(), usd: null, unpriced: [], unpricedTurns: 0 }
      if (!a.sessionId) notes.push(`${a.attemptId}: no session recorded, not costed`)
      return {
        nodeId: a.nodeId, attemptId: a.attemptId, agent: a.agent, from: a.from, to: a.to, outcome: a.outcome,
        rework, tokens: src.tokens, usd: src.usd, apiEquivalent: a.agent === 'codex', unpricedModels: src.unpriced, unpricedTurns: src.unpricedTurns,
      }
    })

  const unpriced = [...new Set(entries.flatMap((e) => e.unpricedModels))]
  const unpricedTurns = entries.reduce((n, e) => n + e.unpricedTurns, 0)
  if (unpricedTurns) notes.push(`excludes ${unpricedTurns} unpriced turn${unpricedTurns === 1 ? '' : 's'} (price unknown: ${unpriced.join(', ')})`)

  const rate = input.peopleRateUsdPerHour
  if (rate === null && input.judge.length) notes.push('people rate not set')
  const judge = input.judge.map((j) => {
    const waitMs = j.decidedAt !== null ? Math.max(0, j.decidedAt - (j.viewedAt ?? j.createdAt)) : null
    const usd = waitMs !== null && rate !== null ? (Math.min(waitMs, PEOPLE_WAIT_CAP_MS) / 3_600_000) * rate : null
    return { ...j, waitMs, usd }
  })

  const sum = (xs: Array<number | null>) => xs.reduce<number>((s, x) => s + (x ?? 0), 0)
  const claudeUsd = sum(entries.filter((e) => e.agent === 'claude').map((e) => e.usd))
  const codexApiEquivalentUsd = sum(entries.filter((e) => e.agent === 'codex').map((e) => e.usd))
  const peopleUsd = rate === null ? (input.judge.length ? null : 0) : sum(judge.map((j) => j.usd))
  const toolsUsd = sum(input.tools.map((t) => t.usd))
  const aiUsd = claudeUsd + codexApiEquivalentUsd

  const decidedAll = input.judge.every((j) => j.decidedAt !== null)
  const approved = input.finishedOk === true && input.finishedAt !== null && decidedAll
  const lastSignature = Math.max(input.finishedAt ?? 0, ...input.judge.map((j) => j.decidedAt ?? 0))
  const waitingForPersonMs = input.judge.reduce(
    (s, j) => s + Math.max(0, (j.decidedAt ?? input.now) - (j.viewedAt ?? j.createdAt)),
    0,
  )
  const reworkUsd = sum(entries.filter((e) => e.rework).map((e) => e.usd))

  return {
    version: 1,
    runId: input.runId,
    computedAt: input.now,
    entries,
    judge,
    tools: input.tools,
    totals: { claudeUsd, codexApiEquivalentUsd, peopleUsd, toolsUsd, totalUsd: aiUsd + (peopleUsd ?? 0) + toolsUsd, unpricedTurns },
    measures: {
      approved,
      attempts: entries.length,
      reworkAttempts: entries.filter((e) => e.rework).length,
      reworkShare: aiUsd > 0 ? reworkUsd / aiUsd : 0,
      timeToApprovalMs: approved ? lastSignature - input.startedAt : null,
      waitingForPersonMs,
      judgeCards: input.judge.length,
    },
    notes,
  }
}
