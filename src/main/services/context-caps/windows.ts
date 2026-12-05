/**
 * Context windows as the harness REPORTS them, per session (191). Never an
 * estimate: a session nobody reported has no window here, and context caps
 * then set no context threshold for it.
 *
 * - Claude Code: the statusLine payload's `context_window.context_window_size`,
 *   forwarded by <userData>/claude-statusline.js to POST /api/claude-context-window.
 * - Codex: `model_context_window` on the rollout's `token_count` events.
 *
 * In memory: a status line renders on every turn, so a working session reports
 * again within a turn of a restart; an idle one has no threshold until then,
 * which is the safe side (nothing is compacted on a number nobody gave).
 */
import type { Request, Response } from 'express'
import type { ContextWindowSource } from '../../../shared/context-caps'

export interface ContextWindowReading { size: number; usedPercentage: number | null; source: ContextWindowSource; observedAt: number }

const MAX_SESSIONS = 4_096
/** Smallest / largest window accepted as a real reading (anything else is a malformed payload). */
export const WINDOW_MIN = 8_000
export const WINDOW_MAX = 20_000_000

export class ContextWindowStore {
  private readings = new Map<string, ContextWindowReading>()

  /** `invalid` for anything that is not a plausible reading; never throws. */
  record(sessionId: unknown, size: unknown, usedPercentage: unknown, source: ContextWindowSource, observedAt: number): 'stored' | 'invalid' {
    if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 512) return 'invalid'
    if (typeof size !== 'number' || !Number.isInteger(size) || size < WINDOW_MIN || size > WINDOW_MAX) return 'invalid'
    const used = typeof usedPercentage === 'number' && Number.isFinite(usedPercentage) && usedPercentage >= 0 && usedPercentage <= 100 ? usedPercentage : null
    this.readings.delete(sessionId) // re-insert: the map's order is recency
    this.readings.set(sessionId, { size, usedPercentage: used, source, observedAt })
    if (this.readings.size > MAX_SESSIONS) this.readings.delete(this.readings.keys().next().value!)
    return 'stored'
  }

  of(sessionId: string | null | undefined): ContextWindowReading | null {
    return sessionId ? this.readings.get(sessionId) ?? null : null
  }

  clear(): void { this.readings.clear() }
}

let store: ContextWindowStore | null = null
export function contextWindows(): ContextWindowStore { return store ??= new ContextWindowStore() }

/** POST /api/claude-context-window: `{ sessionId, contextWindowSize, usedPercentage? }` from the statusLine script. */
export function createContextWindowHandler(s: Pick<ContextWindowStore, 'record'> = contextWindows(), now: () => number = () => Date.now()) {
  return (req: Request, res: Response): Response => {
    const b = (req.body ?? {}) as { sessionId?: unknown; contextWindowSize?: unknown; usedPercentage?: unknown }
    const result = s.record(b.sessionId, b.contextWindowSize, b.usedPercentage, 'claude-statusline', now())
    if (result === 'invalid') return res.status(400).json({ error: 'invalid context window reading' })
    return res.json({ ok: true })
  }
}
