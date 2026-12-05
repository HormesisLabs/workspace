import type { ClaudePlanUsageQuota } from '../../../shared/claude-plan-usage'
import { lookupInstrumentProfile } from './profile-api'
import type { InstrumentProfile } from './instrument'
import type { ThroughputInstrument } from '../../../shared/throughput-instrument'
import { ThroughputTracker } from './throughput'
import { ThroughputHistory } from './throughput-history'
import type { AgentActivitySnapshot } from '../../../shared/agent-activity'
import { ActivityParser } from './parser'
import { ActivityTail } from './tail'

export interface ActivityPane {
  sessionId: string
  kind: 'claude' | 'codex'
  claudeSessionId: string | null
  codexSessionId: string | null
  accountProfileId?: string | null
  state?: string
  cwd: string
}
type Resolve = (provider: 'claude' | 'codex', sessionId: string, cwd: string) => Promise<string | null>
interface Entry { tail: ActivityTail; path: string | null; resolveAt: number; checkedAt: number; available: boolean }
const empty = (availability: AgentActivitySnapshot['availability']): AgentActivitySnapshot => ({ latest: null, active: [], availability, historyLimited: false, compaction: null })

/** Reuses pane-list polling, with one shared batch, four readers, and a 1s cache. */
export class AgentActivityService {
  private pendingHooks = new Map<string, Array<{ event: string; at: number }>>()
  /** Called only after the route verifies the current pane's exact Claude session. */
  observeClaudePhase(sessionId: string, event: string, at = Date.now()): void {
    if (!['PreCompact', 'PostCompact'].includes(event)) return
    const queue = this.pendingHooks.get(sessionId) ?? []
    queue.push({ event, at }); this.pendingHooks.set(sessionId, queue.slice(-16))
    while (this.pendingHooks.size > 128) this.pendingHooks.delete(this.pendingHooks.keys().next().value!)
  }
  private entries = new Map<string, Entry>()
  private batch: Promise<Map<string, AgentActivitySnapshot>> | null = null
  private history = new ThroughputHistory()
  private initialized = false
  private metricsAt = 0
  constructor(private resolve: Resolve, private historyPath?: () => Promise<string>,
    private lookupProfile?: (provider: 'claude' | 'codex', session: string) => Promise<InstrumentProfile | null>,
    private lookupClaudeQuota?: (session: string) => Promise<ClaudePlanUsageQuota | null>) {}
  async poll(panes: ActivityPane[]): Promise<Map<string, AgentActivitySnapshot>> {
    if (this.batch) { await this.batch; return this.poll(panes) }
    this.batch = this.readBatch(panes)
    try { return await this.batch } finally { this.batch = null }
  }
  private async readBatch(panes: ActivityPane[]): Promise<Map<string, AgentActivitySnapshot>> {
    if (!this.initialized) {
      this.initialized = true
      if (this.historyPath) {
        try { this.history = new ThroughputHistory(await this.historyPath()); await this.history.load() }
        catch { this.history.persistence = 'error' }
      }
    }
    const result = new Map<string, AgentActivitySnapshot>()
    const alive = new Set<string>()
    const queue = [...panes]
    const worker = async (): Promise<void> => {
      for (let pane = queue.shift(); pane; pane = queue.shift()) {
        const session = pane.kind === 'claude' ? pane.claudeSessionId : pane.codexSessionId
        if (!session) { result.set(pane.sessionId, empty('unresolved-session')); continue }
        const key = JSON.stringify([pane.kind, session])
        alive.add(key)
        let entry = this.entries.get(key)
        if (!entry) {
          entry = { tail: new ActivityTail(new ActivityParser(pane.kind, session, new ThroughputTracker(pane.kind, session, this.history.get(pane.kind, session)))), path: null, resolveAt: 0, checkedAt: 0, available: false }
          this.entries.set(key, entry)
        }
        const now = Date.now()
        if (now - entry.checkedAt >= 1000) {
          // Set before awaiting so duplicate panes for the same session share a reader.
          entry.checkedAt = now
          try {
            if (!entry.path && now >= entry.resolveAt) {
              entry.resolveAt = now + 30_000
              entry.path = await this.resolve(pane.kind, session, pane.cwd)
            }
            if (entry.path) { await entry.tail.poll(entry.path); entry.available = true }
          } catch { entry.path = null; entry.available = false; entry.resolveAt = now + 30_000 }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, panes.length) }, worker))
    // Checkpoint once per existing batch, never per record/token. Closed sessions remain bounded history.
    for (const entry of this.entries.values()) {
      const parser = entry.tail.parser
      this.history.update(parser.provider, parser.sessionId, parser.throughput.export())
    }
    await this.history.flush()
    if (Date.now() - this.metricsAt >= 1000) this.metricsAt = Date.now()
    const providerMetrics = { claude: this.history.snapshot('claude', this.metricsAt), codex: this.history.snapshot('codex', this.metricsAt) }
    const active = { claude: new Set<string>(), codex: new Set<string>() }
    const profiles = new Map<string, InstrumentProfile>()
    const groups = new Map<string, { provider: 'claude' | 'codex'; profile: InstrumentProfile; sessions: Set<string>; active: Set<string> }>()
    for (const pane of panes) {
      const session = pane.kind === 'claude' ? pane.claudeSessionId : pane.codexSessionId
      if (pane.state === 'working') active[pane.kind].add(session ? `native:${session}` : `pane:${pane.sessionId}`)
      if (!session) continue
      const key = JSON.stringify([pane.kind, session])
      const profile = this.lookupProfile ? await this.lookupProfile(pane.kind, session).catch(() => null) : null
      if (!profile) continue
      profiles.set(key, profile)
      const groupKey = `${pane.kind}:${profile.id}`
      const group = groups.get(groupKey) ?? { provider: pane.kind, profile, sessions: new Set<string>(), active: new Set<string>() }
      group.sessions.add(session); if (pane.state === 'working') group.active.add(session)
      groups.set(groupKey, group)
    }
    const instruments = {
      claude: this.history.instrument('claude', this.metricsAt, active.claude.size),
      codex: this.history.instrument('codex', this.metricsAt, active.codex.size),
    }
    const accountInstruments = new Map<string, ThroughputInstrument>()
    for (const [key, g] of groups) accountInstruments.set(key, this.history.instrument(g.provider, this.metricsAt, g.active.size, g.profile, [...g.sessions]))
    // Snapshot after every reader finishes, including duplicate session panes.
    for (const pane of panes) {
      const session = pane.kind === 'claude' ? pane.claudeSessionId : pane.codexSessionId
      const entry = session ? this.entries.get(JSON.stringify([pane.kind, session])) : undefined
      if (!entry) { result.set(pane.sessionId, { ...empty('unresolved-session'), providerInstrument: instruments[pane.kind] }); continue }
      if (pane.kind === 'claude' && session) {
        for (const hook of this.pendingHooks.get(session) ?? []) entry.tail.parser.compaction.hook(hook.event, hook.at)
        this.pendingHooks.delete(session)
      }
      const compaction = entry.tail.parser.compaction.snapshot()
      const profile = profiles.get(JSON.stringify([pane.kind, session]))
      if (pane.kind === 'claude' && session && this.lookupClaudeQuota) {
        const q = await this.lookupClaudeQuota(session).catch(() => null)
        entry.tail.parser.throughput.observeQuota(q?.sessionId === session ? q.windows : [], q?.observedAt ?? this.metricsAt, 'claude-statusline')
      }
      const throughput = entry.tail.parser.throughput.snapshot(this.metricsAt, profile?.id ?? null)
      if (!entry.available) throughput.freshness = 'unavailable'
      const metrics = { providerInstrument: instruments[pane.kind], accountInstrument: profile ? accountInstruments.get(`${pane.kind}:${profile.id}`) ?? null : null, throughput, providerThroughput: providerMetrics[pane.kind], throughputPersistence: this.history.persistence }
      result.set(pane.sessionId, entry.available ? {
        latest: entry.tail.parser.latest, active: entry.tail.parser.active,
        availability: 'available', historyLimited: entry.tail.historyLimited, compaction, ...metrics,
      } : { ...empty('unavailable'), compaction, ...metrics })
    }
    for (const key of this.entries.keys()) if (!alive.has(key)) this.entries.delete(key)
    for (const session of this.pendingHooks.keys()) if (!alive.has(JSON.stringify(['claude', session]))) this.pendingHooks.delete(session)
    return result
  }
}

export const agentActivity = new AgentActivityService(async (provider, session, cwd) => {
  const { getAdapter } = await import('../agent-adapters')
  return await getAdapter(provider)?.resolveConversationPath?.(session, cwd) ?? null
}, async () => {
  const { app } = await import('electron')
  const { join } = await import('node:path')
  return join(app.getPath('userData'), 'throughput-history-v1.json')
}, lookupInstrumentProfile, async session => {
  const { getClaudePlanUsageSync } = await import('../settings')
  if (!getClaudePlanUsageSync()) return null
  const { claudePlanUsage } = await import('./claude-plan-usage')
  await claudePlanUsage.load()
  return claudePlanUsage.quota(session)
})
