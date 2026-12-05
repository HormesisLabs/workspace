import { closeSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs'

export const HEARTBEAT_MS = 30_000
export const MAX_ACTIVE_TURNS = 2048
export interface ActiveTurn {
  kind: 'graph' | 'tool'
  paneId: string
  conversationId: string | null
  cutAt: number
  runId?: string
  nodeId?: string
}
export interface LaunchBoundary {
  version: 2
  bootAt: number
  lastAliveAt: number
  activeTurns: ActiveTurn[]
  /** 265: panes whose agent was `working` at the last stamp (heartbeat or quit). Restore reads it to bring
   *  mid-turn agents back live; auto-continue never reads it. Absent in files written before 265. */
  workingPanes?: string[]
  /** 538: explicit live, non-suspended panes. Empty is meaningful; absent is a legacy stamp. */
  livePanes?: string[]
  /** 669 (rule 7): panes the live-agent budget held at the stamp (queued for a slot; never live, never working). Restore
   *  starts them again as slots allow, after the mid-work ones. Absent when none, and in files written before 669. */
  queuedPanes?: string[]
}
const finiteTime = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0
const id = (s: unknown): s is string => typeof s === 'string' && s.length > 0 && s.length <= 256

/** Strict, bounded, per-instance evidence. Legacy boot-only files cannot prove
 * last-alive: upgrading remains manual-only for its first launch. */
export function readLaunchGeneration(path: string): LaunchBoundary | null {
  try {
    const s = JSON.parse(readFileSync(path, 'utf8'))
    if (s.version !== 2 || !finiteTime(s.bootAt) || !finiteTime(s.lastAliveAt) || s.lastAliveAt < s.bootAt
      || !Array.isArray(s.activeTurns) || s.activeTurns.length > MAX_ACTIVE_TURNS) return null
    for (const t of s.activeTurns) {
      if (!t || !['graph', 'tool'].includes(t.kind) || !id(t.paneId) || !(t.conversationId === null || id(t.conversationId))
        || !finiteTime(t.cutAt) || t.cutAt < s.bootAt || t.cutAt > s.lastAliveAt
        || (t.kind === 'graph' && (!id(t.runId) || !id(t.nodeId)))) return null
    }
    if (s.workingPanes !== undefined && (!Array.isArray(s.workingPanes) || s.workingPanes.length > MAX_ACTIVE_TURNS || !s.workingPanes.every(id))) return null
    if (s.livePanes !== undefined && (!Array.isArray(s.livePanes) || s.livePanes.length > MAX_ACTIVE_TURNS || !s.livePanes.every(id))) return null
    if (s.queuedPanes !== undefined && (!Array.isArray(s.queuedPanes) || s.queuedPanes.length > MAX_ACTIVE_TURNS || !s.queuedPanes.every(id))) return null
    return s
  } catch { return null }
}

/** `durable` false skips the fsync: the write still reaches the OS cache, which an app crash does not lose. */
function save(path: string, boundary: LaunchBoundary, log: (line: string) => void, durable = true): boolean {
  const temp = `${path}.${process.pid}.tmp`
  try {
    const fd = openSync(temp, 'w', 0o600)
    try { writeFileSync(fd, JSON.stringify(boundary)); if (durable) fsyncSync(fd) }
    finally { closeSync(fd) }
    renameSync(temp, path)
    return true
  } catch {
    try { unlinkSync(temp) } catch { /* our own temporary file */ }
    try { unlinkSync(path) } catch { /* fail closed on the next launch too, if storage permits */ }
    log('launch generation could not be saved; automatic continue disabled')
    return false
  }
}

/** Consume the previous launch BEFORE restore/scan, even if nothing is seen.
 * Return the previous boot for compatibility; the host reads its full boundary
 * before calling this and only uses it when this durable write succeeds. */
export function beginLaunchGeneration(path: string, bootAt: number, log: (line: string) => void): number | null {
  const saved = readLaunchGeneration(path)
  const previous = saved?.bootAt ?? null
  const watermark = Math.max(bootAt, saved?.bootAt ?? 0, saved?.lastAliveAt ?? 0)
  if (!save(path, { version: 2, bootAt: watermark, lastAliveAt: watermark, activeTurns: [] }, log)) return null
  if (previous == null || previous >= bootAt || saved!.lastAliveAt > bootAt) {
    log('no valid previous launch generation; automatic continue disabled')
    return null
  }
  return previous
}

/** Heartbeat/quit only updates OUR launch. A stale async sample cannot overwrite
 * another launch. The writer stores identities/times only, never prompt text.
 *
 * Flushed to disk (fsync) only when the turns or the working, live or queued panes changed (research R3-F9): the heartbeat's
 * fsync was ~1 s of main thread an hour, single ones up to 120 ms. A stamp that only moves `lastAliveAt` is
 * still written every time, because auto-continue refuses a cut more than one heartbeat after `lastAliveAt`
 * (service `autoSkip`), and an app crash keeps that write (the OS cache lands it). Only an OS crash or power
 * cut can lose it: the file is then the last flushed one (turns current, `lastAliveAt` up to the gap older:
 * auto-continue may refuse, never resume more) or unreadable (automatic continue off for that launch, restore
 * by the graph and handoff records). Both fail closed. */
export function stampLaunchGeneration(path: string, bootAt: number, lastAliveAt: number, turns: ActiveTurn[], log: (line: string) => void, workingPanes: string[] = [], livePanes?: string[], queuedPanes: string[] = []): boolean {
  const current = readLaunchGeneration(path)
  if (!current || current.bootAt !== bootAt || !finiteTime(lastAliveAt) || lastAliveAt < current.lastAliveAt) {
    log('invalid heartbeat boundary; automatic continue disabled')
    return false
  }
  const activeTurns = turns.filter(t => t.cutAt >= bootAt && t.cutAt <= lastAliveAt).slice(0, MAX_ACTIVE_TURNS).map(t => ({
    kind: t.kind, paneId: t.paneId, conversationId: t.conversationId, cutAt: t.cutAt,
    ...(t.kind === 'graph' ? { runId: t.runId, nodeId: t.nodeId } : {}),
  }))
  const working = [...new Set(workingPanes.filter(id))].slice(0, MAX_ACTIVE_TURNS)
  const queued = [...new Set(queuedPanes.filter(id))].slice(0, MAX_ACTIVE_TURNS)
  const next: LaunchBoundary = { version: 2, bootAt, lastAliveAt, activeTurns, ...(livePanes ? { livePanes: [...new Set(livePanes.filter(id))].slice(0, MAX_ACTIVE_TURNS) } : {}), ...(working.length ? { workingPanes: working } : {}), ...(queued.length ? { queuedPanes: queued } : {}) }
  // Everything restore reads but the clock. An absent live census (legacy) differs from an empty one.
  const evidence = (b: LaunchBoundary) => JSON.stringify([b.activeTurns, b.workingPanes ?? [], b.livePanes ?? null, b.queuedPanes ?? []])
  return save(path, next, log, evidence(current) !== evidence(next))
}


/** A sampler failure must not freeze an older heartbeat into apparent shutdown
 * evidence. Never remove another process's generation. */
export function invalidateLaunchGeneration(path: string, bootAt: number): void {
  if (readLaunchGeneration(path)?.bootAt !== bootAt) return
  try { unlinkSync(path) } catch { /* storage may be unavailable */ }
}
