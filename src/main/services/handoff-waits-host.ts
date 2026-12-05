import { readInteractionRecords } from './agent-gc-host'
import { HANDOFF_WAIT_HORIZON_MS, handoffWaits, type HandoffWait, type HandoffWaitInteraction, type HandoffWaitPane } from '../../shared/handoff-wait'
import type { AgentInteraction } from '../../shared/agent-interactions'
import { WIRE_QUIET_MS } from '../../shared/wire-quiet'
import { owedHandoffEnds } from '../../shared/handoff-owed'
import type { InteractionStore } from './agent-interactions'

/**
 * 434 B: each idle pane's open hand-off wait (`shared/handoff-wait.ts`), for the agent-pane rows. The rows are polled
 * every 2 s; the ledger is read at most every `HANDOFF_WAITS_REFRESH_MS` and in the background after the first read,
 * so a poll never waits on the disk. A new or closed hand-off shows within that interval.
 */
export const HANDOFF_WAITS_REFRESH_MS = 15_000

let records: HandoffWaitInteraction[] | undefined
let readAt = 0
let reading: Promise<void> | undefined
let lastWaits = new Map<string, HandoffWait>()

function refresh(read: typeof readInteractionRecords, now: number): Promise<void> {
  reading ??= (async () => {
    try {
      const r = await read(now - HANDOFF_WAIT_HORIZON_MS)
      // An unreadable store keeps the last good records (none at first): a wait is never invented from a failed read.
      records = r ? r.records as HandoffWaitInteraction[] : records ?? []
    } catch { records ??= [] }
    readAt = now
  })().finally(() => { reading = undefined })
  return reading
}

export async function handoffWaitsFor(panes: readonly HandoffWaitPane[], now: number = Date.now(), read: typeof readInteractionRecords = readInteractionRecords): Promise<Map<string, HandoffWait>> {
  if (now - readAt >= HANDOFF_WAITS_REFRESH_MS || !records) {
    const pending = refresh(read, now)
    if (!records) await pending
  }
  lastWaits = handoffWaits({ now, panes, interactions: records ?? [] })
  return lastWaits
}

/** 733 (Codex RC355 review, required 3): both ends of every hand-off still owed by GC's reading (`shared/handoff-owed.ts`),
 *  from the same history read as the waits (GC's horizon). Home and the sidebar never fold these panes. Home's own ledger
 *  (`homeReceipts`) is the newest 200 receipts, about 8 h on the founder's 2 Dec data, where 12 of 21 owed hand-offs were
 *  older: from that alone, an ACKed worker 25 h on folded while GC kept its lead awake for it. Only the pane ids go to the
 *  renderer: Home's Work list and wires keep reading the ledger, unchanged. */
export async function owedHandoffEndsFor(now: number = Date.now(), read: typeof readInteractionRecords = readInteractionRecords): Promise<string[]> {
  if (now - readAt >= HANDOFF_WAITS_REFRESH_MS || !records) {
    const pending = refresh(read, now)
    if (!records) await pending
  }
  return [...new Set(owedHandoffEnds((records ?? []) as Array<HandoffWaitInteraction & { source: { paneId?: string }; target: { paneId?: string } }>, now))].sort()
}

/** 580: the ledger Home reads: everything inside the quiet window, plus the receipts behind every live wait, however old
 *  (up to the wait horizon), so a request still waited on keeps a real wire with its records after it leaves the window. */
export async function homeReceipts(store: Pick<InteractionStore, 'recent' | 'get'>, now: number = Date.now()): Promise<AgentInteraction[]> {
  const rows = await store.recent(now - WIRE_QUIET_MS)
  const have = new Set(rows.map(r => r.id))
  const missing = [...new Set([...lastWaits.values()].flatMap(w => w.open.map(o => o.receiptId)))].filter(id => !have.has(id))
  const older = await Promise.all(missing.map(id => store.get(id)))
  return [...older.filter((r): r is AgentInteraction => !!r), ...rows]
}

/** Test hook. */
export function __resetHandoffWaits(): void { records = undefined; readAt = 0; reading = undefined; lastWaits = new Map() }
