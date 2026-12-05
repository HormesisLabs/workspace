import { appendFile, mkdir } from 'fs/promises'
import { createReadStream } from 'fs'
import { createInterface } from 'readline'
import { dirname, join } from 'path'
import { getDbPath } from '../database'
import { zeroCounts } from './token-usage'
import type { UsageEvent } from './usage-report'

export interface WakeObservation { at: number; paneId: string; projectId: string | null }
const path = () => join(dirname(getDbPath()), 'usage-wakes.jsonl')
let writing = Promise.resolve()
/** Confirmed idle-to-wake receipts only, collected from installation onward. */
export function recordWake(wake: WakeObservation): Promise<void> {
  writing = writing.catch(() => {}).then(async () => {
    await mkdir(dirname(path()), { recursive: true })
    await appendFile(path(), JSON.stringify({ at: wake.at, paneId: wake.paneId, projectId: wake.projectId }) + '\n')
  })
  return writing
}

export async function wakeUsage(since: number, now: number, usage: UsageEvent[]): Promise<UsageEvent[]> {
  await writing.catch(() => {})
  const out: UsageEvent[] = []
  const contexts = new Map<string, UsageEvent[]>()
  const providerTurns = new Map<string, UsageEvent[]>()
  for (const e of usage) {
    if (!e.paneId) continue
    if (e.context !== null && e.tokens.turns > 0) {
      const entries = contexts.get(e.paneId) ?? []; entries.push(e); contexts.set(e.paneId, entries)
    }
    if (e.providerTurn) {
      const entries = providerTurns.get(e.paneId) ?? []; entries.push(e); providerTurns.set(e.paneId, entries)
    }
  }
  for (const entries of contexts.values()) entries.sort((a, b) => a.at - b.at)
  const stream = createReadStream(path(), { encoding: 'utf8' })
  const lines = createInterface({ input: stream, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      let w: WakeObservation
      try { w = JSON.parse(line) } catch { continue }
      if (!Number.isFinite(w.at) || w.at < since || w.at > now || typeof w.paneId !== 'string' || (w.projectId !== null && typeof w.projectId !== 'string')) continue
      // Last observed input before the wake, with its age, not a claim to
      // know the provider's exact context at the instant of delivery.
      const entries = contexts.get(w.paneId) ?? []
      let low = 0, high = entries.length
      while (low < high) { const mid = (low + high) >>> 1; if (entries[mid].at <= w.at) low = mid + 1; else high = mid }
      const before = entries[low - 1]
      const turns = (providerTurns.get(w.paneId) ?? []).filter(e => e.at <= w.at && (e.turnEnd ?? 0) >= w.at)
      out.push({ at: w.at, paneId: w.paneId, projectId: w.projectId, role: before?.role ?? null,
        accountId: before?.accountId ?? null, model: before?.model ?? 'unknown', tokens: zeroCounts(), usd: null,
        activeMs: 0, wake: true, context: before?.context ?? null, contextAgeMs: before ? w.at - before.at : null, noTool: turns.length === 1 ? turns[0].noTool : null })
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  } finally { lines.close(); stream.destroy() }
  return out
}
