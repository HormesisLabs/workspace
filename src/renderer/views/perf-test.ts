/**
 * A wall-clock assertion belongs in the suite, but not in the DEFAULT run.
 *
 * Two of them (`home-traffic.test.ts`'s "much cheaper on a repeat render" and `home/trace-routing.test.ts`'s
 * "≤ 16 ms per change on 100 links") each failed once in a composed run on a loaded host on 22 Sep and each passed
 * in isolation on BOTH the patched tree and the unpatched base. The lead reproduced the second at 20.9 ms herself.
 *
 * ***A wall-clock assertion inside the unit suite makes the suite load-dependent, so "the suite is green" becomes a
 * statement about the host*** — and it fails LOUDLY, naming whichever patch happens to be in the tree. That is how a
 * clean change gets blamed for the box being busy. The measurement is still worth having; it is the DEFAULT run it
 * does not belong in, because a gate that can be wrong about a patch is worse than a gate that says less.
 *
 * Kept, not deleted (the agent, 22 Sep): run them with `npm run test:perf`, on a host you have checked, and read the
 * number rather than the pass. `it` when `PERF` is set, `it.skip` otherwise — a skipped test is visible in the
 * report, so the suite still says these exist.
 */
import { it } from 'vitest'
/** Typed as `typeof it` on purpose: this project is `composite`, so an exported binding whose inferred type reaches
 *  into vitest's internals cannot be named in the emitted declaration (TS4023). The annotation is the fix, not a cast. */
export const perfIt: typeof it = process.env.PERF ? it : (it.skip as typeof it)
