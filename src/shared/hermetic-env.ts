/**
 * Hermetic child-process environments for tests and test runners (212).
 *
 * A test run launched from a Workspace pane inherits that pane's HORMESIS_*
 * route (HORMESIS_API_PORT, HORMESIS_API_KEY_PATH, HORMESIS_PANE_ID, …). Our
 * hook / statusline / notify scripts correctly PREFER that route over the port
 * baked into them — so a test that spawns one with `{ ...process.env }` sends
 * its fake payloads to the LIVE app and its own server receives nothing
 * (release211's failed build). CLAUDE_CONFIG_DIR / CODEX_HOME likewise point a
 * child at the founder's real account.
 *
 * Every test spawn builds its env with `hermeticEnv(process.env, { …what the
 * test means })`; src/test/hermetic-env.guard.test.ts enforces it.
 */

/** Variables a test child must never inherit: they route it to a live app or account. */
export function isInheritedRouteVar(name: string): boolean {
  return name.startsWith('HORMESIS_') || name === 'CLAUDE_CONFIG_DIR' || name === 'CODEX_HOME'
}

/**
 * `base` minus every route variable, plus `extra`. Only what the caller names in
 * `extra` can reach the child, so a test that means HORMESIS_PANE_ID says so.
 */
export function hermeticEnv(
  base: Record<string, string | undefined>,
  extra: Record<string, string | undefined> = {},
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(base)) if (v !== undefined && !isInheritedRouteVar(k)) env[k] = v
  for (const [k, v] of Object.entries(extra)) if (v !== undefined) env[k] = v
  return env
}

/** Deletes every route variable from `env` in place; returns the names removed. */
export function stripRouteVars(env: Record<string, string | undefined>): string[] {
  const removed = Object.keys(env).filter(isInheritedRouteVar)
  for (const k of removed) delete env[k]
  return removed
}
