/**
 * Workspace Health's actions, performed through the APIs that already exist:
 * graph.resume / graph.recover, agent GC's prune (close), queueInput's gated
 * and confirmed delivery, the renderer's navigation channel, and Electron's
 * relaunch. Nothing here invents a second path to any of those.
 *
 * Mutating actions are dry runs unless `apply` is true — the same contract as
 * workspace.graph.recover and workspace.agents.prune.
 */
import { inboxGuidance } from '../../../shared/inbox-guidance'
import { randomUUID } from 'crypto'
import type { HealthActResult } from '../../../shared/workspace-health'
import type { DeliverNowOutcome } from '../../../shared/inbox-outcome'
import type { ActOptions, HealthActionHost } from './service'

/** 571: a key this recent means a person is at the pane. */
const RESTART_HUMAN_QUIET_MS = 2 * 60_000
/** 571: how far back a brief that never arrived is still worth resending. */
export const UNDELIVERED_BRIEF_MS = 72 * 3_600_000

type BriefRecord = { at: number; kind: string; status: string; text: string; truncated?: boolean; taskId?: string; source: { sessionId: string; title?: string }; target: { paneId?: string } }

/** 571: the newest message that failed to reach this pane, if nothing reached it after. A truncated record cannot be resent. */
export function undeliveredBriefFor(records: readonly BriefRecord[], paneId: string): { text: string; kind: 'message' | 'delegation' | 'review'; sourceSessionId: string; sourceTitle: string; at: number; taskId?: string } | null {
  const mine = records.filter((r) => r.target.paneId === paneId && r.kind !== 'reply').sort((a, b) => b.at - a.at)
  const newest = mine.find((r) => r.status === 'delivered' || r.status === 'failed')
  if (newest?.status !== 'failed' || newest.truncated) return null
  return { text: newest.text, kind: newest.kind as 'message' | 'delegation' | 'review', sourceSessionId: newest.source.sessionId, sourceTitle: newest.source.title ?? 'an agent', at: newest.at, ...(newest.taskId ? { taskId: newest.taskId } : {}) }
}

/** 452: one pane's Deliver now outcome, in words. */
function outcomeWords(title: string, o: DeliverNowOutcome): string {
  switch (o.outcome) {
    case 'delivered': return `${title}: delivered ${o.count}${o.typedNoHook?.rest ? ` (${o.typedNoHook.rest} still waiting for its hooks)` : ''}`
    case 'inserted': return `${title}: typed, not sent — ${o.reason}`
    case 'busy': return `${title}: ${o.reason}`
    case 'held': return `${title}: held — ${inboxGuidance(o.reason)?.text ?? o.reason}`
    case 'failed': return `${title}: failed — ${o.reason}`
    case 'empty': return `${title}: nothing waiting any more`
  }
}

type NoticeRef = { id: string; revision: number }
export interface HealthActionDeps {
  noticeReviewBatch?(uncertain: boolean): Promise<NoticeRef[]>
  acknowledgeNotices?(refs: NoticeRef[]): Promise<number>
  navigate(target: { domainId: string | null; tabId: string; paneId?: string }): void
  openOverlay(overlay: 'settings'): void
  findPane(ref: { paneId?: string; sessionId?: string }): { tabId: string; paneId: string; sessionId: string; domainId: string | null } | null
  resumeRun(runId: string, opts: { apply?: boolean; nodes?: string[] }): Promise<{ ok: boolean; needs: Array<{ node: string; reason: string; blocked?: string }>; resumed: string[]; error?: string }>
  recoverRun(runId: string, opts: { apply?: boolean }): Promise<{ ok: boolean; plan: Array<{ node: string; action: string; detail: string }>; blocked?: string[]; error?: string }>
  prune(body: Record<string, unknown>, callerSessionId: string | null): Promise<{ status: number; body: unknown }>
  findInteraction(id: string): Promise<{ id: string; at: number; status: 'pending' | 'delivered' | 'failed' | 'uncertain' | 'withdrawn'; kind: 'message' | 'delegation' | 'review' | 'reply'; text: string; truncated: boolean; replyTo?: string; /** 414: the task a delegation / review belongs to. */ taskId?: string; source: { sessionId: string; title: string }; target: { sessionId: string; paneId?: string; title: string } } | undefined>
  paneActivity(sessionId: string): { state: string; lastHumanInputAt: number } | null
  deliver(input: { sourceSessionId: string; targetSessionId: string; prompt: string; kind?: 'message' | 'delegation' | 'review' | 'reply'; replyTo?: string; /** 414 r2: the task a resend continues. */ continuesTask?: string }): Promise<{ httpStatus: number; body: Record<string, unknown> }>
  nudgeRepaint(sessionId: string): void
  /** 571: restart the pane's agent; a pane with no conversation starts fresh. Answers the pane's new session id, or null
   *  when it could not, or when the pane no longer runs `target.sessionId` (nothing is killed then). */
  restartPane?(target: { tabId: string; paneId: string; sessionId: string }): string | null
  /** 571: the newest brief that never reached this pane (failed, and nothing delivered after it). */
  undeliveredBrief?(paneId: string): Promise<{ text: string; kind: 'message' | 'delegation' | 'review'; sourceSessionId: string; sourceTitle: string; at: number; taskId?: string } | null>
  /** 411: look for Node.js again and, when it is there, write the entries that were held back. */
  recheckNode?(): Promise<{ found: boolean; repaired: boolean; problems?: string[] }>
  relaunch(): void
  /** Restart-resume's Continue: draft-safe, never types into a working pane. */
  continueInterrupted(paneId: string): Promise<{ status: 'typed' | 'parked' | 'queued' | 'refused'; detail: string }>
  interruptedTitle(paneId: string): string | null
  /** 579: its title while the pane still reads hung, else null; and the restart, false if it no longer does. */
  hungTitle(paneId: string): string | null
  restartHung(paneId: string): boolean
  /** Scratch GC: the current report's deletable set (dry run) and the confirmed delete. */
  scratchGc(apply: boolean): Promise<{ ok: boolean; applied: boolean; summary: string; error?: string; result?: unknown }>
  /** 311: dry run = which named lane copies would go and that their unique files are archived first; apply = do it. */
  scratchCleanCopies(paths: string[], apply: boolean): Promise<{ ok: boolean; applied: boolean; summary: string; error?: string; result?: unknown; paths?: string[] }>
  /** Auto-retire: the cached dry run as a table, the setting flip, and a pass over the current candidates. */
  retirePreview(): Promise<{ ok: boolean; summary: string; result?: unknown; error?: string }>
  retireEnable(apply: boolean): Promise<{ ok: boolean; applied: boolean; summary: string; error?: string }>
  retireNow(apply: boolean): Promise<{ ok: boolean; applied: boolean; summary: string; error?: string; result?: unknown }>
  /** 452: how many messages wait at this pane, and its name (null: the pane is gone). */
  waitingAt?(sessionId: string): { title: string; waiting: number } | null
  /** 452: the pane's own Deliver now (pty-manager.deliverInboxChecked): its gates, its outcome. */
  deliverNow?(sessionId: string): Promise<DeliverNowOutcome>
  /** 577: the human's Trust: the keys they would press, sent only to a screen Workspace identifies. */
  answerFolderTrust?(sessionId: string): Promise<{ ok: true } | { ok: false; why: string }>
}

const fail = (error: string): HealthActResult => ({ ok: false, applied: false, summary: error, error })

export function createHealthActions(d: HealthActionDeps): HealthActionHost {
  /** 571 r2: panes whose Health restart is between its checks and the act. */
  const restarting = new Set<string>()
  const noticePlans = new Map<string, { refs: NoticeRef[]; uncertain: boolean; at: number }>()
  return {
    async acknowledgeInteractionNotices(uncertain, apply, planId) {
      if (!d.noticeReviewBatch || !d.acknowledgeNotices) return fail('Notice review is unavailable')
      if (apply) {
        const plan = planId ? noticePlans.get(planId) : undefined
        if (!plan || plan.uncertain !== uncertain || Date.now() - plan.at > 300000) return fail('Review these notices again before confirming')
        noticePlans.delete(planId!)
        const count = await d.acknowledgeNotices(plan.refs)
        return { ok: true, applied: count > 0, summary: `${count} delivery notice${count === 1 ? '' : 's'} marked reviewed. Saved messages remain in history.` }
      }
      const refs = await d.noticeReviewBatch(uncertain)
      if (!refs.length) return { ok: true, applied: false, summary: 'No delivery notices remain to review.' }
      const token = randomUUID()
      for (const [id, plan] of noticePlans) if (Date.now() - plan.at > 300000) noticePlans.delete(id)
      if (noticePlans.size >= 20) noticePlans.delete(noticePlans.keys().next().value!)
      noticePlans.set(token, { refs, uncertain, at: Date.now() })
      return { ok: true, applied: false, summary: `Mark ${refs.length} delivery notice${refs.length === 1 ? '' : 's'} reviewed and stop their sender reminders. Saved messages will remain in history.`, applyWith: { planId: token, paneIds: [] } }
    },
    async openPane(params) {
      const pane = d.findPane({ paneId: params.paneId as string | undefined, sessionId: params.sessionId as string | undefined })
      if (!pane) return fail('pane is no longer open')
      d.navigate({ domainId: pane.domainId, tabId: pane.tabId, paneId: pane.paneId })
      return { ok: true, applied: true, summary: 'opened the pane' }
    },

    async graphResume(runId, nodes, apply) {
      if (!runId) return fail('runId missing')
      const r = await d.resumeRun(runId, { apply, nodes })
      if (!r.ok) return { ok: false, applied: false, summary: r.error ?? 'resume refused', error: r.error, result: r }
      if (!apply) {
        return { ok: true, applied: false, result: r, summary: r.needs.length
          ? `would resume ${r.needs.filter((n) => !n.blocked).map((n) => n.node).join(', ') || 'nothing automatically'}${r.needs.some((n) => n.blocked) ? `; by hand: ${r.needs.filter((n) => n.blocked).map((n) => `${n.node} (${n.blocked})`).join('; ')}` : ''}`
          : 'graph.resume finds nothing to resume for this run; open the node pane and re-brief or reassign it' }
      }
      return { ok: true, applied: r.resumed.length > 0, result: r, summary: r.resumed.length ? `resumed ${r.resumed.join(', ')}` : 'nothing was resumed' }
    },

    async graphRecover(runId, apply) {
      if (!runId) return fail('runId missing')
      const r = await d.recoverRun(runId, { apply })
      if (!r.ok) return { ok: false, applied: false, summary: r.error ?? 'recover refused', error: r.error, result: r }
      const steps = r.plan.filter((p) => p.action !== 'none').map((p) => `${p.node}: ${p.action}`)
      return { ok: true, applied: apply, result: r, summary: `${apply ? 'recovered' : 'would recover'}${steps.length ? ` — ${steps.join('; ')}` : ' (no node changes)'}${r.blocked?.length ? `; blocked: ${r.blocked.join('; ')}` : ''}` }
    },

    async archiveIdle(olderThan, apply, opts: ActOptions) {
      const caller = opts.callerSessionId ?? null
      // Same contract as workspace.agents.prune: a real close names the planId
      // and the paneIds of a dry run the caller has SEEN. Applying never runs a
      // fresh dry run and acts on whatever it happens to propose.
      if (apply) {
        if (!opts.planId || !opts.paneIds?.length) {
          return fail('apply needs the planId and paneIds from a dry run of this action: run it without apply, review the candidates, then apply with that plan')
        }
        // Every pane is re-checked against live state immediately before it is closed.
        const run = await d.prune({ dryRun: false, action: 'close', planId: opts.planId, paneIds: opts.paneIds }, caller)
        const body = run.body as { ok?: boolean; results?: Array<{ outcome: string }>; error?: string }
        const closed = body.results?.filter((r) => r.outcome === 'closed').length ?? 0
        const other = (body.results?.length ?? 0) - closed
        return { ok: run.status === 200, applied: closed > 0, result: body, summary: run.status === 200 ? `closed ${closed} idle pane(s)${other ? `, ${other} skipped or failed on re-check` : ''}` : body.error ?? 'prune failed' }
      }
      const dry = await d.prune({ dryRun: true, action: 'close', olderThan }, caller)
      if (dry.status !== 200) return { ok: false, applied: false, summary: 'prune dry run failed', error: JSON.stringify(dry.body), result: dry.body }
      const proposal = dry.body as { planId?: string; summary?: string; candidates?: Array<{ paneId: string; title?: string }> }
      const paneIds = proposal.candidates?.map((c) => c.paneId) ?? []
      return {
        ok: true, applied: false, result: dry.body,
        summary: `${proposal.summary ?? 'dry run'}${paneIds.length ? `: ${proposal.candidates!.slice(0, 8).map((c) => c.title ?? c.paneId).join(', ')}${paneIds.length > 8 ? ` and ${paneIds.length - 8} more` : ''}` : ''}`,
        // Confirm applies exactly this plan.
        applyWith: paneIds.length && proposal.planId ? { planId: proposal.planId, paneIds } : undefined,
      }
    },

    async resendInput(interactionId, apply) {
      const i = await d.findInteraction(interactionId)
      if (!i) return fail('interaction not found')
      // `pending` means the bytes may already sit in the recipient's terminal or
      // composer, unsubmitted (queueInputOutcome's 202). Typing again would
      // deliver the brief twice; the ledger never invites that.
      if (i.status === 'pending') return fail(`the ${i.kind} was never submitted and may still be queued in ${i.target.title}; open the pane and check it instead of resending`)
      // 524: its sender took it back on purpose; resending would undo that.
      if (i.status === 'withdrawn') return fail(`its sender withdrew this ${i.kind} before delivery; ask the sender if it is still wanted`)
      if (i.truncated) return fail('the recorded text was truncated; resend it from the sender')
      const target = d.findPane({ paneId: i.target.paneId, sessionId: i.target.sessionId })
      if (!target) return fail(`recipient ${i.target.title} is no longer open; reassign the ${i.kind} to a fresh pane`)
      const activity = d.paneActivity(target.sessionId)
      // Same draft guard as graph.resume: never type over what a human is writing.
      if (activity && activity.lastHumanInputAt > i.at) {
        return fail(`someone typed in ${i.target.title} since the ${i.kind} was sent; resending could land in their draft — resend by hand`)
      }
      const prompt = `(Resent by Workspace Health: the ${i.kind} from ${i.source.title} at ${new Date(i.at).toISOString().slice(11, 16)}Z was not confirmed as received.)\n\n${i.text}`
      if (!apply) {
        return { ok: true, applied: false, summary: `would re-type ${i.text.length} chars into ${i.target.title} (${activity?.state ?? 'state unknown'})` }
      }
      const outcome = await d.deliver({ sourceSessionId: i.source.sessionId, targetSessionId: target.sessionId, prompt, kind: i.kind === 'reply' ? 'message' : i.kind, ...(i.taskId ? { continuesTask: i.taskId } : {}) }) // 414 r2: a resend is the SAME task, whatever header it carries
      const confirmed = outcome.body.confirmed === true
      return { ok: outcome.httpStatus === 200, applied: outcome.body.submitted === true, result: outcome.body,
        summary: outcome.httpStatus === 200 ? `resent to ${i.target.title}${confirmed ? ' (confirmed in transcript)' : ` (${String(outcome.body.confirmation)})`}` : String(outcome.body.warning ?? outcome.body.error ?? 'resend not delivered') }
    },

    async restartAgent(paneId, apply) {
      if (!d.restartPane) return fail('this build cannot restart a pane from Health')
      // 571 r2: one restart per pane at a time: a second would kill the replacement the first just started.
      if (restarting.has(paneId)) return fail('a restart of this pane is already under way')
      const refusal = (): string | null => {
        const now = d.findPane({ paneId })
        if (!now) return 'the pane is no longer open'
        const activity = d.paneActivity(now.sessionId)
        if (activity?.state === 'working') return 'its agent is working: there is nothing to restart'
        // A person at the pane decides; a restart would take the shell they are typing in.
        if (activity && Date.now() - activity.lastHumanInputAt < RESTART_HUMAN_QUIET_MS) return 'someone used this pane in the last 2 minutes; restart it there, or try again'
        return null
      }
      const before = refusal()
      if (before) return fail(before)
      const target = d.findPane({ paneId })!
      restarting.add(paneId)
      try {
        const brief = await d.undeliveredBrief?.(paneId).catch(() => null) ?? null
        // 571 r2: the history read waits; in that time the human may have typed, the agent may have started work, or the
        // pane may have a new session. Everything is asked again, and the restart names the session it was asked for.
        const after = refusal()
        if (after) return fail(after)
        if (d.findPane({ paneId })?.sessionId !== target.sessionId) return fail('the pane started a new session meanwhile; look at it again')
        const waiting = d.waitingAt?.(target.sessionId)?.waiting ?? 0
        const owed = [brief ? 'resend its brief' : '', waiting ? `deliver ${waiting} waiting message${waiting === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ')
        if (!apply) return { ok: true, applied: false, summary: `would start its agent again${owed ? ` and ${owed}` : '; no brief is on record for it, so send one once it runs'}` }
        const sessionId = d.restartPane(target)
        if (!sessionId) return fail('its agent could not be started again; open the pane to see why')
      // Typed once the agent is ready, up to a minute from now: Health does not wait for it. A failure reaches its sender.
      if (brief) void d.deliver({ sourceSessionId: brief.sourceSessionId, targetSessionId: sessionId, prompt: `(Resent by Workspace Health: the ${brief.kind} from ${brief.sourceTitle} at ${new Date(brief.at).toISOString().slice(11, 16)}Z never reached this pane.)\n\n${brief.text}`, kind: brief.kind, ...(brief.taskId ? { continuesTask: brief.taskId } : {}) }).catch(() => {})
        return { ok: true, applied: true, summary: `started its agent again${owed ? ` and will ${owed} once it is ready` : ''}` }
      } finally { restarting.delete(paneId) }
    },

    async reevaluate(sessionId, what) {
      // 411: "Check again" on the missing-Node finding looks for Node, not at a pane.
      if (what === 'node-runtime') {
        if (!d.recheckNode) return fail('this build cannot look for Node.js again; restart Workspace after installing it')
        const r = await d.recheckNode()
        return { ok: true, applied: true, result: r, summary: !r.found ? 'Node.js was not found. Install it from nodejs.org, then Check again.'
          : r.repaired ? 'Node.js found; Workspace is connected to your agents again. New agent sessions pick it up.'
          // Never "connected" while one CLI's entries failed: name it.
          : `Node.js found, but not everything could be connected${r.problems?.length ? ` (${r.problems.join('; ')})` : ''}; see Settings → Claude & Codex.` }
      }
      if (sessionId) d.nudgeRepaint(sessionId)
      return { ok: true, applied: true, summary: 'asked the pane to repaint; Health re-evaluates in a few seconds' }
    },

    async restartApp(apply) {
      if (!apply) return { ok: true, applied: false, summary: 'would relaunch Workspace: leaked terminals are freed, agents resume in their panes; the quit guard still asks about busy agents' }
      d.relaunch()
      return { ok: true, applied: true, summary: 'relaunching Workspace' }
    },

    async openSettings() {
      d.openOverlay('settings')
      return { ok: true, applied: true, summary: 'opened settings' }
    },

    async scratchGc(apply) {
      const r = await d.scratchGc(apply)
      return { ok: r.ok, applied: r.applied, summary: r.summary, error: r.error, result: r.result }
    },

    async scratchCleanCopies(paths, apply) {
      const r = await d.scratchCleanCopies(paths, apply)
      return { ok: r.ok, applied: r.applied, summary: r.summary, error: r.error, result: r.result, ...(!apply && r.paths?.length ? { applyWith: { planId: 'scratch-clean-copies', paneIds: [], paths: r.paths } } : {}) }
    },

    async retirePreview() {
      const r = await d.retirePreview()
      return { ok: r.ok, applied: true, summary: r.summary, error: r.error, result: r.result }
    },

    async retireEnable(apply) {
      const r = await d.retireEnable(apply)
      return { ok: r.ok, applied: r.applied, summary: r.summary, error: r.error }
    },

    async retireNow(apply) {
      const r = await d.retireNow(apply)
      return { ok: r.ok, applied: r.applied, summary: r.summary, error: r.error, result: r.result }
    },

    /**
     * 452 (founder, 22 Oct: "any way without going through them manually?"): "Deliver all waiting". The human's one
     * confirm is the consent for every listed pane; each pane then gets exactly its own Deliver now (its gates: never into
     * a touched composer, never past a prompt or one of Claude's screens), one after another, and its own outcome.
     */
    async deliverWaiting(sessionIds, apply) {
      if (!d.waitingAt || !d.deliverNow) return fail('this build cannot deliver from Health')
      const panes = [...new Set(sessionIds)].map((id) => ({ id, at: d.waitingAt!(id) })).filter((p) => p.at && p.at.waiting > 0)
      if (!panes.length) return { ok: true, applied: false, summary: 'nothing is waiting at these panes any more' }
      if (!apply) {
        const total = panes.reduce((n, p) => n + p.at!.waiting, 0)
        return { ok: true, applied: false, summary: `would deliver ${total} waiting message${total === 1 ? '' : 's'} to ${panes.length} pane${panes.length === 1 ? '' : 's'}, each pane's as one typed message, only where its composer is empty and nothing is on screen to answer: ${panes.map((p) => `${p.at!.title} (${p.at!.waiting})`).join(', ')}` }
      }
      const lines: string[] = []
      let delivered = 0
      for (const p of panes) {
        try {
          const o = await d.deliverNow(p.id)
          if (o.outcome === 'delivered') delivered++
          lines.push(outcomeWords(p.at!.title, o))
        } catch (err) {
          lines.push(`${p.at!.title}: failed — ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      return { ok: true, applied: delivered > 0, summary: `delivered at ${delivered} of ${panes.length} pane${panes.length === 1 ? '' : 's'} — ${lines.join('; ')}`, result: { lines } }
    },

    async restartHung(paneId, apply) {
      if (!paneId) return fail('paneId missing')
      const title = d.hungTitle(paneId)
      if (!title) return fail('the pane is no longer hung; it may have come back')
      if (!apply) return { ok: true, applied: false, summary: `would stop ${title} and resume its conversation, which ends its current turn` }
      if (!d.restartHung(paneId)) return fail('the pane is no longer hung; it may have come back')
      return { ok: true, applied: true, summary: `${title}: stopped, and resuming its conversation` }
    },

    async trustFolder(sessionId, apply) {
      if (!d.answerFolderTrust) return fail('this build cannot answer the prompt from Health')
      if (!sessionId) return fail('sessionId missing')
      if (!apply) return { ok: true, applied: false, summary: 'would answer the folder-trust prompt in this pane, for that folder only' }
      const r = await d.answerFolderTrust(sessionId)
      return r.ok ? { ok: true, applied: true, summary: 'answered the folder-trust prompt' } : fail(r.why)
    },

    async continueInterrupted(paneId, apply) {
      if (!paneId) return fail('paneId missing')
      const title = d.interruptedTitle(paneId)
      if (!title) return fail('the pane is no longer marked interrupted; it may have continued')
      if (!apply) return { ok: true, applied: false, summary: `would type "continue" into ${title} — only if nobody has typed there since the restart (otherwise it is parked for you to send)` }
      const r = await d.continueInterrupted(paneId)
      // `queued`: the inbox has it (typed once the agent reads input, or held behind the chip) — applied as far as Health is concerned.
      return { ok: r.status !== 'refused', applied: r.status === 'typed' || r.status === 'queued', result: r, summary: r.status === 'typed' ? `${title}: ${r.detail}` : `${title}: ${r.status} — ${r.detail}`, ...(r.status === 'refused' ? { error: r.detail } : {}) }
    },
  }
}
