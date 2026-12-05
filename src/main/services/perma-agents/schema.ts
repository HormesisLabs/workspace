import { parseCron } from '../agent-graph/cron'

/**
 * A PERMA AGENT is a named, project-scoped agent definition Workspace owns and
 * keeps alive (docs/PLAN-PERMA-AGENTS.md). It lives at
 * `.hormesis/agents/<id>.json`, versioned with the project, so a lead, a
 * monitor or an integrator is a durable object instead of a session accident:
 * it survives restarts, is never archived or garbage-collected, and its
 * liveness (an output artifact by a deadline) is checked by Workspace.
 *
 * The parser returns errors, never throws: a definition that fails to parse
 * must show up as broken in `workspace.permaAgents.list`, not vanish.
 */

/** 667: `secretary` = the project's Secretary (answers the founder from the record, takes a lead's routine notices). */
export const PERMA_ROLES = ['lead', 'monitor', 'integrator', 'owner', 'secretary', 'custom'] as const
export type PermaRole = (typeof PERMA_ROLES)[number]

export const PERMA_LIFECYCLES = ['always-on', 'on-demand', 'scheduled'] as const
export type PermaLifecycle = (typeof PERMA_LIFECYCLES)[number]

export const PERMA_PROVIDERS = ['claude', 'codex'] as const
export type PermaProvider = (typeof PERMA_PROVIDERS)[number]

/** 667: a model id as the provider's CLI takes it (`--model`): plain characters only, it is put on a command line. */
export const PERMA_MODEL = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,63}$/

/** File stems and ids: lower-case, dashes, no path characters. */
export const PERMA_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/

const ID_HELP = 'lower-case letters, digits, "-" or "_", up to 64 characters'
const DEADLINE = /^([01]?\d|2[0-3]):([0-5]\d)$/
/** A long brief is a file, not a JSON string. */
const MAX_INLINE_TEXT = 20_000
/** A liveness window shorter than a scheduler tick is never satisfiable. */
const MIN_MAX_AGE_MINUTES = 2
/** Bound so a typo cannot silence a check for years. */
const MAX_MAX_AGE_MINUTES = 60 * 24 * 90

/** A brief or turn prompt: inline text, or a file relative to the project root. */
export type PermaText = { text: string } | { file: string }

export interface PermaLiveness {
  /** The artifact the agent must keep fresh, relative to the project root. */
  output: string
  /** Local time of day (`HH:MM`) by which `output` must have been written today. */
  deadline?: string
  /** Alternatively: `output` must never be older than this. */
  maxAgeMinutes?: number
  /** Who is told when it is late. Informational in P1 (every escalation
   *  reaches the human); recorded so P2's Health can route it. */
  audience?: string
}

export interface PermaAgent {
  id: string
  displayName: string
  role: PermaRole
  /** Sidebar group. Leads default to `Lead` so they land in Leadership (#107). */
  group: string
  provider: PermaProvider
  /** Claude account profile id or label (S4). Absent = the default account. */
  account?: string
  /** 667: the model a fresh Claude session starts on (`claude --model <id>`). Absent = the account's default. */
  model?: string
  /** The first prompt a fresh session receives. */
  brief: PermaText
  /** The prompt a scheduled turn receives. Absent = the brief. */
  prompt?: PermaText
  lifecycle: PermaLifecycle
  /** Five-field cron; required when `lifecycle` is `scheduled`. */
  schedule?: string
  /** A missed scheduled turn fires once on the next tick (never stacked). */
  catchUp: boolean
  /** Always true: a perma agent is never archived by the GC and never
   *  closed by a prune. Present in the file so a reader sees the contract. */
  keepAlive: true
  liveness?: PermaLiveness
  /** `false` parks the definition: nothing is spawned, fired or checked. */
  enabled: boolean
}

export interface PermaParseResult {
  agent: PermaAgent | null
  errors: string[]
  /** Accepted, but worth telling the author. */
  warnings: string[]
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function parseText(v: unknown, label: string, errors: string[]): PermaText | undefined {
  if (typeof v === 'string') {
    const text = v.trim()
    if (!text) { errors.push(`${label}: must not be empty`); return undefined }
    if (text.length > MAX_INLINE_TEXT) { errors.push(`${label}: over ${MAX_INLINE_TEXT} characters; put it in a file and reference it as { "file": "…" }`); return undefined }
    return { text }
  }
  if (isRecord(v)) {
    if (typeof v.file === 'string' && v.file.trim()) {
      const file = v.file.trim()
      if (!relativeInsideRoot(file)) { errors.push(`${label}.file: must be a relative path inside the project (no leading "/" or "..")`); return undefined }
      return { file }
    }
    if (typeof v.text === 'string') return parseText(v.text, label, errors)
    errors.push(`${label}: expected a string, { "text": "…" } or { "file": "…" }`)
    return undefined
  }
  errors.push(`${label}: expected a string, { "text": "…" } or { "file": "…" }`)
  return undefined
}

/** A path the definition may name: relative, inside the project, no traversal. */
export function relativeInsideRoot(p: string): boolean {
  if (!p || p.startsWith('/') || p.startsWith('\\') || /^[a-zA-Z]:[\\/]/.test(p)) return false
  return !p.split(/[\\/]+/).some((seg) => seg === '..')
}

function parseLiveness(v: unknown, errors: string[]): PermaLiveness | undefined {
  if (!isRecord(v)) { errors.push('liveness: expected an object { output, deadline | maxAgeMinutes, audience? }'); return undefined }
  const out: PermaLiveness = { output: '' }
  if (typeof v.output !== 'string' || !v.output.trim()) {
    errors.push('liveness.output: required, the artifact path relative to the project root')
  } else if (!relativeInsideRoot(v.output.trim())) {
    errors.push('liveness.output: must be a relative path inside the project (no leading "/" or "..")')
  } else {
    out.output = v.output.trim()
  }
  const hasDeadline = v.deadline !== undefined
  const hasMaxAge = v.maxAgeMinutes !== undefined
  if (!hasDeadline && !hasMaxAge) errors.push('liveness: needs a `deadline` ("HH:MM", local time) or `maxAgeMinutes`')
  if (hasDeadline) {
    if (typeof v.deadline !== 'string' || !DEADLINE.test(v.deadline.trim())) errors.push('liveness.deadline: expected "HH:MM" (24h, local time)')
    else out.deadline = v.deadline.trim().padStart(5, '0')
  }
  if (hasMaxAge) {
    const n = v.maxAgeMinutes
    if (typeof n !== 'number' || !Number.isFinite(n) || n < MIN_MAX_AGE_MINUTES || n > MAX_MAX_AGE_MINUTES) {
      errors.push(`liveness.maxAgeMinutes: expected a number between ${MIN_MAX_AGE_MINUTES} and ${MAX_MAX_AGE_MINUTES}`)
    } else {
      out.maxAgeMinutes = n
    }
  }
  if (v.audience !== undefined) {
    if (typeof v.audience !== 'string' || !v.audience.trim()) errors.push('liveness.audience: expected a non-empty string')
    else out.audience = v.audience.trim().slice(0, 80)
  }
  return out
}

/**
 * Parse one definition. `expectedId` is the file stem: the id in the file
 * must match it, so a renamed file cannot silently rebind a pane.
 */
export function parsePermaAgent(raw: unknown, expectedId?: string): PermaParseResult {
  const errors: string[] = []
  const warnings: string[] = []
  if (!isRecord(raw)) return { agent: null, errors: ['definition must be a JSON object'], warnings }

  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (!id) errors.push('id: required')
  else if (!PERMA_ID.test(id)) errors.push(`id: "${id}" is not ${ID_HELP}`)
  if (expectedId !== undefined && id && id !== expectedId) errors.push(`id: "${id}" must match the file name "${expectedId}.json"`)

  const displayName = typeof raw.displayName === 'string' ? raw.displayName.trim() : ''
  if (!displayName) errors.push('displayName: required (what the human sees on the pane and the card)')
  else if (displayName.length > 80) errors.push('displayName: at most 80 characters')

  const role = typeof raw.role === 'string' ? raw.role.trim() : ''
  if (!(PERMA_ROLES as readonly string[]).includes(role)) errors.push(`role: expected one of ${PERMA_ROLES.join(' | ')}`)

  const lifecycle = typeof raw.lifecycle === 'string' ? raw.lifecycle.trim() : ''
  if (!(PERMA_LIFECYCLES as readonly string[]).includes(lifecycle)) errors.push(`lifecycle: expected one of ${PERMA_LIFECYCLES.join(' | ')}`)

  let provider: PermaProvider = 'claude'
  if (raw.provider !== undefined) {
    if (typeof raw.provider === 'string' && (PERMA_PROVIDERS as readonly string[]).includes(raw.provider)) provider = raw.provider as PermaProvider
    else errors.push(`provider: expected one of ${PERMA_PROVIDERS.join(' | ')}`)
  }

  let account: string | undefined
  if (raw.account !== undefined) {
    if (typeof raw.account !== 'string' || !raw.account.trim()) errors.push('account: expected a non-empty string (account id or label)')
    else if (provider !== 'claude') errors.push('account: only Claude agents run on an account profile')
    else account = raw.account.trim()
  }

  let model: string | undefined
  if (raw.model !== undefined) {
    if (typeof raw.model !== 'string' || !PERMA_MODEL.test(raw.model.trim())) errors.push('model: expected a model id (letters, digits, ".", "-", "_"), e.g. "claude-sonnet-5-5"')
    else if (provider !== 'claude') errors.push('model: only Claude agents take a model here')
    else model = raw.model.trim()
  }

  let group: string
  if (raw.group === undefined) {
    group = role === 'lead' ? 'Lead' : role === 'monitor' ? 'Ops' : role === 'integrator' ? 'Infra' : 'Lead'
  } else if (typeof raw.group !== 'string' || !raw.group.trim()) {
    errors.push('group: expected a non-empty string')
    group = ''
  } else {
    group = raw.group.trim()
    if (role === 'lead' && group.toLowerCase() !== 'lead' && group.toLowerCase() !== 'leadership') {
      warnings.push(`group: a lead outside the "Lead" group will not show under Leadership (#107)`)
    }
  }

  const brief = raw.brief === undefined ? (errors.push('brief: required (string, { text } or { file })'), undefined) : parseText(raw.brief, 'brief', errors)
  const prompt = raw.prompt === undefined ? undefined : parseText(raw.prompt, 'prompt', errors)
  if (prompt && lifecycle !== 'scheduled') warnings.push('prompt: only scheduled turns use it; an always-on or on-demand agent gets the brief')

  let schedule: string | undefined
  if (raw.schedule !== undefined) {
    if (typeof raw.schedule !== 'string' || !raw.schedule.trim()) {
      errors.push('schedule: expected a five-field cron string')
    } else {
      schedule = raw.schedule.trim()
      try { parseCron(schedule) } catch (err) { errors.push(`schedule: ${err instanceof Error ? err.message : String(err)}`) }
    }
    if (lifecycle && lifecycle !== 'scheduled') warnings.push(`schedule: ignored unless lifecycle is "scheduled" (this one is "${lifecycle}")`)
  } else if (lifecycle === 'scheduled') {
    errors.push('schedule: required when lifecycle is "scheduled"')
  }

  let catchUp = false
  if (raw.catchUp !== undefined) {
    if (typeof raw.catchUp !== 'boolean') errors.push('catchUp: expected true or false')
    else catchUp = raw.catchUp
  }

  if (raw.keepAlive !== undefined && raw.keepAlive !== true) {
    errors.push('keepAlive: a perma agent is always kept alive; remove the field or set it to true')
  }

  let enabled = true
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') errors.push('enabled: expected true or false')
    else enabled = raw.enabled
  }

  const liveness = raw.liveness === undefined ? undefined : parseLiveness(raw.liveness, errors)
  if (role === 'monitor' && !liveness) warnings.push('liveness: a monitor with no liveness check can stop silently; add { output, deadline | maxAgeMinutes }')

  const known = new Set(['id', 'displayName', 'role', 'group', 'provider', 'account', 'model', 'brief', 'prompt', 'lifecycle', 'schedule', 'catchUp', 'keepAlive', 'liveness', 'enabled', '$schema', 'description'])
  for (const k of Object.keys(raw)) if (!known.has(k)) warnings.push(`unknown field "${k}" is ignored`)

  if (errors.length) return { agent: null, errors, warnings }
  return {
    agent: {
      id, displayName, role: role as PermaRole, group, provider, account, model,
      brief: brief!, prompt, lifecycle: lifecycle as PermaLifecycle, schedule, catchUp,
      keepAlive: true, liveness, enabled,
    },
    errors,
    warnings,
  }
}

export function parsePermaAgentText(text: string, expectedId?: string): PermaParseResult {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (err) {
    return { agent: null, errors: [`not valid JSON: ${err instanceof Error ? err.message : String(err)}`], warnings: [] }
  }
  return parsePermaAgent(raw, expectedId)
}
