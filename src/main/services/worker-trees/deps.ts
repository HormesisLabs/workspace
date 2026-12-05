import { copyArgs } from '../work-volume/copy'
import { execFile } from 'child_process'
import { createHash } from 'crypto'
import { existsSync, lstatSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync } from 'fs'
import { basename, isAbsolute, join, normalize, sep } from 'path'
import type { GitRun } from './host'
import { patchClonedDeps, type PatchDepsFn } from './patch-deps'
import type { TreeDepsRecord } from '../../../shared/pane-isolation'

/**
 * 435 S2: what a fresh worktree lacks, and what Workspace puts in it (PLAN.md §1 "Dependencies").
 *
 * A worktree has every tracked file and none of the ignored ones. S0 / graph workdir r2: a tree that builds but runs
 * wrong without `.env` is the common failure. r3 (the agent's ruling after Quill Z.'s two rounds on the copy list: simplify
 * rather than harden): a tree gets exactly two things, and nothing is ever copied from a path a project names:
 *   1. CLONE `node_modules` from the main checkout's FIXED path (`<main>/node_modules`, a real folder, never a link),
 *      with `cp -c` (APFS clone), only when the lockfile is byte-equal in main and tree and the disk is not at pause.
 *      Each tree gets its OWN clone, so an install in a tree never writes into main (no shared store, no symlink).
 *      Never a Python venv: its scripts and shebangs hold main's absolute path.
 *      506: in the Hormesis Workspace repository the clone's node-pty is patched before it is placed (patch-deps.ts).
 *   2. NAME the rest: the first brief says "this tree lacks: .env, …" (ignored files main has and the tree does not),
 *      and the project's `setup` command as the worker's first step. Workspace does not run it: a spawn never blocks for
 *      minutes on an install, and the human sees it run.
 * `.hormesis/worktree.json` carries `setup` only. A `copy` list there is reported, never acted on (the r1/r2 copy list
 * is gone: symlink races, aliases and dangling links made it unsafe to copy a path a project names).
 */

export interface WorktreeConfig {
  setup: string | null
}

export const WORKTREE_CONFIG = '.hormesis/worktree.json'
const MAX_SETUP = 300

/** A relative path inside the checkout, or null: absolute, `..`, `.git` or empty paths are refused. */
export function safeRelPath(p: unknown): string | null {
  if (typeof p !== 'string') return null
  const t = p.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  if (!t || isAbsolute(t) || /^[A-Za-z]:/.test(t)) return null
  // r6 (Windows guard): the parts come from the OS split (`normalize` turns either separator into `sep`).
  const parts = normalize(t).split(sep)
  const n = parts.join('/')
  if (n === '.' || n.startsWith('../') || n === '..' || parts.some((s) => s === '..' || s === '.git')) return null
  return n
}

/** The project's worktree config, or the defaults (no setup). Junk is dropped with a problem each, never thrown. */
export function parseWorktreeConfig(text: string | null): { config: WorktreeConfig; problems: string[] } {
  const config: WorktreeConfig = { setup: null }
  const problems: string[] = []
  if (text == null) return { config, problems }
  let raw: unknown
  try { raw = JSON.parse(text) } catch { return { config, problems: [`${WORKTREE_CONFIG} is not valid JSON`] } }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { config, problems: [`${WORKTREE_CONFIG} is not an object`] }
  const o = raw as { copy?: unknown; setup?: unknown }
  if (o.copy !== undefined) problems.push('copy is not supported (copying a path a project names is unsafe): no file is copied into a tree; the brief names what it lacks')
  if (o.setup !== undefined) {
    if (typeof o.setup === 'string' && o.setup.trim() && o.setup.length <= MAX_SETUP && !/[\r\n]/.test(o.setup)) config.setup = o.setup.trim()
    else problems.push(`setup must be one command line of at most ${MAX_SETUP} characters`)
  }
  return { config, problems }
}

/** Build outputs and caches that a fresh tree rebuilds itself: never named as lacking. */
const NOT_WORTH_NAMING = /^(dist|out|build|coverage|\.next|\.nuxt|\.vite|\.turbo|\.cache|\.parcel-cache|tmp|temp|logs?|\.DS_Store|.*\.log|__pycache__|\.pytest_cache|\.mypy_cache|target)\/?$/

/** The "lacks" names: ignored entries main has, minus build output and what was cloned. At most 6 + count. */
export function lacksList(ignored: string[], handled: string[]): { names: string[]; more: number } {
  const done = new Set(handled.map((h) => h.replace(/\/+$/, '')))
  const names = [...new Set(ignored.map((i) => i.replace(/\/+$/, '')))]
    .filter((i) => i && !done.has(i) && ![...done].some((d) => i.startsWith(d + '/')) && !NOT_WORTH_NAMING.test(basename(i) || i))
    .sort()
  return { names: names.slice(0, 6), more: Math.max(0, names.length - 6) }
}

/** cloned: dependency folders cloned in (only `node_modules`); copied: always empty since r3; lacks: ignored entries
 *  main has and the tree does not (named, not copied); setup: the project's command for the worker to run first; notes:
 *  why something was not done, in words. */
export type TreeDeps = TreeDepsRecord

/** Lockfiles whose byte-equality lets `node_modules` be cloned. */
const NODE_LOCKS = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock']

/** A regular file's hash, or null (missing, a folder, unreadable). r2 (Quill Z., F3): two nulls are never equal. */
const sha = (p: string): string | null => {
  try { return statSync(p).isFile() ? createHash('sha256').update(readFileSync(p)).digest('hex') : null } catch { return null }
}
export function sameLockfile(a: string, b: string): boolean {
  const x = sha(a)
  return x !== null && x === sha(b)
}

export type CloneFn = (from: string, to: string) => Promise<{ ok: boolean; err: string }>
export const cpClone: CloneFn = (from, to) => new Promise((resolve) => {
  execFile('cp', copyArgs(from, to), { timeout: 10 * 60_000, maxBuffer: 4 * 1024 * 1024 }, (e, _o, err) => resolve({ ok: !e, err: String(err || e?.message || '') }))
})

/** A real folder (never a link) at p, with its identity; or null. */
function realDir(p: string): { dev: number; ino: number } | null {
  try { const s = lstatSync(p); return s.isDirectory() ? { dev: s.dev, ino: s.ino } : null } catch { return null }
}
/** True unless lstat fails with ENOENT: anything there (a link, a dangling link, a file) counts, and so does doubt. */
function lexists(p: string): boolean {
  try { lstatSync(p); return true } catch (e) { return (e as NodeJS.ErrnoException)?.code !== 'ENOENT' }
}

/** r4: move the finished clone from its own temp folder to node_modules, then check that everything that allowed it
 *  still holds. Synchronous from the destination check to the last check, so nothing in this process runs between
 *  them. Returns null when node_modules is our clone, else the reason, with our clone moved back into the temp folder
 *  (which the caller removes); anything that is not ours is never touched. */
export function placeClone(c: { staged: string; dest: string; nm: string; src: { dev: number; ino: number }; mainLock: string; treeLock: string; lockSha: string }): string | null {
  const ours = realDir(c.staged)
  if (!ours) return 'the clone is not a real folder (the source changed while it was copied)'
  if (lexists(c.dest)) return 'node_modules appeared in the tree while it was copied'
  try { renameSync(c.staged, c.dest) } catch (e) { return `the clone could not be moved into place (${String((e as Error)?.message ?? e).slice(0, 100)})` }
  const now = realDir(c.dest)
  const why = !now || now.dev !== ours.dev || now.ino !== ours.ino ? 'node_modules is not the clone Workspace made'
    : (() => { const s = realDir(c.nm); return !s || s.dev !== c.src.dev || s.ino !== c.src.ino ? "the main checkout's node_modules changed while it was copied" : null })()
      ?? (sha(c.mainLock) !== c.lockSha || sha(c.treeLock) !== c.lockSha ? 'the lockfiles changed while it was copied' : null)
  if (why && now && now.dev === ours.dev && now.ino === ours.ino) {
    try { renameSync(c.dest, c.staged) } catch { return `${why}, and the clone could not be taken back out` }
  }
  return why
}

export interface PrepareInput {
  main: string
  tree: string
  git: GitRun
  /** The disk level on the tree's volume, read now (r2's `diskPressureAt`): a clone is never made at pause. */
  pressure: () => 'ok' | 'gc' | 'pause' | Promise<'ok' | 'gc' | 'pause'>
  clone?: CloneFn
  /** 506: run on the finished clone before it is placed (Hormesis Workspace's node-pty patch; a no-op elsewhere). */
  patch?: PatchDepsFn
}

/** Put node_modules into a new tree when it matches, and say what the tree lacks. Never throws: each failure is a note. */
export async function prepareTree(input: PrepareInput): Promise<TreeDeps> {
  const clone = input.clone ?? cpClone
  const out: TreeDeps = { cloned: [], copied: [], lacks: [], lacksMore: 0, setup: null, notes: [] }
  let cfgText: string | null = null
  try { cfgText = existsSync(join(input.main, WORKTREE_CONFIG)) ? readFileSync(join(input.main, WORKTREE_CONFIG), 'utf8') : null } catch { /* unreadable: defaults */ }
  const { config, problems } = parseWorktreeConfig(cfgText)
  for (const p of problems) out.notes.push(`(${WORKTREE_CONFIG}: ${p}.)`)
  out.setup = config.setup

  // 1. node_modules from the FIXED path only: a real folder (never a link), lockfile byte-equal, disk not at pause.
  //    r4 (Quill Z., S2 r3 P1: state changed during the awaited disk read): the disk is read FIRST, then every check
  //    runs with nothing awaited between them and the start of the copy. The copy goes into a fresh exclusive folder
  //    this call makes inside the tree, and is renamed to node_modules only if node_modules still does not exist; then
  //    it is checked again (see placeClone). The worker's PTY has not started yet.
  let level: 'ok' | 'gc' | 'pause' | null = null
  try { level = await input.pressure() } catch { /* unreadable: no clone */ }
  const nm = join(input.main, 'node_modules')
  const dest = join(input.tree, 'node_modules')
  const src = realDir(nm)
  if (src && !lexists(dest)) {
    const lock = NODE_LOCKS.find((l) => existsSync(join(input.main, l)))
    const lockSha = lock ? sha(join(input.main, lock)) : null
    if (!lock) out.notes.push('node_modules was not cloned: the project has no lockfile to compare.')
    else if (lockSha === null || lockSha !== sha(join(input.tree, lock))) out.notes.push(`node_modules was not cloned: ${lock} in your tree is not byte-equal to the main checkout's (or could not be read); install it yourself.`)
    else if (level !== 'ok' && level !== 'gc') out.notes.push(level === 'pause' ? 'node_modules was not cloned: the disk is nearly full; install it yourself.' : 'node_modules was not cloned: the disk level could not be read; install it yourself.')
    else {
      let temp: string | null = null
      try { temp = mkdtempSync(join(input.tree, '.hw-deps-')) } catch (e) { out.notes.push(`node_modules was not cloned (${String((e as Error)?.message ?? e).slice(0, 120)}); install it yourself.`) }
      if (temp) {
        // r5 (Quill Z., S2 r4 P1): the temp folder is ours by its identity at mkdtemp, not by its name. After the
        // awaited copy it is used, and removed, only while that same folder (dev + inode, a real folder) is still there.
        const tempId = realDir(temp)
        const ownTemp = (): boolean => { const now = realDir(temp!); return !!tempId && !!now && now.dev === tempId.dev && now.ino === tempId.ino }
        const staged = join(temp, 'node_modules')
        const r = tempId ? await clone(nm, staged) : { ok: false, err: 'its temporary folder could not be read' }
        // 506: patched while still private. A failed patch keeps the clone (a tree without node_modules is worse than
        // one whose node-pty leaks), and the brief says so.
        let unpatched: string | null = null
        if (r.ok && ownTemp()) {
          try { await (input.patch ?? patchClonedDeps)(input.tree, staged) } catch (e) { unpatched = String((e as Error)?.message ?? e).slice(0, 300) }
        }
        const replaced = !ownTemp()
        if (replaced) out.notes.push(`shared deps: ${basename(temp)} in the tree is no longer the folder Workspace made, so it was left as it is; node_modules was not cloned, install it yourself.`)
        else if (!r.ok) out.notes.push(`node_modules was not cloned (${r.err.trim().slice(0, 120) || 'cp refused'}); install it yourself.`)
        else {
          const why = placeClone({ staged, dest, nm, src, mainLock: join(input.main, lock), treeLock: join(input.tree, lock), lockSha })
          if (why) out.notes.push(`shared deps: ${why}; node_modules was not cloned, install it yourself.`)
          else {
            out.cloned.push('node_modules')
            if (unpatched) out.notes.push(`node_modules was cloned, but ${unpatched}; run \`npm run patch:pty\` before PTY tests.`)
          }
        }
        // Synchronous from the identity check to the removal: nothing in this process runs between them.
        if (!replaced) {
          if (ownTemp()) { try { rmSync(temp, { recursive: true, force: true }) } catch { /* left: the sweep keeps an untracked tree */ } }
          else out.notes.push(`shared deps: ${basename(temp)} in the tree is no longer the folder Workspace made, so it was left as it is.`)
        }
      }
    }
  }

  // 2. Name what is still missing: ignored entries of main (folders collapsed), two levels deep at most.
  const ign = await input.git(input.main, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '--no-empty-directory'], 20_000)
  if (ign.ok) {
    const shallow = ign.out.split('\n').map((s) => s.trim()).filter(Boolean).filter((s) => normalize(s.replace(/\/+$/, '')).split(sep).length <= 2)
    const present = shallow.filter((s) => !existsSync(join(input.tree, s)))
    const l = lacksList(present, out.cloned)
    out.lacks = l.names
    out.lacksMore = l.more
  }
  return out
}
