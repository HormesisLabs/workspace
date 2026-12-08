import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { spawn, spawnSync } from 'child_process'
import { createServer, type Server } from 'http'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { AddressInfo } from 'net'
import { claudeStatusLineScript } from './claude-statusline-script'
import { hermeticEnv } from '../../shared/hermetic-env'

/**
 * Runs the GENERATED script under real Node, the way Claude Code does: JSON on
 * stdin, status line on stdout. A local HTTP server stands in for Workspace.
 */
const DIR = mkdtempSync(join(tmpdir(), 'hw-statusline-script-'))
const KEY = join(DIR, 'api-key')
const STATE = join(DIR, 'state.json')
const USER_SCRIPT = join(DIR, 'user-statusline.js')
writeFileSync(KEY, 'test-key\n')
// A user's own status line: reads stdin, prints ANSI + multi-line, writes stderr, exits 3.
writeFileSync(USER_SCRIPT, `
let s = ''; process.stdin.on('data', c => s += c); process.stdin.on('end', () => {
  let model = 'none'; try { model = JSON.parse(s).model.display_name } catch {}
  process.stdout.write('\\u001b[32m[' + model + ']\\u001b[0m bytes=' + Buffer.byteLength(s) + '\\nline two  \\n');
  process.stderr.write('user-stderr');
  process.exitCode = Number(process.env.USER_EXIT || 0);
});`)
const USER_COMMAND = `${JSON.stringify(process.execPath)} ${JSON.stringify(USER_SCRIPT)}`

interface Received { headers: Record<string, string | string[] | undefined>; body: string }
let received: Received[] = []
let server: Server
let port = 0
let mode: 'ok' | 'hang' = 'ok'

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = ''
    req.on('data', c => body += c)
    req.on('end', () => {
      received.push({ headers: req.headers, body })
      if (mode === 'ok') res.end('{"ok":true}')
      // 'hang': never respond
    })
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  port = (server.address() as AddressInfo).port
})
afterAll(async () => {
  server.closeAllConnections()
  await new Promise(r => server.close(r))
  rmSync(DIR, { recursive: true, force: true })
})
afterEach(() => { received = []; mode = 'ok'; rmSync(STATE, { force: true }) })

function scriptFor(p: number): string {
  const path = join(DIR, `statusline-${p}.js`)
  writeFileSync(path, claudeStatusLineScript(KEY, p, STATE))
  return path
}

function chain(command: string | null): void {
  writeFileSync(STATE, JSON.stringify({ version: 1, prior: { kind: 'absent' }, chainCommand: command }))
}

function run(input: string | Buffer, p = port, env: NodeJS.ProcessEnv = {}): Promise<{ stdout: Buffer; stderr: string; code: number | null; ms: number }> {
  const started = Date.now()
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [scriptFor(p)], { env: hermeticEnv(process.env, env) })
    const out: Buffer[] = []
    let err = ''
    child.stdout.on('data', c => out.push(c))
    child.stderr.on('data', c => err += c)
    child.on('close', code => resolve({ stdout: Buffer.concat(out), stderr: err, code, ms: Date.now() - started }))
    child.stdin.end(input)
  })
}

const INPUT = JSON.stringify({
  session_id: 'sess-1',
  transcript_path: '/Users/me/.claude/projects/x/sess-1.jsonl',
  cwd: '/Users/me/secret-project',
  model: { id: 'claude-opus-5', display_name: 'Opus' },
  workspace: { current_dir: '/Users/me/secret-project' },
  cost: { total_cost_usd: 1.23 },
  prompt: 'do not leak me',
  rate_limits: {
    five_hour: { used_percentage: 23.5, resets_at: 1738425600 },
    seven_day: { used_percentage: 41.2, resets_at: 1738857600 },
    spend_limit: { used_percentage: 120, resets_at: 1740787200 },
  },
})

describe('claude statusline script', () => {
  it('254: stamps the reporting config directory, independently of the conversation and pane', async () => {
    const { createHash } = await import('node:crypto')
    const { resolve } = await import('node:path')
    const key = (dir: string) => createHash('sha256').update(resolve(dir)).digest('hex')
    await run(INPUT, port, { CLAUDE_CONFIG_DIR: join(DIR, 'old') })
    await run(INPUT, port, { CLAUDE_CONFIG_DIR: join(DIR, 'new') })
    expect(received.map(x => JSON.parse(x.body).accountKey)).toEqual([key(join(DIR, 'old')), key(join(DIR, 'new'))])
    expect(received.every(x => !x.body.includes(DIR))).toBe(true)
  })

  it('posts only the numeric windows, session id and timestamp, with the bearer key', async () => {
    const before = Date.now()
    const r = await run(INPUT)
    expect(r.code).toBe(0)
    expect(received).toHaveLength(1)
    expect(received[0].headers.authorization).toBe('Bearer test-key')
    const body = JSON.parse(received[0].body)
    expect(Object.keys(body).sort()).toEqual(['accountKey', 'observedAt', 'sessionId', 'windows'])
    expect(body.sessionId).toBe('sess-1')
    expect(body.observedAt).toBeGreaterThanOrEqual(before)
    expect(body.windows).toEqual({
      fiveHour: { usedPercentage: 23.5, resetsAt: 1738425600 },
      sevenDay: { usedPercentage: 41.2, resetsAt: 1738857600 },
    })
    for (const secret of ['secret-project', 'do not leak', 'Opus', 'cost', 'transcript', 'spend']) expect(received[0].body).not.toContain(secret)
  })

  it('191: forwards the context window Claude Code reports — numbers and the session id only — to its own route', async () => {
    const input = JSON.stringify({ ...JSON.parse(INPUT), context_window: { total_input_tokens: 412_000, context_window_size: 1_000_000, used_percentage: 41.2, remaining_percentage: 58.8, current_usage: { input_tokens: 3 } } })
    const r = await run(input)
    expect(r.code).toBe(0)
    expect(received).toHaveLength(2)
    const ctx = received.find((x) => JSON.parse(x.body).contextWindowSize !== undefined)!
    expect(ctx.headers.authorization).toBe('Bearer test-key')
    expect(JSON.parse(ctx.body)).toEqual({ sessionId: 'sess-1', contextWindowSize: 1_000_000, usedPercentage: 41.2 })
    for (const secret of ['secret-project', 'do not leak', 'Opus', 'cost', 'transcript', '412000']) expect(ctx.body).not.toContain(secret)
    // no rate limits: the window is still reported; a malformed window is not
    received = []
    await run(JSON.stringify({ session_id: 's', context_window: { context_window_size: 200_000 } }))
    expect(received.map((x) => JSON.parse(x.body))).toEqual([{ sessionId: 's', contextWindowSize: 200_000 }])
    received = []
    await run(JSON.stringify({ session_id: 's', context_window: { context_window_size: '1000000' } }))
    expect(received).toHaveLength(0)
  })

  it('chains the user statusLine: identical stdout bytes, stderr and exit code', async () => {
    chain(USER_COMMAND)
    const direct = spawnSync(USER_COMMAND, { shell: true, input: INPUT, env: hermeticEnv(process.env, { USER_EXIT: '3' }) })
    const r = await run(INPUT, port, { USER_EXIT: '3' })
    expect(direct.stdout.length).toBeGreaterThan(0)
    expect(r.stdout.equals(direct.stdout)).toBe(true)
    expect(r.stdout.toString()).toContain('[32m[Opus][0m bytes=')
    expect(r.stderr).toBe('user-stderr')
    expect(r.code).toBe(3)
    expect(received).toHaveLength(1)
  })

  it('prints nothing and exits 0 when there is no user statusLine', async () => {
    const r = await run(INPUT)
    expect(r.stdout.length).toBe(0)
    expect(r.code).toBe(0)
  })

  it('never chains to itself', async () => {
    chain(`node /x/claude-statusline.js # hormesis-workspace-statusline`)
    const r = await run(INPUT)
    expect(r.stdout.length).toBe(0)
    expect(r.code).toBe(0)
  })

  it('missing rate_limits: no request, user output unchanged', async () => {
    chain(USER_COMMAND)
    const input = JSON.stringify({ session_id: 'sess-1', model: { display_name: 'Sonnet' } })
    const direct = spawnSync(USER_COMMAND, { shell: true, input, env: hermeticEnv(process.env) })
    const r = await run(input)
    expect(received).toHaveLength(0)
    expect(r.stdout.equals(direct.stdout)).toBe(true)
  })

  it('drops out-of-range or non-numeric windows, posts the valid one', async () => {
    await run(JSON.stringify({ session_id: 's', rate_limits: { five_hour: { used_percentage: '50', resets_at: 1 }, seven_day: { used_percentage: 12, resets_at: 1.5 } } }))
    expect(JSON.parse(received[0].body).windows).toEqual({ sevenDay: { usedPercentage: 12, resetsAt: null } })
    received = []
    await run(JSON.stringify({ session_id: 's', rate_limits: { five_hour: { used_percentage: 101 } } }))
    expect(received).toHaveLength(0)
  })

  it('malformed input: no request, the raw bytes still reach the user command', async () => {
    chain(USER_COMMAND)
    const raw = Buffer.from('{not json ÿ')
    const direct = spawnSync(USER_COMMAND, { shell: true, input: raw, env: hermeticEnv(process.env) })
    const r = await run(raw)
    expect(received).toHaveLength(0)
    expect(r.stdout.equals(direct.stdout)).toBe(true)
    const empty = await run('')
    expect(received).toHaveLength(0)
    expect(empty.code).toBe(0)
  })

  it('API down (connection refused): still prints and exits promptly', async () => {
    const closed = createServer()
    await new Promise<void>(r => closed.listen(0, '127.0.0.1', r))
    const deadPort = (closed.address() as AddressInfo).port
    await new Promise(r => closed.close(r))
    chain(USER_COMMAND)
    const r = await run(INPUT, deadPort)
    expect(r.stdout.toString()).toContain('[Opus]')
    expect(r.code).toBe(0)
    expect(r.ms).toBeLessThan(2000)
  })

  it('API wedged (accepts, never answers): bounded by the short timeout', async () => {
    mode = 'hang'
    chain(USER_COMMAND)
    const r = await run(INPUT)
    expect(received).toHaveLength(1)
    expect(r.stdout.toString()).toContain('[Opus]')
    expect(r.code).toBe(0)
    // node startup + 300 ms post timeout; generous for loaded CI machines
    expect(r.ms).toBeGreaterThanOrEqual(300)
    expect(r.ms).toBeLessThan(2500)
  })

  it('cancelled by Claude Code (SIGTERM): the chained command is killed too', async () => {
    const pidFile = join(DIR, 'slow.pid')
    const slow = join(DIR, 'slow.js')
    writeFileSync(slow, `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 30000)`)
    chain(`${JSON.stringify(process.execPath)} ${JSON.stringify(slow)}`)
    const child = spawn(process.execPath, [scriptFor(port)], { env: hermeticEnv(process.env) })
    child.stdin.end(INPUT)
    const { existsSync, readFileSync } = await import('fs')
    const deadline = Date.now() + 5000
    while (!existsSync(pidFile) && Date.now() < deadline) await new Promise(r => setTimeout(r, 25))
    const pid = Number(readFileSync(pidFile, 'utf8'))
    const closed = new Promise(r => child.on('close', r))
    child.kill('SIGTERM')
    await closed
    const alive = () => { try { process.kill(pid, 0); return true } catch { return false } }
    const until = Date.now() + 2000
    while (alive() && Date.now() < until) await new Promise(r => setTimeout(r, 25))
    expect(alive()).toBe(false)
  })

  /**
   * #41: Claude Code runs the chained command through `/bin/sh -c`. bash execs a lone simple command in place, so
   * the shell pid IS the command and killing it was enough. dash (Debian's and Ubuntu's /bin/sh) forks instead,
   * and so does bash for a compound command: SIGTERM then killed only the shell and orphaned the command. Each case
   * names its shell explicitly, so every CI host covers both whatever its own /bin/sh is.
   */
  const hasDash = (() => {
    if (process.platform === 'win32') return false // no sh to ask on Windows (windows-test-exec guard)
    return spawnSync('sh', ['-c', 'command -v dash'], { env: hermeticEnv(process.env) }).status === 0
  })()
  const shellCases = [
    { shell: 'dash', body: (cmd: string) => cmd, skip: !hasDash, why: 'a lone command: the Debian and Ubuntu /bin/sh shape' },
    { shell: 'bash', body: (cmd: string) => `${cmd}; true`, skip: false, why: 'a compound command, which bash also forks' },
  ]
  for (const c of shellCases) {
    // dash is skipped only where it is not installed (macOS, most non-Debian distros); bash always runs.
    it.skipIf(c.skip)(`#41 on Linux, SIGTERM kills a chained command run by ${c.shell} (${c.why})`, async () => {
      const pidFile = join(DIR, `slow-${c.shell}.pid`)
      const slow = join(DIR, `slow-${c.shell}.js`)
      rmSync(pidFile, { force: true }) // a retry must not read the previous attempt's pid
      writeFileSync(slow, `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 30000)`)
      const inner = c.body(`${JSON.stringify(process.execPath)} ${JSON.stringify(slow)}`)
      chain(`${c.shell} -c '${inner}'`)
      const path = join(DIR, `statusline-linux-${c.shell}.js`)
      writeFileSync(path, claudeStatusLineScript(KEY, port, STATE, 'linux'))
      // stderr not inherited: an orphan holding our pipe open would hang the wait below instead of failing the assertion.
      const child = spawn(process.execPath, [path], { env: hermeticEnv(process.env), stdio: ['pipe', 'ignore', 'ignore'] })
      child.stdin!.end(INPUT)
      const { existsSync, readFileSync } = await import('fs')
      const deadline = Date.now() + 5000
      while (!existsSync(pidFile) && Date.now() < deadline) await new Promise(r => setTimeout(r, 25))
      const pid = Number(readFileSync(pidFile, 'utf8'))
      const alive = () => { try { process.kill(pid, 0); return true } catch { return false } }
      try {
        expect(alive()).toBe(true) // positive control: a dead pid would make the final check pass vacuously
        const exited = new Promise(r => child.on('exit', r))
        child.kill('SIGTERM')
        await exited
        const until = Date.now() + 2000
        while (alive() && Date.now() < until) await new Promise(r => setTimeout(r, 25))
        expect(alive()).toBe(false)
      } finally {
        try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
      }
    })
  }

  it('#41 the descendant sweep is Linux-only: macOS and Windows scripts keep killing just the shell child', () => {
    const linux = claudeStatusLineScript(KEY, port, STATE, 'linux')
    expect(linux).toContain('killTree')
    for (const platform of ['darwin', 'win32'] as const) {
      const other = claudeStatusLineScript(KEY, port, STATE, platform)
      expect(other).not.toContain('killTree')
      expect(other).toContain('try { child.kill(sig); } catch (e) {}')
    }
  })

  it('missing api key: no request, output unaffected', async () => {
    chain(USER_COMMAND)
    const path = join(DIR, 'nokey.js')
    writeFileSync(path, claudeStatusLineScript(join(DIR, 'missing-key'), port, STATE))
    const r = spawnSync(process.execPath, [path], { input: INPUT, env: hermeticEnv(process.env) })
    expect(received).toHaveLength(0)
    expect(r.stdout.toString()).toContain('[Opus]')
  })
})
