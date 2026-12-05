import { execFile } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { hermeticEnv } from '../shared/hermetic-env'

const run = promisify(execFile) // hermetic-env: every invocation below passes an explicitly scrubbed env.

it('a real sample suite leaves no new hw-* directories in its isolated temp root', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hw-temp-sample-'))
  try {
    const before = new Set(readdirSync(root))
    const env = hermeticEnv(process.env, { TMPDIR: root, TMP: root, TEMP: root })
    const { stdout } = await run(process.execPath, [
      'node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=1', '--no-file-parallelism',
      'src/main/services/role-watchdog-conversation.test.ts',
      'src/main/services/lanes/roster.test.ts',
      'src/main/services/restart-resume/index.test.ts',
    ], { cwd: process.cwd(), env, timeout: 90_000, maxBuffer: 4 * 1024 * 1024 })
    expect(stdout).toMatch(/3 passed/)
    expect(readdirSync(root).filter(n => n.startsWith('hw-') && !before.has(n))).toEqual([])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 100_000)
