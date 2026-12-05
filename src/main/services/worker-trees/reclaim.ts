import { randomBytes } from 'crypto'
import { existsSync, lstatSync, realpathSync, renameSync } from 'fs'
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'fs/promises'
import { basename, dirname, join, resolve } from 'path'
import type { ReclaimPreview, ReclaimResult } from '../../../shared/worker-tree-reclaim'
import { cwdUses, gitFilesOf, listTreeRecords, MIN_AGE_MS, sameGeneration, treeGeneration, type TreeRecord } from './sweep'
import { clearReclaimedMarker, writeReclaimedMarker } from './reclaimed'
import { holdTreeRemoval } from './lock'
import { command, durable, git, inventory, sha256 } from './reclaim-files'

/** 717 `released`: the proof is the installed build's commit, so a dropped lane needs no bundle for it. */
export interface ReclaimLane { id: string; owner: string; state: string; proof: string; bundle?: string; released?: boolean }
export interface ReclaimPorts {
  base: string
  roots?: string[]
  now: () => number
  paneCwds: () => string[] | null
  /** Read-only, unique mapping. Unknown or ambiguous mappings return null. */
  lane: (record: TreeRecord) => ReclaimLane | null
  openFiles: (path: string) => Promise<boolean>
  freeBytes: (path: string) => Promise<number>
}
interface Snapshot {
  record: TreeRecord; lane: ReclaimLane; admin: string; common: string; head: string; dirty: boolean
  treeFiles: Awaited<ReturnType<typeof inventory>>; adminFiles: Awaited<ReturnType<typeof inventory>>
  refs: string; generation: string; gitFiles: string
}
interface Rescue {
  version: 1; tree: string; admin: string; head: string; branch: string; lane: ReclaimLane
  worktreeRefs: string
  treeDigest: string; adminDigest: string
  files: Record<string, string>
}
const protectedName = /(?:founder|integrator|release|freeze|wt-(?:rc|main|rel))/i
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** Explicit one-tree transactions only. No scheduler, branch deletion, lane mutation or repository-wide prune. */
export class Reclaimer {
  private grants = new Map<string, { expires: number; snapshot: Snapshot }>()
  private running = false
  private listing: Promise<ReclaimPreview[]> | null = null
  constructor(private readonly p: ReclaimPorts) {}

  /** Candidate discovery only: no Git commands, lsof, content inventory or removal grants.
   * Concurrent callers share this scan; yield between records so a large fleet does not monopolize main. */
  list(): Promise<ReclaimPreview[]> {
    if (this.listing) return this.listing
    this.listing = Promise.resolve().then(async () => {
      const rows: ReclaimPreview[] = []
      for (const rec of listTreeRecords(this.p.base, this.p.roots).records) {
        await new Promise<void>(resolve => setImmediate(resolve))
        // 717: a record whose folder is gone holds no disk: nothing to offer or refuse.
        if (!existsSync(rec.tree)) continue
        try {
          if (!rec.gen || rec.gen.logIno === null) throw new Error('no sealed generation record: tree kept')
          if (protectedName.test(basename(rec.tree)) || rec.tree === rec.main || this.p.now() - rec.createdAt < MIN_AGE_MS) throw new Error('protected or newly created tree: kept')
          const lane = this.p.lane(rec)
          if (!lane || !['shipped', 'dropped'].includes(lane.state) || !lane.proof) throw new Error('missing proof or open lane: tree kept')
          this.ready(rec, lane)
          rows.push({ tree: rec.tree, eligible: true, token: null,
            reason: 'Full rescue and restore verification required before removal; branch kept.',
            lane: lane.id, project: basename(dirname(rec.tree)), owner: lane.owner })
        } catch (e) { rows.push({ tree: rec.tree, eligible: false, token: null, reason: String(e) }) }
      }
      return rows
    }).finally(() => { this.listing = null })
    return this.listing
  }

  private ready(rec: TreeRecord, lane: ReclaimLane): void {
    if (!same(this.p.lane(rec), lane)) throw new Error('lane changed or cannot be read: tree kept')
    const panes = this.p.paneCwds()
    if (!panes || panes.some(cwd => cwdUses(cwd, rec.tree))) throw new Error('live, archived or unreadable owner: tree kept')
    if (!sameGeneration(rec, treeGeneration(rec.tree, rec.branch))) throw new Error('tree generation changed: tree kept')
    if (realpathSync(rec.tree) !== rec.tree || !lstatSync(rec.tree).isDirectory()) throw new Error('symlink or changed tree: kept')
  }

  /** Is `path` the folder with that inode (not a link, not another folder made there)? */
  private original(path: string, ino: number): boolean {
    const s = lstatSync(path)
    return s.isDirectory() && s.ino === ino
  }

  private async snapshot(tree: string): Promise<Snapshot> {
    const rec = listTreeRecords(this.p.base, this.p.roots).records.find(r => r.tree === tree)
    if (!rec || !rec.gen || rec.gen.logIno === null) throw new Error('no sealed generation record: tree kept')
    if (protectedName.test(basename(tree)) || tree === rec.main || this.p.now() - rec.createdAt < MIN_AGE_MS) throw new Error('protected or newly created tree: kept')
    const lane = this.p.lane(rec)
    if (!lane || !['shipped', 'dropped'].includes(lane.state) || !lane.proof) throw new Error('missing proof or open lane: tree kept')
    this.ready(rec, lane)
    const gitFiles = gitFilesOf(tree)
    if (!gitFiles) throw new Error('Git state unreadable: tree kept')
    const admin = await git(tree, 'rev-parse', '--absolute-git-dir')
    const common = await git(tree, 'rev-parse', '--path-format=absolute', '--git-common-dir')
    const recordedCommon = await git(rec.main, 'rev-parse', '--path-format=absolute', '--git-common-dir')
    if (common !== recordedCommon || realpathSync(common) !== common || realpathSync(admin) !== admin || dirname(admin) !== join(common, 'worktrees') || lstatSync(admin).ino !== rec.gen.gitdirIno ||
      resolve((await readFile(join(admin, 'gitdir'), 'utf8')).trim()) !== join(tree, '.git')) throw new Error('Git administration identity mismatch: tree kept')
    if ((await git(tree, 'rev-parse', '--shared-index-path')).trim()) throw new Error('split index needs separate rescue: tree kept')
    const registered = await git(rec.main, 'worktree', 'list', '--porcelain', '-z')
    if (!registered.split('\0').includes(`worktree ${tree}`)) throw new Error('tree is not registered: kept')
    const head = await git(tree, 'rev-parse', 'HEAD')
    const rawHead = (await readFile(join(admin, 'HEAD'), 'utf8')).trim()
    if (rawHead.startsWith('ref: ') && rawHead !== `ref: refs/heads/${rec.branch}`) throw new Error('tree switched branches: kept')
    await git(tree, 'merge-base', '--is-ancestor', rec.baseSha, head)
    if (lane.state === 'dropped' && !lane.released) {
      if (!lane.bundle) throw new Error('dropped lane has no rescue bundle: tree kept')
      await git(tree, 'bundle', 'verify', lane.bundle)
      const heads = await git(tree, 'bundle', 'list-heads', lane.bundle)
      if (!heads.split('\n').some(line => line.startsWith(lane.proof + ' '))) throw new Error('lane bundle does not hold its proof: tree kept')
    }
    await git(tree, 'merge-base', '--is-ancestor', head, lane.proof).catch((e: unknown) => {
      throw new Error(`its HEAD is not in ${lane.released ? 'the installed build' : "the lane's proof"} (${e instanceof Error ? e.message.trim() : String(e)}): tree kept`)
    })
    const refs = await git(tree, 'for-each-ref', '--format=%(objectname) %(refname)', 'refs/worktree/', 'refs/bisect/', 'refs/rewritten/')
    const dirty = !!(await git(tree, 'status', '--porcelain', '--untracked-files=all'))
    if (await this.p.openFiles(tree) || await this.p.openFiles(admin)) throw new Error('open files: tree kept')
    const treeFiles = await inventory(tree), adminFiles = await inventory(admin)
    this.ready(rec, lane)
    if (gitFilesOf(tree) !== gitFiles) throw new Error('Git state changed during inspection: tree kept')
    return { record: rec, lane, admin, common, head, dirty, refs, treeFiles, adminFiles, gitFiles, generation: JSON.stringify(treeGeneration(tree, rec.branch)) }
  }

  async preview(tree: string): Promise<ReclaimPreview> {
    try {
      const snapshot = await this.snapshot(tree)
      for (const [key, grant] of this.grants) if (grant.expires < this.p.now()) this.grants.delete(key)
      const token = randomBytes(32).toString('hex')
      this.grants.set(token, { expires: this.p.now() + 120_000, snapshot })
      return { tree, eligible: true, reason: 'Full rescue and restore verification required before removal; branch kept.', token,
        lane: snapshot.lane.id, project: basename(dirname(tree)), owner: snapshot.lane.owner, head: snapshot.head, dirty: snapshot.dirty, bytes: snapshot.treeFiles.bytes }
    } catch (e) { return { tree, eligible: false, token: null, reason: String(e) } }
  }

  private async rescue(s: Snapshot): Promise<string> {
    const root = join(this.p.base, 'worker-tree-rescue')
    await mkdir(root, { recursive: true, mode: 0o700 })
    if (realpathSync(root) !== root) throw new Error('rescue root is a symlink: tree kept')
    const count = await git(s.record.tree, 'count-objects', '-v')
    const objectBytes = count.split('\n').filter(l => /^size(?:-pack)?:/.test(l)).reduce((n, l) => n + Number(l.split(':')[1]) * 1024, 0)
    // Reserve for compressed archive, full extraction and two independent Git stores. Never bet on compression.
    const needed = 3 * (s.treeFiles.bytes + s.adminFiles.bytes + objectBytes) + 1024 ** 3
    if (!(await this.p.freeBytes(root) > needed)) throw new Error('insufficient rescue space: tree kept')
    const dest = await mkdtemp(join(root, `${basename(s.record.tree)}-`))
    await chmod(dest, 0o700)
    const privateGit = join(dest, 'packing.git')
    await git(dest, 'init', '--template=', '--bare', privateGit)
    await writeFile(join(privateGit, 'objects', 'info', 'alternates'), join(s.common, 'objects') + '\n')
    // Private refs never alter the shared repository. A full bundle copies the alternates' objects, with no prerequisites.
    const tips = new Set([s.head])
    // Both sides of every local reflog entry, including the first old value and deleted per-worktree refs.
    const collectLogs = async (path: string): Promise<void> => {
      for (const entry of await readdir(path, { withFileTypes: true })) {
        const file = join(path, entry.name)
        if (entry.isDirectory()) await collectLogs(file)
        else if (entry.isFile()) for (const line of (await readFile(file, 'utf8')).split('\n')) {
          for (const tip of line.split(' ').slice(0, 2)) if (/^[a-f0-9]{40,64}$/.test(tip) && !/^0+$/.test(tip)) tips.add(tip)
        }
        else throw new Error('symlink in Git reflog: tree kept')
      }
    }
    if (existsSync(join(s.admin, 'logs'))) await collectLogs(join(s.admin, 'logs'))
    for (const line of s.refs.split('\n')) if (line) tips.add(line.split(' ')[0])
    let i = 0
    for (const tip of tips) await git(dest, '--git-dir', privateGit, 'update-ref', `refs/rescue/tip-${i++}`, tip)
    await copyFile(join(s.admin, 'index'), join(privateGit, 'index'))
    const indexTree = await git(dest, '--git-dir', privateGit, 'write-tree')
    const indexCommit = await git(dest, '--git-dir', privateGit, '-c', 'user.name=Workspace rescue', '-c', 'user.email=rescue@hormesis.invalid', 'commit-tree', indexTree, '-p', s.head, '-m', 'Rescued index')
    await git(dest, '--git-dir', privateGit, 'update-ref', 'refs/rescue/index', indexCommit)
    await git(dest, '--git-dir', privateGit, 'bundle', 'create', join(dest, 'history.bundle'), '--all')
    await command('tar', ['-czf', join(dest, 'tree.tgz'), '-C', s.record.tree, '.'], dest)
    await command('tar', ['-czf', join(dest, 'admin.tgz'), '-C', s.admin, '.'], dest)
    const files: Record<string, string> = {}
    for (const name of ['history.bundle', 'tree.tgz', 'admin.tgz']) { await chmod(join(dest, name), 0o600); files[name] = await sha256(join(dest, name)); await durable(join(dest, name)) }
    const manifest: Rescue = { version: 1, tree: s.record.tree, admin: s.admin, head: s.head, branch: s.record.branch, lane: s.lane, worktreeRefs: s.refs, treeDigest: s.treeFiles.digest, adminDigest: s.adminFiles.digest, files }
    await writeFile(join(dest, 'manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 })
    await writeFile(join(dest, 'manifest.sha256'), await sha256(join(dest, 'manifest.json')), { mode: 0o600 })
    await writeFile(join(dest, 'RESTORE.txt'), [
      'Recovery into a NEW directory only. Never overwrite an existing checkout.',
      '1. Verify SHA-256(manifest.json) equals manifest.sha256, then verify history.bundle, tree.tgz and admin.tgz against manifest.files.',
      '2. Extract tree.tgz and admin.tgz into separate new tree/admin directories: tar -xzpf ARCHIVE -C NEW_DIRECTORY.',
      '3. Move the extracted tree/.git pointer aside. Run git init in tree; git fetch /absolute/rescue/history.bundle +refs/rescue/*:refs/rescue/*.',
      '4. Run git update-ref --no-deref HEAD MANIFEST_HEAD in tree, using manifest.head. Copy admin/index into tree/.git/index.',
      '5. Run git fsck --full. Files and staged changes are restored. manifest.worktreeRefs and admin/HEAD retain the original ref names; refs/rescue holds historical tips.',
      'The application source also provides Reclaimer.restore(rescue, newDestination), which verifies extracted contents and restores original HEAD/ref names.',
      'After interruption, .reclaim-*/receipt.json names the original tree/admin and this rescue. Keep that receipt and remaining files until recovery is checked.',
      '',
    ].join('\n'), { mode: 0o600 })
    const restored = join(dest, 'verification')
    await this.restore(dest, restored)
    // Prove every tip survived and the copied index refers only to independently restored objects.
    for (const tip of tips) await git(restored, 'cat-file', '-e', tip)
    await git(restored, 'fsck', '--full')
    await rm(restored, { recursive: true })
    await rm(privateGit, { recursive: true })
    await durable(join(dest, 'manifest.json')); await durable(join(dest, 'manifest.sha256')); await durable(join(dest, 'RESTORE.txt')); await durable(dest); await durable(root)
    return dest
  }

  /** Restore into a NEW standalone checkout. Shared-repository objects and the original tree are not needed. */
  async restore(rescue: string, destination: string): Promise<void> {
    if (existsSync(destination)) throw new Error('restore destination already exists')
    if ((await readFile(join(rescue, 'manifest.sha256'), 'utf8')).trim() !== await sha256(join(rescue, 'manifest.json'))) throw new Error('corrupt rescue manifest')
    const m = JSON.parse(await readFile(join(rescue, 'manifest.json'), 'utf8')) as Rescue
    for (const name of ['history.bundle', 'tree.tgz', 'admin.tgz']) if (m.files[name] !== await sha256(join(rescue, name))) throw new Error('corrupt rescue archive')
    await mkdir(destination, { mode: 0o700 })
    await command('tar', ['-xzpf', join(rescue, 'tree.tgz'), '-C', destination], rescue)
    if ((await inventory(destination)).digest !== m.treeDigest) throw new Error('restored tree differs from original')
    const admin = await mkdtemp(join(rescue, 'admin-check-'))
    try {
      await command('tar', ['-xzpf', join(rescue, 'admin.tgz'), '-C', admin], rescue)
      if ((await inventory(admin)).digest !== m.adminDigest) throw new Error('restored administration differs from original')
      await rm(join(destination, '.git'))
      await git(destination, 'init', '--template=')
      await git(destination, 'fetch', join(rescue, 'history.bundle'), '+refs/rescue/*:refs/rescue/*')
      await git(destination, 'update-ref', '--no-deref', 'HEAD', m.head)
      const rawHead = (await readFile(join(admin, 'HEAD'), 'utf8')).trim()
      if (rawHead.startsWith('ref: refs/heads/')) {
        const ref = rawHead.slice(5)
        await git(destination, 'update-ref', ref, m.head)
        await git(destination, 'symbolic-ref', 'HEAD', ref)
      }
      for (const line of m.worktreeRefs.split('\n')) if (line) {
        const [oid, ref] = line.split(' ')
        await git(destination, 'update-ref', ref, oid)
      }
      await copyFile(join(admin, 'index'), join(destination, '.git', 'index'))
      await git(destination, 'fsck', '--full')
    } finally { await rm(admin, { recursive: true }) }
  }

  async execute(tree: string, token: string): Promise<ReclaimResult> {
    const grant = this.grants.get(token); this.grants.delete(token)
    const out: ReclaimResult = { tree, ok: false, reason: 'Preview missing, expired or already used; preview again.' }
    if (!grant || grant.expires < this.p.now() || grant.snapshot.record.tree !== tree || this.running) return out
    const release = holdTreeRemoval(tree, 'worker tree')
    if (!release) return { ...out, reason: 'tree already reserved: kept' }
    this.running = true
    let quarantine: string | undefined
    let moved = false, adminMoved = false, removalStarted = false
    const s = grant.snapshot
    try {
      out.beforeBytes = await this.p.freeBytes(tree)
      if (!same(await this.snapshot(tree), s)) throw new Error('tree changed since preview: kept')
      out.rescue = await this.rescue(s)
      if (!same(await this.snapshot(tree), s)) throw new Error('tree changed during rescue: kept')
      // Re-verify the durable receipt, even if a rescue was modified after its restore probe.
      if ((await readFile(join(out.rescue, 'manifest.sha256'), 'utf8')).trim() !== await sha256(join(out.rescue, 'manifest.json'))) throw new Error('corrupt rescue manifest: kept')
      const m = JSON.parse(await readFile(join(out.rescue, 'manifest.json'), 'utf8')) as Rescue
      if (m.treeDigest !== s.treeFiles.digest || m.adminDigest !== s.adminFiles.digest || m.head !== s.head) throw new Error('rescue receipt mismatch: kept')
      for (const name of ['history.bundle', 'tree.tgz', 'admin.tgz']) {
        if (m.files[name] !== await sha256(join(out.rescue, name))) throw new Error('corrupt rescue: kept')
      }
      quarantine = await mkdtemp(join(dirname(tree), '.reclaim-'))
      await writeFile(join(quarantine, 'receipt.json'), JSON.stringify({ tree, admin: s.admin, rescue: out.rescue }), { mode: 0o600 })
      await durable(join(quarantine, 'receipt.json')); await durable(quarantine)
      // 717: written before anything moves, so a pane never opens a removed folder without being told where it went.
      writeReclaimedMarker(this.p.base, tree, out.rescue, (await readFile(join(out.rescue, 'manifest.sha256'), 'utf8')).trim())
      // No await between these final main-state/identity reads and the two exact renames.
      this.ready(s.record, s.lane)
      if (gitFilesOf(tree) !== s.gitFiles) throw new Error('Git state changed before removal: tree kept')
      if (lstatSync(s.admin).ino !== s.record.gen!.gitdirIno || realpathSync(s.admin) !== s.admin) throw new Error('admin changed: kept')
      renameSync(tree, join(quarantine, 'tree')); moved = true
      renameSync(s.admin, join(quarantine, 'admin')); adminMoved = true
      // Late filesystem mutations or already-open descriptors are caught BEFORE any recursive removal.
      if (await this.p.openFiles(quarantine) ||
        (await inventory(join(quarantine, 'tree'))).digest !== s.treeFiles.digest ||
        (await inventory(join(quarantine, 'admin'))).digest !== s.adminFiles.digest) throw new Error('changed or open during removal: kept')
      if (!same(this.p.lane(s.record), s.lane)) throw new Error('lane changed before removal: kept')
      const cwds = this.p.paneCwds()
      if (!cwds || cwds.some(cwd => cwdUses(cwd, tree) || cwdUses(cwd, quarantine!))) throw new Error('owner returned before removal: kept')
      if (realpathSync(quarantine) !== quarantine ||
        lstatSync(join(quarantine, 'tree')).ino !== s.record.gen!.ino ||
        lstatSync(join(quarantine, 'admin')).ino !== s.record.gen!.gitdirIno ||
        !lstatSync(join(quarantine, 'tree')).isDirectory() || !lstatSync(join(quarantine, 'admin')).isDirectory()) throw new Error('quarantine identity changed: kept')
      removalStarted = true
      await rm(join(quarantine, 'tree'), { recursive: true })
      await rm(join(quarantine, 'admin'), { recursive: true })
      moved = false; adminMoved = false
      out.ok = true; out.reason = 'Removed exact tree and Git administration; verified rescue retained; branch kept.'
      // Keep the receipt even after success. It also makes interrupted quarantines discoverable.
    } catch (e) {
      out.reason = String(e)
      if (quarantine && removalStarted) out.reason += `; removal interrupted: recover from verified rescue ${out.rescue}; remaining files and receipt: ${quarantine}`
      if (quarantine && !removalStarted) {
        try {
          const away = moved || adminMoved
          if (adminMoved) {
            if (existsSync(s.admin)) throw new Error('admin destination occupied')
            renameSync(join(quarantine, 'admin'), s.admin)
          }
          if (moved) {
            if (existsSync(tree)) throw new Error('tree destination occupied')
            renameSync(join(quarantine, 'tree'), tree)
          }
          // 717: the marker goes LAST, and after a move only once both originals are provably back. Any failure or
          // interruption before here leaves it, so no pane starts where its work is not.
          if (away && !(this.original(tree, s.record.gen!.ino) && this.original(s.admin, s.record.gen!.gitdirIno))) throw new Error('originals not back')
          clearReclaimedMarker(tree)
        } catch { out.reason += `; interrupted tree retained at ${quarantine}; rescue: ${out.rescue ?? 'none'}` }
      }
    } finally {
      try { out.afterBytes = await this.p.freeBytes(dirname(tree)); if (out.beforeBytes !== undefined) out.deltaBytes = out.afterBytes - out.beforeBytes } catch { /* explicitly unavailable */ }
      release(); this.running = false
    }
    return out
  }
}
