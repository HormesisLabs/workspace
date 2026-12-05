import { describe, it, expect, vi, beforeEach } from 'vitest'

// 437 r14: the pid-specific reader is evidence only when `ps` succeeded cleanly. Any nonzero exit or any stderr
// rejects, whatever stdout holds; a pid that is gone (`ps -p` exits 1) is no evidence either.
const ps = vi.hoisted(() => ({ err: null as (Error & { code?: number }) | null, stdout: '', stderr: '' }))
vi.mock('child_process', () => {
  const execFile = (_exe: unknown, _args: unknown, _opts: unknown, cb: (e: Error | null, out: string, err: string) => void) => cb(ps.err, ps.stdout, ps.stderr)
  return { execFile, default: { execFile } }
})
import { readProcessTable } from './pane-claude-process'

const ROW = '6000 4242 Fri Oct 17 05:41:00 2026 claude --resume original\n'

describe('437 r14: the pid-specific reader fails closed', () => {
  beforeEach(() => { ps.err = null; ps.stdout = ''; ps.stderr = '' })

  it('a clean read gives the row with its absolute start time', async () => {
    ps.stdout = ROW
    const t = await readProcessTable({ pids: [6000] })
    expect(t.get(6000)).toMatchObject({ pid: 6000, ppid: 4242, args: 'claude --resume original' })
    expect(Number.isFinite(t.get(6000)?.startedAt)).toBe(true)
  })

  it('stderr with a zero exit rejects, even with a complete row', async () => {
    ps.stdout = ROW
    ps.stderr = 'ps: warning: something went wrong\n'
    await expect(readProcessTable({ pids: [6000] })).rejects.toThrow('something went wrong')
  })

  it('a pid that is gone (exit 1, empty stdout) rejects: no evidence to grant on', async () => {
    ps.err = Object.assign(new Error('Command failed: ps'), { code: 1 })
    await expect(readProcessTable({ pids: [6000] })).rejects.toThrow('Command failed')
  })
})
