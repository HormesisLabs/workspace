import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { railwayArgs, railwaySetVariable } from './railway-set'
import type { SpawnFn } from './exec'
import { addSecretForRedaction, resetRedactorForTest } from './redactor'

const FAKE = 'fake-sk-TEST-0000-NOT-REAL'

beforeEach(() => addSecretForRedaction('API_KEY', FAKE))
afterEach(() => resetRedactorForTest())

/** A fake `railway` that records argv and stdin, then echoes the value back (as a careless CLI might). */
function fakeRailway(seen: { file?: string; args?: readonly string[]; stdin?: string; env?: unknown }, opts: { code?: number; enoent?: boolean } = {}): SpawnFn {
  return ((file: string, args: readonly string[], o: { env?: unknown }) => {
    seen.file = file; seen.args = args; seen.env = o.env
    const child = new EventEmitter() as EventEmitter & { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough; kill: () => boolean }
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => true
    if (opts.enoent) { setTimeout(() => child.emit('error', Object.assign(new Error('spawn railway ENOENT'), { code: 'ENOENT' })), 1); return child }
    const chunks: Buffer[] = []
    child.stdin.on('data', (c: Buffer) => chunks.push(c))
    child.stdin.on('end', () => {
      seen.stdin = Buffer.concat(chunks).toString('utf8')
      child.stdout.write(`Set API_KEY=${seen.stdin}\n`)
      child.stdout.end(); child.stderr.end()
      setTimeout(() => child.emit('close', opts.code ?? 0), 1)
    })
    return child
  }) as unknown as SpawnFn
}

describe('306 Railway destination: stdin only', () => {
  it('passes the value on stdin, never argv or env, and redacts what the CLI prints', async () => {
    const seen: Parameters<typeof fakeRailway>[0] = {}
    const r = await railwaySetVariable({ key: 'API_KEY', value: FAKE, cwd: '/tmp', env: { PATH: '/bin' }, service: 'api', environment: 'production', skipDeploys: true, spawn: fakeRailway(seen) })
    expect(seen.file).toBe('railway')
    expect(seen.args).toEqual(['variable', 'set', 'API_KEY', '--stdin', '--service', 'api', '--environment', 'production', '--skip-deploys'])
    expect(JSON.stringify(seen.args)).not.toContain(FAKE)
    expect(JSON.stringify(seen.env)).not.toContain(FAKE)
    expect(seen.stdin).toBe(FAKE)
    expect(r).toEqual({ ok: true, exitCode: 0, output: 'Set API_KEY=[secret:API_KEY]\n' })
  })

  it('never asks for --json or --kv (they print raw values)', () => {
    const args = railwayArgs({ key: 'K', service: 's', environment: 'e', skipDeploys: true })
    expect(args).not.toContain('--json')
    expect(args).not.toContain('--kv')
  })

  it('rejects option-shaped targets and reports a missing CLI plainly', async () => {
    expect(await railwaySetVariable({ key: 'K', value: FAKE, cwd: '/tmp', env: {}, service: '--kv', spawn: fakeRailway({}) })).toMatchObject({ ok: false, error: 'invalid Railway service name' })
    const r = await railwaySetVariable({ key: 'K', value: FAKE, cwd: '/tmp', env: {}, spawn: fakeRailway({}, { enoent: true }) })
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/not installed/) })
  })

  it('a failing CLI is a failure, with redacted output', async () => {
    const r = await railwaySetVariable({ key: 'API_KEY', value: FAKE, cwd: '/tmp', env: {}, spawn: fakeRailway({}, { code: 1 }) })
    expect(r).toMatchObject({ ok: false, exitCode: 1 })
    expect(JSON.stringify(r)).not.toContain(FAKE)
  })
})
