/**
 * F4c — what transcript HISTORY this instance may show.
 *
 * Claude and Codex keep every conversation on the machine in shared places
 * (~/.claude/projects, account profiles' projects, ~/.codex/sessions). The
 * primary Workspace shows all of it. A SECONDARY instance (a customer demo)
 * must never show the founder's real transcripts, so every history surface —
 * the Usage overlay, recent/found sessions, conversation lookup, Codex
 * session discovery, the resource ledger — keeps only conversations whose cwd
 * is inside one of THIS instance's registered project folders.
 *
 * `inHistoryScope(cwd)` is the decision. `claudeFolderMayBeInScope(name)` is
 * only a cheap pre-filter on ~/.claude/projects folder names (Claude encodes
 * the cwd there, lossily), so a surface still checks each record's own cwd.
 * Guarded by history-scope.guard.test.ts.
 */

import { resolve, sep } from 'path'
import { isSecondaryInstance } from './instance'

type Env = Record<string, string | undefined>

let rootsProvider: (() => Array<string | null | undefined>) | null = null

/** Wired at boot to this instance's registered project folders (domains.project_path). */
export function setHistoryScopeRoots(provider: (() => Array<string | null | undefined>) | null): void {
  rootsProvider = provider
  cached = null
}

/** Read per record by every history surface, so the registry is cached briefly (a new project shows within 5 s). */
const ROOTS_TTL_MS = 5_000
let cached: { at: number; roots: string[] } | null = null

function roots(): string[] {
  const now = Date.now()
  if (cached && now - cached.at < ROOTS_TTL_MS) return cached.roots
  let next: string[]
  try {
    next = (rootsProvider?.() ?? []).filter((r): r is string => typeof r === 'string' && r.length > 1).map((r) => resolve(r))
  } catch {
    next = [] // no registry readable: a secondary shows nothing rather than everything
  }
  cached = { at: now, roots: next }
  return next
}

/** Is history filtered at all here? Only in a secondary instance. */
export function historyIsScoped(env: Env = process.env): boolean {
  return isSecondaryInstance(env)
}

/** May a conversation that ran in `cwd` be shown? Always in the primary; in a secondary only under a registered folder. */
export function inHistoryScope(cwd: string | null | undefined, env: Env = process.env): boolean {
  if (!isSecondaryInstance(env)) return true
  if (!cwd) return false
  const c = resolve(cwd)
  return roots().some((r) => c === r || c.startsWith(r.endsWith(sep) ? r : r + sep))
}

/** Claude's folder name for a cwd under ~/.claude/projects: every non-alphanumeric becomes '-'. */
export function claudeProjectFolderName(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-')
}

/** Pre-filter for ~/.claude/projects/<folder>: could it hold an in-scope conversation? Records are still checked by cwd. */
export function claudeFolderMayBeInScope(folderName: string, env: Env = process.env): boolean {
  if (!isSecondaryInstance(env)) return true
  return roots().some((r) => {
    const enc = claudeProjectFolderName(r)
    return folderName === enc || folderName.startsWith(`${enc}-`)
  })
}
