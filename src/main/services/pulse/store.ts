import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { StallEpisode, ThreadRecord } from '../../../shared/pulse'

/** One project's Pulse state: its threads, the open stall episodes (so a deadline survives a restart), the digest cursor. */
export interface PulseProjectState {
  threads: Record<string, ThreadRecord>
  episodes: Record<string, StallEpisode>
  digest: { lastSlotAt: number | null }
}
export const emptyProjectState = (): PulseProjectState => ({ threads: {}, episodes: {}, digest: { lastSlotAt: null } })

export interface PulseStore {
  projects(): string[]
  load(projectId: string): PulseProjectState
  save(projectId: string, s: PulseProjectState): void
}

/** `userData/pulse/<projectId>.json`, written temp + rename. A corrupt file is kept aside and the project starts empty. */
export class FilePulseStore implements PulseStore {
  constructor(private readonly dir: string, private readonly warn: (m: string) => void = () => {}) {}
  private file(projectId: string): string { return join(this.dir, `${projectId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80)}.json`) }
  projects(): string[] {
    if (!existsSync(this.dir)) return []
    const out: string[] = []
    for (const f of readdirSync(this.dir)) {
      if (!f.endsWith('.json')) continue
      try { const raw = JSON.parse(readFileSync(join(this.dir, f), 'utf8')) as { projectId?: unknown }; if (typeof raw.projectId === 'string') out.push(raw.projectId) } catch { /* skipped; load() quarantines it */ }
    }
    return out
  }
  load(projectId: string): PulseProjectState {
    const p = this.file(projectId)
    if (!existsSync(p)) return emptyProjectState()
    try {
      const raw = JSON.parse(readFileSync(p, 'utf8')) as Partial<PulseProjectState>
      const threads = raw.threads ?? {}
      for (const t of Object.values(threads)) { t.seenAt ??= null; t.ownerState ??= null; t.parked ??= 0; t.events ??= []; t.asks ??= []; t.helpers ??= []; t.lanes ??= []; t.laneStates ??= {}; t.links ??= [] }
      return { threads, episodes: raw.episodes ?? {}, digest: { lastSlotAt: raw.digest?.lastSlotAt ?? null } }
    } catch (err) {
      this.warn(`pulse file for ${projectId} unreadable, starting empty (kept aside): ${err}`)
      try { renameSync(p, `${p}.corrupt-${Date.now()}`) } catch { /* best effort */ }
      return emptyProjectState()
    }
  }
  save(projectId: string, s: PulseProjectState): void {
    mkdirSync(this.dir, { recursive: true })
    const p = this.file(projectId)
    const tmp = `${p}.tmp-${process.pid}`
    writeFileSync(tmp, JSON.stringify({ projectId, ...s }), 'utf8')
    renameSync(tmp, p)
  }
}

export class MemoryPulseStore implements PulseStore {
  readonly data = new Map<string, PulseProjectState>()
  saves = 0
  projects(): string[] { return [...this.data.keys()] }
  load(projectId: string): PulseProjectState { return structuredClone(this.data.get(projectId) ?? emptyProjectState()) }
  save(projectId: string, s: PulseProjectState): void { this.saves++; this.data.set(projectId, structuredClone(s)) }
}
