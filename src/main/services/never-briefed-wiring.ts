/**
 * C1 (357): the one wired NeverBriefedHost (`never-briefed-host.ts`). Every port has its real implementation here, so the
 * host and the pure rule stay testable without Electron. Run by the liveness sweep (`agent-liveness-wiring.ts`) after
 * each pass, with that pass's verdicts.
 */
import { interactions } from './agent-interactions'
import { getLogger } from './logger'
import { HOOK_REASON } from './draft-inbox'
import { spawnerReach } from './never-briefed'
import { LineNotRecorded, NeverBriefedHost, NEVER_BRIEFED_FROM, NEVER_BRIEFED_SOURCE, tellThroughInbox, type NeverBriefedVerdict } from './never-briefed-host'
import { ptyManager } from './pty-manager'
import { tabStore } from './tab-store'
import { escalationHold, founderAsks, pushToast, resolveIncidentNotice } from './toast'
import { toastListenerReady } from './toast-listener'

/** The Needs-you row's incident: one per pane per run (`tries` > 0: sent again as a new item, see `raiseRow`). */
export const neverBriefedIncident = (paneId: string, run: number, tries = 0): string => `never-briefed:${paneId}:${run}${tries ? `:${tries}` : ''}`

/** The incident each pane's row went up under, or was last tried with, by pane id. */
const incidents = new Map<string, { run: number; incidentId: string; tries: number }>()

/** A ledger record that may have reached the pane: delivered, still pending, or of unknown outcome. */
const MAY_HAVE_LANDED = ['delivered', 'pending', 'uncertain'] as const

/** r3 (review r2 item 2): the sender key of the line about one pane. The ledger's `source_key` is the sender's pane id
 *  or else its session id; no agent has this one, so `{ target: <spawner pane>, source: <this> }` finds exactly
 *  Workspace's line about exactly this pane, in SQL, before any limit. */
export const neverBriefedLineSender = (paneId: string): string => `${NEVER_BRIEFED_SOURCE}:${paneId}`

let host: NeverBriefedHost | undefined

export function neverBriefedHost(verdictOf: (sessionId: string) => NeverBriefedVerdict | undefined): NeverBriefedHost {
  return (host ??= new NeverBriefedHost({
    panes: () => tabStore.listActiveAgentPanes(),
    leaf: (paneId) => tabStore.findPaneById(paneId)?.leaf ?? null,
    verdict: verdictOf,
    ptyFacts: (sessionId, now) => ptyManager.neverBriefedFacts(sessionId, now),
    addressed: async (paneId, sessionIds) => {
      // Records are keyed by the target's pane id, or its PTY id when the sender knew no pane (`endpointKey`). r2 (review
      // r1): asked per status, so the whole history is searched (the store filters before its limit); the newest 50 rows
      // could all be failures that hide an earlier delivered brief.
      for (const key of [paneId, ...sessionIds]) {
        for (const status of MAY_HAVE_LANDED) {
          if ((await interactions().list({ target: key, status, limit: 1 })).length) return true
        }
      }
      return false
    },
    release: (sessionId, run, now) => ptyManager.releaseUnbriefed(sessionId, run, now),
    revoke: (sessionId, why) => { ptyManager.revokeUnbriefed(sessionId, why) },
    unbriefedSince: (sessionId, now) => ptyManager.unbriefedSince(sessionId, now),
    spawner: (paneId) => {
      const found = tabStore.findPaneById(paneId)
      if (!found) return null
      const { leaf, tabId } = found
      const row = tabStore.listActiveAgentPanes().find((p) => p.paneId === paneId)
      const reach = spawnerReach({
        live: !!row,
        archived: !!leaf.archived,
        capacityStop: row ? ptyManager.capacityStopOf(row.sessionId)?.kind ?? null : null,
        exited: !!row && verdictOf(row.sessionId)?.liveness === 'exited',
        unbriefed: !!row && ptyManager.unbriefedSince(row.sessionId) !== null,
      })
      // An archived pane is woken by its last PTY id (`archivedWaker`); an asleep one by its own (`wakeSuspended`).
      const name = row?.displayName ?? leaf.userTitle ?? leaf.agentIdentity?.name ?? tabStore.getTabDisplayName(tabId) ?? `pane ${paneId.slice(0, 8)}`
      // r2 (Fable §3.1): what the follow-up reads once it was told. Its wake waits for a slot; its resume never armed the
      // hook a waiting line needs.
      const slotQueued = !!row && ptyManager.budgetHold(row.sessionId) !== null
      const resumeFailed = !!row && ptyManager.getInboxItems(row.sessionId).some((i) => i.reason === HOOK_REASON.resumeNoHook)
      return { sessionId: row?.sessionId ?? leaf.sessionId, paneId, name, reach, slotQueued, resumeFailed }
    },
    // r2 (founder, card 802123df): an asleep or archived spawner is woken by this line (queueInput's own wake). r2 (Fable
    // §3.2): recorded in the ledger as Workspace's line to the spawner, settled when the inbox settles it, so a restart
    // finds it (`priorLine`). Not tied to the inbox item: a line a quit drops stays pending, and its follow-up says so.
    // r3 (review r2 item 2): recorded FIRST; no record, nothing sent and nobody woken (`LineNotRecorded`).
    tellSpawner: async (spawner, line, on) => {
      let id: string
      try {
        const found = tabStore.findPaneById(spawner.paneId)
        id = (await interactions().begin({
          source: { sessionId: neverBriefedLineSender(line.paneId), title: NEVER_BRIEFED_FROM },
          target: { sessionId: spawner.sessionId, paneId: spawner.paneId, ...(found ? { tabId: found.tabId } : {}), title: spawner.name },
          kind: 'message', text: line.text,
        })).id
      } catch (err) {
        throw new LineNotRecorded(err)
      }
      const finish = (status: 'delivered' | 'failed', why?: string) => { void Promise.resolve().then(() => interactions().finish(id, status, why)).catch(() => {}) }
      try {
        await tellThroughInbox((sid, t, meta) => ptyManager.queueInput(sid, t, meta), spawner.sessionId, line.text, {
          delivered: (at) => { finish('delivered'); on.delivered(at) },
          undelivered: () => { finish('failed', 'not delivered'); on.undelivered() },
        })
      } catch (err) {
        finish('failed', String(err))
        throw err
      }
    },
    priorLine: async (spawnerPaneId, paneId) => {
      try {
        // r3 (review r2 item 2): exactly Workspace's line about exactly this pane (its own sender key), per status, so
        // no later message, however many, can hide it.
        for (const status of [...MAY_HAVE_LANDED, 'failed', 'withdrawn'] as const) {
          const [line] = await interactions().list({ target: spawnerPaneId, source: neverBriefedLineSender(paneId), status, limit: 1 })
          if (!line) continue
          if (status === 'failed' || status === 'withdrawn') return { at: line.at, failed: true }
          return { at: line.at, ...(status === 'delivered' ? { deliveredAt: line.updatedAt } : {}) }
        }
        return false
      } catch {
        return null
      }
    },
    failedAttempt: async (paneId, sessionIds) => {
      let newest: { at: number; error?: string } | null = null
      for (const key of [paneId, ...sessionIds]) {
        const [row] = await interactions().list({ target: key, status: 'failed', limit: 1 })
        if (row && (!newest || row.at > newest.at)) newest = { at: row.at, ...(row.error ? { error: row.error } : {}) }
      }
      return newest
    },
    raiseRow: (pane, row) => {
      // No window listening: pushToast would drop it. Tried again at the next sweep.
      if (!toastListenerReady()) return false
      const found = tabStore.findPaneById(pane.paneId)
      if (!found) return false
      const domainId = tabStore.getTabDomainId?.(found.tabId) ?? undefined
      const was = incidents.get(pane.paneId)
      const tries = was?.run === pane.run ? was.tries : 0
      const incidentId = neverBriefedIncident(pane.paneId, pane.run, tries)
      incidents.set(pane.paneId, { run: pane.run, incidentId, tries })
      // Only an ask THIS push created counts (689 r4): an update of an item the windows may never have had shows nothing.
      const had = new Set(founderAsks().filter((a) => a.payload.agentNotice?.incidentId === incidentId).map((a) => a.payload.id))
      const key = pushToast({
        severity: 'warn',
        // The card names the agent itself (its presentation), as 689's does.
        title: row.title,
        detail: row.detail,
        ttlMs: 0,
        source: { tabId: found.tabId, paneId: pane.paneId, ...(domainId ? { domainId } : {}) },
        agentNotice: { kind: 'failure', sessionId: pane.sessionId, paneId: pane.paneId, incidentId, sourceEvent: NEVER_BRIEFED_SOURCE,
          // Re-brief or close is the human's decision: declared, so it is a Needs-you ask and not a quiet status update.
          needsYou: { ask: 'escalation', need: 'decision' },
          humanRequest: { basis: 'explicit-escalation', reason: `${pane.name} ${row.title}. ${row.detail}` } },
      })
      if (key !== undefined && founderAsks().some((a) => a.key === key && !had.has(a.payload.id))) return true
      // His attention policy placed it (boards, digest, mute): that is where he asked for it.
      if (escalationHold(incidentId)) return true
      // Muted or below his minimum severity: the same item is tried at the next sweep. Reached the windows only as an
      // update: take it down and send a NEW item next sweep.
      if (key !== undefined) {
        try { resolveIncidentNotice(pane.paneId, incidentId) } catch { /* nothing up to take down */ }
        incidents.set(pane.paneId, { run: pane.run, incidentId, tries: tries + 1 })
      }
      return false
    },
    resolveRow: (paneId, run) => {
      const was = incidents.get(paneId)
      // r3 (review r2 item 1): the same run may be proven again; its row then goes up as a NEW incident, never as an
      // update of the one taken down (689: only an ask this push created counts). A closed pane's entry goes.
      if (was?.run === run && tabStore.findPaneById(paneId)) incidents.set(paneId, { run, incidentId: was.incidentId, tries: was.tries + 1 })
      else incidents.delete(paneId)
      resolveIncidentNotice(paneId, was?.run === run ? was.incidentId : neverBriefedIncident(paneId, run))
    },
  }))
}

/** One pass, after a liveness sweep. Never throws: a failed pass changes nothing and the next sweep tries again. */
export async function neverBriefedPass(verdictOf: (sessionId: string) => NeverBriefedVerdict | undefined, sweptAt?: number): Promise<void> {
  try {
    await neverBriefedHost(verdictOf).pass(sweptAt)
  } catch (err) {
    getLogger('never-briefed').warn(`[never-briefed] pass failed: ${err}`)
  }
}
