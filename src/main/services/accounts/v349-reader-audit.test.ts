// 349 verifier (Claude): audit the exact reader with fake `claude` binaries that record argv, cwd and env.
// Real spawn, no network, no credential: every fake prints a canned stream-json transcript.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readIdleUsage } from './idle-usage-reader'
import { UsageTokenCostError } from './idle-usage'

const login = vi.hoisted(() => ({ PATH: process.env.PATH }))
vi.mock('../login-env', () => ({ whenLoginEnvReady: async () => login }))
let dir = ''
const assistant = JSON.stringify({ type: 'assistant', local_command_run: { command: 'usage' }, usage_report: { rate_limits: { limits: [
  { kind: 'session', percent: 22, resets_at: '2027-01-15T09:00:00Z' }, { kind: 'weekly_all', percent: 60, resets_at: '2027-01-18T09:00:00Z' }] } } })
const result = (over: Record<string, unknown> = {}) => JSON.stringify({ type: 'result', is_error: false, total_cost_usd: 0, num_turns: 0,
  usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }, ...over })

function fake(name: string, body: string, shebang = '#!/bin/sh'): string {
  const p = join(dir, name)
  writeFileSync(p, `${shebang}\n${body}\n`)
  chmodSync(p, 0o755)
  return p
}
const recorder = (lines: string[]) => `printf '%s\\n' "$@" > "${'$'}{0}.argv"; pwd > "${'$'}{0}.cwd"; env > "${'$'}{0}.env"\n` +
  lines.map((l) => `printf '%s\\n' '${l}'`).join('\n')

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'v349-'))
  process.env.HORMESIS_API_PORT = '1'; process.env.HORMESIS_PANE_ID = 'x'; process.env.ANTHROPIC_API_KEY = 'fixture-not-a-key'
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 'fixture-not-a-token'; process.env.CLAUDE_CONFIG_DIR = '/someone/else'
})
afterAll(() => {
  delete process.env.HORMESIS_API_PORT; delete process.env.HORMESIS_PANE_ID; delete process.env.ANTHROPIC_API_KEY
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN; delete process.env.CLAUDE_CONFIG_DIR
  rmSync(dir, { recursive: true, force: true })
})

// These executable shebang fixtures exercise POSIX Finder/Dock launches.
describe.skipIf(process.platform === 'win32')('v349 reader audit', () => {
  it('spawns exactly the binary, in the given cwd, with only its own CLAUDE_CONFIG_DIR and no auth/HW env', async () => {
    const bin = fake('claude-ok', recorder([assistant, result()]))
    const phases: string[] = []
    const g = await readIdleUsage({ id: 'a', fingerprint: 'fp', configDir: '/own/dir' }, new AbortController().signal, dir, bin, (phase) => phases.push(phase))
    expect(phases).toEqual(['spawn', 'first-byte', 'gauge', 'zero-cost-result', 'exit'])
    expect(g).toMatchObject({ sevenDayUsed: 60, fiveHourUsed: 22 })
    const env = readFileSync(bin + '.env', 'utf8')
    const keys = env.split('\n').map((l) => l.split('=')[0]).filter(Boolean)
    writeFileSync(join(process.env.VD_OUT ?? dir, 'v349-reader-env-keys.txt'), keys.sort().join('\n') + '\n')
    expect(env).toContain('CLAUDE_CONFIG_DIR=/own/dir')
    expect(env).not.toMatch(/HORMESIS_|ANTHROPIC_|OAUTH|someone\/else/)
    expect(readFileSync(bin + '.cwd', 'utf8').trim()).toBe(realpathSync(dir))
    const argv = readFileSync(bin + '.argv', 'utf8').split('\n').filter(Boolean)
    writeFileSync(join(process.env.VD_OUT ?? dir, 'v349-reader-argv.txt'), argv.join('\n') + '\n')
    expect(argv).toEqual(expect.arrayContaining(['--print', '/usage', '--max-turns', '0', '--no-session-persistence', '--strict-mcp-config']))
  })

  it('default profile: CLAUDE_CONFIG_DIR is unset (provider default), never the inherited one', async () => {
    const bin = fake('claude-default', recorder([assistant, result()]))
    await readIdleUsage({ id: 'default', fingerprint: 'fp', configDir: null }, new AbortController().signal, dir, bin)
    expect(readFileSync(bin + '.env', 'utf8')).not.toContain('CLAUDE_CONFIG_DIR')
  })

  it('a transcript that spent tokens is a cost error, never a gauge', async () => {
    const bin = fake('claude-spent', recorder([assistant, result({ usage: { input_tokens: 5, output_tokens: 7 }, total_cost_usd: 0.01 })]))
    await expect(readIdleUsage({ id: 'a', fingerprint: 'fp', configDir: '/own' }, new AbortController().signal, dir, bin)).rejects.toBeInstanceOf(UsageTokenCostError)
  })

  it('a positive charge without token counts uses the hourly cost guard too', async () => {
    const bin = fake('claude-charge', recorder([assistant, result({ total_cost_usd: 0.01 })]))
    await expect(readIdleUsage({ id: 'a', fingerprint: 'fp', configDir: '/own' }, new AbortController().signal, dir, bin)).rejects.toBeInstanceOf(UsageTokenCostError)
  })

  it('missing result / is_error / nonzero exit / no structured rows are failures, never zero', async () => {
    for (const [name, lines, exit] of [
      ['claude-noresult', [assistant], 0], ['claude-iserror', [assistant, result({ is_error: true })], 0],
      ['claude-exit1', [assistant, result()], 1], ['claude-prose', ['{"type":"assistant","message":"60% used"}', result()], 0],
    ] as const) {
      const bin = fake(name, recorder([...lines]) + `\nexit ${exit}`)
      await expect(readIdleUsage({ id: 'a', fingerprint: 'fp', configDir: '/own' }, new AbortController().signal, dir, bin), name).rejects.toThrow()
    }
  })

  it('abort kills a hung child', async () => {
    const bin = fake('claude-hang', `echo $$ > "$0.pid"; exec sleep 30`)
    const ac = new AbortController()
    const p = readIdleUsage({ id: 'a', fingerprint: 'fp', configDir: '/own' }, ac.signal, dir, bin)
    for (let i = 0; i < 50 && !existsSync(bin + '.pid'); i++) await new Promise((r) => setTimeout(r, 20))
    const pid = Number(readFileSync(bin + '.pid', 'utf8'))
    ac.abort()
    await expect(p).rejects.toThrow()
    await new Promise((r) => setTimeout(r, 100))
    expect(() => process.kill(pid, 0)).toThrow()
  })

  it('F1: a script-installed CLI (#!/usr/bin/env node) works when the app was launched from Finder/Dock (PATH=/usr/bin:/bin)', async () => {
    const bin = fake('claude-node', `console.log(${JSON.stringify(assistant)}); console.log(${JSON.stringify(result())})`, '#!/usr/bin/env node')
    const saved = process.env.PATH
    process.env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin' // what a Dock launch gives the main process (agent-adapters/index.ts comment)
    try {
      await expect(readIdleUsage({ id: 'a', fingerprint: 'fp', configDir: '/own' }, new AbortController().signal, dir, bin)).resolves.toMatchObject({ sevenDayUsed: 60 })
    } finally { process.env.PATH = saved }
  })
})
