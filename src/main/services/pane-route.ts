/**
 * Where a hook script fired inside a pane reports: the Workspace instance that
 * owns the pane. pty-manager stamps HORMESIS_API_PORT and HORMESIS_API_KEY_PATH
 * into every pane's env; the installed scripts prefer them over the port and
 * key path baked in at install time, so one global hook serves any number of
 * instances (a demo profile beside the founder's app) and each pane's events
 * reach the instance that spawned it. Without the pane vars (an agent started
 * outside Workspace, an older pane) the baked values apply, exactly as before.
 */

export const PANE_PORT_ENV = 'HORMESIS_API_PORT'
export const PANE_KEY_PATH_ENV = 'HORMESIS_API_KEY_PATH'

/** What an MCP server needs from its pane to report to the pane's owner.
 *  Codex starts MCP servers with a SCRUBBED env, so its MCP entry must list
 *  these as `env_vars` (pass-through) or a demo pane's Codex agent would fall
 *  back to the primary's port and key (verifier F, B2). Claude passes the
 *  pane env through by itself. */
/* 439 s1 r2–r4: HORMESIS_PANE_TOKEN_FILE names the file holding the pane's proof of identity for secrets (pane-token.ts;
 *  the token itself is in no environment, and only the agent CLI's launch line sets this, never the pane's shell); a
 *  Codex agent's MCP server needs it passed through like the rest, or its secrets calls are refused as from no pane. */
export const PANE_ROUTE_ENV_VARS = [PANE_PORT_ENV, PANE_KEY_PATH_ENV, 'HORMESIS_PANE_ID', 'HORMESIS_PANE_TOKEN_FILE'] as const

/** JS source declaring `PORT` and `KEY_PATH` for a generated script. */
export function paneRouteJs(apiKeyPath: string, port: number, decl: 'var' | 'const' = 'var'): string {
  return [
    `${decl} PORT = (function (p) { p = Number(p); return p >= 1 && p <= 65535 && Math.floor(p) === p ? p : ${port}; })(process.env.${PANE_PORT_ENV});`,
    `${decl} KEY_PATH = process.env.${PANE_KEY_PATH_ENV} || ${JSON.stringify(apiKeyPath)};`,
  ].join('\n')
}
