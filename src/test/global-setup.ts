import { stripRouteVars } from '../shared/hermetic-env'

/**
 * 212: a test run started from a Workspace pane must not carry that pane's
 * route. Runs once in the vitest main process, before any worker is forked, so
 * no worker — and nothing a test spawns — inherits HORMESIS_*, CLAUDE_CONFIG_DIR
 * or CODEX_HOME. Test spawns still build their env with hermeticEnv(); this is
 * the second lock (src/main/hermetic-env.guard.test.ts checks both).
 */
export default function setup(): void {
  const removed = stripRouteVars(process.env)
  if (removed.length) console.log(`[hermetic] removed inherited ${removed.join(', ')} from the test environment`)
}
