import { useMemo } from 'react'
import { cleanInlineMarkdown } from '../../../../shared/markdownText'
import { prettyPath } from '../../../../shared/paths'

/**
 * Markdown list view of the project's PLAN.md. Renders headings, list
 * items (with checkboxes), paragraphs, and code-fence lines. List items
 * are draggable into the Kanban view via the existing
 * `application/x-hormesis-plan-item` payload.
 *
 * Checking a checkbox here writes `- [x]` back to PLAN.md via the
 * dedicated IPC; the file watcher then reconciles the task table.
 */

interface PlanLineItem {
  kind: 'heading' | 'list-item' | 'paragraph' | 'blank' | 'fence'
  text: string
  level?: number
  checked?: boolean
  date?: Date | null
  line: number
}

function extractDate(text: string): { date: Date | null; label: string } {
  const m = text.match(/@(\d{4})-(\d{2})-(\d{2})\b/)
  if (!m) return { date: null, label: text }
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  if (Number.isNaN(date.getTime())) return { date: null, label: text }
  return { date, label: text.replace(m[0], '').replace(/\s{2,}/g, ' ').trim() }
}

export function parsePlan(content: string): PlanLineItem[] {
  const out: PlanLineItem[] = []
  let inFence = false
  content.split('\n').forEach((raw, i) => {
    const lineNo = i + 1
    if (raw.startsWith('```')) {
      inFence = !inFence
      out.push({ kind: 'fence', text: raw, line: lineNo })
      return
    }
    if (inFence) {
      out.push({ kind: 'fence', text: raw, line: lineNo })
      return
    }
    if (raw.trim() === '') {
      out.push({ kind: 'blank', text: '', line: lineNo })
      return
    }
    const heading = raw.match(/^(#{1,6})\s+(.+)$/)
    if (heading) {
      out.push({
        kind: 'heading',
        level: heading[1].length,
        text: cleanInlineMarkdown(heading[2].trim()),
        line: lineNo,
      })
      return
    }
    const checkbox = raw.match(/^\s*[-*]\s+\[([ xX])\]\s+(.+)$/)
    if (checkbox) {
      const { date, label } = extractDate(checkbox[2].trim())
      out.push({
        kind: 'list-item',
        checked: checkbox[1].toLowerCase() === 'x',
        text: cleanInlineMarkdown(label),
        date,
        line: lineNo,
      })
      return
    }
    const listItem = raw.match(/^\s*[-*]\s+(.+)$/)
    if (listItem) {
      const { date, label } = extractDate(listItem[1].trim())
      out.push({
        kind: 'list-item',
        text: cleanInlineMarkdown(label),
        date,
        line: lineNo,
      })
      return
    }
    out.push({ kind: 'paragraph', text: raw.trim(), line: lineNo })
  })
  return out
}

interface Props {
  content: string
  sourceFile: string
  onToggleCheckbox: (line: number, nowChecked: boolean) => Promise<void>
}

export function ListView({ content, sourceFile, onToggleCheckbox }: Props) {
  const items = useMemo(() => parsePlan(content), [content])
  return (
    <div className="flex-1 overflow-y-auto px-3 py-3 space-y-1.5 text-sm leading-relaxed">
      {items.map((item, idx) => {
        if (item.kind === 'blank') return <div key={idx} className="h-2" />
        if (item.kind === 'heading') {
          const size =
            item.level === 1
              ? 'text-base font-semibold'
              : item.level === 2
                ? 'text-sm font-semibold'
                : 'text-xs font-semibold uppercase tracking-wider'
          return (
            <h3 key={idx} className={`${size} text-[rgb(var(--fg))] mt-3 mb-1`}>
              {item.text}
            </h3>
          )
        }
        if (item.kind === 'list-item') {
          return (
            <PlanItemRow
              key={idx}
              item={item}
              sourceFile={sourceFile}
              onToggleCheckbox={onToggleCheckbox}
            />
          )
        }
        if (item.kind === 'fence') {
          return (
            <pre key={idx} className="font-mono text-[10px] text-[rgb(var(--fg-faint))] whitespace-pre-wrap leading-snug">
              {item.text}
            </pre>
          )
        }
        return (
          <p key={idx} className="text-xs text-[rgb(var(--fg-muted))]">
            {item.text}
          </p>
        )
      })}
    </div>
  )
}

function PlanItemRow({
  item,
  sourceFile,
  onToggleCheckbox,
}: {
  item: PlanLineItem
  sourceFile: string
  onToggleCheckbox: (line: number, nowChecked: boolean) => Promise<void>
}) {
  const isChecklist = item.checked !== undefined

  return (
    <div
      draggable
      onDragStart={(e) => {
        const payload = {
          type: 'plan-item',
          text: item.text,
          sourceFile,
          line: item.line,
        }
        e.dataTransfer.effectAllowed = 'copy'
        e.dataTransfer.setData('application/x-hormesis-plan-item', JSON.stringify(payload))
        e.dataTransfer.setData('text/plain', item.text)
      }}
      className="group flex items-start gap-2 px-2 py-1 -mx-2 rounded cursor-grab active:cursor-grabbing hover:bg-[rgb(var(--bg-elev))] transition-colors"
      title={`Drag to a project or task panel · ${prettyPath(sourceFile)}:${item.line}`}
    >
      {isChecklist ? (
        <button
          onClick={() => onToggleCheckbox(item.line, !item.checked)}
          className={`flex-shrink-0 w-3 h-3 mt-1 rounded-sm border transition-colors cursor-pointer ${
            item.checked
              ? 'bg-[rgb(var(--ok))]/30 border-[rgb(var(--ok))]'
              : 'border-[rgb(var(--fg-faint))] hover:border-[rgb(var(--fg-muted))]'
          }`}
          title={item.checked ? 'Uncheck' : 'Mark done'}
          aria-pressed={item.checked}
        />
      ) : (
        <span className="flex-shrink-0 w-3 h-3 mt-1.5 flex items-center justify-center text-[rgb(var(--fg-faint))]" aria-hidden>
          ·
        </span>
      )}
      <span
        className={`flex-1 text-xs leading-snug ${
          item.checked
            ? 'text-[rgb(var(--fg-faint))] line-through'
            : 'text-[rgb(var(--fg-muted))] group-hover:text-[rgb(var(--fg))]'
        }`}
      >
        {item.text}
      </span>
      {item.date && (
        <span
          className="flex-shrink-0 text-[9px] font-mono text-[rgb(var(--fg-faint))] mt-1"
          title={item.date.toDateString()}
        >
          {item.date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
        </span>
      )}
    </div>
  )
}
