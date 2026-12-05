import type { RuntimeCapability } from './agent-runtime-capability'
import { stat } from 'fs/promises'
import { classifyPaneLiveness, type LivenessFacts, type LivenessVerdict } from './agent-liveness'
import {
  ackStateOf,
  acknowledgementDeliveryAt,
  activitySinceDelivery,
  chooseProvider,
  providerAvailability,
  unackedAlert,
  unackedRecipient,
  type AckCandidate,
  type Provider,
  type ProviderStatus,
  type QuotaWindow,
} from './provider-availability'
import { getLogger } from './logger'

const logger = getLogger('agent-liveness')

/**
 * The sweep behind `agent-liveness.ts` and `provider-availability.ts`.
 *
 * Everything that decides anything is in those two pure modules; this gathers
 * the facts (PTY, conversation files, scrollback, the interaction ledger),
 * caches the verdicts so `/api/agents/active` can read them synchronously, and
 * does the two things the brief asks for that are not decisions: it tells a
 * human when a pane stops being a real target, and it tells a sender when
 * their assignment never landed.
 *
 * Ports are injected so the whole loop is testable without Electron.
 */

export interface LivenessHostPorts {
  runtimeCapabilities?(now: number): Promise<Map<string, RuntimeCapability>>
  /** Live agent panes, as tab-store lists them. */
  panes(): Array<{
    sessionId: string
    paneId: string
    kind: string
    claudeSessionId: string | null
    codexSessionId: string | null
    codexRolloutPath?: string
    cwd: string
    displayName: string
    restoring?: true
  }>
  /** pty-manager.agentLivenessFacts */
  ptyFacts(sessionId: string): Promise<{
    kind: string
    startedAt: number
    lastAgentOutputAt: number
    deferred: boolean
    agentProcessAlive: boolean | null
    /** First run D1: the CLI isn't installed (the shell said so). */
    cliMissing?: 'claude' | 'codex' | 'antigravity'
  } | null>
  /** The pane's conversation file on disk, or null. */
  conversationPath(pane: { sessionId: string; kind: string; claudeSessionId: string | null; codexSessionId: string | null; antigravitySessionId?: string; codexRolloutPath?: string; cwd: string }): Promise<string | null>
  /** Bounded RAW scrollback tail for a pane. */
  scrollbackTail(paneId: string, maxBytes: number): Promise<string>
  /** Recent ledger rows. */
  interactions(): Promise<AckCandidate[]>
  /** Record the acknowledgement verdict on a ledger row. Never its delivery
   *  status: a delegation the target is working on is not a failed one. */
  markAcknowledgement(id: string, ack: NonNullable<AckCandidate['acknowledgement']>): Promise<void>
  /** Put a notice in an agent pane's inbox (the draft-safe queue). Throws when
   *  the pane cannot take it. */
  tellAgent(sessionId: string, text: string): Promise<void>
  /** A founder toast. Only the founder's own concerns go here. */
  notify(n: { severity: 'warn' | 'error'; title: string; detail: string; sessionId?: string; /** 222: the agent process is gone — a founder item, not a passing toast. */ stopped?: boolean }): void
  /** C1 (357): run after each classification pass, with its verdicts cached (`never-briefed-wiring.ts`). */
  afterLiveness?(sweptAt: number): Promise<void>
  now?(): number
}

/** Only the launch-rejection line is read from scrollback, and the shell writes
 *  it at the very start of the pane — but a stuck pane keeps repainting, so the
 *  tail is where it survives in a capped journal. 64 KB covers several frames. */
const SCROLLBACK_TAIL_BYTES = 64 * 1024

export class AgentLivenessHost {
  private capabilities = new Map<string, RuntimeCapability>()
  private verdicts = new Map<string, LivenessVerdict>()
  private alerted = new Map<string, string>() // sessionId → cause already reported
  private quota = new Map<Provider, QuotaWindow>()
  private timer?: ReturnType<typeof setInterval>
  private sweeping = false
  /** Rows whose notice was placed but whose flag could not be written: never
   *  told twice, even though the ledger does not yet say so. */
  private ackNoticed = new Set<string>()

  constructor(private ports: LivenessHostPorts, private intervalMs = 60_000) {}

  private now(): number {
    return this.ports.now?.() ?? Date.now()
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.sweep().catch((e) => logger.warn(`sweep failed: ${e}`)), this.intervalMs)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }

  /** The cached verdict for a pane; absent until the first sweep has seen it. */
  livenessOf(sessionId: string): LivenessVerdict | undefined {
    return this.verdicts.get(sessionId)
  }

  /** A provider's subscription window is exhausted until `until`. Nothing ever
   *  clears this: `providerAvailability` stops applying it once the clock
   *  passes, which is the auto re-enable. */
  noteQuotaExhausted(provider: Provider, until: number, reason?: string): void {
    this.quota.set(provider, { until, reason })
  }

  providerStatuses(): ProviderStatus[] {
    const now = this.now()
    const panes = this.ports.panes().map((p) => ({
      sessionId: p.sessionId,
      kind: p.kind,
      liveness: this.verdicts.get(p.sessionId) ?? { liveness: 'unknown' as const, cause: null, detail: 'not swept yet' },
    }))
    return providerAvailability(panes, { now, quota: Object.fromEntries(this.quota) as Partial<Record<Provider, QuotaWindow>> })
  }

  /** Where a review should go. `provider: null` means queue or escalate — never
   *  send into a fleet that cannot receive. */
  route(prefer?: Provider): ReturnType<typeof chooseProvider> {
    return chooseProvider(this.providerStatuses(), prefer)
  }

  /** One pass: classify every live agent pane, then chase unacked assignments. */
  async sweep(): Promise<void> {
    if (this.sweeping) return
    this.sweeping = true
    try {
      const sweptAt = await this.sweepLiveness()
      await this.ports.afterLiveness?.(sweptAt).catch((e) => logger.warn(`after-liveness pass failed: ${e}`))
      await this.sweepAcks()
    } finally {
      this.sweeping = false
    }
  }

  /** Returns the pass's time: every verdict this pass wrote has it as `observedAt`. */
  private async sweepLiveness(): Promise<number> {
    const now = this.now()
    this.capabilities = await this.ports.runtimeCapabilities?.(now).catch(() => new Map<string, RuntimeCapability>()) ?? new Map()
    const panes = this.ports.panes()
    const seen = new Set<string>()
    for (const pane of panes) {
      seen.add(pane.sessionId)
      let verdict: LivenessVerdict
      try {
        verdict = await this.classify(pane, now)
      } catch (err) {
        logger.warn(`liveness probe failed for ${pane.sessionId}: ${err}`)
        continue // a failed probe is not evidence; keep the previous verdict
      }
      this.verdicts.set(pane.sessionId, { ...verdict, observedAt: now })
      this.reportTransition(pane, verdict)
    }
    for (const id of [...this.verdicts.keys()]) if (!seen.has(id)) { this.verdicts.delete(id); this.alerted.delete(id) }
    return now
  }

  private async classify(pane: ReturnType<LivenessHostPorts['panes']>[number], now: number): Promise<LivenessVerdict> {
    const pty = await this.ports.ptyFacts(pane.sessionId)
    if (!pty) {
      return { liveness: 'unknown', cause: null, detail: 'no PTY session (archived, or gone since the listing)' }
    }
    let transcript: LivenessVerdict['transcript'] = 'absent'
    const path = await this.ports.conversationPath(pane).catch(() => { transcript = 'unread'; return null })
    if (path) transcript = 'present'
    let writtenAt = 0
    if (path) {
      try {
        writtenAt = (await stat(path)).mtimeMs
      } catch {
        writtenAt = 0
      }
    }
    // Scrollback is only read when the pane has NO session — that is the only
    // branch the launch-rejection line can change, and reading 64 KB per pane
    // per minute across a 250-pane fleet for nothing is not free.
    const needsScrollback = !path || writtenAt === 0
    const facts: LivenessFacts = {
      capability: this.capabilities.get(pane.sessionId),
      kind: pty.kind,
      agentProcessAlive: pty.agentProcessAlive,
      startedAt: pty.startedAt,
      lastAgentOutputAt: pty.lastAgentOutputAt,
      deferred: pty.deferred,
      cliMissing: pty.cliMissing,
      restoring: pane.restoring,
      conversationPath: path,
      conversationWrittenAt: writtenAt,
      scrollbackTail: needsScrollback ? await this.ports.scrollbackTail(pane.paneId, SCROLLBACK_TAIL_BYTES).catch(() => '') : undefined,
      now,
    }
    return { ...classifyPaneLiveness(facts), transcript }
  }

  /** Alert once per pane per cause — a stuck pane stays stuck, and repeating
   *  the toast every minute is how a real signal becomes noise people mute. */
  private reportTransition(pane: { sessionId: string; displayName: string }, v: LivenessVerdict): void {
    if (v.liveness === 'live' || v.liveness === 'unknown') {
      this.alerted.delete(pane.sessionId)
      return
    }
    if (this.alerted.get(pane.sessionId) === v.cause) return
    this.alerted.set(pane.sessionId, v.cause ?? v.liveness)
    // D1: the pane itself already says the CLI isn't installed and offers the
    // install page. It is not an agent that stopped: no alert, no escalation.
    if (v.cause === 'cli-missing') {
      logger.info(`${pane.sessionId} (${pane.displayName}): ${v.detail} — no alert (the pane shows the install notice)`)
      return
    }
    this.ports.notify({
      severity: v.liveness === 'stuck' ? 'error' : 'warn',
      title: v.liveness === 'stuck' ? `${pane.displayName} is not a real target` : `${pane.displayName}: the agent exited`,
      detail: `${v.detail}${v.relaunchable ? ' — relaunch the pane to fix it.' : ''}`,
      sessionId: pane.sessionId,
      ...(v.liveness === 'exited' ? { stopped: true } : {}),
    })
    logger.warn(`${pane.sessionId} (${pane.displayName}): ${v.liveness} [${v.cause}] — ${v.detail}`)
  }

  private async sweepAcks(): Promise<void> {
    const now = this.now()
    let items: AckCandidate[]
    try {
      items = await this.ports.interactions()
    } catch (err) {
      logger.warn(`ack sweep could not read the ledger: ${err}`)
      return
    }
    for (const item of items) {
      const state = ackStateOf(item, now)
      if (state !== 'unacked' && state !== 'flagged') continue
      const deliveredAt = acknowledgementDeliveryAt(item)!
      const evidence = await this.targetActivity(item.target.sessionId, deliveredAt)
      if (evidence) {
        // The target worked after the brief reached it: that IS the
        // acknowledgement, whatever the text receipt said. A flagged row is
        // cleared the same way, so a late start still counts.
        await this.ports.markAcknowledgement(item.id, { state: 'acknowledged', at: now, evidence }).catch((err) =>
          logger.warn(`could not record acknowledgement of ${item.id}: ${err}`))
        continue
      }
      if (state === 'flagged') continue // already told; still silent
      if (this.ackNoticed.has(item.id)) continue // told, but the ledger write failed
      const waitedMs = now - deliveredAt
      // Tell someone FIRST, and only then record the row as flagged: a row is
      // flagged only once a notice was actually placed, so a warning that
      // reached nobody is retried on the next sweep instead of being lost.
      const told = await this.placeUnackedNotice(item, waitedMs)
      if (!told) continue
      this.ackNoticed.add(item.id)
      try {
        await this.ports.markAcknowledgement(item.id, { state: 'unacknowledged', at: now, evidence: `no activity since delivery (receipt: ${item.confirmation ?? 'none'}; told ${told})` })
        this.ackNoticed.delete(item.id) // the ledger remembers it now
      } catch (err) {
        logger.warn(`could not record unacked interaction ${item.id}: ${err}`)
      }
    }
  }

  /** Put the unacknowledged notice where someone will see it; returns who was
   *  told, or null when the sender could not take it yet (the next sweep retries).
   *  An agent sender is told in its inbox, in words addressed to it. 282: the
   *  founder never sees another agent's bookkeeping, not even as a relay: a sender
   *  that is gone, or a message no agent sent, is recorded ('nobody') in the
   *  ledger and the log, where Workspace Health still shows it. */
  private async placeUnackedNotice(item: AckCandidate, waitedMs: number): Promise<'sender' | 'nobody' | null> {
    if (unackedRecipient(item) === 'sender-agent') {
      const { title, detail } = unackedAlert({ ...item, waitedMs })
      try {
        await this.ports.tellAgent(item.source.sessionId, `[workspace] ${title} (interaction ${item.id}): ${detail}`)
        return 'sender'
      } catch (err) {
        if (this.ports.panes().some((p) => p.sessionId === item.source.sessionId)) {
          logger.warn(`could not tell ${item.source.title} that ${item.id} is unacknowledged: ${err}; retrying next sweep`)
          return null
        }
        logger.warn(`could not tell ${item.source.title} that ${item.id} is unacknowledged: ${err}; its pane is gone, so nobody is told`)
        return 'nobody'
      }
    }
    logger.info(`${item.id} is unacknowledged, sent by ${item.source.title} (no agent pane): recorded only`)
    return 'nobody'
  }

  /** Evidence the target did anything after `deliveredAt`, or null when it
   *  has been silent. A probe that fails is not evidence either way, and
   *  silence is only concluded from probes that answered. */
  private async targetActivity(sessionId: string, deliveredAt: number): Promise<string | null> {
    const pty = await this.ports.ptyFacts(sessionId).catch(() => null)
    const pane = this.ports.panes().find((p) => p.sessionId === sessionId)
    let conversationWrittenAt = 0
    const path = pane ? await this.ports.conversationPath(pane).catch(() => null) : null
    if (path) {
      try {
        conversationWrittenAt = (await stat(path)).mtimeMs
      } catch {
        conversationWrittenAt = 0
      }
    }
    return activitySinceDelivery(deliveredAt, { lastAgentOutputAt: pty?.lastAgentOutputAt ?? 0, conversationWrittenAt })
  }
}

export { ackStateOf }
