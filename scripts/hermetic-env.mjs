/**
 * Hermetic test environments for the build scripts (212). Same rule as
 * src/shared/hermetic-env.ts — src/test/hermetic-env.guard.test.ts holds the
 * two to one answer. A founder build started from a Workspace pane inherits the
 * pane's HORMESIS_* route; its test suite must not, or spawned hook/statusline
 * scripts post to the live app instead of the test's own server (release211).
 */

/** Variables a test run must never inherit: they route it to a live app or account. */
export function isInheritedRouteVar(name) {
  return name.startsWith('HORMESIS_') || name === 'CLAUDE_CONFIG_DIR' || name === 'CODEX_HOME'
}

/** `base` minus every route variable, plus `extra`. */
export function hermeticEnv(base, extra = {}) {
  const env = {}
  for (const [k, v] of Object.entries(base)) if (v !== undefined && !isInheritedRouteVar(k)) env[k] = v
  for (const [k, v] of Object.entries(extra)) if (v !== undefined) env[k] = v
  return env
}
