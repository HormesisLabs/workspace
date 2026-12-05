/**
 * Monitors (lane 338 v2, approved 5 Oct): a project-owned script + manifest,
 * run by Workspace on a schedule — no model, no pane, no wake. The script reads
 * `MonitorStdin` on stdin and prints ONE `MonitorCard` JSON object on stdout.
 * Workspace keeps the history (the reports store), the event cursor and the
 * incident state (see `main/services/monitors/engine.ts`), and routes a FAIL to
 * the project's lead first, Needs you only if nobody acts.
 *
 * This file is the contract shared by the state/execution half (engine, bundle,
 * process) and the scheduling/delivery half (scheduler, delivery). Design:
 * tmp/next191/338-reports/DESIGN.md; review: CODEX-REVIEW-v2.md.
 */
import type { ReportPeriod, ReportSeverity } from './reports'
import { validModel } from './agent-model'
import { parseInterpreter } from './monitor-interpreter'

// ─── Manifest: .hormesis/monitors/<name>.json ─────────────────────────────────

export const MONITOR_NAME = /^[a-z0-9][a-z0-9_-]{0,47}$/
export const MONITOR_INTERPRETERS: Record<string, string> = { '.mjs': 'node', '.js': 'node', '.cjs': 'node', '.py': 'python3', '.sh': 'sh' }
export const MONITOR_ENV_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/
const RULE_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/

export const MONITOR_LIMITS = {
  minEveryMin: 1,
  maxEveryMin: 1440,
  maxTimeoutSec: 300,
  defaultTimeoutSec: 60,
  maxOutputKB: 64,
  maxEnv: 16,
  /** 661: vault secrets one monitor may declare (as workspace.secrets.exec: 10 names). */
  maxSecrets: 10,
  maxBundleFiles: 16,
  maxBundleBytes: 512 * 1024,
  maxExternal: 12,
  defaultNeedsYouAfterMin: 20,
  defaultAckLeaseMin: 120,
  /** Card caps, applied before anything is stored, previewed, logged or sent over IPC. */
  kpis: 6,
  tables: 3,
  tableRows: 50,
  tableCols: 8,
  cell: 80,
  anomalies: 5,
  anomaly: 200,
  events: 100,
  conditions: 200,
  series: 3,
  seriesPoints: 60,
  label: 40,
  summary: 200,
  title: 120,
  templateOut: 140,
  entityId: 120,
  cursor: 400,
  /** Event-id dedupe retention per rule (ids older than this are forgotten). */
  seenRetentionDays: 14,
  seenMax: 5000,
} as const

export type MonitorSchedule =
  | { kind: 'every'; minutes: number }
  | { kind: 'cron'; expr: string; catchUp: 'once' | 'skip' }

export interface MonitorEventRule {
  id: string
  /** `new`: each unseen event id arrives once (deduped by rule + id). */
  kind: 'new'
  /** `{field}` placeholders from the event; rendered with `renderTemplate`. */
  title: string
  detail?: string
}

export interface MonitorConditionRule {
  id: string
  /** What the entity is ("payment"), for copy only. */
  entity: string
  /** Workspace passes open entities back in `pendingEntities` so the script re-checks them. */
  recheck: boolean
}

export interface MonitorFailPolicy {
  to: 'lead' | 'needs-you'
  needsYouAfterMin: number
  ackLeaseMin: number
}

export const DEFAULT_RESPONDER_MODEL = 'claude-sonnet-5-5'
export interface MonitorOnFailure { ownerPaneId: string; runbook: string; model: string }

export interface MonitorManifest {
  /** Approved, opt-in fresh-context responder; absent means notification only. */
  onFailure?: MonitorOnFailure
  name: string
  title: string
  /** File name in `.hormesis/monitors/` (no path). */
  script: string
  /** The extension's default command (`MONITOR_INTERPRETERS`), or (509) a project-relative path such as
   *  `backend/.venv/bin/python` or a system one (`/usr/bin/python3`): `monitor-interpreter.ts`, confined by realpath
   *  in main (`bundle.ts resolveInterpreter`). */
  interpreter: string
  /** Project-relative files the script uses; hashed and snapshotted with it. */
  bundle: string[]
  /** What it needs from outside the project (CLIs, services); shown "not pinned" on approval. */
  external: string[]
  schedule: MonitorSchedule
  /** IANA zone for cron and for `periodOf` defaults. */
  tz: string
  timeoutSec: number
  maxOutputKB: number
  /** Env var NAMES from the login environment; never values. */
  env: string[]
  /**
   * 661: vault secret NAMES (the project's, or a shared key allowed for it), injected into the run's environment as
   * workspace.secrets.exec does. Present only when declared, so manifests approved before 661 keep their hash;
   * adding or removing a name changes the hash and asks again.
   */
  secrets?: string[]
  period: ReportPeriod
  events: MonitorEventRule[]
  conditions: MonitorConditionRule[]
  fail: MonitorFailPolicy
  /** Collectors sharing files/containers name a lock; two monitors with one lock never run together. */
  resourceLock: string | null
  /**
   * Shadow rollout: runs, stores history and cursor, but arrivals, lead messages and Needs you are
   * only LOGGED (userData/monitors/shadow.jsonl) for comparison with what it replaces. Turning it
   * off changes the manifest, so it is its own approval: the cut-over is one founder decision.
   */
  shadow: boolean
}

export type MonitorManifestResult = { ok: true; manifest: MonitorManifest } | { ok: false; errors: string[] }

const str = (v: unknown): v is string => typeof v === 'string'
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const relSafe = (p: string) => !!p && !p.startsWith('/') && !p.startsWith('~') && !p.split(/[\\/]/).includes('..') && !p.includes('\0')

function validZone(tz: string): boolean {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true } catch { return false }
}

function parseEvery(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v)
  if (!str(v)) return null
  const m = v.trim().match(/^(\d+)\s*(m|min|h)$/)
  if (!m) return null
  return Number(m[1]) * (m[2] === 'h' ? 60 : 1)
}

/** Parse `.hormesis/monitors/<stem>.json`. Collects every error, never throws. `cronValid` is injected (main owns the cron parser). */
export function parseMonitorManifest(raw: unknown, fileStem: string, cronValid: (expr: string) => string | null): MonitorManifestResult {
  const errors: string[] = []
  if (!isObj(raw)) return { ok: false, errors: ['manifest must be a JSON object'] }
  const name = str(raw.name) ? raw.name.trim() : fileStem
  if (!MONITOR_NAME.test(name)) errors.push(`name: "${name}" must be lower-case letters, digits, "-" or "_" (≤ 48)`)
  if (name !== fileStem) errors.push(`name: "${name}" must match the file name "${fileStem}.json"`)

  const script = str(raw.script) ? raw.script.trim() : ''
  const ext = script.includes('.') ? script.slice(script.lastIndexOf('.')) : ''
  if (!script) errors.push('script: required (the file next to the manifest, e.g. "sales.sh")')
  else if (/[\\/]/.test(script) || script.includes('..')) errors.push('script: a file name in .hormesis/monitors/ (no path)')
  else if (!MONITOR_INTERPRETERS[ext]) errors.push(`script: extension must be one of ${Object.keys(MONITOR_INTERPRETERS).join(' ')}`)
  // 509: `interpreter` used to be dropped here (a venv monitor ran under the default and failed); see monitor-interpreter.ts.
  const interp = parseInterpreter(raw.interpreter, MONITOR_INTERPRETERS[ext] ?? '')
  if (!interp.ok) errors.push(interp.error)
  const interpreter = interp.ok ? interp.interpreter : ''

  const list = (key: string, max: number, each: (s: string) => string | null): string[] => {
    const v = raw[key]
    if (v === undefined) return []
    if (!Array.isArray(v)) { errors.push(`${key}: a list`); return [] }
    if (v.length > max) errors.push(`${key}: at most ${max}`)
    const out: string[] = []
    for (const x of v) {
      if (!str(x)) { errors.push(`${key}: "${String(x).slice(0, 40)}" is not a string`); continue }
      const e = each(x.trim())
      if (e) errors.push(`${key}: ${e}`); else out.push(x.trim())
    }
    return [...new Set(out)]
  }
  const bundle = list('bundle', MONITOR_LIMITS.maxBundleFiles, (p) => (relSafe(p) ? null : `"${p}" must be a path inside the project (no leading /, ~ or ..)`))
  const external = list('external', MONITOR_LIMITS.maxExternal, (p) => (p.length <= 120 ? null : 'entries ≤ 120 chars'))
  if (isObj(raw.env)) errors.push('env: looks like a map of values — list NAMES only; values stay in your environment')
  const env = list('env', MONITOR_LIMITS.maxEnv, (e) => (MONITOR_ENV_NAME.test(e) ? null : `"${e.slice(0, 40)}" is not an env var NAME (A-Z, 0-9, _)`)).sort()

  // 661: vault secrets by NAME. Same name rule as the vault; a name in both lists would make the source ambiguous.
  if (raw.secrets !== undefined && !Array.isArray(raw.secrets)) errors.push(isObj(raw.secrets) ? 'secrets: looks like a map of values — list vault secret NAMES only; values stay in the vault' : 'secrets: a list of vault secret NAMES, e.g. ["ASC_ISSUER_ID"]')
  const secrets = Array.isArray(raw.secrets) ? list('secrets', MONITOR_LIMITS.maxSecrets, (e) => (MONITOR_ENV_NAME.test(e) ? null : `"${e.slice(0, 40)}" is not a secret NAME (A-Z, 0-9, _)`)).sort() : []
  for (const s of secrets) if (env.includes(s)) errors.push(`secrets: "${s}" is in both env and secrets — list it once (secrets: from the vault; env: from your login environment)`)

  let schedule: MonitorSchedule | null = null
  const s = raw.schedule
  if (!isObj(s)) errors.push('schedule: { "every": "15m" } or { "cron": "0 9 * * *" }')
  else if (s.every !== undefined && s.cron !== undefined) errors.push('schedule: "every" or "cron", not both')
  else if (s.every !== undefined) {
    const minutes = parseEvery(s.every)
    if (minutes === null || minutes < MONITOR_LIMITS.minEveryMin || minutes > MONITOR_LIMITS.maxEveryMin) errors.push(`schedule.every: "15m", "2h" or minutes, ${MONITOR_LIMITS.minEveryMin}–${MONITOR_LIMITS.maxEveryMin} min`)
    else schedule = { kind: 'every', minutes }
  } else if (str(s.cron)) {
    const bad = cronValid(s.cron.trim())
    const catchUp = s.catchUp === undefined || s.catchUp === 'once' || s.catchUp === true ? 'once' : s.catchUp === 'skip' || s.catchUp === false ? 'skip' : null
    if (bad) errors.push(`schedule.cron: ${bad}`)
    if (!catchUp) errors.push('schedule.catchUp: "once" (run one missed fire after sleep) or "skip"')
    if (!bad && catchUp) schedule = { kind: 'cron', expr: s.cron.trim(), catchUp }
  } else errors.push('schedule: { "every": "15m" } or { "cron": "0 9 * * *" }')

  const tz = raw.tz === undefined ? Intl.DateTimeFormat().resolvedOptions().timeZone : str(raw.tz) ? raw.tz.trim() : ''
  if (!validZone(tz)) errors.push(`tz: "${String(raw.tz).slice(0, 40)}" is not an IANA time zone (e.g. "Europe/Bucharest")`)

  const int = (key: string, def: number, lo: number, hi: number): number => {
    const v = raw[key] === undefined ? def : typeof raw[key] === 'number' ? Math.round(raw[key] as number) : NaN
    if (!(v >= lo && v <= hi)) errors.push(`${key}: ${lo}–${hi}`)
    return v
  }
  const timeoutSec = int('timeoutSec', MONITOR_LIMITS.defaultTimeoutSec, 1, MONITOR_LIMITS.maxTimeoutSec)
  const maxOutputKB = int('maxOutputKB', MONITOR_LIMITS.maxOutputKB, 1, MONITOR_LIMITS.maxOutputKB)

  const period = raw.period === undefined ? 'day' : raw.period
  if (!['day', 'week', 'month', 'run', 'none'].includes(period as string)) errors.push('period: day | week | month | run | none')

  const ruleIds = new Set<string>()
  const ruleId = (where: string, v: unknown): string => {
    const id = str(v) ? v.trim() : ''
    if (!RULE_ID.test(id)) errors.push(`${where}.id: lower-case letters, digits, "-" or "_" (≤ 32)`)
    else if (ruleIds.has(id)) errors.push(`${where}.id: "${id}" is used twice`)
    ruleIds.add(id)
    return id
  }
  const events: MonitorEventRule[] = []
  if (raw.events !== undefined && !Array.isArray(raw.events)) errors.push('events: a list of rules')
  for (const [i, e] of (Array.isArray(raw.events) ? raw.events : []).entries()) {
    if (!isObj(e)) { errors.push(`events[${i}]: an object`); continue }
    const id = ruleId(`events[${i}]`, e.id)
    if (e.kind !== 'new') errors.push(`events[${i}].kind: "new" (the only kind in v1)`)
    if (!str(e.title) || !e.title.trim() || e.title.length > MONITOR_LIMITS.title) errors.push(`events[${i}].title: a template ≤ ${MONITOR_LIMITS.title} chars, e.g. "{lei} lei · {product}"`)
    if (e.detail !== undefined && (!str(e.detail) || e.detail.length > MONITOR_LIMITS.title)) errors.push(`events[${i}].detail: a template ≤ ${MONITOR_LIMITS.title} chars`)
    events.push({ id, kind: 'new', title: str(e.title) ? e.title.trim() : '', ...(str(e.detail) ? { detail: e.detail.trim() } : {}) })
  }
  const conditions: MonitorConditionRule[] = []
  if (raw.conditions !== undefined && !Array.isArray(raw.conditions)) errors.push('conditions: a list of rules')
  for (const [i, c] of (Array.isArray(raw.conditions) ? raw.conditions : []).entries()) {
    if (!isObj(c)) { errors.push(`conditions[${i}]: an object`); continue }
    const id = ruleId(`conditions[${i}]`, c.id)
    const entity = str(c.entity) && c.entity.trim() ? c.entity.trim().slice(0, 40) : ''
    if (!entity) errors.push(`conditions[${i}].entity: what is checked, e.g. "payment"`)
    conditions.push({ id, entity, recheck: c.recheck !== false })
  }

  const f = raw.fail === undefined ? {} : raw.fail
  if (!isObj(f)) errors.push('fail: { "to": "lead", "needsYouAfterMin": 20, "ackLeaseMin": 120 }')
  const fo = isObj(f) ? f : {}
  const to = fo.to === undefined ? 'lead' : fo.to
  if (to !== 'lead' && to !== 'needs-you') errors.push('fail.to: "lead" (Needs you only if the lead doesn\'t act) or "needs-you"')
  const fint = (key: string, def: number, lo: number, hi: number) => {
    const v = fo[key] === undefined ? def : typeof fo[key] === 'number' ? Math.round(fo[key] as number) : NaN
    if (!(v >= lo && v <= hi)) errors.push(`fail.${key}: ${lo}–${hi}`)
    return v
  }
  const needsYouAfterMin = fint('needsYouAfterMin', MONITOR_LIMITS.defaultNeedsYouAfterMin, 0, 1440)
  const ackLeaseMin = fint('ackLeaseMin', MONITOR_LIMITS.defaultAckLeaseMin, 5, 1440)

  let onFailure: MonitorOnFailure | undefined
  if (raw.onFailure !== undefined) {
    const a = raw.onFailure
    if (!isObj(a)) errors.push('onFailure: { ownerPaneId, runbook, model? }')
    else {
      const ownerPaneId = str(a.ownerPaneId) ? a.ownerPaneId.trim() : ''
      const runbook = str(a.runbook) ? a.runbook.trim() : ''
      const model = a.model === undefined ? DEFAULT_RESPONDER_MODEL : a.model
      if (!ownerPaneId || ownerPaneId.length > 128) errors.push('onFailure.ownerPaneId: a pane id (1–128 characters)')
      if (!runbook || runbook.length > 8000) errors.push('onFailure.runbook: text (1–8000 characters)')
      if (!validModel(model)) errors.push('onFailure.model: a CLI model name, not a shell command')
      if (ownerPaneId && runbook && validModel(model)) onFailure = { ownerPaneId, runbook, model }
    }
  }
  const resourceLock = raw.resourceLock === undefined || raw.resourceLock === null ? null : str(raw.resourceLock) && RULE_ID.test(raw.resourceLock) ? raw.resourceLock : (errors.push('resourceLock: a short name shared by monitors that must not run together'), null)
  const title = str(raw.title) && raw.title.trim() ? raw.title.trim().slice(0, 80) : name
  if (raw.shadow !== undefined && typeof raw.shadow !== 'boolean') errors.push('shadow: true (run beside what it replaces, alerts only logged) or false')

  if (errors.length || !schedule) return { ok: false, errors: errors.length ? errors : ['schedule: required'] }
  return {
    ok: true,
    manifest: {
      name, title, script, interpreter, bundle, external, schedule, tz, timeoutSec, maxOutputKB, env,
      ...(onFailure ? { onFailure } : {}),
      ...(secrets.length ? { secrets } : {}),
      period: period as ReportPeriod, events, conditions, fail: { to: to as 'lead' | 'needs-you', needsYouAfterMin, ackLeaseMin }, resourceLock, shadow: raw.shadow === true,
    },
  }
}

/** The manifest as approved: canonical JSON (sorted keys) so the approval hash ignores formatting. */
export function canonicalManifest(m: MonitorManifest): string {
  const sort = (v: unknown): unknown => Array.isArray(v) ? v.map(sort) : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])])) : v
  return JSON.stringify(sort(m))
}

// ─── Protocol: stdin → script → stdout card ───────────────────────────────────

export interface MonitorStdin {
  /** The cursor Workspace committed after the last complete run; null on the first run. */
  cursor: string | null
  /** Open condition entities to re-check, by rule id. */
  pendingEntities: Record<string, string[]>
  /** The occurrence this run is for (ISO), distinct from wall-clock now (a 09:00 catch-up run at 11:40). */
  scheduledFor: string
  /** The day (`YYYY-MM-DD`, in the manifest tz) Workspace would file this run under if the script doesn't say; '' for run/none. */
  periodOf: string
}

export type MonitorStatus = 'OK' | 'WARN' | 'FAIL'

export interface MonitorKpi { key: string; label: string; value: number | string; unit?: string; better?: 'up' | 'down'; hint?: string }
export interface MonitorTable { title: string; columns: string[]; rows: Array<Array<string | number | null>> }
export interface MonitorSeries { name: string; unit?: string; points: Array<[string, number | null]> }
export interface MonitorEvent { rule: string; id: string; fields: Record<string, string | number | boolean | null> }
export interface MonitorCondition { rule: string; entity: string; state: 'ok' | 'fail' | 'unknown'; note?: string; observedAt?: string }

export interface MonitorCard {
  status: MonitorStatus
  periodOf: string | null
  summary: string | null
  kpis: MonitorKpi[]
  tables: MonitorTable[]
  series: MonitorSeries[]
  anomalies: string[]
  events: MonitorEvent[]
  conditions: MonitorCondition[]
  nextCursor: string | null
  /** False = the batch may be partial: nothing is consumed and the cursor stays. */
  complete: boolean
}

export type MonitorCardResult = { ok: true; card: MonitorCard; truncated: string[] } | { ok: false; error: string }

const clip = (v: unknown, n: number): string => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, n)
const scalar = (v: unknown): v is string | number | boolean | null => v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'string'

/**
 * Validate one parsed stdout object against the allowlist, clipping to the caps.
 * Unknown keys are dropped (never stored); a wrong type on a known key fails the
 * run with the field named. Raw HTML/markdown is never a field.
 */
export function checkMonitorCard(raw: unknown, m: Pick<MonitorManifest, 'events' | 'conditions'>): MonitorCardResult {
  if (!isObj(raw)) return { ok: false, error: 'stdout must be one JSON object' }
  const L = MONITOR_LIMITS
  const truncated: string[] = []
  const cap = <T>(key: string, arr: T[], n: number): T[] => { if (arr.length > n) truncated.push(`${key}: ${arr.length} → ${n}`); return arr.slice(0, n) }
  const arr = (key: string): unknown[] | null => raw[key] === undefined ? [] : Array.isArray(raw[key]) ? raw[key] as unknown[] : null

  const status = raw.status
  if (status !== 'OK' && status !== 'WARN' && status !== 'FAIL') return { ok: false, error: 'status: "OK" | "WARN" | "FAIL"' }
  // A day inside the period the card is about (the report store derives the week/month from it).
  const periodOf = raw.periodOf === undefined || raw.periodOf === null ? null : str(raw.periodOf) && /^\d{4}-\d{2}-\d{2}$/.test(raw.periodOf) ? raw.periodOf : undefined
  if (periodOf === undefined) return { ok: false, error: 'periodOf: a day inside the period, "2026-10-04" (a weekly or monthly card uses any day of its week or month)' }

  const kpisRaw = arr('kpis'); if (!kpisRaw) return { ok: false, error: 'kpis: a list' }
  const kpis: MonitorKpi[] = []
  for (const [i, k] of cap('kpis', kpisRaw, L.kpis).entries()) {
    if (!isObj(k) || !str(k.key) || !RULE_ID.test(k.key) || !str(k.label)) return { ok: false, error: `kpis[${i}]: { "key": "sales", "label": "Vânzări", "value": 6 } (key: lower-case, stable across runs)` }
    if (!(typeof k.value === 'number' && Number.isFinite(k.value)) && !str(k.value)) return { ok: false, error: `kpis[${i}].value: a number (or short text)` }
    kpis.push({ key: k.key, label: clip(k.label, L.label), value: typeof k.value === 'number' ? k.value : clip(k.value, 24),
      ...(str(k.unit) ? { unit: clip(k.unit, 12) } : {}), ...(k.better === 'down' || k.better === 'up' ? { better: k.better } : {}), ...(str(k.hint) ? { hint: clip(k.hint, L.label * 2) } : {}) })
  }
  if (new Set(kpis.map((k) => k.key)).size !== kpis.length) return { ok: false, error: 'kpis: each key once' }

  const tablesRaw = arr('tables'); if (!tablesRaw) return { ok: false, error: 'tables: a list' }
  const tables: MonitorTable[] = []
  for (const [i, t] of cap('tables', tablesRaw, L.tables).entries()) {
    if (!isObj(t) || !Array.isArray(t.columns) || !Array.isArray(t.rows)) return { ok: false, error: `tables[${i}]: { "title", "columns": [...], "rows": [[...]] }` }
    const columns = cap(`tables[${i}].columns`, t.columns, L.tableCols).map((c) => clip(c, L.label))
    const rows = cap(`tables[${i}].rows`, t.rows, L.tableRows).map((r) => (Array.isArray(r) ? r.slice(0, columns.length) : []).map((c) => (typeof c === 'number' && Number.isFinite(c)) || c === null ? c : clip(c, L.cell)))
    tables.push({ title: clip(t.title, L.label * 2), columns, rows })
  }

  const seriesRaw = arr('series'); if (!seriesRaw) return { ok: false, error: 'series: a list' }
  const series: MonitorSeries[] = []
  for (const [i, s] of cap('series', seriesRaw, L.series).entries()) {
    if (!isObj(s) || !Array.isArray(s.points)) return { ok: false, error: `series[${i}]: { "name", "points": [["2026-10-04", 312], …] }` }
    series.push({ name: clip(s.name, L.label), ...(str(s.unit) ? { unit: clip(s.unit, 12) } : {}),
      points: cap(`series[${i}].points`, s.points, L.seriesPoints).filter((p): p is [unknown, unknown] => Array.isArray(p) && p.length === 2).map(([x, y]) => [clip(x, 24), typeof y === 'number' && Number.isFinite(y) ? y : null]) })
  }

  const anomRaw = arr('anomalies'); if (!anomRaw) return { ok: false, error: 'anomalies: a list of lines' }
  const anomalies = cap('anomalies', anomRaw, L.anomalies).map((a) => clip(isObj(a) ? a.text ?? a.label ?? '' : a, L.anomaly)).filter(Boolean)

  const eventRules = new Set(m.events.map((e) => e.id))
  const evRaw = arr('events'); if (!evRaw) return { ok: false, error: 'events: a list' }
  if (evRaw.length > L.events) return { ok: false, error: `events: ${evRaw.length} in one run (max ${L.events}); page them with the cursor and set "complete": false` }
  const events: MonitorEvent[] = []
  for (const [i, e] of evRaw.entries()) {
    if (!isObj(e) || !str(e.rule) || !eventRules.has(e.rule)) return { ok: false, error: `events[${i}].rule: one of the manifest's event rules (${[...eventRules].join(', ') || 'none declared'})` }
    if (!(str(e.id) || (typeof e.id === 'number' && Number.isFinite(e.id))) || String(e.id).length > L.entityId) return { ok: false, error: `events[${i}].id: a stable id (string or number, ≤ ${L.entityId})` }
    const fields: MonitorEvent['fields'] = {}
    for (const [k, v] of Object.entries(e)) if (k !== 'rule' && k !== 'id' && /^[a-zA-Z_][a-zA-Z0-9_]{0,31}$/.test(k) && scalar(v)) fields[k] = typeof v === 'string' ? clip(v, L.cell) : v
    events.push({ rule: e.rule, id: String(e.id), fields })
  }

  const condRules = new Set(m.conditions.map((c) => c.id))
  const cRaw = arr('conditions'); if (!cRaw) return { ok: false, error: 'conditions: a list' }
  if (cRaw.length > L.conditions) return { ok: false, error: `conditions: at most ${L.conditions}` }
  const conditions: MonitorCondition[] = []
  for (const [i, c] of cRaw.entries()) {
    if (!isObj(c) || !str(c.rule) || !condRules.has(c.rule)) return { ok: false, error: `conditions[${i}].rule: one of the manifest's condition rules (${[...condRules].join(', ') || 'none declared'})` }
    if (!(str(c.entity) || typeof c.entity === 'number') || String(c.entity).length > L.entityId) return { ok: false, error: `conditions[${i}].entity: the checked thing's id` }
    if (c.state !== 'ok' && c.state !== 'fail' && c.state !== 'unknown') return { ok: false, error: `conditions[${i}].state: "ok" | "fail" | "unknown"` }
    conditions.push({ rule: c.rule, entity: String(c.entity), state: c.state, ...(str(c.note) ? { note: clip(c.note, L.anomaly) } : {}), ...(str(c.observedAt) ? { observedAt: clip(c.observedAt, 40) } : {}) })
  }

  const nextCursor = raw.nextCursor === undefined || raw.nextCursor === null ? null : str(raw.nextCursor) || typeof raw.nextCursor === 'number' ? clip(raw.nextCursor, L.cursor) : undefined
  if (nextCursor === undefined) return { ok: false, error: 'nextCursor: a string (the source\'s own position) or null' }
  const complete = raw.complete === undefined ? true : raw.complete === true ? true : raw.complete === false ? false : undefined
  if (complete === undefined) return { ok: false, error: 'complete: true | false' }

  return { ok: true, truncated, card: { status, periodOf, summary: raw.summary === undefined || raw.summary === null ? null : clip(raw.summary, L.summary), kpis, tables, series, anomalies, events, conditions, nextCursor, complete } }
}

/** `{field}` → the event's value, clipped; unknown fields render as "—". Never evaluates anything. */
export function renderTemplate(tpl: string, e: Pick<MonitorEvent, 'id' | 'fields'>): string {
  return tpl.replace(/\{([a-zA-Z_][a-zA-Z0-9_]{0,31})\}/g, (_, k: string) => {
    const v = k === 'id' ? e.id : Object.prototype.hasOwnProperty.call(e.fields, k) ? e.fields[k] : undefined
    return v === undefined || v === null ? '—' : typeof v === 'boolean' ? (v ? 'da' : 'nu') : String(v)
  }).slice(0, MONITOR_LIMITS.templateOut)
}

export const statusSeverity = (s: MonitorStatus): ReportSeverity => (s === 'FAIL' ? 'bad' : s === 'WARN' ? 'warn' : 'good')

// ─── Durable state (main; one record per (project, monitor)) ──────────────────

export type MonitorApprovalState = 'none' | 'pending' | 'approved' | 'rejected' | 'changed'

export interface MonitorApproval {
  /** sha256 over canonical manifest + script + bundle bytes. */
  bundleHash: string
  state: MonitorApprovalState
  cardId: string | null
  at: number
  /** Bumped on every approval or pause/resume; a run from an older generation is dropped. */
  generation: number
}

export type IncidentKind = 'run' | 'condition'

/** Who answers for a project's monitors. Resolved once per incident and recorded. */
export type LeadRef =
  | { kind: 'perma'; projectId: string; definitionId: string; name: string }
  | { kind: 'pane'; paneId: string; name: string }

export type DeliveryStatus = 'pending' | 'delivered' | 'parked' | 'failed' | 'unreachable'

export interface MonitorIncident {
  /** Bounded, already-redacted check diagnostics for a failure responder. */
  failureOutput?: string
  /** Saved before launch: ambiguous launches never automatically respawn. */
  responder?: { state: 'claimed' | 'started' | 'failed'; at: number; paneId?: string; error?: string }
  /** `<monitorKey>|run` or `<monitorKey>|cond:<rule>|<entity>`; plus `episode` it is unique forever. */
  id: string
  kind: IncidentKind
  rule: string | null
  entity: string | null
  /** Increments each time the same id reopens after a confirmed recovery. */
  episode: number
  state: 'open' | 'recovering' | 'resolved'
  openedAt: number
  lastFailAt: number
  /** First line of what failed ("railway: not logged in", "acces ❌ #4818"). */
  detail: string
  /** When Needs you is raised unless acked or recovered. Persisted; restarts never reset it. */
  deadlineAt: number
  lead: LeadRef | null
  delivery: { id: string | null; status: DeliveryStatus; at: number; attempts: number } | null
  ack: { by: string; at: number; leaseUntil: number } | null
  /** 438: `clearedAt` = its row was taken away (recovered, snoozed, dismissed or paused); `dismissed` = the founder
   *  closed it for this episode, so it is never raised again in it (a new episode after a recovery may). */
  needsYou: { itemId: string | null; raisedAt: number; clearedAt?: number; dismissed?: boolean } | null
  /** Consecutive confirming runs since the last fail (recovery needs RECOVERY_CONFIRM_RUNS). */
  okStreak: number
  resolvedAt: number | null
  /** 438: failing runs in this episode (the row says "failed N times"). Absent on records from before 438: 1. */
  failures?: number
  /** 438: how many times this episode's row was raised again after being taken away (a flap after a recovery, a
   *  snooze that ran out). Part of the row's identity, so each raise is a new item and each clear clears its own. */
  needsYouRound?: number
  /** 438: the founder snoozed the row: not raised again before this time. */
  snoozedUntil?: number | null
}

/** 438 (PM ruling 4): ONE valid run after a failing run closes a run-health incident, and its Needs-you row goes at once.
 *  (Was 2: a single OK run left the incident "recovering", still open, with the founder's row in place.) */
export const RECOVERY_CONFIRM_RUNS = 1
/** A reopened incident within this window after resolving keeps its episode (flap), so no new alert. */
export const FLAP_WINDOW_MS = 30 * 60_000

export interface MonitorRunRecord {
  runId: string
  generation: number
  scheduledFor: number
  startedAt: number
  durationMs: number
  outcome: 'ok' | 'warn' | 'fail' | 'run-error' | 'dropped-stale'
  error?: string
  events: number
  arrivals: number
}

export interface MonitorRecord {
  key: string
  projectId: string
  name: string
  approval: MonitorApproval | null
  paused: boolean
  /** Committed only after a complete, validated batch is durably saved. */
  cursor: string | null
  /** A first complete run sets the baseline: its events never arrive. */
  baselined: boolean
  /** rule id → event id → first-seen ms (bounded by seenRetentionDays / seenMax). */
  seen: Record<string, Record<string, number>>
  incidents: Record<string, MonitorIncident>
  runs: MonitorRunRecord[]
  lastScheduledFor: number | null
  /** Shadow mode: `incidentId#episode:kind` → when that would-be effect was logged, so the comparison holds each once,
   *  across restarts too (live delivery's durable ledger does the same). Keys of pruned incidents are dropped. */
  shadowLogged?: Record<string, number>
  /** Shadow mode: the delivery state live mode WOULD hold (lead, send receipt, Needs-you item) per incident, for the
   *  episode it was made in. Kept apart from the real incident, so the cut-over (a new approval) starts live delivery clean. */
  shadowDelivery?: Record<string, ShadowDeliveryState>
}

export interface ShadowDeliveryState {
  episode: number
  lead: LeadRef | null
  delivery: MonitorIncident['delivery']
  needsYou: MonitorIncident['needsYou']
}

/** A failed lead send waits 15 s, 30 s, 1 min … up to 15 min before the next attempt (the deadline escalation never waits). */
export const leadRetryDelayMs = (attempts: number) => Math.min(15_000 * 2 ** Math.max(0, attempts - 1), 15 * 60_000)

export const monitorKey = (projectId: string, name: string) => `${projectId}:${name}`

/** One row of Settings → Monitors and `workspace.monitors.list`. */
export interface MonitorListRow {
  /** MCP diagnostics for an opted-in action; no responder state is inferred from a terminal title. */
  responders?: Array<{ incidentId: string; episode: number; state: 'waiting' | 'claimed' | 'started' | 'failed'; paneId?: string; error?: string }>
  key: string
  projectId: string
  projectName: string
  name: string
  title: string
  valid: boolean
  errors: string[]
  schedule: string | null
  approval: MonitorApprovalState
  paused: boolean
  lastRun: MonitorRunRecord | null
  nextRuns: string[]
  openIncidents: number
  notPinned: string[]
}

// ─── Engine output: what the host must do after the state is saved ───────────

export type MonitorIntent =
  | { kind: 'publish-report'; monitorKey: string; status: MonitorStatus; card: MonitorCard; runId: string; scheduledFor: number }
  | { kind: 'arrive'; monitorKey: string; rule: string; eventIds: string[]; title: string; lines: string[] }
  | { kind: 'lead-message'; incidentId: string; episode: number; text: string }
  | { kind: 'lead-resolved'; incidentId: string; episode: number; text: string }
  | { kind: 'needs-you-raise'; incidentId: string; episode: number; title: string; detail: string }
  | { kind: 'needs-you-clear'; incidentId: string; episode: number }
  /** 438: the incident failed again while its row is up: the row shows the new count and time (in place, no alert). */
  | { kind: 'needs-you-update'; incidentId: string; episode: number }
  /** 438: the founder took the row away (snooze, dismiss, pause): clear it whatever the incident's state. r5: by the
   *  saved row identity (`rowId` = `needsYouKey`), whatever the incident's current episode. */
  | { kind: 'needs-you-withdraw'; incidentId: string; episode: number; round: number; rowId: string }
  | { kind: 'health'; monitorKey: string; code: 'cursor-gap' | 'truncated' | 'incomplete' | 'stale-generation'; detail: string }
