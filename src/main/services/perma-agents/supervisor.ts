import type { AgentPaneState } from '../../../shared/agent-busy'
import { cronMatches, minuteKey, parseCron } from '../agent-graph/cron'
import { evaluateLiveness, type LivenessVerdict } from './liveness'
import type { PermaLibraryEntry } from './loader'
import type { PermaAgent, PermaText } from './schema'
import { FEATURES } from '../../../shared/feature-flags'

/** G1 A2 r2 (PM ruling after Codex's FAIL): a public build runs no agent from project files. A cloned repository's
 *  `.hormesis/agents/` must never spawn, brief, wake or message an agent, and no API call (runNow, template, deliverTo)
 *  may make it. The founder build keeps them; there is no human control to enable one in a public build. */
export const PERMA_NOT_IN_BUILD = 'always-on agents from project files are not available in this build'

/**
 * The perma-agent SUPERVISOR: the loop that makes a definition file into a
 * living agent. Once a minute (and once shortly after boot) it walks every
 * project root, loads `.hormesis/agents/*.json`, and per enabled definition:
 *
 *  - `always-on`: makes sure ONE pane bound to the id is live — spawns and
 *    briefs it when there is none, wakes it when the archive GC or a restart
 *    parked it, restarts it when its agent exited to a shell;
 *  - `scheduled`: fires a TURN when the cron matches (one pane, resumed, gets
 *    the prompt), with the graph scheduler's policies — a missed turn fires
 *    ONCE only when `catchUp` is set, never stacked — and persisted last-fired
 *    minutes so a restart cannot double-fire;
 *  - `on-demand`: nothing, until `runNow` (P2 adds addressing by id);
 *  - `liveness`: when the output artifact is late, escalates to the human
 *    ONCE per episode (the day, or the stale write), not once a minute.
 *
 * Unlike an in-session cron (D35: a CronCreate dies with its session and
 * expires after 7 days), this runs in main and survives restarts.
 *
 * Pure orchestration over an injected host, so it is tested without a
 * terminal. Every action is one host call; every decision is here.
 */

export interface PermaPaneView {
  paneId: string
  tabId: string
  sessionId: string
  archived: boolean
  state: AgentPaneState | 'gone'
  spawnFailed?: boolean
  spawnError?: string
}

export interface PermaSpawnResult {
  paneId: string
  sessionId: string
}

export interface PermaDeliveryResult {
  typed: boolean
  detail: string
}

export interface PermaEscalation {
  domainId: string
  root: string
  agentId: string
  displayName: string
  audience?: string
  title: string
  detail: string
  /** Stable per (agent, kind): the toast dedups on it. */
  incidentId: string
}

export interface PermaState {
  /** `${root}::${id}` → minuteKey of the last scheduled fire. */
  lastFired: Record<string, number>
  /** `${root}::${id}:${kind}` → the episode last escalated. */
  escalated: Record<string, string>
}

export interface PermaHost {
  roots(): Array<{ root: string; domainId: string }>
  load(root: string): PermaLibraryEntry[]
  findPane(domainId: string, agentId: string): PermaPaneView | null
  /** Create the pane bound to `agent` (title, group, identity) — no brief yet. */
  spawn(agent: PermaAgent, root: string, domainId: string): Promise<PermaSpawnResult>
  /** Fresh PTY for an archived pane, resume fired. */
  wake(pane: PermaPaneView): { ok: boolean; sessionId?: string; error?: string }
  /** Kill the pane's PTY and respawn it with its resume command. */
  restart(pane: PermaPaneView): void
  /** Readiness-gated, confirmed where possible. Resolves once typing is over. */
  deliver(sessionId: string, text: string, agent: PermaAgent): Promise<PermaDeliveryResult>
  escalate(e: PermaEscalation): void
  artifactMtime(root: string, relPath: string): number | null
  readText(root: string, t: PermaText): string
  loadState(): PermaState
  saveState(s: PermaState): void
  now(): number
  log: { info(msg: string): void; warn(msg: string): void }
}

/** An agent that exited to its shell is restarted at most this often. */
export const PERMA_RESTART_COOLDOWN_MS = 5 * 60_000
/** Missed-turn scan bound, as the graph scheduler's. */
const CATCH_UP_LIMIT_MINUTES = 60 * 24 * 7
/** A spawn that keeps failing is escalated once per this window. */
const SPAWN_FAILURE_EPISODE_MS = 60 * 60_000

export const permaKey = (root: string, id: string): string => `${root}::${id}`

export interface PermaAgentView {
  id: string
  projectId: string
  root: string
  path: string
  valid: boolean
  errors: string[]
  warnings: string[]
  displayName: string | null
  role: string | null
  group: string | null
  provider: string | null
  lifecycle: string | null
  enabled: boolean
  schedule: string | null
  catchUp: boolean
  /** Epoch ms of the next scheduled turn, when scheduled and computable. */
  nextTurnAt: number | null
  lastTurnAt: number | null
  pane: PermaPaneView | null
  liveness: (LivenessVerdict & { output: string; escalated: boolean }) | null
}

export class PermaSupervisor {
  private state: PermaState
  private restartedAt = new Map<string, number>()
  private inFlight = new Map<string, Promise<unknown>>()
  private pendingTick: Promise<void> | null = null

  constructor(private readonly host: PermaHost) {
    this.state = host.loadState()
  }

  /** One pass at wall-clock `at`. Shared while in flight: a slow spawn must
   *  not let the next tick spawn the same agent twice. */
  tick(at: Date = new Date(this.host.now())): Promise<void> {
    if (!FEATURES.founderTools) return Promise.resolve() // G1 A2: nothing from project files acts in a public build
    if (this.pendingTick) return this.pendingTick
    this.pendingTick = this.tickOnce(at).finally(() => { this.pendingTick = null })
    return this.pendingTick
  }

  private async tickOnce(at: Date): Promise<void> {
    const nowKey = minuteKey(at)
    let dirty = false
    for (const { root, domainId } of this.host.roots()) {
      let entries: PermaLibraryEntry[]
      try {
        entries = this.host.load(root)
      } catch (err) {
        this.host.log.warn(`could not load perma agents in ${root}: ${err}`)
        continue
      }
      for (const entry of entries) {
        const agent = entry.agent
        if (!agent || !agent.enabled) continue
        const key = permaKey(root, agent.id)
        try {
          if (agent.lifecycle === 'always-on') {
            await this.ensureLive(agent, root, domainId, key)
          } else if (agent.lifecycle === 'scheduled' && agent.schedule) {
            if (await this.scheduledTurn(agent, root, domainId, key, at, nowKey)) dirty = true
          }
          if (agent.liveness && this.checkLiveness(agent, root, domainId, key, at.getTime())) dirty = true
        } catch (err) {
          this.host.log.warn(`perma agent ${agent.id} in ${root}: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
    }
    if (dirty) this.host.saveState(this.state)
  }

  /**
   * Make the bound pane live: spawn + brief when absent, wake when archived,
   * restart when its agent exited. Returns the live session id, or null when
   * the host could not provide one (already escalated).
   */
  private async ensureLive(agent: PermaAgent, root: string, domainId: string, key: string): Promise<{ sessionId: string; fresh: boolean } | null> {
    const pane = this.host.findPane(domainId, agent.id)
    if (!pane) {
      const running = this.inFlight.get(key) as Promise<{ sessionId: string; fresh: boolean } | null> | undefined
      if (running) return running
      const p = this.spawnAndBrief(agent, root, domainId, key).finally(() => { this.inFlight.delete(key) })
      this.inFlight.set(key, p)
      return p
    }
    if (pane.archived) {
      const res = this.host.wake(pane)
      if (!res.ok || !res.sessionId) {
        this.escalateOnce(agent, root, domainId, key, 'wake', `wake:${this.hourKey()}`, `${agent.displayName} could not be resumed`, res.error ?? 'wake refused')
        return null
      }
      this.host.log.info(`perma ${agent.id}: woke pane ${pane.paneId} → ${res.sessionId}`)
      return { sessionId: res.sessionId, fresh: false }
    }
    if (pane.spawnFailed) {
      this.escalateOnce(agent, root, domainId, key, 'spawn', `spawn-failed:${pane.spawnError ?? 'unknown'}`, `${agent.displayName} cannot start`, pane.spawnError ?? 'its pane failed to spawn; open it and retry')
      return null
    }
    if (pane.state === 'gone') {
      const last = this.restartedAt.get(key) ?? 0
      const now = this.host.now()
      if (now - last >= PERMA_RESTART_COOLDOWN_MS) {
        this.restartedAt.set(key, now)
        this.host.log.info(`perma ${agent.id}: agent exited; restarting pane ${pane.paneId}`)
        this.host.restart(pane)
        const after = this.host.findPane(domainId, agent.id)
        return after && !after.spawnFailed ? { sessionId: after.sessionId, fresh: false } : null
      }
      return null
    }
    return { sessionId: pane.sessionId, fresh: false }
  }

  private async spawnAndBrief(agent: PermaAgent, root: string, domainId: string, key: string): Promise<{ sessionId: string; fresh: boolean } | null> {
    let spawned: PermaSpawnResult
    try {
      spawned = await this.host.spawn(agent, root, domainId)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.escalateOnce(agent, root, domainId, key, 'spawn', `spawn:${this.hourKey()}`, `${agent.displayName} could not be started`, msg)
      return null
    }
    this.host.log.info(`perma ${agent.id}: spawned pane ${spawned.paneId} (${spawned.sessionId})`)
    let brief: string
    try {
      brief = this.host.readText(root, agent.brief)
    } catch (err) {
      this.escalateOnce(agent, root, domainId, key, 'brief', `brief-unreadable:${this.hourKey()}`, `${agent.displayName} has no readable brief`, err instanceof Error ? err.message : String(err))
      return { sessionId: spawned.sessionId, fresh: true }
    }
    const res = await this.host.deliver(spawned.sessionId, brief, agent)
    if (!res.typed) {
      this.escalateOnce(agent, root, domainId, key, 'brief', `brief-not-typed:${spawned.sessionId}`, `${agent.displayName} did not take its brief`, res.detail)
    } else {
      this.host.log.info(`perma ${agent.id}: brief delivered (${res.detail})`)
    }
    return { sessionId: spawned.sessionId, fresh: true }
  }

  /** Fire a scheduled turn when due. Returns true when state changed. */
  private async scheduledTurn(agent: PermaAgent, root: string, domainId: string, key: string, at: Date, nowKey: number): Promise<boolean> {
    let spec
    try {
      spec = parseCron(agent.schedule!)
    } catch {
      return false // the loader already reports it
    }
    const last = this.state.lastFired[key]
    const due = cronMatches(spec, at) && last !== nowKey
    const missed = agent.catchUp && last !== undefined && last < nowKey - 1 && wasDueBetween(spec, last, nowKey)
    if (!due && !missed) return false
    // Claim the minute before the (slow) spawn: a restart mid-turn re-fires
    // through catchUp, never through a double claim.
    this.state.lastFired[key] = nowKey
    this.host.saveState(this.state)
    this.host.log.info(`perma ${agent.id}: scheduled turn ${missed && !due ? '(catch-up) ' : ''}at minute ${nowKey}`)
    await this.turn(agent, root, domainId, key)
    return true
  }

  /** One turn: the live pane gets the prompt (the brief on a fresh spawn). */
  private async turn(agent: PermaAgent, root: string, domainId: string, key: string): Promise<{ ok: boolean; sessionId?: string; detail: string }> {
    const live = await this.ensureLive(agent, root, domainId, key)
    if (!live) return { ok: false, detail: 'no live pane (see the escalation)' }
    // A fresh spawn was just briefed; only a distinct prompt is sent on top.
    if (live.fresh && !agent.prompt) return { ok: true, sessionId: live.sessionId, detail: 'spawned and briefed' }
    let text: string
    try {
      text = this.host.readText(root, agent.prompt ?? agent.brief)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.escalateOnce(agent, root, domainId, key, 'brief', `prompt-unreadable:${this.hourKey()}`, `${agent.displayName} has no readable prompt`, msg)
      return { ok: false, sessionId: live.sessionId, detail: msg }
    }
    const res = await this.host.deliver(live.sessionId, text, agent)
    if (!res.typed) this.escalateOnce(agent, root, domainId, key, 'turn', `turn-not-typed:${live.sessionId}:${this.hourKey()}`, `${agent.displayName} did not take its turn`, res.detail)
    return { ok: res.typed, sessionId: live.sessionId, detail: res.detail }
  }

  /**
   * `workspace.permaAgents.runNow`: a turn on demand, for any lifecycle. An
   * on-demand agent is spawned (and briefed) here for the first time.
   */
  async runNow(root: string, domainId: string, agentId: string): Promise<{ ok: boolean; sessionId?: string; paneId?: string; detail: string }> {
    if (!FEATURES.founderTools) return { ok: false, detail: PERMA_NOT_IN_BUILD }
    const entry = this.host.load(root).find((e) => e.id === agentId)
    if (!entry) return { ok: false, detail: `no perma agent "${agentId}" in ${root}` }
    if (!entry.agent) return { ok: false, detail: `"${agentId}" is invalid: ${entry.errors.join('; ')}` }
    if (!entry.agent.enabled) return { ok: false, detail: `"${agentId}" is disabled (enabled: false)` }
    const key = permaKey(root, agentId)
    const res = await this.turn(entry.agent, root, domainId, key)
    if (entry.agent.lifecycle === 'scheduled' && res.ok) {
      this.state.lastFired[key] = minuteKey(new Date(this.host.now()))
      this.host.saveState(this.state)
    }
    const pane = this.host.findPane(domainId, agentId)
    return { ...res, paneId: pane?.paneId }
  }

  /**
   * Deliver `text` to a perma agent's pane, making it live first (spawn + brief,
   * or wake when archived). Lead events use it so an archived train lead is
   * woken with its lines instead of holding them (docs/PLAN-TRAIN-LEAD.md s1).
   */
  async deliverTo(root: string, domainId: string, agentId: string, text: string): Promise<{ ok: boolean; sessionId?: string; detail: string }> {
    if (!FEATURES.founderTools) return { ok: false, detail: PERMA_NOT_IN_BUILD }
    const entry = this.host.load(root).find((e) => e.id === agentId)
    if (!entry?.agent) return { ok: false, detail: entry ? `"${agentId}" is invalid: ${entry.errors.join('; ')}` : `no perma agent "${agentId}" in ${root}` }
    if (!entry.agent.enabled) return { ok: false, detail: `"${agentId}" is disabled (enabled: false)` }
    const live = await this.ensureLive(entry.agent, root, domainId, permaKey(root, agentId))
    if (!live) return { ok: false, detail: 'no live pane (see the escalation)' }
    const res = await this.host.deliver(live.sessionId, text, entry.agent)
    return { ok: res.typed, sessionId: live.sessionId, detail: `${live.fresh ? 'spawned+briefed, ' : ''}${res.detail}` }
  }

  /** Returns true when the escalation ledger changed. */
  private checkLiveness(agent: PermaAgent, root: string, domainId: string, key: string, now: number): boolean {
    const verdict = evaluateLiveness(agent.liveness!, this.host.artifactMtime(root, agent.liveness!.output), now)
    const ledgerKey = `${key}:liveness`
    if (!verdict.late) {
      if (ledgerKey in this.state.escalated) {
        delete this.state.escalated[ledgerKey]
        return true
      }
      return false
    }
    if (this.state.escalated[ledgerKey] === verdict.episode) return false
    this.state.escalated[ledgerKey] = verdict.episode!
    this.host.escalate({
      domainId, root, agentId: agent.id, displayName: agent.displayName, audience: agent.liveness!.audience,
      title: `${agent.displayName} is late`, detail: verdict.detail, incidentId: `perma:${key}:liveness`,
    })
    return true
  }

  private escalateOnce(agent: PermaAgent, root: string, domainId: string, key: string, kind: string, episode: string, title: string, detail: string): void {
    const ledgerKey = `${key}:${kind}`
    if (this.state.escalated[ledgerKey] === episode) return
    this.state.escalated[ledgerKey] = episode
    this.host.saveState(this.state)
    this.host.log.warn(`perma ${agent.id}: ${title} — ${detail}`)
    this.host.escalate({ domainId, root, agentId: agent.id, displayName: agent.displayName, audience: agent.liveness?.audience, title, detail, incidentId: `perma:${key}:${kind}` })
  }

  private hourKey(): string {
    return String(Math.floor(this.host.now() / SPAWN_FAILURE_EPISODE_MS))
  }

  /** What `workspace.permaAgents.list` shows. */
  list(opts: { domainId?: string } = {}): PermaAgentView[] {
    const now = this.host.now()
    const out: PermaAgentView[] = []
    for (const { root, domainId } of this.host.roots()) {
      if (opts.domainId && opts.domainId !== domainId) continue
      let entries: PermaLibraryEntry[]
      try { entries = this.host.load(root) } catch { continue }
      for (const e of entries) {
        const a = e.agent
        const key = permaKey(root, e.id)
        const pane = a ? this.host.findPane(domainId, e.id) : null
        const lastFired = this.state.lastFired[key]
        let liveness: PermaAgentView['liveness'] = null
        if (a?.liveness && a.enabled) {
          const v = evaluateLiveness(a.liveness, this.host.artifactMtime(root, a.liveness.output), now)
          liveness = { ...v, output: a.liveness.output, escalated: this.state.escalated[`${key}:liveness`] === v.episode && v.late }
        }
        out.push({
          id: e.id, projectId: domainId, root, path: e.path,
          valid: !!a, errors: e.errors, warnings: e.warnings,
          displayName: a?.displayName ?? null, role: a?.role ?? null, group: a?.group ?? null, provider: a?.provider ?? null,
          lifecycle: a?.lifecycle ?? null, enabled: a?.enabled ?? false,
          schedule: a?.schedule ?? null, catchUp: a?.catchUp ?? false,
          nextTurnAt: a?.lifecycle === 'scheduled' && a.schedule && a.enabled ? nextMatch(a.schedule, now) : null,
          lastTurnAt: lastFired !== undefined ? lastFired * 60_000 : null,
          pane, liveness,
        })
      }
    }
    return out
  }

  /** Test seam. */
  __state(): PermaState {
    return this.state
  }
}

/** Did any minute in (fromKey, toKey) match? Bounded like the graph scheduler. */
function wasDueBetween(spec: ReturnType<typeof parseCron>, fromKey: number, toKey: number): boolean {
  const start = Math.max(fromKey + 1, toKey - CATCH_UP_LIMIT_MINUTES)
  for (let k = start; k < toKey; k++) {
    if (cronMatches(spec, new Date(k * 60_000))) return true
  }
  return false
}

/** The next minute after `now` that matches, within a week; null past that. */
export function nextMatch(schedule: string, now: number): number | null {
  let spec
  try { spec = parseCron(schedule) } catch { return null }
  const from = minuteKey(new Date(now)) + 1
  for (let k = from; k < from + CATCH_UP_LIMIT_MINUTES; k++) {
    if (cronMatches(spec, new Date(k * 60_000))) return k * 60_000
  }
  return null
}
