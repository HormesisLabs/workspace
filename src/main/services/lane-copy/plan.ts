/**
 * Lane copies — the pure planner (tmp/next177/BRIEF-janitor.md item 1).
 *
 * The founder's disk hit 97 % because every lane copied a whole candidate:
 * 361 copies, almost all of it a copied `node_modules`. A lane copy is `src`
 * plus configs — megabytes — and gets its `node_modules` from somewhere that
 * is NOT the candidate it was cut from.
 *
 * the agent (integrator, INBOX 10:36 / 10:58) set the shape and the reason:
 *
 *  - **Never symlink `node_modules` out of a `hormesis-founder-*` tree.** A
 *    build in such a lane rebuilds `pty.node` *inside* a delivered release
 *    base, and no drift check looks at `node_modules`. It also pins the
 *    candidate: `rc.py prune` refuses to delete anything with an inbound
 *    symlink, which is why four delivered candidates sat undeletable all day.
 *  - **A toolchain store keyed by the lockfile instead**:
 *    `/private/tmp/hw-nm/<sha256 of package-lock.json>/node_modules`,
 *    materialised once per lockfile, owned by the janitor. A lane that
 *    corrupts it costs a re-materialise, not a release base.
 *  - **Two lane classes.** A `test` lane (vitest, tsc, the harness) shares the
 *    store. A `build` lane (`dist:founder`, `npm i`, native rebuilds) writes
 *    into `node_modules` by design, so it gets its own `cp -c` clone and is
 *    REFUSED on the shared store.
 *
 * Nothing here touches the filesystem: the host gathers the top-level entries
 * and the lockfile hash, the planner decides, the host acts.
 */

export type LaneClass = 'test' | 'build'

/**
 * The temp root these paths live under, for an injected platform. macOS: `/private/tmp`, the real directory behind
 * the `/tmp` symlink. Linux has no `/private/tmp` (creating it needs root) and no alias: `/tmp` is the directory.
 * Not `os.tmpdir()`: it honours `TMPDIR`, and every guard below compares against this fixed prefix.
 * Anything that is not Linux keeps the macOS root, so macOS and Windows behave as they did.
 */
export const tmpRootFor = (platform: NodeJS.Platform = process.platform): string => (platform === 'linux' ? '/tmp' : '/private/tmp')
/** The toolchain store root for a platform: one materialisation per lockfile hash, owned by the janitor. */
export const toolchainStoreRootFor = (platform: NodeJS.Platform = process.platform): string => `${tmpRootFor(platform)}/hw-nm`

/** The running machine's root; callers with no platform of their own (the janitor wiring) read these. */
export const TMP_ROOT = tmpRootFor()
export const TOOLCHAIN_STORE_ROOT = toolchainStoreRootFor()
/** A release candidate tree. Never a symlink target, never written into by a lane. */
export const CANDIDATE_PREFIX = 'hormesis-founder-'

/** Top-level directories a lane copy takes: source and its harness, never build output. */
export const LANE_COPY_DIRS: readonly string[] = ['src', 'mcp-server', 'scripts', 'tools', 'resources', 'tests', 'types', 'patches', 'docs', '.hormesis']
/** Top-level files a lane copy takes: the configuration a build or test run reads. */
export const LANE_COPY_FILE = /^(package\.json|package-lock\.json|tsconfig.*\.json|.*\.config\.(ts|js|mjs|cjs)|electron-builder\.ya?ml|\.npmrc|\.nvmrc|\.gitignore)$/
/**
 * Never copied, whatever else matches. `node_modules` is handled separately
 * (store or clone); the rest is output, VCS or the integrator's own metadata —
 * `dist-pack` alone is 457 MB of DMG on a 177 candidate.
 *
 * `.hormesis` is NOT on this list: it is 8 KB of checked-in graph definitions
 * that `tab-store.test.ts` reads, so a copy without it fails a test the
 * candidate passes. `.candidate-checks` is the integrator's own and stays out.
 */
export const LANE_COPY_NEVER: readonly string[] = ['node_modules', 'dist', 'dist-pack', 'out', 'release', 'coverage', '.git', 'smoke-evidence', 'test-results', 'playwright-report', 'tmp', '.DS_Store', '.candidate-checks']

export interface LaneCopyRequest {
  /** The candidate (or repo) the copy is cut from. */
  base: string
  /** The lane this copy serves; also the copy's name. */
  lane: string
  laneClass: LaneClass
  /** Top-level entry names present at `base`. */
  entries: readonly string[]
  /** sha256 of `<base>/package-lock.json`; null when it could not be read. */
  lockfileSha: string | null
  /** Clock, for the `hw-<lane>-<HHMMSS>` name. */
  at: number
  /** Decides the temp root. Injected so tests run on any host; defaults to the running platform. */
  platform?: NodeJS.Platform
}

export interface LaneCopyEntry { name: string; copied: boolean; why: string }

export type NodeModulesPlan =
  | { mode: 'store'; link: string; storeRoot: string; sha: string; materialiseFrom: string }
  | { mode: 'clone'; from: string }

export interface LaneCopyPlan {
  target: string
  lane: string
  laneClass: LaneClass
  entries: LaneCopyEntry[]
  /** Just the names to copy, in the order given. */
  copy: string[]
  nodeModules: NodeModulesPlan
  /** Said out loud in the action's result, so the lane knows what it got. */
  notes: string[]
}

export type LaneCopyPlanResult = { ok: true; plan: LaneCopyPlan } | { ok: false; error: string }

/** `/private/tmp/hormesis-founder-177-x2n7nyb7/node_modules` → true, for any depth. */
export function isInsideCandidate(path: string, platform: NodeJS.Platform = process.platform): boolean {
  return new RegExp(`^${tmpRootFor(platform)}/${CANDIDATE_PREFIX}[^/]+(/|$)`).test(normalize(path, platform))
}

export const isCandidateRoot = (path: string, platform: NodeJS.Platform = process.platform): boolean => new RegExp(`^${tmpRootFor(platform)}/${CANDIDATE_PREFIX}[^/]+$`).test(normalize(path, platform))

export const storeRootFor = (sha: string, platform: NodeJS.Platform = process.platform): string => `${toolchainStoreRootFor(platform)}/${sha}`
export const storeLinkFor = (sha: string, platform: NodeJS.Platform = process.platform): string => `${storeRootFor(sha, platform)}/node_modules`
/** `<tmp root>/hw-nm/<64 hex>` and nothing else — what the janitor may reap. */
export const isToolchainStoreRoot = (path: string, platform: NodeJS.Platform = process.platform): boolean => new RegExp(`^${toolchainStoreRootFor(platform)}/[0-9a-f]{64}$`).test(normalize(path, platform))

/** A lane id as it appears in a directory name: letters, digits, dash. */
export const laneSlug = (lane: string): string => lane.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)

const hhmmss = (at: number): string => new Date(at).toTimeString().slice(0, 8).replace(/:/g, '')

/**
 * The one spelling of a path these guards compare against.
 *
 * Three things collapse here, and each of them defeated a guard in r1
 * (REVIEW-janitor.md §3 and note 1):
 *  - a trailing slash;
 *  - `.` and `..` segments, which walked straight out of
 *    `isToolchainStoreRoot` (`/private/tmp/hw-nm/../hormesis-founder-177-x`
 *    read as "outside");
 *  - the `/tmp` → `/private/tmp` symlink macOS puts in front of every one of
 *    these paths, so `/tmp/hormesis-founder-177-x` and
 *    `/private/tmp/hormesis-founder-177-x` are the same tree. Linux has no such
 *    alias (its root IS `/tmp`), so nothing is rewritten there.
 *
 * Lexical on purpose: this module stays pure, so it resolves what it can see
 * in the string. The live side resolves the rest with `realpathSync` before
 * it asks (`host-governor.ts` `resolveCwd`).
 */
export function normalize(p: string, platform: NodeJS.Platform = process.platform): string {
  if (!p) return p
  const absolute = p.startsWith('/')
  const out: string[] = []
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') { if (out.length && out[out.length - 1] !== '..') out.pop(); else if (!absolute) out.push('..') ; continue }
    out.push(seg)
  }
  const joined = (absolute ? '/' : '') + out.join('/')
  // macOS: /tmp IS /private/tmp. One spelling, so one guard covers both. Linux: no alias, no rewrite.
  if (platform === 'linux') return joined
  return joined.replace(/^\/tmp(\/|$)/, '/private/tmp$1')
}

export function laneCopyTarget(lane: string, at: number, platform: NodeJS.Platform = process.platform): string { return `${tmpRootFor(platform)}/hw-${laneSlug(lane)}-${hhmmss(at)}` }

/** Why each top-level entry is in or out — the answer to "what did my copy get?". */
export function classifyEntries(entries: readonly string[]): LaneCopyEntry[] {
  return entries.map((name) => {
    if (name === 'node_modules') return { name, copied: false, why: 'handled separately (store link or its own clone)' }
    if (LANE_COPY_NEVER.includes(name)) return { name, copied: false, why: 'build output, VCS or integrator metadata' }
    if (LANE_COPY_DIRS.includes(name)) return { name, copied: true, why: 'source' }
    if (LANE_COPY_FILE.test(name)) return { name, copied: true, why: 'config' }
    return { name, copied: false, why: 'not source or config' }
  })
}

export function planLaneCopy(req: LaneCopyRequest): LaneCopyPlanResult {
  const platform = req.platform ?? process.platform
  const base = normalize(req.base ?? '', platform)
  if (!base.startsWith('/')) return { ok: false, error: 'base must be an absolute path (the candidate or repo to cut from)' }
  const slug = laneSlug(req.lane ?? '')
  if (!slug) return { ok: false, error: 'lane required: a lane id or short name, e.g. "janitor" (letters, digits, dashes)' }
  if (req.laneClass !== 'test' && req.laneClass !== 'build') return { ok: false, error: `class must be "test" (shares the toolchain store) or "build" (its own node_modules clone), not ${JSON.stringify(req.laneClass)}` }
  if (!req.entries.includes('node_modules')) return { ok: false, error: `${base} has no node_modules: cut a lane copy from an installed candidate or repo` }
  if (!req.entries.includes('package-lock.json')) return { ok: false, error: `${base} has no package-lock.json: the toolchain store is keyed by the lockfile, so there is nothing to key it by` }

  const entries = classifyEntries(req.entries)
  const copy = entries.filter((e) => e.copied).map((e) => e.name)
  if (!copy.includes('src')) return { ok: false, error: `${base} has no src/: this does not look like a candidate or a repo` }

  const target = laneCopyTarget(slug, req.at, platform)
  const notes: string[] = []
  let nodeModules: NodeModulesPlan
  if (req.laneClass === 'build') {
    // A native rebuild writes into node_modules. Its own clone: `cp -c` shares blocks, so it costs
    // metadata, not 780 MB — and the rebuild lands in the lane, never in a delivered release base.
    nodeModules = { mode: 'clone', from: `${base}/node_modules` }
    notes.push('build lane: its own `cp -c` node_modules clone, because `dist:founder` / `npm i` rebuild natives in place')
  } else {
    if (!req.lockfileSha) return { ok: false, error: 'could not hash package-lock.json, so the toolchain store has no key; pass class "build" for a private clone instead' }
    if (!/^[0-9a-f]{64}$/.test(req.lockfileSha)) return { ok: false, error: 'lockfileSha must be a sha256 hex digest' }
    const link = storeLinkFor(req.lockfileSha, platform)
    // The guard that matters, stated twice on purpose: the store is under /private/tmp/hw-nm, so this
    // can only fire if someone moves the store root into a candidate. Nora, INBOX 10:36 and 10:58.
    if (isInsideCandidate(link, platform)) return { ok: false, error: `refusing to symlink node_modules out of a release candidate (${link}): a build in this lane would rebuild pty.node inside a delivered base, and it pins the candidate against pruning` }
    nodeModules = { mode: 'store', link, storeRoot: storeRootFor(req.lockfileSha, platform), sha: req.lockfileSha, materialiseFrom: `${base}/node_modules` }
    notes.push(`test lane: node_modules → ${link} (shared toolchain store, keyed by this lockfile)`)
    notes.push('do NOT run `dist:founder`, `npm i` or a native rebuild here — ask for class "build" and get your own clone')
  }
  if (isCandidateRoot(base, platform)) notes.push(`cut from the candidate ${base}; nothing in this copy points back into it`)
  return { ok: true, plan: { target, lane: slug, laneClass: req.laneClass, entries, copy, nodeModules, notes } }
}

/**
 * The refusal the shared store exists for: a build command inside a lane whose
 * `node_modules` is the shared store would rebuild natives for every other
 * lane on that lockfile. The copy action records the class; this is what reads
 * it back.
 */
export const BUILD_COMMAND = /\b(dist:founder|electron-builder|npm\s+(ci|i|install)|pnpm\s+install|yarn\s+install|node-gyp|electron-rebuild|prebuild-install)\b/i

export function admitLaneCommand(laneClass: LaneClass, command: string | null | undefined): { ok: true } | { ok: false; error: string } {
  if (laneClass !== 'test' || !command || !BUILD_COMMAND.test(command)) return { ok: true }
  return { ok: false, error: `this lane copy shares the toolchain store, so ${JSON.stringify(command.trim().slice(0, 60))} would rebuild node_modules for every lane on this lockfile. Cut a build lane (class "build") and run it there.` }
}
