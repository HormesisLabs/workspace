/**
 * Which Workspace API this MCP server talks to, and with which key.
 *
 * The MCP entry is installed globally by the primary instance, with the
 * primary's key in its `env` block. A pane of a SECONDARY instance (the demo
 * profile) carries its own route in the env it passes down — HORMESIS_API_PORT
 * and HORMESIS_API_KEY_PATH, stamped by pty-manager — and that route wins, so
 * an agent's tool calls reach the instance that owns its pane.
 *
 * Fail closed: once a pane declares its port, calls go to THAT port, never
 * back to 7020 — if the pane's key can't be read they go keyless (401 on
 * writes at the pane's own instance), never with the installer's key to the
 * installer's instance. Silently switching instances would let a demo agent
 * act on the founder's workspace.
 *
 * Order: HORMESIS_WORKSPACE_API (explicit override) → the pane route → the
 * installed key (HORMESIS_API_KEY) on 7020 → the default userData key file.
 */

export interface ApiRoute { base: string; key: string }

type Env = Record<string, string | undefined>

export function resolveApiRoute(env: Env, readKey: (path: string) => string | null, defaultKey: () => string): ApiRoute {
  const port = Number(env.HORMESIS_API_PORT)
  const panePort = Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null
  const base = env.HORMESIS_WORKSPACE_API ?? `http://127.0.0.1:${panePort ?? 7020}`
  if (panePort !== null) {
    const paneKey = env.HORMESIS_API_KEY_PATH ? readKey(env.HORMESIS_API_KEY_PATH) : null
    return { base, key: paneKey ?? '' }
  }
  return { base, key: env.HORMESIS_API_KEY ?? defaultKey() }
}
