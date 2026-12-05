import { chmodSync, readFileSync, statSync } from 'fs'
import { assertPrimaryForGlobalWrite } from './instance'
import { holdsWorkspaceKey, ownerOnly } from './settings-atomic-write'

/**
 * G1b A15 (public 1.0.6 pre-release audit): the installed MCP entry carries the Workspace API key as
 * `env.HORMESIS_API_KEY` (`mcp-server-entry.ts` mcpServerCommand) in `.claude.json` (the user's and every account
 * profile's) and in Codex's `config.toml`. Their mode is the user's, so under umask 022 a file Workspace created or
 * rewrote was readable by every local account. Every such file Workspace writes is owner-only: 0600, or a stricter mode
 * the file already has. A file that does not hold the key keeps its mode.
 *
 * G1b round 5 (rebase onto G2b): every WRITE goes through G2b's one writer, `settings-atomic-write.ts` (`exclusiveTemp`,
 * `finalModeFor`, `rewriteFileAtomic`), which now classifies with the G1b rule. What stays here is tightening a file
 * Workspace does not rewrite: a config whose entry is unchanged, or a `.bak` an earlier version left beside it.
 */

/** G1b's name for the one classifier (`holdsWorkspaceKey`). */
export function holdsApiKey(text: string): boolean {
  return holdsWorkspaceKey(text)
}

/** Make an existing file owner-only (never wider than it is). True when the mode changed. */
export function restrictToOwner(path: string): boolean {
  assertPrimaryForGlobalWrite('Make a config that holds the Workspace key owner-only')
  const mode = statSync(path).mode & 0o777
  if (ownerOnly(mode) === mode) return false
  chmodSync(path, ownerOnly(mode))
  return true
}

/** Tighten an existing file only when it holds the key (`text`: its contents, when the caller already read them). */
export function restrictIfKeyed(path: string, text: string = readFileSync(path, 'utf8')): boolean {
  return holdsApiKey(text) ? restrictToOwner(path) : false
}
