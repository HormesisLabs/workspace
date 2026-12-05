import type { Express, Request, RequestHandler } from 'express'
import { answerQuestion, handToHuman, openQuestion, questionsForOwner } from './question-coordinator'
import { closeTransferredEscalation, recoveredEscalation } from './toast'
import { closeHeld, findHeld, heldFor, reRaiseHeld } from './archived-asks'
import { liveArchivedAsksHost } from './archived-asks-host'

/**
 * HTTP behind `workspace.questions.*`: how an OWNER acts on a question its
 * worker asked.
 *
 * The whole point of the lane is that the owner is an agent, so these are the
 * owner's three verbs and nothing else:
 *   GET  /api/questions              the caller's open questions (its own, always — the caller pane decides scope)
 *   POST /api/questions/:id/answer   { answer }  → typed into the ASKING pane; the founder never sees it
 *   POST /api/questions/:id/to-human { reason }  → the only path from an owned question to the founder
 *
 * 389: the same three verbs act on an ask handed to the caller because its agent was archived or closed (`transferred`
 * in the list): answer closes it, to-human re-raises it as the caller's own ask.
 *
 * A caller may only act on a question it OWNS. Not a permission check for its
 * own sake: a question answered by the wrong agent is typed into a pane that is
 * waiting for someone else's judgement, and the asking agent has no way to know.
 */
export interface QuestionApiHost {
  callerPaneId(req: Request): string | null
}

export function installQuestionApi(app: Express, auth: RequestHandler, h: QuestionApiHost): void {
  type Owned = { ok: false; error: string; status: 403 | 404 } | { ok: true; episode: NonNullable<ReturnType<typeof openQuestion>> }
  const owned = (req: Request, id: string): Owned => {
    const caller = h.callerPaneId(req)
    const episode = openQuestion(id)
    if (!episode) return { ok: false, error: 'unknown or already-closed question', status: 404 }
    // A human calling from outside a pane has no caller pane; the workspace UI
    // acts as the founder and is allowed either verb.
    if (caller && episode.owner.paneId !== caller) return { ok: false, error: 'that question belongs to another agent', status: 403 }
    return { ok: true, episode }
  }

  app.get('/api/questions', auth, (req, res) => {
    const caller = h.callerPaneId(req as Request)
    if (!caller) return void res.json({ questions: [], transferred: [] })
    res.json({ questions: questionsForOwner(caller), transferred: heldFor(caller) })
  })

  app.post('/api/questions/:id/answer', auth, async (req, res) => {
    const id = String(req.params.id)
    // 375 r5: an ask transferred to this lead (its asker could not be resumed) is closed by the lead here, after it
    // has acted on the founder's answer. Nothing is typed anywhere (the asker is gone); `answer` is what the lead did,
    // kept in the journal. Only the lead that holds it may close it.
    if (findHeld(id)) {
      const r = await closeHeld(id, h.callerPaneId(req as Request), (req.body ?? {}).answer, liveArchivedAsksHost)
      if (!r.ok) return void res.status(r.status).json({ error: r.error })
      return void res.json({ ok: true, closed: 'transferred-ask', id: r.id })
    }
    const transferred = recoveredEscalation(id)
    if (transferred?.holder) {
      const caller = h.callerPaneId(req as Request)
      if (caller !== transferred.holder.paneId) return void res.status(403).json({ error: `that ask was handed to ${transferred.holder.name}; only they (or the founder, with Mark answered) can close it` })
      const did = (req.body ?? {}).answer
      if (typeof did !== 'string' || !did.trim()) return void res.status(400).json({ error: 'answer (non-empty string) required: say what you did with the founder\'s answer' })
      closeTransferredEscalation(transferred.key, { who: 'lead', name: transferred.holder.name, note: did })
      return void res.json({ ok: true, closed: 'transferred-ask', id: transferred.ref })
    }
    const check = owned(req as Request, id)
    if (!check.ok) return void res.status(check.status).json({ error: check.error })
    const answer = (req.body ?? {}).answer
    if (typeof answer !== 'string' || !answer.trim()) return void res.status(400).json({ error: 'answer (non-empty string) required' })
    const by = check.episode.owner.name
    const result = await answerQuestion(id, answer.slice(0, 4000), by)
    if (!result.ok) return void res.status(400).json({ error: result.error })
    res.json(result)
  })

  app.post('/api/questions/:id/to-human', auth, async (req, res) => {
    const id = String(req.params.id)
    if (findHeld(id)) {
      const r = await reRaiseHeld(id, h.callerPaneId(req as Request), (req.body ?? {}).reason, liveArchivedAsksHost)
      if (!r.ok) return void res.status(r.status).json({ error: r.error })
      return void res.json({ ok: true, reRaised: 'transferred-ask', id: r.id })
    }
    const check = owned(req as Request, id)
    if (!check.ok) return void res.status(check.status).json({ error: check.error })
    const reason = (req.body ?? {}).reason
    // Required, and it travels on the founder's card: "the owner could not
    // decide" is information, "a question appeared" is not.
    if (typeof reason !== 'string' || !reason.trim()) return void res.status(400).json({ error: 'reason (non-empty string) required: say why this one is the founder\'s' })
    const result = await handToHuman(id, reason, check.episode.owner.name)
    if (!result.ok) return void res.status(400).json({ error: result.error })
    res.json(result)
  })
}
