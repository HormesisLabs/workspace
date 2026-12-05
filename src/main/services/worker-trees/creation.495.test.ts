import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, existsSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { hermeticEnv } from '../../../shared/hermetic-env'
const f = vi.hoisted(() => ({ external: '', connected: true }))
vi.mock('../work-volume/disk', () => ({ isSsdWorkPath: (p: string) => !!f.external && p.startsWith(f.external), safeWorkPath: () => f.connected }))
import { workerTree, gitRun } from './host'
let root = ''
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }) })
it.each(['add', 'prepare'] as const)('495 drive loss after %s retries internally and preserves the unpublished external tree', async (phase) => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-495-worker-race-')))
  const repo = join(root, 'repo'), base = join(root, 'ud'); f.external = join(root, 'ssd'); f.connected = true
  mkdirSync(repo); mkdirSync(f.external)
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=t@example.invalid', ...args], { cwd: repo, env: hermeticEnv(process.env) })
  git('init', '-q', '-b', 'main'); writeFileSync(join(repo, 'a'), 'base'); git('add', 'a'); git('commit', '-qm', 'base')
  let externalTree = ''
  const fallback = vi.fn((reason: string) => ({ root: join(base, 'worker-trees'), warning: reason + '; internal fallback' }))
  const commands: string[][] = []
  const r = await workerTree({ cwd: repo, base, root: f.external, projectId: 'p', label: 'worker', unique: 'race', kind: 'codex', isolate: true, lead: false, sideRole: false, resume: false, spawnedByAgent: true,
    pressure: () => 'ok', fallbackRoot: fallback,
    git: async (cwd, args, timeout) => {
      commands.push(args)
      const result = await gitRun(cwd, args, timeout)
      if (args[0] === 'worktree' && args[1] === 'add' && args[4].startsWith(f.external)) {
        externalTree = args[4]
        if (phase === 'add') f.connected = false
      }
      return result
    },
    prepare: async ({ tree }) => {
      if (tree.startsWith(f.external)) { writeFileSync(join(tree, 'a'), 'unique dirty work'); f.connected = false }
      return { cloned: [], copied: [], lacks: [], lacksMore: 0, setup: null, notes: [] }
    } })
  expect(r.cwd.startsWith(join(base, 'worker-trees'))).toBe(true)
  expect(r.isolation?.mode).toBe('tree')
  expect(fallback).toHaveBeenCalledOnce()
  expect(existsSync(externalTree)).toBe(true)
  if (phase === 'prepare') expect(readFileSync(join(externalTree, 'a'), 'utf8')).toBe('unique dirty work')
  expect(commands.some((args) => args.includes('--force') || args.includes('remove'))).toBe(false)
})
