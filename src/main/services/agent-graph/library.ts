import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'
import { effectiveNeeds, parseGraph, type AgentGraph, type ParseResult } from './schema'

/**
 * A project's graph LIBRARY: every `.hormesis/graphs/*.json`, parsed.
 *
 * This is what the viewer lists and what the scheduler walks. Invalid files
 * are returned with their errors rather than dropped — a graph that fails to
 * parse should be visible in the UI as broken, not silently absent, or the
 * author's first sign of a typo is a schedule that never fires.
 */

export interface LibraryEntry {
  /** File stem — what `workspace.graph.run` accepts as `graph`. */
  id: string
  path: string
  graph: AgentGraph | null
  errors: string[]
  /** Precomputed for the viewer, so it can render the DAG without the engine. */
  edges: Record<string, string[]>
  verifies: Record<string, string>
}

export function graphsDir(root: string): string {
  return join(root, '.hormesis', 'graphs')
}

/** Where a `uses:` name is looked up, in order: the project, then the machine. */
export function componentDirs(root: string): string[] {
  return [join(graphsDir(root), 'components'), join(homedir(), '.hormesis', 'graph-components')]
}

const COMPONENT_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/

/**
 * Expand every node's `uses` into the node itself. Runs BEFORE parseGraph so
 * the parser (and everything downstream — the engine, the viewer's edges)
 * only ever sees complete nodes. The node's own fields win over the
 * component's, which is what "reuse with overrides" means.
 *
 * Errors are returned, not thrown, and named per node: "which component, for
 * which node, from where" is the whole message when a reference is wrong.
 */
export function expandComponents(
  raw: unknown,
  root: string,
): { raw: unknown; errors: string[] } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { raw, errors: [] }
  const g = raw as Record<string, unknown>
  const nodes = g.nodes
  if (typeof nodes !== 'object' || nodes === null || Array.isArray(nodes)) return { raw, errors: [] }
  const errors: string[] = []
  const out: Record<string, unknown> = Object.create(null)
  for (const [id, node] of Object.entries(nodes as Record<string, unknown>)) {
    if (typeof node !== 'object' || node === null || !('uses' in node)) {
      out[id] = node
      continue
    }
    const { uses, ...own } = node as Record<string, unknown> & { uses: unknown }
    if (typeof uses !== 'string' || !COMPONENT_NAME.test(uses)) {
      errors.push(`node "${id}": \`uses\` must be a component name`)
      out[id] = own
      continue
    }
    const found = componentDirs(root).map((d) => join(d, `${uses}.json`)).find((p) => existsSync(p))
    if (!found) {
      errors.push(
        `node "${id}": component "${uses}" not found in ${componentDirs(root).join(' or ')}`,
      )
      out[id] = own
      continue
    }
    let component: unknown
    try {
      component = JSON.parse(readFileSync(found, 'utf8'))
    } catch (err) {
      errors.push(`node "${id}": component "${uses}" (${found}) is not valid JSON: ${(err as Error).message}`)
      out[id] = own
      continue
    }
    if (typeof component !== 'object' || component === null || Array.isArray(component)) {
      errors.push(`node "${id}": component "${uses}" must be a JSON object (a node fragment)`)
      out[id] = own
      continue
    }
    if ('uses' in component) {
      // One level only. Chains are where "which file did this brief come from"
      // stops being answerable.
      errors.push(`node "${id}": component "${uses}" itself has \`uses\` — components cannot nest`)
    }
    out[id] = { ...(component as Record<string, unknown>), ...own }
  }
  return { raw: { ...g, nodes: out }, errors }
}

/** Read, expand components, parse. The one path every consumer uses. */
export function loadGraphText(text: string, root: string): ParseResult {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (err) {
    return { graph: null, errors: [`invalid JSON: ${(err as Error).message}`] }
  }
  const expanded = expandComponents(raw, root)
  const parsed = parseGraph(expanded.raw)
  const errors = [...expanded.errors, ...parsed.errors]
  return errors.length ? { graph: null, errors } : parsed
}

export function listGraphs(root: string): LibraryEntry[] {
  const dir = graphsDir(root)
  if (!existsSync(dir)) return []
  let files: string[]
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort()
  } catch {
    return []
  }
  return files.map((file) => {
    const path = join(dir, file)
    const id = file.slice(0, -'.json'.length)
    let text = ''
    try {
      text = readFileSync(path, 'utf8')
    } catch (err) {
      return { id, path, graph: null, errors: [`unreadable: ${err}`], edges: {}, verifies: {} }
    }
    const { graph, errors } = loadGraphText(text, root)
    const edges: Record<string, string[]> = {}
    const verifies: Record<string, string> = {}
    if (graph) {
      for (const [nid, node] of Object.entries(graph.nodes)) {
        edges[nid] = effectiveNeeds(node)
        if (node.verifies) verifies[nid] = node.verifies
      }
    }
    return { id, path, graph, errors, edges, verifies }
  })
}

export const GRAPH_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/

/**
 * Write a graph an agent built. Validates with the same parser the runner
 * uses and writes ONLY if clean, so a graph on disk is always one that can
 * run. Refuses to overwrite unless asked: a lead agent regenerating a graph
 * must not silently clobber one a human edited.
 */
export function createGraph(
  root: string,
  id: string,
  raw: unknown,
  opts: { overwrite?: boolean } = {},
): { ok: true; path: string } | { ok: false; errors: string[]; conflict?: boolean } {
  if (!GRAPH_ID.test(id)) {
    return { ok: false, errors: ['id must be a short filename stem: letters, digits, . _ -'] }
  }
  const expanded = expandComponents(raw, root)
  const parsed = parseGraph(expanded.raw)
  const errors = [...expanded.errors, ...parsed.errors]
  if (errors.length) return { ok: false, errors }
  const dir = graphsDir(root)
  const path = join(dir, `${id}.json`)
  if (existsSync(path) && !opts.overwrite) {
    return { ok: false, conflict: true, errors: [`${path} exists — pass overwrite:true to replace it`] }
  }
  mkdirSync(dir, { recursive: true })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(raw, null, 2) + '\n', 'utf8')
  renameSync(tmp, path)
  return { ok: true, path }
}
