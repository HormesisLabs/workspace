import { codexApiEquivalentUsd, turnCostUsd } from '../../../shared/model-pricing'
import { projectForCwd, type LedgerPaneInput, type LedgerProjectInput } from './ledger'
import { mergeMax, workingMsInWindow, zeroCounts, type ClaudeTranscriptUsage, type ClaudeMessageUsage, type CodexRolloutUsage, type TurnInterval } from './token-usage'
import type { UsageEvent } from './usage-report'

export interface UsageConversation {
  conversationId: string
  provider: 'claude' | 'codex'
  claude?: Array<{ usage: ClaudeTranscriptUsage; accountProfileId: string; mtimeMs: number }>
  codex?: CodexRolloutUsage[]
}

/** Convert the scanner's retained, counts-only records; no second disk reader. */
export function usageEvents(conversations: UsageConversation[], panes: LedgerPaneInput[], projects: LedgerProjectInput[], since: number, now: number): UsageEvent[] {
  const out: UsageEvent[] = []
  for (const c of conversations) {
    const owners = panes.filter(p => p.kind === c.provider && p.conversationId?.toLowerCase() === c.conversationId.toLowerCase())
    const owner = owners.find(p => p.state !== 'archived') ?? owners[0]
    const cwd = c.claude?.find(x => x.usage.cwd)?.usage.cwd ?? c.codex?.find(x => x.cwd)?.cwd ?? null
    const identity = { paneId: owner?.paneId ?? null, projectId: owner?.projectId ?? projectForCwd(cwd, projects), role: owner?.role ? (/review|check|verif/i.test(owner.role) ? 'reviewer' : /lead|chief|PM/i.test(owner.role) ? 'lead' : /monitor|watch/i.test(owner.role) ? 'monitor' : 'worker') : null }
    const rows: UsageEvent[] = []
    const turns: TurnInterval[] = []
    let toolsKnown = true
    const toolTimes: number[] = []
    if (c.provider === 'claude') {
      const messages = new Map<string, { message: ClaudeMessageUsage; account: string; mtime: number }>()
      for (const copy of c.claude ?? []) {
        turns.push(...copy.usage.turns)
        for (const m of copy.usage.messages) {
          const old = messages.get(m.id)
          messages.set(m.id, { message: old ? mergeMax(old.message, m) : m, account: !old || copy.mtimeMs < old.mtime ? copy.accountProfileId : old.account, mtime: Math.min(old?.mtime ?? Infinity, copy.mtimeMs) })
        }
      }
      for (const { message: m, account } of messages.values()) {
        if (m.toolCalls === undefined) toolsKnown = false
        if (m.toolCalls) toolTimes.push(m.at)
        rows.push({ ...identity, at: m.at, model: m.model ?? 'unknown', accountId: account,
          tokens: { freshIn: m.freshIn, cacheWrite: m.cacheWrite, cacheRead: m.cacheRead, out: m.out, turns: 1 },
          usd: m.model ? turnCostUsd(m.model, { input: m.freshIn - m.cacheWrite, output: m.out, cacheRead: m.cacheRead, cacheWrite: m.cacheWrite, cacheWrite1h: m.cacheWrite1h, speed: m.speed }) : null,
          activeMs: 0, wake: false, context: m.freshIn + m.cacheRead, noTool: null })
      }
    } else {
      for (const r of c.codex ?? []) {
        turns.push(...r.turns)
        if (!r.toolCalls) toolsKnown = false
        toolTimes.push(...(r.toolCalls ?? []))
        let prev: typeof r.samples[number] | null = null
        for (const s of r.samples) {
          const base = prev && s.input >= prev.input && s.out >= prev.out ? prev : null
          prev = s
          const input = s.input - (base?.input ?? 0), output = s.out - (base?.out ?? 0)
          const cached = Math.max(0, Math.min(input, s.cached - (base?.cached ?? 0)))
          if (!input && !output) continue
          rows.push({ ...identity, at: s.at, model: s.model ?? 'unknown', accountId: owner?.accountProfileId ?? null,
            tokens: { freshIn: input - cached, cacheWrite: 0, cacheRead: cached, out: output, turns: 1 },
            usd: codexApiEquivalentUsd(s.model, { input, cached, out: output }), activeMs: 0, wake: false, context: s.context ?? null, noTool: null })
        }
      }
    }
    rows.sort((a, b) => a.at - b.at)
    const messages = [...rows]
    let messageIndex = 0
    // Merged intervals avoid duplicate moved transcripts and overlapping subagents.
    const merged: TurnInterval[] = []
    for (const t of turns.sort((a, b) => a.start - b.start)) {
      const prev = merged.at(-1)
      if (prev && t.start < prev.end) prev.end = Math.max(prev.end, t.end)
      else merged.push({ ...t })
    }
    for (const t of merged) {
      if (t.end < since || t.start > now) continue
      while (messageIndex < messages.length && messages[messageIndex].at < t.start) messageIndex++
      const candidate = messages[messageIndex]
      const first = candidate && candidate.at <= t.end ? candidate : undefined
      for (let at = Math.max(t.start, since); at < Math.min(t.end, now);) {
        const end = Math.min(t.end, now, (Math.floor(at / 86_400_000) + 1) * 86_400_000)
        rows.push({ ...identity, at, model: first?.model ?? 'unknown', accountId: first?.accountId ?? null,
          tokens: zeroCounts(), usd: null, activeMs: workingMsInWindow([t], { start: at, end }),
          wake: false, providerTurn: at === t.start, turnEnd: t.end, context: first?.context ?? null, noTool: toolsKnown ? !toolTimes.some(time => time >= t.start && time <= t.end) : null })
        at = end
      }
    }
    out.push(...rows.filter(r => r.at >= since && r.at <= now))
  }
  return out
}
