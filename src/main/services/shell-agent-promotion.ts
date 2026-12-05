/**
 * 201 — a shell pane running an agent IS an agent pane.
 *
 * Home, agents.list, the sidebar dots and the GC all read agent panes from `listActiveAgentPanes`, which keeps only
 * leaves whose stored paneKind is claude/codex. A shell someone typed `claude --resume` into stayed a shell for ever:
 * the old promotion waited for lsof to show an open .jsonl, which claude never holds (measured 25 Sep, release200:
 * the founder's HormesisLabs lead was a claude in a shell pane and was on no map).
 *
 * The signal here is the kernel's: the agent binary holds the tty's FOREGROUND process group (the same answer the
 * input gate trusts). Promotion is immediate; demotion needs the agent's absence seen on two consecutive
 * observations, with the shell back in the foreground, so a single racy process table never flips a card away.
 * Pure: tab-store feeds observations and applies the answers.
 */
import type { LeafNode } from '../../shared/splitTree'
import type { ShellAgentObservation } from './claude-discovery'

export type PaneAgentKind = 'shell' | 'claude' | 'codex'

/** Leaves the promoter watches: shells, and panes it promoted. Born agents are never touched. */
export function watchesLeaf(leaf: Pick<LeafNode, 'paneKind' | 'promotedFrom' | 'signInFor' | 'archived' | 'restoring'>): boolean {
  if (leaf.signInFor || leaf.archived || leaf.restoring) return false // a sign-in pane runs claude but is not an agent (193)
  const kind = leaf.paneKind ?? 'shell'
  return kind === 'shell' || (leaf.promotedFrom === 'shell' && (kind === 'claude' || kind === 'codex'))
}

export class ShellAgentPromoter {
  /** paneId → the PTY and time its agent was first seen absent. */
  private absent = new Map<string, { ptySessionId: string; at: number }>()

  /** The kind this leaf should become, or null for no change. */
  observe(leaf: Pick<LeafNode, 'id' | 'sessionId' | 'paneKind' | 'promotedFrom' | 'signInFor' | 'archived' | 'restoring'>, seen: ShellAgentObservation): PaneAgentKind | null {
    if (!watchesLeaf(leaf)) { this.absent.delete(leaf.id); return null }
    const kind = leaf.paneKind ?? 'shell'
    if (seen.foreground) {
      this.absent.delete(leaf.id)
      return seen.foreground === kind ? null : seen.foreground
    }
    if (kind === 'shell') { this.absent.delete(leaf.id); return null }
    // Promoted, and no agent in the foreground. Gone only when no agent is resident at all and the shell owns the
    // tty again (a suspended or backgrounded agent is still resident), seen twice on the same PTY.
    if (seen.state !== 'absent' || !seen.shellForeground) { this.absent.delete(leaf.id); return null }
    const first = this.absent.get(leaf.id)
    if (!first || first.ptySessionId !== leaf.sessionId) { this.absent.set(leaf.id, { ptySessionId: leaf.sessionId, at: seen.takenAt }); return null }
    if (seen.takenAt <= first.at) return null
    this.absent.delete(leaf.id)
    return 'shell'
  }

  forget(paneId: string): void {
    this.absent.delete(paneId)
  }
}
