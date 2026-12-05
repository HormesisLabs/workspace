import { it, expect } from 'vitest'

// 269 r3: runner.ts sits on an import cycle: tab-store → … → pty-manager → toast → runner → tab-store. Entered from
// tab-store (as accounts/login-events-host does), the runner is evaluated while `tabStore` is still undefined, so
// nothing in runner.ts may touch tabStore at module load. r2's top-level `tabStore.onCodexHookBound?.(…)` broke the
// import of every module reached this way (accounts/login-events, hw-surface-protocol, scratch-gc/janitor).
// No mocks: this is the real import graph.
it('the runner module loads when tab-store is the entry point (tabStore not yet initialised while runner evaluates)', async () => {
  const { tabStore } = await import('../tab-store')
  expect(typeof tabStore.onCodexHookBound).toBe('function')
  const runner = await import('./runner')
  expect(typeof runner.startRun).toBe('function')
})
