import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { copyArgs } from '../work-volume/copy'
import { tmpRootFor } from './plan'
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
it('495 selected SSD receives source and private dependencies, registered for cleanup, without touching base', async () => {
  const r = await laneCopy({ base: f.base, projectId: 'billy', lane: '495-ssd-' + process.pid, laneClass: 'test', ownerSessionId: 'owner' })
  made.push(r.path)
  expect(r.path.startsWith(join(f.external, 'billy', 'scratch') + '/')).toBe(true)
  expect(r.nodeModules).toMatchObject({ mode: 'clone', path: join(r.path, 'node_modules') })
  expect(f.commands.filter((a) => a[0] === 'cp')).toHaveLength(4)
  // The flags are whatever the product helper gives for this host. The host has no platform input, so it is process.platform.
  for (const a of f.commands.filter((c) => c[0] === 'cp')) expect(a.slice(1)).toEqual(copyArgs(a[a.length - 2], a[a.length - 1], undefined, process.platform))
  expect(readFileSync(join(r.path, 'node_modules', 'dep'), 'utf8')).toBe('dependency')
  writeFileSync(join(r.path, 'src', 'a.ts'), 'changed copy')
  expect(readFileSync(join(f.base, 'src', 'a.ts'), 'utf8')).toBe('source')
  expect(f.registered).toEqual([expect.objectContaining({ path: r.path, ownerSessionId: 'owner' })])
})
it('495 missing SSD uses the internal lane root and returns the loud fallback reason', async () => {
  f.mode = 'internal'
  const r = await laneCopy({ base: f.base, projectId: 'billy', lane: '495-internal-' + process.pid, laneClass: 'build', ownerSessionId: 'owner' })
  made.push(r.path)
  expect(r.path.startsWith(`${tmpRootFor(process.platform)}/hw-495-internal-`)).toBe(true)
  expect(r.notes.join(' ')).toContain('Drive not connected')
  expect(r.registered).toBe(true)
})
