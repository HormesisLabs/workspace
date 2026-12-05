import { existsSync, mkdirSync, realpathSync, renameSync, rmdirSync } from 'fs'
import { cp, lstat, mkdtemp, readFile, rm } from 'fs/promises'
import { dirname, join } from 'path'
import { command, inventory, sha256, git as run } from './reclaim-files'
import { clearReclaimedMarker, reclaimedMarkerFor, sealedMarker } from './reclaimed'
import { listTreeRecords, manifestDigest, sealTreeRecord, treeGeneration } from './sweep'
import { holdTreeRemoval } from './lock'
import type { GitRun } from './host'

export interface RestoreInput {
  base: string
  roots?: string[]
  git: GitRun
  tree: string
  freeBytes: (path: string) => Promise<number>
}

const inFlight = new Map<string, Promise<{ ok: boolean; reason: string }>>()

/** 717: put a reclaimed tree back as the linked worktree it was, from its verified rescue. One at a time per tree;
 *  anything in the way fails closed, with the rescue's path. Nothing existing is overwritten, the rescue is kept. */
export function restoreReclaimedTree(i: RestoreInput): Promise<{ ok: boolean; reason: string }> {
  let running = inFlight.get(i.tree)
  if (!running) {
    running = restore(i).finally(() => inFlight.delete(i.tree))
    inFlight.set(i.tree, running)
  }
  return running
}

async function restore(i: RestoreInput): Promise<{ ok: boolean; reason: string }> {
  const found = reclaimedMarkerFor(i.tree)
  if (!found) return existsSync(i.tree) ? { ok: true, reason: 'the tree is there' } : { ok: false, reason: `no reclaimed marker for ${i.tree}` }
  const where = found.rescue
  const release = holdTreeRemoval(i.tree, 'worker tree being restored')
  const temps: string[] = []
  try {
    if (!release) throw new Error('the tree is reserved by another operation')
    const marker = sealedMarker(i.base, i.tree)
    if (!marker) throw new Error('its reclaimed marker was not sealed by this Workspace')
    const rescue = marker.rescue
    if (await sha256(join(rescue, 'manifest.json')) !== marker.manifest) throw new Error('the rescue manifest is not the one written at reclaim')
    const m = JSON.parse(await readFile(join(rescue, 'manifest.json'), 'utf8')) as { tree: string; admin: string; head: string; branch: string; treeDigest: string; adminDigest: string; files: Record<string, string> }
    for (const name of ['history.bundle', 'tree.tgz', 'admin.tgz']) if (m.files[name] !== await sha256(join(rescue, name))) throw new Error(`corrupt rescue archive ${name}`)
    const rec = listTreeRecords(i.base, i.roots).records.find((r) => r.tree === i.tree)
    if (!rec || m.tree !== i.tree || m.branch !== rec.branch) throw new Error('the rescue does not match the tree record')
    // An empty folder someone made at the old path holds nothing (`rmdir` removes nothing else); anything more stays.
    if (existsSync(i.tree)) { try { rmdirSync(i.tree) } catch { throw new Error('the tree path is occupied') } }
    if (existsSync(m.admin)) throw new Error('the git folder is occupied')
    const common = await run(rec.main, 'rev-parse', '--path-format=absolute', '--git-common-dir')
    if (dirname(m.admin) !== join(common, 'worktrees')) throw new Error('the git folder is outside the repository')
    const listed = await run(rec.main, 'worktree', 'list', '--porcelain')
    if (listed.split('\n').includes(`branch refs/heads/${m.branch}`)) throw new Error(`${m.branch} is checked out in another worktree`)
    const archived = (await Promise.all(['tree.tgz', 'admin.tgz'].map((n) => lstat(join(rescue, n))))).reduce((n, s) => n + s.size, 0)
    if (!(await i.freeBytes(dirname(i.tree)) > archived * 6 + 1024 ** 3)) throw new Error('not enough free space')
    const staged = await mkdtemp(join(dirname(i.tree), '.restore-')); temps.push(staged)
    await command('tar', ['-xzpf', join(rescue, 'tree.tgz'), '-C', staged], rescue)
    if ((await inventory(staged)).digest !== m.treeDigest) throw new Error('the extracted tree differs from the original')
    const admin = await mkdtemp(join(rescue, 'admin-restore-')); temps.push(admin)
    await command('tar', ['-xzpf', join(rescue, 'admin.tgz'), '-C', admin], rescue)
    if ((await inventory(admin)).digest !== m.adminDigest) throw new Error('the extracted git folder differs from the original')
    // Objects pruned since the reclaim come back, pinned under refs of their own; no existing ref moves.
    await run(rec.main, 'fetch', '--no-tags', '--no-write-fetch-head', join(rescue, 'history.bundle'), `+refs/rescue/*:refs/hw-restored/${rec.branch.slice('hw/'.length)}/*`)
    const tip = await i.git(rec.main, ['rev-parse', '--verify', '--quiet', `refs/heads/${m.branch}`], 10_000)
    if (!tip.ok || !tip.out.trim()) await run(rec.main, 'update-ref', `refs/heads/${m.branch}`, m.head, '')
    mkdirSync(dirname(m.admin), { recursive: true })
    if (existsSync(i.tree) || existsSync(m.admin)) throw new Error('the tree or its git folder is occupied')
    await cp(admin, m.admin, { recursive: true, preserveTimestamps: true, errorOnExist: true, force: false })
    renameSync(staged, i.tree)
    temps.splice(temps.indexOf(staged), 1)
    if (realpathSync(i.tree) !== i.tree) throw new Error('the restored tree resolves elsewhere')
    const notes: string[] = []
    if (tip.ok && tip.out.trim() && tip.out.trim() !== m.head) notes.push(`${m.branch} moved after the reclaim, so git shows the difference`)
    // The extracted node_modules has new inodes and times: its manifest is taken again, over verified bytes.
    const ownedDigest: Record<string, string> = {}
    for (const o of rec.owned ?? []) { const d = await manifestDigest(join(i.tree, o)); if (d) ownedDigest[o] = d }
    const gen = treeGeneration(i.tree, rec.branch)
    if (!gen) throw new Error('the restored tree could not be identified')
    sealTreeRecord(i.base, { ...rec, gen, ...(rec.ownedDigest ? { ownedDigest } : {}) })
    clearReclaimedMarker(i.tree)
    return { ok: true, reason: ['restored from ' + rescue, ...notes].join('; ') }
  } catch (e) {
    return { ok: false, reason: `the worker tree could not be restored (${e instanceof Error ? e.message : String(e)}). Its rescue is at ${where} (see RESTORE.txt there).` }
  } finally {
    for (const t of temps) { try { await rm(t, { recursive: true, force: true }) } catch { /* our own temp folder */ } }
    release?.()
  }
}
