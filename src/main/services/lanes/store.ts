import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { LANE_DEFAULT_MAX_ROUNDS, defaultLaneTier, isLaneTier, isLaneState, laneFileStem, type LaneRecord } from './schema'

/**
 * `userData/lanes/<stem>.json`, one file per lane, written temp + rename (the
 * window-state pattern) so a crash mid-write leaves the previous record.
 * Loaded once; every mutation goes through `put`.
 */
export interface LaneStore {
  list(): LaneRecord[]
  get(id: string): LaneRecord | undefined
  put(record: LaneRecord): void
}

export function parseLaneRecord(raw: string): LaneRecord | null {
  try {
    const r = JSON.parse(raw) as Partial<LaneRecord>
    if (!r || typeof r.id !== 'string' || !isLaneState(r.state) || !r.owner || !r.reviewer || typeof r.base !== 'string') return null
    return {
      ...r,
      lead: r.lead ?? null,
      visible: r.visible === true,
      judgeCardRound: typeof r.judgeCardRound === 'number' ? r.judgeCardRound : null,
      judge: r.judge && typeof r.judge === 'object' && typeof r.judge.cardId === 'string' ? r.judge : null,
      rebase: r.rebase && typeof r.rebase === 'object' && typeof r.rebase.count === 'number' ? r.rebase : null,
      round: typeof r.round === 'number' ? r.round : 1,
      maxRounds: typeof r.maxRounds === 'number' ? r.maxRounds : LANE_DEFAULT_MAX_ROUNDS,
      tier: isLaneTier(r.tier) ? r.tier : defaultLaneTier(r.base),
      artifacts: { patch: null, sha: null, report: null, review: null, ...(r.artifacts ?? {}) },
      gate: typeof r.gate === 'string' ? r.gate : '',
      gateResult: r.gateResult ?? null,
      stalled: typeof r.stalled === 'string' ? r.stalled : null,
      required: Array.isArray(r.required) ? r.required.filter((x): x is string => typeof x === 'string') : [],
      events: Array.isArray(r.events) ? r.events : [],
      tokens: r.tokens ?? { owner: 0, reviewer: 0 },
      createdAt: r.createdAt ?? 0, updatedAt: r.updatedAt ?? 0, stateSince: r.stateSince ?? r.updatedAt ?? 0,
    } as LaneRecord
  } catch {
    return null
  }
}

export class FileLaneStore implements LaneStore {
  private records = new Map<string, LaneRecord>()
  constructor(private readonly dir: string) {
    try {
      if (existsSync(dir)) {
        for (const name of readdirSync(dir)) {
          if (!name.endsWith('.json')) continue
          const r = parseLaneRecord(readFileSync(join(dir, name), 'utf8'))
          if (r) this.records.set(r.id, r)
        }
      }
    } catch { /* an unreadable dir reads as empty; put() will recreate it */ }
  }
  list(): LaneRecord[] { return [...this.records.values()] }
  get(id: string): LaneRecord | undefined { return this.records.get(id) }
  put(record: LaneRecord): void {
    this.records.set(record.id, record)
    const target = join(this.dir, `${laneFileStem(record.id)}.json`)
    const tmp = `${target}.tmp`
    try {
      mkdirSync(this.dir, { recursive: true })
      writeFileSync(tmp, JSON.stringify(record, null, 2), 'utf8')
      renameSync(tmp, target)
    } catch (err) {
      try { unlinkSync(tmp) } catch { /* nothing to clean */ }
      throw err
    }
  }
}

/** The lead digest (`userData/lanes/lead-digest.jsonl`): `.jsonl`, so the lane loader (`*.json`) never reads it as a record. */
export const LEAD_DIGEST_FILE = 'lead-digest.jsonl'

export function fileLeadDigest(dir: string): { load(): unknown[]; save(events: unknown[]): void } {
  const target = join(dir, LEAD_DIGEST_FILE)
  return {
    load: () => {
      if (!existsSync(target)) return []
      return readFileSync(target, 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line) as unknown] } catch { return [] } })
    },
    save: (events) => {
      const tmp = `${target}.tmp`
      mkdirSync(dir, { recursive: true })
      writeFileSync(tmp, events.map((e) => JSON.stringify(e)).join('\n') + (events.length ? '\n' : ''), 'utf8')
      renameSync(tmp, target)
    },
  }
}

export class MemoryLaneStore implements LaneStore {
  private records = new Map<string, LaneRecord>()
  list(): LaneRecord[] { return [...this.records.values()] }
  get(id: string): LaneRecord | undefined { return this.records.get(id) }
  put(record: LaneRecord): void { this.records.set(record.id, record) }
}
