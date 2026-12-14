import { spawn } from './children'
import { createReadStream } from 'fs'
import { createHash, randomUUID } from 'crypto'
import { chmod, copyFile, lstat, mkdir, mkdtemp, open, realpath, rename, rm, stat, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { basename, join } from 'path'
import { isLaneCopyName, isReleaseTreeName } from './policy'

/**
 * 311 (founder, 3 Oct: "we keep running out of disk" — 31 lane clones, 41 GB, nothing ever removed them): ARCHIVE, THEN DELETE.
 *
 * The automatic answer to "may this copy go?" used to be a proof that it held no unique work (231 r1–r6), which a verifier
 * defeated six times. This replaces the proof with keeping the work: every file in the copy whose exact content is not
 * already held by one of the project repos (328: reachable from a ref, with its path in a manifest) is written into `<archiveRoot>/<name>-<time>.tgz`, the tarball's listing
 * is checked name by name against the file list, and only a verified archive lets the copy be removed. It is the founder-run
 * `tmp/cleanup-0928/archive-and-delete-v2.sh`, ported (same exclusions, same check), plus:
 *   - a quiet check first: anything written inside within `untouchedForMs` refuses (the rule's 2 h / 24 h is re-proved
 *     on the disk now, not from the scan's sampled mtime);
 *   - symlinks are always archived (as links), never hashed through;
 *   - no project repo to compare against → every file is archived (never "assume it is in git");
 *   - any failure (a command, a timeout, a count mismatch) → `ok: false` and the copy is KEPT.
 *
 * Runs in the scratch-gc worker (ops.ts), never on the main thread.
 */

/** Regenerable output the founder's v2 script already left out: dependencies, a clone's own repo, build and test output. */
export const ARCHIVE_PRUNE_DIRS = ['node_modules', '.git', 'dist', 'dist-pack', 'out', 'release', '.vite', 'coverage'] as const
/** …and these file types (packaged builds, Finder noise). */
export const ARCHIVE_SKIP_FILES = ['*.dmg', '*.asar', '*.blockmap', '.DS_Store'] as const
/**
 * 311-r2 (PM ruling, closing the archive gaps cheaply): taken back out of the pruned dirs — any REPORT / VERDICT / DELIVERY
 * markdown wherever it sits, and every TEXT file under an `out/` dir. node_modules (and a repo's `.git` internals) stay out.
 */
export const ARCHIVE_ALWAYS_MD = ['REPORT*.md', 'VERDICT*.md', 'DELIVERY*.md'] as const
/** 311-r2: a copy's own repos' refs that the project repos lack go into the tgz as git bundles, under this folder. */
export const ARCHIVE_BUNDLE_DIR = '.hw-archive-git'
/** A file under out/ counts as text when its first 8 KB hold no NUL byte and it is at most this big. */
const OUT_TEXT_MAX_BYTES = 5 * 1024 ** 2
/**
 * 328 (audit 325 P1 4): a file left out because a project repo holds its bytes is only restorable with its PATH and MODE, and
 * only while that blob stays in the repo. So "held" means reachable from a local branch, a tag or HEAD of a project repo
 * (never a dangling blob a `git add` + reset left, which gc deletes), and every held file is listed in the tgz at
 * `.hw-archive-git/manifest.json` as `{ path, mode, blob, repo }` → restore = `git -C <repo> cat-file blob <blob> > <path>`,
 * `chmod <mode> <path>`. The same file maps each repo bundle to its repo (`{ file, repo }`, `.` = the copy itself).
 */
export const ARCHIVE_MANIFEST = 'manifest.json'
export interface ArchiveManifest {
  version: 1
  /** The copy as it was archived. */
  copy: string
  held: { path: string; mode: string; blob: string; repo: string }[]
  bundles: { file: string; repo: string }[]
  patches?: { file: string; repo: string }[]
}

export interface ArchiveInput {
  /** Only the ops host may admit a session directory; preserve every artifact, including binary output. */
  sessionScratch?: boolean
  preserveAll?: boolean
  /** The copy: a top-level `<tmp>/hw-*` directory. */
  path: string
  /** Refuse when anything inside was written within this long (0 = no check: a human confirmed). */
  untouchedForMs: number
  /** Where tarballs are kept (retained: nothing here deletes them). */
  archiveRoot: string
  /** Git repos whose objects count as "already held" (the project checkouts). */
  repos: readonly string[]
  /** For tests. */
  now?: number
  timeoutMs?: number
  /** #15: which platform's name rules the listing check applies (default: this process's). For tests. */
  platform?: NodeJS.Platform
}

export type ArchiveOutcome = { ok: true; archive: string | null; files: number; bytes: number } | { ok: false; why: string }

const DEFAULT_TIMEOUT_MS = 180_000

interface RunResult { code: number | null; stdout: string; stderr: string; timedOut: boolean }

interface RunOpts {
  cwd?: string
  input?: string
  timeoutMs: number
  env?: NodeJS.ProcessEnv
  /** Stream stdout line by line instead of keeping it (stdout then comes back empty). */
  onLine?: (line: string) => void
}

function run(cmd: string, args: string[], opts: RunOpts): Promise<RunResult> {
  return new Promise((resolve) => {
    // 328: bytes until the end — a multi-byte file name split across two chunks must not decode as two U+FFFD halves.
    const out: Buffer[] = []
    const err: Buffer[] = []
    let partial = Buffer.alloc(0)
    let timedOut = false
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env, stdio: ['pipe', 'pipe', 'pipe'] })
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, opts.timeoutMs)
    child.stdout.on('data', (d: Buffer) => {
      if (!opts.onLine) { out.push(d); return }
      let buf = Buffer.concat([partial, d])
      for (let nl = buf.indexOf(10); nl >= 0; nl = buf.indexOf(10)) { opts.onLine(buf.subarray(0, nl).toString('utf8')); buf = buf.subarray(nl + 1) }
      partial = buf
    })
    child.stderr.on('data', (d: Buffer) => { err.push(d) })
    const done = (code: number | null, why?: string) => {
      clearTimeout(timer)
      if (opts.onLine && partial.length) { opts.onLine(partial.toString('utf8')); partial = Buffer.alloc(0) }
      resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') || why || '', timedOut })
    }
    child.on('error', (e) => done(null, String(e)))
    child.on('close', (code) => done(code))
    child.stdin.on('error', () => {})
    child.stdin.end(opts.input ?? '')
  })
}

/**
 * 328: `tar -t` (run with LC_ALL=C) prints each name on one line, escaping a backslash, control characters (newline, tab, …)
 * and every non-ASCII byte as an octal `\ooo` — bsdtar and GNU tar alike. This undoes that.
 */
function decodeTarName(line: string): string {
  if (!line.includes('\\')) return line
  const named: Record<string, number> = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11, '\\': 92 }
  const bytes: number[] = []
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === '\\' && i + 1 < line.length) {
      const oct = /^[0-7]{3}/.exec(line.slice(i + 1, i + 4))
      if (oct) { bytes.push(parseInt(oct[0], 8)); i += 3; continue }
      if (line[i + 1] in named) { bytes.push(named[line[i + 1]]); i += 1; continue }
    }
    bytes.push(...Buffer.from(c, 'utf8'))
  }
  return Buffer.from(bytes).toString('utf8')
}

const normalName = (n: string): string => n.replace(/^(\.\/)+/, '')
// v268: macOS bsdtar stores a precomposed (NFC) name decomposed, so the listing check compares both sides in NFD.
const listName = (n: string): string => normalName(n).normalize('NFD')
// #15: Linux stores and lists a name byte for byte, so NFC `é` and NFD `e\u0301` are two files there. Folding them would make
// two real, distinct names collide and refuse a correct archive; comparing exactly is the stricter check, never the looser one.
const exactName = (n: string): string => normalName(n)

/**
 * 328 (audit 325 P1 5): the archive is verified by IDENTITY — every expected name exactly once, nothing else — never by a
 * count (two copies of one bundle used to pass for two different bundles). Expected names must themselves be distinct.
 *
 * #15: `platform` ('linux' only) selects exact name comparison; any other value, or none, keeps the NFD folding macOS needs.
 * GNU tar and bsdtar print the same escapes under LC_ALL=C (`\303\251`, `\\`, `\n`), which `decodeTarName` undoes, so nothing
 * depends on which tar is installed.
 */
export function listingMatches(expected: readonly string[], tarListing: string, platform?: NodeJS.Platform): boolean {
  const fold = platform === 'linux' ? exactName : listName
  const want = expected.map(fold).sort()
  if (new Set(want).size !== want.length) return false
  const got = tarListing.split('\n').filter((l) => l && !l.endsWith('/')).map((l) => fold(decodeTarName(l))).sort()
  return got.length === want.length && got.every((g, i) => g === want[i])
}

const failed = (what: string, r: RunResult): string => `${what} ${r.timedOut ? 'timed out' : `exited ${r.code}`}${r.stderr ? `: ${r.stderr.trim().slice(0, 200)}` : ''}`

async function isGitRepo(dir: string): Promise<boolean> {
  return lstat(join(dir, '.git')).then(() => true, () => false)
}

/**
 * 328: which of `wanted` (blob ids) a repo holds DURABLY: in the tree of a local branch, a tag or HEAD. Not the whole object
 * store — a dangling blob (`git add`, then reset) or one only a reflog or stash keeps is gone after the next gc. Streams
 * `rev-list` and keeps only the ids asked about, so a repo with many tags does not build a huge string.
 */
async function reachableBlobs(repo: string, wanted: ReadonlySet<string>, timeoutMs: number): Promise<{ ok: true; found: Set<string> } | { ok: false; why: string }> {
  const refs = await run('git', ['-C', repo, 'for-each-ref', '--format=%(objectname)', 'refs/heads', 'refs/tags'], { timeoutMs })
  if (refs.code !== 0 || refs.timedOut) return { ok: false, why: failed(`reading refs of ${repo}`, refs) }
  const tips = new Set(refs.stdout.split('\n').filter(Boolean))
  const head = await run('git', ['-C', repo, 'rev-parse', '-q', '--verify', 'HEAD^{commit}'], { timeoutMs })
  if (head.code === 0 && head.stdout.trim()) tips.add(head.stdout.trim())
  const found = new Set<string>()
  if (!tips.size) return { ok: true, found }
  const onLine = (line: string): void => {
    const sp = line.indexOf(' ')
    const sha = sp < 0 ? line : line.slice(0, sp)
    if (wanted.has(sha)) found.add(sha)
  }
  const listed = await run('git', ['-C', repo, 'rev-list', '--objects', '--no-walk', '--stdin'], { input: [...tips].join('\n') + '\n', timeoutMs, onLine })
  if (listed.code !== 0 || listed.timedOut) return { ok: false, why: failed(`listing reachable objects of ${repo} (git rev-list)`, listed) }
  return { ok: true, found }
}

/** The stamp in the tarball's name: 20261003-1617. */
const stampOf = (t: number): string => new Date(t).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 13)

export async function archiveCopy(input: ArchiveInput): Promise<ArchiveOutcome> {
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const now = input.now ?? Date.now()
  const name = basename(input.path)
  if (!input.sessionScratch && !isLaneCopyName(name)) return { ok: false, why: 'not a worker copy (known lane/review pattern required)' }
  if (isReleaseTreeName(name)) return { ok: false, why: 'a release tree: never archived or removed' }
  const st = await lstat(input.path).catch(() => null)
  if (!st) return { ok: false, why: 'gone already' }
  if (st.isSymbolicLink() || !st.isDirectory()) return { ok: false, why: 'not a real directory' }

  // 1. Quiet: nothing written inside within the window (dirs included, links not followed).
  if (input.untouchedForMs > 0) {
    const minutes = Math.max(1, Math.ceil(input.untouchedForMs / 60_000))
    const age = input.preserveAll || input.sessionScratch ? ['(', '-mmin', `-${minutes}`, '-o', '-cmin', `-${minutes}`, ')'] : ['-mmin', `-${minutes}`]
    const r = await run('find', [input.path, ...age, '-print', '-quit'], { timeoutMs })
    if (r.code !== 0 || r.timedOut) return { ok: false, why: failed('the quiet check (find)', r) }
    if (r.stdout.trim()) return { ok: false, why: `written within the last ${minutes} min (${r.stdout.trim().slice(input.path.length + 1, input.path.length + 81) || 'the copy itself'})` }
  }

  // 2. Every file and link, minus regenerable output (NUL-separated: any name survives).
  const prune = ARCHIVE_PRUNE_DIRS.flatMap((d, i) => (i ? ['-o', '-name', d] : ['-name', d]))
  const skip = ARCHIVE_SKIP_FILES.flatMap((f) => ['!', '-name', f])
  const listed = await run('find', input.sessionScratch || input.preserveAll
    ? ['.', '(', '-type', 'f', '-o', '-type', 'l', ')', '-print0']
    : ['.', '(', ...prune, ')', '-prune', '-o', '(', '-type', 'f', '-o', '-type', 'l', ')', ...skip, '-print0'], { cwd: input.path, timeoutMs })
  if (listed.code !== 0 || listed.timedOut) return { ok: false, why: failed('listing (find)', listed) }
  const base = listed.stdout.split('\0').filter(Boolean)
  // 311-r2: the report markdown and out/ text the prune above would have dropped (never under node_modules or .git).
  const nameTests = ARCHIVE_ALWAYS_MD.flatMap((m, i) => (i ? ['-o', '-iname', m] : ['-iname', m]))
  const rescued = await run('find', ['.', '(', '-name', 'node_modules', '-o', '-name', '.git', ')', '-prune', '-o', '-type', 'f', '(', ...nameTests, '-o', '-path', '*/out/*', ')', ...skip, '-print0'], { cwd: input.path, timeoutMs })
  if (rescued.code !== 0 || rescued.timedOut) return { ok: false, why: failed('listing reports and out/ (find)', rescued) }
  const extra: string[] = []
  for (const f of rescued.stdout.split('\0').filter(Boolean)) {
    if (base.includes(f)) continue
    const isReport = ARCHIVE_ALWAYS_MD.some((m) => new RegExp(`^${m.replace('*', '.*').replace('.md', '\\.md')}$`, 'i').test(basename(f)))
    if (isReport || (await isTextFile(join(input.path, f)))) extra.push(f)
  }
  const all = [...base, ...extra]
  const links = new Set<string>()
  for (const f of all) if ((await lstat(join(input.path, f)).catch(() => null))?.isSymbolicLink()) links.add(f)
  // A name with a newline cannot go through hash-object's line protocol: keep it, unhashed.
  // v268: nor a CR — `--stdin-paths` reads with strbuf_getline, which drops a trailing CR (`a\r` would hash as `a`).
  const hashable = all.filter((f) => !links.has(f) && !f.includes('\n') && !f.includes('\r'))

  // 3. Which contents a project repo already holds durably (328: reachable from a ref; path + mode go into the manifest).
  const repos: string[] = []
  // 534 r2: everything-kept modes skip the FILE comparison only; commits a project repo holds are never bundled again.
  const commitRepos: string[] = []
  for (const r of input.repos) if (await isGitRepo(r)) commitRepos.push(r)
  if (!input.sessionScratch && !input.preserveAll) repos.push(...commitRepos)
  const held: ArchiveManifest['held'] = []
  if (repos.length && hashable.length) {
    // --no-filters: the id of the raw bytes, not of what the copy's own .gitattributes (eol, lfs) would make of them.
    const hashed = await run('git', ['hash-object', '--no-filters', '--stdin-paths'], { cwd: input.path, input: hashable.join('\n') + '\n', timeoutMs })
    if (hashed.code !== 0 || hashed.timedOut) return { ok: false, why: failed('hashing (git hash-object)', hashed) }
    const hashes = hashed.stdout.split('\n').filter(Boolean)
    if (hashes.length !== hashable.length) return { ok: false, why: `hashing returned ${hashes.length} of ${hashable.length} hashes` }
    const holder = new Map<string, string>()
    const wanted = new Set(hashes)
    for (const repo of repos) {
      if (!wanted.size) break
      const r = await reachableBlobs(repo, wanted, timeoutMs)
      if (!r.ok) return { ok: false, why: r.why }
      for (const h of r.found) { holder.set(h, repo); wanted.delete(h) }
    }
    for (let i = 0; i < hashable.length; i++) {
      const repo = holder.get(hashes[i])
      const st = repo ? await lstat(join(input.path, hashable[i])).catch(() => null) : null
      // Gone or replaced since the listing: left in the tar list, so tar fails and the copy is kept.
      if (repo && st?.isFile()) held.push({ path: normalName(hashable[i]), mode: (st.mode & 0o7777).toString(8), blob: hashes[i], repo })
    }
  }
  const heldPaths = new Set(held.map((h) => h.path))
  const keep = all.filter((f) => !heldPaths.has(normalName(f)))

  // 3b. 311-r2: the copy's own repos — refs (and a detached HEAD) whose commit no project repo has → a git bundle each.
  const work = await mkdtemp(join(tmpdir(), 'hw-archive-'))
  try {
    const bundles = await bundleUnheldRefs(input.path, commitRepos, join(work, ARCHIVE_BUNDLE_DIR), timeoutMs)
    if (!bundles.ok) return { ok: false, why: bundles.why }
    // Nothing to restore at all (an empty copy). 328: a copy git holds entirely still gets an archive: its manifest is the only
    // record of which path held which blob.
    if (!keep.length && !bundles.files.length && !bundles.patches.length && !held.length) return { ok: true, archive: null, files: 0, bytes: 0 }
    const manifest: ArchiveManifest = { version: 1, copy: input.path, held, bundles: bundles.files, patches: bundles.patches }
    await mkdir(join(work, ARCHIVE_BUNDLE_DIR), { recursive: true })
    await writeFile(join(work, ARCHIVE_BUNDLE_DIR, ARCHIVE_MANIFEST), JSON.stringify(manifest, null, 1) + '\n')
    const staged = [...bundles.files.map((b) => b.file), ...bundles.patches.map(p => p.file), ARCHIVE_MANIFEST].map((f) => `${ARCHIVE_BUNDLE_DIR}/${f}`)

    // 4. The tarball, then its listing checked name by name against the file list.
    await mkdir(input.archiveRoot, { recursive: true, mode: 0o700 })
    const archive = join(input.archiveRoot, `${name}-${stampOf(now)}-${randomUUID()}.tgz`)
    const list = join(work, 'files')
    await writeFile(list, keep.join('\0') + '\0')
    // Two roots (the copy, and the bundles staged in `work`): bsdtar resolves `-T` after a later `-C`, so build the tar from
    // the copy, append the bundles from `work`, then compress.
    const plain = join(work, 'archive.tar')
    if (keep.length) {
      const tar = await run('tar', ['-cf', plain, '--null', '-T', list], { cwd: input.path, timeoutMs })
      if (tar.code !== 0 || tar.timedOut) return { ok: false, why: failed('tar', tar) }
    }
    const add = await run('tar', [keep.length ? '-rf' : '-cf', plain, ...staged], { cwd: work, timeoutMs })
    if (add.code !== 0 || add.timedOut) return { ok: false, why: failed('tar (bundles, manifest)', add) }
    const gz = await run('gzip', ['-n', plain], { timeoutMs })
    if (gz.code !== 0 || gz.timedOut) return { ok: false, why: failed('gzip', gz) }
    await rename(`${plain}.gz`, archive).catch(async () => { await copyFile(`${plain}.gz`, archive) })
    const listing = await run('tar', ['-tzf', archive], { timeoutMs, env: { ...process.env, LC_ALL: 'C' } })
    if (listing.code !== 0 || listing.timedOut) { await rm(archive, { force: true }); return { ok: false, why: failed('verifying (tar -t)', listing) } }
    const want = [...keep, ...staged]
    if (!listingMatches(want, listing.stdout, input.platform ?? process.platform)) { await rm(archive, { force: true }); return { ok: false, why: `the archive's listing does not match its ${want.length} files` } }
    await chmod(archive, 0o600)
    const bytes = await stat(archive).then((s) => s.size, () => 0)
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(archive)) hash.update(chunk)
    await writeFile(archive + '.sha256', `${hash.digest('hex')}  ${basename(archive)}\n`, { flag: 'wx', mode: 0o600 })
    return { ok: true, archive, files: want.length, bytes }
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => {})
  }
}

/** 311-r2: no NUL in the first 8 KB, and not huge — a log, a report, JSON, HTML. */
async function isTextFile(path: string): Promise<boolean> {
  const st = await lstat(path).catch(() => null)
  if (!st || !st.isFile() || st.size > OUT_TEXT_MAX_BYTES) return false
  const fh = await open(path, 'r').catch(() => null)
  if (!fh) return false
  try {
    const buf = Buffer.alloc(Math.min(8192, st.size))
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0)
    return !buf.subarray(0, bytesRead).includes(0)
  } finally { await fh.close().catch(() => {}) }
}

/**
 * 328: which of `shas` are commits the repo reaches from a local branch, a tag or HEAD (absent or dangling → no).
 * 534 r2: one cat-file and one rev-list for the whole set: this ran up to three processes per commit.
 */
async function heldCommits(repo: string, shas: readonly string[], timeoutMs: number): Promise<{ ok: true; held: Set<string> } | { ok: false; why: string }> {
  const kinds = await run('git', ['-C', repo, 'cat-file', '--batch-check'], { input: shas.join('\n') + '\n', timeoutMs })
  if (kinds.code !== 0 || kinds.timedOut) return { ok: false, why: failed(`checking commits in ${repo}`, kinds) }
  const held = new Set(kinds.stdout.split('\n').flatMap((l) => { const [sha, kind] = l.split(' '); return kind === 'commit' ? [sha] : [] }))
  if (!held.size) return { ok: true, held }
  // An unborn HEAD reaches nothing, and naming it would fail the walk.
  const born = await run('git', ['-C', repo, 'rev-parse', '-q', '--verify', 'HEAD^{commit}'], { timeoutMs })
  if (born.timedOut || (born.code !== 0 && born.code !== 1)) return { ok: false, why: failed(`reading ${repo}'s HEAD`, born) }
  // --stdin comes first: it is what the --not after it does not apply to.
  const walk = await run('git', ['-C', repo, 'rev-list', '--stdin', '--not', '--branches', '--tags', ...(born.code === 0 ? ['HEAD'] : [])], { input: [...held].join('\n') + '\n', timeoutMs, onLine: (sha) => { held.delete(sha) } })
  if (walk.code !== 0 || walk.timedOut) return { ok: false, why: failed(`checking commits against ${repo}'s refs`, walk) }
  return { ok: true, held }
}

/**
 * 534 r2: the shared repo of a linked worktree, or null when the repository's objects die with the copy. Removing a linked
 * worktree's folder deletes no object from its shared repo, so only then may the rescue stay small. A `.git` FILE alone does not
 * say so: a submodule has one too, and its store (like a worktree's whose main repo sits inside the copy) goes with the rm.
 */
async function sharedRepoOf(root: string, copy: string, timeoutMs: number): Promise<{ ok: true; shared: string | null } | { ok: false; why: string }> {
  const dirs = await run('git', ['-C', root, 'rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'], { timeoutMs })
  if (dirs.code !== 0 || dirs.timedOut) return { ok: false, why: failed(`locating the repository of ${root}`, dirs) }
  const [gitDir, common] = dirs.stdout.split('\n')
  if (!gitDir || !common) return { ok: false, why: `locating the repository of ${root}: unexpected output` }
  if (gitDir === common) return { ok: true, shared: null }
  const [realCommon, realCopy] = await Promise.all([realpath(common), realpath(copy)])
  return { ok: true, shared: realCommon === realCopy || realCommon.startsWith(realCopy + '/') ? null : realCommon }
}

/**
 * 311-r2 (PM ruling): every git repository inside the copy (a `.git` directory or worktree pointer; not under node_modules) whose refs — or
 * detached HEAD — point at commits no project repo has gets `git bundle create` of exactly those refs into `outDir`
 * (`<repo path with / → __>.bundle`, `_root.bundle` for the copy itself). Reflog-only tips are pinned in a temporary bare repo and bundled too.
 * 328 (audit 325 P1 5): `a/b` and `a__b` (or `a/B`, on a case-insensitive disk) flatten to one name; a taken name gets
 * `-2`, `-3`, … and the manifest maps every bundle to its repo.
 * 534 r2: a linked worktree rescues only its own: HEAD, its HEAD reflog, per-worktree refs, index and changes, measured against the
 * shared repo too. Its repo-wide refs and dangling commits stay in that repo; the reflog goes when the removed worktree is pruned.
 * The repo-wide `fsck` is for a store the rm destroys. On a shared repo it reached thousands of foreign commits, ~250 ms each.
 */
async function bundleUnheldRefs(copy: string, repos: readonly string[], outDir: string, timeoutMs: number): Promise<{ ok: true; files: ArchiveManifest['bundles']; patches: NonNullable<ArchiveManifest['patches']> } | { ok: false; why: string }> {
  const found = await run('find', ['.', '-name', 'node_modules', '-prune', '-o', '-name', '.git', '(', '-type', 'd', '-o', '-type', 'f', ')', '-print0', '-prune'], { cwd: copy, timeoutMs })
  if (found.code !== 0 || found.timedOut) return { ok: false, why: failed('finding repositories (find)', found) }
  const files: ArchiveManifest['bundles'] = []
  const patches: NonNullable<ArchiveManifest['patches']> = []
  const taken = new Set<string>()
  for (const gitDir of found.stdout.split('\0').filter(Boolean)) {
    const rel = gitDir.replace(/^\.\/?/, '').replace(/\/?\.git$/, '')
    const root = join(copy, rel)
    await mkdir(outDir, { recursive: true })
    for (const cached of [false, true]) {
      const diff = await run('git', ['-C', root, 'diff', '--binary', '--no-ext-diff', '--no-textconv', ...(cached ? ['--cached'] : [])], { timeoutMs })
      if (diff.code !== 0 || diff.timedOut) return { ok: false, why: failed('saving uncommitted patch', diff) }
      if (diff.stdout) {
        const file = `changes-${patches.length}-${cached ? 'staged' : 'unstaged'}.patch`
        await writeFile(join(outDir, file), diff.stdout, { flag: 'wx', mode: 0o600 })
        patches.push({ file, repo: rel || '.' })
      }
    }
    const store = await sharedRepoOf(root, copy, timeoutMs)
    if (!store.ok) return { ok: false, why: store.why }
    const { shared } = store
    const refs = await run('git', ['-C', root, 'for-each-ref', '--format=%(objectname) %(refname)', ...(shared ? ['refs/worktree', 'refs/bisect', 'refs/rewritten'] : [])], { timeoutMs })
    if (refs.code !== 0 || refs.timedOut) return { ok: false, why: failed(`reading refs of ${rel || '.'}`, refs) }
    const tips = refs.stdout.split('\n').filter(Boolean).map((l) => { const [sha, ref] = l.split(' '); return { sha, ref } })
    const head = await run('git', ['-C', root, 'symbolic-ref', '-q', 'HEAD'], { timeoutMs })
    if (head.code !== 0 || shared) {
      const sha = await run('git', ['-C', root, 'rev-parse', '-q', '--verify', 'HEAD^{commit}'], { timeoutMs })
      if (sha.code === 0 && sha.stdout.trim()) tips.push({ sha: sha.stdout.trim(), ref: head.code === 0 ? head.stdout.trim() : 'HEAD' })
    }
    // --no-reflogs deliberately includes reflog-only commits in the unreachable set.
    // Reachable reflog entries are already covered by branch/tag tips; do not inspect them one by one.
    const seen = new Set(tips.map(t => t.sha))
    if (shared) {
      // No HEAD commit, no reflog to read (`git log` refuses an unborn branch).
      const reflog = tips.some((t) => t.ref === 'HEAD' || t.ref.startsWith('refs/heads/')) ? await run('git', ['-C', root, 'log', '-g', '--format=%H', 'HEAD'], { timeoutMs }) : null
      if (reflog && (reflog.code !== 0 || reflog.timedOut)) return { ok: false, why: failed(`reading the HEAD reflog of ${rel || '.'}`, reflog) }
      for (const sha of reflog?.stdout.split('\n') ?? []) {
        if (sha && !seen.has(sha)) { seen.add(sha); tips.push({ sha, ref: `refs/hw-rescue/reflog/${sha}` }) }
      }
    } else {
      const unreachable = await run('git', ['-C', root, 'fsck', '--unreachable', '--no-reflogs', '--no-progress'], { timeoutMs })
      if (unreachable.code !== 0 || unreachable.timedOut) return { ok: false, why: failed(`checking unreachable commits of ${rel || '.'}`, unreachable) }
      for (const line of unreachable.stdout.split('\n')) {
        const sha = /^(?:unreachable|dangling) commit ([0-9a-f]{40,64})$/.exec(line)?.[1]
        if (sha && !seen.has(sha)) { seen.add(sha); tips.push({ sha, ref: `refs/hw-rescue/unreachable/${sha}` }) }
      }
    }
    if (!tips.length) continue
    // 328: held = an ancestor of a project repo's branch, tag or HEAD. A commit it has only as a dangling object (a deleted
    // branch) is gone after its gc, so that ref is bundled.
    const held = new Set<string>()
    for (const repo of shared ? [shared, ...repos] : repos) {
      const open = [...new Set(tips.map((t) => t.sha))].filter((sha) => !held.has(sha))
      if (!open.length) break
      const r = await heldCommits(repo, open, timeoutMs)
      if (!r.ok) return { ok: false, why: r.why }
      for (const sha of r.held) held.add(sha)
    }
    const unheld = tips.filter((t) => !held.has(t.sha))
    if (!unheld.length) continue
    await mkdir(outDir, { recursive: true })
    const stem = rel ? rel.replace(/\//g, '__') : '_root'
    let file = `${stem}.bundle`
    // v268: the disk decides (APFS also folds ς/σ, ß/ss and NFC/NFD, which toLowerCase does not).
    for (let n = 2; taken.has(file.toLowerCase()) || (await lstat(join(outDir, file)).then(() => true, () => false)); n++) file = `${stem}-${n}.bundle`
    taken.add(file.toLowerCase())
    // Synthetic refs live only in our temporary bare repository. Never write rescue refs into a user's source repo.
    const staging = await mkdtemp(join(outDir, '.bundle-source-'))
    const cloned = await run('git', ['clone', '--bare', '--shared', '-q', root, staging], { timeoutMs })
    if (cloned.code !== 0 || cloned.timedOut) return { ok: false, why: failed('preparing rescue bundle', cloned) }
    const rescueRefs = unheld.map((tip, i) => (tip.ref.startsWith('refs/hw-rescue/') || tip.ref === 'HEAD' ? `refs/hw-rescue/tips/${i}` : tip.ref))
    // 534 r2: one process however many tips, and through stdin so their count never meets ARG_MAX.
    const pinned = await run('git', ['-C', staging, 'update-ref', '--stdin'], { input: unheld.map((tip, i) => `update ${rescueRefs[i]} ${tip.sha}\n`).join(''), timeoutMs })
    if (pinned.code !== 0 || pinned.timedOut) return { ok: false, why: failed('pinning rescue tips', pinned) }
    const b = await run('git', ['-C', staging, 'bundle', 'create', '-q', join(outDir, file), '--stdin'], { input: rescueRefs.join('\n') + '\n', timeoutMs })
    if (b.code !== 0 || b.timedOut) return { ok: false, why: failed(`bundling ${rel || '.'} (git bundle)`, b) }
    files.push({ file, repo: rel || '.' })
  }
  return { ok: true, files, patches }
}
