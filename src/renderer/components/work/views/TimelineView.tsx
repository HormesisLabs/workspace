import { useMemo } from 'react'
import { TimelineList, type TimelineItem, type TimelineGroup, type TimelineStatus } from '../../timeline/TimelineList'
import { parsePlan } from './ListView'

/**
 * Project-scoped timeline view. Re-uses the shared TimelineCanvas with
 * groups derived from `##` headings in PLAN.md. Items dragged out of the
 * canvas land in the Kanban view via the standard plan-item payload.
 */

interface Props {
  content: string
  sourceFile: string
  title: string
}

export function TimelineView({ content, sourceFile, title }: Props) {
  const { items, groups } = useMemo(() => {
    const parsed = parsePlan(content)
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    const timelineItems: TimelineItem[] = []
    const groupsList: TimelineGroup[] = []
    let currentGroup: TimelineGroup | null = null
    for (const it of parsed) {
      if (it.kind === 'heading' && it.level === 2) {
        currentGroup = { id: `group-line-${it.line}`, label: it.text, itemIds: [] }
        groupsList.push(currentGroup)
        continue
      }
      if (it.kind !== 'list-item') continue
      let status: TimelineStatus
      if (it.checked) status = 'done'
      else if (!it.date) status = 'future'
      else {
        const day = new Date(it.date)
        day.setHours(0, 0, 0, 0)
        if (day.getTime() < today.getTime()) status = 'past'
        else if (day.getTime() === today.getTime()) status = 'today'
        else status = 'future'
      }
      const id = `line-${it.line}`
      timelineItems.push({
        id,
        label: it.text,
        date: it.date ?? null,
        status,
        meta: { line: it.line },
        groupId: currentGroup?.id,
      })
      if (currentGroup) currentGroup.itemIds.push(id)
    }
    return { items: timelineItems, groups: groupsList }
  }, [content])

  return (
    <div className="flex-1 min-h-0">
      <TimelineList
        items={items}
        groups={groups}
        title={title}
        onItemDragStart={(item, e) => {
          const payload = {
            type: 'plan-item',
            text: item.label,
            sourceFile,
            line: (item.meta as { line: number } | undefined)?.line ?? 0,
          }
          e.dataTransfer.effectAllowed = 'copy'
          e.dataTransfer.setData('application/x-hormesis-plan-item', JSON.stringify(payload))
          e.dataTransfer.setData('text/plain', item.label)
        }}
      />
    </div>
  )
}
