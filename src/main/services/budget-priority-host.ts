import { ptyManager } from './pty-manager'
import { tabStore } from './tab-store'
import { interactions } from './agent-interactions'
import { founderAsks } from './toast'

type Target = { paneId?: string; sessionId: string }

/** 624: who an open review or a founder ask names, resolved once per refresh. `sessions`: the ids a waiter matches as is;
 *  `panes`: the pane ids they name (`paneId`, or the pane `findPaneByAnyId(sessionId)` finds). */
interface Named { sessions: Set<string>; panes: Set<string> }

function named(targets: readonly Target[], resolved: ReadonlyMap<string, { id: string }>): Named {
  const out: Named = { sessions: new Set(), panes: new Set() }
  for (const t of targets) {
    out.sessions.add(t.sessionId)
    if (t.paneId !== undefined) out.panes.add(t.paneId)
    const pane = typeof t.sessionId === 'string' ? resolved.get(t.sessionId.trim()) : undefined
    if (pane) out.panes.add(pane.id)
  }
  return out
}

/**
 * Live role/ask evidence; review assignments are refreshed before each retry (no transcript reads).
 *
 * 624 (release332, "almost untypable" while agents message each other): the ordering of the live-slot queue
 * (`orderedBudgetWaiters`, pty-manager) refreshes once, then asks the priority of EVERY waiter, and it runs on every
 * inbox read of a queued pane (Home's 2 s poll, the inbox pump and sweep, keep-awake, Pulse, Health). Each priority
 * used to test every open review target and founder ask with `tabStore.findPaneByAnyId`, a full scan of the tabs: 461
 * targets × 3,011 tabs per waiter for the founder, so main was blocked 50–60 s a minute with seven waiters, and every
 * keystroke waited behind it. Now a refresh resolves all targets in one pass and a priority is set lookups. The same
 * answers: pty-manager asks a priority only after a refresh in the same synchronous step (orderedBudgetWaiters,
 * budgetHold), so the tabs and the asks are the ones a per-call scan would have read.
 */
export function installBudgetPriorities(): void {
  let reviews: Target[] = []
  let reviewNamed: Named = { sessions: new Set(), panes: new Set() }
  let askNamed: Named = { sessions: new Set(), panes: new Set() }
  const resolve = () => {
    const asks: Target[] = founderAsks()
    const resolved = tabStore.resolvePanesByAnyId([...reviews, ...asks].map(t => t.sessionId))
    reviewNamed = named(reviews, resolved)
    askNamed = named(asks, resolved)
  }
  const belongs = (n: Named, sessionId: string, paneId: string | undefined) => n.sessions.has(sessionId) || (paneId !== undefined && n.panes.has(paneId))
  ptyManager.setBudgetPrioritySource(sessionId => {
    const pane = tabStore.findPaneBySessionId(sessionId)?.leaf
    if (/\breviewer\b/i.test(pane?.agentIdentity?.role ?? '') || belongs(reviewNamed, sessionId, pane?.id)) return 'reviewer'
    if (belongs(askNamed, sessionId, pane?.id)) return 'founder-ask'
    return 'fifo'
  }, async () => {
    try { reviews = await interactions().openReviewTargets() } catch { reviews = [] }
    resolve()
  }, () => {
    // Missing assignment metadata must not stop admission or keep stale priority after a store failure.
    try { reviews = interactions().openReviewTargetsSync() } catch { reviews = [] }
    resolve()
  })
}
