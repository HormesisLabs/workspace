import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, realpathSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { trackTempDir } from '../../test-support/temp-dirs'
import { groupAlive, runGroup } from './gate-group'

// 435 S4 r6 (the agent's ruling 1): no process a branch gate started outlives it.
describe.skipIf(process.platform === 'win32')('435 S4 r6: the gate runs as its own process group', () => {
  const dir = realpathSync(trackTempDir(mkdtempSync(join(tmpdir(), 's4-r6-group-'))))

  it('a background process the gate left behind is ended before the result comes back', async () => {
    const pidFile = join(dir, 'bg.pid')
    const t0 = Date.now()
    const out = await runGroup('/bin/sh', ['-c', `sleep 60 & echo $! > "${pidFile}"; echo tests passed`], dir, 30_000)
    expect(out).toMatchObject({ ok: true, settled: true })
    expect(out.output).toContain('tests passed')
    const bg = Number(readFileSync(pidFile, 'utf8').trim())
    expect(() => process.kill(bg, 0)).toThrow()
    expect(Date.now() - t0).toBeLessThan(10_000)
  })

  it('a process that ignores TERM is killed', async () => {
    const pidFile = join(dir, 'stubborn.pid')
    const out = await runGroup('/bin/sh', ['-c', `(trap '' TERM; sleep 60) & echo $! > "${pidFile}"; exit 3`], dir, 30_000)
    expect(out).toMatchObject({ ok: false, settled: true })
    const bg = Number(readFileSync(pidFile, 'utf8').trim())
    expect(() => process.kill(bg, 0)).toThrow()
  })

  it('a gate that runs past its timeout is ended with its whole group', async () => {
    const pidFile = join(dir, 'slow.pid')
    const out = await runGroup('/bin/sh', ['-c', `echo $$ > "${pidFile}"; sleep 60`], dir, 500)
    expect(out.ok).toBe(false)
    expect(out.settled).toBe(true)
    expect(out.output).toContain('gate timed out')
    expect(groupAlive(Number(readFileSync(pidFile, 'utf8').trim()))).toBe(false)
  })
})
