import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

/**
 * QA-19 guard: the janitor never blocks the main thread. The files that run on main (host.ts, service.ts) do no disk
 * or process work of their own — that is ops.ts, which only the worker entry (scan-worker.ts) imports. On the founder's
 * Mac 52–59 of ~90 main-loop stalls ≥ 1 s a day ended within ~2 ms of a scratch-gc log line.
 */

const read = (f: string) => readFileSync(resolve('src/main/services/scratch-gc', f), 'utf8')
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

describe('scratch-gc stays off the main thread', () => {
  for (const f of ['host.ts', 'service.ts']) {
    it(`${f}: no sync I/O, no child processes, no direct fs`, () => {
      const src = code(read(f))
      expect(src).not.toMatch(/\b(readFileSync|writeFileSync|appendFileSync|existsSync|readdirSync|statSync|lstatSync|mkdirSync|renameSync|rmSync|unlinkSync|execSync|spawnSync|execFileSync)\(/)
      expect(src).not.toMatch(/from 'child_process'/)
      expect(src).not.toMatch(/from 'fs'(?!\/)/)
    })
  }

  it('host.ts reaches ops only through the worker: type imports only', () => {
    const imports = code(read('host.ts')).split('\n').filter((l) => /from '\.\/(ops|unique-work|test-output|open-files|link-guard)'/.test(l))
    for (const l of imports) expect(l, l).toMatch(/^import type /)
  })

  it('ops.ts, the heavy side, imports nothing that pulls electron, the database, the logger or the tab store into the worker', () => {
    const src = code(read('ops.ts'))
    for (const m of ['electron', '../database', '../logger', '../tab-store', '../pty-manager', '../settings', './host']) expect(src, m).not.toMatch(new RegExp(`from '${m.replace(/\./g, '\\.')}'`))
  })

  it('the build ships the worker as its own entry', () => {
    const cfg = readFileSync(resolve('electron.vite.config.ts'), 'utf8')
    expect(cfg).toMatch(/'scratch-gc-worker': resolve\('src\/main\/services\/scratch-gc\/scan-worker\.ts'\)/)
    expect(read('host.ts')).toMatch(/utilityProcess\.fork\(join\(__dirname, 'scratch-gc-worker\.js'\)/)
  })
})
