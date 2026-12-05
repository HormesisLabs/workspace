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
 *
 * SEC-H2 (359, Codex Astra's review): the override must name THIS machine (127.0.0.1, ::1 or localhost over http or
 * https, no user name or password in it). Any other destination is refused before a key is read, so the install key,
 * the pane key and the pane's proof can never be sent off the machine; every call then fails with `refused`.
 */

/** `refused` is set (and `key` is empty) when the destination is not this machine: no request may be sent. */
export interface ApiRoute { base: string; key: string; refused?: string }

type Env = Record<string, string | undefined>

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

/** True when `raw` is an http(s) origin on this machine. WHATWG URL parsing lower-cases the host and normalises
 *  IPv4 spellings, so `127.1` is 127.0.0.1; anything unparsable, or carrying a user name or password, is refused. */
export function isLoopbackOrigin(raw: string): boolean {
  let u: URL
  try { u = new URL(raw) } catch { return false }
  return (u.protocol === 'http:' || u.protocol === 'https:') && LOOPBACK_HOSTS.has(u.hostname) && !u.username && !u.password
}

export const REFUSED_DESTINATION = 'Workspace MCP refused: HORMESIS_WORKSPACE_API must name this machine (127.0.0.1, ::1 or '
  + 'localhost, a loopback address). No request was sent and no key was read; unset it or point it at a loopback address.'

export function resolveApiRoute(env: Env, readKey: (path: string) => string | null, defaultKey: () => string): ApiRoute {
  if (env.HORMESIS_WORKSPACE_API !== undefined && !isLoopbackOrigin(env.HORMESIS_WORKSPACE_API)) {
    return { base: '', key: '', refused: REFUSED_DESTINATION }
  }
  const port = Number(env.HORMESIS_API_PORT)
  const panePort = Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null
  const base = env.HORMESIS_WORKSPACE_API ?? `http://127.0.0.1:${panePort ?? 7020}`
  if (panePort !== null) {
    const paneKey = env.HORMESIS_API_KEY_PATH ? readKey(env.HORMESIS_API_KEY_PATH) : null
    return { base, key: paneKey ?? '' }
  }
  return { base, key: env.HORMESIS_API_KEY ?? defaultKey() }
}
