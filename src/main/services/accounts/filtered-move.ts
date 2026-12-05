import { randomUUID } from 'node:crypto'
import type { FilteredMoveBatch, MoveCandidate, MoveOutcome } from '../../../shared/filtered-move'

interface Deps {
  candidates(): MoveCandidate[]
  queue(pane: MoveCandidate, target: string, batchId: string): Promise<{ ok: boolean; queued?: boolean; error?: string }>
  pending(id: string): { batchId?: string; toId: string; status: string; waitingOn?: string } | null
  failureReason?(id: string, target: string): string | undefined
  cancel(id: string): boolean
  targetProblem(target: string): string | null
  changed(batch: FilteredMoveBatch): void
}
/** Selection is frozen at submit; a later arrival never silently joins a batch. */
export class FilteredMoveController {
  private batches = new Map<string, FilteredMoveBatch>()
  private serial: Promise<unknown> = Promise.resolve()
  constructor(private readonly deps: Deps) {}
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.serial.then(fn); this.serial = next.catch(() => undefined); return next
  }
  get(id: string): FilteredMoveBatch | null {
    const b = this.batches.get(id); if (!b) return null
    const panes = this.deps.candidates()
    for (const row of b.rows) {
      if (row.status !== 'waiting' && row.status !== 'undo-waiting') continue
      const undo = row.status === 'undo-waiting', target = undo ? row.from : row.to
      const pending = this.deps.pending(row.paneId), pane = panes.find(p => p.paneId === row.paneId)
      if (pending?.batchId === b.id && pending.toId === target) { row.detail = pending.waitingOn ?? 'Waiting for an idle boundary'; continue }
      if (pane?.account === target) { row.status = undo ? 'undone' : 'moved'; row.detail = undefined }
      else { row.status = 'failed'; row.detail = pending ? 'A newer move replaced this request.' : this.deps.failureReason?.(row.paneId, target) ?? 'The move was cancelled, expired or failed. Select the agent again to retry.' }
    }
    return structuredClone(b)
  }
  async start(panes: MoveCandidate[], target: string): Promise<FilteredMoveBatch> {
    const problem = this.deps.targetProblem(target); if (problem) throw new Error(problem)
    const b: FilteredMoveBatch = { id: `filtered:${randomUUID()}`, target, undoing: false, busy: true, rows: panes.map(p => ({ paneId: p.paneId, name: p.name, from: p.account, to: target, status: 'pending' })) }
    this.batches.set(b.id, b)
    // Keep pending work; bound only finished history.
    if (this.batches.size > 100) for (const [id, old] of this.batches) {
      if (id !== b.id && !old.busy && !old.rows.some(r => ['waiting','undo-waiting','moving','pending'].includes(r.status))) { this.batches.delete(id); break }
    }
    await this.exclusive(async () => {
      try { for (const row of b.rows) await this.move(b, row, false) }
      finally { b.busy = false; this.deps.changed(b) }
    })
    return this.get(b.id)!
  }
  /** Return immediately with an id so progress can be polled during long relaunches. */
  begin(panes: MoveCandidate[], target: string): FilteredMoveBatch {
    const before = new Set(this.batches.keys())
    void this.start(panes, target).catch(() => undefined)
    const created = [...this.batches.values()].find(b => !before.has(b.id))
    if (!created) throw new Error(this.deps.targetProblem(target) ?? 'Could not start the move')
    return structuredClone(created)
  }
  async undo(id: string): Promise<FilteredMoveBatch> {
    const b = this.batches.get(id); if (!b) throw new Error('This move is no longer available. Open Move agents to select them again.')
    return this.exclusive(async () => {
      this.get(id)
      if (b.undoing) return this.get(id)!
      b.undoing = true; b.busy = true
      try {
        for (const row of b.rows) {
          if (row.status === 'waiting') {
            const pending = this.deps.pending(row.paneId)
            if (pending?.batchId === id && pending.toId === row.to && this.deps.cancel(row.paneId)) { row.status = 'cancelled'; row.detail = 'Move cancelled'; continue }
            row.detail = 'Move is already running; try Undo after it completes.'; b.undoing = false; continue
          }
          if (row.status === 'moved') await this.move(b, row, true)
        }
      } finally { b.busy = false; this.deps.changed(b) }
      return this.get(id)!
    })
  }
  private async move(b: FilteredMoveBatch, row: MoveOutcome, undo: boolean): Promise<void> {
    const p = this.deps.candidates().find(p => p.paneId === row.paneId)
    const target = undo ? row.from : row.to
    if (!p || p.account !== (undo ? row.to : row.from) || this.deps.pending(row.paneId)) { row.status = 'skipped'; row.detail = 'The pane’s account or pending move changed. Select it again to move it.'; return }
    const problem = p.reason ?? (p.provider !== 'claude' ? 'Codex account moves are not supported.' : this.deps.targetProblem(target))
    if (problem) { row.status = 'failed'; row.detail = problem; return }
    row.status = 'moving'; row.detail = undefined; this.deps.changed(b)
    try {
      const r = await this.deps.queue(p, target, b.id)
      row.status = !r.ok ? 'failed' : r.queued ? (undo ? 'undo-waiting' : 'waiting') : undo ? 'undone' : 'moved'
      row.detail = r.error ?? (r.queued ? 'Waiting for an idle boundary' : undefined)
    } catch (err) { row.status = 'failed'; row.detail = String(err) }
    this.deps.changed(b)
  }
}
