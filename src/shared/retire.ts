/** Auto-retire (154) — the shapes the renderer sees (types only; the host lives in main/services/retire-host.ts). */
import type { RetireDecision } from './retire-policy'

export interface RetirementRecord {
  version: 1
  paneId: string
  tabId: string
  name: string
  role: string | null
  group: string | null
  projectId: string | null
  projectName: string | null
  account: string | null
  sessionId: string | null
  conversationId: string | null
  transcriptPath: string | null
  cwd: string | null
  lanes: Array<{ id: string; role: 'owner' | 'reviewer' | 'integrator'; state: string; title: string; verdict?: string | null; patch?: string | null; sha?: string | null; brief?: string | null; report?: string | null; review?: string | null }>
  /** From the patches of its lanes (`+++ b/<path>` lines), unique, capped. */
  files: string[]
  firstBrief: string | null
  /** The last lines it posted to the orchestrator inbox (`## HH:MM <name> …`), newest last, capped. */
  inboxLines: string[]
  retiredAt: number
  reason: string
  /** Optional 5-line hand-off the agent wrote when asked (setting; off in this release). */
  handoff?: string | null
  /** Context rotation (191): what stopped with the pane — process-bound jobs, pane-bound bindings. */
  dies?: string[]
  /** Context rotation (236): the A/B arm of the cap episode before it ('compact' | 'handoff-compact'), null if it never compacted. */
  capArm?: 'compact' | 'handoff-compact' | null
}

export interface RetireCandidate {
  paneId: string
  tabId: string
  title: string
  projectId: string | null
  group: string | null
  decision: RetireDecision
  /** Glyphs for the keeps, in order (home-icons ids). */
  glyphs: string[]
}

export interface RetireDryRun { at: number; enabled: boolean; idleMin: number; candidates: RetireCandidate[]; retire: number; stay: number; unknown: number; keepCounts: Record<string, number> }

export interface RetireOutcome { paneId: string; title: string; outcome: 'retired' | 'kept' | 'failed'; detail: string; record?: string }
