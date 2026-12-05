import { readCompletedCodexCommands } from './codex-command-completion'
import { CodexRunJoin, nativeInvocationId } from './codex-invocation-evidence'
import { codexApprovalObserver } from './codex-approval-observer'
import { resolveCodexRolloutPath } from './codex-discovery'
import { settleCoordinatorPermission } from './permission-coordinator'
import type { Request, Response } from 'express'
import { ptyManager } from './pty-manager'
import { tabStore } from './tab-store'
import { primeInteractionHistory, pushAttributedAgentToast } from './agent-toast-routing'
import { getAgentApprovalSync } from './settings'
import { resolveAgentRequestNotice, resolveLegacyCodexPermission, clearNativePermissionSlot } from './toast'
import { getLogger } from './logger'
import { CODEX_HUMAN_WAIT_REASON, codexAwaitsHuman, type CodexHumanWait } from '../../shared/codex-human-wait'

// Bounded automatic-review grace; never answers permissions. Unresolved requests
// still fall back to the existing visible unknown/human policy after the grace. This latency fallback is not an approval-decision signal.
// 279 r2 (the agent, 1 Oct): 30 s, not 10. Measured on 1 Oct (tmp/next191/279-codex-quiet/approvals-0110.txt):
// of 119 auto-review requests whose command then ran, 36 were decided after 10 s (p50 4.2 s, p90 20.8 s),
// and each of those had already become a founder card. Only WHEN the card shows changes; Codex's settings do not.
export const AUTO_REVIEW_NOTICE_GRACE_MS = 30_000
// 279 r3 (the agent, 2 Oct, fail safe): only a clear "ran" (the exec's PostToolUse) drops a held card;
// a reviewer deny or a turn that ends first raises it at once (`raise`).
const pendingNotices = new Map<string, { timer: ReturnType<typeof setTimeout>; raise: (why: string) => void }>()
// An allow is not a run: the request leaves the pane's pending list (the pane is working again), but
// its hold keeps running until a PostToolUse of `ids` (the request id or its native invocation id).
type AwaitingRun = { paneId: string; callId: string; ids: string[] }
const awaitingRun = new Map<string, AwaitingRun>()
// Cards raised for an allowed request that had not run by the end of the hold: its run retires them.
const raisedAwaitingRun = new Map<string, AwaitingRun>()
// Cards raised for a request that never ran (a reviewer deny, or the turn ended first): no turn
// boundary may retire them; only the exact completion of that call does.
const keptNotices = new Set<string>()
const legacyPermissionSessions = new Set<string>()
// 341: a held auto-review permission whose own command RAN is settled by that run (codex-invocation-evidence CodexRunJoin).
// The run is only recorded while the hold is open (`ranInHold`); the hold decides when it ends, so a reviewer deny, a
// switch to manual or a turn end inside the hold keep their 279 r3 outcome. A card already raised is retired at once.
const runJoin = new CodexRunJoin()
const ranInHold = new Map<string, string>()
// 384 Part A: who is asked to look at a request the hold could not settle. Set once at boot (api-server); unset (tests,
// a failed boot step) means the human, as before.
export interface CodexLeadFirst {
  /** true: the lead has it and `toHuman` is called later if it must reach the human (`note`: what the lead did, shown
   *  on the card); false: raise the card now. */
  route(paneId: string, callKey: string, command: string, toHuman: (note?: string) => void): Promise<boolean>
  /** A hook event arrived for this pane: close reviews whose request is no longer pending. */
  sweep(paneId: string): void
  /** The human has this request's card (a reviewer deny): close its review and its recheck, raise nothing more. */
  withdraw(paneId: string, callKey: string): void
}
let leadFirst: CodexLeadFirst | null = null
// 384 r5: requests past their hold with NO card up (the lead has them, or dismissed them). A reviewer deny raises the
// card through `pendingNotices` only while the hold runs; this keeps the same deny path for the rest of the request's
// life: until its card is raised, or it leaves the pane's pending list. Past the cap the oldest gets its card.
const withLead = new Map<string, { deny: (why: string) => void; evict: () => void }>()
const WITH_LEAD_MAX = 500
export function setCodexLeadFirst(router: CodexLeadFirst | null): void { leadFirst = router }

/** 727: Codex's own word that a human click answers this pane's prompt: its OSC 7501 report, else its "Action Required"
 *  title (`shared/codex-human-wait.ts`, measured on 0.172.0). Read live each time, never remembered. */
export function codexWaitsOnHuman(paneId: string): CodexHumanWait | null {
  try { return codexAwaitsHuman({ report: ptyManager.programStatusOf?.(paneId), title: ptyManager.codexTerminalTitle?.(paneId) ?? tabStore.findPaneBySessionId(paneId)?.leaf.title, titleNewer: ptyManager.codexTitleNewer?.(paneId) }) } catch { return null }
}
// 727: every auto-review request is watched for that word from its PermissionRequest until it leaves the pane's pending
// list. `ask` hands it to the human as a permission (once: in the hold, with the lead, or after the lead dismissed it).
// Once it is up, `clear` retires that card when two looks in a row no longer see the word (the human answered in the pane
// and no exact completion came); the request itself is still ended only by exact evidence.
type HumanWatch = { paneId: string; callKey: string; ask: (why: CodexHumanWait) => void; clear?: () => void; quietLooks: number }
const humanWatch = new Map<string, HumanWatch>()
export const CODEX_HUMAN_WAIT_POLL_MS = 2_000
const HUMAN_WATCH_MAX = 500
let humanTimer: ReturnType<typeof setInterval> | undefined
function watchHuman(noticeKey: string, w: HumanWatch): HumanWatch {
  humanWatch.delete(noticeKey); humanWatch.set(noticeKey, w)
  if (humanWatch.size > HUMAN_WATCH_MAX) humanWatch.delete(humanWatch.keys().next().value!)
  if (!humanTimer) { humanTimer = setInterval(lookForHumanWaits, CODEX_HUMAN_WAIT_POLL_MS); humanTimer.unref?.() }
  return w
}
function lookForHumanWaits(): void {
  for (const [key, w] of [...humanWatch]) {
    if (humanWatch.get(key) !== w) continue
    if (ptyManager.getCodexPendingRequests?.(w.paneId)?.includes(w.callKey) !== true) { humanWatch.delete(key); continue }
    const why = codexWaitsOnHuman(w.paneId)
    if (!w.clear) { if (why) w.ask(why); continue }
    if (why) { w.quietLooks = 0; continue }
    if (++w.quietLooks >= 2) { humanWatch.delete(key); w.clear() }
  }
  if (!humanWatch.size && humanTimer) { clearInterval(humanTimer); humanTimer = undefined }
}

/** Authenticated observer endpoint for Codex lifecycle hooks. */
export async function handleAgentState(req: Request, res: Response): Promise<Response> {
  try {
    const { paneId, state, detail, event, toolKey, toolUseId: nativeToolUseId, observationId, providerSessionId, approvalThreadId, rootTurnId, actionKey, observedAt } = req.body ?? {}
    if (typeof paneId !== 'string' || !['working', 'blocked', 'awaiting', 'idle'].includes(state)) {
      return res.status(400).json({ error: 'paneId and a valid agent state are required' })
    }
    // 341: the hook already allowed it (codex-hooks `codexAutoAllow`): a log line, no pane state, no card.
    if (event === 'PermissionAutoAllowed') {
      getLogger('codex-approval').info('Codex request auto-allowed', { paneId, kind: String(req.body?.autoAllowed ?? '').slice(0, 40),
        request: typeof detail === 'string' ? detail.slice(0, 120) : undefined, providerSessionId })
      return res.json({ ok: true })
    }
    // 269 (#133): the hook runs inside this pane's Codex (HORMESIS_PANE_ID) and names its root session, so the
    // pane's conversation is bound by identity, not guessed from cwd + start time. Root thread only
    // (providerChild === false, sent by current hook scripts); older scripts leave the guess in place.
    if (req.body?.providerChild === false && typeof providerSessionId === 'string' && /^[0-9a-f-]{36}$/i.test(providerSessionId)) {
      try { tabStore.bindCodexSessionFromHook?.(paneId, providerSessionId) } catch (err) { getLogger('agent-state').warn('codex hook session binding failed', { paneId, err: String(err) }) }
    }
    const approval = getAgentApprovalSync('codex')
    // Keep the legacy manual path when no provider call ID exists. Automatic
    // review observations receive separate IDs so concurrent requests survive.
    const suppliedToolUseId = typeof nativeToolUseId === 'string' && nativeToolUseId.length > 0 &&
      nativeToolUseId.length <= 256 && !/[\x00-\x20\x7f]/.test(nativeToolUseId) ? nativeToolUseId : undefined
    const toolUseId = suppliedToolUseId || (approval === 'auto' && typeof observationId === 'string' && /^observation:[0-9a-f-]{36}$/i.test(observationId) ? observationId : undefined)
    // Command PRE is evidence only. It must not clear or create an input
    // obligation, unlike the synchronous question PRE lifecycle hook.
    const invocationPre = event === 'PreToolUse' && state === 'working'
    const known = invocationPre ? tabStore.findPaneBySessionId(paneId)?.leaf.paneKind === 'codex'
      : applyCodexLifecycle(paneId, state, { event, toolKey, toolUseId })
    if (known && ['PreToolUse', 'PermissionRequest', 'PostToolUse'].includes(event)) {
      getLogger('agent-state').info('Native hook identity', {
        paneId, event, nativeToolUseId: nativeInvocationId(nativeToolUseId) ? nativeToolUseId : null,
        observationId: typeof observationId === 'string' ? observationId.slice(0, 80) : null,
        requestId: toolUseId ?? null, providerSessionId, approvalThreadId, rootTurnId, actionKey, observedAt, approval,
      })
    }
    const after = ptyManager.getCodexPendingRequests?.(paneId)
    const callKey = typeof toolUseId === 'string' && toolUseId ? `call:${toolUseId}` : undefined
    const noticeKey = callKey ? JSON.stringify([paneId, callKey]) : undefined
    // Late permission hooks and identified completions establish historical
    // ambiguity even when completion preceded the permission hook.
    if (known && approval === 'auto' && (invocationPre || event === 'PermissionRequest' || event === 'PostToolUse') && callKey && typeof toolUseId === 'string' &&
      typeof providerSessionId === 'string' && /^[0-9a-f-]{36}$/i.test(providerSessionId) &&
      (approvalThreadId === undefined || (typeof approvalThreadId === 'string' && /^[0-9a-f-]{36}$/i.test(approvalThreadId))) &&
      typeof rootTurnId === 'string' && rootTurnId.length > 0 && rootTurnId.length <= 128 &&
      typeof actionKey === 'string' && /^[0-9a-f]{64}$/.test(actionKey) &&
      typeof observedAt === 'number' && Number.isFinite(observedAt) && observedAt <= Date.now() + 1000 && observedAt >= Date.now() - 86400000) {
      // Approval identity belongs to the verified child thread, while the pane's
      // resumable provider identity remains the root CLI session below.
      const approvalSession = typeof approvalThreadId === 'string' && /^[0-9a-f-]{36}$/i.test(approvalThreadId) ? approvalThreadId : providerSessionId
      const action = { session: approvalSession, turn: rootTurnId, actionKey, at: observedAt }
      if (invocationPre && nativeInvocationId(nativeToolUseId)) runJoin.pre(paneId, nativeToolUseId, action)
      if (event === 'PermissionRequest' && !nativeInvocationId(toolUseId)) runJoin.permission(paneId, toolUseId, action)
      if (event === 'PostToolUse' && nativeInvocationId(nativeToolUseId)) {
        const settled = runJoin.post(paneId, nativeToolUseId, action, ptyManager.getCodexPendingRequests?.(paneId) ?? [])
        const settledKey = settled ? JSON.stringify([paneId, `call:${settled}`]) : undefined
        if (settled && settledKey && pendingNotices.has(settledKey)) {
          ranInHold.set(settledKey, nativeToolUseId)
          if (ranInHold.size > 500) ranInHold.delete(ranInHold.keys().next().value!)
        } else if (settled && settledKey && !keptNotices.has(settledKey)) {
          // Its card is up (the hold ended before the run): the run retires it. A deny's kept card is never retired here.
          getLogger('codex-approval').info('Approval settled by its run', { paneId, requestId: settled, nativeToolUseId, actionKey })
          applyCodexLifecycle(paneId, 'working', { event: 'PostToolUse', toolUseId: settled })
        }
      }
      codexApprovalObserver.track({ paneId, requestId: toolUseId, providerSessionId: approvalSession, rootTurnId, actionKey, observedAt, event,
        nativeToolUseId: nativeInvocationId(nativeToolUseId) ? nativeToolUseId : undefined,
        observationId: toolUseId === observationId ? observationId : undefined },
        () => getAgentApprovalSync('codex') === 'auto' && event === 'PermissionRequest' && ptyManager.getCodexPendingRequests?.(paneId)?.includes(callKey) === true,
        (proof) => {
          // 341 (brief: "auto-reviewed … never reach the founder"): an auto-reviewer ALLOW settles the request; there
          // is nothing left for him to approve, ran yet or not. 279 r3 held it to its run and raised "allowed, but it has
          // not run after 30 s" (5 Oct 07:40:45: allowed at 07:40:22, ran 07:44:13). `awaitingRun` is no longer filled
          // here; restoring this block restores the 279 r3 ruling. A reviewer DENY still raises the card (below).
          void proof
          applyCodexLifecycle(paneId, 'working', { event: 'PermissionResolved', toolUseId })
        },
        () => {
          // A matched reviewer deny raises the card at once, and no turn end may retire it.
          if (!noticeKey) return
          keepNotice(noticeKey)
          pendingNotices.get(noticeKey)?.raise('the auto-reviewer denied it')
          // 384 r5: past the hold, with its lead or dismissed by it: the same card, at once.
          withLead.get(noticeKey)?.deny('the auto-reviewer denied it')
        })
    }
    // 384 Part A: this event may have settled a request a lead was asked to look at (its exact completion, a cancel).
    if (known && leadFirst) { try { leadFirst.sweep(paneId) } catch { /* the review's own window still closes it */ } }
    if (known && (state === 'blocked' || state === 'awaiting')) {
      const found = tabStore.findPaneBySessionId(paneId)
      // The native hook identifies its actual parent CLI session. A valid root
      // rollout supersedes cwd/time discovery, which could have picked a guardian.
      if (found && typeof providerSessionId === 'string' && found.leaf.codexSessionId !== providerSessionId) {
        const rollout = resolveCodexRolloutPath(undefined, providerSessionId)
        if (rollout) tabStore.setLeafCodexSessionId?.(found.tabId, found.leaf.id, providerSessionId, rollout)
      }
      const tab = found ? tabStore.get(found.tabId) : undefined
      // A late duplicate permission after its exact completion is history,
      // not a new unresolved request. Unknown identity never takes this path.
      if (callKey && after && !after.includes(callKey)) return res.json({ ok: known, resolved: true })
      if (!callKey && state === 'blocked' && found) {
        for (const id of legacyPermissionSessions) if (!tabStore.findPaneBySessionId(id)) legacyPermissionSessions.delete(id)
        legacyPermissionSessions.add(paneId)
      }
      const base = typeof detail === 'string' ? detail.slice(0, 240) : undefined
      // `why` is set only when the held card is raised for a request that will never run (deny / turn ended):
      // that request is no longer pending, so the pending recheck does not apply to it.
      const deliver = (why?: string, note?: string) => (callKey || state === 'blocked' ? noteRaisedCard(paneId, found?.leaf.id, callKey, !!why) : undefined, pushAttributedAgentToast({
        quiet: approval === 'auto' && state === 'blocked',
        agentNotice: { legacyCodexPermission: approval !== 'auto' && !callKey && state === 'blocked', sourceEvent: `${approval === 'auto' && state === 'blocked' ? 'codex-auto-review' : 'codex-hook'}:${typeof event === 'string' ? event.slice(0, 80) : state}`, sessionId: paneId, kind: state === 'blocked' ? (approval === 'auto' ? 'routine' : 'permission') : 'question', humanRequest: approval !== 'auto' && state === 'blocked' && event === 'PermissionRequest' ? { basis: 'native-permission', reason: 'Native Codex permission request' } : state === 'awaiting' && event === 'PreToolUse' && typeof toolKey === 'string' && /^(functions[.])?request_user_input:/.test(toolKey) ? { basis: 'direct-user', reason: 'Native synchronous user-input request' } : undefined, incidentId: typeof toolUseId === 'string' ? `${paneId}:${toolUseId}` : undefined },
        severity: 'warn',
        title: state === 'blocked' ? 'Codex needs approval' : 'Codex asked you something',
        // `note` (384): what the lead did with a request that is STILL pending; unlike `why`, the pending recheck applies.
        detail: why ? (base ? `${base} · ${why}` : why) : note ? (base ? `${base} · ${note}` : note) : base,
        ttlMs: 0,
        source: found ? { tabId: found.tabId, domainId: tab?.domainId ?? undefined } : undefined,
      }, paneId, undefined, undefined, () => !!why || !callKey || ptyManager.getCodexPendingRequests?.(paneId)?.includes(callKey) !== false))
      // (193 leaves this Codex path unchanged: approve-from-map is Claude only in v1.)
      // Manual prompts remain human-owned. Automatic reviewer observations are
      // checked against exact rollout completion, then triaged by the lead.
      if (state === 'blocked' && found) primeInteractionHistory()
      if (state === 'blocked' && event === 'PermissionRequest' && approval === 'auto' && callKey && noticeKey && after) {
        if (!pendingNotices.has(noticeKey)) {
          const failed = () => { getLogger('agent-state').warn('Deferred request notification failed', { paneId, callKey }) }
          // 727: one record per request, shared by the hold, the lead's hand-off and the human watch: one card at most.
          const req = { raised: false }
          const source = found ? { tabId: found.tabId, domainId: tab?.domainId ?? undefined } : undefined
          /** The human's card, as a permission (never a question an owner takes back: 30 Nov 11:20:42Z the lead's own
           *  hand-off went to that same lead). `why`: the pane says only a human click answers it; `handedUp`: the lead's words. */
          const toHumanCard = (handedUp: string | undefined, why: CodexHumanWait | null) => {
            if (req.raised) return
            req.raised = true
            const held = pendingNotices.get(noticeKey)
            if (held?.timer === timer) { clearTimeout(timer); pendingNotices.delete(noticeKey); awaitingRun.delete(noticeKey) }
            const lead = withLead.get(noticeKey)
            withLead.delete(noticeKey)
            lead?.evict()
            noteRaisedCard(paneId, found?.leaf.id, callKey, false)
            getLogger('codex-approval').info('Codex request handed to the human', { paneId, requestId: toolUseId, evidence: why ?? 'lead', lead: !!handedUp })
            // The whole command, however long (r2, review F4): the card is where the human reads what he approves.
            const command = typeof detail === 'string' && detail.trim() ? detail : base
            void pushAttributedAgentToast({ severity: 'warn', ttlMs: 0,
              title: why ? 'Codex needs your approval' : 'Codex request needs your review',
              // The card reads "<agent> needs approval: <command>": the detail is the exact command, plus the lead's words if any.
              detail: [command, handedUp].filter(Boolean).join(' · '),
              agentNotice: { kind: 'permission', sourceEvent: why ? 'codex-action-required' : 'codex-lead-handoff', sessionId: paneId, incidentId: `${paneId}:${toolUseId}`,
                humanRequest: { basis: 'native-permission', reason: why ? CODEX_HUMAN_WAIT_REASON : (handedUp ?? 'The lead handed this Codex request to you') } },
              source,
            }, paneId, 'permission', undefined, () => ptyManager.getCodexPendingRequests?.(paneId)?.includes(callKey) === true).catch(failed)
            if (!why || !found) { humanWatch.delete(noticeKey); return }
            const leafId = found.leaf.id
            const w = humanWatch.get(noticeKey) ?? watchHuman(noticeKey, { paneId, callKey, ask: () => {}, quietLooks: 0 })
            w.clear = () => {
              if (keptNotices.has(noticeKey) || !raisedCards.has(noticeKey)) return
              raisedCards.delete(noticeKey)
              resolveAgentRequestNotice(leafId, paneId, toolUseId!)
              getLogger('codex-approval').info('Codex card retired: the pane no longer shows Action Required', { paneId, requestId: toolUseId })
            }
          }
          watchHuman(noticeKey, { paneId, callKey, ask: (why) => toHumanCard(undefined, why), quietLooks: 0 })
          const timer = setTimeout(() => {
          void (async () => {
            // Exact PRE/POST evidence already in memory settles immediately. A rollout lookup
            // can be slow or unavailable and must not hold an invocation we witnessed finish.
            const completedInHold = ranInHold.get(noticeKey)
            if (completedInHold && getAgentApprovalSync('codex') === 'auto') {
              pendingNotices.delete(noticeKey)
              ranInHold.delete(noticeKey)
              applyCodexLifecycle(paneId, 'working', { event: 'PostToolUse', toolUseId })
              return
            }
            const session = typeof approvalThreadId === 'string' ? approvalThreadId : providerSessionId
            if (typeof session === 'string') {
              for (const end of await readCompletedCodexCommands(session)) {
                if (end.turn !== rootTurnId || end.actionKey !== actionKey || end.at < observedAt) continue
                const settled = nativeInvocationId(nativeToolUseId) && end.id === nativeToolUseId ? toolUseId
                  : runJoin.post(paneId, end.id, { session, turn: end.turn, actionKey: end.actionKey, at: end.at }, ptyManager.getCodexPendingRequests?.(paneId) ?? [])
                if (settled) applyCodexLifecycle(paneId, 'working', { event: 'PostToolUse', toolUseId: settled })
              }
            }
            if (pendingNotices.get(noticeKey)?.timer !== timer) return
            pendingNotices.delete(noticeKey)
            const allowed = awaitingRun.get(noticeKey)
            if (allowed) {
              awaitingRun.delete(noticeKey)
              remember(raisedAwaitingRun, noticeKey, allowed)
              void deliver(`the auto-reviewer allowed it, but it has not run after ${AUTO_REVIEW_NOTICE_GRACE_MS / 1000} s`).catch(failed)
              return
            }
            const ranBy = ranInHold.get(noticeKey)
            ranInHold.delete(noticeKey)
            // Recheck exact current PTY/call. Inspection or other tool output
            // cannot cancel this fallback or acquire recipient ownership.
            if (!ptyManager.getCodexPendingRequests?.(paneId)?.includes(callKey)) return
            // 341: its own invocation ran inside the hold (exact PRE / PermissionRequest / POST join, one candidate), in
            // auto mode still and with no reviewer deny (a deny records a quiet receipt and clears this timer): there is
            // nothing left to approve (5 Oct: four Codex cards for commands that had run 8–22 s earlier).
            if (ranBy && getAgentApprovalSync('codex') === 'auto') {
              getLogger('codex-approval').info('Approval settled by its run', { paneId, requestId: toolUseId, nativeToolUseId: ranBy })
              applyCodexLifecycle(paneId, 'working', { event: 'PostToolUse', toolUseId })
              return
            }
            // 727: the pane says a human click answers it ("Action Required"): the human's permission, never a lead's triage.
            const human = codexWaitsOnHuman(paneId)
            if (human) { toHumanCard(undefined, human); return }
            // Unconfirmed (Codex's own reviewer still deciding) means lead triage, not permission authority. Only an
            // explicit to-human decision, or the pane turning "Action Required" (the watch), raises a human card.
            const toHuman = (note?: string) => toHumanCard(note, codexWaitsOnHuman(paneId))
            if (!leadFirst) { failed(); return }
            const router = leadFirst
            const stop = () => { try { router.withdraw(paneId, callKey) } catch { /* its own window finds `req.raised` set */ } }
            // A reviewer deny closes triage and leaves a quiet receipt. It does
            // not create a native permission that the human could answer.
            withLead.set(noticeKey, {
              deny: (why) => {
                if (req.raised) return
                req.raised = true; withLead.delete(noticeKey); humanWatch.delete(noticeKey)
                stop()
                void deliver(why).catch(failed)
              },
              evict: () => { stop() },
            })
            if (withLead.size > WITH_LEAD_MAX) { const [oldKey, old] = withLead.entries().next().value!; withLead.delete(oldKey); old.evict() }
            let routed: Promise<boolean>
            try { routed = router.route(paneId, callKey, typeof detail === 'string' ? detail : '', toHuman) } catch { failed(); return }
            // A deny that landed while the lead was being looked up withdrew this triage.
            void routed.then(() => { if (req.raised) stop() }, failed)
          })().catch(failed)
          }, AUTO_REVIEW_NOTICE_GRACE_MS)
          timer.unref?.()
          pendingNotices.set(noticeKey, { timer, raise: (why) => {
            if (pendingNotices.get(noticeKey)?.timer !== timer) return
            clearTimeout(timer); pendingNotices.delete(noticeKey); awaitingRun.delete(noticeKey)
            req.raised = true; humanWatch.delete(noticeKey)
            keepNotice(noticeKey)
            void deliver(why).catch(failed)
          } })
        }
      } else {
        await deliver()
      }
    }
    return res.json({ ok: known })
  } catch {
    return res.status(500).json({ error: 'Unable to process agent notification' })
  }
}

/** Explicit lifecycle boundaries and exact completion retire the same notice
 * keys as emission. Stop must use this wrapper as well as native hook events. */
export function applyCodexLifecycle(
  paneId: string,
  state: 'working' | 'blocked' | 'awaiting' | 'idle',
  hook?: { event?: string; toolKey?: string; toolUseId?: string },
): boolean {
  const before = ptyManager.getCodexPendingRequests?.(paneId) ?? []
  const known = ptyManager.setCodexLifecycle(paneId, state, hook)
  const after = ptyManager.getCodexPendingRequests?.(paneId)
  if (known && after) {
    const origin = tabStore.findPaneBySessionId(paneId)
    const turnBoundary = hook?.event === 'Interrupt' || hook?.event === 'UserPromptSubmit' || hook?.event === 'Stop' || (!hook && state === 'idle')
    if (turnBoundary) codexApprovalObserver.forget(paneId)
    const settled = before.length > 0 && after.length === 0
    if (turnBoundary || settled) clearNativePermissionSlot(paneId)
    if (turnBoundary || settled) settleCoordinatorPermission(paneId)
    const retireLegacy = (turnBoundary || settled) && legacyPermissionSessions.delete(paneId)
    if (origin && retireLegacy) resolveLegacyCodexPermission(origin.leaf.id, paneId)
    if (retireLegacy) raisedCards.delete(`legacy:${paneId}`)
    for (const key of before) {
      if (after.includes(key)) continue
      const noticeKey = JSON.stringify([paneId, key])
      // 279 r3 (fail safe): a turn boundary is no proof the call ran (a reviewer deny, or a turn that
      // ended first). A held card is raised now instead of dropped; only exact completion drops it.
      const held = pendingNotices.get(noticeKey)
      if (held && turnBoundary) held.raise('the turn ended before it ran')
      else if (held && hook?.event === 'PermissionResolved' && awaitingRun.has(noticeKey)) { /* allowed, not run: hold on */ }
      else if (held) { clearTimeout(held.timer); pendingNotices.delete(noticeKey) }
      withLead.delete(noticeKey) // 384 r5: the request is over; no verdict can be about it any more
      humanWatch.delete(noticeKey) // 727: nor any "Action Required"
      const kept = keptNotices.delete(noticeKey) && turnBoundary
      if (key.startsWith('call:')) codexApprovalObserver.forget(paneId, key.slice(5))
      if (key.startsWith('call:')) settleCoordinatorPermission(paneId, key.slice(5))
      if (origin && key.startsWith('call:') && !kept) resolveAgentRequestNotice(origin.leaf.id, paneId, key.slice(5))
      if (!kept) raisedCards.delete(noticeKey)
    }
    // An allowed request is no longer in `before`: its own run drops the hold (or retires the card it
    // raised), and a turn boundary without that run raises it, as for any request that never ran.
    const ran = hook?.event === 'PostToolUse' && hook.toolUseId ? hook.toolUseId : undefined
    for (const [noticeKey, allowed] of [...awaitingRun]) {
      if (allowed.paneId !== paneId) continue
      if (ran && allowed.ids.includes(ran)) {
        clearTimeout(pendingNotices.get(noticeKey)?.timer); pendingNotices.delete(noticeKey); awaitingRun.delete(noticeKey)
      } else if (turnBoundary) pendingNotices.get(noticeKey)?.raise('the turn ended before it ran')
    }
    for (const [noticeKey, allowed] of [...raisedAwaitingRun]) {
      if (allowed.paneId !== paneId || !(turnBoundary || (ran && allowed.ids.includes(ran)))) continue
      raisedAwaitingRun.delete(noticeKey)
      if (!turnBoundary && origin) resolveAgentRequestNotice(origin.leaf.id, paneId, allowed.callId)
      if (!turnBoundary) raisedCards.delete(noticeKey)
    }
  }
  return known
}

/**
 * 341 (3, the agent 5 Oct 13:45: Needs you held Codex prompts from panes that were already closed): every card this
 * route raised, until it is retired. A Codex prompt lives in its pane, so a card goes when its pane closes, or when
 * its request is no longer pending there (the agent exited or restarted, no lifecycle event retired it). A card
 * raised for a request that will never run (a reviewer deny, a turn that ended first: `kept`) is not retired by its
 * request leaving the pane (279 r3), only by the pane closing. Swept every 30 s while any card is up.
 */
type RaisedCard = { paneId: string; leafId: string; callKey?: string; kept: boolean }
const raisedCards = new Map<string, RaisedCard>()
let sweepTimer: ReturnType<typeof setInterval> | undefined
export const CODEX_CARD_SWEEP_MS = 30_000

function noteRaisedCard(paneId: string, leafId: string | undefined, callKey: string | undefined, kept: boolean): void {
  if (!leafId) return
  const key = callKey ? JSON.stringify([paneId, callKey]) : `legacy:${paneId}`
  raisedCards.delete(key); raisedCards.set(key, { paneId, leafId, callKey, kept: kept || raisedCards.get(key)?.kept === true })
  if (raisedCards.size > 1000) raisedCards.delete(raisedCards.keys().next().value!)
  if (!sweepTimer) { sweepTimer = setInterval(() => { sweepRaisedCodexCards() }, CODEX_CARD_SWEEP_MS); sweepTimer.unref?.() }
}

/** Retire the cards whose pane closed or whose prompt is gone; returns how many. */
export function sweepRaisedCodexCards(): number {
  let retired = 0
  for (const [key, card] of [...raisedCards]) {
    let paneGone = true
    // Every PTY id a pane ever had resolves to it (269): none means the pane is closed.
    try { paneGone = !tabStore.findPaneBySessionId(card.paneId) } catch { paneGone = false }
    const pending = ptyManager.getCodexPendingRequests?.(card.paneId) ?? []
    const promptGone = !paneGone && !card.kept && !pendingNotices.has(key) &&
      (card.callKey ? !pending.includes(card.callKey) : !legacyPermissionSessions.has(card.paneId))
    if (!paneGone && !promptGone) continue
    raisedCards.delete(key)
    if (card.callKey) resolveAgentRequestNotice(card.leafId, card.paneId, card.callKey.slice(5))
    else resolveLegacyCodexPermission(card.leafId, card.paneId)
    getLogger('codex-approval').info('Codex card retired', { paneId: card.paneId, request: card.callKey ?? 'legacy', why: paneGone ? 'pane closed' : 'prompt gone' })
    retired++
  }
  if (!raisedCards.size && sweepTimer) { clearInterval(sweepTimer); sweepTimer = undefined }
  return retired
}

function keepNotice(noticeKey: string): void {
  keptNotices.add(noticeKey)
  if (keptNotices.size > 1000) keptNotices.delete(keptNotices.values().next().value!)
}

function remember(map: Map<string, AwaitingRun>, noticeKey: string, entry: AwaitingRun): void {
  map.set(noticeKey, entry)
  if (map.size > 1000) map.delete(map.keys().next().value!)
}
