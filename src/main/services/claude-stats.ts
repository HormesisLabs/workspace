import { readFile, readdir, stat } from 'fs/promises'
import { existsSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'
import { basename } from '../../shared/paths'
import { getLogger } from './logger'
import { accountStore } from './accounts/profiles'
import { claudeFolderMayBeInScope, historyIsScoped, inHistoryScope } from './history-scope'
import { turnCostUsd, type TurnUsage } from '../../shared/model-pricing'

/**
 * Claude usage analytics — token + cost stats parsed from Claude Code's
 * conversation JSONL files at ~/.claude/projects/<encoded-cwd>/*.jsonl.
 *
 * Each assistant turn in the JSONL has a `message.usage` block with:
 *   input_tokens, output_tokens, cache_creation_input_tokens,
 *   cache_read_input_tokens
 * paired with `message.model` and a top-level `timestamp` + `cwd`.
 *
 * We aggregate per (project, day, model) into a flat array and let the
 * renderer slice/filter. Result is memoized per session-file mtime so
 * repeated scans only re-parse files that changed.
 *
 * Prices come from shared/model-pricing.ts (one table for the whole app).
 * Each turn is priced on its own — its cache-write TTL split and its speed
 * differ turn to turn — and a row's cost is the sum of its turns.
 */

const logger = getLogger('claude-stats')
const PROJECTS_DIR = join(homedir(), '.claude', 'projects')

function projectsRoots(): string[] {
  try {
    const roots = accountStore().claudeProjectsRoots()
    return roots.length ? roots : [PROJECTS_DIR]
  } catch {
    return [PROJECTS_DIR]
  }
}

// An unknown model is "price unknown": its turns are counted in
// `unpricedTurns` and left out of every dollar total, which says so. Never a
// fallback price — that is how the Claude 5 models were billed as Sonnet 4.6.
function turnCost(model: string, usage: TurnUsage): number | null {
  return turnCostUsd(model, usage)
}

function modelFamily(model: string): 'opus' | 'sonnet' | 'haiku' | 'other' {
  if (model.includes('opus')) return 'opus'
  if (model.includes('sonnet')) return 'sonnet'
  if (model.includes('haiku')) return 'haiku'
  return 'other'
}

function decodeCwd(folderName: string): string {
  // ~/.claude/projects/ stores each project under a folder whose name
  // is the absolute cwd with `/` replaced by `-`.
  return '/' + folderName.replace(/^-/, '').replace(/-/g, '/')
}

function dayKeyUTC(iso: string): string {
  // 2026-03-22T05:48:27.622Z → 2026-03-22
  return iso.slice(0, 10)
}

export interface UsageRow {
  /** YYYY-MM-DD UTC. */
  day: string
  /** Project cwd (best-effort: from message.cwd if present else folder decode). */
  cwd: string
  /** Full model id, e.g. claude-opus-4-7. */
  model: string
  /** Coarse family bucket. */
  family: 'opus' | 'sonnet' | 'haiku' | 'other'
  /** Conversation file these tokens came from. Optional; null for rolled-up rows. */
  sessionId: string | null
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  /** USD, the sum of this row's priced turns; null when none could be priced (unknown model). */
  costUsd: number | null
  /** Turns whose model has no price (shared/model-pricing): not in costUsd. */
  unpricedTurns: number
  /** Number of assistant turns this row aggregates. */
  turns: number
}

interface FileCache {
  mtimeMs: number
  rows: UsageRow[]
}

const fileCache = new Map<string, FileCache>()

/** Parse a single .jsonl into per-day-per-model rows. Cached on file mtime. */
async function parseFile(path: string): Promise<UsageRow[]> {
  let st: { mtimeMs: number; size: number }
  try {
    st = await stat(path)
  } catch {
    return []
  }
  const cached = fileCache.get(path)
  if (cached && cached.mtimeMs === st.mtimeMs) return cached.rows

  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch (err) {
    logger.debug(`readFile failed for ${path}: ${err}`)
    return []
  }
  // basename() splits on both separators — `split('/')` left the sessionId as
  // the entire path on Windows (cwd uses `\`), so stats keyed off a bogus id.
  const sessionId = basename(path).replace(/\.jsonl$/, '') || null
  const rolled = new Map<string, UsageRow>()  // key: day|cwd|model

  for (const line of raw.split('\n')) {
    if (!line) continue
    let entry: Record<string, unknown>
    try {
      entry = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }
    if (entry.type !== 'assistant') continue
    const msg = entry.message as Record<string, unknown> | undefined
    if (!msg) continue
    const usage = msg.usage as Record<string, unknown> | undefined
    if (!usage) continue
    const ts = typeof entry.timestamp === 'string' ? entry.timestamp : null
    if (!ts) continue
    const day = dayKeyUTC(ts)
    const cwd = typeof entry.cwd === 'string' ? entry.cwd : ''
    const model = typeof msg.model === 'string' ? msg.model : 'unknown'
    const input = Number(usage.input_tokens ?? 0)
    const output = Number(usage.output_tokens ?? 0)
    const cacheRead = Number(usage.cache_read_input_tokens ?? 0)
    const cacheWrite = Number(usage.cache_creation_input_tokens ?? 0)
    const split = usage.cache_creation as Record<string, unknown> | undefined
    const cost = turnCost(model, {
      input,
      output,
      cacheRead,
      cacheWrite,
      cacheWrite1h: Number(split?.ephemeral_1h_input_tokens ?? 0),
      speed: typeof usage.speed === 'string' ? usage.speed : undefined,
    })
    const key = `${day}|${cwd}|${model}`
    const existing = rolled.get(key)
    if (existing) {
      existing.inputTokens += input
      existing.outputTokens += output
      existing.cacheReadTokens += cacheRead
      existing.cacheWriteTokens += cacheWrite
      if (cost === null) existing.unpricedTurns += 1
      else existing.costUsd = (existing.costUsd ?? 0) + cost
      existing.turns += 1
    } else {
      rolled.set(key, {
        day,
        cwd,
        model,
        family: modelFamily(model),
        sessionId,
        inputTokens: input,
        outputTokens: output,
        cacheReadTokens: cacheRead,
        cacheWriteTokens: cacheWrite,
        costUsd: cost,
        unpricedTurns: cost === null ? 1 : 0,
        turns: 1,
      })
    }
  }

  const rows = Array.from(rolled.values())
  fileCache.set(path, { mtimeMs: st.mtimeMs, rows })
  return rows
}

export interface StatsScanOptions {
  /** Optional date floor in YYYY-MM-DD. Returns all rows on/after this day. */
  sinceDay?: string
  /** Optional project cwd filter — exact prefix match. */
  cwdPrefix?: string
}

/** Scan every Claude conversation file under ~/.claude/projects and
 *  return per-(day, cwd, model) rows. Cached per-file on mtime; the
 *  full call cost is proportional to "files whose mtime changed". */
export async function scanClaudeStats(opts: StatsScanOptions = {}): Promise<UsageRow[]> {
  // Every account profile's root (S4). A conversation moved to another account
  // exists in both, the moved copy holding the whole history plus what came
  // after: only the newest copy of each session is counted.
  const newest = new Map<string, { path: string; folder: string; mtime: number }>()
  for (const root of projectsRoots()) {
    if (!existsSync(root)) continue
    let folders: string[]
    try {
      folders = await readdir(root)
    } catch {
      continue
    }
    for (const folder of folders) {
      if (!claudeFolderMayBeInScope(folder)) continue // F4c: a secondary sees only its own projects
      const dir = join(root, folder)
      let files: string[]
      try {
        files = await readdir(dir)
      } catch {
        continue
      }
      for (const file of files) {
        if (!file.endsWith('.jsonl')) continue
        const path = join(dir, file)
        let mtime = 0
        try {
          mtime = (await stat(path)).mtimeMs
        } catch {
          continue
        }
        const prev = newest.get(file)
        if (!prev || mtime > prev.mtime) newest.set(file, { path, folder, mtime })
      }
    }
  }
  const all: UsageRow[] = []
  for (const { path, folder } of newest.values()) {
    const rows = await parseFile(path)
    for (const r of rows) {
      // F4c: in a secondary only a cwd the transcript itself records can prove scope (the folder name decodes lossily).
      if (historyIsScoped() && !inHistoryScope(r.cwd)) continue
      // Backfill cwd from folder name when the row didn't carry one.
      if (!r.cwd) r.cwd = decodeCwd(folder)
      if (opts.sinceDay && r.day < opts.sinceDay) continue
      if (opts.cwdPrefix && !r.cwd.startsWith(opts.cwdPrefix)) continue
      all.push(r)
    }
  }
  return all
}

export interface StatsSummary {
  /** USD of PRICED turns only; `unpricedTurns` says how many are left out. */
  totalCostUsd: number
  /** Turns whose model has no price: excluded from every USD figure here. */
  unpricedTurns: number
  totalInputTokens: number
  totalOutputTokens: number
  totalCacheReadTokens: number
  totalCacheWriteTokens: number
  totalTurns: number
  byProject: Array<{
    cwd: string
    costUsd: number
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
    cacheWriteTokens: number
    turns: number
    unpricedTurns: number
    byFamily: Record<'opus' | 'sonnet' | 'haiku' | 'other', number>  // USD
  }>
  byDay: Array<{ day: string; costUsd: number; turns: number; unpricedTurns: number }>
  byFamily: Record<'opus' | 'sonnet' | 'haiku' | 'other', number>  // USD
}

/** Aggregate stats rows into the shape the UI consumes. The renderer
 *  could do this itself but pushing it to main keeps the IPC payload
 *  small for a long history. */
export function summarize(rows: UsageRow[]): StatsSummary {
  const byProject = new Map<string, StatsSummary['byProject'][number]>()
  const byDay = new Map<string, { day: string; costUsd: number; turns: number; unpricedTurns: number }>()
  const byFamily: StatsSummary['byFamily'] = { opus: 0, sonnet: 0, haiku: 0, other: 0 }
  let totalCost = 0
  let totalIn = 0
  let totalOut = 0
  let totalCacheR = 0
  let totalCacheW = 0
  let totalTurns = 0
  let totalUnpriced = 0
  for (const r of rows) {
    const usd = r.costUsd ?? 0
    totalCost += usd
    totalUnpriced += r.unpricedTurns
    totalIn += r.inputTokens
    totalOut += r.outputTokens
    totalCacheR += r.cacheReadTokens
    totalCacheW += r.cacheWriteTokens
    totalTurns += r.turns
    byFamily[r.family] += usd

    const pkey = r.cwd || '(unknown)'
    let p = byProject.get(pkey)
    if (!p) {
      p = {
        cwd: pkey,
        costUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        turns: 0,
        unpricedTurns: 0,
        byFamily: { opus: 0, sonnet: 0, haiku: 0, other: 0 },
      }
      byProject.set(pkey, p)
    }
    p.costUsd += usd
    p.unpricedTurns += r.unpricedTurns
    p.inputTokens += r.inputTokens
    p.outputTokens += r.outputTokens
    p.cacheReadTokens += r.cacheReadTokens
    p.cacheWriteTokens += r.cacheWriteTokens
    p.turns += r.turns
    p.byFamily[r.family] += usd

    const dkey = r.day
    let d = byDay.get(dkey)
    if (!d) {
      d = { day: dkey, costUsd: 0, turns: 0, unpricedTurns: 0 }
      byDay.set(dkey, d)
    }
    d.costUsd += usd
    d.turns += r.turns
    d.unpricedTurns += r.unpricedTurns
  }
  return {
    totalCostUsd: totalCost,
    unpricedTurns: totalUnpriced,
    totalInputTokens: totalIn,
    totalOutputTokens: totalOut,
    totalCacheReadTokens: totalCacheR,
    totalCacheWriteTokens: totalCacheW,
    totalTurns: totalTurns,
    byProject: Array.from(byProject.values()).sort((a, b) => b.costUsd - a.costUsd),
    byDay: Array.from(byDay.values()).sort((a, b) => a.day.localeCompare(b.day)),
    byFamily,
  }
}
