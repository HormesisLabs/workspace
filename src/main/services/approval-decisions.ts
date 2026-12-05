import { app } from 'electron'
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * 505 review F3: a real decision an approvals helper escalates has no approval episode behind it, so it is written down
 * BEFORE it is accepted. The owner reads it back in `workspace.approvals.list`, a lead in `workspace.approvals.proxy`
 * status, and the founder or a reviewer in `<userData>/approvals/helper-decisions.jsonl`, whatever happens to the digest.
 */
export interface HelperDecision {
  id: string
  at: number
  key: string
  reason: string
  projectId: string | null
  helper: { paneId: string; name: string }
  owner: { paneId: string; name: string }
}

let pathOverride: string | null = null
/** Test seam. */
export function setHelperDecisionPath(path: string | null): void { pathOverride = path }
const journalPath = (): string => pathOverride ?? join(app.getPath('userData'), 'approvals', 'helper-decisions.jsonl')

/** Appends one record; throws when it cannot be written (the caller then refuses the escalation). */
export function recordHelperDecision(d: HelperDecision): void {
  const path = journalPath()
  mkdirSync(dirname(path), { recursive: true })
  appendFileSync(path, `${JSON.stringify(d)}\n`)
}

const valid = (d: unknown): d is HelperDecision => {
  const x = d as Partial<HelperDecision> | null
  return !!x && typeof x.id === 'string' && typeof x.at === 'number' && typeof x.key === 'string' && typeof x.reason === 'string'
    && typeof x.helper?.paneId === 'string' && typeof x.owner?.paneId === 'string'
}

/** Recorded decisions, oldest first (the newest `limit`), optionally for one owner pane and since a time. */
export function helperDecisions(filter: { ownerPaneId?: string; since?: number; limit?: number } = {}): HelperDecision[] {
  let raw: string
  try { raw = readFileSync(journalPath(), 'utf8') } catch { return [] }
  const out: HelperDecision[] = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    let d: unknown
    try { d = JSON.parse(line) } catch { continue }
    if (!valid(d)) continue
    if (filter.ownerPaneId && d.owner.paneId !== filter.ownerPaneId) continue
    if (filter.since !== undefined && d.at < filter.since) continue
    out.push(d)
  }
  return out.slice(-(filter.limit ?? 50))
}
