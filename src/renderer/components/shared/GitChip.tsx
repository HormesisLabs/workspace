import type { GitChipStatus } from '../../../shared/git-status'
import { useGitStatus } from '../../stores/gitStatus'
import './git-chip.css'

/**
 * A compact, quiet Git chip (lane 261): `branch · ●3 · ↑2 ↓1`. The branch is the only text that can be long, so it
 * is the only part that truncates (CSS); narrow rows drop it first, then the arrows, and keep the dirty dot last.
 * Nothing renders for a folder that isn't a checkout, before the first read, or when git fails (logged in main).
 *
 * `worktreeOnly`: an agent's chip. An agent in its project's own checkout shows nothing (the project row already
 * says it); an agent in a linked worktree shows the WORKTREE's name (its folder: 383, the agent draws inside the
 * project now, so the chip is what says where it works) and its branch, once when the two are the same.
 */

/** A linked worktree's name: its folder. */
export function worktreeName(s: GitChipStatus): string | null {
  if (!s.worktree) return null
  return s.root.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || null
}

/** Hover-only clause: the count is git status entries, so a new untracked folder is one change (261 r2/r3). */
export const CHANGES_NOTE = 'Changes as git lists them: a new folder counts once.'

export function describeGit(s: GitChipStatus): string {
  const parts = [s.branch ?? 'detached HEAD']
  // Entries as git lists them, so "changes", not "files": a new untracked folder counts once (shared/git-status.ts).
  if (s.dirtyCount > 0) parts.push(`${s.dirtyCount} change${s.dirtyCount === 1 ? '' : 's'}`)
  if (s.ahead > 0) parts.push(`${s.ahead} ahead`)
  if (s.behind > 0) parts.push(`${s.behind} behind`)
  if (s.dirtyCount === 0 && s.ahead === 0 && s.behind === 0) parts.push('clean')
  const name = worktreeName(s)
  if (s.worktree) parts.push(name ? `worktree ${name}` : 'worktree')
  return parts.join(' · ')
}

export function GitChipView({ status, variant }: { status: GitChipStatus; variant: 'sidebar' | 'map' | 'agent' }) {
  const label = describeGit(status)
  const worktree = variant === 'agent' ? worktreeName(status) : null
  const branch = status.branch ?? 'detached'
  return (
    <span className="git-chip" data-variant={variant} data-state={status.state} role="img" aria-label={`Git: ${label}`} title={status.dirtyCount > 0 ? `${label}\n${CHANGES_NOTE}` : label}>
      <span className="git-chip-ref">
        <svg className="git-chip-icon" viewBox="0 0 16 16" aria-hidden>
          <circle cx="5" cy="3.5" r="1.6" /><circle cx="5" cy="12.5" r="1.6" /><circle cx="11" cy="6" r="1.6" />
          <path d="M5 5.1v5.8M11 7.6c0 2.2-3 2.2-5.4 3.6" />
        </svg>
        {worktree && <span className="git-chip-worktree">{worktree}</span>}
        {worktree !== branch && <span className="git-chip-branch" data-after-worktree={worktree ? '' : undefined}>{branch}</span>}
      </span>
      {status.dirtyCount > 0 && <span className="git-chip-dirty"><span className="git-chip-dot" aria-hidden />{status.dirtyCount}</span>}
      {(status.ahead > 0 || status.behind > 0) && <span className="git-chip-ab">
        {status.ahead > 0 && <span className="git-chip-ahead">↑{status.ahead}</span>}
        {status.behind > 0 && <span className="git-chip-behind">↓{status.behind}</span>}
      </span>}
    </span>
  )
}

export function GitChip({ path, variant, worktreeOnly = false }: { path: string | null | undefined; variant: 'sidebar' | 'map' | 'agent'; worktreeOnly?: boolean }) {
  const status = useGitStatus(path)
  if (!status || (worktreeOnly && !status.worktree)) return null
  return <GitChipView status={status} variant={variant} />
}
