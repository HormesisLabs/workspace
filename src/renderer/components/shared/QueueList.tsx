import { useState } from 'react'
import { queueLevelText } from '../../../shared/agent-visible-status'
import { ordinal } from '../../../shared/slot-priority'
import { ProviderMark } from './ProviderMark'
import { AgentStateIcon } from './AgentStateIcon'
import { DOT_SLOT } from '../../layouts/sidebarSlots'
import type { AgentPaneRow } from '../../stores/agentPaneStates'

/**
 * Q2 (358, the founder 4 Dec: "agents must be able to have priorities no?"): the queued tally lists the queue IN START
 * ORDER, every waiting pane (no cap: it scrolls), each with its place, its level, why and who set it ("2nd · urgent ·
 * deadline 14:00Z (the agent)"). "Start next" is the human raising a pane: it becomes a human's waiter, ahead of every
 * level (the same reveal as selecting its map card, `tabs.revealPane`). Nothing here sleeps, restarts or kills a pane.
 */
export function queueOrder(rows: readonly AgentPaneRow[]): AgentPaneRow[] {
  return [...rows].sort((a, b) => (a.budget?.position ?? Infinity) - (b.budget?.position ?? Infinity) || a.title.localeCompare(b.title))
}

/** r2 (review 6): a Start next click is `pending` while main answers, `taken` once main says the pane is now the
 *  human's request (or started), `failed` (with main's reason) when the reveal failed or changed nothing: the button is
 *  back, and the row says why. Once the queue row itself says "requested by you", that confirmed state rules. */
type Ask = { state: 'pending' } | { state: 'taken' } | { state: 'failed'; why: string }

export function QueueList({ rows, onOpen }: { rows: readonly AgentPaneRow[]; onOpen: (row: AgentPaneRow) => void }) {
  const [asks, setAsks] = useState<ReadonlyMap<string, Ask>>(new Map())
  const mark = (paneId: string, ask: Ask) => setAsks((m) => new Map(m).set(paneId, ask))
  const startNext = async (row: AgentPaneRow) => {
    mark(row.paneId, { state: 'pending' })
    try {
      const r = await window.workspace.tabs.revealPane(row.paneId)
      mark(row.paneId, r?.ok && r.action !== 'none' ? { state: 'taken' } : { state: 'failed', why: r?.error ?? 'it was not waiting any more' })
    } catch (err) {
      mark(row.paneId, { state: 'failed', why: err instanceof Error ? err.message : String(err) })
    }
  }
  return (
    <>
    <div className="queue-list-order">In start order: yours first, then urgent, normal, background. Every 10 min waited moves a pane up one level.</div>
    <ol className="queue-list" data-testid="queue-list">
      {queueOrder(rows).map((row) => {
        const b = row.budget
        const ask = asks.get(row.paneId)
        const mine = b?.priority === 'human' || ask?.state === 'taken'
        const pending = !mine && ask?.state === 'pending'
        const failed = !mine && ask?.state === 'failed' ? ask.why : null
        return (
          <li key={row.sessionId} className="queue-list-row" data-level={b?.priority === 'human' ? 'human' : b?.level ?? 'normal'}>
            <span className="queue-list-place" aria-label={b?.position ? `${ordinal(b.position)} in line` : 'place unknown'}>{b?.position ? ordinal(b.position) : '–'}</span>
            {/* 357: a row wears the glyph of the tally it was counted in (the queued one), so the list reads as its number. */}
            <span className={`${DOT_SLOT} sidebar-state-glyph`} data-state="waiting" role="img" aria-label="queued" title={`${row.title} — queued`}><AgentStateIcon state="queued" /></span>
            <button type="button" className="queue-list-open" onClick={() => onOpen(row)} title={`${row.projectName ?? 'No project'} · ${row.title}`}>
              <span className="queue-list-name"><span className="queue-list-project">{row.projectName ?? 'No project'}</span> · <ProviderMark provider={row.provider} className="pm-gap" />{row.title}</span>
              <span className="queue-list-why">{failed ? `Start next did not take: ${failed}` : b ? queueLevelText(b) : 'live-agent budget full'}</span>
            </button>
            <button type="button" className="queue-explain-btn queue-list-next" disabled={mine || pending} onClick={() => void startNext(row)}
              title={mine ? 'You asked for it: it starts at the next free slot' : failed ? `Did not take: ${failed}. Try again` : 'Start this one at the next free slot, ahead of every level'}>
              {mine ? 'Next' : pending ? '…' : 'Start next'}
            </button>
          </li>
        )
      })}
    </ol>
    </>
  )
}
