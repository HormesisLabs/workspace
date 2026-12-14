import { join } from 'path'
import { toolchainStoreRootFor, tmpRootFor } from '../lane-copy/plan'

/**
 * Where the janitor looks, per platform. Pure (no electron, no disk), so a test can ask for either platform's answer.
 *
 * The scan root comes from the SAME helper that places lane copies (`tmpRootFor`, lane-copy/plan.ts): macOS keeps
 * `/private/tmp`, Linux is `/tmp`. Two spellings of one root is how the janitor came to scan `/private/tmp` on a
 * machine whose lane copies were made in `/tmp`, and so never saw them.
 *
 * Every comparison against the root in ops.ts (`remove`, `archiveCopy`, the listing) goes through `OpsContext.tmp`,
 * which is built from `tmp` below: one value, no second constant to drift.
 */
export interface JanitorRoots {
  /** The directory the janitor scans for `hw-*` copies and `hormesis-founder-*` trees. */
  tmp: string
  /** Claude Code's per-session scratchpads: `<tmp>/claude-<uid>`. */
  scratchpadRoot: string
  /** `<tmp>/hw-nm`: the shared toolchain stores. */
  toolchainStoreRoot: string
  /** Where a registered copy may live: the tmp root, then any external work volume. */
  copyRoots: string[]
  /** Everything a registration may name: the scratchpad root, then `copyRoots`. */
  scratchRoots: string[]
}

export function janitorRootsFor(platform: NodeJS.Platform, uid: number, externalCopyRoots: readonly string[] = []): JanitorRoots {
  const tmp = tmpRootFor(platform)
  const scratchpadRoot = join(tmp, `claude-${uid}`)
  const copyRoots = [tmp, ...externalCopyRoots]
  return { tmp, scratchpadRoot, toolchainStoreRoot: toolchainStoreRootFor(platform), copyRoots, scratchRoots: [scratchpadRoot, ...copyRoots] }
}
