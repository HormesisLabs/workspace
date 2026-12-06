import { execFile, spawn } from 'child_process'
import { createHash } from 'crypto'
import { checkOutput, type SourceManifest, type SourceRun } from '../../../shared/widgets'
import { StringDecoder } from 'string_decoder'
import { redactSecrets, StreamRedactor } from '../secrets/redactor'
import { interpreterCommand, MISSING_INTERPRETER } from './interpreter'

/**
 * The sandboxed script runner (map-widgets lane 2). A source runs as ONE child
 * process: the interpreter + the script path as argv (no shell, so no
 * expansion or injection), cwd = the project root, and a MINIMAL environment —
 * PATH, HOME, LANG, TZ, TMPDIR and exactly the env NAMES the manifest lists,
 * with values from the user's own login environment. Nothing else from the
 * app's environment (API keys, tokens, HORMESIS_*) reaches the script.
 * Limits: a wall-clock timeout that kills the whole process group, and an
 * output cap that kills it the moment stdout passes the cap. stderr is kept
 * only as a bounded, redacted tail for the run log. Values are never logged.
 */

/** What the human approves: interpreter, script name + exact bytes, env NAMES, output kind. Any change → new approval. */
export function approvalHash(m: Pick<SourceManifest, 'interpreter' | 'script' | 'env' | 'output'>, scriptBytes: string | Buffer): string {
  const h = createHash('sha256')
  h.update(`${m.interpreter}\0${m.script}\0${[...m.env].sort().join(',')}\0${m.output}\0`)
  h.update(scriptBytes)
  return h.digest('hex')
}

export const BASE_ENV_NAMES = ['PATH', 'HOME', 'LANG', 'TZ', 'TMPDIR'] as const

/** The child's environment: base names + the manifest's names, from `source` (the user's login env), nothing else. */
export function sandboxEnv(names: string[], source: Record<string, string | undefined>): { env: Record<string, string>; missing: string[] } {
  const env: Record<string, string> = {}
  for (const k of BASE_ENV_NAMES) { const v = source[k]; if (typeof v === 'string') env[k] = v }
  const missing: string[] = []
  for (const k of names) { const v = source[k]; if (typeof v === 'string' && v.length) env[k] = v; else missing.push(k) }
  env.HORMESIS_WIDGET = '1'
  return { env, missing }
}

/** Redact anything that looks like a secret or a listed value from a log tail. */
export function redact(text: string, values: string[]): string {
  let out = text
  for (const v of values) if (v && v.length >= 6) out = out.split(v).join('«redacted»')
  return out
    .replace(/\b(sk|rk|pk)_(live|test)_[A-Za-z0-9]{8,}\b/g, '«redacted»')
    .replace(/\b(ghp|gho|github_pat|xox[abp])_[A-Za-z0-9_]{10,}\b/g, '«redacted»')
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '«email»')
    .replace(/\bBearer\s+[A-Za-z0-9._-]{12,}/gi, 'Bearer «redacted»')
}

export interface RunResult { run: SourceRun; data?: Record<string, unknown>; stderrTail: string }

export interface RunInput {
  manifest: SourceManifest
  scriptPath: string
  cwd: string
  projectId: string | null
  loginEnv: Record<string, string | undefined>
  now?: () => number
  /** Test seam. */
  spawnImpl?: typeof spawn
}

/**
 * Kill the script and everything it started. macOS/Linux: the process group (`detached` made the child its leader).
 * Windows has no process groups: `taskkill /T` walks the tree by parent pid; if it cannot run, the direct child still goes.
 */
export function killTree(child: { pid?: number; kill(signal?: NodeJS.Signals): boolean }, platform: NodeJS.Platform = process.platform, run: typeof execFile = execFile): void {
  if (platform === 'win32' && child.pid) {
    run('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }, (err) => { if (err) { try { child.kill() } catch { /* gone */ } } })
    return
  }
  try { if (child.pid) process.kill(-child.pid, 'SIGKILL') } catch { try { child.kill('SIGKILL') } catch { /* gone */ } }
}

/** One child process, the widget/monitor primitive: no shell, own process group, minimal env, timeout + output cap kill the group. */
export interface ProcessInput {
  interpreter: string
  scriptPath: string
  cwd: string
  env: Record<string, string>
  /** Written to the child's stdin, then closed (monitors); omitted = stdin ignored (widgets). */
  stdin?: string
  timeoutSec: number
  maxOutputKB: number
  /** Known values to redact from the stderr tail. */
  redactValues: string[]
  /**
   * 661: the run holds vault secrets. stderr goes through the secrets redactor AS A STREAM before anything is cut
   * (a tail cut from raw text could keep a value's end), and stdout is redacted whole before the caller parses it.
   */
  vaultRedaction?: boolean
  now?: () => number
  spawnImpl?: typeof spawn
  /** The process group id, for orphan reaping after a crash. */
  onSpawn?: (pid: number) => void
}

export interface ProcessResult { ok: boolean; startedAt: number; durationMs: number; bytes: number; stdout: string; error?: string; stderrTail: string }

export function runProcess(input: ProcessInput): Promise<ProcessResult> {
  const now = input.now ?? Date.now
  const started = now()
  const cap = input.maxOutputKB * 1024
  const done = (ok: boolean, bytes: number, stdout: string, error?: string, stderr = ''): ProcessResult =>
    ({ ok, startedAt: started, durationMs: now() - started, bytes, stdout: input.vaultRedaction ? redactSecrets(stdout) : stdout, ...(error ? { error } : {}), stderrTail: redact(stderr.slice(-800), input.redactValues) })
  return new Promise((resolve) => {
    const program = interpreterCommand(input.interpreter, input.env.PATH ?? '')
    if (!program) return resolve(done(false, 0, '', `could not start ${input.interpreter}: ${MISSING_INTERPRETER[input.interpreter] ?? 'not found'}`))
    let child
    try {
      child = (input.spawnImpl ?? spawn)(program.file, [...program.args, input.scriptPath], { cwd: input.cwd, env: input.env, shell: false, detached: true, windowsHide: true, stdio: [input.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
    } catch (err) {
      return resolve(done(false, 0, '', `could not start ${input.interpreter}: ${err instanceof Error ? err.message : String(err)}`))
    }
    if (child.pid) input.onSpawn?.(child.pid)
    const out: Buffer[] = []
    let bytes = 0
    let stderr = ''
    // 661: only redacted text is ever kept or cut.
    const errDecoder = new StringDecoder('utf8')
    const errRedactor = input.vaultRedaction ? new StreamRedactor() : null
    const keepErr = (text: string) => { stderr = (stderr + text).slice(-4000) }
    let settled = false
    let killedFor: string | null = null
    const kill = (why: string) => {
      if (killedFor) return
      killedFor = why
      killTree(child)
    }
    const timer = setTimeout(() => kill('timeout'), input.timeoutSec * 1000)
    child.stdout?.on('data', (b: Buffer) => { bytes += b.length; if (bytes > cap) kill('output too large'); else out.push(b) })
    child.stderr?.on('data', (b: Buffer) => { if (errRedactor) keepErr(errRedactor.push(errDecoder.write(b))); else keepErr(b.toString('utf8')) })
    if (input.stdin !== undefined && child.stdin) {
      child.stdin.on('error', () => { /* the script may exit without reading stdin */ })
      child.stdin.end(input.stdin)
    }
    const finish = (code: number | null, err?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (errRedactor) { keepErr(errRedactor.push(errDecoder.end())); keepErr(errRedactor.end()) }
      if (killedFor) return resolve(done(false, bytes, '', killedFor === 'timeout' ? `timeout after ${input.timeoutSec} s` : `output too large (> ${input.maxOutputKB} KB)`, stderr))
      if (err) return resolve(done(false, bytes, '', `could not start ${input.interpreter}: ${err.message}`, stderr))
      if (code !== 0) return resolve(done(false, bytes, '', `exit ${code}`, stderr))
      resolve(done(true, bytes, Buffer.concat(out).toString('utf8'), undefined, stderr))
    }
    child.on('error', (err: Error) => finish(null, err))
    child.on('close', (code: number | null) => finish(code))
  })
}

export async function runSource(input: RunInput): Promise<RunResult> {
  const now = input.now ?? Date.now
  const started = now()
  const m = input.manifest
  const { env, missing } = sandboxEnv(m.env, input.loginEnv)
  const values = m.env.map((k) => input.loginEnv[k] ?? '').filter(Boolean)
  const result = (ok: boolean, bytes: number, durationMs: number, error?: string, data?: Record<string, unknown>, stderrTail = ''): RunResult => ({
    run: { at: started, source: m.name, projectId: input.projectId, ok, durationMs, bytes, ...(error ? { error } : {}) },
    ...(data ? { data } : {}),
    stderrTail,
  })
  if (missing.length) return result(false, 0, now() - started, `env not set in your login environment: ${missing.join(', ')}`)
  const p = await runProcess({ interpreter: m.interpreter, scriptPath: input.scriptPath, cwd: input.cwd, env, timeoutSec: m.timeoutSec, maxOutputKB: m.maxOutputKB, redactValues: values, now, spawnImpl: input.spawnImpl })
  if (!p.ok) return result(false, p.bytes, p.durationMs, p.error, undefined, p.stderrTail)
  let parsed: unknown
  try { parsed = JSON.parse(p.stdout.trim()) } catch { return result(false, p.bytes, p.durationMs, 'invalid JSON on stdout', undefined, p.stderrTail) }
  const checked = checkOutput(m.output, parsed)
  if (!checked.ok) return result(false, p.bytes, p.durationMs, checked.error, undefined, p.stderrTail)
  return result(true, p.bytes, p.durationMs, undefined, checked.data, p.stderrTail)
}
