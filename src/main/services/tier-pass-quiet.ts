/**
 * T-X9K1PJ (537's key 32–41 typing spike): the startup archive-tier pass stamped 1,141 asleep panes while the founder
 * typed; the sidebar's re-filing of those rows held the key echo (50 ms calm, 1.4 s loaded). The pass now lands only
 * after the keyboard has been quiet for TIER_PASS_QUIET_MS in every pane, and runs anyway once it has waited
 * TIER_PASS_QUIET_MAX_WAIT_MS (a founder typing for a minute still gets the pass). A leaf module: no imports.
 */
export const TIER_PASS_QUIET_MS = 2_000
export const TIER_PASS_QUIET_MAX_WAIT_MS = 60_000
export const TIER_PASS_QUIET_POLL_MS = 500

export interface QuietKeyboardDeps {
  now: () => number
  /** When the human last typed into any pane (`ptyManager.lastHumanInputAnyAt`); 0 = never. */
  lastHumanInputAnyAt?: () => number
  /** The wait between checks; a seam for tests. */
  sleep?: (ms: number) => Promise<void>
}

/** Resolves once the keyboard has been quiet for TIER_PASS_QUIET_MS, or after TIER_PASS_QUIET_MAX_WAIT_MS; returns the wait. */
export async function waitForQuietKeyboard(deps: QuietKeyboardDeps): Promise<number> {
  if (!deps.lastHumanInputAnyAt) return 0 // no keyboard knowledge (older deps, tests): nothing to wait for
  const started = deps.now()
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => { setTimeout(r, ms).unref?.() }))
  for (;;) {
    const now = deps.now()
    const sinceKey = now - (deps.lastHumanInputAnyAt?.() ?? 0)
    if (sinceKey >= TIER_PASS_QUIET_MS || now - started >= TIER_PASS_QUIET_MAX_WAIT_MS) return now - started
    await sleep(Math.max(1, Math.min(TIER_PASS_QUIET_POLL_MS, TIER_PASS_QUIET_MS - sinceKey)))
  }
}
