import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { hermeticEnv } from '../shared/hermetic-env'
import { trackTempDir } from '../main/test-support/temp-dirs'
import { beforeEach, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ require: vi.fn(), exists: vi.fn(), close: vi.fn() }))
import { sqliteRuntime } from './sqlite-pool'

beforeEach(() => {
  vi.resetAllMocks()
  mocks.require.mockImplementation((name: string) => {
    if (name === 'better-sqlite3') return class { constructor() { throw Object.assign(new Error('wrong ABI'), { code: 'ERR_DLOPEN_FAILED' }) } }
    if (name === 'electron') return '/test/Electron'
    throw new Error(name)
  })
})
it('uses ordinary Node when its SQLite addon loads', () => {
  mocks.require.mockReturnValue(class { close = mocks.close })
  expect(sqliteRuntime(mocks.require, mocks.exists)).toEqual({ executable: process.execPath })
  expect(mocks.close).toHaveBeenCalledOnce()
})
it('selects Electron only for a native ABI mismatch', () => {
  mocks.exists.mockReturnValue(true)
  expect(sqliteRuntime(mocks.require, mocks.exists)).toEqual({ executable: '/test/Electron' })
})
it('gives a clear failure reason when the needed Electron binary is absent', () => {
  mocks.exists.mockReturnValue(false)
  expect(sqliteRuntime(mocks.require, mocks.exists)).toEqual({ skipReason: expect.stringMatching(/SQLite tests cannot run:.*Electron binary is missing/) })
  mocks.require.mockImplementation(() => { throw new Error('unexpected configuration error') })
  expect(() => sqliteRuntime(mocks.require, mocks.exists)).toThrow('unexpected configuration error')
})

// Exercise the real project configuration and CLI, with only runtime discovery fault-injected.
// No installed native binary is renamed or removed.
it('fails a mixed Node/SQLite invocation when no compatible native runtime exists', () => {
  const root = process.cwd()
  mkdirSync(join(root, 'tmp'), { recursive: true })
  const dir = trackTempDir(mkdtempSync(join(root, 'tmp', 'hw499-missing-runtime-')))
  const config = readFileSync(join(root, 'vitest.config.ts'), 'utf8')
    .replace("'./src/test/sqlite-pool'", JSON.stringify(resolve(root, 'src/test/sqlite-pool.ts')))
    .replace('const sqlite = sqliteRuntime()', "const sqlite = { skipReason: 'SQLite tests skipped: simulated missing compatible runtime' }")
  const path = join(dir, 'vitest.config.ts')
  writeFileSync(path, config)
  const child = spawnSync(process.execPath, [join(root, 'node_modules/vitest/vitest.mjs'), 'run',
    'src/test/node-runtime.guard.test.ts', 'src/main/services/agent-interactions.sqlite.499.test.ts',
    '--maxWorkers=1', '--configLoader', 'runner', '--config', path], {
    cwd: root, encoding: 'utf8', timeout: 20000, env: hermeticEnv(process.env),
  })
  expect(child.error).toBeUndefined()
  expect(child.signal).toBeNull()
  expect(child.stdout + child.stderr).toContain('simulated missing compatible runtime')
  expect(child.status).not.toBe(0)
  const nodeOnly = spawnSync(process.execPath, [join(root, 'node_modules/vitest/vitest.mjs'), 'run',
    'src/test/node-runtime.guard.test.ts', '--maxWorkers=1', '--configLoader', 'runner', '--config', path], {
    cwd: root, encoding: 'utf8', timeout: 20000, env: hermeticEnv(process.env),
  })
  expect(nodeOnly.error).toBeUndefined()
  expect(nodeOnly.status, nodeOnly.stdout + nodeOnly.stderr).toBe(0)
  expect(nodeOnly.stdout).toMatch(/1 passed/)
}, 25000)
