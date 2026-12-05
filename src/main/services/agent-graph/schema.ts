import { parseCron } from './cron'

/**
 * Agent-graph schema: parse and validate a `.hormesis/graphs/<name>.json`.
 *
 * A graph is a set of agent nodes and the edges between them. Nodes are real
 * `claude` / `codex` CLI panes on the human's subscription, never direct API
 * calls. Fan-out and retries still consume usage and can hit account limits.
 *
 * Two kinds of edge:
 *   - `needs`    — ordering. This node waits for those to pass.
 *   - `verifies` — verification. This node is briefed with its target's
 *                  transcript and must return a PASS/FAIL verdict on it.
 *
 * `verifies` IMPLIES `needs` (you cannot check work that has not happened), so
 * dependency and cycle logic runs over `effectiveNeeds`, never the raw field.
 * Forgetting that was the obvious way to let `a verifies b, b verifies a` slip
 * through as acyclic.
 *
 * Everything here is pure. The graph is human- and agent-authored text that can
 * be wrong in ordinary ways — a typo'd node id, a self-verifying node, a cycle
 * — and every one of those must produce a readable message BEFORE anything
 * spawns. An engine that discovers a bad graph halfway through has already
 * started agents that will edit the repo.
 */

export const AGENT_KINDS = ['claude', 'codex'] as const
export type AgentKind = (typeof AGENT_KINDS)[number]

/** Retries of a rejected producer before the run escalates to the human. */
export const DEFAULT_MAX_ATTEMPTS = 3
/** Nodes allowed to run at once. The fleet here is already 60+ panes; an
 *  unbounded graph would spawn a machine's worth of agents in one tick. */
export const DEFAULT_MAX_CONCURRENCY = 4
/** Upper bound for a graph's own `maxConcurrency`. */
export const MAX_CONCURRENCY_LIMIT = 16

// Every key the engine reads. Anything else is reported, never dropped: a
// misspelt or unsupported field that validates clean is a setting the author
// believes is in force and is not (WS-014: `maxConcurrency` was silently
// ignored and a graph asking for 2 ran 3).
const GRAPH_KEYS = new Set(['name', 'nodes', 'params', 'schedule', 'catchUp', 'maxConcurrency', 'maxRunMinutes'])
/** 269: bounds of a graph's own `maxRunMinutes` (the stale-run reaper's limit). */
export const MAX_RUN_MINUTES_RANGE = { min: 5, max: 7 * 24 * 60 }
const NODE_KEYS = new Set(['uses', 'agent', 'contextRole', 'brief', 'needs', 'verifies', 'gate', 'group', 'cwd', 'maxAttempts', 'outputs', 'account', 'workdir'])

export interface GraphNode {
  /** Reusable component this node is built from — a node fragment at
   *  `.hormesis/graphs/components/<name>.json` (project) or
   *  `~/.hormesis/graph-components/<name>.json` (global). The node's own
   *  fields override the component's. Expanded by the library before
   *  parsing; parseGraph itself never sees it. */
  uses?: string
  agent: AgentKind
  /** What this agent is asked to do. Typed into the pane by the runner.
   *  `{{name}}` is replaced from the run's params — see applyParams. */
  contextRole?: string
  brief: string
  /** Node ids that must pass first. */
  needs?: string[]
  /** Node id whose work this node checks. Implies `needs`. */
  verifies?: string
  /** Command run after the agent finishes. Non-zero exit is a FAIL whatever
   *  the agent's verdict said — an agent can talk itself into PASS, a test
   *  suite cannot. */
  gate?: string
  /** Sidebar group for this node's pane. Defaults to the run's group. */
  group?: string
  /** Working directory, relative to the graph file's repo root (inside the run's worktree when it has one). */
  cwd?: string
  /** 315 (opt-in; unset = the project folder, scheduled or not): its run's own git `worktree`, or a `read-only` folder
   *  of its own — recommended for a node that only reads (node-workdir.ts). */
  workdir?: 'worktree' | 'read-only'
  /** Overrides DEFAULT_MAX_ATTEMPTS for the node this one verifies. */
  maxAttempts?: number
  /** Files a producer must have written (relative to its cwd) before its turn
   *  counts as delivered. Missing or empty outputs hold the node. */
  outputs?: string[]
  /** Claude account (profile id or label) this node's pane runs on (S4).
   *  Overrides the run's account; claude nodes only. */
  account?: string
}

export interface ParamSpec {
  description?: string
  /** When absent the param is REQUIRED and a run without it is refused. */
  default?: string
}

export interface AgentGraph {
  name: string
  nodes: Record<string, GraphNode>
  /** Inputs the graph takes. Referenced as `{{name}}` in brief, gate, cwd and
   *  group. This is what makes a graph reusable: one `ship-feature`, run many
   *  times with different inputs, instead of a file per feature. */
  params?: Record<string, ParamSpec>
  /** Five-field cron. When set, the scheduler starts this graph whenever the
   *  expression matches — while the app is open, since nodes are panes. */
  schedule?: string
  /** A run missed because the app was closed fires once on the next launch.
   *  Off by default: opening the app should not start spawning agents. */
  catchUp?: boolean
  /** Nodes allowed to run at once in this graph, 1–MAX_CONCURRENCY_LIMIT.
   *  Defaults to DEFAULT_MAX_CONCURRENCY. */
  maxConcurrency?: number
  /** 269 (#134): minutes a run may stay unfinished before the stale-run reaper finishes it as `abandoned` (panes
   *  left open, one extension while a node is working). Scheduled runs default to DEFAULT_MAX_RUN_MINUTES capped
   *  by the schedule's interval; unscheduled runs are reaped only when this is set. */
  maxRunMinutes?: number
}

export interface ParseResult {
  graph: AgentGraph | null
  /** Every problem found, not just the first — an author fixing a graph wants
   *  the whole list, not one error per round trip. */
  errors: string[]
}

/** Dependencies actually governing scheduling: `needs` plus `verifies`. */
export function effectiveNeeds(node: GraphNode): string[] {
  const out = node.needs ? [...node.needs] : []
  if (node.verifies && !out.includes(node.verifies)) out.push(node.verifies)
  return out
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const isNonEmptyString = (v: unknown): v is string =>
  typeof v === 'string' && v.trim().length > 0

/**
 * Depth-first cycle search over `effectiveNeeds`.
 *
 * Returns the cycle as a readable path (`a → b → a`) rather than a boolean:
 * "this graph has a cycle" is not actionable in a twenty-node file.
 */
export function findCycle(nodes: Record<string, GraphNode>): string[] | null {
  const state = new Map<string, 'visiting' | 'done'>()
  const stack: string[] = []

  const visit = (id: string): string[] | null => {
    const s = state.get(id)
    if (s === 'done') return null
    if (s === 'visiting') {
      // Trim the prefix leading INTO the cycle so the path starts where it closes.
      const at = stack.indexOf(id)
      return [...stack.slice(at), id]
    }
    state.set(id, 'visiting')
    stack.push(id)
    for (const dep of effectiveNeeds(nodes[id] ?? { agent: 'claude', brief: '' })) {
      if (!nodes[dep]) continue // unknown ids are reported separately
      const cycle = visit(dep)
      if (cycle) return cycle
    }
    stack.pop()
    state.set(id, 'done')
    return null
  }

  for (const id of Object.keys(nodes)) {
    const cycle = visit(id)
    if (cycle) return cycle
  }
  return null
}

/**
 * Validate raw parsed JSON into an AgentGraph.
 *
 * `raw` is whatever `JSON.parse` produced — assume nothing about it.
 */
export function parseGraph(raw: unknown): ParseResult {
  const errors: string[] = []

  if (!isPlainObject(raw)) {
    return { graph: null, errors: ['graph must be a JSON object'] }
  }
  if (!isNonEmptyString(raw.name)) {
    errors.push('`name` must be a non-empty string')
  }
  if (raw.schedule !== undefined) {
    if (!isNonEmptyString(raw.schedule)) {
      errors.push('`schedule` must be a cron string when present')
    } else {
      try {
        parseCron(raw.schedule)
      } catch (err) {
        errors.push(`\`schedule\`: ${(err as Error).message}`)
      }
    }
  }
  for (const key of Object.keys(raw)) {
    if (!GRAPH_KEYS.has(key)) errors.push(`unknown graph field \`${key}\` (supported: ${[...GRAPH_KEYS].join(', ')})`)
  }
  if (
    raw.maxConcurrency !== undefined &&
    (typeof raw.maxConcurrency !== 'number' || !Number.isInteger(raw.maxConcurrency) || raw.maxConcurrency < 1 || raw.maxConcurrency > MAX_CONCURRENCY_LIMIT)
  ) {
    errors.push(`\`maxConcurrency\` must be an integer from 1 to ${MAX_CONCURRENCY_LIMIT}`)
  }
  if (
    raw.maxRunMinutes !== undefined &&
    (typeof raw.maxRunMinutes !== 'number' || !Number.isInteger(raw.maxRunMinutes) || raw.maxRunMinutes < MAX_RUN_MINUTES_RANGE.min || raw.maxRunMinutes > MAX_RUN_MINUTES_RANGE.max)
  ) {
    errors.push(`\`maxRunMinutes\` must be an integer from ${MAX_RUN_MINUTES_RANGE.min} to ${MAX_RUN_MINUTES_RANGE.max}`)
  }
  if (raw.catchUp !== undefined && typeof raw.catchUp !== 'boolean') {
    errors.push('`catchUp` must be true or false')
  }
  if (raw.params !== undefined) {
    if (!isPlainObject(raw.params)) errors.push('`params` must be an object of name → { description?, default? }')
    else {
      for (const [pname, spec] of Object.entries(raw.params)) {
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(pname)) errors.push(`param "${pname}": name must be an identifier`)
        if (!isPlainObject(spec)) errors.push(`param "${pname}": must be an object`)
        else if (spec.default !== undefined && typeof spec.default !== 'string') {
          errors.push(`param "${pname}": \`default\` must be a string`)
        }
      }
    }
  }
  if (!isPlainObject(raw.nodes)) {
    return { graph: null, errors: [...errors, '`nodes` must be an object of nodeId → node'] }
  }

  const ids = Object.keys(raw.nodes)
  if (ids.length === 0) errors.push('`nodes` must contain at least one node')

  const nodes: Record<string, GraphNode> = Object.create(null)
  for (const id of ids) {
    const rawNode = (raw.nodes as Record<string, unknown>)[id]
    const where = `node "${id}"`
    if (!isPlainObject(rawNode)) {
      errors.push(`${where}: must be an object`)
      continue
    }
    for (const key of Object.keys(rawNode)) {
      if (!NODE_KEYS.has(key)) errors.push(`${where}: unknown field \`${key}\` (supported: ${[...NODE_KEYS].join(', ')})`)
    }
    if (!isNonEmptyString(rawNode.agent) || !AGENT_KINDS.includes(rawNode.agent as AgentKind)) {
      errors.push(`${where}: \`agent\` must be one of ${AGENT_KINDS.join(' | ')}`)
    }
    if (!isNonEmptyString(rawNode.brief)) {
      errors.push(`${where}: \`brief\` must be a non-empty string`)
    }
    if (rawNode.needs !== undefined) {
      if (!Array.isArray(rawNode.needs) || !rawNode.needs.every(isNonEmptyString)) {
        errors.push(`${where}: \`needs\` must be an array of node ids`)
      }
    }
    if (rawNode.verifies !== undefined && !isNonEmptyString(rawNode.verifies)) {
      errors.push(`${where}: \`verifies\` must be a node id`)
    }
    if (rawNode.gate !== undefined && !isNonEmptyString(rawNode.gate)) {
      errors.push(`${where}: \`gate\` must be a non-empty string when present`)
    }
    if (
      rawNode.maxAttempts !== undefined &&
      (typeof rawNode.maxAttempts !== 'number' ||
        !Number.isInteger(rawNode.maxAttempts) ||
        rawNode.maxAttempts < 1)
    ) {
      errors.push(`${where}: \`maxAttempts\` must be a positive integer`)
    }
    if (rawNode.outputs !== undefined && (!Array.isArray(rawNode.outputs) || !rawNode.outputs.every(isNonEmptyString))) {
      errors.push(`${where}: \`outputs\` must be an array of file paths`)
    }
    if (rawNode.outputs !== undefined && rawNode.verifies) errors.push(`${where}: \`outputs\` applies to producers, not verifiers`)
    if (rawNode.account !== undefined && (!isNonEmptyString(rawNode.account) || rawNode.agent !== 'claude')) {
      errors.push(`${where}: \`account\` must be a non-empty account id or label, on a claude node`)
    }
    if (rawNode.workdir !== undefined && rawNode.workdir !== 'worktree' && rawNode.workdir !== 'read-only') {
      errors.push(`${where}: \`workdir\` must be "worktree" or "read-only"`)
    }
    for (const field of ['cwd', 'group'] as const) {
      if (rawNode[field] !== undefined && !isNonEmptyString(rawNode[field])) {
        errors.push(`${where}: \`${field}\` must be a non-empty string`)
      }
    }
    if (rawNode.gate !== undefined && !rawNode.verifies) {
      errors.push(`${where}: \`gate\` requires a verifier node`)
    }
    if (rawNode.contextRole !== undefined && !isNonEmptyString(rawNode.contextRole)) errors.push(`${where}: contextRole must be a non-empty role ID`)
    nodes[id] = rawNode as unknown as GraphNode
  }

  // Do not traverse malformed dependency values after reporting their types.
  if (errors.length) return { graph: null, errors }

  // Referential checks, once every id is known.
  for (const id of ids) {
    const node = nodes[id]
    if (!node) continue
    for (const dep of node.needs ?? []) {
      if (typeof dep !== 'string') continue
      if (dep === id) errors.push(`node "${id}": cannot depend on itself`)
      else if (!nodes[dep]) errors.push(`node "${id}": \`needs\` references unknown node "${dep}"`)
    }
    if (typeof node.verifies === 'string') {
      if (node.verifies === id) errors.push(`node "${id}": cannot verify itself`)
      else if (!nodes[node.verifies]) {
        errors.push(`node "${id}": \`verifies\` references unknown node "${node.verifies}"`)
      }
    }
  }

  const verifiers = new Map<string, string>()
  for (const [id, node] of Object.entries(nodes)) {
    if (!node.verifies) continue
    if (verifiers.has(node.verifies)) errors.push(`node "${node.verifies}": only one verifier is supported`)
    verifiers.set(node.verifies, id)
    if (nodes[node.verifies]?.verifies) errors.push(`node "${id}": verifying another verifier is not supported`)
  }

  {
    const cycle = findCycle(nodes)
    if (cycle) errors.push(`cycle: ${cycle.join(' → ')}`)
    // Passing a producer also waits on its verifier. Additional verifier
    // dependencies must not lead back to that producer's pass condition.
    const passNodes = Object.fromEntries(Object.entries(nodes).map(([id, node]) => [id, {
      ...node, verifies: undefined,
      needs: [...(node.needs ?? []).filter(dep => dep !== node.verifies), ...(verifiers.has(id) ? [verifiers.get(id)!] : [])],
    }]))
    const deadlock = findCycle(passNodes)
    if (deadlock) errors.push(`verification dependency cycle: ${deadlock.join(' → ')}`)
  }

  if (errors.length > 0) return { graph: null, errors }
  const graph: AgentGraph = { name: raw.name as string, nodes }
  if (typeof raw.schedule === 'string') graph.schedule = raw.schedule.trim()
  if (raw.catchUp === true) graph.catchUp = true
  if (typeof raw.maxConcurrency === 'number') graph.maxConcurrency = raw.maxConcurrency
  if (typeof raw.maxRunMinutes === 'number') graph.maxRunMinutes = raw.maxRunMinutes
  if (isPlainObject(raw.params)) graph.params = raw.params as Record<string, ParamSpec>
  for (const name of referencedParams(graph)) {
    if (!Object.hasOwn(graph.params ?? {}, name)) errors.push(`"{{${name}}}" is used but not declared in \`params\``)
  }
  if (graph.schedule) {
    for (const [name, spec] of Object.entries(graph.params ?? {})) {
      if (spec.default === undefined) errors.push(`scheduled graph requires a default for param "${name}"`)
    }
  }
  return errors.length ? { graph: null, errors } : { graph, errors: [] }
}

/** Convenience for callers holding file text rather than parsed JSON. */
export function parseGraphText(text: string): ParseResult {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (err) {
    return { graph: null, errors: [`invalid JSON: ${(err as Error).message}`] }
  }
  return parseGraph(raw)
}

/** Every `{{name}}` reference in the graph's substitutable fields. */
export function referencedParams(graph: AgentGraph): Set<string> {
  const out = new Set<string>()
  const scan = (v: string | undefined) => {
    for (const m of (v ?? '').matchAll(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g)) out.add(m[1])
  }
  for (const n of Object.values(graph.nodes)) {
    scan(n.brief)
    scan(n.gate)
    scan(n.cwd)
    scan(n.group)
    scan(n.contextRole)
  }
  return out
}

/**
 * Substitute run params into a graph. Pure; returns a NEW graph.
 *
 * Refuses rather than runs with a hole: a brief reading "Implement {{feature}}"
 * typed into an agent verbatim is a wasted turn at best and a confused agent
 * editing the wrong thing at worst. Missing REQUIRED params (declared without
 * a default) and references to UNDECLARED params are both errors, reported
 * together.
 */
export function applyParams(
  graph: AgentGraph,
  params: Record<string, string> = {},
): { graph: AgentGraph | null; errors: string[] } {
  const errors: string[] = []
  const declared = graph.params ?? {}
  const values: Record<string, string> = Object.create(null)
  for (const [name, spec] of Object.entries(declared)) {
    const v = Object.hasOwn(params, name) ? params[name] : spec.default
    if (v === undefined) errors.push(`missing required param "${name}"${spec.description ? ` — ${spec.description}` : ''}`)
    else if (typeof v !== 'string') errors.push(`param "${name}" must be a string`)
    else values[name] = v
  }
  for (const name of referencedParams(graph)) {
    if (!Object.hasOwn(declared, name)) errors.push(`"{{${name}}}" is used but not declared in \`params\``)
  }
  for (const name of Object.keys(params)) {
    if (!Object.hasOwn(declared, name)) errors.push(`unknown param "${name}"`)
  }
  if (errors.length) return { graph: null, errors }

  const sub = (v: string | undefined): string | undefined =>
    v === undefined ? undefined : v.replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g, (_, n: string) => values[n])
  const nodes: Record<string, GraphNode> = Object.create(null)
  for (const [id, n] of Object.entries(graph.nodes)) {
    nodes[id] = { ...n, brief: sub(n.brief)!, gate: sub(n.gate), cwd: sub(n.cwd), group: sub(n.group), contextRole: sub(n.contextRole), ...(n.outputs ? { outputs: n.outputs.map(o => sub(o)!) } : {}) }
    for (const field of ['brief', 'gate', 'cwd', 'group', 'contextRole'] as const) {
      const value = nodes[id][field]
      if (value !== undefined && !value.trim()) errors.push(`node "${id}" ${field} must not be empty after parameter substitution`)
    }
  }
  return { graph: errors.length ? null : { ...graph, nodes }, errors }
}
