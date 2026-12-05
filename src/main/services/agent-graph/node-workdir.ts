import { gitExe } from '../win-tool-paths'
import { execFile } from 'child_process'
import { existsSync, mkdirSync, readdirSync, rmdirSync } from 'fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'path'

/**
 * 315: where a graph node works. OPT-IN per node (key `workdir`); unset, a node works in the project folder, scheduled
 * or not (r2: a worktree default broke every scheduled graph the founder runs — gitignored state such as
 * `.agent-state/`, `tmp/` and `.env` is absent from a fresh checkout, and outputs written there never reach the project).
 *   - `read-only` (recommended for a node that only reads: a brief, a report, a watch): an empty folder of its own; the
 *     brief names the project folder to read. Nothing it writes there is project dirt, and no checkout is made.
 *   - `worktree`: ONE detached git worktree per run, at HEAD, shared by the run's nodes that ask for it (a verifier must
 *     see its producer's edits). A node `cwd` resolves INSIDE it. Gitignored state is not there.
 * Both live under `<userData>/graph-workdirs/<runId>/`, never inside the project.
 */
export type NodeWorkdir = 'worktree' | 'read-only'
export const NODE_WORKDIRS: readonly NodeWorkdir[] = ['worktree', 'read-only']

export function nodeWorkdirMode(node: { workdir?: NodeWorkdir }): NodeWorkdir | 'shared' {
  return node.workdir ?? 'shared'
}

export const runWorkdirRoot = (base: string, runId: string): string => join(base, 'graph-workdirs', runId)
export const runWorktreePath = (base: string, runId: string): string => join(runWorkdirRoot(base, runId), 'tree')
export const readOnlyDirPath = (base: string, runId: string, nodeId: string): string => join(runWorkdirRoot(base, runId), `read-only-${nodeId.replace(/[^A-Za-z0-9_.-]/g, '_')}`)

/** A node `cwd` inside the run's own folder: relative paths, and absolute ones inside the project, are re-rooted. */
export function cwdWithin(root: string, base: string, nodeCwd: string | undefined): string {
  if (!nodeCwd) return base
  const abs = isAbsolute(nodeCwd) ? nodeCwd : resolve(root, nodeCwd)
  const rel = relative(root, abs)
  if (rel === '') return base
  if (rel.startsWith('..') || isAbsolute(rel)) return abs // outside the project: the graph author's own choice
  return join(base, rel)
}

export interface GitRunner { (cwd: string, args: string[], timeoutMs?: number): Promise<{ ok: boolean; out: string; err: string }> }
export const git: GitRunner = (cwd, args, timeoutMs = 120_000) => new Promise(res => {
  execFile(gitExe(), args, { cwd, timeout: timeoutMs, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }, (e, out, err) => res({ ok: !e, out: String(out ?? ''), err: String(err ?? e ?? '') }))
})

/** The run's worktree, created at the project's HEAD on first use. Null when the project is not a git repository: there
 *  is no checkout whose dirt could be confused (own-edits reads a non-repo as clean), so the node works in the project.
 *  Throws when git refuses in a real repository: a scheduled node never falls back to the shared checkout. */
export async function ensureRunWorktree(root: string, base: string, runId: string, run: GitRunner = git): Promise<string | null> {
  const path = runWorktreePath(base, runId)
  if (existsSync(join(path, '.git'))) return path
  const top = await run(root, ['rev-parse', '--show-toplevel'], 10_000)
  if (!top.ok) return null
  mkdirSync(dirname(path), { recursive: true })
  const add = await run(root, ['worktree', 'add', '--detach', path, 'HEAD'])
  if (!add.ok) throw new Error(`could not create the run's worktree at ${path}: ${add.err.trim().slice(0, 300)}`)
  return path
}

export function ensureReadOnlyDir(base: string, runId: string, nodeId: string): string {
  const path = readOnlyDirPath(base, runId, nodeId)
  mkdirSync(path, { recursive: true })
  return path
}

/** The line a read-only node's brief starts with. */
export const readOnlyBriefLine = (root: string, cwd: string): string =>
  `Read-only node: the project is ${root}; read it there and do not edit it. Your own folder is ${cwd}; anything you write goes there.`

/**
 * Removes the workdirs of runs that are over, only when nothing could lose by it: the run is not live, no pane (live
 * or archived — an archived pane resumes in its cwd) works inside, a worktree has no uncommitted change (git itself
 * refuses a dirty one: no --force) and no commit that no branch or tag holds (r2 F2: git removes a detached tree
 * whatever its commits, which would leave them to gc), and a read-only folder is empty. Everything else stays and is
 * reported.
 */
export async function pruneRunWorkdirs(deps: {
  base: string
  runLive: (runId: string) => boolean
  paneCwds: () => string[]
  run?: GitRunner
}): Promise<Array<{ runId: string; removed: string[]; kept: string[] }>> {
  const run = deps.run ?? git
  const dir = join(deps.base, 'graph-workdirs')
  if (!existsSync(dir)) return []
  const cwds = deps.paneCwds()
  const used = (p: string) => cwds.some(c => c === p || c.startsWith(p + sep))
  const out: Array<{ runId: string; removed: string[]; kept: string[] }> = []
  for (const runId of readdirSync(dir)) {
    if (!/^r_[a-z0-9_]+$/.test(runId) || deps.runLive(runId)) continue
    const runDir = join(dir, runId)
    const report = { runId, removed: [] as string[], kept: [] as string[] }
    for (const name of readdirSync(runDir)) {
      const p = join(runDir, name)
      if (used(p)) { report.kept.push(`${name}: a pane works in it`); continue }
      if (name === 'tree') {
        const common = await run(p, ['rev-parse', '--path-format=absolute', '--git-common-dir'], 10_000)
        if (!common.ok) { report.kept.push('tree: not readable as a worktree'); continue }
        const unheld = await run(p, ['rev-list', '--count', 'HEAD', '--not', '--branches', '--tags', '--remotes'], 10_000)
        const n = unheld.ok ? Number(unheld.out.trim()) : NaN
        if (!(n === 0)) { report.kept.push(unheld.ok && n > 0 ? `tree: ${n} commit${n === 1 ? '' : 's'} on no branch or tag` : 'tree: could not tell whether its commits are held'); continue }
        const rm = await run(dirname(common.out.trim()), ['worktree', 'remove', p])
        if (rm.ok) report.removed.push('tree'); else report.kept.push(`tree: ${rm.err.trim().slice(0, 200) || 'git refused'}`)
        continue
      }
      try { rmdirSync(p); report.removed.push(name) } catch { report.kept.push(`${name}: not empty`) }
    }
    try { rmdirSync(runDir) } catch { /* something stays */ }
    out.push(report)
  }
  return out
}
