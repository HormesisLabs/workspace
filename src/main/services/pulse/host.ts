import { routineOwner, helperBrief } from '../approval-helper-host'
import { transcriptWrittenAt } from '../agent-transcript-at'
import { join } from 'path'
import { app, BrowserWindow } from 'electron'
import { eq } from 'drizzle-orm'
import { domains, getDb } from '../database'
import { getLogger } from '../logger'
import { ptyManager } from '../pty-manager'
import { tabStore } from '../tab-store'
import { founderAsks, pushToast, resolveAttentionNotice } from '../toast'
import { listJudgeCards } from '../judge-store'
import { lanes } from '../lanes/host'
import * as surfaces from '../surface-service'
import { IPC } from '../../../shared/ipc-channels'
import { FEATURES } from '../../../shared/feature-flags'
import { rowLeadMembership } from '../../../shared/lead-membership'
import { paneLivenessState, type DigestAsk, type PaneLiveness, type PulseDigestData, type ThreadAsk, type ThreadRecord } from '../../../shared/pulse'
import { digestSink } from './digest-sink'
import { PulseService, PULSE_SOURCE, type PulsePaneInfo, type PulsePorts, type SendStatus } from './service'
import { FilePulseStore } from './store'
import { asleepMs } from '../awake-clock'

/**
 * The live side of Project Pulse (lane 360): panes and leads from the tab store, liveness from pty-manager (states, hook
 * boundaries, the draft inbox) and the transcript file, lane stalls from the lane store, stall escalation through the
 * Needs-you path, the digest through 338's report sink when registered (else a document on the lead's card + one
 * release-class notice), and a push of each changed project to the renderer. Two timers: stalls every 30 s, the digest
 * check every 60 s.
 */

const logger = getLogger('pulse')
export const PULSE_STALL_TICK_MS = 30_000
export const PULSE_DIGEST_TICK_MS = 60_000

type ActivePane = ReturnType<typeof tabStore.listActiveAgentPanes>[number]
type ArchivedPane = ReturnType<typeof tabStore.listArchivedAgentPanes>[number]

function agentPane(paneId: string): (ActivePane | ArchivedPane) | null {
  return tabStore.listActiveAgentPanes().find((p) => p.paneId === paneId) ?? tabStore.listArchivedAgentPanes?.().find((p) => p.paneId === paneId) ?? null
}

function isLeadPane(p: ActivePane | ArchivedPane, mainLead: boolean): boolean {
  return mainLead || p.fleetRole === 'chief' || rowLeadMembership(p) !== null
}

function paneInfo(paneId: string): PulsePaneInfo | null {
  const found = tabStore.findPaneById(paneId)
  if (!found) return null
  const p = agentPane(paneId)
  return {
    paneId,
    name: p?.displayName ?? found.leaf.userTitle ?? found.leaf.agentIdentity?.name ?? paneId,
    projectId: p?.domainId ?? tabStore.getTabDomainId(found.tabId) ?? null,
    sessionId: found.leaf.sessionId ?? null,
    isLead: p ? isLeadPane(p, !!found.leaf.mainLead) : !!found.leaf.mainLead,
    archived: !!found.leaf.archived,
  }
}

/** The project's lead: its main lead (335), else a live lead pane (most recent activity), else an archived one. */
function projectLead(projectId: string): PulsePaneInfo | null {
  const all: Array<ActivePane | ArchivedPane> = [...tabStore.listActiveAgentPanes(), ...(tabStore.listArchivedAgentPanes?.() ?? [])].filter((p) => p.domainId === projectId)
  const leads = all.filter((p) => isLeadPane(p, !!tabStore.findPaneById(p.paneId)?.leaf.mainLead))
  if (!leads.length) return null
  const rank = (p: ActivePane | ArchivedPane) => (tabStore.findPaneById(p.paneId)?.leaf.mainLead ? 0 : 'archived' in p && p.archived ? 2 : 1)
  leads.sort((a, b) => rank(a) - rank(b) || b.lastActivityMs - a.lastActivityMs)
  return paneInfo(leads[0]!.paneId)
}

function transcriptAt(paneId: string, sessionId: string): number | null {
  const leaf = tabStore.findPaneById(paneId)?.leaf
  return leaf ? transcriptWrittenAt({ ...leaf, sessionId }) : null
}

let statesCache: { at: number; states: Record<string, string> } | null = null
let inboxCache: { at: number; inbox: ReturnType<typeof ptyManager.getInboxSnapshot> } | null = null
/** One read of pty-manager's states and inbox per tick (both are fleet-wide maps). */
function shared(now: number) {
  if (!statesCache || now - statesCache.at > 5_000) statesCache = { at: now, states: ptyManager.getAgentStates(now) as Record<string, string> }
  if (!inboxCache || now - inboxCache.at > 5_000) inboxCache = { at: now, inbox: ptyManager.getInboxSnapshot() }
  return { states: statesCache.states, inbox: inboxCache.inbox }
}

function liveness(paneId: string): PaneLiveness | null {
  const found = tabStore.findPaneById(paneId)
  if (!found) return { exists: false, archived: false, exited: false, state: 'unknown', lastOutputAt: null, transcriptAt: null, turnStartedAt: null, progressAt: null, parked: null }
  const leaf = found.leaf
  const sessionId = leaf.sessionId ?? null
  const now = Date.now()
  const { states, inbox } = shared(now)
  const rt = sessionId ? ptyManager.getSessionRuntime(sessionId) : null
  const raw = sessionId ? states[sessionId] : undefined
  const state = paneLivenessState(raw)
  const box = sessionId ? inbox[sessionId] : undefined
  return {
    exists: true,
    archived: !!leaf.archived,
    // A leaf that is neither asleep nor queued for restore yet has no PTY: its agent is gone.
    exited: !leaf.archived && !leaf.restoring && !rt,
    // 694 r1: a leaf asleep or being restored has no live turn: its session table's last word is not its state.
    state: leaf.archived || leaf.restoring ? 'unknown' : state,
    monitoring: !!sessionId && ptyManager.monitoringActive(sessionId, now),
    lastOutputAt: rt?.lastAgentOutputAt || null,
    transcriptAt: sessionId ? transcriptAt(paneId, sessionId) : null,
    turnStartedAt: null,
    progressAt: sessionId ? ptyManager.agentTurnSeenAt(sessionId) ?? null : null,
    parked: box && !box.plumbing ? { count: box.count, oldestAt: box.oldestAt, draft: !!box.draft } : null,
  }
}

async function send(target: PulsePaneInfo, text: string): Promise<SendStatus> {
  if (target.sessionId) text = helperBrief(target.sessionId, text)
  // An archived perma-bound lead is woken through its supervisor (as the lanes' LeadBus does); any other archived pane
  // wakes on queueInput itself.
  if (target.archived) {
    try {
      const perma = await import('../perma-agents/host')
      const t = perma.permaTargetOf(target.paneId)
      if (t) { const r = await perma.permaSupervisor().deliverTo(t.root, t.domainId, t.id, text); return r.ok ? 'delivered' : 'failed' }
    } catch (err) { logger.warn(`[pulse] perma wake for ${target.name} failed: ${err}`) }
  }
  if (!target.sessionId) return 'failed'
  try {
    const handle = ptyManager.queueInput(target.sessionId, text, { source: PULSE_SOURCE })
    const decision = await handle.decided
    if (decision.parked) { void handle.delivery.catch(() => {}); return 'parked' }
    const result = await handle.delivery
    return result.typed || result.method === 'hook' ? 'delivered' : 'failed'
  } catch (err) {
    logger.warn(`[pulse] send to ${target.name} failed: ${err instanceof Error ? err.message : String(err)}`)
    return 'failed'
  }
}

function projectName(projectId: string): string {
  try { return getDb().select({ n: domains.name }).from(domains).where(eq(domains.id, projectId)).get()?.n ?? 'Project' } catch { return 'Project' }
}

function broadcast(projectId: string, threads: ThreadRecord[]): void {
  for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(IPC.PULSE_CHANGED, { projectId, threads })
}

/** Without 338's sink: a document surface on the lead's card (key `pulse-digest`) and one release-class notice
 *  (digest by default; bad digests warn). The lanes' founder brief uses the same path. */
async function fallbackDigest(d: PulseDigestData, lead: PulsePaneInfo | null): Promise<void> {
  if (lead) {
    const caller = { paneId: lead.paneId, tabId: null, projectId: d.projectId, cwd: null }
    const title = `Pulse · ${d.headline}`
    const existing = surfaces.list({ paneId: lead.paneId, viewer: 'document', key: 'pulse-digest' })[0]
    const r = existing ? await surfaces.update({ surfaceId: existing.id, data: { markdown: d.markdown }, title }, caller) : await surfaces.publish({ viewer: 'document', title, key: 'pulse-digest', data: { markdown: d.markdown } }, caller)
    if (!r.ok) logger.warn(`[pulse] digest surface not published: ${r.error}`)
  }
  pushToast({ severity: d.severity === 'bad' ? 'warn' : 'info', title: `${projectName(d.projectId)} · Pulse · ${d.headline}`, detail: d.lines.map(([k, v]) => `${k}: ${v}`).join(' · ').slice(0, 500), ttlMs: 0, attentionClass: 'release', source: { domainId: d.projectId } })
}

function openAsks(projectId: string): DigestAsk[] {
  try {
    return listJudgeCards(() => app.getPath('userData'), { projectId, state: 'pending' }).map((c) => ({ title: c.title || c.question, at: Date.parse(c.createdAt) || Date.now() }))
  } catch { return [] }
}

/** 694 rule 1: an ask the thread holds is unresolved now while its judge card is pending (the judge store, as
 *  `openAsks` below reads it) or its asker's escalation is still open on the founder (toast's own registry). Each store
 *  is read at most once per 5 s for every thread, like the states above.
 *  - A linked card the store does not hold is 'unknown': a corrupt cards file is set aside and the store reads empty
 *    (`judge-store.ts` load), and the store never prunes, so a missing card means its record could not be read (r1).
 *  - An incident counts only from the pane that linked it: its id is the caller's own and may repeat on another pane
 *    (r1). An incident linked with no asker cannot be told apart and never counts. */
let cardsCache: { at: number; states: Map<string, string> } | null = null
let incidentsCache: { at: number; open: Set<string> } | null = null
function askOpen(a: ThreadAsk): boolean | 'unknown' {
  const now = Date.now()
  if (a.kind === 'incident') {
    if (!a.paneId) return false
    if (!incidentsCache || now - incidentsCache.at > 5_000) {
      const open = new Set<string>()
      for (const e of founderAsks()) {
        if (e.kind !== 'escalation' || !e.ref) continue
        const pane = e.payload.agentNotice?.paneId ?? tabStore.findPaneBySessionId(e.sessionId)?.leaf.id
        if (pane) open.add(`${e.ref}\u0000${pane}`)
      }
      incidentsCache = { at: now, open }
    }
    return incidentsCache.open.has(`${a.id}\u0000${a.paneId}`)
  }
  if (!cardsCache || now - cardsCache.at > 5_000) {
    const states = new Map<string, string>()
    try { for (const c of listJudgeCards(() => app.getPath('userData'))) states.set(c.id, c.state) } catch (err) { logger.warn(`[pulse] judge cards unreadable: ${err}`) }
    cardsCache = { at: now, states }
  }
  const state = cardsCache.states.get(a.id)
  return state === undefined ? 'unknown' : state === 'pending'
}

let service: PulseService | null = null
let stallTimer: ReturnType<typeof setInterval> | null = null
let digestTimer: ReturnType<typeof setInterval> | null = null

export function pulse(): PulseService {
  if (service) return service
  const ports: PulsePorts = {
    store: new FilePulseStore(join(app.getPath('userData'), 'pulse'), (m) => logger.warn(m)),
    pane: paneInfo,
    lead: projectLead,
    // 505: a Fable/Codex lead's stall lines go to its Opus approvals helper (founder nudges to an owner never do).
    coordinator: (lead) => {
      if (!lead.sessionId) return lead
      const routed = routineOwner({ ...lead, sessionId: lead.sessionId })
      return routed.paneId === lead.paneId ? lead : paneInfo(routed.paneId) ?? lead
    },
    liveness,
    laneStall: (laneId) => { try { return lanes().get(laneId)?.stalled ?? null } catch { return null } },
    askOpen,
    send,
    escalate: (t, e, owner) => pushToast({
      severity: 'warn',
      agentNotice: {
        kind: 'question', incidentId: `pulse:${t.projectId}:${t.id}:${e.kind}`, paneId: t.owner.paneId, sessionId: owner?.sessionId ?? undefined,
        humanRequest: { basis: 'explicit-escalation', reason: `${t.title}: ${t.stall?.text ?? e.kind}` },
        // 341: a declared need, so the classifier never files it as routine status.
        sourceEvent: 'pulse-stall', needsYou: { ask: 'escalation', need: 'review' },
      },
      title: `Needs you · ${t.title}: ${t.stall?.text ?? 'stalled'}`,
      detail: `${t.owner.name} on "${t.title}". ${e.leadToldAt ? 'The lead was told and did not take it.' : 'No lead is there to take it.'} Open Pulse to interrupt and resume, or open the pane.`,
      ttlMs: 0,
      source: { domainId: t.projectId },
    }) ?? null,
    resolveEscalation: (key) => resolveAttentionNotice(key),
    interrupt: (paneId) => {
      const sessionId = tabStore.findPaneById(paneId)?.leaf.sessionId
      if (!sessionId) return false
      const state = (ptyManager.getAgentStates() as Record<string, string>)[sessionId]
      // Only a running turn, and never while a prompt holds the pane (Esc would answer THAT prompt). 579: a hung turn is one,
      // and the turn this button exists for.
      if (paneLivenessState(state) !== 'working') return false
      // The founder's click IS a human key: it goes through the human-keystroke funnel, like pressing Esc in the pane.
      ptyManager.sendInterrupt(sessionId) // 672b r10: the founder's click: one fenced Esc
      logger.info(`[pulse] Esc sent to ${paneId.slice(0, 8)} (founder: Interrupt and resume)`)
      return true
    },
    openAsks,
    publishDigest: async (d, lead) => {
      const sink = digestSink()
      if (sink) { try { if (await sink(d)) return } catch (err) { logger.warn(`[pulse] digest sink failed, falling back: ${err}`) } }
      await fallbackDigest(d, lead)
    },
    projectName,
    changed: broadcast,
    now: () => Date.now(),
    asleep: asleepMs,
    log: { info: (m) => logger.info(m), warn: (m) => logger.warn(m) },
  }
  service = new PulseService(ports)
  return service
}

/** Founder builds only for now (FEATURES.projectPulse): while off nothing is created, stored or ticked. */
export const pulseEnabled = (): boolean => FEATURES.projectPulse

export function startPulse(): void {
  if (!pulseEnabled() || stallTimer) return
  const svc = pulse()
  stallTimer = setInterval(() => { void svc.tick().catch((err) => logger.warn(`stall tick failed: ${err}`)) }, PULSE_STALL_TICK_MS)
  stallTimer.unref?.()
  digestTimer = setInterval(() => { void svc.digestTick().then((n) => { if (n) logger.info(`digest published for ${n} project(s)`) }).catch((err) => logger.warn(`digest tick failed: ${err}`)) }, PULSE_DIGEST_TICK_MS)
  digestTimer.unref?.()
  logger.info(`pulse started (${svc.projects().length} projects; stall tick 30 s, digest 09:00/17:30)`)
}

export function stopPulse(): void {
  if (stallTimer) clearInterval(stallTimer)
  if (digestTimer) clearInterval(digestTimer)
  stallTimer = digestTimer = null
}
