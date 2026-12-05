import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { installedCheck } from './ship-proof'
import { gitEnv } from '../worker-trees/git-env'
import { gitRun } from '../worker-trees/host'
import type { LaneRecord } from './schema'

const roots: string[] = []
afterEach(() => { for (const p of roots.splice(0)) rmSync(p, { recursive: true, force: true }) })

/** main stands still; the release line is its own branch, as the founder builds are. */
function repo() {
  const main = realpathSync(mkdtempSync(join(tmpdir(), 'hw-717-installed-'))); roots.push(main)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: main, env: gitEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git('init', '-b', 'main'); git('config', 'user.name', 'F'); git('config', 'user.email', 'f@example.invalid')
  const commit = (name: string) => { writeFileSync(join(main, name), name); git('add', name); git('commit', '-m', name); return git('rev-parse', 'HEAD') }
  commit('base'); git('checkout', '-b', 'hw/lane'); const delivered = commit('work')
  git('checkout', '-b', 'release-line-x'); const installed = commit('built'); git('checkout', 'main')
  const record = { id: 'l', createdAt: 0, target: null, base: main, artifacts: { sha: delivered, branch: { name: 'hw/lane', head: delivered, main, baseBranch: 'main' } } } as unknown as LaneRecord
  return { main, git, commit, delivered, installed, record }
}

it('717c: delivered commit and tip in the installed build make the lane shippable', async () => {
  const f = repo()
  expect(await installedCheck(f.record, gitRun, f.installed)).toEqual({ sha: f.delivered, tip: f.delivered })
})

it('717c: work after the build, another repository, or a patch lane is not installed', async () => {
  const f = repo()
  expect(await installedCheck(f.record, gitRun, 'f'.repeat(40))).toBeNull()
  expect(await installedCheck({ ...f.record, artifacts: {} } as LaneRecord, gitRun, f.installed)).toBeNull()
  f.git('checkout', 'hw/lane'); f.commit('later'); f.git('checkout', 'main')
  expect(await installedCheck(f.record, gitRun, f.installed)).toBeNull()
})

