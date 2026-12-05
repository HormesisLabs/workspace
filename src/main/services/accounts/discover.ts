import { existsSync, readdirSync, statSync } from 'fs'
import { basename, join } from 'path'
import type { AccountProfile, DiscoveredAccount } from '../../../shared/accounts'
import { canonicalDir } from './profiles'
import type { ClaudeIdentity } from './identity'

/**
 * Auto-discovery of Claude config directories the human ALREADY signed in to
 * outside Workspace (accounts-auto slice A), so they can be imported as
 * profiles instead of signing in again.
 *
 * Where it looks, and nowhere else:
 *   - `~/.claude-*` and `~/.config/claude*` directories that hold a
 *     `.claude.json` (a Claude config dir; `~/.claude` itself is the default
 *     profile and never "found");
 *   - the `CLAUDE_CONFIG_DIR` of RUNNING claude processes owned by this user.
 * Shell rc files are never parsed.
 *
 * What it reads: each candidate's `.claude.json`, through IdentityReader, which
 * keeps only a salted fingerprint. Credential files (`.credentials.json`, the
 * Keychain) are never opened, and nothing here writes.
 */

export interface DiscoverDeps {
  home: string
  /** Workspace's own per-account root (`~/.claude-accounts`): its children are profiles, not finds. */
  accountsRoot: string
  profiles: AccountProfile[]
  /** Config dir of a profile (the default resolves to `~/.claude`). */
  claudeDirFor(profile: AccountProfile): string
  /** `.claude.json` path for a profile (the default's lives at `~/.claude.json`). */
  claudeJsonFor(profile: AccountProfile): string
  identity(claudeJsonPath: string): ClaudeIdentity
  /** `CLAUDE_CONFIG_DIR` values seen on running claude processes. */
  processDirs: string[]
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

function listMatching(dir: string, test: (name: string) => boolean): string[] {
  try {
    return readdirSync(dir).filter(test).map((name) => join(dir, name)).filter(isDir)
  } catch {
    return []
  }
}

/** Candidate directories, canonical and de-duplicated, with where each was seen. */
export function candidateDirs(deps: Pick<DiscoverDeps, 'home' | 'accountsRoot' | 'processDirs'>): Array<{ dir: string; source: DiscoveredAccount['source'] }> {
  const out = new Map<string, DiscoveredAccount['source']>()
  const accountsRoot = canonicalDir(deps.accountsRoot)
  const add = (dir: string, source: DiscoveredAccount['source']) => {
    const c = canonicalDir(dir)
    if (c === accountsRoot || !isDir(c)) return
    if (!out.has(c)) out.set(c, source)
  }
  for (const d of listMatching(deps.home, (n) => n.startsWith('.claude-'))) add(d, 'home')
  for (const d of listMatching(join(deps.home, '.config'), (n) => n.startsWith('claude'))) add(d, 'home')
  for (const d of deps.processDirs) add(d, 'running-process')
  return [...out].map(([dir, source]) => ({ dir, source }))
}

/** Everything found that is not already a profile, with sign-in state and duplicates flagged. */
export function discoverAccounts(deps: DiscoverDeps): DiscoveredAccount[] {
  const profileDirs = new Set(deps.profiles.map((p) => canonicalDir(deps.claudeDirFor(p))))
  const profileByFp = new Map<string, string>()
  for (const p of deps.profiles) {
    const id = deps.identity(deps.claudeJsonFor(p))
    if (id.state === 'signed-in' && !profileByFp.has(id.fp)) profileByFp.set(id.fp, p.label)
  }

  const found: DiscoveredAccount[] = []
  const firstFoundByFp = new Map<string, string>()
  for (const { dir, source } of candidateDirs(deps)) {
    if (profileDirs.has(dir)) continue
    const claudeJson = join(dir, '.claude.json')
    // Not a Claude config dir. A running process's dir is offered even when
    // brand new (it is where that agent really runs), signed out.
    if (source === 'home' && !existsSync(claudeJson)) continue
    const id = deps.identity(claudeJson)
    const name = basename(dir).replace(/^\./, '')
    let duplicateOfFound: string | null = null
    if (id.state === 'signed-in') {
      duplicateOfFound = firstFoundByFp.get(id.fp) ?? null
      if (!duplicateOfFound) firstFoundByFp.set(id.fp, name)
    }
    found.push({
      dir,
      name,
      source,
      state: id.state,
      fpShort: id.state === 'signed-in' ? id.fp.slice(0, 4) : null,
      sameAs: id.state === 'signed-in' ? profileByFp.get(id.fp) ?? null : null,
      duplicateOfFound,
    })
  }
  return found
}

/** `CLAUDE_CONFIG_DIR` and `HORMESIS_PANE_ID` from `ps -wwE -o command=` output
 *  of ONE process. Only these two values are extracted; the rest of the
 *  environment (which can hold secrets) is discarded unread. A value with
 *  spaces is not representable in this format and is skipped by the caller's
 *  existence check. */
export function parseProcessEnv(psLine: string): { configDir: string | null; paneId: string | null } {
  const dir = /(?:^|\s)CLAUDE_CONFIG_DIR=(\S+)/.exec(psLine)?.[1] ?? null
  const pane = /(?:^|\s)HORMESIS_PANE_ID=([0-9a-f-]{36})(?=\s|$)/i.exec(psLine)?.[1] ?? null
  return { configDir: dir && dir.startsWith('/') ? dir : null, paneId: pane }
}
