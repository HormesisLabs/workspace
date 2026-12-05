import { useEffect, useMemo, useState } from 'react'
import type { HomeAgent } from '../home-map-model'
import { readWorkCloses, WORK_CLOSES_KEY, type WorkRow } from '../home-work-model'
import { answersByPane, inboxAnswers, turnAnswered, type InboxAnswer } from './wait-closes'
import { useWorkReports } from '../HomeWorkRail'

export const INBOX_RELATIVE = 'tmp/orchestrator-inbox/INBOX.md'
const POLL_MS = 30_000

/** Answers workers gave outside the ledger, per live pane: the latest inbox `DELIVERED` / `VERDICT` / `ACK`
 *  line under a heading that names the agent (152 §5), plus the Work rail's recorded final-line closes for
 *  the rows in view. The map reads the inbox of every project that has one (`<projectPath>/tmp/orchestrator-inbox/INBOX.md`). */
export function useWaitAnswers(projectPaths: Array<string | null | undefined>, agents: HomeAgent[], rows: WorkRow[], now: number): Map<string, number> {
  const [inbox, setInbox] = useState<Map<string, number>>(new Map())
  // The recipients' last messages (the Work rail's poll): a turn that ended after the hand-off answers it.
  const reports = useWorkReports(rows, 15_000)
  const paths = useMemo(() => [...new Set(projectPaths.filter((p): p is string => !!p))], [projectPaths.join('|')])
  useEffect(() => {
    let disposed = false
    const read = async () => {
      const api = (window as unknown as { workspace?: { readTextFile?: (path: string) => Promise<{ ok: true; text: string } | { ok: false }> } }).workspace
      if (!api?.readTextFile) return
      const answers: InboxAnswer[] = []
      for (const root of paths) {
        try {
          const r = await api.readTextFile(`${root.replace(/\/$/, '')}/${INBOX_RELATIVE}`)
          if (r.ok) answers.push(...inboxAnswers(r.text, Date.now()))
        } catch { /* no inbox in this project */ }
      }
      if (!disposed) setInbox(answersByPane(answers, agents))
    }
    void read()
    const timer = window.setInterval(() => { void read() }, POLL_MS)
    return () => { disposed = true; window.clearInterval(timer) }
  }, [paths.join('|'), agents.map(a => `${a.paneId}:${a.displayName ?? a.title}`).join('|')])
  return useMemo(() => {
    const out = new Map(inbox)
    let closes: ReturnType<typeof readWorkCloses> = {}
    try { closes = readWorkCloses(localStorage.getItem(WORK_CLOSES_KEY), now) } catch { /* session only */ }
    for (const row of rows) {
      const pane = row.owner?.paneId
      if (!pane) continue
      const close = row.receiptId ? closes[row.receiptId] : undefined
      if (close) out.set(pane, Math.max(out.get(pane) ?? 0, close.at))
      const ended = row.source === 'delivery' && row.at !== undefined ? turnAnswered(reports[pane], row.at) : undefined
      if (ended !== undefined) out.set(pane, Math.max(out.get(pane) ?? 0, ended))
    }
    return out
  }, [inbox, reports, rows, now])
}
