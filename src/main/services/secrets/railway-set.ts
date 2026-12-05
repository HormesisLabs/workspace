import { spawn as nodeSpawn } from 'node:child_process'
import { OutputSink, type SpawnFn } from './exec'

/**
 * 306: set a Railway variable with the value on STDIN only.
 *
 * Measured on Railway CLI 4.65.0 (`railway variable set --help`): `railway variable set KEY --stdin` reads the
 * value from stdin ("only with single KEY"). argv therefore holds the key, flags and target names — never the
 * value. `--json` / `--kv` are never passed: the CLI documents that they print raw values. Whatever it prints
 * anyway is redacted before it is returned.
 */

export const RAILWAY_TARGET_RE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,99}$/

export interface RailwaySetInput {
  key: string
  value: string
  cwd: string
  env: Record<string, string>
  service?: string
  environment?: string
  skipDeploys?: boolean
  timeoutMs?: number
  spawn?: SpawnFn
}

export interface RailwaySetResult {
  ok: boolean
  exitCode: number | null
  output: string
  error?: string
}

export function railwayArgs(input: Pick<RailwaySetInput, 'key' | 'service' | 'environment' | 'skipDeploys'>): string[] {
  return [
    'variable', 'set', input.key, '--stdin',
    ...(input.service ? ['--service', input.service] : []),
    ...(input.environment ? ['--environment', input.environment] : []),
    ...(input.skipDeploys ? ['--skip-deploys'] : []),
  ]
}

export function railwaySetVariable(input: RailwaySetInput): Promise<RailwaySetResult> {
  for (const [what, v] of [['service', input.service], ['environment', input.environment]] as const) {
    if (v !== undefined && !RAILWAY_TARGET_RE.test(v)) return Promise.resolve({ ok: false, exitCode: null, output: '', error: `invalid Railway ${what} name` })
  }
  const spawn = input.spawn ?? nodeSpawn
  return new Promise((resolve) => {
    // r3 (F7): the same stream redaction and after-redaction cap as exec.
    const sink = new OutputSink(8_000)
    let settled = false
    const done = (r: RailwaySetResult) => { if (!settled) { settled = true; resolve(r) } }
    let child: ReturnType<SpawnFn>
    try {
      child = spawn('railway', railwayArgs(input), { cwd: input.cwd, env: input.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    } catch (e) {
      return done({ ok: false, exitCode: null, output: '', error: `could not start the Railway CLI: ${e instanceof Error ? e.message : String(e)}` })
    }
    child.stdout?.on('data', (c: Buffer) => sink.push(c))
    child.stderr?.on('data', (c: Buffer) => sink.push(c))
    const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* gone */ } }, input.timeoutMs ?? 60_000)
    child.on('error', (e: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      done({ ok: false, exitCode: null, output: '', error: e.code === 'ENOENT' ? 'the Railway CLI (railway) is not installed or not on PATH' : `could not start the Railway CLI: ${e.message}` })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      const output = sink.end().text
      done({ ok: code === 0, exitCode: code, output, ...(code === 0 ? {} : { error: 'the Railway CLI failed; see output' }) })
    })
    child.stdin?.on('error', () => undefined) // EPIPE when the CLI exits early: reported through 'close'
    child.stdin?.end(input.value)
  })
}
