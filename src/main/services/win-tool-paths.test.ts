import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { createToolPaths, pickWhereHit } from './win-tool-paths'

const GIT = 'C:\\Program Files\\Git\\cmd\\git.exe'
const PS = 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'

describe('pickWhereHit', () => {
  it('takes the first absolute .exe line of where.exe output', () => {
    expect(pickWhereHit(`${GIT}\r\nC:\\Other\\git.exe\r\n`)).toBe(GIT)
  })

  it('skips shims execFile cannot run and junk lines', () => {
    expect(pickWhereHit(`INFO: something\r\nC:\\Users\\u\\scoop\\shims\\git.cmd\r\n${GIT}\r\n`)).toBe(GIT)
    expect(pickWhereHit('C:\\x\\git.bat\r\n')).toBeNull()
    expect(pickWhereHit('')).toBeNull()
  })
})

describe('createToolPaths', () => {
  it('resolves git once from where.exe; asks before it lands get the bare name', async () => {
    const where = vi.fn(async () => `${GIT}\r\n`)
    const paths = createToolPaths({ platform: 'win32', where, log: () => {} })
    expect(paths.git()).toBe('git')
    await paths.ready()
    expect(paths.git()).toBe(GIT)
    expect(paths.git()).toBe(GIT)
    expect(where).toHaveBeenCalledTimes(1)
    expect(where).toHaveBeenCalledWith('git')
  })

  it('a failed lookup keeps the bare name, logs once and never asks again', async () => {
    const log = vi.fn()
    const where = vi.fn(async () => { throw new Error('Command failed: where.exe git\nINFO: Could not find files') })
    const paths = createToolPaths({ platform: 'win32', where, log })
    await paths.ready()
    expect(paths.git()).toBe('git')
    expect(paths.git()).toBe('git')
    await paths.ready()
    expect(where).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0][0]).toContain('where.exe failed (Command failed: where.exe git)')
  })

  it('where.exe output with no .exe hit keeps the bare name and logs', async () => {
    const log = vi.fn()
    const paths = createToolPaths({ platform: 'win32', where: async () => 'C:\\x\\git.cmd\r\n', log })
    await paths.ready()
    expect(paths.git()).toBe('git')
    expect(log).toHaveBeenCalledTimes(1)
  })

  it('PowerShell comes from %SystemRoot%, checked once; missing → bare name, logged once', () => {
    const exists = vi.fn((p: string) => p === PS)
    const found = createToolPaths({ platform: 'win32', systemRoot: 'C:\\WINDOWS', exists, log: () => {} })
    expect(found.powershell()).toBe(PS)
    expect(found.powershell()).toBe(PS)
    expect(exists).toHaveBeenCalledTimes(1)

    const log = vi.fn()
    const missing = createToolPaths({ platform: 'win32', systemRoot: 'D:\\Win', exists: () => false, log })
    expect(missing.powershell()).toBe('powershell.exe')
    expect(missing.powershell()).toBe('powershell.exe')
    expect(log).toHaveBeenCalledTimes(1)
  })

  it('macOS/Linux keep bare names and never run where.exe', async () => {
    const where = vi.fn(async () => GIT)
    const exists = vi.fn(() => true)
    const paths = createToolPaths({ platform: 'darwin', where, exists })
    expect(paths.git()).toBe('git')
    await paths.ready()
    expect(paths.git()).toBe('git')
    expect(paths.powershell()).toBe('powershell.exe')
    expect(where).not.toHaveBeenCalled()
    expect(exists).not.toHaveBeenCalled()
  })
})

// The timer-driven spawn sites the plan names: none may hand libuv a bare name to search PATH for.
describe('spawn sites use the resolved paths', () => {
  const SITES = ['win-process-table-engine.ts', 'git-status.ts', 'pane-own-edits.ts', 'agent-provenance.ts', 'agent-graph/node-workdir.ts', 'agent-graph/candidate.ts']
  it.each(SITES)('%s', (file) => {
    const src = readFileSync(join(__dirname, file), 'utf8')
    expect(src).not.toMatch(/\b(execFile|run|spawn)\(\s*['"](git|powershell\.exe)['"]/)
    expect(src).not.toMatch(/\brun\(\s*\n\s*['"]git['"]/)
  })
})
