/**
 * Map widgets — the data side (tmp/next171/map-widgets/BRIEF.md, lane 2:
 * MCP + script sources + approval). the agent's lane renders widgets on the map
 * and owns the viewer sandbox; this module is the shared contract.
 *
 * A WIDGET is a surface pinned to the map: `{ surfaceId, anchor, viewer, source? }`.
 * Its data comes from the agent (`workspace.surfaces.update`) or from a SCRIPT
 * SOURCE: a file in the project (`.hormesis/widgets/<name>.mjs|py|sh`) with a
 * manifest (`.hormesis/widgets/<name>.json`) — interval, env var NAMES, output
 * schema. Workspace runs it on the interval in a sandboxed child process (no
 * shell, minimal env, timeout, output cap), validates the JSON it prints and
 * updates the surface. The first run — and every change to the command, the
 * script's content or its env names — needs the human's approval (judge card).
 * Workspace never reads or stores a secret: env values are passed through from
 * the user's own login environment at run time, by name, and never logged.
 */

export const WIDGET_VIEWERS = ['metric', 'chart', 'table', 'live', 'status'] as const
export type WidgetViewer = (typeof WIDGET_VIEWERS)[number] | string

export type WidgetAnchor =
  | { kind: 'pane'; paneId: string }
  | { kind: 'project'; projectId: string }
  | { kind: 'free' }

export interface WidgetRecord {
  id: string
  title: string
  projectId: string | null
  anchor: WidgetAnchor
  viewer: WidgetViewer
  /** The surface the widget shows (published by the owner, or by Workspace for a script source). */
  surfaceId: string
  /** The script source feeding it, by manifest name, when not agent-fed. */
  source: string | null
  /** Who created it: an agent pane (may change only its own) or the human. */
  ownerPaneId: string | null
  /** The human hid it (the agent cannot unhide). */
  hidden: boolean
  /** Alert thresholds routed through the attention policy (brief: notice by default). */
  thresholds?: WidgetThreshold[]
  createdAt: number
  updatedAt: number
}

export interface WidgetThreshold {
  /** A metric output's `value` crosses it, or `delta` (percent) does. */
  field: 'value' | 'delta'
  op: '<' | '>'
  at: number
  label?: string
}

// ── script sources ────────────────────────────────────────────────────────

export const SOURCE_INTERPRETERS: Record<string, string> = { '.mjs': 'node', '.js': 'node', '.cjs': 'node', '.py': 'python3', '.sh': 'sh' }
export const SOURCE_NAME = /^[a-z0-9][a-z0-9_-]{0,47}$/
export const ENV_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/
export const SOURCE_OUTPUTS = ['metric', 'chart', 'table', 'json'] as const
export type SourceOutput = (typeof SOURCE_OUTPUTS)[number]

/** `maxScriptChars`: the approval card shows EVERY line of the script it approves (review s1 r1); a longer script is refused, never approved blind. */
export const SOURCE_LIMITS = { minIntervalSec: 30, maxIntervalSec: 86_400, maxTimeoutSec: 60, defaultTimeoutSec: 20, maxOutputKB: 256, defaultOutputKB: 64, maxEnv: 16, maxScriptChars: 12_000 } as const

export interface SourceManifest {
  name: string
  title: string
  /** The script, relative to `.hormesis/widgets/` (no `/`, no `..`). */
  script: string
  interpreter: string
  intervalSec: number
  /** Env var NAMES the script may read; values are never stored or shown. */
  env: string[]
  output: SourceOutput
  timeoutSec: number
  maxOutputKB: number
}

export type ManifestResult = { ok: true; manifest: SourceManifest } | { ok: false; errors: string[] }

/** Parse `.hormesis/widgets/<name>.json`. Errors, never throws; `name` must equal the file stem. */
export function parseSourceManifest(raw: unknown, fileStem: string): ManifestResult {
  const errors: string[] = []
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, errors: ['manifest must be a JSON object'] }
  const o = raw as Record<string, unknown>
  const name = typeof o.name === 'string' ? o.name.trim() : fileStem
  if (!SOURCE_NAME.test(name)) errors.push(`name: "${name}" must be lower-case letters, digits, "-" or "_" (≤ 48)`)
  if (name !== fileStem) errors.push(`name: "${name}" must match the file name "${fileStem}.json"`)
  const script = typeof o.script === 'string' ? o.script.trim() : ''
  const ext = script.includes('.') ? script.slice(script.lastIndexOf('.')) : ''
  if (!script) errors.push('script: required (the file next to the manifest, e.g. "stripe-mrr.mjs")')
  else if (script.includes('/') || script.includes('\\') || script.includes('..')) errors.push('script: a file name in .hormesis/widgets/ (no path)')
  else if (!SOURCE_INTERPRETERS[ext]) errors.push(`script: extension must be one of ${Object.keys(SOURCE_INTERPRETERS).join(' ')}`)
  const intervalSec = typeof o.intervalSec === 'number' && Number.isFinite(o.intervalSec) ? Math.round(o.intervalSec) : NaN
  if (!(intervalSec >= SOURCE_LIMITS.minIntervalSec && intervalSec <= SOURCE_LIMITS.maxIntervalSec)) errors.push(`intervalSec: ${SOURCE_LIMITS.minIntervalSec}–${SOURCE_LIMITS.maxIntervalSec}`)
  const env = o.env === undefined ? [] : Array.isArray(o.env) ? o.env : null
  if (!env) errors.push('env: a list of variable NAMES, e.g. ["STRIPE_API_KEY"] — never values')
  const envNames = (env ?? []).filter((e): e is string => typeof e === 'string')
  for (const e of env ?? []) if (typeof e !== 'string' || !ENV_NAME.test(e)) errors.push(`env: "${String(e).slice(0, 40)}" is not an env var NAME (A-Z, 0-9, _)`)
  if (envNames.length > SOURCE_LIMITS.maxEnv) errors.push(`env: at most ${SOURCE_LIMITS.maxEnv} names`)
  if (typeof o.env === 'object' && o.env && !Array.isArray(o.env)) errors.push('env: looks like a map of values — list NAMES only; values stay in your environment')
  const output = typeof o.output === 'string' && (SOURCE_OUTPUTS as readonly string[]).includes(o.output) ? (o.output as SourceOutput) : null
  if (!output) errors.push(`output: one of ${SOURCE_OUTPUTS.join(' | ')}`)
  const timeoutSec = o.timeoutSec === undefined ? SOURCE_LIMITS.defaultTimeoutSec : typeof o.timeoutSec === 'number' ? Math.round(o.timeoutSec) : NaN
  if (!(timeoutSec >= 1 && timeoutSec <= SOURCE_LIMITS.maxTimeoutSec)) errors.push(`timeoutSec: 1–${SOURCE_LIMITS.maxTimeoutSec}`)
  const maxOutputKB = o.maxOutputKB === undefined ? SOURCE_LIMITS.defaultOutputKB : typeof o.maxOutputKB === 'number' ? Math.round(o.maxOutputKB) : NaN
  if (!(maxOutputKB >= 1 && maxOutputKB <= SOURCE_LIMITS.maxOutputKB)) errors.push(`maxOutputKB: 1–${SOURCE_LIMITS.maxOutputKB}`)
  const title = typeof o.title === 'string' && o.title.trim() ? o.title.trim().slice(0, 80) : name
  if (errors.length) return { ok: false, errors }
  return { ok: true, manifest: { name, title, script, interpreter: SOURCE_INTERPRETERS[ext], intervalSec, env: [...new Set(envNames)].sort(), output: output!, timeoutSec, maxOutputKB } }
}

// ── output schemas (what the script prints on stdout) ─────────────────────

export interface MetricOutput { value: number; delta?: number; unit?: string; label?: string; series?: number[] }
export interface ChartOutput { series: Array<{ name?: string; points: Array<[number | string, number]> }>; unit?: string }
export interface TableOutput { columns: string[]; rows: unknown[][] }

export type OutputCheck = { ok: true; data: Record<string, unknown> } | { ok: false; error: string }

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** Validate a script's parsed stdout against its declared output; the result is the surface `data`. */
export function checkOutput(kind: SourceOutput, v: unknown): OutputCheck {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { ok: false, error: 'stdout must be one JSON object' }
  const o = v as Record<string, unknown>
  if (kind === 'metric') {
    if (!num(o.value)) return { ok: false, error: 'metric: `value` must be a number' }
    if (o.delta !== undefined && !num(o.delta)) return { ok: false, error: 'metric: `delta` must be a number (percent)' }
    if (o.series !== undefined && !(Array.isArray(o.series) && o.series.length <= 500 && o.series.every(num))) return { ok: false, error: 'metric: `series` must be ≤ 500 numbers' }
    return { ok: true, data: { value: o.value, ...(o.delta !== undefined ? { delta: o.delta } : {}), ...(typeof o.unit === 'string' ? { unit: o.unit.slice(0, 12) } : {}), ...(typeof o.label === 'string' ? { label: o.label.slice(0, 80) } : {}), ...(o.series ? { series: o.series } : {}) } }
  }
  if (kind === 'chart') {
    const s = o.series
    if (!Array.isArray(s) || !s.length || s.length > 8) return { ok: false, error: 'chart: `series` must be 1–8 series' }
    for (const x of s) {
      const pts = (x as { points?: unknown })?.points
      if (!Array.isArray(pts) || pts.length > 2000 || !pts.every((p) => Array.isArray(p) && p.length === 2 && (num(p[0]) || typeof p[0] === 'string') && num(p[1]))) return { ok: false, error: 'chart: each series needs `points: [[x, y], …]` (≤ 2000, y a number)' }
    }
    return { ok: true, data: { series: s, ...(typeof o.unit === 'string' ? { unit: o.unit.slice(0, 12) } : {}) } }
  }
  if (kind === 'table') {
    if (!Array.isArray(o.columns) || !o.columns.every((c) => typeof c === 'string') || o.columns.length > 20) return { ok: false, error: 'table: `columns` must be ≤ 20 strings' }
    if (!Array.isArray(o.rows) || o.rows.length > 200 || !o.rows.every((r) => Array.isArray(r))) return { ok: false, error: 'table: `rows` must be ≤ 200 arrays' }
    return { ok: true, data: { columns: o.columns, rows: o.rows } }
  }
  return { ok: true, data: o }
}

/** A threshold crossing on a metric (routed through the attention policy by the host). */
export function crossedThresholds(data: Record<string, unknown>, thresholds: WidgetThreshold[] = []): WidgetThreshold[] {
  return thresholds.filter((t) => { const v = data[t.field]; return num(v) && (t.op === '<' ? v < t.at : v > t.at) })
}

// ── runs ──────────────────────────────────────────────────────────────────

export interface SourceRun {
  at: number
  source: string
  projectId: string | null
  ok: boolean
  durationMs: number
  /** `timeout` | `exit <code>` | `output too large` | `invalid JSON` | a schema error | `not approved` */
  error?: string
  bytes: number
}

/** 343: `answered` = the human replied to the approval card in text only. That closes the ask without authorizing the script:
 *  it never runs, the same bytes are not asked again, and the text is in `approvalComment` (changing the script asks again). */
export type SourceApproval = 'approved' | 'pending' | 'rejected' | 'answered' | 'changed' | 'none'

export interface SourceView {
  name: string
  projectId: string
  title: string
  manifestPath: string
  valid: boolean
  errors: string[]
  manifest: SourceManifest | null
  approval: SourceApproval
  /** The human's text when `approval` is `answered`. */
  approvalComment?: string
  /** Last runs, newest last (bounded). */
  runs: SourceRun[]
  /** Stale = no successful run for 2 × interval. */
  stale: boolean
  nextRunAt: number | null
}
