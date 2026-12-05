import { join } from 'path'
import { checkMonitorCard, MONITOR_LIMITS, type MonitorManifest, type MonitorStdin } from '../../../shared/monitors'
import { redact, runProcess, sandboxEnv, type ProcessInput } from '../widgets/runner'
import { MONITORS_DIR, resolveInterpreter } from './bundle'
import type { RunResult } from './engine'
import type { TakeMonitorSecrets } from './vault-secrets'

/**
 * One monitor run: the approved snapshot's script, cwd = the snapshot root (so
 * relative paths hit approved bytes), the minimal env + the listed NAMES from
 * the login env, `MonitorStdin` on stdin, one JSON card on stdout. It runs as
 * the user — files, network, railway, docker — which the approval card states;
 * this is a process boundary, not a sandbox.
 */
export interface MonitorRunInput {
  manifest: MonitorManifest
  snapshotRoot: string
  projectRoot: string
  stdin: MonitorStdin
  loginEnv: Record<string, string | undefined>
  /** 661: takes the manifest's declared vault secrets for this run (`vault-secrets.ts`). Absent: a monitor that declares secrets does not run. */
  takeSecrets?: TakeMonitorSecrets
  now?: () => number
  spawnImpl?: ProcessInput['spawnImpl']
  onSpawn?: (pid: number) => void
}

export interface MonitorRun { result: RunResult; startedAt: number; durationMs: number; bytes: number }

export async function runMonitor(i: MonitorRunInput): Promise<MonitorRun> {
  const now = i.now ?? Date.now
  const m = i.manifest
  const { env, missing } = sandboxEnv(m.env, i.loginEnv)
  delete env.HORMESIS_WIDGET
  env.HORMESIS_MONITOR = m.name
  env.HORMESIS_PROJECT_ROOT = i.projectRoot
  if (!env.TZ) env.TZ = m.tz
  const values = m.env.map((k) => i.loginEnv[k] ?? '').filter(Boolean)
  const startedAt = now()
  if (missing.length) return { result: { ok: false, error: `env not set in your login environment: ${missing.join(', ')}`, stderrTail: '' }, startedAt, durationMs: 0, bytes: 0 }
  // 509: a project-relative interpreter (a venv) is resolved in the LIVE project, confined again at run time.
  const interp = resolveInterpreter(i.projectRoot, m.interpreter)
  if (!interp.ok) return { result: { ok: false, error: `interpreter: ${interp.error}`, stderrTail: '' }, startedAt, durationMs: 0, bytes: 0 }
  // 661: declared vault secrets, taken LAST (after every refusal that needs no value) and only for this spawn. They
  // go into the child's environment and nowhere else; the store audits the refusal or, below, the use.
  const names = m.secrets ?? []
  let taken: Extract<Awaited<ReturnType<TakeMonitorSecrets>>, { ok: true }> | null = null
  if (names.length) {
    if (!i.takeSecrets) return { result: { ok: false, error: `vault secret not available (${names.join(', ')}): the secret store is not connected to this run. Nothing was run.`, stderrTail: '' }, startedAt, durationMs: 0, bytes: 0 }
    const got = await i.takeSecrets(names)
    if (!got.ok) return { result: { ok: false, error: got.error, stderrTail: '' }, startedAt, durationMs: 0, bytes: 0 }
    taken = got
  }
  let p: Awaited<ReturnType<typeof runProcess>>
  try {
    p = await runProcess({
      interpreter: interp.path, scriptPath: join(i.snapshotRoot, MONITORS_DIR, m.script), cwd: i.snapshotRoot, env: taken ? { ...env, ...taken.values } : env,
      stdin: JSON.stringify(i.stdin), timeoutSec: m.timeoutSec, maxOutputKB: Math.min(m.maxOutputKB, MONITOR_LIMITS.maxOutputKB),
      redactValues: values, vaultRedaction: !!taken, now, spawnImpl: i.spawnImpl, onSpawn: i.onSpawn,
    })
  } catch (err) {
    await taken?.done('monitor run did not start').catch(() => undefined)
    throw err
  }
  // The use is audited whatever the script did with it (never a value; a failed audit write does not hide the run's result).
  await taken?.done(`monitor run ${p.ok ? 'exit 0' : p.error ?? 'failed'} ${p.durationMs}ms`).catch(() => undefined)
  const base = { startedAt: p.startedAt, durationMs: p.durationMs, bytes: p.bytes }
  if (!p.ok) return { ...base, result: { ok: false, error: p.error ?? 'failed', stderrTail: p.stderrTail } }
  // Injected values are redacted from stdout too, before parsing, so a leaked secret is never stored or shown.
  const stdout = values.length ? redact(p.stdout, values) : p.stdout
  let parsed: unknown
  try { parsed = JSON.parse(stdout.trim()) } catch { return { ...base, result: { ok: false, error: 'invalid JSON on stdout (print ONE JSON object)', stderrTail: p.stderrTail } } }
  const checked = checkMonitorCard(parsed, m)
  if (!checked.ok) return { ...base, result: { ok: false, error: `card: ${checked.error}`, stderrTail: p.stderrTail } }
  return { ...base, result: { ok: true, card: checked.card, truncated: checked.truncated } }
}
