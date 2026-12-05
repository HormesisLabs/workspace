import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { parseSourceManifest, checkOutput, crossedThresholds, type SourceManifest } from '../../../shared/widgets'
import { approvalHash, redact, runSource, sandboxEnv } from './runner'

/** The sandboxed runner against REAL child processes (node), plus the pure manifest / output rules. */

let dir = ''
const m = (over: Partial<SourceManifest> = {}): SourceManifest => ({ name: 's', title: 's', script: 's.mjs', interpreter: process.execPath, intervalSec: 60, env: [], output: 'metric', timeoutSec: 5, maxOutputKB: 64, ...over })
const script = (name: string, body: string) => { const p = join(dir, name); writeFileSync(p, body); return p }
const LOGIN = { PATH: process.env.PATH, HOME: '/home/x', STRIPE_API_KEY: 'sk_' + 'live_ABCDEFGHIJKLMNOP123', GITHUB_TOKEN: 'gh' + 'p_shouldneverleak000000', HORMESIS_API_KEY: 'hk-secret' }

beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'hw-widget-run-')) })
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('manifest', () => {
  it('parses a good manifest; refuses paths, bad env names, values, bad intervals and a name/file mismatch', () => {
    expect(parseSourceManifest({ name: 'stripe-mrr', script: 'stripe-mrr.mjs', intervalSec: 300, env: ['STRIPE_API_KEY'], output: 'metric' }, 'stripe-mrr')).toEqual({ ok: true, manifest: { name: 'stripe-mrr', title: 'stripe-mrr', script: 'stripe-mrr.mjs', interpreter: 'node', intervalSec: 300, env: ['STRIPE_API_KEY'], output: 'metric', timeoutSec: 20, maxOutputKB: 64 } })
    const bad = parseSourceManifest({ name: 'x', script: '../evil.sh', intervalSec: 5, env: { STRIPE_API_KEY: 'sk_' + 'live_x' }, output: 'html', timeoutSec: 600 }, 'y')
    expect(bad.ok).toBe(false)
    const errs = (bad as { errors: string[] }).errors.join(' | ')
    for (const e of [/must match the file name "y\.json"/, /no path/, /intervalSec: 30–86400/, /NAMES only; values stay in your environment/, /output: one of/, /timeoutSec: 1–60/]) expect(errs).toMatch(e)
    expect((parseSourceManifest({ script: 'a.rb', intervalSec: 60, output: 'json' }, 'a') as { errors: string[] }).errors.join()).toMatch(/extension must be one of/)
    expect((parseSourceManifest({ script: 'a.sh', intervalSec: 60, output: 'json', env: ['lower', 'OK_1'] }, 'a') as { errors: string[] }).errors.join()).toMatch(/"lower" is not an env var NAME/)
  })

  it('the approval hash changes with the script bytes, env names, interpreter or output — not with the interval', () => {
    const base = m(); const h = approvalHash(base, 'x')
    expect(approvalHash(base, 'x ')).not.toBe(h)
    expect(approvalHash({ ...base, env: ['A'] }, 'x')).not.toBe(h)
    expect(approvalHash({ ...base, output: 'json' }, 'x')).not.toBe(h)
    expect(approvalHash({ ...base, interpreter: 'sh' }, 'x')).not.toBe(h)
    expect(approvalHash({ ...base, intervalSec: 999, timeoutSec: 1 } as SourceManifest, 'x')).toBe(h)
    expect(approvalHash({ ...base, env: ['B', 'A'] }, 'x')).toBe(approvalHash({ ...base, env: ['A', 'B'] }, 'x'))
  })

  it('output schemas and thresholds', () => {
    expect(checkOutput('metric', { value: 4210, delta: 3.1, unit: '€', series: [1, 2], extra: 'dropped' })).toEqual({ ok: true, data: { value: 4210, delta: 3.1, unit: '€', series: [1, 2] } })
    expect(checkOutput('metric', { value: '4210' })).toMatchObject({ ok: false })
    expect(checkOutput('chart', { series: [{ name: 'a', points: [[1, 2], ['mon', 3]] }] }).ok).toBe(true)
    expect(checkOutput('chart', { series: [{ points: [[1, 'x']] }] }).ok).toBe(false)
    expect(checkOutput('table', { columns: ['a'], rows: [[1]] }).ok).toBe(true)
    expect(checkOutput('table', { columns: 'a', rows: [] }).ok).toBe(false)
    expect(checkOutput('json', [1]).ok).toBe(false)
    expect(crossedThresholds({ value: 90, delta: -12 }, [{ field: 'delta', op: '<', at: -10 }, { field: 'value', op: '>', at: 100 }])).toEqual([{ field: 'delta', op: '<', at: -10 }])
  })
})

describe('sandboxed run (real child processes)', () => {
  it('only the base env + the listed names reach the script; the app\'s other secrets do not', async () => {
    const p = script('env.mjs', "const k = Object.keys(process.env).filter(n => n !== '__CF_USER_TEXT_ENCODING').sort(); console.log(JSON.stringify({ value: k.length, label: k.join(','), has: !!process.env.STRIPE_API_KEY }))")
    const r = await runSource({ manifest: m({ env: ['STRIPE_API_KEY'], output: 'json' }), scriptPath: p, cwd: dir, projectId: 'hw', loginEnv: LOGIN })
    expect(r.run.ok).toBe(true)
    expect(String(r.data!.label).split(',')).toEqual(['HOME', 'HORMESIS_WIDGET', 'PATH', 'STRIPE_API_KEY'])
    expect(r.data!.has).toBe(true)
    expect(sandboxEnv(['GITHUB_TOKEN'], {}).missing).toEqual(['GITHUB_TOKEN'])
  })

  it('a missing env name fails before spawning; stdout is validated; a non-zero exit is an error with a redacted stderr tail', async () => {
    const ok = script('ok.mjs', "console.log(JSON.stringify({ value: 4210, delta: 3.1, unit: '€' }))")
    expect((await runSource({ manifest: m({ env: ['NOT_SET_ANYWHERE'] }), scriptPath: ok, cwd: dir, projectId: 'hw', loginEnv: LOGIN })).run).toMatchObject({ ok: false, error: 'env not set in your login environment: NOT_SET_ANYWHERE' })
    expect((await runSource({ manifest: m(), scriptPath: ok, cwd: dir, projectId: 'hw', loginEnv: LOGIN })).data).toEqual({ value: 4210, delta: 3.1, unit: '€' })
    const notJson = script('nj.mjs', "console.log('MRR is 4210')")
    expect((await runSource({ manifest: m(), scriptPath: notJson, cwd: dir, projectId: 'hw', loginEnv: LOGIN })).run.error).toBe('invalid JSON on stdout')
    const badShape = script('bs.mjs', "console.log(JSON.stringify({ total: 1 }))")
    expect((await runSource({ manifest: m(), scriptPath: badShape, cwd: dir, projectId: 'hw', loginEnv: LOGIN })).run.error).toBe('metric: `value` must be a number')
    const fail = script('fail.mjs', "console.error('auth failed for ' + process.env.STRIPE_API_KEY + ' (me@example.com)'); process.exit(3)")
    const r = await runSource({ manifest: m({ env: ['STRIPE_API_KEY'] }), scriptPath: fail, cwd: dir, projectId: 'hw', loginEnv: LOGIN })
    expect(r.run).toMatchObject({ ok: false, error: 'exit 3' })
    expect(r.stderrTail).toBe('auth failed for «redacted» («email»)\n')
    expect(JSON.stringify(r)).not.toContain('sk_' + 'live_ABCDEFGHIJKLMNOP123')
  })

  it('timeout kills the process group; the output cap kills a flood', async () => {
    const hang = script('hang.mjs', "setInterval(() => {}, 1000)")
    const t = await runSource({ manifest: m({ timeoutSec: 1 }), scriptPath: hang, cwd: dir, projectId: 'hw', loginEnv: LOGIN })
    expect(t.run).toMatchObject({ ok: false, error: 'timeout after 1 s' })
    expect(t.run.durationMs).toBeLessThan(4000)
    const flood = script('flood.mjs', "const s = 'x'.repeat(65536); for (let i = 0; i < 64; i++) process.stdout.write(s)")
    const f = await runSource({ manifest: m({ maxOutputKB: 16, output: 'json' }), scriptPath: flood, cwd: dir, projectId: 'hw', loginEnv: LOGIN })
    expect(f.run).toMatchObject({ ok: false, error: 'output too large (> 16 KB)' })
  })

  it('redact masks listed values, key shapes and emails', () => {
    expect(redact('k=sk_' + 'live_ABCDEFGHIJ1234 tok gh' + 'p_abcdefghijklmn o@x.io Bearer abcdefghijklmnop secretvalue', ['secretvalue'])).toBe('k=«redacted» tok «redacted» «email» Bearer «redacted» «redacted»')
  })
})
