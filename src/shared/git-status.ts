/**
 * One checkout's Git status as main reads it and the Git chips show it (lane 261).
 * Produced by src/main/services/git-status.ts; pushed on change by git-status-watch.ts.
 */
export interface GitChipStatus {
  branch: string | null            // null if detached HEAD
  ahead: number
  behind: number
  /** Entries in `git status` (default untracked mode): each changed or staged file, and each untracked FILE or untracked
   *  FOLDER — a new folder counts once, however many files it holds. Not a file count: `-uall` would make it one, but on
   *  a repo with a large untracked tree it costs 10× and overflows the reader (261 r2, UALL-COST.log). */
  dirtyCount: number
  /** A roll-up the renderer uses to pick the chip's tint. */
  state: 'clean' | 'dirty' | 'ahead' | 'behind' | 'diverged' | 'unknown'
  /** The checkout's root (the folder holding `.git`). Panes in one checkout share it. */
  root: string
  /** True for a LINKED worktree (`.git` is a file pointing at `<repo>/.git/worktrees/<name>`). */
  worktree: boolean
}

/** Main → renderer push: the status of checkout `root` changed (null: it stopped being readable). */
export interface GitStatusChange {
  root: string
  status: GitChipStatus | null
}
