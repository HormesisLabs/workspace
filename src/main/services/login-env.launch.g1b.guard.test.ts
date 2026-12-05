import { describe, it, expect } from 'vitest'
import { execFileSync } from 'child_process'
import { readFileSync } from 'fs'
import { hermeticEnv } from '../../shared/hermetic-env'

/**
 * G1b A11 round 2 (REVIEW-G1B-CODEX item 2): in a public build `getCachedLoginEnv()` is null until this run's capture
 * lands (only PATH and launch metadata are saved). A program Workspace starts itself must not fall back to the app's
 * own env then: that loses a tool found only on the login PATH (Codex's login check cached "unknown" for 10 minutes).
 * Such callers use `getLaunchEnv()`, which lays the saved PATH over the app's env. Fast shells keep reading
 * `getCachedLoginEnv()`: they need the full capture or a login shell.
 */
describe('G1b A11: launch callers use the saved login PATH', () => {
  it('no main-process file falls back from getCachedLoginEnv() to the app env', () => {
    const files = execFileSync('git', ['ls-files', 'src/main'], { encoding: 'utf8', env: hermeticEnv(process.env) }).split('\n')
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && f !== 'src/main/services/login-env.ts') // the owner
    const offenders = files.filter((f) => /getCachedLoginEnv\(\)\s*\?\?/.test(readFileSync(f, 'utf8')))
    expect(offenders).toEqual([])
  })
})
