import { judgeFileUrl } from '../../components/judge/judge-model'
import { isApproveLabel, ONE_TIME_ALLOW_LABEL } from '../../../shared/judge'
import { askSourceWords, calmLead, type HumanAction } from './human-actions'
import type { JudgeItemData } from './NeedsYouItem'

/** The notification's judge summary (notificationCenter `judge`). */
export interface JudgeNotice { cardId: string; thumbnail?: string; choices: string[] }

/** "BirdBite · Backend": project name, then the group (glossary: no group → Other agents). 671: then where the ask came from,
 *  and for a calm one why it came without an alert ("… · Read from its last message, no alert: it said it was done"). */
export function needsYouMeta(item: Pick<HumanAction, 'projectKey' | 'groupKey' | 'calm' | 'askSource'>, projectName: (key: string) => string | undefined): string {
  const group = item.groupKey?.slice(item.groupKey.indexOf('::') + 2)
  return [calmLead(item), projectName(item.projectKey) ?? (item.projectKey === 'Unassigned' ? 'No project' : undefined), group === 'Ungrouped' ? 'Other agents' : group, askSourceWords(item)].filter(Boolean).join(' · ')
}

/** Judge data for a decision item, answered through the same path as the judge viewer. */
export function judgeItemData(item: Pick<HumanAction, 'judgeCardId' | 'gone'>, notices: Array<{ judge?: JudgeNotice }>,
  decide: (input: { id: string; choice: 'approve' | 'reject' | 'answer'; comment?: string }) => Promise<{ ok: true } | { ok: false; error: string }>): JudgeItemData | undefined {
  // 713: an orphaned card has nothing to decide: the row shows its link and Dismiss.
  if (!item.judgeCardId || item.gone?.row.orphaned) return undefined
  const judge = notices.find(n => n.judge?.cardId === item.judgeCardId)?.judge
  const choices = judge?.choices ?? []
  return {
    thumbnails: judge?.thumbnail ? [judgeFileUrl(judge.thumbnail)] : [],
    canApprove: !judge || choices.some(c => /approve/i.test(c) || isApproveLabel(c)),
    // 441: a permission card's Approve allows that call once, and says so here as on the card.
    ...(choices.includes(ONE_TIME_ALLOW_LABEL) ? { approveLabel: ONE_TIME_ALLOW_LABEL } : {}),
    canReject: !judge || choices.some(c => /reject/i.test(c)),
    decide: (choice, comment) => decide({ id: item.judgeCardId!, choice, comment }),
  }
}
