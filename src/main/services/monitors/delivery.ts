import { routingLeadMembership, type LeadIdentityLike } from '../../../shared/lead-membership'
import { FLAP_WINDOW_MS, leadRetryDelayMs, type DeliveryStatus, type LeadRef, type MonitorIncident, type MonitorIntent, type MonitorManifest, type MonitorRecord } from '../../../shared/monitors'
import { MONITOR_INCIDENT_LABEL, MONITOR_SNOOZE_MS, monitorIncidentAction, monitorIncidentDetail, monitorIncidentTitle, type MonitorIncidentNotice } from '../../../shared/monitor-incident'
import type { DeliveryPort, RowWithdrawal } from './service'

export interface LeadPorts {
  permas(): Array<{ projectId: string; id: string; displayName: string; role: string; enabled: boolean }>
  /** Live rows only, as returned by tabStore.listActiveAgentPanes. */
  panes(): Array<{ paneId: string; domainId: string | null; displayName: string; group?: string | null; agentIdentity?: LeadIdentityLike | null; spawnedByPaneId?: string; leftLeadAt?: number; fleetRole?: string; lastActivityMs: number }>
}

export function resolveLead(projectId: string, ports: LeadPorts): LeadRef | null {
  const perma = ports.permas().filter((p) => p.projectId === projectId && p.enabled && p.role === 'lead').sort((a, b) => a.id.localeCompare(b.id))[0]
  if (perma) return { kind: 'perma', projectId, definitionId: perma.id, name: perma.displayName }
  const pane = ports.panes().filter((p) => p.domainId === projectId && (routingLeadMembership(p) !== null || p.fleetRole === 'chief'))
    .sort((a, b) => b.lastActivityMs - a.lastActivityMs || a.paneId.localeCompare(b.paneId))[0]
  return pane ? { kind: 'pane', paneId: pane.paneId, name: pane.displayName } : null
}

export interface DeliveryReceipt { id: string; status: DeliveryStatus }
export interface DeliveryPorts extends LeadPorts {
  now(): number
  projectName(projectId: string): string
  paneForPerma(lead: Extract<LeadRef, { kind: 'perma' }>): string | null
  /** Persist a deduplicated inbox entry before transport. Uncertain sends stay pending. */
  sendLead(lead: LeadRef, text: string, meta: {
    key: string
    incidentKey: string
    stillWanted(): boolean
    receipt(r: DeliveryReceipt): void
  }): Promise<DeliveryReceipt>
  /** Idempotent durable inbox only: MUST NOT wake an archived lead. */
  resolved(lead: LeadRef, text: string, key: string): Promise<void>
  /** Synchronous emission after the last atomic state check; existing escalation path. 438: `incidentId` is the row's
   *  identity (`needsYouKey`), `monitor` what the row shows (its title, count and last time; Pause / Snooze / Dismiss). */
  raise(input: { projectId: string; incidentId: string; title: string; detail: string; monitor?: MonitorIncidentNotice }): string
  /** 438 r5: 'gone' when there was nothing to clear (cleared before, or never shown); a throw is a failed clear. */
  clear(incidentKey: string, itemId: string | null): void | 'gone'
  /** 438: the row's count and last time, updated in place (no new alert). Optional: shadow mode has no row to update. */
  update?(input: { projectId: string; incidentId: string; title: string; detail: string; monitor: MonitorIncidentNotice }): void
}

/** Who a monitor's lead is, read-only: what shadow mode needs to simulate delivery without any transport. */
export type LeadLookup = LeadPorts & Pick<DeliveryPorts, 'paneForPerma' | 'projectName'>

export const incidentKey = (inc: Pick<MonitorIncident, 'id' | 'episode'>): string => `${inc.id}#${inc.episode}`
/** 438: a Needs-you row's identity: the episode's, plus its round when the row was raised again in the same episode (a
 *  flap after a recovery, a snooze that ran out). Round 0 keeps the pre-438 key, so saved ledgers stay valid. */
export const needsYouKey = (inc: Pick<MonitorIncident, 'id' | 'episode'>, round = 0): string => round ? `${incidentKey(inc)}~${round}` : incidentKey(inc)
const NEEDS_YOU_KINDS = new Set<MonitorIntent['kind']>(['needs-you-raise', 'needs-you-clear', 'needs-you-update', 'needs-you-withdraw'])
/** 438: failing again (a flap inside the settling window) after the recovery took its row away, and the founder did not
 *  dismiss it: the row comes back, as the next round. Read from the incident as delivery sees it (live, or shadow's
 *  simulated row), so both modes decide it the same way. */
const rowGone = (inc: MonitorIncident) => inc.state !== 'resolved' && !!inc.needsYou?.clearedAt && !inc.needsYou.dismissed
const roundOf = (intent: IncidentIntent, inc: MonitorIncident | undefined) => intent.kind === 'needs-you-withdraw' ? intent.round
  : (inc?.needsYouRound ?? 0) + (intent.kind === 'needs-you-raise' && inc && rowGone(inc) ? 1 : 0)
const deliveryKey = (inc: Pick<MonitorIncident, 'id' | 'episode'>, kind: string, round = 0) => `${needsYouKey(inc, round)}:${kind}`
const unowned = (inc: MonitorIncident, now: number) => !inc.ack || inc.ack.leaseUntil <= now
const settled = (inc: MonitorIncident, now: number) => inc.state === 'resolved' && inc.resolvedAt !== null && now - inc.resolvedAt >= FLAP_WINDOW_MS
/** A failed send is retried only after its backoff; pending/parked are reconciled every tick. */
const retryDue = (inc: MonitorIncident, now: number) => inc.delivery?.status !== 'failed' || now - inc.delivery.at >= leadRetryDelayMs(inc.delivery.attempts)
/** 438: the founder dismissed this episode's row, or snoozed it and the snooze still runs. */
const heldByFounder = (inc: MonitorIncident, now: number) => !!inc.needsYou?.dismissed || (inc.snoozedUntil ?? 0) > now
const due = (inc: MonitorIncident, now: number) => inc.state !== 'resolved' && unowned(inc, now) && !heldByFounder(inc, now) && (inc.delivery?.status === 'unreachable' || inc.deadlineAt <= now)

/** 438: what a monitor incident's row shows. */
export function incidentNotice(record: Pick<MonitorRecord, 'key' | 'name'>, inc: MonitorIncident, projectName: string): MonitorIncidentNotice {
  return { monitorKey: record.key, projectName, name: record.name, incidentId: inc.id, episode: inc.episode, ...(inc.needsYouRound ? { round: inc.needsYouRound } : {}), kind: inc.kind,
    entity: inc.entity, failures: inc.failures ?? 1, lastFailAt: inc.lastFailAt }
}
const rowTitle = (record: Pick<MonitorRecord, 'name'>, inc: MonitorIncident, projectName: string) =>
  monitorIncidentTitle({ projectName, name: record.name, kind: inc.kind, entity: inc.entity })

/** Pure restart reconstruction. Deadlines are never computed from tick time. */
export function tick(record: MonitorRecord, manifest: MonitorManifest, now: number, projectName = record.projectId): MonitorIntent[] {
  const intents: MonitorIntent[] = []
  for (const inc of Object.values(record.incidents)) {
    const identity = { incidentId: inc.id, episode: inc.episode }
    if (inc.state === 'resolved') {
      // 438: the founder's row goes with the recovery itself (a clear lost before dispatch is reconstructed here).
      if (inc.needsYou && !inc.needsYou.clearedAt) intents.push({ ...identity, kind: 'needs-you-clear' })
      // A flap inside the window reopens this episode silently: announce "resolved" to the lead only once it can't.
      if (!settled(inc, now)) continue
      if (inc.lead && inc.delivery) intents.push({ ...identity, kind: 'lead-resolved', text: `${projectName} monitor ${manifest.name}: resolved (${inc.detail}).` })
      continue
    }
    // An intent lost between engine save and dispatch is reconstructed here.
    if (manifest.fail.to === 'lead' && (!inc.delivery || ['failed', 'pending', 'parked'].includes(inc.delivery.status)) && retryDue(inc, now)) {
      intents.push({ ...identity, kind: 'lead-message', text: `${projectName} · ${manifest.title} failed: ${inc.detail}. Card in Reports. workspace.monitors.ack({ incident: "${inc.id}", episode: ${inc.episode} }) holds ownership for ${manifest.fail.ackLeaseMin} min.` })
    }
    // 438 r2: a paused monitor is silent: no first escalation, no snooze running out (setPaused re-evaluates on resume).
    if (!record.paused && (!inc.needsYou || inc.needsYou.itemId === null || rowGone(inc)) && due(inc, now)) {
      intents.push({ ...identity, kind: 'needs-you-raise', title: rowTitle(record, inc, projectName), detail: inc.detail })
    }
  }
  return intents
}

export function ack(record: MonitorRecord, manifest: MonitorManifest, id: string, episode: number,
  by: { paneId: string | null; human: boolean }, now: number,
  paneForPerma: DeliveryPorts['paneForPerma'] = () => null): ReturnType<DeliveryPort['ack']> {
  const inc = record.incidents[id]
  if (!inc) return { ok: false, error: 'incident not found' }
  if (inc.episode !== episode) return { ok: false, error: 'stale episode' }
  if (inc.state === 'resolved') return { ok: false, error: 'incident already resolved' }
  const leadPane = inc.lead?.kind === 'pane' ? inc.lead.paneId : inc.lead ? paneForPerma(inc.lead) : null
  if (!by.human && (!by.paneId || !leadPane || by.paneId !== leadPane)) return { ok: false, error: 'only the recorded lead or the human may acknowledge' }
  if (!Number.isFinite(now)) return { ok: false, error: 'invalid acknowledgement time' }
  const leaseUntil = now + manifest.fail.ackLeaseMin * 60_000
  const responsible = by.human ? 'human' : inc.lead?.kind === 'perma' ? `perma:${inc.lead.projectId}:${inc.lead.definitionId}` : `pane:${by.paneId}`
  return { ok: true, leaseUntil, record: { ...record, incidents: { ...record.incidents, [id]: { ...inc, ack: { by: responsible, at: now, leaseUntil } } } } }
}

/**
 * 438: the founder takes a monitor incident's row away. `snooze`: gone now, raised again (a new round) once the snooze
 * has run out if the monitor is still failing. `dismiss`: gone for the rest of this episode; a new episode after a
 * recovery may raise again. `pause` (r2, its monitor was paused): gone with no hold of its own, so a resume that finds
 * it still failing raises it again as a new round. `withdraw` names the raised round to clear (null: no row was up).
 */
export function founderAct(record: MonitorRecord, verb: 'snooze' | 'dismiss' | 'pause', id: string, episode: number, now: number):
  { ok: true; record: MonitorRecord; withdraw: number | null } | { ok: false; error: string } {
  const inc = record.incidents[id]
  if (!inc) return { ok: false, error: 'incident not found' }
  if (inc.episode !== episode) return { ok: false, error: 'stale episode' }
  const round = inc.needsYouRound ?? 0
  const up = !!inc.needsYou && !inc.needsYou.clearedAt
  const next: MonitorIncident = verb === 'dismiss'
    ? { ...inc, needsYou: { itemId: inc.needsYou?.itemId ?? null, raisedAt: inc.needsYou?.raisedAt ?? now, clearedAt: now, dismissed: true } }
    // Any row this episode had (up, or taken by a recovery) was an item of its own: the next raise is a new round.
    : { ...inc, needsYou: null, needsYouRound: inc.needsYou ? round + 1 : round, ...(verb === 'snooze' ? { snoozedUntil: now + MONITOR_SNOOZE_MS } : {}) }
  return { ok: true, record: { ...record, incidents: { ...record.incidents, [id]: next } }, withdraw: up ? round : null }
}

type Update = Parameters<DeliveryPort['dispatch']>[2]
type IncidentIntent = Extract<MonitorIntent, { incidentId: string }>

/** No Electron dependency until the live factory is called. */
export class MonitorDelivery implements Omit<DeliveryPort, 'leads'> {
  private serial = new Map<string, Promise<void | RowWithdrawal>>()
  private completed = new Set<string>()
  constructor(private p: DeliveryPorts) {}

  private remember(key: string): void {
    this.completed.add(key)
    if (this.completed.size > 5000) this.completed.delete(this.completed.values().next().value!)
  }

  tick(record: MonitorRecord, m: MonitorManifest, now: number): MonitorIntent[] { return tick(record, m, now, this.p.projectName(record.projectId)) }
  ack(record: MonitorRecord, m: MonitorManifest, id: string, episode: number, by: { paneId: string | null; human: boolean }, now: number): ReturnType<DeliveryPort['ack']> {
    return ack(record, m, id, episode, by, now, this.p.paneForPerma)
  }

  /** r5: a `needs-you-withdraw` answers what it did (`RowWithdrawal`); every other intent answers nothing. */
  dispatch(record: MonitorRecord, intent: Extract<MonitorIntent, { kind: 'needs-you-withdraw' }>, update: Update): Promise<RowWithdrawal>
  dispatch(record: MonitorRecord, intent: Exclude<MonitorIntent, { kind: 'needs-you-withdraw' }>, update: Update): Promise<void>
  dispatch(record: MonitorRecord, intent: MonitorIntent, update: Update): Promise<void | RowWithdrawal>
  dispatch(record: MonitorRecord, intent: MonitorIntent, update: Update): Promise<void | RowWithdrawal> {
    if (!('incidentId' in intent)) return Promise.resolve()
    // A slow wake must not hold the deadline escalation behind its transport.
    // 438: a Needs-you row's intents are keyed by its round too (a re-raised row is a new item).
    const round = NEEDS_YOU_KINDS.has(intent.kind) ? roundOf(intent, record.incidents[intent.incidentId]) : 0
    const key = intent.kind === 'needs-you-withdraw' ? `${intent.rowId}:needs-you-withdraw` : deliveryKey({ id: intent.incidentId, episode: intent.episode }, intent.kind, round)
    if (this.completed.has(key)) return Promise.resolve(intent.kind === 'needs-you-withdraw' ? 'gone' : undefined)
    // A tick while this key is in flight joins it; it never queues another attempt behind it.
    const running = this.serial.get(key)
    if (running) return running
    const next = this.perform(record, intent, update)
    this.serial.set(key, next)
    void next.finally(() => { if (this.serial.get(key) === next) this.serial.delete(key) }).catch(() => {})
    return next
  }

  private async perform(record: MonitorRecord, intent: IncidentIntent, update: Update): Promise<void | RowWithdrawal> {
    if (intent.kind === 'needs-you-withdraw') {
      // 438: the founder snoozed or dismissed it, or paused its monitor. r5: cleared by the row's saved identity,
      // whatever the incident is now (recovered, or a newer episode), and the answer says whether it was still there.
      const gone = this.p.clear(intent.rowId, null) === 'gone'
      this.remember(`${intent.rowId}:needs-you-withdraw`)
      return gone ? 'gone' : 'cleared'
    }
    // update's callback always sees the current service record, not the copy
    // captured by a scheduler tick. Every await is followed by another check.
    const current = () => update((r) => r).incidents[intent.incidentId]
    const change = (fn: (inc: MonitorIncident) => MonitorIncident) => update((r) => {
      const inc = r.incidents[intent.incidentId]
      return !inc || inc.episode !== intent.episode ? r : { ...r, incidents: { ...r.incidents, [inc.id]: fn(inc) } }
    })
    let inc = current()
    if (!inc || inc.episode !== intent.episode) return
    const round = NEEDS_YOU_KINDS.has(intent.kind) ? roundOf(intent, inc) : 0
    const key = deliveryKey(inc, intent.kind, round), identity = incidentKey(inc), row = needsYouKey(inc, round)
    if (this.completed.has(key)) return
    const projectName = this.p.projectName(record.projectId)
    if (intent.kind === 'lead-message') {
      if (inc.state === 'resolved' || inc.delivery?.status === 'delivered' || inc.delivery?.status === 'unreachable') return
      if (!retryDue(inc, this.p.now())) return
      const lead = inc.lead ?? resolveLead(record.projectId, this.p)
      const reconciling = inc.delivery?.status === 'pending' || inc.delivery?.status === 'parked'
      const attempts = reconciling ? inc.delivery!.attempts : (inc.delivery?.attempts ?? 0) + 1
      change((i) => ({ ...i, lead, delivery: { id: key, status: lead ? 'pending' : 'unreachable', at: this.p.now(), attempts } }))
      const receipt = (r: DeliveryReceipt) => change((i) => {
        if (i.delivery?.attempts !== attempts || i.delivery.status === 'delivered') return i
        if (r.status === 'failed') this.completed.delete(key)
        return { ...i, delivery: { ...i.delivery, id: r.id, status: r.status, at: this.p.now() } }
      })
      if (lead) {
        try {
          const result = await this.p.sendLead(lead, intent.text, { key, incidentKey: identity, receipt, stillWanted: () => {
            const i = current(); return !!i && i.episode === intent.episode && i.state !== 'resolved'
          } })
          receipt(result)
          if (result.status !== 'failed') this.remember(key)
        } catch (err) {
          // Unknown transport failure is retryable, not proof the lead is absent.
          receipt({ id: key, status: 'failed' })
          throw err
        }
      }
      inc = current()
      if (inc?.episode === intent.episode && inc.delivery?.status === 'unreachable') {
        await this.perform(record, { ...intent, kind: 'needs-you-raise', title: rowTitle(record, inc, projectName), detail: inc.detail }, update)
      }
      return
    }
    if (intent.kind === 'lead-resolved') {
      if (!settled(inc, this.p.now()) || !inc.lead || !inc.delivery) return
      await this.p.resolved(inc.lead, intent.text, key)
      this.remember(key)
      return
    }
    if (intent.kind === 'needs-you-clear') {
      // 438: at the recovery itself, not after the lead's settling window. The marker stays (clearedAt): a flap brings
      // the row back as a new round (engine.ts), never this one.
      if (inc.state !== 'resolved' || !inc.needsYou || inc.needsYou.clearedAt) return
      this.p.clear(row, inc.needsYou.itemId)
      change((i) => i.needsYou ? { ...i, needsYou: { ...i.needsYou, clearedAt: this.p.now() } } : i)
      this.remember(key)
      return
    }
    if (intent.kind === 'needs-you-update') {
      if (!inc.needsYou?.itemId || inc.needsYou.clearedAt || inc.state === 'resolved') return
      this.p.update?.({ projectId: record.projectId, incidentId: row, title: rowTitle(record, inc, projectName),
        detail: monitorIncidentDetail(inc.detail), monitor: incidentNotice(record, inc, projectName) })
      return
    }
    if (intent.kind === 'needs-you-raise') {
      // 438 r2: paused is read here, at delivery time, not only when the founder clicked: a pending first escalation, a
      // snooze running out or an unreachable lead raise nothing while the monitor is paused.
      const paused = () => !!update((r) => r).paused
      if (paused() || !due(inc, this.p.now()) || (inc.needsYou?.itemId && !rowGone(inc))) return
      // 438: a row coming back after its recovery is a new item (its round), never the cleared one.
      change((i) => rowGone(i) ? { ...i, needsYou: { itemId: null, raisedAt: this.p.now() }, needsYouRound: round }
        : { ...i, needsYou: i.needsYou ?? { itemId: null, raisedAt: this.p.now() } })
      // No asynchronous boundary between latest-state check and emission.
      inc = current()
      if (!inc || inc.episode !== intent.episode || paused() || !due(inc, this.p.now())) return
      const itemId = this.p.raise({ projectId: record.projectId, incidentId: row, title: rowTitle(record, inc, projectName),
        detail: monitorIncidentDetail(intent.detail), monitor: incidentNotice(record, inc, projectName) })
      change((i) => ({ ...i, needsYou: { itemId, raisedAt: i.needsYou?.raisedAt ?? this.p.now() } }))
    }
  }
}

/**
 * Live wiring stays here to keep the service independent of transport internals.
 * Dependencies load only at factory invocation, so the core tests are pure.
 */
export function createMonitorDelivery(): DeliveryPort {
  let live: MonitorDelivery | null = null
  const ready = createLiveDelivery().then((x) => { live = x.delivery; return x })
  // A failing load remains an error on dispatch; it must not become an empty
  // dedupe ledger. Attach a rejection handler even before the first dispatch.
  void ready.catch(() => {})
  return {
    dispatch: async (r, i, update) => (await ready).delivery.dispatch(r, i, update),
    // The lookups only: shadow mode can never reach sendLead/raise/clear through this.
    leads: async () => { const { ports: l } = await ready; return { permas: l.permas, panes: l.panes, paneForPerma: l.paneForPerma, projectName: l.projectName } },
    tick: (r, m, now) => live ? live.tick(r, m, now) : tick(r, m, now),
    ack: (r, m, id, episode, by, now) => {
      if (live) return live.ack(r, m, id, episode, by, now)
      if (!by.human && r.incidents[id]?.lead?.kind === 'perma') return { ok: false, error: 'lead identity is loading; retry acknowledgement' }
      return ack(r, m, id, episode, by, now)
    },
  }
}

/**
 * 438: a monitor incident's Needs-you item. Titled by the monitor, the script's error as its (cut) detail, and the
 * founder's own ways to take it away: Pause monitor, Snooze 2 h, Dismiss (registered in host.ts). `agentNotice.monitor`
 * tells toast.ts and the renderer it is a monitor, not an agent's question: no asker, no pane, no "Open to answer".
 */
export function monitorToast({ projectId, incidentId, title, detail, monitor }: { projectId: string; incidentId: string; title: string; detail: string; monitor?: MonitorIncidentNotice }) {
  return { severity: 'warn' as const, title, detail, ttlMs: 0, source: { domainId: projectId },
    ...(monitor ? { actions: (['pause', 'snooze', 'dismiss'] as const).map((verb) => ({ label: MONITOR_INCIDENT_LABEL[verb], action: monitorIncidentAction(verb, monitor.incidentId, monitor.episode, monitor.round) })) } : {}),
    agentNotice: { kind: 'question' as const, incidentId, sourceEvent: 'monitor-fail', needsYou: { ask: 'escalation' as const, need: 'review' as const },
      humanRequest: { basis: 'explicit-escalation' as const, reason: title, context: detail }, ...(monitor ? { monitor } : {}) } }
}

async function createLiveDelivery(): Promise<{ delivery: MonitorDelivery; ports: DeliveryPorts }> {
  const [
    { permaLiveHost, permaRoots }, { PermaSupervisor }, { tabStore }, { ptyManager, sanitizePasteBody },
    { transcriptTargetForPane, watchAgentTranscript }, { memoryRequest }, toast, { getDb, domains }, { app, BrowserWindow }, fs, { join },
  ] = await Promise.all([
    import('../perma-agents/host'), import('../perma-agents/supervisor'), import('../tab-store'), import('../pty-manager'),
    import('../agent-receipt'), import('../memory'), import('../toast'), import('../database'), import('electron'), import('fs'), import('path'),
  ])
  const { pushToast, resolveAttentionNotice } = toast
  const logger = permaLiveHost.log

  // Durable logical message/receipt ledger. 'pending' means delivery may have
  // happened; never blindly retype it after a crash. The lead still has the
  // durable memory inbox entry and the incident's original deadline still runs.
  const directory = join(app.getPath('userData'), 'monitors')
  const path = join(directory, 'delivery.json')
  let ledger: Record<string, DeliveryReceipt> = {}
  if (fs.existsSync(path)) ledger = JSON.parse(fs.readFileSync(path, 'utf8'))
  const save = (key: string, receipt: DeliveryReceipt) => {
    const next = { ...ledger, [key]: receipt }
    fs.mkdirSync(directory, { recursive: true })
    fs.writeFileSync(`${path}.tmp`, JSON.stringify(next), 'utf8')
    fs.renameSync(`${path}.tmp`, path)
    ledger = next
  }
  const recipient = (lead: LeadRef) => lead.kind === 'pane' ? `pane:${lead.paneId}` : `perma:${lead.projectId}:${lead.definitionId}`
  const publish = async (lead: LeadRef, text: string, key: string): Promise<string> => {
    const recipientId = recipient(lead)
    // Engine and restart reconstruction can phrase the same incident
    // differently. The first durable message is canonical for that key.
    const rows = await memoryRequest({ action: 'listUpdates', params: { recipientId } }) as Array<{ requestKey: string; content: string }>
    const existing = rows.find((r) => r.requestKey === key)
    if (existing) return existing.content
    await memoryRequest({ action: 'publishUpdate', params: { recipientId, requestKey: key, version: '1', author: 'workspace:monitors', content: text } })
    return text
  }
  const paneForPerma: DeliveryPorts['paneForPerma'] = (lead) => {
    const rows = tabStore.listPermaPanes().filter((p) => p.domainId === lead.projectId && p.permaAgentId === lead.definitionId)
    return (rows.find((p) => !p.archived) ?? rows[0])?.paneId ?? null
  }
  const projectName = (id: string) => getDb().select().from(domains).all().find((p) => p.id === id)?.name ?? id

  // Scoped supervisors reuse ensureLive/deliverTo but route their failure into
  // THIS monitor incident, never the supervisor's independent founder alert.
  const sends = new Map<string, Promise<DeliveryReceipt>>()
  const ports: DeliveryPorts = {
    now: Date.now, projectName, paneForPerma,
    panes: () => tabStore.listActiveAgentPanes(),
    permas: () => permaRoots().flatMap(({ root, domainId }) => permaLiveHost.load(root).flatMap((e) => e.agent ? [{ ...e.agent, projectId: domainId }] : [])),
    resolved: async (lead, text, key) => {
      if (ledger[key]?.status === 'delivered') return
      const paneId = lead.kind === 'perma' ? paneForPerma(lead) : lead.paneId
      await publish(paneId ? { kind: 'pane', paneId, name: lead.name } : lead, text, key)
      save(key, { id: key, status: 'delivered' })
    },
    raise: ({ projectId, incidentId, title, detail, monitor }) => {
      const key = `${incidentId}:needs-you-raise`
      if (ledger[key]?.status === 'delivered') return ledger[key].id
      if (!BrowserWindow.getAllWindows().length) throw new Error('monitor escalation awaits a Workspace window')
      // Same producer shape as /api/tasks/escalate, through toast.ts's existing
      // incident and 297 founder-alert dedupe. No synthetic agent/pane identity.
      // 341 (release273): only a DECLARED ask reaches Needs you; an undeclared escalation whose text has no question
      // or decision words is classed status and dropped. A failing monitor the lead didn't take is the founder's to look at.
      // The attention key is toast's own (origin, incident, kind, responder): keep what pushToast returns, never rebuild it.
      // Undefined = the founder's mute / attention policy held it: recorded as raised (nothing to clear), never retried.
      const attentionKey = pushToast(monitorToast({ projectId, incidentId, title, detail, monitor })) ?? ''
      save(key, { id: attentionKey, status: 'delivered' })
      return attentionKey
    },
    // 438: a repeat failure while the row is up: the same incident pushed again is an in-place update (toast.ts's
    // incident dedupe: no new card, no alert), carrying the new count and time.
    update: (input) => { if (BrowserWindow.getAllWindows().length) pushToast(monitorToast(input)) },
    clear: (identity, itemId) => {
      const key = `${identity}:needs-you-clear`
      if (ledger[key]?.status === 'delivered') return 'gone'
      // Pane-less incidents use the shared attention key, not pane attribution.
      const attentionKey = itemId ?? ledger[`${identity}:needs-you-raise`]?.id
      if (!attentionKey) return 'gone'
      if (!BrowserWindow.getAllWindows().length) throw new Error('monitor recovery awaits a Workspace window')
      resolveAttentionNotice(attentionKey)
      save(key, { id: identity, status: 'delivered' })
      return undefined
    },
    sendLead: async (lead, text, meta) => {
      text = await publish(lead, text, meta.key)
      const saved = ledger[meta.key]
      if (saved && saved.status !== 'failed') return saved
      const lockKey = recipient(lead)
      const prior = sends.get(lockKey)
      const send = async (): Promise<DeliveryReceipt> => {
        if (!meta.stillWanted()) return { id: meta.key, status: 'pending' }
        save(meta.key, { id: meta.key, status: 'pending' })
        const report = (status: DeliveryStatus, id = meta.key) => {
          if (ledger[meta.key]?.status === 'delivered') return ledger[meta.key]
          if ((status === 'pending' || status === 'parked') && ledger[meta.key]?.status === 'unreachable') return ledger[meta.key]
          const receipt = { id, status }
          save(meta.key, receipt); meta.receipt(receipt)
          return receipt
        }
        const toPane = async (sessionId: string): Promise<DeliveryReceipt> => {
          const leaf = tabStore.findPaneBySessionId(sessionId)?.leaf
          const target = transcriptTargetForPane(leaf ? { kind: leaf.paneKind, claudeSessionId: leaf.claudeSessionId, codexSessionId: leaf.codexSessionId, codexRolloutPath: leaf.codexRolloutPath, cwd: leaf.cwd } : null, ptyManager.getAssignedClaudeSessionId(sessionId))
          let watch: Awaited<ReturnType<typeof watchAgentTranscript>> | null = null
          const handle = ptyManager.queueInput(sessionId, text, { source: 'Workspace monitors', stillWanted: meta.stillWanted,
            beforeDeliver: async () => { watch = target ? await watchAgentTranscript(target).catch(() => null) : null },
          })
          const settled = handle.delivery.then(async (result) => {
            if (result.withdrawn) return report('pending', handle.itemId)
            if (!result.submitted) return report('pending', handle.itemId)
            if (result.method === 'hook') return report('delivered', handle.itemId)
            const confirmation = watch ? await watch.confirm(sanitizePasteBody(text.replace(/[\r\n]+$/, ''))) : null
            return report(confirmation?.status === 'confirmed' ? 'delivered' : 'pending', handle.itemId)
          }, () => report(tabStore.findPaneBySessionId(sessionId) ? 'failed' : 'unreachable', handle.itemId))
          void settled.catch((err) => logger.warn(`monitor receipt: ${String(err)}`))
          const decision = await handle.decided
          if (decision.parked) return report('parked', handle.itemId)
          return report('pending', handle.itemId)
        }
        if (lead.kind === 'pane') {
          const p = tabStore.listActiveAgentPanes().find((p) => p.paneId === lead.paneId)
          return p ? toPane(p.sessionId) : report('unreachable')
        }
        const root = permaRoots().find((p) => p.domainId === lead.projectId)?.root
        if (!root) return report('unreachable')
        let result: DeliveryReceipt | null = null
        const supervisor = new PermaSupervisor({ ...permaLiveHost,
          loadState: () => ({ lastFired: {}, escalated: {} }), saveState: () => {},
          escalate: () => { /* deliverTo returns failure; one monitor incident owns it. */ },
          deliver: async (sessionId, body, agent) => {
            if (body !== text) return permaLiveHost.deliver(sessionId, body, agent)
            result = await toPane(sessionId)
            return { typed: result.status === 'delivered', detail: result.status }
          },
        })
        await supervisor.deliverTo(root, lead.projectId, lead.definitionId, text)
        return result ?? report('unreachable')
      }
      const pending = (prior ?? Promise.resolve({ id: '', status: 'pending' as const })).catch(() => ({ id: '', status: 'failed' as const })).then(send)
      sends.set(lockKey, pending)
      try { return await pending }
      finally { if (sends.get(lockKey) === pending) sends.delete(lockKey) }
    },
  }
  return { delivery: new MonitorDelivery(ports), ports }
}
