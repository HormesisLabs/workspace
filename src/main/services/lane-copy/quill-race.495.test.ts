import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, renameSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { tmpRootFor } from './plan'
const f = vi.hoisted(() => ({ external: '', base: '', mode: 'ssd', commands: [] as string[][], connected: true, phase: 'mkdir', device: 2, other: '', registered: [] as Array<{ path: string }>, warnings: [] as string[] }))
vi.mock('fs', async (original) => {
  const fs = await original<typeof import('fs')>()
  const api = { ...fs, lstatSync: (p: string) => { const s = fs.lstatSync(p); s.dev = p.startsWith(f.external) ? f.device : 1; return s }, mkdirSync: (p: string, options: object) => { if (f.phase === 'preexisting' && p.includes('/scratch/hw-')) { fs.mkdirSync(p); fs.writeFileSync(join(p, 'keep'), 'pre-existing work'); f.other = p }; if (f.phase === 'mkdir' && p.startsWith(f.external + '/') && p.includes('/scratch/')) f.connected = false; return fs.mkdirSync(p, options) }, statSync: (p: string) => { const s = fs.statSync(p); s.dev = p.startsWith(f.external) ? f.device : 1; return s } }; return { ...api, default: api }
})
vi.mock('child_process', async (original) => {
  const cp = await original<typeof import('child_process')>()
  const api = { ...cp, execFile: (cmd: string, args: string[], options: object, cb: (...values: any[]) => void) => { f.commands.push([cmd, ...args]); return cp.execFile(cmd, args, options, (...values) => {
    if (args.some((a) => a.startsWith(f.external))) {
      if (f.phase === 'copy' && cmd === 'cp') f.connected = false
      if (f.phase === 'result' && cmd === 'du') f.connected = false
      if (f.phase === 'device' && cmd === 'du') f.device = 3
      if (f.phase === 'replace' && cmd === 'du') { const target = args[1]; renameSync(target, target + '-old'); mkdirSync(target); writeFileSync(join(target, 'keep'), 'replacement work'); f.other = target }
    }
    cb(...values)
  }) } }; return { ...api, default: api }
})
vi.mock('../work-volume/host', () => ({ internalWorkFallback: (_id: string, reason: string) => { f.warnings.push(reason); return { root: '/internal', warning: reason + '; using internal storage' } }, workRootFor: async () => f.mode === 'ssd' ? { root: f.external } : { root: '/internal', warning: 'Drive not connected; using internal storage' } }))
vi.mock('../work-volume/disk', () => ({ isSsdWorkPath: (p: string) => p.startsWith(f.external), safeWorkPath: () => f.connected }))
vi.mock('../worker-trees/disk', () => ({ diskPressureAt: async () => 'ok' }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('../scratch-gc/host', () => ({ scratchRegistry: () => ({ register: (r: { path: string }) => { f.registered.push(r); return { ok: true } } }) }))
import { laneCopy } from './host'
let root: string
const made: string[] = []
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-495-lane-test-')))
  f.base = join(root, 'base'); f.external = join(root, 'ssd'); f.mode = 'ssd'; f.connected = true; f.device = 2; f.commands = []; f.registered = []; f.warnings = []
  mkdirSync(f.external)
  mkdirSync(join(f.base, 'src'), { recursive: true }); mkdirSync(join(f.base, 'node_modules'))
  writeFileSync(join(f.base, 'package-lock.json'), '{}'); writeFileSync(join(f.base, 'package.json'), '{}'); writeFileSync(join(f.base, 'src', 'a.ts'), 'source'); writeFileSync(join(f.base, 'node_modules', 'dep'), 'dependency')
})
afterEach(() => { for (const p of made.splice(0)) rmSync(p, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }) })
it.each(['mkdir', 'copy', 'result', 'device'])('falls back internally and warns when the drive changes at %s', async (phase) => {
  f.phase = phase
  const r = await laneCopy({ base: f.base, projectId: 'billy', lane: '495-unmount-' + process.pid, laneClass: 'build', ownerSessionId: 'owner' })
  made.push(r.path)
  if (phase !== 'device') expect(f.connected).toBe(false)
  expect(r.path.startsWith(`${tmpRootFor(process.platform)}/hw-495-unmount-`)).toBe(true)
  expect(r.notes.join(' ')).toContain('internal storage')
  expect(f.warnings).toHaveLength(1)
  expect(f.registered).toEqual([expect.objectContaining({ path: r.path })])
  expect(readFileSync(join(r.path, 'node_modules', 'dep'), 'utf8')).toBe('dependency')
})

it('never adopts or removes a pre-existing directory created during mkdir', async () => {
  f.phase = 'preexisting'
  await expect(laneCopy({ base: f.base, projectId: 'billy', lane: '495-preexisting-' + process.pid, laneClass: 'build', ownerSessionId: 'owner' })).rejects.toThrow()
  expect(readFileSync(join(f.other, 'keep'), 'utf8')).toBe('pre-existing work')
  expect(f.registered).toEqual([])
})
it('a replaced target is retained while the request falls back internally', async () => {
  f.phase = 'replace'
  const r = await laneCopy({ base: f.base, projectId: 'billy', lane: '495-replaced-' + process.pid, laneClass: 'build', ownerSessionId: 'owner' })
  made.push(r.path)
  expect(r.path.startsWith(`${tmpRootFor(process.platform)}/hw-495-replaced-`)).toBe(true)
  expect(readFileSync(join(f.other, 'keep'), 'utf8')).toBe('replacement work')
  expect(f.registered).toEqual([expect.objectContaining({ path: r.path })])
})
