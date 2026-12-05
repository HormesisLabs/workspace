import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, symlinkSync, lstatSync, renameSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
const f = vi.hoisted(() => ({ external: '', base: '', mode: 'ssd', commands: [] as string[][], registered: [] as Array<{ path: string }> }))
vi.mock('fs', async (original) => {
  const fs = await original<typeof import('fs')>()
  const api = { ...fs, lstatSync: (p: string) => { const s = fs.lstatSync(p); s.dev = p.startsWith(f.external) ? 2 : 1; return s }, statSync: (p: string) => { const s = fs.statSync(p); s.dev = p.startsWith(f.external) ? 2 : 1; return s } }; return { ...api, default: api }
})
vi.mock('child_process', async (original) => {
  const cp = await original<typeof import('child_process')>()
  const api = { ...cp, execFile: (cmd: string, args: string[], options: object, cb: never) => { f.commands.push([cmd, ...args]); return cp.execFile(cmd, args, options, cb) } }; return { ...api, default: api }
})
vi.mock('../work-volume/host', () => ({ workRootFor: async () => f.mode === 'ssd' ? { root: f.external } : { root: '/internal', warning: 'Drive not connected; using internal storage' } }))
vi.mock('../work-volume/disk', () => ({ isSsdWorkPath: (p: string) => p.startsWith(f.external), safeWorkPath: () => true }))
vi.mock('../worker-trees/disk', () => ({ diskPressureAt: async () => 'ok' }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('../scratch-gc/host', () => ({ scratchRegistry: () => ({ register: (r: { path: string }) => { f.registered.push(r); return { ok: true } } }) }))
import { laneCopy } from './host'
let root: string
const made: string[] = []
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-495-lane-test-')))
  f.base = join(root, 'base'); f.external = join(root, 'ssd'); f.mode = 'ssd'; f.commands = []; f.registered = []
  mkdirSync(f.external)
  mkdirSync(join(f.base, 'src'), { recursive: true }); mkdirSync(join(f.base, 'node_modules'))
  writeFileSync(join(f.base, 'package-lock.json'), '{}'); writeFileSync(join(f.base, 'package.json'), '{}'); writeFileSync(join(f.base, 'src', 'a.ts'), 'source'); writeFileSync(join(f.base, 'node_modules', 'dep'), 'dependency')
})
afterEach(() => { for (const p of made.splice(0)) rmSync(p, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }) })
it.each(['test', 'build'] as const)('SSD %s dependencies must be private when base is itself a test lane with linked node_modules', async (laneClass) => {
  const store = join(root, 'store')
  renameSync(join(f.base, 'node_modules'), store)
  symlinkSync(store, join(f.base, 'node_modules'))
  const r = await laneCopy({ base: f.base, projectId: 'billy', lane: '495-linked-' + process.pid, laneClass, ownerSessionId: 'owner' })
  made.push(r.path)
  writeFileSync(join(r.path, 'node_modules', 'dep'), 'lane mutation')
  expect(readFileSync(join(store, 'dep'), 'utf8'), 'copy writes must not mutate the internal shared store').toBe('dependency')
  expect(lstatSync(join(r.path, 'node_modules')).isSymbolicLink()).toBe(false)
})
