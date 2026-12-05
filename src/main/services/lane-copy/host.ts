import { assertWorkDrive, captureWorkDrive, createdWorkDirectory, WorkDriveChanged } from '../work-volume/creation'
import { internalWorkFallback, workRootFor } from '../work-volume/host'
import { copyArgs } from '../work-volume/copy'
import { isSsdWorkPath, safeWorkPath } from '../work-volume/disk'
import { projectDirName } from '../worker-trees/plan'
import { diskPressureAt } from '../worker-trees/disk'
import { basename, dirname } from 'path'
import { execFile } from 'child_process'
import { createHash } from 'crypto'
import { existsSync, mkdirSync, lstatSync, realpathSync } from 'fs'
import { readdir, readFile, rename, rm, stat, symlink, lstat } from 'fs/promises'
import { join } from 'path'
import { getLogger } from '../logger'
import { patchClonedDeps, patchedStoreSha } from '../worker-trees/patch-deps'
import { scratchRegistry } from '../scratch-gc/host'
import { isInsideCandidate, planLaneCopy, storeLinkFor, storeRootFor, type LaneClass, type LaneCopyPlan } from './plan'

/**
 * Lane copies — the live side: hash the lockfile, materialise the toolchain
 * store once, clone `src` + configs with `cp -c`, link or clone
 * `node_modules`, and register the copy with its owner so the janitor can reap
 * it (BRIEF-janitor.md item 1).
 *
 * `cp -c` is an APFS clone: it shares blocks with the source, so a copy costs
 * metadata rather than the 780 MB `node_modules` weighs. That is also why the
 * sizes the janitor reports are estimates — `du` counts cloned blocks once per
 * clone (the agent, INBOX 10:36).
 */

const logger = getLogger('lane-copy')
const EXEC_TIMEOUT_MS = 10 * 60_000

export interface LaneCopyInput {
  projectId?: string | null
  base: string
  lane: string
  laneClass: LaneClass
  label?: string
  ownerSessionId: string | null
  ownerPaneId?: string | null
}

export interface LaneCopyResult {
  path: string
  lane: string
  laneClass: LaneClass
  base: string
  copied: string[]
  skipped: Array<{ name: string; why: string }>
  nodeModules: { mode: 'store' | 'clone'; path: string; sha?: string; materialised?: boolean }
  registered: boolean
  bytes: number
  notes: string[]
}

function run(cmd: string, args: string[], timeout = EXEC_TIMEOUT_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => (err ? reject(new Error(`${cmd} failed: ${String(stderr || err.message).trim().slice(0, 400)}`)) : resolve(String(stdout))))
  })
}

/** APFS clone on the same device; a real copy across devices. */
const clone = (from: string, to: string): Promise<string> => run('cp', copyArgs(from, to))

export async function lockfileSha(base: string): Promise<string | null> {
  try { return createHash('sha256').update(await readFile(join(base, 'package-lock.json'))).digest('hex') } catch { return null }
}

/**
 * The store for one lockfile, materialised at most once. Concurrent lanes race
 * here (two panes cutting a copy in the same second is normal), so the clone
 * lands in a private temp dir and is renamed into place: the loser's rename
 * fails, it throws away its copy and uses the winner's.
 *
 * 506: `patchFrom` (the base) patches node-pty in the private clone before it is published (patch-deps.ts; the key
 * from `patchedStoreSha` names the patch). A failed patch publishes nothing: every lane on this key would share it.
 */
export async function materialiseStore(sha: string, from: string, patchFrom?: string): Promise<{ link: string; materialised: boolean }> {
  const link = storeLinkFor(sha)
  if (existsSync(link)) return { link, materialised: false }
  mkdirSync(storeRootFor(sha), { recursive: true })
  const staging = `${link}.partial-${process.pid}-${Date.now()}`
  try {
    await clone(from, staging)
    if (patchFrom) await patchClonedDeps(patchFrom, staging)
    await rename(staging, link)
    logger.info(`toolchain store materialised: ${link} (from ${from})`)
    return { link, materialised: true }
  } catch (err) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined)
    if (existsSync(link)) return { link, materialised: false }
    throw err
  }
}

export async function laneCopy(input: LaneCopyInput): Promise<LaneCopyResult> {
  const volume = await workRootFor(input.projectId ?? null)
  try { return await createLaneCopy(input, volume) }
  catch (error) {
    if (!(error instanceof WorkDriveChanged)) throw error
    return createLaneCopy(input, internalWorkFallback(input.projectId ?? null, error.message))
  }
}

async function createLaneCopy(input: LaneCopyInput, volume: { root: string; warning?: string }): Promise<LaneCopyResult> {
  const base = input.base.replace(/\/+$/, '')
  const st = await stat(base).catch(() => null)
  if (!st?.isDirectory()) throw new Error(`base is not a directory: ${base}`)
  const entries = await readdir(base)
  const planned = planLaneCopy({ base, lane: input.lane, laneClass: input.laneClass, entries, lockfileSha: patchedStoreSha(base, await lockfileSha(base)), at: Date.now() })
  if (!planned.ok) throw new Error(planned.error)
  const plan: LaneCopyPlan = planned.plan
  const drive = captureWorkDrive(volume.root)
  if (isSsdWorkPath(volume.root)) {
    const destination = join(volume.root, projectDirName(input.projectId ?? null, base), 'scratch', basename(plan.target))
    if (!safeWorkPath(destination)) throw new WorkDriveChanged()
    plan.target = destination
    // A cross-device store symlink would leave the workload on the internal drive.
    plan.nodeModules = { mode: 'clone', from: join(base, 'node_modules') }
    plan.notes.push('SSD lane: private dependency copy on the selected drive; no cross-device APFS clone or source move')
  }
  if (volume.warning) plan.notes.push(volume.warning)
  const pressure = await diskPressureAt(plan.target)
  assertWorkDrive(drive, plan.target)
  if (pressure === 'pause') throw new Error('Work volume has less than 10 GB free or cannot be checked; no lane copy created')
  if (isSsdWorkPath(plan.target) && !safeWorkPath(plan.target)) throw new WorkDriveChanged()
  if (existsSync(plan.target)) throw new Error(`${plan.target} already exists — a lane copy is never written over (delete it, or wait a second for a new name)`)

  try {
    mkdirSync(dirname(plan.target), { recursive: true })
    assertWorkDrive(drive, dirname(plan.target))
    mkdirSync(plan.target) // exclusive: never adopt a directory created by someone else
  }
  catch (error) { assertWorkDrive(drive, plan.target); throw error }
  const made = createdWorkDirectory(drive, plan.target)
  let ok = false
  try {
    assertWorkDrive(drive, plan.target, made)
    for (const name of plan.copy) await clone(join(base, name), join(plan.target, name))
    const nm = join(plan.target, 'node_modules')
    let materialised = false
    if (plan.nodeModules.mode === 'store') {
      // Belt and braces: the planner refused a candidate target already; the link itself is refused again here.
      if (isInsideCandidate(plan.nodeModules.link)) throw new Error(`refusing to symlink into a release candidate: ${plan.nodeModules.link}`)
      const store = await materialiseStore(plan.nodeModules.sha, plan.nodeModules.materialiseFrom, base)
      materialised = store.materialised
      await symlink(store.link, nm)
    } else {
      // Resolve the command-line source link: cp -R otherwise preserves it on macOS.
      const source = realpathSync(plan.nodeModules.from)
      if (!lstatSync(source).isDirectory()) throw new Error('Dependency source is not a directory')
      await clone(source, nm)
      const dep = lstatSync(nm)
      if (!dep.isDirectory() || realpathSync(nm) !== nm || dep.dev !== made.dev)
        throw new Error('Dependency copy is not a private directory on the target drive')
      await patchClonedDeps(plan.target, nm) // 506: a build lane's own clone, patched like the store
    }
    const bytes = await du(plan.target)
    assertWorkDrive(drive, plan.target, made)
    const reg = scratchRegistry().register({
      path: plan.target, ownerSessionId: input.ownerSessionId, laneId: plan.lane, ownerPaneId: input.ownerPaneId ?? null,
      label: input.label ?? `${plan.lane} (${plan.laneClass} lane)`,
      laneClass: plan.laneClass, base, storeSha: plan.nodeModules.mode === 'store' ? plan.nodeModules.sha : undefined,
    })
    if (!reg.ok) logger.warn(`lane copy ${plan.target} could not be registered: ${reg.error}`)
    ok = true
    logger.info(`lane copy ${plan.target} (${plan.laneClass}) from ${base}: ${plan.copy.join(', ')}, node_modules ${plan.nodeModules.mode}`)
    return {
      path: plan.target, lane: plan.lane, laneClass: plan.laneClass, base,
      copied: plan.copy, skipped: plan.entries.filter((e) => !e.copied).map(({ name, why }) => ({ name, why })),
      nodeModules: { mode: plan.nodeModules.mode, path: plan.nodeModules.mode === 'store' ? plan.nodeModules.link : nm, ...(plan.nodeModules.mode === 'store' ? { sha: plan.nodeModules.sha, materialised } : {}) },
      registered: reg.ok, bytes, notes: plan.notes,
    }
  } catch (error) {
    assertWorkDrive(drive, plan.target, made)
    throw error
  } finally {
    // Internal failure cleanup keeps its existing identity guard; uncertain SSD work is retained.
    if (!ok) {
      const current = await lstat(plan.target).catch(() => null)
      // No recursive rollback on a changed drive: the path may name a replacement or contain new work.
      if (drive) logger.warn(`unpublished SSD partial kept for inspection: ${plan.target}`)
      else if (current?.isDirectory() && current.dev === made.dev && current.ino === made.ino)
        await rm(plan.target, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

/** Logical size (clones over-report — an estimate, and said to be one). */
async function du(path: string): Promise<number> {
  const out = await run('du', ['-sk', path], 60_000).catch(() => '')
  const m = /^(\d+)\s/.exec(out)
  return m ? Number(m[1]) * 1024 : 0
}
