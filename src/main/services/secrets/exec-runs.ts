import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs'
import { dirname } from 'node:path'
import { createHash } from 'node:crypto'
import { runWithSecrets, type ExecInput, type ExecResult } from './exec'

export interface ExecRun {
  runId: string
  projectId: string
  paneId: string
  fingerprint: string
  state: 'running' | 'exited' | 'killed' | 'unknown-after-restart'
  pid: number | null
  supervisorPid: number | null
  startedAt: number
  endedAt?: number
  exitCode?: number | null
  reason?: string
  action?: string
}
export type ExecRunView = Omit<ExecRun, 'fingerprint'> & { result?: ExecResult; outputUnavailable?: boolean }
export const validExecRunId = (id: unknown): id is string => typeof id === 'string' && /^[a-zA-Z0-9_-]{16,100}$/.test(id)

/** Only identifiers/status are durable. Never persist command, environment or output.
 * Retain IDs rather than expiring deduplication and silently re-running side effects. */
export class SecretExecRuns {
  private rows = new Map<string, ExecRun>()
  private results = new Map<string, ExecResult>()
  private active = new Map<string, AbortController>()
  private completions = new Map<string, Promise<unknown>>()
  private stopped = false
  private journalUnavailable = false
  constructor(private file?: string, private log: (line: string) => void = () => {}) {
    try { if (file && existsSync(file)) {
      const rows = JSON.parse(readFileSync(file, 'utf8')) as ExecRun[]
      if (!Array.isArray(rows)) throw new Error('Invalid exec run journal')
      for (const saved of rows) {
        if (!saved || !validExecRunId(saved.runId) || typeof saved.projectId !== 'string' || !saved.projectId ||
          typeof saved.paneId !== 'string' || !saved.paneId || typeof saved.fingerprint !== 'string' ||
          !['running', 'exited', 'killed', 'unknown-after-restart'].includes(saved.state) ||
          !Number.isFinite(saved.startedAt) || ![saved.pid, saved.supervisorPid].every(pid => pid === null || (Number.isInteger(pid) && pid! > 0))) {
          throw new Error('Invalid exec run journal')
        }
        // Never expose extra fields from an old or malformed journal format.
        const r: ExecRun = { runId: saved.runId, projectId: saved.projectId, paneId: saved.paneId,
          fingerprint: saved.fingerprint, state: saved.state, pid: saved.pid, supervisorPid: saved.supervisorPid,
          startedAt: saved.startedAt, endedAt: saved.endedAt, exitCode: saved.exitCode, reason: saved.reason, action: saved.action }
        if (r.state === 'running') {
          r.state = 'unknown-after-restart'
          r.reason = 'owner-restarted'
          r.action = 'IPC watchdog instructed to kill group on owner disconnect; exit unconfirmed. No stale PID was signalled.'
          this.log(`exec recovery run=${r.runId} pid=${r.pid} supervisor=${r.supervisorPid} state=${r.state}`)
        }
        this.rows.set(r.runId, r)
      }
      this.save()
    } } catch {
      this.journalUnavailable = true
      this.log('exec journal unavailable; new submissions refused')
    }
  }
  private save(): void {
    if (!this.file) return
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    writeFileSync(this.file + '.tmp', JSON.stringify([...this.rows.values()]), { mode: 0o600 })
    renameSync(this.file + '.tmp', this.file)
  }
  get(id: string, projectId: string, paneId: string): ExecRunView | undefined {
    const r = this.rows.get(id)
    if (!r || r.projectId !== projectId || r.paneId !== paneId) return undefined
    const { fingerprint: _, ...view } = r
    return { ...view, ...(this.results.has(id) ? { result: this.results.get(id) } : r.state !== 'running' ? { outputUnavailable: true } : {}) }
  }
  list(): ExecRunView[] {
    if (this.journalUnavailable) return [{ runId: 'journal-unavailable', projectId: '', paneId: '', state: 'unknown-after-restart', pid: null, supervisorPid: null, startedAt: 0, action: 'Run journal could not be read. New commands are refused; restore the journal before retrying.' }]
    return [...this.rows.values()].filter(r => r.state === 'running' || r.state === 'unknown-after-restart')
      .map(({ fingerprint: _, ...r }) => ({ ...r }))
  }
  /** Called before authorization is consumed; a retry must not run/checkUse twice. */
  existing(id: string, projectId: string, paneId: string, fingerprint: string): ExecRunView | undefined {
    const r = this.rows.get(id)
    if (!r) return undefined
    if (r.projectId !== projectId || r.paneId !== paneId || r.fingerprint !== fingerprint) throw new Error('runId already used for another request')
    return this.get(id, projectId, paneId)
  }
  start(id: string, projectId: string, paneId: string, fingerprint: string, input: ExecInput,
    settle: (result: ExecResult) => Promise<void>, run = runWithSecrets): ExecRunView {
    if (this.journalUnavailable) throw new Error('Exec run journal unavailable; no command started')
    const old = this.existing(id, projectId, paneId, fingerprint)
    if (old) return old
    if (this.stopped) throw new Error('Workspace is shutting down; no command started')
    if (this.active.size >= 64) throw new Error('Too many active secret commands; no command started')
    if (this.rows.size >= 10000) throw new Error('Exec run journal full; no command started')
    const row: ExecRun = { runId: id, projectId, paneId, fingerprint, state: 'running', pid: null, supervisorPid: null, startedAt: Date.now() }
    this.rows.set(id, row)
    try { this.save() } catch { this.rows.delete(id); throw new Error('Cannot record exec run; no command started') }
    const controller = new AbortController()
    this.active.set(id, controller)
    const done = run({ ...input, supervised: true, signal: controller.signal,
      onSpawn: pid => { row.supervisorPid = pid; this.save(); this.log(`exec start run=${id} supervisor=${pid}`) },
      onCommandPid: pid => { row.pid = pid; this.save() },
    })
    const completion = done.then(async result => {
      this.active.delete(id)
      row.endedAt = Date.now()
      row.exitCode = result.exitCode
      row.reason = result.killReason ?? undefined
      row.state = (result.killReason === 'supervisor-lost' && result.cleanupOutcome !== 'signal-sent') || result.killReason === 'kill-unconfirmed' || result.killReason === 'command-gate-lost'
        ? 'unknown-after-restart' : result.killReason || result.timedOut || result.signal ? 'killed' : 'exited'
      if (row.state === 'unknown-after-restart') row.action = 'Watchdog status lost; no success or termination claimed. Do not repeat the command.'
      if (result.killReason === 'supervisor-lost') row.action = result.cleanupOutcome === 'signal-sent'
        ? 'Watchdog lost; SIGKILL sent to the recorded command process group. Command exit status unconfirmed.'
        : result.cleanupOutcome === 'already-gone'
          ? 'Watchdog lost; command process group was already absent. Exit status unconfirmed; check effects before retrying.'
          : result.cleanupOutcome === 'failed'
            ? 'Watchdog lost; Workspace could not kill the recorded command process group. It may still be running; do not retry.'
            : 'Watchdog lost before its command PID was received; no group could be signalled. Do not retry.'
      this.results.set(id, result)
      // Keep deduplication metadata, but bound redacted in-memory output to 100 runs.
      if (this.results.size > 100) this.results.delete(this.results.keys().next().value!)
      try { this.save() } catch { this.log(`exec journal write failed run=${id}; restart status may be unknown`) }
      this.log(`exec end run=${id} pid=${row.pid} state=${row.state} code=${row.exitCode}`)
      if (result.cleanupOutcome) this.log(`exec cleanup run=${id} pid=${row.pid} outcome=${result.cleanupOutcome}`)
      try { await settle(result) } catch { this.log(`exec audit settlement failed run=${id}; command status unchanged`) }
    }).catch(() => {
      controller.abort()
      this.active.delete(id)
      row.state = 'unknown-after-restart'
      row.reason = 'runner-error'
      row.action = 'Termination requested; outcome unconfirmed. Do not repeat the command.'
      try { this.save() } catch { /* in-memory status remains available */ }
    })
    this.completions.set(id, completion)
    void completion.finally(() => this.completions.delete(id))
    return this.get(id, projectId, paneId)!
  }
  async wait(id: string, ms: number): Promise<void> {
    const completion = this.completions.get(id)
    if (!completion) return
    let timer: ReturnType<typeof setTimeout> | undefined
    try { await Promise.race([completion, new Promise(resolve => { timer = setTimeout(resolve, ms) })]) }
    finally { clearTimeout(timer) }
  }
  stop(): void {
    this.stopped = true
    for (const [id, controller] of this.active) {
      const r = this.rows.get(id)!
      try { this.log(`exec quit run=${id} pid=${r.pid} supervisor=${r.supervisorPid}; requesting process-group kill`) }
      catch { /* logging must never prevent cleanup */ }
      finally { controller.abort() }
    }
  }
}

export function execFingerprint(command: string, cwd: string, names: string[], timeoutMs: number): string {
  return createHash('sha256').update(JSON.stringify([command, cwd, [...names].sort(), timeoutMs])).digest('hex')
}
