import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import { join, resolve } from 'path'
import { parsePermaAgentText, relativeInsideRoot, type PermaAgent, type PermaText } from './schema'

/**
 * A project's perma-agent definitions: every `.hormesis/agents/*.json`,
 * parsed. Invalid files are returned with their errors, not dropped — the
 * author's first sign of a typo must be a red row in the list, not a lead
 * that never comes back after a restart.
 *
 * Synchronous on purpose: the archive GC and the prune evaluate panes in ONE
 * synchronous block, and they need to know whether a pane is perma-bound in
 * that block. The read is one readdir and a few small JSON files, cached per
 * root for a few seconds so a sweep over 30 projects is not 30 readdirs a
 * second.
 */

export interface PermaLibraryEntry {
  /** File stem — what `runNow` and the pane binding use. */
  id: string
  path: string
  agent: PermaAgent | null
  errors: string[]
  warnings: string[]
}

export function permaAgentsDir(root: string): string {
  return join(root, '.hormesis', 'agents')
}

const cache = new Map<string, { at: number; entries: PermaLibraryEntry[] }>()
const CACHE_MS = 5_000

export function loadPermaAgents(root: string, opts: { fresh?: boolean; now?: number } = {}): PermaLibraryEntry[] {
  const now = opts.now ?? Date.now()
  const hit = cache.get(root)
  if (!opts.fresh && hit && now - hit.at < CACHE_MS) return hit.entries
  const entries = readAll(root)
  cache.set(root, { at: now, entries })
  return entries
}

export function __resetPermaLibraryCache(): void {
  cache.clear()
}

function readAll(root: string): PermaLibraryEntry[] {
  const dir = permaAgentsDir(root)
  if (!existsSync(dir)) return []
  let names: string[]
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.json')).sort()
  } catch {
    return []
  }
  const out: PermaLibraryEntry[] = []
  for (const name of names) {
    const id = name.slice(0, -'.json'.length)
    const path = join(dir, name)
    let text: string
    try {
      text = readFileSync(path, 'utf8')
    } catch (err) {
      out.push({ id, path, agent: null, errors: [`unreadable: ${err instanceof Error ? err.message : String(err)}`], warnings: [] })
      continue
    }
    const parsed = parsePermaAgentText(text, id)
    const errors = [...parsed.errors]
    if (parsed.agent) {
      for (const [label, t] of [['brief', parsed.agent.brief], ['prompt', parsed.agent.prompt]] as Array<[string, PermaText | undefined]>) {
        if (t && 'file' in t && !existsSync(resolve(root, t.file))) errors.push(`${label}.file: ${t.file} does not exist`)
      }
    }
    out.push({ id, path, agent: errors.length ? null : parsed.agent, errors, warnings: parsed.warnings })
  }
  return out
}

/** One valid, enabled definition by id, or null. */
export function findPermaAgent(root: string, id: string): PermaAgent | null {
  const entry = loadPermaAgents(root).find((e) => e.id === id)
  return entry?.agent && entry.agent.enabled ? entry.agent : null
}

/** Resolve a brief or prompt to its text. Throws when the file is unreadable. */
export function readPermaText(root: string, t: PermaText): string {
  if ('text' in t) return t.text
  if (!relativeInsideRoot(t.file)) throw new Error(`refusing to read ${t.file}: outside the project`)
  return readFileSync(resolve(root, t.file), 'utf8').trim()
}

/** Modification time of a liveness artifact, or null when it does not exist. */
export function artifactMtime(root: string, relPath: string): number | null {
  if (!relativeInsideRoot(relPath)) return null
  try {
    return statSync(resolve(root, relPath)).mtimeMs
  } catch {
    return null
  }
}
