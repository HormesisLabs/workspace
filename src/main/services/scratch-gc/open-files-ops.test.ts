import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const io = vi.hoisted(() => ({
  calls: [] as Array<{ cmd: string; args: string[]; timeout: number }>,
  replies: [] as Array<{ code?: number | string; killed?: boolean; stdout?: string; stderr?: string; enoent?: boolean }>,
}))
vi.mock('child_process', async (original) => {
  const actual = await original<typeof import('child_process')>()
  const execFile = (cmd: string, args: string[], opts: { timeout: number }, cb: (err: unknown, stdout: string, stderr: string) => void) => {
    io.calls.push({ cmd, args, timeout: opts.timeout })
    const r = io.replies.shift()
    if (!r) throw new Error('unexpected subprocess')
    cb(r.enoent ? Object.assign(new Error('spawn lsof ENOENT'), { code: 'ENOENT', syscall: 'spawn lsof', path: 'lsof' }) : r.code || r.killed ? { code: r.code, killed: r.killed, message: 'lsof failed' } : null, r.stdout ?? '', r.stderr ?? '')
  }
  return { ...actual, execFile, default: { ...actual, execFile } }
})
import { openPaths } from './ops'
const dir = mkdtempSync(join(tmpdir(), 'hw-lsof-ops-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
beforeEach(() => { io.calls = []; io.replies = [] })

it('the real ops adapter uses one nonrecursive listing and preserves open paths', async () => {
  io.replies.push({ stdout: `p1\nn${join(dir, 'held')}\n` })
  const probe = await openPaths([dir])
  expect(probe.method).toBe('system')
  expect([...probe.open]).toEqual([join(dir, 'held')])
  expect(io.calls).toEqual([{ cmd: 'lsof', args: ['-n', '-P', '-Fn'], timeout: 20_000 }])
})

it('an empty exit-1 fallback is a completed check, not a rejected scan', async () => {
  io.replies.push({ killed: true }, { code: 1 })
  const probe = await openPaths([dir])
  expect(probe.method).toBe('per-dir')
  expect(probe.unchecked.size).toBe(0)
  expect(probe.open.size).toBe(0)
  expect(io.calls[1]).toEqual({ cmd: 'lsof', args: ['-n', '-P', '-Fn', '+D', dir], timeout: 5_000 })
})

it('warnings are not suppressed; an unreadable fallback is kept', async () => {
  io.replies.push({ code: 1, stdout: 'p1\nn/partial\n', stderr: 'permission denied' }, { code: 1, stderr: 'permission denied' })
  expect([...(await openPaths([dir])).unchecked]).toEqual([dir])
  expect(io.calls.every(c => !c.args.includes('-w'))).toBe(true)
})

it('Linux without lsof: one spawn, the entry is unchecked (kept), and the probe reports the missing binary', async () => {
  io.replies.push({ enoent: true })
  const probe = await openPaths([dir], 'linux')
  expect(io.calls).toHaveLength(1)
  expect([...probe.unchecked]).toEqual([dir])
  expect(probe.open.size).toBe(0)
  expect(probe.lsofMissing).toBe(true)
})

it('macOS keeps its behaviour: the same ENOENT is not classified and the per-entry fallback still runs', async () => {
  io.replies.push({ enoent: true }, { enoent: true })
  const probe = await openPaths([dir], 'darwin')
  expect(io.calls).toHaveLength(2)
  expect([...probe.unchecked]).toEqual([dir])
  expect(probe.lsofMissing).toBeFalsy()
})
