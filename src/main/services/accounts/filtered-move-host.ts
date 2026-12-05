import type { IpcMain } from 'electron'
import { FILTERED_MOVE_IPC, matchesMoveFilter, parseMoveFilter, type MoveCandidate, type FilteredMovePreview, type FilteredMoveBatch } from '../../../shared/filtered-move'
import { modelRole } from '../../../shared/agent-model'
import { DEFAULT_CLAUDE_ACCOUNT_ID, loginExpiryOf } from '../../../shared/accounts'
import { tabStore } from '../tab-store'
import { ptyManager } from '../pty-manager'
import { getDb, domains } from '../database'
import { readConversationTail, resolveConversationPath } from '../conversation-tail'
import { accountStore } from './profiles'
import { headroomFor } from './account-facts'
import { lowQuotaVerdict } from './account-headroom'
import { liveAccountGroups, sameAccountLive } from './account-groups-host'
import { moveTargetProblem } from './switch'
import { signInProblem } from './identity-host'
import { loginExpiredProblem } from './login-health'
import { moveWhenIdle, queueMoveWhenIdle, droppedMoves } from './move-when-idle-host'
import { FilteredMoveController } from './filtered-move'
import { assertPrimaryForGlobalWrite } from '../instance'
import { pushToast } from '../toast'
import { registerToastActionPrefix } from '../toast-actions'

const models = new Map<string, { stamp: string; model: string | null }>()
function candidates(): MoveCandidate[] {
  const names = new Map(getDb().select({ id: domains.id, name: domains.name }).from(domains).all().map(d => [d.id, d.name]))
  const groups = liveAccountGroups()
  const states = ptyManager.getAgentStates()
  return tabStore.listActiveAgentPanes().filter((p): p is typeof p & { kind: 'claude' | 'codex' } => p.kind !== 'antigravity').map(p => {
    const leaf = tabStore.findPaneById(p.paneId)?.leaf
    const account = p.kind === 'claude' ? p.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID : ''
    const canonical = groups.canonical.get(account) ?? account
    return { paneId: p.paneId, name: p.displayName, provider: p.kind, model: models.get(p.paneId)?.model ?? leaf?.model ?? null,
      project: p.domainId ?? '', projectName: names.get(p.domainId ?? '') ?? '', group: p.group ?? '', role: modelRole(p.agentIdentity?.role ?? p.group ?? '', p.fleetRole === 'chief' || /\blead\b/i.test(p.group ?? '')),
      state: p.restoringAsleep || ptyManager.getMoveSnapshot(p.sessionId)?.suspended ? 'asleep' : states[p.sessionId] ?? 'gone',
      account, accountAliases: groups.members.get(canonical) ?? [account], accountLabel: accountStore().get(canonical)?.label ?? '',
      ...(p.kind === 'codex' ? { reason: 'Codex account moves are not supported. Choose Claude agents.' } : !p.claudeSessionId ? { reason: 'This pane has no conversation to resume yet.' } : {}),
    }
  })
}

/** Only read a pane's bounded tail when its output/session changed; never read an entire transcript per poll. */
export async function filteredMovePreview(): Promise<FilteredMovePreview> {
  const panes = tabStore.listActiveAgentPanes().filter((p): p is typeof p & { kind: 'claude' | 'codex' } => p.kind !== 'antigravity')
  const live = new Set(panes.map(p => p.paneId))
  for (const id of models.keys()) if (!live.has(id)) models.delete(id)
  for (const p of panes) {
    const stamp = `${p.sessionId}:${p.claudeSessionId}:${p.lastActivityMs}`
    if (models.get(p.paneId)?.stamp === stamp) continue
    let model: string | null = null
    try {
      const path = p.kind === 'claude' && p.claudeSessionId ? await resolveConversationPath({ sessionId: p.claudeSessionId, cwd: p.cwd, ownPane: true }) : p.codexRolloutPath
      if (path) {
        const { lines } = await readConversationTail(path, 64 * 1024)
        for (let i = lines.length - 1; i >= 0; i--) {
          try {
            const entry = JSON.parse(lines[i])
            const value = p.kind === 'claude' ? entry.type === 'assistant' && entry.message?.model : entry.type === 'turn_context' && entry.payload?.model
            if (typeof value === 'string' && value && value !== '<synthetic>') { model = value; break }
          } catch { /* partial record */ }
        }
      }
    } catch { /* keep last observed model, else the launch selection */ }
    models.set(p.paneId, { stamp, model: model ?? models.get(p.paneId)?.model ?? null })
  }
  const groups = liveAccountGroups()
  const targets = accountStore().snapshot().profiles.filter(p => (groups.canonical.get(p.id) ?? p.id) === p.id).map(p => {
    const h = headroomFor(p.id)
    return { id: p.id, label: p.label, weekLeft: h.weekLeftPercent, fiveHourLeft: h.fiveHourLeftPercent, stale: h.stale, reason: targetProblem(p.id) ?? undefined }
  })
  return { panes: candidates(), targets }
}
function targetProblem(id: string): string | null {
  const p = accountStore().get(id)
  if (!p) return 'Choose an available target account.'
  const h = headroomFor(id)
  if (!h.stale && (h.weekLeftPercent === 0 || h.fiveHourLeftPercent === 0)) return `${p.label} has 0 % capacity left. Choose another account or wait for its reset.`
  const gate = lowQuotaVerdict(h, p.label)
  return moveTargetProblem(p, key => accountStore().claudeSpawnTarget(key), (q) => signInProblem(q) ?? loginExpiredProblem(q)) ?? (!gate.ok ? gate.error : null)
}
const requests = new Map<string, string>()
const tracking = new Map<string, string>()
let poll: ReturnType<typeof setInterval> | undefined
function track(b: FilteredMoveBatch): void {
  tracking.set(b.id, '')
  if (!poll) { poll = setInterval(() => {
    for (const [id, prior] of tracking) {
      const current = controller().get(id)
      if (!current) { tracking.delete(id); continue }
      const stamp = JSON.stringify(current)
      if (stamp !== prior && !current.busy) { announce(current); tracking.set(id, stamp) }
      if (!current.busy && !current.rows.some(r => ['waiting','undo-waiting'].includes(r.status))) tracking.delete(id)
    }
    if (!tracking.size) { clearInterval(poll); poll = undefined }
  }, 2000); poll.unref() }
}
let ctl: FilteredMoveController | undefined
function controller(): FilteredMoveController {
  if (ctl) return ctl
  ctl = new FilteredMoveController({ candidates, targetProblem,
    queue: async (p, to, batchId) => {
      if (sameAccountLive(p.account, to) && !loginExpiryOf(accountStore().get(p.account))) return { ok: false, error: 'This agent already runs on that account.' }
      // This controller owns its summary and Undo; the shared queue still owns the safe boundary.
      const batch = { id: batchId, member: () => {}, leave: () => {}, release: () => {} }
      return await queueMoveWhenIdle({ paneId: p.paneId, account: to, caller: null, batch, ...(p.model ? { model: p.model } : {}) })
    },
    pending: id => moveWhenIdle().get(id),
    failureReason: (id, target) => droppedMoves().find(d => d.paneId === id && d.toId === target)?.reason,
    cancel: id => moveWhenIdle().cancel(id) === 'cancelled',
    changed: b => { if (!b.busy) { announce(b); track(b) } },
  })
  registerToastActionPrefix('accounts-filtered-undo:', async action => { await controller().undo(action.slice('accounts-filtered-undo:'.length)) })
  return ctl
}
const announced = new Set<string>()
function announce(b: FilteredMoveBatch): void {
  if (b.busy) return
  const moved = b.rows.filter(r => r.status === 'moved' || r.status === 'undone').length
  const waiting = b.rows.filter(r => r.status === 'waiting' || r.status === 'undo-waiting').length
  const failed = b.rows.filter(r => r.status === 'failed' || r.status === 'skipped').length
  pushToast({ attentionKey: `filtered-move:${b.id}`, severity: failed ? 'warn' : 'info', title: b.undoing ? `Undo account move: ${moved} restored` : `Account move: ${moved} moved · ${waiting} waiting`, detail: `${b.rows.length} selected${failed ? ` · ${failed} could not move` : ''}. Working agents wait for their turn to finish.`, ttlMs: 15_000, ...(announced.has(b.id) ? { updateOnly: true } : {}), actions: b.undoing ? [] : [{ label: 'Undo', action: `accounts-filtered-undo:${b.id}` }] })
  announced.add(b.id)
}

export async function requestFilteredMove(raw: Record<string, unknown>, caller: { paneId: string | null } | null): Promise<unknown> {
  try {
    if (typeof raw.batchId === 'string') return { ok: true, batch: controller().get(requests.get(raw.batchId) ?? raw.batchId) }
    const filter = parseMoveFilter(raw.filter)
    if (raw.model !== undefined || raw.paneId !== undefined || raw.sessionId !== undefined || raw.cancel) throw new Error('Use filter separately from paneId, sessionId, model or cancel.')
    const preview = await filteredMovePreview()
    let panes = preview.panes.filter(p => matchesMoveFilter(p, filter))
    if (raw.paneIds !== undefined) {
      if (!Array.isArray(raw.paneIds) || raw.paneIds.some(id => typeof id !== 'string')) throw new Error('paneIds must be an array of selected pane ids')
      panes = panes.filter(p => (raw.paneIds as string[]).includes(p.paneId))
    }
    if (raw.dryRun === true) return { ok: true, panes, count: panes.length, targets: preview.targets }
    assertPrimaryForGlobalWrite('move agents between accounts')
    const target = typeof raw.account === 'string' ? accountStore().resolve(raw.account) : null
    if (!target) throw new Error('Choose a target account.')
    const problem = targetProblem(target.id); if (problem) throw new Error(problem)
    if (!panes.length) throw new Error('No agents match this selection.')
    if (caller) {
      const { postJudgeCard, awaitJudge } = await import('../judge-service')
      const found = caller.paneId ? tabStore.findPaneById(caller.paneId) : null
      const card = await postJudgeCard({ title: `Move ${panes.length} agents to ${target.label}`, question: `Move these ${panes.length} agents when their turns finish?`, artifacts: [{ kind: 'markdown', label: 'Selected agents', text: panes.map(p => `- ${p.name} · ${p.projectName} · ${p.model ?? ''} · ${p.accountLabel}`).join('\n') }], choices: { approve: true, reject: true } }, { paneId: caller.paneId, tabId: found?.tabId ?? null, projectId: found ? tabStore.getTabDomainId(found.tabId) ?? null : null, cwd: found?.leaf.cwd ?? null })
      if (!card.ok) throw new Error(card.error)
      // Freeze the exact preview for approval; do not re-run the filter after the human answers.
      void awaitJudge(card.card.id, 24 * 60 * 60_000).then(c => { if (c?.state === 'approved') { const b = controller().begin(panes, target.id); requests.set(card.card.id, b.id) } }).catch(err => pushToast({ severity: 'warn', title: 'Could not move agents', detail: String(err), ttlMs: 12000 }))
      return { ok: true, status: 'awaiting-confirm', batchId: card.card.id, cardId: card.card.id, panes, count: panes.length }
    }
    return { ok: true, batch: controller().begin(panes, target.id) }
  } catch (err) { return { ok: false, error: err instanceof Error ? err.message : String(err) } }
}
export function registerFilteredMoveHandlers(ipc: Pick<IpcMain, 'handle'>): void {
  ipc.handle(FILTERED_MOVE_IPC.preview, () => filteredMovePreview())
  ipc.handle(FILTERED_MOVE_IPC.start, (_e, raw) => requestFilteredMove(raw ?? {}, null))
  ipc.handle(FILTERED_MOVE_IPC.status, (_e, id: string) => controller().get(id))
  ipc.handle(FILTERED_MOVE_IPC.undo, async (_e, id: string) => {
    try { assertPrimaryForGlobalWrite('undo account moves'); return { ok: true, batch: await controller().undo(id) } }
    catch (err) { return { ok: false, error: String(err) } }
  })
}
