import type { Domain } from './types'

/**
 * Normalize a path for prefix comparison: unify separators to `/`, drop a
 * trailing separator, and lowercase. Lets a Windows cwd (`D:\proj\sub`) match a
 * project stored as `D:\proj`, and is case-insensitive (correct on Windows; a
 * harmless over-match risk on case-sensitive POSIX in practice).
 */
function normPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

/** Comparable form of a path: `/` separators, no trailing one, lower case for a Windows path only. */
export function pathKey(path: string): string {
  const p = path.replace(/\\/g, '/').replace(/\/+$/, '')
  return /^(?:[a-z]:(?:\/|$)|\/\/)/i.test(p) ? p.toLowerCase() : p
}

/**
 * The project whose `projectPath` is the longest prefix of `cwd` — i.e. the
 * project a terminal/agent running at `cwd` belongs to. Matches across `/` and
 * `\` so a Windows worktree cwd (`D:\proj\.claude\worktrees\x`) maps to the
 * project stored as `D:\proj`. Returns null if no project contains the cwd.
 *
 * Used to re-home project-less panes (worktree / ad-hoc claudes) onto their
 * owning project so they're navigable, and to bucket external processes.
 */
export function bestDomainForCwd(cwd: string | null | undefined, domains: Domain[]): Domain | null {
  if (!cwd) return null
  const c = normPath(cwd)
  let best: Domain | null = null
  let bestLen = 0
  for (const d of domains) {
    if (!d.projectPath) continue
    const p = normPath(d.projectPath)
    if (c === p || c.startsWith(p + '/')) {
      if (p.length > bestLen) {
        best = d
        bestLen = p.length
      }
    }
  }
  return best
}
