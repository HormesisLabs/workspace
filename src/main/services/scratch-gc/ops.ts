import { isSsdWorkPath, safeWorkPath } from '../work-volume/disk'
import { execFile } from './children'
import { lstat, mkdir, readdir, rename, rm, stat, statfs, utimes, writeFile } from 'fs/promises'
import { basename, join } from 'path'
import { isToolchainStoreRoot } from '../lane-copy/plan'
import { assertRealUnder, linkState } from './link-guard'
import { isLsofNotInstalled } from '../lsof-missing'
import { probeOpenFiles, type LsofResult, type OpenFilesProbe } from './open-files'
import { isUnder } from './selector'
import type { ScratchEntry } from './service'
import { inspectTestOutput, inspectToolchainStore } from './test-output'
import { isTestFixtureName } from './test-fixtures'
import { containsGit, proveNoUniqueWork, type ProveInput } from './unique-work'
import { archiveCopy as archiveCopyIn, type ArchiveOutcome } from './archive'
import { isLaneCopyName, isReleaseTreeName } from './policy'
import { measureDiskUsage } from '../disk-usage/measure'

/**
 * QA-19: every piece of scratch-gc that touches the disk or runs a command — the listing (readdir/stat/du), the
 * open-files probe (lsof and its 11 MB parse), the unique-work proofs, the git and test-output gates, removal and trash.
 *
 * It runs in the scratch-gc WORKER (scan-worker.ts, an Electron utilityProcess), never on the main thread: on the
 * founder's Mac 52–59 of ~90 main-loop stalls ≥ 1 s a day ended within ~2 ms of a scratch-gc log line. Nothing here
 * imports electron, the database, the logger or the tab store — the main thread passes what it knows in `OpsContext`.
 * Pure async I/O; long loops yield so the worker stays responsive to its own messages.
 */

export interface OpsContext {
  copyRoots?: string[]
  tmp: string
  scratchpadRoot: string
  trashRoot: string
  toolchainStoreRoot: string
  /** Project checkouts (their dist-pack DMGs are entries; the checkouts themselves are protected). */
  projectRoots: string[]
  /** Lockfile hashes a registered lane copy still links to. */
  referencedStoreShas: string[]
  /** `1.0.0-founder.N` when packaged, else null. */
  installedVersion: string | null
  /** Never delete under (or above) these: home, projects, candidate trees. */
  protectedRoots: string[]
  /** 311: where an hw copy's unique files are archived before it is removed (retained; nothing here deletes it). */
  archiveRoot?: string
}

const HW_PREFIX = 'hw-'
const BASH_EDIT_DIFF = 'bash-edit-diff'
export const PLAYWRIGHT_DIRS = new Set(['test-results', 'playwright-report'])
const EXEC_TIMEOUT_MS = 30_000
/** The system-wide lsof took 2.3 s at load 20 (26 Sep); +D on one entry is the fallback. */
const LSOF_ALL_TIMEOUT_MS = 20_000
const LSOF_DIR_TIMEOUT_MS = 5_000
const YIELD_EVERY = 64

export const yieldNow = (): Promise<void> => new Promise((r) => setImmediate(r))

function run(cmd: string, args: string[], timeout = EXEC_TIMEOUT_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
      // du can exit 1 on unreadable entries while still printing the rest.
      // lsof has a separate runner below: partial error output is not trusted.
      if (err && !stdout) return reject(err)
      resolve(String(stdout))
    })
  })
}

const exists = (p: string): Promise<boolean> => lstat(p).then(() => true, () => false)

/** `…/Hormesis Workspace-1.0.0-founder.172-arm64.dmg` is 1.0.0-founder.172's. */
export function isInstalledDmg(dmgPath: string, version: string | null): boolean {
  if (!version) return false
  // basename(), not lastIndexOf('/'): the separator is the platform's, and a
  // `\`-spelled path made the whole path the "name", so the anchored match
  // below could never fire and the installed artifact lost its protection.
  const name = basename(dmgPath)
  // Anchored on both sides so founder.17 never matches founder.177.
  return new RegExp(`[-_]${version.replace(/[.\\+*?^${}()|[\]]/g, '\\$&')}(?![\\d.])`).test(name)
}

/** Candidate trees under tmp (`hormesis-founder-*`): protected roots the main thread caches from each listing. */
export async function founderTrees(tmp: string): Promise<string[]> {
  return (await readdir(tmp).catch(() => [] as string[])).filter((n) => n.startsWith('hormesis-founder-')).map((n) => join(tmp, n))
}

/** Newest mtime among the dir, its children and grandchildren (bounded sample). */
async function sampledMtime(path: string): Promise<number> {
  let latest = 0
  const visit = async (p: string, depth: number) => {
    let s
    try { s = await stat(p) } catch { return }
    latest = Math.max(latest, s.mtimeMs)
    if (!s.isDirectory() || depth >= 2) return
    let names: string[] = []
    try { names = (await readdir(p)).slice(0, 64) } catch { return }
    for (const n of names) await visit(join(p, n), depth + 1)
  }
  await visit(path, 0)
  return latest
}

async function sizes(paths: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (!paths.length) return out
  // One du for all; -k blocks of 1024. Clones report logical size (an estimate, as documented).
  const stdout = await run('du', ['-sk', ...paths]).catch(() => '')
  for (const line of stdout.split('\n')) {
    const m = line.match(/^(\d+)\s+(.+)$/)
    if (m) out.set(m[2], Number(m[1]) * 1024)
  }
  return out
}

async function birthOf(path: string): Promise<number | undefined> {
  try { const st = await stat(path); return st.birthtimeMs || undefined } catch { return undefined }
}

/** Every entry the policy may consider, with bytes / mtime / links sampled (was host.ts listDirsLive). */
export async function listDirs(ctx: OpsContext): Promise<ScratchEntry[]> {
  const dirs: Array<Omit<ScratchEntry, 'bytes' | 'mtime'>> = []
  const root = ctx.scratchpadRoot
  if (await exists(root)) {
    for (const project of await readdir(root).catch(() => [] as string[])) {
      const pdir = join(root, project)
      if (project === BASH_EDIT_DIFF) {
        for (const entry of await readdir(pdir).catch(() => [] as string[])) dirs.push({ path: join(pdir, entry), kind: 'bash-edit-diff', ownerSessionId: null })
        continue
      }
      let i = 0
      for (const session of await readdir(pdir).catch(() => [] as string[])) {
        if (++i % YIELD_EVERY === 0) await yieldNow()
        // A session is a directory (or a link, which is then reported as one) — not a stray file in the project dir (231-r5).
        const st = await lstat(join(pdir, session)).catch(() => null)
        if (!st || (!st.isDirectory() && !st.isSymbolicLink())) continue
        dirs.push({ path: join(pdir, session), kind: 'scratchpad', ownerSessionId: session })
      }
    }
  }
  const candidates: string[] = []
  // 231-r2: an entry that is (or sits under) a symlink is listed as such and never walked into.
  const links = new Map<string, string | null>()
  const linked = async (p: string): Promise<boolean> => {
    if (links.has(p)) return true
    const s = await linkState(p)
    if (s.link) links.set(p, s.real)
    return s.link
  }
  for (const root of [ctx.tmp, ...availableCopyRoots(ctx)]) {
    if (root !== ctx.tmp && (await linkState(root)).link) continue
    for (const name of await readdir(root).catch(() => [] as string[])) {
      if (join(root, name) === ctx.toolchainStoreRoot) continue
      if (isLaneCopyName(name)) dirs.push({ path: join(root, name), kind: isTestFixtureName(name) ? 'test-fixture' : 'hw-dir', ownerSessionId: null, registered: false })
      else if (root === ctx.tmp && name.startsWith('hormesis-founder-')) candidates.push(join(ctx.tmp, name))
    }
  }
  // Candidates: newest first by mtime. Their dist-pack is an entry, and (177 janitor) so is the tree
  // itself — ranked for "keep the last two", but only ever REPORTED.
  const stamped = await Promise.all(candidates.map(async (p) => ({ p, m: await stat(p).then((x) => x.mtimeMs).catch(() => 0) })))
  stamped.sort((a, b) => b.m - a.m)
  for (const [rank, { p }] of stamped.entries()) {
    if (await exists(join(p, 'dist-pack'))) dirs.push({ path: join(p, 'dist-pack'), kind: 'candidate-dist-pack', ownerSessionId: null, rank })
    dirs.push({ path: p, kind: 'candidate-tree', ownerSessionId: null, rank })
  }
  // Toolchain stores: one per lockfile hash, reapable once no registration links to it.
  const referenced = new Set(ctx.referencedStoreShas)
  for (const name of await readdir(ctx.toolchainStoreRoot).catch(() => [] as string[])) {
    if (/^[0-9a-f]{64}$/.test(name)) dirs.push({ path: join(ctx.toolchainStoreRoot, name), kind: 'toolchain-store', ownerSessionId: null, referenced: referenced.has(name) })
  }
  // DMGs in each project's dist-pack, newest first per project.
  for (const repo of ctx.projectRoots) {
    const dp = join(repo, 'dist-pack')
    if (!(await exists(dp))) continue
    const dmgs = (await readdir(dp).catch(() => [] as string[])).filter((n) => n.endsWith('.dmg')).map((n) => join(dp, n))
    const withTime = await Promise.all(dmgs.map(async (p) => ({ p, m: await stat(p).then((x) => x.mtimeMs).catch(() => 0) })))
    withTime.sort((a, b) => b.m - a.m)
    withTime.forEach(({ p }, rank) => dirs.push({ path: p, kind: 'dmg', ownerSessionId: null, rank, installed: isInstalledDmg(p, ctx.installedVersion) }))
  }
  // Playwright artifacts: test-results / playwright-report inside worker copies (never through a link).
  for (const d of [...dirs]) {
    if (d.kind !== 'hw-dir' || (await linked(d.path))) continue
    for (const n of await readdir(d.path).catch(() => [] as string[])) if (PLAYWRIGHT_DIRS.has(n)) dirs.push({ path: join(d.path, n), kind: 'playwright-artifact', ownerSessionId: null })
  }
  for (const n of await readdir(ctx.trashRoot).catch(() => [] as string[])) dirs.push({ path: join(ctx.trashRoot, n), kind: 'trash', ownerSessionId: null })
  let j = 0
  for (const d of dirs) { if (++j % YIELD_EVERY === 0) await yieldNow(); await linked(d.path) }
  const bytes = await sizes(dirs.filter((d) => !links.has(d.path)).map((d) => d.path))
  const out: ScratchEntry[] = []
  for (const d of dirs) {
    if (links.has(d.path)) {
      const at = await lstat(d.path).then((x) => x.mtimeMs).catch(() => 0)
      out.push({ ...d, mtime: at, bytes: 0, link: true, linkTarget: links.get(d.path) ?? null })
      continue
    }
    const birth = d.kind === 'bash-edit-diff' || d.kind === 'trash' ? await birthOf(d.path) : undefined
    out.push({ ...d, mtime: await sampledMtime(d.path), bytes: bytes.get(d.path) ?? 0, ...(birth ? { birth } : {}) })
  }
  return out
}

/** lsof with its exit code kept: "nothing open" (exit 1, no output) is not a failure. */
function lsof(args: string[], timeout: number, platform: NodeJS.Platform): Promise<LsofResult> {
  return new Promise((resolve) => {
    execFile('lsof', ['-n', '-P', '-Fn', ...args], { timeout, maxBuffer: 256 * 1024 * 1024 }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: number | string; killed?: boolean; signal?: string | null }) | null
      const timedOut = !!e && (e.killed === true || !!e.signal)
      const code = !e ? 0 : typeof e.code === 'number' ? e.code : null
      resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') || (e && code === null && !timedOut ? String(e.message) : ''), code: timedOut ? null : code, timedOut, ...(isLsofNotInstalled(e, platform) ? { missing: true } : {}) })
    })
  })
}

/** 231: one system-wide listing filtered by path, not `lsof +D <root>`. The 11 MB parse is why this is off main. */
export async function openPaths(paths: readonly string[], platform: NodeJS.Platform = process.platform): Promise<OpenFilesProbe> {
  const present: string[] = []
  for (const p of paths) if (await exists(p)) present.push(p)
  return probeOpenFiles(present, {
    listAll: () => lsof([], LSOF_ALL_TIMEOUT_MS, platform),
    listUnder: (dir) => lsof(['+D', dir], LSOF_DIR_TIMEOUT_MS, platform),
    now: () => Date.now(),
  })
}

export async function disk(tmp: string): Promise<{ freeBytes: number; totalBytes: number } | null> {
  try {
    const s = await statfs(tmp)
    return { freeBytes: Number(s.bavail) * Number(s.bsize), totalBytes: Number(s.blocks) * Number(s.bsize) }
  } catch { return null }
}

/** Recheck at the worker operation, not only when main assembled its context. */
function availableCopyRoots(ctx: OpsContext): string[] {
  return (ctx.copyRoots ?? []).filter((root) => !isSsdWorkPath(root) || safeWorkPath(root))
}

/** Every root a removal may land in, resolved at the moment of removal (231-r2). */
function removableRoots(ctx: OpsContext): string[] {
  return [ctx.scratchpadRoot, ctx.tmp, ...availableCopyRoots(ctx), ctx.trashRoot, ctx.toolchainStoreRoot, ...ctx.projectRoots.map((r) => join(r, 'dist-pack'))]
}

/**
 * What `remove` checks about the SHAPE of a path, before the disk is touched: why it must be refused, or null. Pure, and the
 * platform is a parameter (only the toolchain-store spelling depends on it), so a test can ask for either platform's roots.
 * `remove` runs `assertRealUnder` first; this is the second, stricter gate and its order and messages are unchanged.
 */
export function removalRefusal(path: string, ctx: OpsContext, platform: NodeJS.Platform = process.platform): string | null {
  const { tmp, scratchpadRoot, trashRoot } = ctx
  // `<tmp>/hw-x/../../home/y/test-results` begins and ends like a Playwright artifact, and the string checks below only read its
  // ends. Only the disk check in `remove` (real !== name) refused it; refuse it here too, so neither layer stands alone.
  if (path.split('/').includes('..')) return `refusing to delete a path with a ".." segment: ${path}`
  const underScratchpad = isUnder(path, scratchpadRoot) && path !== scratchpadRoot
  const hwDir = [tmp, ...availableCopyRoots(ctx)].some((root) => path.startsWith(root + '/') && isLaneCopyName(path.slice(root.length + 1)) && !path.slice(root.length + 1).includes('/'))
  const hwArtifact = [tmp, ...availableCopyRoots(ctx)].some((root) => path.startsWith(root + '/' + HW_PREFIX) && [...PLAYWRIGHT_DIRS].some((n) => path.endsWith('/' + n)))
  const candidateDistPack = new RegExp(`^${tmp}/hormesis-founder-[^/]+/dist-pack$`).test(path)
  const toolchainStore = isToolchainStoreRoot(path, platform)
  // A candidate TREE is only ever a `report`, so it reaches here solely through the human confirm.
  const candidateTree = new RegExp(`^${tmp}/hormesis-founder-[^/]+$`).test(path)
  const dmg = path.endsWith('.dmg') && ctx.projectRoots.some((r) => path.startsWith(`${r}/dist-pack/`) && !path.slice(r.length + '/dist-pack/'.length).includes('/'))
  const trashed = isUnder(path, trashRoot) && path !== trashRoot && !path.slice(trashRoot.length + 1).includes('/')
  if (!underScratchpad && !hwDir && !hwArtifact && !candidateDistPack && !candidateTree && !toolchainStore && !dmg && !trashed) return `refusing to delete outside scratch: ${path}`
  if ((underScratchpad || hwDir || hwArtifact) && ctx.protectedRoots.some((r) => isUnder(path, r) || isUnder(r, path))) return `refusing to delete a protected path: ${path}`
  if (/\.jsonl(\.gz)?$|\.gz\.hw\.json$|\.jsonl\.hw-lock(?:\.reclaim)?$/.test(path)) return `refusing to delete a transcript: ${path}`
  // 311: a release tree is never removed, whatever asked.
  if (hwDir && isReleaseTreeName(basename(path))) return `refusing to delete a release tree: ${path}`
  return null
}

/** The only deletion there is: guarded on the disk (lstat/realpath) and by the shape of each kind, then rm. */
export async function remove(path: string, ctx: OpsContext): Promise<void> {
  // 231-r2: not a link, nothing above it a link, really inside a root — checked on the disk now, not on the string.
  await assertRealUnder(path, removableRoots(ctx))
  const refusal = removalRefusal(path, ctx)
  if (refusal) throw new Error(refusal)
  await rm(path, { recursive: true, force: true })
}

/** The undo window: a rename into the trash (same volume: instant). False when it could not (then the caller rm's). */
export async function trash(path: string, ctx: OpsContext): Promise<boolean> {
  await assertRealUnder(path, removableRoots(ctx)) // throws → the service reports the entry as skipped
  await mkdir(ctx.trashRoot, { recursive: true }).catch(() => {})
  const target = join(ctx.trashRoot, `${Date.now()}-${path.replace(/^\/+/, '').replace(/[\/]/g, '__').slice(-120)}`)
  try { await rename(path, target); return true } catch { return false }
}

/** 311: archive what git does not hold (archive.ts) — only for a real top-level `<tmp>/hw-*` copy, never through a link. */
export async function archiveCopy(path: string, opts: { untouchedForMs: number; preserveAll?: boolean }, ctx: OpsContext): Promise<ArchiveOutcome> {
  if (!ctx.archiveRoot) return { ok: false, why: 'no archive folder configured' }
  const sessionScratch = isUnder(path, ctx.scratchpadRoot) && path.slice(ctx.scratchpadRoot.length + 1).split('/').length === 2
    && !path.startsWith(join(ctx.scratchpadRoot, BASH_EDIT_DIFF) + '/')
  if (!sessionScratch && ![ctx.tmp, ...availableCopyRoots(ctx)].some((root) => path.startsWith(root + '/') && isLaneCopyName(path.slice(root.length + 1)) && !path.slice(root.length + 1).includes('/'))) return { ok: false, why: `not a top-level worker copy or session scratchpad: ${path}` }
  try { await assertRealUnder(path, [ctx.tmp, ctx.scratchpadRoot, ...availableCopyRoots(ctx)]) } catch (err) { return { ok: false, why: err instanceof Error ? err.message : String(err) } }
  if (ctx.protectedRoots.some(r => isUnder(path, r) || isUnder(r, path))) return { ok: false, why: 'protected path' }
  return archiveCopyIn({ path, sessionScratch, preserveAll: opts.preserveAll, untouchedForMs: opts.untouchedForMs, archiveRoot: ctx.archiveRoot, repos: ctx.projectRoots })
}

/**
 * 311-r2 (VERDICT-311 F2): a marker stamped BEFORE archiving; after the archive, `changedSince` asks whether anything in the
 * copy is newer than it. Markers live under `<archiveRoot>/.markers`, never inside the copy.
 */
export async function beginArchive(path: string, ctx: OpsContext): Promise<string> {
  if (!ctx.archiveRoot) throw new Error('no archive folder configured')
  const dir = join(ctx.archiveRoot, '.markers')
  await mkdir(dir, { recursive: true })
  const marker = join(dir, `${basename(path)}-${Date.now()}-${process.pid}`)
  await writeFile(marker, '')
  // #33: `find -newer` needs a STRICTLY later time, and a file written right after the marker usually carries the identical
  // mtime and ctime (the kernel stamps from a coarse clock: ~2 ms ticks here). So stamp the marker in the past: the filesystem's
  // own clock (the marker's mtime, not Date.now()) minus a margin. Anything touched in that margin BEFORE the marker is also
  // reported as changed, which only ever keeps a copy (the safe direction). `utimes` cannot set ctime and moves the marker's
  // ctime to now, which is why `changedSince` compares against the marker's mtime only (see there). If this throws, the archive
  // is not attempted and the copy is kept.
  const stamped = await stat(marker)
  const past = new Date(stamped.mtimeMs - MARKER_BACKDATE_MS)
  await utimes(marker, past, past)
  return marker
}

/** #33: how far into the past `beginArchive` stamps its marker. Longer than any common timestamp granularity (ext4 ns, HFS+ and ext3 1 s, FAT 2 s). */
const MARKER_BACKDATE_MS = 2_000

/**
 * True when any file or dir under `path` is newer than `marker` (links not followed). Throws when it could not tell.
 *
 * Both tests compare against the marker's MTIME, spelled out as `-newermm` (mtime vs mtime) and `-newercm` (file ctime vs the
 * marker's mtime). GNU find and bfs define `-newer` and `-cnewer` this way; BSD/macOS `-cnewer` compares the marker's ctime
 * instead, which `utimes` sets to now and which would defeat the backdating, so the explicit forms are used. A change to a
 * file's content, a create, a rename into the tree and a chmod all move the file's ctime to the time of the change, so the
 * ctime test catches changes that leave mtime alone.
 */
export async function changedSince(path: string, marker: string): Promise<boolean> {
  return (await run('find', [path, '(', '-newermm', marker, '-o', '-newercm', marker, ')', '-print', '-quit'], 120_000)).trim().length > 0
}

export async function endArchive(marker: string, ctx: OpsContext): Promise<void> {
  if (ctx.archiveRoot && isUnder(marker, join(ctx.archiveRoot, '.markers'))) await rm(marker, { force: true })
}

/** The worker's operations, by name (scan-worker.ts serves exactly these). */
export const OPS = {
  measureDiskUsage,
  listDirs,
  founderTrees,
  openPaths,
  disk,
  remove,
  trash,
  containsGit: (path: string) => containsGit(path),
  inspectTestOutput: (path: string, now: number, minAgeMs: number) => inspectTestOutput(path, now, minAgeMs),
  inspectToolchainStore: (path: string) => inspectToolchainStore(path),
  proveNoUniqueWork: (input: ProveInput) => proveNoUniqueWork(input),
  archiveCopy,
  beginArchive,
  changedSince,
  endArchive,
} as const
export type OpName = keyof typeof OPS
