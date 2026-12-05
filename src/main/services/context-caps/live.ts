/**
 * Live wiring for the context caps host: the ledger, the tab store, the PTY
 * manager, lanes, capacity, the judge and the retirement record.
 */
import { app, type IpcMain } from 'electron'
import { successorOrigin } from './successor-origin'
import { isSecondaryInstance } from '../instance'
import { randomUUID } from 'crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { eq } from 'drizzle-orm'
import { domains, getDb } from '../database'
import { getLogger } from '../logger'
import { ptyManager } from '../pty-manager'
import { tabStore } from '../tab-store'
import { resourceLedger } from '../resources/ledger-live'
import { lanes as laneService, setCapacityHoldResolver, setCapacityReleaser } from '../lanes/host'
import { permaBindingOf } from '../perma-agents/host'
import { capacityForProfile } from '../accounts/capacity-host'
import { accountFacts, allAccountFacts, prepareAccountFacts } from '../accounts/account-facts'
import { buildRecord, liveRetireDeps, writeRecord } from '../retire-host'
import { logArchiveEvent } from '../pane-archive-host'
import { awaitJudge, getJudge, listJudge, postJudgeCard, withdrawJudge } from '../judge-service'
import type { JudgeCard } from '../../../shared/judge'
import { onAttentionResolved, pushToast, resolveAttentionNotice } from '../toast'
import { registerSenderCheckedToastActionPrefix } from '../toast-actions'
import { needsYouDismissAction } from '../../../shared/needs-you-class'
import { findClaudeDescendantPid, readClaudePidSession } from '../claude-discovery'
import { setFreshStartHandoff } from './fresh-start-route'
import { transcriptBornSince } from './fresh-start-born'
import { FreshStartHost, type FreshStartDeps, type FreshStartState } from './fresh-start'
import { getContextCapsPrefsSync, setContextCapsPrefs } from '../settings'
import { DEFAULT_CLAUDE_ACCOUNT_ID } from '../../../shared/accounts'
import { CONTEXT_CAPS_IPC, FRESH_START_ACTION, FRESH_START_KEY, type ContextCaps } from '../../../shared/context-caps'
import { validModel, withClaudeModel } from '../../../shared/agent-model'
import { ContextCapsHost, personOf, ROTATION_CARD_MS, type AccountFacts, type CapsState, type ContextCapsDeps, type ContextCapsFacts, type LaneFacts, type LevelNotice, type PaneFacts, type RotationCardInput, type RotationPick, type RotationRequest, type WallCardInput, type WallPick } from './host'
import { contextWindows } from './windows'
import { paneBoundJobs, readTranscriptTail } from './pane-bound'
import { weekReadingAt } from './fleet-hold'
import { computeWaits, openWorkOf } from '../agent-gc'
import { liveGcSnapshot } from '../agent-gc-host'
import { WALL_CARD_DEFAULT_MS, WALL_LET_FINISH, WALL_LET_WAIT, WALL_PAUSE_NOW } from '../../../shared/capacity-levels'
import { setCapacityLevelsProvider } from '../accounts/chips-host'
import { liveAccountBlockers } from '../accounts/routing-host'
import { LEAVE, ROTATE, rotationCard } from './rotation-card'
import { wallCardText } from './wall-card'
import { orchestratorInboxPath } from '../orchestrator-inbox'

const logger = getLogger('context-caps')
export const CONTEXT_NOTICE_SOURCE = 'Workspace context caps (harness)'

function projectPathOf(projectId: string | null): string | null {
  if (!projectId) return null
  try { return getDb().select({ p: domains.projectPath }).from(domains).where(eq(domains.id, projectId)).get()?.p ?? null } catch { return null }
}

function statePath(): string { return join(app.getPath('userData'), 'context-caps.json') }
function telemetryPath(): string { return join(app.getPath('userData'), 'telemetry', 'context-caps.jsonl') }

/** tmp/handoff/<person>.md in the pane's project (falls back to its cwd). */
export function handoffPathFor(pane: Pick<PaneFacts, 'name' | 'projectPath' | 'cwd'>): string {
  return join(pane.projectPath ?? pane.cwd, 'tmp', 'handoff', `${personOf(pane.name).replace(/[^\w. -]/g, '_')}.md`)
}

export function livePanes(): PaneFacts[] {
  const now = Date.now()
  const states = ptyManager.getAgentStates(now)
  const sessions = new Map(ptyManager.listSessions().map((s) => [s.id, s]))
  const out: PaneFacts[] = []
  for (const p of tabStore.listActiveAgentPanes()) {
    if (p.kind !== 'claude') continue
    const s = sessions.get(p.sessionId)
    const roleLabel = p.agentIdentity?.role ?? null
    out.push({
      paneId: p.paneId, sessionId: p.sessionId, tabId: p.tabId, name: p.displayName, roleLabel, group: p.group,
      // 682 r3: a fleet chief is a lead too (it is never rotated), whatever its title or group says.
      lead: p.group === 'Lead' || /\blead\b/i.test(roleLabel ?? '') || (p as { fleetRole?: string }).fleetRole === 'chief',
      projectId: p.domainId, projectPath: projectPathOf(p.domainId), cwd: p.cwd,
      conversationId: p.claudeSessionId, account: p.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID,
      state: p.restoring ? 'starting' : states[p.sessionId] ?? 'gone',
      lastAgentOutputAt: s?.lastAgentOutputAt ?? 0,
      protectedPane: !p.spawnedByPaneId || permaBindingOf(p.paneId) !== null,
    })
  }
  return out
}

async function notify(pane: PaneFacts, text: string): Promise<'delivered' | 'parked' | 'failed'> {
  if (!pane.sessionId) return 'failed'
  try {
    const handle = ptyManager.queueInput(pane.sessionId, text, { source: CONTEXT_NOTICE_SOURCE })
    const decision = await handle.decided
    if (decision.parked) { void handle.delivery.catch(() => {}); return 'parked' }
    const result = await handle.delivery
    return result.typed ? 'delivered' : 'failed'
  } catch (err) {
    logger.warn(`[context-caps] notice to ${pane.name} failed: ${err instanceof Error ? err.message : String(err)}`)
    return 'failed'
  }
}

async function rotateLive(req: RotationRequest): ReturnType<ContextCapsDeps['rotate']> {
  const { pane } = req
  const found = tabStore.findPaneById(pane.paneId)
  if (!found) return { ok: false, error: 'pane is gone' }
  const leaf = found.leaf as { accountProfileId?: string; model?: string; approvalHelperFor?: string; spawnedByPaneId?: string; agentIdentity?: { name: string; role: string; source: 'automatic' | 'user' } }
  // 505: the successor keeps an explicit model (a Fable lead stays Fable, an approvals helper stays Opus) and a helper
  // stays attached to its lead. A stored model that is not a CLI model name is never typed.
  const model = validModel(leaf.model) ? leaf.model : undefined
  const identity = leaf.agentIdentity ?? { name: pane.name, role: pane.roleLabel ?? 'Agent', source: 'automatic' as const }
  const project = pane.projectId ? getDb().select({ name: domains.name }).from(domains).where(eq(domains.id, pane.projectId)).get() : undefined
  const now = Date.now()
  // 1. The retirement record: what it was doing, its lanes, the hand-off note, where the old transcript is.
  const record = await buildRecord(
    { paneId: pane.paneId, tabId: pane.tabId, title: pane.name, role: pane.roleLabel, group: pane.group, projectId: pane.projectId, projectName: project?.name ?? null, account: pane.account, sessionId: pane.sessionId, conversationId: pane.conversationId, cwd: pane.cwd },
    { paneId: pane.paneId, retire: true, reason: `context cap (${req.proposal.level}): ${req.proposal.why}${req.dies.length ? `; stopped with the pane: ${req.dies.join('; ')}` : ''}`, keeps: [], idleMs: 0, floorMs: 0, fastPath: false, unchecked: [] },
    liveRetireDeps.record, now,
  )
  // One record per rotation, never overwritten (191: re-rotations of one pane had overwritten 35 of 98 records).
  const recordPath = writeRecord({ ...record, handoff: req.handoff, transcriptPath: record.transcriptPath ?? req.transcriptPath, dies: req.dies, capArm: req.arm }, `${pane.paneId}-${now}`)
  // 2. Archive the old pane (its PTY ends; the transcript stays on disk; nothing is deleted).
  const archived = tabStore.archiveLeaf(pane.tabId, pane.paneId, 'retire')
  if (!archived.ok) return { ok: false, error: archived.error ?? 'archive refused' }
  logArchiveEvent({ event: 'context-rotate', paneId: pane.paneId, tabId: pane.tabId, title: pane.name, reason: record.reason, record: recordPath, arm: req.arm })
  // 3. The successor: same project, cwd, group, account; exact same name and role; primed by pointers.
  let sessionId: string
  try {
    sessionId = ptyManager.create({ cwd: pane.cwd, domainId: pane.projectId ?? undefined, kind: 'claude', autoCommand: withClaudeModel('claude', model), accountProfileId: leaf.accountProfileId })
  } catch (err) {
    return { ok: false, error: `successor spawn failed: ${err instanceof Error ? err.message : String(err)} (record ${recordPath})` }
  }
  let tabRow
  try {
    tabRow = tabStore.addTab({ sessionId, domainId: pane.projectId, cwd: pane.cwd, title: pane.name, paneKind: 'claude', agentRole: identity.role, agentName: personOf(identity.name), agentSource: identity.source, ...successorOrigin(leaf), ...(model ? { model } : {}), ...(leaf.approvalHelperFor ? { approvalHelperFor: leaf.approvalHelperFor } : {}) })
  } catch (err) {
    ptyManager.kill(sessionId)
    return { ok: false, error: `successor tab failed: ${err instanceof Error ? err.message : String(err)} (record ${recordPath})` }
  }
  const successorId = tabRow.activePaneId
  tabStore.setAgentIdentity(successorId, identity)
  if (pane.group) tabStore.setTabGroup(tabRow.id, pane.group)
  // 3b. The old pane is retired for good: its session id, queued input and wakes resolve to the successor (191).
  tabStore.markRotated(pane.paneId, successorId, now)
  // 4. Lanes follow the name to the new pane; judge cards and inbox lines key on the name already.
  const lanesMoved = laneService().rebindParty(pane.paneId, { paneId: successorId, sessionId, name: pane.name })
  // 5. The brief: pointers only, under the lane text cap.
  const successor: PaneFacts = { ...pane, paneId: successorId, sessionId, tabId: tabRow.id }
  void notify(successor, req.brief(recordPath))
  pushToast({ severity: 'info', title: 'Context rotation', detail: `${pane.name} continues in a fresh pane (${req.proposal.level} cap: ${req.proposal.why})`, ttlMs: 10_000 })
  return { ok: true, recordPath, successor: { paneId: successorId, sessionId, name: pane.name }, lanesMoved }
}

/** Account facts for the levels: the capacity model's numbers (weighted tokens) plus the quota reading. */
function accountFactsOf(profileId: string | null, facts = accountFacts(profileId ?? DEFAULT_CLAUDE_ACCOUNT_ID), now = Date.now()): AccountFacts | null {
  const id = profileId ?? DEFAULT_CLAUDE_ACCOUNT_ID
  const cap = capacityForProfile(id)
  if (!cap && !facts) return null
  // 450: an account nobody uses has no session reading; its reset comes from the idle poll's gauge.
  const resetsAt = facts?.resetsAt ?? cap?.gauge?.weekResetsAt ?? null
  return {
    id: cap?.id ?? id, label: cap?.label ?? facts?.label ?? id,
    tokensLeft: cap?.tokensLeft ?? null,
    tokensPerHour: cap?.burn.tokensPerMinute60 !== null && cap?.burn.tokensPerMinute60 !== undefined ? cap.burn.tokensPerMinute60 * 60 : null,
    hoursToReset: resetsAt ? Math.max(0, (resetsAt - now) / 3600_000) : null,
    wallAt: cap?.wallAt ?? null,
    weekLeftPercent: cap?.weekLeftPercent ?? facts?.weekLeftPercent ?? null,
    pctPerHour: cap?.burn.pctPerHour60 ?? null,
    resetsAt,
    budgetTokens: cap?.budget?.tokens ?? null,
    plan: facts?.plan ?? null,
    // 594: when the week % above was observed, from the same source (fleet-hold counts a gauge only on a fresh one).
    readingAt: weekReadingAt(cap, facts),
    budgetIntervals: cap?.budget?.intervals ?? null,
  }
}

/** Batched within each synchronous segment. After a yield, revalidate inputs before reusing either projection. */
function readContextFacts(): ContextCapsFacts {
  let raw: ReturnType<typeof allAccountFacts> | undefined
  let profiles: string[] = []
  let accountKey: string | undefined
  let laneKey: string | undefined
  let accountsDirty = true
  let lanesDirty = true
  let now = 0
  const byProfile = new Map<string, AccountFacts | null>()
  let byPane: Map<string, LaneFacts[]> | undefined
  const account = (profileId: string | null): AccountFacts | null => {
    const id = profileId ?? DEFAULT_CLAUDE_ACCOUNT_ID
    if (accountsDirty) {
      const next = prepareAccountFacts()
      if (!raw || next.key !== accountKey) { raw = allAccountFacts(next); accountKey = next.key }
      profiles = next.inputs.profiles.map(p => p.id)
      now = Date.now()
      // Capacity is a separate live cache (including canonical account ids); sample it afresh after every yield.
      byProfile.clear()
      accountsDirty = false
    }
    if (!byProfile.has(id)) byProfile.set(id, accountFactsOf(id, raw!.get(id) ?? null, now))
    return byProfile.get(id) ?? null
  }
  return {
    invalidate: () => { accountsDirty = lanesDirty = true },
    account,
    accounts: () => {
      // Initialise even when there are no panes; unused accounts still have wall/reset state.
      if (accountsDirty) account(DEFAULT_CLAUDE_ACCOUNT_ID)
      const unique = new Map<string, AccountFacts>()
      for (const id of profiles) { const a = account(id); if (a && !unique.has(a.id)) unique.set(a.id, a) }
      return [...unique.values()]
    },
    lanes: paneId => {
      if (lanesDirty) {
        const nextKey = laneService().openFactsKey()
        if (nextKey !== laneKey) byPane = undefined
        laneKey = nextKey
        lanesDirty = false
      }
      if (!byPane) {
        byPane = new Map()
        for (const l of laneService().list({ open: true })) {
          // Preserve list order and owner > reviewer > integrator precedence if a party has multiple roles.
          for (const id of new Set([l.owner.paneId, l.reviewer.paneId, l.integrator?.paneId])) {
            if (!id) continue
            const rows = byPane.get(id) ?? []
            rows.push({ id: l.id, state: l.state, role: l.owner.paneId === id ? 'owner' : l.reviewer.paneId === id ? 'reviewer' : 'integrator', pointer: l.artifacts.report ?? l.brief ?? null })
            byPane.set(id, rows)
          }
        }
      }
      return byPane.get(paneId) ?? []
    },
  }
}

/** Harness switches per account (PLAN-CAPACITY-ALERTS §1): paused accounts (new turns parked except listed panes) and WIP holds. */
const paused = new Map<string, Set<string>>()
const laneHolds = new Map<string, string>()
export function capacityPauseReason(sessionId: string): string | null {
  if (!paused.size) return null
  const pane = tabStore.findPaneBySessionId(sessionId)
  if (!pane || pane.leaf.paneKind !== 'claude') return null
  const a = accountFactsOf((pane.leaf as { accountProfileId?: string }).accountProfileId ?? null)
  const except = a ? paused.get(a.id) : undefined
  if (!except || except.has(pane.leaf.id)) return null
  return `capacity wall on ${a!.label}: new turns are paused until the reset (the lead's and the running lanes' continue)`
}
export function capacityLaneHold(ownerPaneId: string): string | null {
  const found = tabStore.findPaneById(ownerPaneId)
  // 449.17: the owner's provider and pinned account, never a default inferred for another provider.
  if (found?.leaf.paneKind !== 'claude' || !found.leaf.accountProfileId) return null
  const a = accountFactsOf(found.leaf.accountProfileId)
  if (!a) return null
  // 525 r1 R3: not held → the host admits the lane, reserving its share of a covering account's room (or refuses).
  // 594: the host answers held ones too (its holds are the ones mirrored here), so a refusal names the move that fixes it.
  return host ? host.admitLane(a.id, ownerPaneId) : laneHolds.get(a.id) ?? null
}
/** 525 r1 recheck R3b: the lane could not be stored after `capacityLaneHold` admitted it: its reservation goes back. */
export function capacityLaneRelease(ownerPaneId: string): void {
  const found = tabStore.findPaneById(ownerPaneId)
  if (found?.leaf.paneKind !== 'claude' || !found.leaf.accountProfileId) return
  const a = accountFactsOf(found.leaf.accountProfileId)
  if (a) host?.releaseLane(a.id)
}

function ticker(n: LevelNotice | { account: AccountFacts | null; text: string; red?: boolean }): void {
  if ('text' in n) { pushToast({ severity: n.red ? 'error' : 'info', title: `Capacity: ${n.text}`, ttlMs: 0, attentionClass: 'capacity' }); return }
  const { account: a, level: v, previous, actions } = n
  const detail = `${v.why}${actions.length ? ` · ${actions.join(' · ')}` : ''}`
  pushToast({ severity: v.level === 'wall' ? 'error' : v.level === 'normal' ? 'info' : 'warn', title: `Capacity: ${a.label} ${v.level}${previous !== 'normal' ? ` (was ${previous})` : ''}`, detail, ttlMs: 0, attentionClass: 'capacity' })
}

/** The ONE card per account at `wall`, raised only when there is a choice (450). Its default applies in 30 min.
 *  What it says is wall-card.ts. */
async function wallCard(input: WallCardInput): Promise<{ id: string; decided: Promise<WallPick | 'expired' | 'answered'> } | null> {
  const card = wallCardText(input)
  const posted = await postJudgeCard({
    title: card.title,
    question: card.question,
    artifacts: [{ kind: 'markdown', text: card.text, label: 'The account' }],
    choices: { approve: false, reject: false, pick: card.picks, defaultPick: card.defaultPick },
    key: `capacity:wall:${input.account.id}`,
    attention: input.attention === 'now' ? 'now' : 'digest',
    expiresAt: new Date(Date.now() + WALL_CARD_DEFAULT_MS).toISOString(),
  }, { paneId: null, tabId: null, projectId: null, cwd: null, agentName: 'Workspace · capacity' })
  if (!posted.ok) { logger.warn(`[context-caps] wall card failed: ${posted.error}`); return null }
  const decided = awaitJudge(posted.card.id, WALL_CARD_DEFAULT_MS + 60_000).then(wallOutcomeOf)
  return { id: posted.card.id, decided }
}

function wallOutcomeOf(c: JudgeCard | null): WallPick | 'expired' | 'answered' {
  return c?.decision?.pick === WALL_PAUSE_NOW ? 'pause' : c?.decision?.pick === WALL_LET_FINISH || c?.decision?.pick === WALL_LET_WAIT ? 'finish' : c?.state === 'answered' ? 'answered' : 'expired'
}

/** 450: a wall card's recorded outcome, for a pick whose await died with a restart. */
function wallCardOutcomeLive(cardId: string): WallPick | 'expired' | 'answered' | 'pending' | null {
  const c = getJudge(cardId)
  return !c ? null : c.state === 'pending' ? 'pending' : wallOutcomeOf(c)
}

/** 170: the per-agent emergency cards of 169 (any `context-caps:emergency:*`) and restart-time login-hold cards are withdrawn once, at start. */
export function withdrawStaleCards(): number {
  try {
    const stale = listJudge({ state: ['pending'] }).filter((c) => c.key?.startsWith('context-caps:emergency:') || c.key?.startsWith('login-hold:'))
    if (!stale.length) return 0
    const n = withdrawJudge(stale.map((c) => c.id), 'replaced by account capacity levels (PLAN-CAPACITY-ALERTS): notices, not cards; one card per account only at the wall').length
    if (n) pushToast({ severity: 'info', title: `Capacity: ${n} older card${n === 1 ? '' : 's'} withdrawn`, detail: 'Over-cap and would-exhaust are notices now (Health, digest); the only card is one per account at its wall.', ttlMs: 0, attentionClass: 'capacity' })
    return n
  } catch (err) { logger.warn(`[context-caps] withdraw failed: ${err instanceof Error ? err.message : String(err)}`); return 0 }
}

/** Type a line only at the prompt: wherever it would park (someone at the pane, before or during typing) the
 *  inbox withdraws it (`neverPark`), so it is never handed to a hook as text. `/compact …`, and (236) the ask for
 *  the hand-off note that precedes it. */
async function typeAtPrompt(pane: PaneFacts, line: string, what: string): Promise<'typed' | 'withdrawn' | 'failed'> {
  if (!pane.sessionId) return 'failed'
  try {
    const result = await ptyManager.queueInput(pane.sessionId, line, { source: CONTEXT_NOTICE_SOURCE, neverPark: true }).delivery
    if (result.withdrawn) return 'withdrawn'
    return result.typed && result.method !== 'hook' ? 'typed' : 'failed'
  } catch (err) {
    logger.warn(`[context-caps] ${what} of ${pane.name} failed: ${err instanceof Error ? err.message : String(err)}`)
    return 'failed'
  }
}
const compactLive = (pane: PaneFacts, command: string) => typeAtPrompt(pane, command, 'compaction')
const askLive = (pane: PaneFacts, text: string) => typeAtPrompt(pane, text, 'hand-off request')

function noteStatLive(pane: PaneFacts): { path: string; mtimeMs: number; size: number } | null {
  const path = handoffPathFor(pane)
  try { const st = statSync(path); return st.isFile() ? { path, mtimeMs: st.mtimeMs, size: st.size } : null } catch { return null }
}

/** Open work from the agent-gc wait graph (hand-offs either way, waits, obligations, graph nodes, lane debts). */
async function openWorkLive(paneIds: string[]): Promise<Map<string, Array<{ code: string; detail: string }>> | null> {
  const snap = await liveGcSnapshot()
  const waits = computeWaits(snap)
  const out = new Map<string, Array<{ code: string; detail: string }>>()
  for (const id of paneIds) {
    const pane = snap.panes.find((p) => p.paneId === id)
    out.set(id, pane ? openWorkOf(snap, pane, waits).exclusions : [{ code: 'unknown-pane', detail: 'not in the wait graph; cannot prove no open work' }])
  }
  return out
}

/** What stops with the pane: jobs bound to its agent process (from its transcript) and workspace bindings. */
async function paneBoundLive(pane: PaneFacts): Promise<string[]> {
  const out: string[] = []
  try {
    const { resolveConversationPath } = await import('../conversation-tail')
    const path = pane.conversationId ? await resolveConversationPath({ sessionId: pane.conversationId, cwd: pane.cwd }) : null
    if (path) out.push(...paneBoundJobs(readTranscriptTail(path)))
  } catch { out.push('its background jobs could not be read from the transcript') }
  const perma = permaBindingOf(pane.paneId)
  if (perma) out.push(`perma-agent binding ${perma.displayName}`)
  return out
}

/** One card per account at watch+ while Rotate live is off: the human decides; undecided = nothing happens. What it says
 *  is rotation-card.ts (234: pick-only, the subject in one line, the account by its email in the footer). */
async function rotationCardLive(input: RotationCardInput): Promise<{ id: string; decided: Promise<RotationPick | 'expired' | 'answered'> } | null> {
  const card = rotationCard(input, accountFacts(input.account.id)?.email ?? null)
  const posted = await postJudgeCard({
    title: card.title,
    question: card.question,
    artifacts: [{ kind: 'markdown', text: card.text, label: 'Over the threshold' }],
    choices: card.choices,
    key: `context-caps:rotate:${input.account.id}`,
    attention: 'digest',
    expiresAt: new Date(Date.now() + ROTATION_CARD_MS).toISOString(),
  }, { paneId: null, tabId: null, projectId: null, cwd: null, agentName: card.agentName })
  if (!posted.ok) { logger.warn(`[context-caps] rotation card failed: ${posted.error}`); return null }
  const decided = awaitJudge(posted.card.id, ROTATION_CARD_MS + 60_000).then((c): RotationPick | 'expired' | 'answered' => c?.decision?.pick === ROTATE ? 'rotate' : c?.decision?.pick === LEAVE ? 'leave' : c?.state === 'answered' ? 'answered' : 'expired')
  return { id: posted.card.id, decided }
}

export function liveDeps(): ContextCapsDeps {
  return {
    contextWindow: (pane) => { const r = contextWindows().of(pane.conversationId); return r ? { size: r.size, source: r.source } : null },
    openWork: openWorkLive,
    compact: compactLive,
    ask: askLive,
    handoffPath: handoffPathFor,
    noteStat: noteStatLive,
    paneBound: paneBoundLive,
    rotationCard: rotationCardLive,
    now: () => Date.now(),
    caps: () => getContextCapsPrefsSync().caps,
    setCaps: (next: ContextCaps) => { void setContextCapsPrefs(next) },
    usage: () => resourceLedger().claudeConversationUsage(),
    panes: livePanes,
    readFacts: readContextFacts,
    lanes: (paneId) => readContextFacts().lanes(paneId),
    account: accountFactsOf,
    accounts: () => readContextFacts().accounts(),
    notify,
    printInPane: (pane, line) => { if (pane.sessionId) ptyManager.printNotice(pane.sessionId, line) },
    readHandoff: (pane) => {
      const path = handoffPathFor(pane)
      try { return existsSync(path) ? { path, text: readFileSync(path, 'utf8') } : null } catch { return null }
    },
    transcriptPath: async (pane) => {
      try { const { resolveConversationPath } = await import('../conversation-tail'); return pane.conversationId ? await resolveConversationPath({ sessionId: pane.conversationId, cwd: pane.cwd }) : null } catch { return null }
    },
    rotate: rotateLive,
    ticker,
    wallCard,
    wallCardOutcome: wallCardOutcomeLive,
    withdrawCard: (cardId, reason) => { withdrawJudge([cardId], reason) },
    setPause: (accountId, on, except) => { if (on) paused.set(accountId, new Set(except)); else paused.delete(accountId); ptyManager.setTurnPauseGate(paused.size ? capacityPauseReason : null) },
    setLaneHold: (accountId, hold, why) => { if (hold && why) laneHolds.set(accountId, why); else laneHolds.delete(accountId) },
    accountBlockers: liveAccountBlockers,
    rolePackPath: (pane) => {
      const skill = join(homedir(), '.claude', 'skills', 'hormesis-workspace', 'SKILL.md')
      const lead = pane.projectPath ? join(pane.projectPath, 'docs', 'LEAD-GUIDE.md') : null
      return pane.lead && lead && existsSync(lead) ? `${skill}; ${lead} (leads)` : existsSync(skill) ? skill : null
    },
    telemetry: (event) => {
      try {
        const p = telemetryPath()
        mkdirSync(join(p, '..'), { recursive: true })
        appendFileSync(p, `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`)
      } catch (err) { logger.warn(`[context-caps] telemetry write failed: ${err instanceof Error ? err.message : String(err)}`) }
    },
    loadState: () => { try { return existsSync(statePath()) ? JSON.parse(readFileSync(statePath(), 'utf8')) as CapsState : null } catch { return null } },
    saveState: (s) => {
      const target = statePath(), tmp = `${target}.tmp`
      writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 }); renameSync(tmp, target)
    },
    inbox: (line) => {
      logger.info(`[context-caps] → Orchestrator: ${line}`)
      // The Orchestrator's inbox of whichever registered project has one (orchestrator-inbox.ts), never a fixed
      // checkout. It belongs to the primary: a secondary instance only toasts.
      const file = isSecondaryInstance() ? null : orchestratorInboxPath()
      if (file) { try { appendFileSync(file, `\n## ${new Date().toTimeString().slice(0, 5)} context caps → Orchestrator: ${line}\n`) } catch { /* nothing */ } }
      pushToast({ severity: 'info', title: 'Context caps', detail: line, ttlMs: 8_000 })
    },
    liveRotation: () => getContextCapsPrefsSync().rotate,
    measured: (agents) => freshStarts().evaluate(agents),
    freshStartPending: (paneId) => freshStarts().pending(paneId),
  }
}

function freshStartStatePath(): string { return join(app.getPath('userData'), 'fresh-start.json') }

function freshStartDeps(): FreshStartDeps {
  const base = liveDeps()
  return {
    now: base.now, uuid: () => randomUUID(), caps: base.caps, panes: base.panes, lanes: base.lanes,
    handoffPath: (pane, attempt) => join(pane.projectPath ?? pane.cwd, 'tmp', 'handoff', `${pane.paneId}-${attempt}.md`),
    noteStat: (path) => { try { const st = statSync(path); return st.isFile() ? { path, mtimeMs: st.mtimeMs, size: st.size } : null } catch { return null } },
    transcriptPath: base.transcriptPath, paneBound: base.paneBound, rolePackPath: base.rolePackPath, telemetry: base.telemetry,
    fileSize: (path) => { try { return statSync(path).size } catch { return null } },
    paneExists: (paneId) => !!tabStore.findPaneById(paneId),
    type: async (pane, line, stillWanted) => {
      if (!pane.sessionId) return 'failed'
      try {
        const result = await ptyManager.queueInput(pane.sessionId, line, { source: CONTEXT_NOTICE_SOURCE, neverPark: true, stillWanted }).delivery
        if (result.withdrawn) return 'withdrawn'
        if (!result.typed || result.method === 'hook') return 'failed'
        return result.submitted ? 'typed' : 'unsubmitted'
      } catch (err) {
        logger.warn(`[context-caps] fresh start typing into ${pane.name} failed: ${err instanceof Error ? err.message : String(err)}`)
        return 'failed'
      }
    },
    point: async (pane, text, stillWanted) => {
      if (!pane.sessionId) return false
      const result = await ptyManager.queueInput(pane.sessionId, text, { source: CONTEXT_NOTICE_SOURCE, neverPark: true, stillWanted }).delivery
      if (result.withdrawn) return false
      // Delivered only once submitted: pasted with its Enter withheld is still owed (and never pasted there again).
      if (result.method === 'hook' || result.submitted) return true
      return result.typed ? 'composer' : false
    },
    bornSince: async (pane, conversationId, since) => {
      const path = await base.transcriptPath({ ...pane, conversationId })
      return !!path && transcriptBornSince(path, since)
    },
    liveConversation: async (pane) => {
      const shellPid = pane.sessionId ? ptyManager.getPid(pane.sessionId) : undefined
      if (!shellPid) return null
      const claudePid = await findClaudeDescendantPid(shellPid)
      return claudePid ? readClaudePidSession(claudePid) : null
    },
    adopt: (pane, conversationId) => { tabStore.setLeafClaudeSessionId(pane.tabId, pane.paneId, conversationId) },
    needsYou: (item) => {
      if (!item) { resolveAttentionNotice(FRESH_START_KEY); return }
      pushToast({ severity: 'info', title: item.title, detail: item.detail, ttlMs: 0, nativeFallback: false,
        actions: [...item.actions, { label: 'Dismiss', action: needsYouDismissAction(FRESH_START_KEY) }],
        attentionKey: FRESH_START_KEY, attentionClass: 'capacity', freshStart: true, ...(item.update ? { updateOnly: true } : {}),
        intendedResponder: { kind: 'human', basis: 'explicit-escalation', reason: 'Only you can start a fresh conversation for your own agents' } })
    },
    loadState: () => { try { return existsSync(freshStartStatePath()) ? JSON.parse(readFileSync(freshStartStatePath(), 'utf8')) as FreshStartState : null } catch { return null } },
    saveState: (s) => {
      const target = freshStartStatePath(), tmp = `${target}.tmp`
      writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 }); renameSync(tmp, target)
    },
  }
}

let fresh: FreshStartHost | null = null
export function freshStarts(): FreshStartHost { return fresh ??= new FreshStartHost(freshStartDeps()) }
/** A requested fresh start moves one step this often (the caps tick is too slow for a click). */
const FRESH_STEP_MS = 5_000
let freshStops: Array<() => void> = []

function startFreshStarts(): void {
  const timer = setInterval(() => { void freshStarts().step().catch((err) => logger.warn(`[context-caps] fresh start step failed: ${err instanceof Error ? err.message : String(err)}`)) }, FRESH_STEP_MS)
  freshStops = [
    () => clearInterval(timer),
    (setFreshStartHandoff((sessionId, conversationId) => freshStarts().handoff(sessionId, conversationId)), () => setFreshStartHandoff(null)),
    // The founder's Dismiss on the grouped item (our own resolve passes too: nothing is due then).
    onAttentionResolved((key) => { if (key === FRESH_START_KEY) freshStarts().dismiss() }),
    registerSenderCheckedToastActionPrefix(FRESH_START_ACTION, (action) => freshStarts().request(action.slice(FRESH_START_ACTION.length)), { completion: true }),
  ]
}

let host: ContextCapsHost | null = null
export function contextCaps(): ContextCapsHost { return host ??= new ContextCapsHost(liveDeps()) }
export function startContextCaps(): void { withdrawStaleCards(); setCapacityHoldResolver(capacityLaneHold); setCapacityReleaser(capacityLaneRelease); setCapacityLevelsProvider(() => contextCaps().accountLevels()); contextCaps().start(); startFreshStarts(); logger.info('context caps started (60 s tick; rotation ' + (getContextCapsPrefsSync().rotate ? 'live' : 'propose-only') + ')') }
export function stopContextCaps(): void { host?.stop(); for (const stop of freshStops.splice(0)) stop() }

export function registerContextCapsHandlers(ipc: Pick<IpcMain, 'handle'>): void {
  ipc.handle(CONTEXT_CAPS_IPC.snapshot, () => contextCaps().snapshot())
  ipc.handle(CONTEXT_CAPS_IPC.dryRun, () => contextCaps().dryRun())
  ipc.handle(CONTEXT_CAPS_IPC.setCaps, async (_e, patch: Partial<ContextCaps> & { rotate?: boolean }) => {
    const prefs = await setContextCapsPrefs(patch)
    return { caps: prefs.caps, rotate: prefs.rotate }
  })
  ipc.handle(CONTEXT_CAPS_IPC.prefs, () => { const p = getContextCapsPrefsSync(); return { caps: p.caps, rotate: p.rotate } })
  ipc.handle(CONTEXT_CAPS_IPC.freshStarts, () => freshStarts().rows())
  ipc.handle(CONTEXT_CAPS_IPC.freshStart, (_e, paneId: unknown) => typeof paneId === 'string' ? freshStarts().request(paneId) : { ok: false, reason: 'no pane' })
  ipc.handle(CONTEXT_CAPS_IPC.freshStartAuto, (_e, paneId: unknown, on: unknown) => { if (typeof paneId === 'string') freshStarts().setAuto(paneId, on === true) })
  ipc.handle(CONTEXT_CAPS_IPC.freshStartClose, (_e, paneId: unknown, conversationId: unknown) => typeof paneId === 'string' ? freshStarts().close(paneId, typeof conversationId === 'string' ? conversationId : null) : { ok: false, reason: 'no pane' })
}
