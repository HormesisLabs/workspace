import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * 549 (#125): Windows' fsync semantics, emulated on this Mac. Measured on Windows 11 with Node (the issue):
 * fsync on a file opened 'r' → EPERM, opened 'r+' → ok, on a directory → EPERM. A read-only file there cannot be
 * opened 'r+' at all (EPERM).
 */
const { win, windowsFs } = vi.hoisted(() => {
  const win = { on: false, opened: new Map<number, string>() }
  const windowsFs = async (orig: () => Promise<typeof import('fs')>) => {
    const real = await orig()
    const eperm = (syscall: string) => Object.assign(new Error(`EPERM: operation not permitted, ${syscall}`), { code: 'EPERM', syscall })
    const openSync = ((path: string, flags?: string | number, mode?: number) => {
      if (win.on && flags === 'r+' && !(real.statSync(path).mode & 0o200)) throw eperm('open')
      const fd = real.openSync(path, flags as string, mode)
      if (win.on) win.opened.set(fd, real.fstatSync(fd).isDirectory() ? 'directory' : String(flags ?? 'r'))
      return fd
    }) as typeof real.openSync
    const fsyncSync = (fd: number) => {
      const how = win.opened.get(fd)
      if (win.on && (how === 'directory' || how === 'r')) throw eperm('fsync')
      real.fsyncSync(fd)
    }
    const closeSync = (fd: number) => { win.opened.delete(fd); real.closeSync(fd) }
    const api = { ...real, openSync, fsyncSync, closeSync }
    return { ...api, default: api }
  }
  return { win, windowsFs }
})
vi.mock('fs', windowsFs)
vi.mock('node:fs', windowsFs)

import { fsyncDir, fsyncFile } from './durable-fs'
import { ObligationLedger } from './agent-graph/review-return/obligations'
import { SupervisorStore } from './agent-graph/supervision/store'
import { saveOutcomeEvidence } from './agent-graph/supervision/evidence'

const DIR = mkdtempSync(join(tmpdir(), 'hw-549-fsync-'))
const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
beforeEach(() => { Object.defineProperty(process, 'platform', { value: 'win32' }); win.on = true })
afterEach(() => { win.on = false; Object.defineProperty(process, 'platform', realPlatform) })
afterAll(() => rmSync(DIR, { recursive: true, force: true }))

describe('549 #125: saves that flush to disk work on Windows', () => {
  it('the follow-up ledger saves (it failed on every save: "EPERM: operation not permitted, fsync")', () => {
    const file = join(DIR, 'obligations', 'ledger.json')
    expect(() => new ObligationLedger(file)).not.toThrow()
    expect(JSON.parse(readFileSync(file, 'utf8')).schema).toBe(1)
  })

  it('supervision notices and outcome evidence save', () => {
    const owner = { paneId: 'pane-1', ptyId: 'pty-1', provider: 'claude' as const, providerSessionId: 'conv-1' }
    const store = new SupervisorStore(join(DIR, 'supervision', 'store.json'))
    expect(() => store.register(owner)).not.toThrow()
    expect(existsSync(join(DIR, 'supervision', 'store.json'))).toBe(true)
    const id = saveOutcomeEvidence(join(DIR, 'evidence'), 'run-1:node-1', { ok: true })
    expect(existsSync(join(DIR, 'evidence', `${id}.json`))).toBe(true)
  })

  it('fsyncFile flushes through a write handle, skips a read-only file; fsyncDir is a no-op', () => {
    const file = join(DIR, 'plain.json')
    writeFileSync(file, '{}')
    expect(() => fsyncFile(file)).not.toThrow()
    const readOnly = join(DIR, 'read-only.json')
    writeFileSync(readOnly, '{}')
    chmodSync(readOnly, 0o400)
    expect(() => fsyncFile(readOnly)).not.toThrow()
    mkdirSync(join(DIR, 'folder'), { recursive: true })
    expect(() => fsyncDir(join(DIR, 'folder'))).not.toThrow()
  })

  it('off Windows both flush as before (a read-only file included)', () => {
    win.on = false
    Object.defineProperty(process, 'platform', realPlatform)
    const readOnly = join(DIR, 'posix-read-only.json')
    writeFileSync(readOnly, '{}')
    chmodSync(readOnly, 0o400)
    expect(() => fsyncFile(readOnly)).not.toThrow()
    expect(() => fsyncDir(DIR)).not.toThrow()
  })
})
