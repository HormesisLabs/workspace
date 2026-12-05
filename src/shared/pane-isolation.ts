/**
 * 435: where an agent pane works, as recorded on its leaf (`LeafNode.isolation`) and answered by the spawn.
 * Shared so the renderer (S6: the card's chip) reads the same words the brief says. The planner is
 * `main/services/worker-trees/plan.ts`.
 */

export type SharedReason =
  | 'not-requested'
  | 'not-an-agent'
  | 'lead'
  | 'side-role'
  | 'resume'
  | 'custom-command'
  | 'non-code-group'
  | 'project-off'
  | 'not-a-repo'
  | 'not-a-plain-repo'
  | 'no-commits'
  | 'detached-head'
  | 'disk-low'
  | 'git-refused'

/** What the card's chip and the brief's line say for a shared pane: never a silent shared pane that looks isolated. */
export const SHARED_WHY: Record<SharedReason, string> = {
  'not-requested': 'shared: isolation was not asked for',
  'not-an-agent': 'shared: only agent panes get a tree',
  lead: 'shared: a lead works in the main checkout',
  'side-role': 'shared: a pair or inspector works beside its lead',
  resume: 'shared: a resumed conversation keeps its folder',
  'custom-command': 'shared: a custom command starts this agent, so no first brief could say where it works',
  'non-code-group': "shared: a non-code worker reads and writes the project's notes, which a worktree lacks",
  'project-off': 'shared: isolation is off for this project',
  'not-a-repo': 'shared: the project is not a git repository',
  'not-a-plain-repo': 'shared: a bare repository or a submodule has no main checkout to branch from',
  'no-commits': 'shared: the repository has no commit to branch from yet',
  'detached-head': 'shared: the main checkout is on no branch',
  'disk-low': 'shared: the disk is nearly full, so no new tree was made',
  'git-refused': 'shared: git refused to make the tree',
}

/** 435 S2: what Workspace put into a new tree, and what it lacks (worker-trees/deps.ts). */
export interface TreeDepsRecord {
  cloned: string[]
  copied: string[]
  lacks: string[]
  lacksMore: number
  setup: string | null
  notes: string[]
}

export type PaneIsolationRecord =
  | { mode: 'tree'; tree: string; branch: string; baseBranch: string; baseSha: string; main: string; at: number; deps?: TreeDepsRecord }
  | { mode: 'shared'; reason: SharedReason; why: string; detail?: string; at: number }
