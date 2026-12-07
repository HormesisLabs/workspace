import { afterAll, expect, it } from 'vitest'
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, rmSync, existsSync, symlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { workerTree } from '../worker-trees/host'
import { listTreeRecords } from '../worker-trees/sweep'
import { RegistryCore } from '../scratch-gc/registry'
import { listDirs, remove, type OpsContext } from '../scratch-gc/ops'
import { copyArgs } from './copy'
const root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-495-test-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=t@example.invalid', ...args], { cwd, env: hermeticEnv(process.env, {}), encoding: 'utf8' }).trim()
it('495 actual git trees use selected root; internal seal validates both and dirty old work stays', async () => {
  const repo = join(root, 'repo'), base = join(root, 'ud'), external = join(root, 'external')
  mkdirSync(repo); git(repo, 'init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'a'), 'base'); git(repo, 'add', 'a'); git(repo, 'commit', '-qm', 'base')
  const input = { cwd: repo, base, projectId: 'p', kind: 'codex', isolate: true, lead: false, sideRole: false, resume: false, spawnedByAgent: true,
    label: 'worker', pressure: () => 'ok' as const, prepare: async () => ({ cloned: [], copied: [], lacks: [], lacksMore: 0, setup: null, notes: [] }) }
  const internal = await workerTree({ ...input, unique: 'one' })
  writeFileSync(join(internal.cwd, 'a'), 'unique dirty work')
  let selections = 0
  const resolveRoot = async () => { selections++; return { root: external } }
  await workerTree({ ...input, isolate: false, resolveRoot, unique: 'shared' })
  expect(selections).toBe(0)
  const ssd = await workerTree({ ...input, resolveRoot, unique: 'two' })
  expect(selections).toBe(1)
  expect(ssd.cwd.startsWith(join(external, 'p') + '/')).toBe(true)
  expect(listTreeRecords(base, [join(base, 'worker-trees'), external]).records.map((r) => r.tree).sort()).toEqual([internal.cwd, ssd.cwd].sort())
  expect(git(internal.cwd, 'status', '--porcelain')).toContain('a')
  expect(git(repo, 'worktree', 'list')).toContain(internal.cwd)
})
it('495 uses cp clone only on the same device and never a move', () => {
  expect(copyArgs('/src/nm', '/dst/nm', () => 1, 'darwin')).toEqual(['-c', '-R', '/src/nm', '/dst/nm'])
  expect(copyArgs('/src/nm', '/dst/nm', (p) => p.startsWith('/src') ? 1 : 2, 'darwin')).toEqual(['-R', '/src/nm', '/dst/nm'])
})
it('495 registry picks up a selected root without restart and keeps prior registrations', () => {
  const roots = ['/private/tmp']
  const reg = new RegistryCore([], () => roots)
  roots.push('/external/p/scratch')
  expect(reg.register({ path: '/external/p/scratch/hw-review', ownerSessionId: 's' }).ok).toBe(true)
  expect(reg.register({ path: '/external/p/scratch/../work', ownerSessionId: 's' }).ok).toBe(false)
  roots.pop()
  expect(reg.list()).toHaveLength(1)
})
it('495 scratch scan sees both roots; removal is restricted to real scratch children', async () => {
  const tmp = join(root, 'scratch-internal'), extra = join(root, 'scratch-external')
  mkdirSync(tmp); mkdirSync(extra)
  for (const r of [tmp, extra]) { mkdirSync(join(r, 'hw-copy')); writeFileSync(join(r, 'hw-copy', 'file'), 'fixture') }
  const ctx: OpsContext = { tmp, copyRoots: [extra], scratchpadRoot: join(root, 'scratchpad'), trashRoot: join(root, 'trash'), toolchainStoreRoot: join(root, 'nm'),
    projectRoots: [], referencedStoreShas: [], installedVersion: null, protectedRoots: [] }
  const rows = await listDirs(ctx)
  expect(rows.filter((r) => r.kind === 'hw-dir').map((r) => r.path).sort()).toEqual([join(tmp, 'hw-copy'), join(extra, 'hw-copy')].sort())
  await expect(remove(extra, ctx)).rejects.toThrow()
  symlinkSync(tmp, join(extra, 'hw-link'))
  await expect(remove(join(extra, 'hw-link'), ctx)).rejects.toThrow()
  await remove(join(extra, 'hw-copy'), ctx)
  expect(existsSync(join(extra, 'hw-copy'))).toBe(false)
  expect(existsSync(join(tmp, 'hw-copy'))).toBe(true)
})
