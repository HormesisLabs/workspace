/**
 * W1 #3 (REVIEW-RC357-INTERACTION-CODEX 3): the credential inside an installed Workspace MCP entry.
 *
 * The entry carries this app's API key in its env (`mcp-server-entry.ts` mcpServerCommand). A Claude or Codex started
 * outside a Workspace pane sends that embedded key (`mcp-server/route.ts`: it wins over the key file), so when RC F1
 * replaces a key it could not make private (`api-auth.ts` getApiKey), an entry the boot install keeps ("only if missing",
 * a working server, or no Node found by lookup) must still get the new key, or every authenticated call from such a CLI
 * fails. Only the key changes; the entry's command, server and other settings are the human's and stay. Pure.
 */

/** The env name the MCP server reads its key from. */
export const WORKSPACE_KEY_ENV = 'HORMESIS_API_KEY'
/** An entry pointed at another API (`mcp-server/route.ts` HORMESIS_WORKSPACE_API) carries that API's credential, not ours. */
const API_OVERRIDE_ENV = 'HORMESIS_WORKSPACE_API'

/**
 * Does an installed entry's `env` embed a key for this app that is not `key`? False for an entry with no embedded key (its
 * server reads the key file, which holds the current key), one pointed at another API, or an env that is not a table.
 */
export function staleWorkspaceKey(env: unknown, key: string): boolean {
  if (!env || typeof env !== 'object' || Array.isArray(env)) return false
  const e = env as Record<string, unknown>
  if (e[API_OVERRIDE_ENV] !== undefined) return false
  return typeof e[WORKSPACE_KEY_ENV] === 'string' && e[WORKSPACE_KEY_ENV] !== key
}

/** What an MCP entry launches: its `type` (Claude's), `command` and `args`. W1 r2 (REVIEW-W1-CODEX 3): a key refresh is
 *  bound to the entry it chose, so a different command or server saved under the name meanwhile never gets the key. */
export interface McpLaunch { type?: unknown; command?: unknown; args?: unknown }

export function launchOf(entry: McpLaunch): McpLaunch {
  return { type: entry.type, command: entry.command, args: Array.isArray(entry.args) ? [...entry.args] : entry.args }
}

/** The same launch: equal type and command, and args equal element by element. */
export function sameLaunch(a: McpLaunch, b: McpLaunch): boolean {
  if (a.type !== b.type || a.command !== b.command) return false
  if (!Array.isArray(a.args) || !Array.isArray(b.args)) return a.args === b.args
  return a.args.length === b.args.length && a.args.every((v, i) => v === (b.args as unknown[])[i])
}
