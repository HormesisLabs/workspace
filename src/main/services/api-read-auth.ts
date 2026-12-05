import type { RequestHandler } from 'express'
import type { ActiveAgentProcess } from './agent-adapters/types'

/**
 * SEC-3 (359, outsider security review blocker 2; Astra's review row 2): every request to the local API needs the
 * bearer key BY DEFAULT, except a minimal keyless liveness/capabilities set (three GETs). Reads used to stay open
 * (process lists with full command lines, a project's plan, tasks, the timeline, the project scanner): on a shared
 * computer another login that can reach loopback could read them.
 *
 * Default-deny: api-server.ts installs `readKeyGate` right after the Host check and before any route, so an alias
 * (`/api/claude/processes` and `/api/agents/processes`), a derived view (`/api/timeline`, `/api/tasks/search`), a
 * route module, or a route added later can never answer keyless, whatever its method. Writes also keep their own
 * per-route `requireAuth` (every one had it already, so the default changes nothing for them today).
 * Every in-app caller already sends the key: the MCP server (`api()` in mcp-server/server.ts), the hook scripts (POST
 * only), the renderer (IPC, never HTTP).
 */
export const KEYLESS_READS: ReadonlySet<string> = new Set(['/health', '/api/features', '/api/views/kinds'])

/** True when a request needs the key: everything but a GET or HEAD of the keyless set. Express matches paths
 *  case-insensitively and ignores a trailing slash, so the allowlist does too; any path or method it does not
 *  recognise needs the key (fail closed). */
export function needsKey(method: string, path: string): boolean {
  const m = method.toUpperCase()
  if (m !== 'GET' && m !== 'HEAD') return true
  const p = path.toLowerCase().replace(/\/+$/, '') || '/'
  return !KEYLESS_READS.has(p)
}

/** The gate: every request outside the keyless set goes through `auth` (api-server's requireAuth). */
export function readKeyGate(auth: RequestHandler): RequestHandler {
  return (req, res, next) => (needsKey(req.method, req.path) ? auth(req, res, next) : next())
}

/** What a process list answers over the API: who the process is (agent, pid, parent, folder, conversation, whether
 *  Workspace started it), never its command line, where a prompt or a credential passed as an argument would ride
 *  along. In-process callers keep the full record. */
export function processIdentity(p: ActiveAgentProcess): Omit<ActiveAgentProcess, 'command'> {
  const { command: _argv, ...identity } = p
  return identity
}
