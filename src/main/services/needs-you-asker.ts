import type { ClosedAgentRecord } from './agent-gc'
import type { AskerOpenResult, AskerTarget } from '../../shared/needs-you-asker'
export type { AskerOpenResult, AskerTarget }

/**
 * 375 (founder, 8 Oct: "I'm getting this notification but can't open the terminal and see it, why?"). A Needs-you item
 * outlives the pane that raised it: a scheduled graph node escalates at 07:13, its run completes at 07:15 and the
 * scheduled pane cleanup closes the pane at 07:16 (agent-gc writes a restorable record first). Escalations are never
 * swept, so the item stays, and Open looked the pane up in the tabs and did nothing when it was gone.
 *
 * `openAsker` is what Open / Open to answer does when the asker's pane is not live in a tab. In order:
 * 1. the pane is in a tab and live: focus it (nothing to do here);
 * 2. it is archived (asleep): wake it, which resumes its conversation;
 * 3. it was closed with a resumable record (GC / scheduled cleanup): resume that conversation in a new pane that keeps
 *    the original paneId, so the item, its owner line and the pane's history point at it again;
 * 4. otherwise it cannot be resumed: open its transcript read-only when one is recorded, and TRANSFER the selected ask
 *    to the project's lead (r2): its card names the lead and the lead gets the ask's text. r5 (PM ruling): nothing
 *    typed in any pane closes it; the founder presses Mark answered on the item, or the lead closes it through
 *    workspace.questions.answer once it has acted. With no lead the card says nobody can take the answer.
 * The answer is never silence: every outcome carries a `note` the renderer shows, and every outcome is journalled.
 */

export interface AskerHost {
  findPane(paneId: string): { tabId: string; archived: boolean; sessionId?: string } | null
  unarchive(paneId: string): { ok: boolean; sessionId?: string; error?: string }
  closedRecord(paneId: string): Promise<ClosedAgentRecord | null>
  reopen(record: ClosedAgentRecord): Promise<{ ok: true; tabId: string; paneId: string; sessionId?: string } | { ok: false; error: string }>
  projectLead(projectId: string | null | undefined): { tabId: string; paneId: string; sessionId: string; name: string } | null
  /** Move the selected ask to the lead: card, settlement target and context (durable inbox record + a line). False when
   *  the item is not an open escalation (nothing moved). */
  transfer(attentionKey: string, lead: { paneId: string; sessionId: string; name: string }, from: { name: string; why: string }): boolean
  /** Nobody can take the answer: the card says so. */
  unanswerable(attentionKey: string): void
  openTranscript(path: string, projectId: string | null | undefined): { tabId: string; paneId: string } | null
  /** The asker now runs under a new PTY id: open escalations raised under the old one follow it. */
  rebind(oldSessionId: string, newSessionId: string): void
  journal(line: string): void
}

/** "the agent — Agent" → "the agent"; any other title is kept whole. */
export function askerName(target: AskerTarget, record?: ClosedAgentRecord | null): string {
  const raw = target.name?.trim() || record?.title?.trim() || 'The agent'
  return raw.split(' — ')[0].trim() || raw
}

export async function openAsker(target: AskerTarget, host: AskerHost): Promise<AskerOpenResult> {
  const pane = host.findPane(target.paneId)
  let why = ''
  let record: ClosedAgentRecord | null = null
  const rebind = (sessionId?: string) => {
    if (target.sessionId && sessionId && sessionId !== target.sessionId) {
      try { host.rebind(target.sessionId, sessionId) } catch { /* the card still closes when clicked */ }
    }
  }
  if (pane && !pane.archived) {
    rebind(pane.sessionId)
    const name = askerName(target)
    return { ok: true, how: 'live', tabId: pane.tabId, paneId: target.paneId, actor: name, note: `${name} is open: answer it in its terminal.` }
  }
  if (pane) {
    const woke = host.unarchive(target.paneId)
    const name = askerName(target)
    if (woke.ok) {
      rebind(woke.sessionId)
      host.journal(`asker ${name} (${target.paneId.slice(0, 8)}) was asleep: woken to answer its Needs-you item`)
      return { ok: true, how: 'woken', tabId: pane.tabId, paneId: target.paneId, actor: name, note: `${name} was asleep. Its conversation is resuming: answer it there.` }
    }
    why = ` (waking it failed: ${woke.error ?? 'unknown error'})`
  } else {
    try { record = await host.closedRecord(target.paneId) } catch { record = null }
    const name = askerName(target, record)
    if (record?.conversationId) {
      let reopened: Awaited<ReturnType<AskerHost['reopen']>>
      try { reopened = await host.reopen(record) } catch (err) { reopened = { ok: false, error: err instanceof Error ? err.message : String(err) } }
      if (reopened.ok) {
        rebind(reopened.sessionId)
        host.journal(`asker ${name} (${target.paneId.slice(0, 8)}) was closed: its conversation resumed in pane ${reopened.paneId.slice(0, 8)} to answer its Needs-you item`)
        return { ok: true, how: 'reopened', tabId: reopened.tabId, paneId: reopened.paneId, actor: name, note: `${name} had finished and its pane was closed. Its conversation is resuming: answer it there.` }
      }
      why = ` (resuming its conversation failed: ${reopened.error})`
    } else why = record ? ' (it left no conversation to resume)' : ' (no record of its pane was kept)'
  }
  const name = askerName(target, record)
  const projectId = target.projectId ?? record?.projectId ?? null
  let transcript: { tabId: string; paneId: string } | null = null
  if (record?.transcriptPath) { try { transcript = host.openTranscript(record.transcriptPath, projectId) } catch { transcript = null } }
  let lead: ReturnType<AskerHost['projectLead']> = null
  try { lead = host.projectLead(projectId) } catch { lead = null }
  const seen = transcript ? ' Its transcript is open, read-only.' : ''
  if (lead) {
    let transferred = false
    if (target.attentionKey) { try { transferred = host.transfer(target.attentionKey, lead, { name, why: why.trim() }) } catch { transferred = false } }
    host.journal(`asker ${name} (${target.paneId.slice(0, 8)}) cannot be resumed${why}: ${transferred ? `its ask was transferred to ${lead.name}` : `${lead.name}'s pane opened, the ask was NOT transferred (not an open escalation)`}${transcript ? '; transcript opened' : ''}`)
    return { ok: true, how: 'lead', tabId: lead.tabId, paneId: lead.paneId, actor: lead.name, transferred, ...(transcript ? { transcript } : {}),
      note: transferred
        ? `${name} has finished and cannot be resumed${why}.${seen} This ask now belongs to ${lead.name}, who has its text: answer in their pane, then press Mark answered on the item (or ${lead.name} closes it once it has acted).`
        : `${name} has finished and cannot be resumed${why}.${seen} ${lead.name} leads its project and is open, but this item could not be handed over: tell them your answer, then clear the item yourself.` }
  }
  if (target.attentionKey) { try { host.unanswerable(target.attentionKey) } catch { /* the note below still says it */ } }
  if (transcript) {
    host.journal(`asker ${name} (${target.paneId.slice(0, 8)}) cannot be resumed${why} and its project has no lead: transcript opened`)
    return { ok: true, how: 'transcript', ...transcript, actor: null, note: `${name} has finished and cannot be resumed${why}.${seen} Nobody can take an answer: decide it yourself, then press Mark answered on the item.` }
  }
  host.journal(`asker ${name} (${target.paneId.slice(0, 8)}) cannot be opened${why}: no lead, no transcript`)
  return { ok: false, how: 'gone', actor: null, note: `${name}'s pane is gone and cannot be resumed${why}. Nobody can take an answer: decide it yourself, then press Mark answered on the item.` }
}
