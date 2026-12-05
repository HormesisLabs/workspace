/** 213 B: the live ports for `DelegationCloseHost` — the ledger and the tab tree. */
import { leaves } from '../../shared/splitTree'
import { interactions } from './agent-interactions'
import { DelegationCloseHost, delegationCloses, setDelegationCloseHost } from './delegation-close-host'
import { tabStore } from './tab-store'

/** Every leaf the tab tree holds, as the pane sweep reads it. 711: a failed start asleep for a slot is not archived (the
 *  brief it never got is held for its wake, so its sender's task stays open); the Archived tier or a close still ends it. */
export function delegationPanes(): Map<string, { archived: boolean }> {
  const out = new Map<string, { archived: boolean }>()
  for (const tab of tabStore.list()) for (const leaf of leaves(tab.tree)) out.set(leaf.id, { archived: !!leaf.archived && (!leaf.archived.failedStart || leaf.archived.archivedTierAt !== undefined) })
  return out
}

export function startDelegationCloses(): void {
  if (delegationCloses()) return
  const host = new DelegationCloseHost({
    list: () => interactions().list(),
    close: (d) => interactions().close(d),
    note: (n) => interactions().noteReported(n),
    panes: delegationPanes,
    // r3: the leaf holding the session now. A toast or Stop hook knows only its current PTY session; its pane id
    // is what matches a hand-off recorded before a restart.
    paneOf: (sessionId) => tabStore.findLeafBySession(sessionId)?.paneId,
    log: (m) => console.warn(m),
    // 429: the sender of a hand-off its worker just finished gets one line, on the lanes lead bus (one coalesced,
    // draft-safe message per lead; nothing for a lead that is archived or gone; no toast, no Needs-you row). Only the
    // receipt ids go over: the lanes service reads the closed receipts from the ledger and builds the lines itself.
    finished: (closed) => {
      void import('./lanes/host').then(({ lanes }) => lanes().finishedTurns(
        closed.map((c) => c.receipt.id),
        (worker) => { const pane = worker.paneId ? tabStore.findPaneById(worker.paneId) : undefined; return pane?.leaf.userTitle ?? pane?.leaf.agentIdentity?.name ?? undefined },
      )).catch((e) => console.warn(`[delegation-close] finished: ${e}`))
    },
  })
  setDelegationCloseHost(host)
  host.start()
  void host.sweep()
}

export function stopDelegationCloses(): void {
  delegationCloses()?.stop()
  setDelegationCloseHost(undefined)
}
