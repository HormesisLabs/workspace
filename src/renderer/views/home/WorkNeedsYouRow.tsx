import { openDecisions } from '../../components/judge/JudgeHost'
import { useDomainStore } from '../../stores/domainStore'
import { useNotificationState } from '../../stores/notificationCenter'
import type { WorkRow } from '../home-work-model'
import { ageLabel, humanActions } from './human-actions'
import { NeedsYouItem } from './NeedsYouItem'
import { judgeItemData, needsYouMeta } from './needs-you-data'
import { enterSecret } from '../../lib/secret-ask'

/** A Work rail "Needs you" row in the shared Needs-you item shape (judge cards included). */
export function WorkNeedsYouRow({ row, now, selected, onSelect, onOpen }: {
  row: WorkRow; now: number; selected: boolean
  onSelect: (row: WorkRow) => void
  /** Open the row's agent pane (at the prompt). */
  onOpen: (row: WorkRow) => void
}) {
  const domains = useDomainStore(s => s.domains)
  const notifications = useNotificationState()
  const item = humanActions({ rows: [row], agents: [] })[0]
  if (!item) return null
  const projectKey = row.projectId ?? row.owner?.projectId ?? item.projectKey
  const meta = needsYouMeta({ projectKey, groupKey: item.groupKey, calm: item.calm, askSource: item.askSource }, key => domains.find(d => d.id === key)?.name)
  return <article className="home-work-row home-work-needs-you" data-work="needs-you" data-related={selected} data-work-row={row.id} tabIndex={0}
    aria-label={item.text} onClick={e => { if (!(e.target as Element).closest('button, textarea')) onSelect(row) }}
    onKeyDown={e => { if (e.key === 'Enter' && e.target === e.currentTarget) onSelect(row) }}>
    <NeedsYouItem item={item} age={ageLabel(row.at, now)} meta={meta}
      judge={judgeItemData(item, notifications.pending ?? [], input => window.workspace.judge.decide(input))}
      onPrimary={() => (row.secret ? enterSecret(row.secret) : onOpen(row))}
      onOpen={() => (row.secret ? enterSecret(row.secret) : row.judgeCardId ? openDecisions({ cardId: row.judgeCardId }) : onOpen(row))} />
  </article>
}
