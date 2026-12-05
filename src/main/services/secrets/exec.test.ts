import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { baseEnvForExec, obviousPrint, runWithSecrets, type SpawnFn } from './exec'
import { addSecretForRedaction, resetRedactorForTest } from './redactor'

const FAKE = 'fake-sk-TEST-0000-NOT-REAL'
const posix = process.platform !== 'win32'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'hw306-exec-')); addSecretForRedaction('API_KEY', FAKE) })
afterEach(() => { resetRedactorForTest(); rmSync(dir, { recursive: true, force: true }) })

/** Records every spawn's file + argv + env, and exits 0 at once. */
function recordingSpawn(calls: Array<{ file: string; args: readonly string[]; env: Record<string, string | undefined> }>): SpawnFn {
  return ((file: string, args: readonly string[], opts: { env?: Record<string, string | undefined> }) => {
    calls.push({ file, args, env: opts.env ?? {} })
    const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough; pid: number; kill: () => boolean }
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.pid = 1; child.kill = () => true
    setTimeout(() => { child.stdout.end(); child.stderr.end(); child.emit('close', 0, null) }, 5)
    return child
  }) as unknown as SpawnFn
}

describe('306 exec: env only, never argv; output redacted', () => {
  it('puts the value in the child env and nowhere in argv', async () => {
    const calls: Parameters<typeof recordingSpawn>[0] = []
    const r = await runWithSecrets({ command: 'node deploy.js', cwd: dir, env: { PATH: '/usr/bin' }, secrets: { API_KEY: FAKE }, timeoutMs: 5000, spawn: recordingSpawn(calls) })
    expect(r.exitCode).toBe(0)
    expect(calls).toHaveLength(1)
    expect(calls[0].env.API_KEY).toBe(FAKE)
    expect(JSON.stringify([calls[0].file, ...calls[0].args])).not.toContain(FAKE)
    expect(calls[0].args).toEqual(['-c', 'node deploy.js'])
  })

  it.runIf(posix)('a real child sees the env var; what it prints comes back redacted', async () => {
    const r = await runWithSecrets({ command: 'test "$API_KEY" = "fake-sk-TEST-0000-NOT-REAL" && echo ok; printf %s "$API_KEY"; printf %s "$API_KEY" | base64 >&2', cwd: dir, env: { PATH: '/usr/bin:/bin' }, secrets: { API_KEY: FAKE }, timeoutMs: 10_000 })
    expect(r.exitCode).toBe(0)
    expect(r.stdout).toBe('ok\n[secret:API_KEY]')
    expect(r.stderr.trim()).toBe('[secret:API_KEY]')
    expect(r.redacted).toBe(2)
    expect(JSON.stringify(r)).not.toContain(FAKE)
  })

  it.runIf(posix)('redacts before truncating (a cut never leaves a value prefix)', async () => {
    const r = await runWithSecrets({ command: `head -c 70 /dev/zero | tr '\\0' x; printf %s "$API_KEY"`, cwd: dir, env: { PATH: '/usr/bin:/bin' }, secrets: { API_KEY: FAKE }, timeoutMs: 10_000, maxOutputBytes: 80 })
    expect(r.truncated).toBe(true)
    expect(r.stdout).not.toContain('fake-sk')
  })

  it.runIf(posix)('times out and kills the process group', async () => {
    const r = await runWithSecrets({ command: 'sleep 30 & sleep 30', cwd: dir, env: { PATH: '/usr/bin:/bin' }, secrets: {}, timeoutMs: 300 })
    expect(r.timedOut).toBe(true)
    expect(r.durationMs).toBeLessThan(10_000)
  })

  it('drops HORMESIS_* from the child base env', () => {
    expect(baseEnvForExec({ PATH: '/bin', HORMESIS_API_PORT: '1', HORMESIS_PANE_ID: 'p', HOME: '/h' })).toEqual({ PATH: '/bin', HOME: '/h' })
  })

  it('obviousPrint flags whole-env dumps and direct prints of a name, and passes normal use', () => {
    for (const c of ['printenv', 'env', 'env | grep KEY', 'set', 'export -p', 'declare -p', 'printenv API_KEY', 'echo $API_KEY', 'echo "key: ${API_KEY}"', 'ls; printf "%s" "$API_KEY"']) {
      expect(obviousPrint(c, ['API_KEY']), c).not.toBeNull()
    }
    for (const c of ['npm run deploy', 'psql "$DATABASE_URL" -c "select 1"', 'env FOO=1 node x.js', 'curl -H @headers https://example.test', 'echo starting && node run.js', 'node -e "process.env.API_KEY"']) {
      expect(obviousPrint(c, ['API_KEY']), c).toBeNull()
    }
  })
})
