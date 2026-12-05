import { spawn as nodeSpawn, spawnSync, type SpawnOptions, type ChildProcess } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { redactSecrets, StreamRedactor } from './redactor'
import { EXEC_SUPERVISOR } from './exec-supervisor'
import { planSecretFiles, prepareSecretFilesRoot, removeSecretFiles, secretFilesRootFor, writeSecretFiles } from './secret-files'

/**
 * 306: run ONE command with secrets as env vars of that child only.
 *
 * The value is never in HW's argv: the child is `/bin/sh -c <command>` (`cmd.exe /d /s /c` on Windows) and the
 * command is the agent's text, which holds names, not values. What the agent's command does with `$NAME` is its
 * own (DESIGN.md: it can print it, send it, or expand it into a grandchild's argv). Output is capped and
 * redacted before anyone sees it.
 */

export type SpawnFn = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess

export interface ExecInput {
  command: string
  cwd: string
  /** The base environment (login env, HORMESIS_* already removed by the caller). */
  env: Record<string, string>
  secrets: Record<string, string>
  timeoutMs: number
  maxOutputBytes?: number
  spawn?: SpawnFn
  platform?: NodeJS.Platform
  signal?: AbortSignal
  /** Use an IPC watchdog so app death cannot strand the command. */
  supervised?: boolean
  onSpawn?(pid: number): void
  onCommandPid?(pid: number): void
  /** 587: file secrets: each NAME gets a private copy (0600 in a 0700 folder) and `$NAME` is its path. The copies live
   *  exactly as long as this command: removed when it ends, is killed, or Workspace dies (the watchdog removes them). */
  files?: Record<string, { fileName: string; bytes: Buffer }>
  /** 587: the private root for those copies (host: secretFilesRootFor(userData)). */
  filesRoot?: string
}

export interface ExecResult {
  exitCode: number | null
  signal: string | null
  timedOut: boolean
  stdout: string
  stderr: string
  truncated: boolean
  /** Occurrences of a stored value replaced in stdout + stderr. */
  redacted: number
  durationMs: number
  killReason?: string | null
  cleanupOutcome?: 'signal-sent' | 'already-gone' | 'failed' | 'pid-unavailable'
  /** 587: the temporary copies of file secrets, once the command ended: removed, or not (then said loudly). */
  secretFiles?: 'removed' | 'remove-failed'
}

export const EXEC_MAX_OUTPUT = 64 * 1024
export const EXEC_DEFAULT_TIMEOUT_MS = 120_000
export const EXEC_MAX_TIMEOUT_MS = 600_000

/** Environment keys never passed to a secrets child: the agent API identity (a child must not post to HW as its pane). */
export function baseEnvForExec(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) if (typeof v === 'string' && !k.startsWith('HORMESIS_')) out[k] = v
  return out
}

/**
 * A speed bump for the ACCIDENTAL print, not a guarantee: commands that dump the whole environment, or echo /
 * printenv a requested name. Returns why, or null.
 */
export function obviousPrint(command: string, names: string[]): string | null {
  const c = command.replace(/\s+/g, ' ')
  if (/(^|[;&|(]\s*|\b(sudo|exec|command)\s+)(printenv|env|set|export\s+-p|declare\s+-[a-z]*p[a-z]*|compgen\s+-[ve])\s*($|[;&|)>])/.test(c)) {
    return 'it prints the whole environment, secrets included'
  }
  for (const name of names) {
    const ref = `\\$(\\{${name}[}:#%/]|${name}\\b)`
    if (new RegExp(`\\bprintenv\\s+(\\S+\\s+)*${name}\\b`).test(c)) return `it prints $${name}`
    if (new RegExp(`(^|[;&|(]\\s*)(echo|printf)\\b[^;&|]*${ref}`).test(c)) return `it prints $${name}`
  }
  return null
}

export function runWithSecrets(input: ExecInput): Promise<ExecResult> {
  const spawn = input.spawn ?? nodeSpawn
  const platform = input.platform ?? process.platform
  const max = input.maxOutputBytes ?? EXEC_MAX_OUTPUT
  const started = Date.now()
  const [file, args] = input.supervised ? [process.execPath, ['-e', EXEC_SUPERVISOR]] : platform === 'win32'
    ? [input.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', input.command]]
    : ['/bin/sh', ['-c', input.command]]
  return new Promise((resolve) => {
    // r3 (F7): redact the stream as it arrives (StreamRedactor withholds a tail that could still become a value),
    // and cap only the already-redacted text. Nothing is cut before redaction, so no encoded form of any stored
    // value, however long, can be truncated into a leaking prefix.
    const sinks = { out: new OutputSink(max), err: new OutputSink(max) }
    let timedOut = false
    let settled = false
    let child: ChildProcess
    let commandPid: number | undefined
    let cleanupOutcome: ExecResult['cleanupOutcome']
    let outcome: { code: number | null; signal: NodeJS.Signals | null; reason: string | null } | undefined
    // 587: the file secrets' private copies, removed in finish() and by the watchdog (after killing the group, or when
    // this process dies first). r2 (Codex P1): supervised, they are written only once the watchdog has acknowledged
    // the folder (`cleanup-owned`), so no SIGKILL of this process can leave one behind.
    let fileRun: { dir: string; env: Record<string, string> } | undefined
    let secretFiles: ExecResult['secretFiles']
    let filesWritten = false
    let filesError: string | undefined
    // Only use the PID received by this live owner, never one recovered from disk.
    // A dead watchdog cannot clean up its detached command group itself.
    const cleanupLostSupervisor = () => {
      if (!input.supervised || outcome || cleanupOutcome) return
      if (!commandPid) { cleanupOutcome = 'pid-unavailable'; return }
      try {
        if (platform === 'win32') {
          const r = spawnSync('taskkill', ['/pid', String(commandPid), '/T', '/F'], {
            windowsHide: true, stdio: 'ignore', timeout: 5000,
            env: { SystemRoot: input.env.SystemRoot, PATH: input.env.PATH },
          })
          cleanupOutcome = r.status === 0 ? 'signal-sent' : 'failed'
        } else {
          process.kill(-commandPid, 'SIGKILL')
          cleanupOutcome = 'signal-sent'
        }
      } catch (error) {
        cleanupOutcome = (error as NodeJS.ErrnoException).code === 'ESRCH' ? 'already-gone' : 'failed'
      }
    }
    if (input.files && Object.keys(input.files).length) {
      try {
        fileRun = planSecretFiles(prepareSecretFilesRoot(input.filesRoot ?? secretFilesRootFor('hormesis-workspace')), input.files)
        // Unsupervised (tests only; exec-runs always supervises): no other process could own the cleanup.
        if (!input.supervised) { writeSecretFiles(fileRun, input.files); filesWritten = true }
      } catch {
        // Nothing started (no watchdog, no command): say so, rather than "watchdog lost".
        outcome = { code: null, signal: null, reason: 'start-error' }
        resolve(finish(null, null, 'could not start the command: the temporary secret files could not be written'))
        return
      }
    }
    try {
      child = spawn(file, args, {
        cwd: input.cwd,
        env: { ...input.env, ...input.secrets, ...fileRun?.env, ...(input.supervised ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
        stdio: input.supervised ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'],
        // Own process group, so a timeout kills the command's children too.
        detached: platform !== 'win32',
        windowsHide: true,
      })
    } catch (e) {
      resolve(finish(null, null, `could not start the command: ${e instanceof Error ? e.message : String(e)}`))
      return
    }
    child.stdout?.on('data', (c: Buffer) => sinks.out.push(c))
    child.stderr?.on('data', (c: Buffer) => sinks.err.push(c))
    const kill = () => {
      if (input.supervised) {
        try {
          if (child.connected) child.send({ type: 'kill', reason: timedOut ? 'timeout' : 'owner-stopped' }, () => {})
          else child.kill('SIGTERM')
        } catch { try { child.kill('SIGTERM') } catch { /* status remains unconfirmed */ } }
        return
      }
      try {
        if (platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch { try { child.kill('SIGKILL') } catch { /* already gone */ } }
    }
    const timer = setTimeout(() => { timedOut = true; kill() }, input.timeoutMs)
    const abort = () => kill()
    input.signal?.addEventListener('abort', abort, { once: true })
    const sendStart = () => child.send({ type: 'start', command: input.command, cwd: input.cwd, timeoutMs: input.timeoutMs }, () => {})
    if (input.supervised) child.on('message', (message: unknown) => {
      const m = message as { type: string; pid?: number; code: number | null; signal: NodeJS.Signals | null; reason: string | null }
      if (m.type === 'done') { outcome = m; timedOut ||= m.reason === 'timeout' }
      // r2: the watchdog owns the folder now; write the copies, then start. Never after finish() (it would outlive it).
      if (m.type === 'cleanup-owned' && fileRun && input.files && !filesWritten && !settled) {
        if (input.signal?.aborted || timedOut) { kill(); return }
        try { writeSecretFiles(fileRun, input.files); filesWritten = true } catch {
          filesError = 'could not start the command: the temporary secret files could not be written'
          try { child.send({ type: 'kill', reason: 'start-error' }, () => {}) } catch { kill() }
          return
        }
        try { sendStart() } catch { kill() }
      }
      if (m.type === 'pid' && m.pid) {
        commandPid = m.pid
        try {
          input.onCommandPid?.(m.pid)
          if (input.signal?.aborted || timedOut) kill()
          else child.send({ type: 'commit' }, () => {})
        } catch { kill() }
      }
    })
    try {
      if (child.pid) input.onSpawn?.(child.pid)
      if (input.signal?.aborted) kill()
      // r2: with files, the watchdog first takes the folder (`cleanup`); its `cleanup-owned` writes them and starts.
      else if (input.supervised && fileRun) child.send({ type: 'cleanup', cleanup: fileRun.dir }, () => {})
      else if (input.supervised) sendStart()
    } catch { kill() }
    child.on('error', (e) => {
      clearTimeout(timer)
      if (!settled) resolve(finish(null, null, `could not start the command: ${e.message}`))
    })
    // Do not wait for stdio close: descendants may still hold descriptors open.
    child.on('exit', cleanupLostSupervisor)
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      input.signal?.removeEventListener('abort', abort)
      if (!settled) resolve(finish(outcome ? outcome.code : code, outcome ? outcome.signal : signal, filesError))
    })

    function finish(code: number | null, signal: NodeJS.Signals | null, startError?: string): ExecResult {
      cleanupLostSupervisor()
      // 587: after the group is gone (or was just killed): the copies go with the command.
      if (fileRun) secretFiles = removeSecretFiles(fileRun.dir) ? 'removed' : 'remove-failed'
      settled = true
      const out = sinks.out.end()
      const err = sinks.err.end()
      const stderr = startError ? `${redactSecrets(startError)}\n${err.text}` : err.text
      return {
        exitCode: input.supervised && !outcome ? null : code,
        signal: input.supervised && !outcome ? (cleanupOutcome === 'signal-sent' ? 'SIGKILL' : null) : signal ?? null,
        timedOut,
        stdout: out.text, stderr, truncated: out.truncated || err.truncated,
        redacted: out.redacted + err.redacted, durationMs: Date.now() - started,
        ...(input.supervised ? { killReason: outcome?.reason ?? (outcome ? null : 'supervisor-lost') } : {}),
        ...(cleanupOutcome ? { cleanupOutcome } : {}),
        ...(secretFiles ? { secretFiles } : {}),
      }
    }
  })
}

/** One output stream: UTF-8 decoded across chunk boundaries, redacted as a stream, capped AFTER redaction. */
export class OutputSink {
  private readonly decoder = new StringDecoder('utf8')
  private readonly redactor = new StreamRedactor()
  private readonly kept: string[] = []
  private bytes = 0
  private truncated = false

  constructor(private readonly max: number) {}

  push(chunk: Buffer): void { this.keep(this.redactor.push(this.decoder.write(chunk))) }

  end(): { text: string; truncated: boolean; redacted: number } {
    this.keep(this.redactor.push(this.decoder.end()))
    this.keep(this.redactor.end())
    return { text: this.kept.join(''), truncated: this.truncated || this.redactor.droppedTail, redacted: this.redactor.redacted }
  }

  private keep(text: string): void {
    if (!text) return
    if (this.bytes >= this.max) { this.truncated = true; return }
    const size = Buffer.byteLength(text, 'utf8')
    if (this.bytes + size <= this.max) { this.kept.push(text); this.bytes += size; return }
    // Cut redacted text only; drop a trailing partial character.
    this.kept.push(Buffer.from(text, 'utf8').subarray(0, this.max - this.bytes).toString('utf8').replace(/\uFFFD$/, ''))
    this.bytes = this.max
    this.truncated = true
  }
}
