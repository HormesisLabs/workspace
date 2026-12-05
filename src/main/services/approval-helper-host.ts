import { eq } from 'drizzle-orm'
import { tabStore } from './tab-store'
import { ptyManager } from './pty-manager'
import { LEAD_GROUP, routingLeadMembership } from '../../shared/lead-membership'
import { leaves } from '../../shared/splitTree'
import { HELPER_GROUP, HELPER_ROLE, HelperAttachments, PROJECT_HELPER, isExpensive, isFable, isHelperModel, isSonnet, routineCoordinator, type HelperMiss, type HelperPane } from './approval-helper'
import { HELPER_MODEL_IDS, withClaudeModel, type HelperModel } from '../../shared/agent-model'
import { getHelperModelSync } from './settings'
import { pushToast } from './toast'
import { getLogger } from './logger'
import { queueApprovalDigest } from './approval-digest-host'
import { helperDecisions, recordHelperDecision, type HelperDecision } from './approval-decisions'
import { randomUUID } from 'node:crypto'

const log = () => getLogger('approval-helper')
/** One visible notice per owner per run, for what only a human (or a promotion) fixes: ambiguous helpers, a failed
 *  spawn. A helper that is only not up yet (restoring, queued for the budget) is logged once per owner until it is. */
const noticed = new Set<string>()
const unavailableLogged = new Set<string>()
/** Projects whose helper Workspace already started (or tried to) in this run: at most one automatic spawn each. */
const spawnedFor = new Set<string>()
/** The owner whose item started a project's helper (its account and folder are the fallbacks). */
const projectAsker = new Map<string, string>()
/** Projects where this run actually started a helper (the "started" notice is said only then). */
const startedFor = new Set<string>()
function notice(owner: HelperPane, detail: string): void {
  if (noticed.has(owner.paneId)) return
  noticed.add(owner.paneId)
  pushToast({ severity: 'warn', title: 'Approvals helper missing', detail: `${owner.name}: ${detail}, so routine approvals still reach this Fable/Codex pane.` })
}
function missing(owner: HelperPane, why: HelperMiss): void {
  if (why === 'unavailable') {
    if (!unavailableLogged.has(owner.paneId)) log().info('helper not up; routine items use the owner for now', { owner: owner.paneId })
    unavailableLogged.add(owner.paneId)
    return
  }
  if (why === 'ambiguous') return notice(owner, 'more than one approvals helper (or one not on Sonnet or Opus) is attached to it')
  if (!owner.projectId) return notice(owner, 'it belongs to no project, so no project approvals helper can be started')
  void spawnProjectHelper(owner.projectId, owner.paneId)
}
function rows(): HelperPane[] {
  return tabStore.list().flatMap(t => leaves(t.tree).filter(l => l.paneKind === 'claude' || l.paneKind === 'codex').map(l => ({
    paneId: l.id, sessionId: l.sessionId ?? '', name: l.agentIdentity?.name ?? l.title ?? t.title, kind: l.paneKind,
    projectId: t.domainId, model: l.model, lead: !!l.mainLead || routingLeadMembership({ group: t.group, agentIdentity: l.agentIdentity, leftLeadAt: l.leftLeadAt }) !== null,
    // A rotated helper's successor carries the link (context-caps); the archived predecessor no longer serves.
    helperFor: l.archived?.rotatedTo ? undefined : followRotation(l.approvalHelperFor),
    // An asleep (archived) helper is reachable: queueInput wakes it. One queued for the budget or restoring is not yet.
    available: !l.spawnFailed && !l.restoring && !!l.sessionId && !ptyManager.budgetHold?.(l.sessionId) && (!!l.archived || !!ptyManager.getSession(l.sessionId)),
  })))
}
/** A helper's lead rotated (context caps): the link follows `rotatedTo` to the successor. */
function followRotation(paneId: string | undefined): string | undefined {
  let id = paneId
  for (let hop = 0; id && id !== PROJECT_HELPER && hop < 16; hop++) {
    const next = tabStore.findPaneById(id)?.leaf.archived?.rotatedTo?.paneId
    if (!next) break
    id = next
  }
  return id
}
/** The coordinator of a routine item addressed to `owner`: for a Fable or Codex pane, an approvals helper (its own,
 *  else its project's); otherwise `owner` itself. `leadsOnly` keeps a non-lead's own notices (delivery-watch) with it.
 *  Fails open: any lookup error keeps today's route (an unknown pane, an older test adapter, a store mid-restore). */
export function routineOwner<T extends { paneId: string; sessionId: string; name: string }>(owner: T, opts: { leadsOnly?: boolean } = {}): T {
  try {
    const all = rows()
    const row = all.find(p => p.paneId === owner.paneId)
    if (!row || !isExpensive(row)) return owner
    const target = routineCoordinator(row, all, missing, opts)
    if (target.paneId === owner.paneId) return owner
    unavailableLogged.delete(owner.paneId)
    return { ...owner, paneId: target.paneId, sessionId: target.sessionId, name: target.name }
  } catch (error) {
    log().warn('routine owner lookup failed; owner route kept', { owner: owner.paneId, error: String(error) })
    return owner
  }
}
export function routineSession(sessionId: string, opts: { leadsOnly?: boolean } = {}): string {
  try {
    const found = tabStore.findPaneBySessionId(sessionId)
    return found ? routineOwner({ paneId: found.leaf.id, sessionId, name: found.leaf.agentIdentity?.name ?? 'Lead' }, opts).sessionId : sessionId
  } catch { return sessionId }
}
/** Is this pane an approvals helper? Its own asks go to its owner unrouted, never back to a helper (no loop). */
export function isApprovalHelper(paneId: string): boolean {
  try { return !!tabStore.findPaneById(paneId)?.leaf.approvalHelperFor } catch { return false }
}
async function projectPath(projectId: string): Promise<string | null> {
  try {
    // Lazy: most callers never spawn a helper, and the database module is heavy.
    const { getDb, domains } = await import('./database')
    const p = getDb().select({ path: domains.projectPath }).from(domains).where(eq(domains.id, projectId)).get()?.path
    return p && p.startsWith('/') && p !== '/' ? p : null
  } catch { return null }
}
type SpawnSpec = { key: string; cwd: string; projectId: string | null; title: string; group: string; helperFor: string; spawnedBy?: string; account?: string }
function spawnHelper(s: SpawnSpec, model: HelperModel): string {
  const id = HELPER_MODEL_IDS[model]
  const sessionId = ptyManager.create({ cwd: s.cwd, domainId: s.projectId ?? undefined, kind: 'claude', autoCommand: withClaudeModel('claude', id), accountProfileId: s.account, demand: 'spawn' })
  try {
    const tab = tabStore.addTab({ sessionId, domainId: s.projectId, cwd: s.cwd, title: s.title, paneKind: 'claude', agentRole: HELPER_ROLE, model: id, ...(s.spawnedBy ? { spawnedByPaneId: s.spawnedBy } : {}), approvalHelperFor: s.helperFor, activate: false })
    tabStore.setTabGroup(tab.id, s.group)
    log().info('helper attached', { key: s.key, helper: tab.activePaneId })
    // Its brief rides on every routed message (helperBrief), so a helper still queued for the budget loses nothing.
    return tab.activePaneId
  } catch (error) {
    ptyManager.kill(sessionId)
    throw error
  }
}
/** T-65DHC7: helpers (project and key: a lead's pane id, or `project:<id>`) that already fell back to Opus in this run. */
const fellBack = new Set<string>()
const onceKey = (s: { projectId: string | null; key: string }): string => `${s.projectId ?? ''}|${s.key}`
/** On the model Settings name for its project (Sonnet unless changed). A Sonnet helper that cannot start falls back to
 *  Opus once, visibly; an Opus helper that cannot start fails as before (a notice, no retry). */
function startHelper(s: SpawnSpec): string {
  // After a fallback, this helper stays on Opus for the run: Sonnet already could not run here.
  const model: HelperModel = fellBack.has(onceKey(s)) ? 'opus' : getHelperModelSync(s.projectId)
  try { return spawnHelper(s, model) } catch (error) {
    if (model !== 'sonnet') throw error
    return fallBackToOpus(s, String(error instanceof Error ? error.message : error))
  }
}
function fallBackToOpus(s: SpawnSpec, why: string): string {
  fellBack.add(onceKey(s))
  const paneId = spawnHelper(s, 'opus')
  log().warn('Sonnet helper could not run; started on Opus once', { key: s.key, why })
  pushToast({ severity: 'warn', title: 'Approvals helper on Opus', detail: `${s.title}: the Sonnet approvals helper could not run (${why}), so Workspace started it on Opus, once. Its model is in Settings → Claude & Codex and in Project settings.`, ...(s.projectId ? { source: { domainId: s.projectId } } : {}) })
  return paneId
}
/** T-FSEMWE: helper panes that completed a turn in this run (like `fellBack`, not kept across a restart). */
const ranOnce = new Set<string>()
/** Claude's Stop from a pane's own conversation (api-server, after the foreign-session check): a helper's turn completed. */
export function helperTurnCompleted(sessionId: string): void {
  const leaf = tabStore.findPaneBySessionId(sessionId)?.leaf
  if (leaf?.approvalHelperFor) ranOnce.add(leaf.id)
}
/** T-65DHC7: Claude's StopFailure for a pane's own conversation (api-server). A Sonnet approvals helper that cannot run
 *  is closed and replaced by an Opus helper with the same attachment, once per helper per run. Returns whether it was.
 *  T-FSEMWE (Lena): "cannot run" means a failure before the helper's first completed turn, whatever its class. After it,
 *  no class swaps the model: a limit is the account's (placement, auto-switch), anything else is that turn's. */
export function helperTurnFailed(sessionId: string, error: string): boolean {
  try {
    const found = tabStore.findPaneBySessionId(sessionId)
    const leaf = found?.leaf
    if (!found || !leaf?.approvalHelperFor || !isSonnet(leaf.model) || ranOnce.has(leaf.id)) return false
    const tab = tabStore.list().find(t => t.id === found.tabId)
    const projectId = tab?.domainId ?? null
    const key = leaf.approvalHelperFor === PROJECT_HELPER ? `project:${projectId}` : leaf.approvalHelperFor
    if (fellBack.has(onceKey({ projectId, key }))) return false
    const spec: SpawnSpec = { key, cwd: leaf.cwd ?? '', projectId, title: leaf.title ?? tab?.title ?? HELPER_ROLE, group: tab?.group ?? HELPER_GROUP, helperFor: leaf.approvalHelperFor, spawnedBy: leaf.spawnedByPaneId, account: leaf.accountProfileId }
    if (!spec.cwd) return false
    // Closed first: two helpers on one lead would read as ambiguous and keep routine items on the expensive owner.
    if (tab && leaves(tab.tree).length === 1) tabStore.removeTab(tab.id)
    else tabStore.closePane(found.tabId, leaf.id)
    fallBackToOpus(spec, `its first turn failed: ${error}`)
    return true
  } catch (err) {
    log().warn('helper fallback failed', { sessionId, error: String(err) })
    return false
  }
}
const attachments = new HelperAttachments(async key => {
  if (key.startsWith('project:')) {
    const projectId = key.slice('project:'.length)
    const all = rows()
    if (all.some(p => p.helperFor && p.projectId === projectId && isHelperModel(p.model))) return
    const owner = all.find(p => p.paneId === projectAsker.get(projectId))
    const ownerLeaf = owner && tabStore.findPaneById(owner.paneId)?.leaf
    const cwd = (await projectPath(projectId)) ?? ownerLeaf?.cwd
    if (!cwd) throw new Error('no project folder for the helper')
    startHelper({ key, cwd, projectId, title: HELPER_ROLE, group: HELPER_GROUP, helperFor: PROJECT_HELPER, account: ownerLeaf?.paneKind === 'claude' ? ownerLeaf.accountProfileId : undefined })
    startedFor.add(projectId)
    return
  }
  const leadId = key
  const found = tabStore.findPaneById(leadId)
  if (!found || !found.leaf.cwd || found.leaf.paneKind !== 'claude' || !isFable(found.leaf.model)) return
  const all = rows(), lead = all.find(p => p.paneId === leadId)
  if (!lead?.lead) return
  // Reuse even asleep/queued helpers; never create a second session to evade admission.
  const existing = all.filter(p => p.helperFor === leadId && p.projectId === lead.projectId)
  if (existing.length) {
    if (existing.length !== 1 || !isHelperModel(existing[0].model)) missing(lead, 'ambiguous')
    return
  }
  // 335 side role: filed in its lead's group (Lead), never a lead itself, drawn right after the lead that spawned it.
  const group = tabStore.list().find(t => t.id === found.tabId)?.group ?? LEAD_GROUP
  // In the project's folder, as the project helper: it coordinates, it never works in the lead's checkout.
  const cwd = (lead.projectId ? await projectPath(lead.projectId) : null) ?? found.leaf.cwd
  startHelper({ key, cwd, projectId: lead.projectId, title: `${lead.name} · approvals`, group, helperFor: leadId, spawnedBy: leadId, account: found.leaf.accountProfileId })
  noticed.delete(leadId)
})
/** A Fable lead's own helper (spawn with lead:true, promoteLead): one per lead, reused across restarts and promotions. */
export function attachApprovalHelper(leadId: string): Promise<void> {
  return attachments.attach(leadId).catch(error => {
    log().warn('helper attachment failed', { leadId, error: String(error) })
    const lead = rows().find(p => p.paneId === leadId)
    if (lead) notice(lead, 'its approvals helper could not be started')
  })
}
/** The project's helper, started by Workspace the first time a Fable/Codex owner there has none: once per project per run,
 *  visibly (group Ops, one notice). A failed start is said once and never retried in this run (no spawn loop). */
export function spawnProjectHelper(projectId: string, ownerPaneId: string): Promise<void> {
  if (spawnedFor.has(projectId)) return Promise.resolve()
  spawnedFor.add(projectId)
  projectAsker.set(projectId, ownerPaneId)
  return attachments.attach(`project:${projectId}`).then(() => {
    if (!startedFor.has(projectId)) return
    pushToast({ severity: 'info', title: 'Approvals helper started', detail: `An approvals helper (group ${HELPER_GROUP}) now settles routine approvals, Codex notices, re-pings and stalls for this project's Fable and Codex panes. Real decisions still reach their lead, batched.`, source: { domainId: projectId } })
  }, error => {
    log().warn('project helper spawn failed', { projectId, error: String(error) })
    const owner = rows().find(p => p.paneId === ownerPaneId)
    if (owner) notice(owner, 'Workspace could not start an approvals helper for its project')
  })
}
export const HELPER_BRIEF = 'You are an approvals helper: you settle routine items for Fable and Codex panes, which never do this themselves. Handle routine permissions, Codex reviewer notices, questions, re-pings and stalls. Use workspace.approvals.list/decide and workspace.questions.list/answer within existing authority. Codex native reviewers and classifier denials stay authoritative. Never ask a Fable or Codex pane to settle routine work. For a real design, scope or coordination decision, use workspace.approvals.proxy({ action: "escalate", key, reason, owner? }) (owner = the pane the item was for; default your lead, else the project lead); Workspace batches those. HEAVY admission goes to workspace.heavy, never a lead.'
export function helperBrief(sessionId: string, text: string): string {
  try { return tabStore.findPaneBySessionId(sessionId)?.leaf?.approvalHelperFor ? `${HELPER_BRIEF}\n\n${text}` : text } catch { return text }
}
/** Where a helper's real decision goes: the named owner (a lead or a Fable/Codex pane of its project), else the lead it is
 *  attached to, else the project's lead (main lead first). Never another helper. */
function decisionTarget(helper: HelperPane, all: HelperPane[], owner: unknown): HelperPane | null {
  const candidates = all.filter(p => !p.helperFor && p.projectId === helper.projectId && p.sessionId)
  if (typeof owner === 'string' && owner) return candidates.find(p => p.paneId === owner && (p.lead || isExpensive(p))) ?? null
  if (helper.helperFor && helper.helperFor !== PROJECT_HELPER) return candidates.find(p => p.paneId === helper.helperFor && p.lead) ?? null
  const leads = candidates.filter(p => p.lead)
  return leads.find(p => tabStore.findPaneById(p.paneId)?.leaf.mainLead) ?? leads[0] ?? null
}
export type EscalateResult = { ok: true; id: string } | { ok: false; status: number; error: string }
const REFUSED: EscalateResult = { ok: false, status: 403, error: 'only an approvals helper (on Sonnet or Opus) may escalate a decision (key and reason required; owner, if named, must be a lead or a Fable/Codex pane of its project)' }
export function escalateHelperDecision(caller: string, body: Record<string, unknown>): EscalateResult {
  const leaf = tabStore.findPaneBySessionId(caller)?.leaf
  if (!leaf?.approvalHelperFor || !isHelperModel(leaf.model)) return REFUSED
  if (typeof body.key !== 'string' || !body.key.trim() || body.key.length > 100 || typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 4000) return REFUSED
  const all = rows(), helper = all.find(p => p.paneId === leaf.id)
  const target = helper && decisionTarget(helper, all, body.owner)
  if (!helper || !target) return REFUSED
  const reason = body.reason
  // 505 review F3: written down BEFORE it is accepted (it has no approval row); no record, no acceptance.
  const record = { id: randomUUID(), at: Date.now(), key: body.key, reason, projectId: helper.projectId, helper: { paneId: helper.paneId, name: helper.name }, owner: { paneId: target.paneId, name: target.name } }
  try { recordHelperDecision(record) } catch (error) {
    log().warn('helper decision not recorded; refused', { helper: helper.paneId, error: String(error) })
    return { ok: false, status: 503, error: 'the decision could not be recorded, so it was not sent: try again' }
  }
  // The helper stays the coordinator: the owner answers IT, never the worker. The helper's own pane is named so the owner
  // can reach it (workspace.agents.queueInput by pane id).
  const queued = queueApprovalDigest({ id: `helper:${helper.paneId}:${body.key}`, lead: target.sessionId,
    text: `[Decision from approvals helper ${helper.name}] ${reason}\nAnswer the helper, not the worker: workspace.agents.queueInput({ paneId: "${helper.paneId}", prompt: "<your decision on ${body.key}>" }). Recorded as ${record.id} (workspace.approvals.list).`,
    current: () => !!tabStore.findPaneBySessionId(caller)?.leaf?.approvalHelperFor,
    failed: () => pushToast({ severity: 'warn', title: 'Helper decision digest undelivered', detail: `${reason} (recorded as ${record.id})`, ttlMs: 0 }),
  })
  if (!queued) log().warn('helper decision recorded but the digest is full; it waits in approvals.list', { id: record.id })
  return { ok: true, id: record.id }
}
/** 505 review F3: the helper decisions addressed to the caller's pane in the last day, for `workspace.approvals.list`. */
export function helperDecisionsFor(callerSession: string, now = Date.now()): HelperDecision[] {
  const paneId = tabStore.findPaneBySessionId(callerSession)?.leaf.id
  return paneId ? helperDecisions({ ownerPaneId: paneId, since: now - 24 * 3_600_000 }) : []
}
