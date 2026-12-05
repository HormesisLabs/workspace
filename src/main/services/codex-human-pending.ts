import type { ScreenSnapshot } from './claude-screen'
import { codexComposerReading, codexScreenWorking } from './codex-delivery-evidence'

/**
 * 715: positive DISPLAY evidence that a human Enter in a Codex pane started no turn, so the "waiting for the submitted
 * human prompt to start" latch (`codexHumanPendingAt`) can end. Every human Enter sets that latch (it also accepts
 * popups, menus, start screens and empty lines), and before 715 only Codex's prompt hook or a rollout read cleared it.
 * A pane whose conversation id was never bound (the 269 sibling deferral) or whose hooks never ran had neither, so the
 * latch held its messages for hours (the agent, 26 Nov).
 *
 * The evidence: Codex's own idle composer (its faint placeholder, cursor right after `› `, one row) with no live
 * `• Working (… esc to interrupt)` line, read twice `CODEX_IDLE_PROOF_GAP_MS` apart, the first read no sooner than
 * `windowMs` after the Enter (Codex draws its working line within a second of taking a prompt). A dialog, a mirror
 * that has not parsed everything, a turn the hooks or rollout call live, or anything else on the composer row resets it.
 * This only ends the WAIT; every write still passes 672b's composer checks and the last-moment screen read.
 */
export const CODEX_IDLE_PROOF_GAP_MS = 2_000

export interface CodexIdleRead {
  now: number
  /** When the latch was set (the human's Enter). */
  pendingAt: number
  /** The start window (CODEX_HUMAN_START_WINDOW_MS). */
  windowMs: number
  snap: ScreenSnapshot | null
  /** The mirror has chunks it has not parsed yet. */
  behind: boolean
  /** A dialog (start screen, approval) is up. */
  dialog: boolean
  /** Codex's own lifecycle (hooks, rollout) says a turn is working or blocked. */
  turnLive: boolean
}

/** The next first-idle time (undefined: no idle run going) and whether the latch may end now. */
export function codexIdleProof(firstIdleAt: number | undefined, r: CodexIdleRead): { firstIdleAt: number | undefined; clear: boolean } {
  if (r.behind) return { firstIdleAt, clear: false } // no new reading: neither for nor against
  if (r.now - r.pendingAt < r.windowMs) return { firstIdleAt: undefined, clear: false }
  const idle = !r.dialog && !r.turnLive && codexComposerReading(r.snap) === 'empty' && !codexScreenWorking(r.snap)
  if (!idle) return { firstIdleAt: undefined, clear: false }
  if (firstIdleAt === undefined || firstIdleAt < r.pendingAt) return { firstIdleAt: r.now, clear: false }
  return { firstIdleAt, clear: r.now - firstIdleAt >= CODEX_IDLE_PROOF_GAP_MS }
}
