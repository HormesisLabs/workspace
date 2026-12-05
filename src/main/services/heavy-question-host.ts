import { heavyQuestionKind } from './heavy-question'
import { heavySlots, heavyCaller, ticketView } from './heavy-slots'
import { ptyManager } from './pty-manager'
import { getLogger } from './logger'

export async function answerHeavyQuestion(text: string, sessionId: string, current: () => boolean, failed: () => void): Promise<boolean> {
  const kind = heavyQuestionKind(text)
  if (!kind || !current()) return false
  const broker = heavySlots()
  const who = heavyCaller(sessionId)
  if (!who.owner.paneId) return false
  // Repeated question: reuse this pane's existing ticket, never acquire twice.
  const state = broker.current()
  const existing = [...state.granted, ...state.queue].find(t => t.owner.paneId === who.owner.paneId)
  const ticket = existing ?? broker.take({ kind, owner: who.owner, command: null, founder: who.founder }).ticket
  const status = broker.status(ticket.id)
  if (!status) return false
  const view = ticketView(status)
  let returned = false
  const recover = () => {
    if (returned) return
    returned = true
    if (!existing) broker.give(ticket.id)
    failed()
  }
  try {
    const handle = ptyManager.queueInput(sessionId, `[HEAVY service] ${JSON.stringify(view)}. This is resource admission only; existing command permissions and project holds still apply. If queued, call workspace.heavy.wait({ticket:"${ticket.id}"}); release your ticket when finished.`, { source: 'Workspace HEAVY', stillWanted: current })
    void handle.delivery.then(result => { if (result.withdrawn && !existing) broker.give(ticket.id) }, recover)
    getLogger('heavy').info('heavy-question-routed', { sessionId, ticket: ticket.id, state: view.state })
    return true
  } catch { if (!existing) broker.give(ticket.id); return false }
}
