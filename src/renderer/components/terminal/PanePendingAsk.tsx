import { useEffect, useState } from 'react'
import { useNotificationState } from '../../stores/notificationCenter'
import { needsYouPrompts, workPromptsOf } from '../../views/home-work-model'
import { openDecisions } from '../judge/JudgeHost'
import './pane-pending-ask.css'

/** Empty terminals must still explain the same pending request the map shows. */
export function PanePendingAsk({ paneId, sessionId }: { paneId: string; sessionId: string }) {
  const notifications = useNotificationState()
  const asks = needsYouPrompts(workPromptsOf(notifications)).filter(p =>
    p.agentNotice?.paneId === paneId || p.source?.paneId === paneId || p.agentNotice?.sessionId === sessionId)
  const ask = asks.sort((a, b) => b.createdAt - a.createdAt)[0]
  const detail = ask?.presentation?.request || ask?.detail
  const [last, setLast] = useState<{ id: string; sessionId: string; text: string } | null>(null)
  useEffect(() => {
    let cancelled = false
    if (ask && !detail && !ask.judge) {
      void window.workspace.agentLastMessage?.(sessionId).then(r => {
        if (!cancelled && r.found && r.text) setLast({ id: ask.id, sessionId, text: r.text })
      }).catch(() => {})
    }
    return () => { cancelled = true }
  }, [sessionId, ask?.id, detail, ask?.judge?.cardId])
  if (!ask) return null
  return <section className="pane-pending-ask" aria-label="Needs your answer">
    <strong>Needs your answer</strong>
    <div>{detail || (last?.id === ask.id && last.sessionId === sessionId ? last.text : ask.title)}</div>
    {ask.judge && <button type="button" onClick={() => openDecisions({ cardId: ask.judge!.cardId })}>Open decision</button>}
  </section>
}
