import { useEffect, useState, useCallback, useMemo } from 'react'
import type { Domain } from '../../../shared/types'
import { TimelineCanvas, type TimelineItem, type TimelineGroup, type TimelineStatus } from '../timeline/TimelineCanvas'
import { cleanInlineMarkdown } from '../../../shared/markdownText'
import { kbd } from '../../lib/platform'
import { prettyPath } from '../../../shared/paths'

interface Props {
  domain: Domain
  onClose: () => void
}

/**
 * Per-project plan viewer. Reads `<projectPath>/PLAN.md` and renders a
 * minimal markdown view. List items are draggable so users can pull them
 * into the Tasks panel or onto a sidebar project to materialize as tasks.
 *
 * The file path stays the source of truth — we don't index plan items into
 * SQLite. Tasks created from a plan item carry a back-reference (file + line)
 * in their description so the link is visible to the user, but the markdown
 * itself isn't mutated automatically — that would surprise people.
 *
 * Markdown rendering is intentionally minimal (headings, list items,
 * paragraphs, checkboxes) — heavy libraries like remark/marked are overkill
 * here and would bloat the bundle. The supported subset covers our actual
 * plan-doc usage.
 */
export function PlanPanel({ domain, onClose }: Props) {
  const planPath = domain.projectPath ? `${domain.projectPath}/PLAN.md` : null

  const [content, setContent] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [exists, setExists] = useState(false)
  const [creating, setCreating] = useState(false)
  const [view, setView] = useState<'list' | 'timeline'>('list')

  // Load (or report missing) on mount + when project changes
  useEffect(() => {
    let cancelled = false
    if (!planPath) {
      setLoaded(true)
      setExists(false)
      return
    }
    setLoaded(false)
    Promise.all([window.workspace.plan.exists(planPath), window.workspace.plan.load(planPath)])
      .then(([does, text]) => {
        if (cancelled) return
        setExists(does)
        setContent(text)
        setLoaded(true)
      })
      .catch(() => {
        if (cancelled) return
        setLoaded(true)
      })
    return () => {
      cancelled = true
    }
  }, [planPath])

  const createStarterPlan = useCallback(async () => {
    if (!planPath || creating) return
    setCreating(true)
    const starter = `# ${domain.name} — Plan

> Drag list items from here into the Tasks panel to turn them into work.
> Edit this file directly to keep the master plan up to date.

## Now
- [ ] First task — describe what's actually next

## Soon
- [ ] Something in the queue

## Later
- [ ] Bigger ideas, less urgent
`
    const ok = await window.workspace.plan.save(planPath, starter)
    if (ok) {
      setContent(starter)
      setExists(true)
    }
    setCreating(false)
  }, [planPath, creating, domain.name])

  // Parsed once per content change — shared by both list and timeline modes.
  const parsed = useMemo(() => (content ? parsePlan(content) : []), [content])
  const { items: timelineItems, groups: timelineGroups } = useMemo(
    () => planItemsToTimeline(parsed),
    [parsed],
  )
  const planExists = exists && !!content

  return (
    <div className="flex flex-col h-full bg-[rgb(var(--bg-panel))] border-l border-[rgb(var(--border))]">
      <header className="draggable-region select-none h-9 flex items-center justify-between px-3 border-b border-[rgb(var(--border))] flex-shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[10px] font-semibold text-[rgb(var(--fg-faint))] uppercase tracking-[0.2em]">
            Plan
          </span>
          <span className="text-[10px] text-[rgb(var(--fg-faint))] truncate">{domain.name}</span>
        </div>
        <div className="flex items-center gap-1">
          {planExists && (
            <div className="flex items-center gap-0.5 mr-1 p-0.5 rounded bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border))]">
              <button
                onClick={() => setView('list')}
                className={`px-1.5 h-4 text-[9px] uppercase tracking-wider rounded transition-colors ${
                  view === 'list'
                    ? 'bg-[rgb(var(--bg-panel))] text-[rgb(var(--fg))]'
                    : 'text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg-muted))]'
                }`}
                title="List view"
              >
                List
              </button>
              <button
                onClick={() => setView('timeline')}
                className={`px-1.5 h-4 text-[9px] uppercase tracking-wider rounded transition-colors ${
                  view === 'timeline'
                    ? 'bg-[rgb(var(--bg-panel))] text-[rgb(var(--fg))]'
                    : 'text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg-muted))]'
                }`}
                title="Timeline view — dated items on a horizontal axis. Use @YYYY-MM-DD in plan items."
              >
                Timeline
              </button>
            </div>
          )}
          <button
            onClick={onClose}
            className="w-5 h-5 flex items-center justify-center rounded text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors"
            title={`Close plan (${kbd('⌘⇧P')})`}
          >
            <svg width="10" height="10" viewBox="0 0 8 8" fill="none">
              <path d="M1 1L7 7M7 1L1 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </header>

      {!loaded ? (
        <div className="flex-1 flex items-center justify-center text-xs text-[rgb(var(--fg-faint))]">
          Loading plan…
        </div>
      ) : !planPath ? (
        <div className="flex-1 flex items-center justify-center text-xs text-[rgb(var(--fg-faint))] px-3 text-center">
          This project has no folder on disk yet — plans live alongside the project.
        </div>
      ) : !planExists ? (
        <div className="flex-1 flex flex-col items-center justify-center text-xs text-[rgb(var(--fg-faint))] gap-3 px-3 text-center">
          <p className="leading-relaxed">
            No <code className="font-mono">PLAN.md</code> in this project yet.
          </p>
          <p className="font-mono text-[10px] text-[rgb(var(--fg-faint))] truncate w-full">
            {prettyPath(planPath)}
          </p>
          <button
            onClick={createStarterPlan}
            disabled={creating}
            className="text-xs px-3 py-1.5 rounded border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 transition-colors disabled:opacity-50"
          >
            {creating ? 'Creating…' : 'Create PLAN.md'}
          </button>
        </div>
      ) : view === 'timeline' ? (
        <div className="flex-1 min-h-0">
          <TimelineCanvas
            items={timelineItems}
            groups={timelineGroups}
            title={`${domain.name} timeline`}
            onItemDragStart={(item, e) => {
              // Same payload as PlanItemRow so Tasks panel drop handler works.
              const payload = {
                type: 'plan-item',
                text: item.label,
                sourceFile: planPath,
                line: (item.meta as { line: number } | undefined)?.line ?? 0,
              }
              e.dataTransfer.effectAllowed = 'copy'
              e.dataTransfer.setData('application/x-hormesis-plan-item', JSON.stringify(payload))
              e.dataTransfer.setData('text/plain', item.label)
            }}
          />
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto px-3 py-3">
          <MarkdownPlan items={parsed} sourceFile={planPath} />
        </div>
      )}
    </div>
  )
}

// ── Markdown rendering ────────────────────────────────────────────────────

interface PlanLineItem {
  kind: 'heading' | 'list-item' | 'paragraph' | 'blank' | 'fence'
  text: string
  level?: number      // for headings (1-6)
  checked?: boolean   // for `- [ ]` / `- [x]`
  line: number        // 1-based line number in the source file
  /** Parsed from `@YYYY-MM-DD` annotation if present in the line. */
  date?: Date | null
}

/** Date annotation convention: `@YYYY-MM-DD` anywhere in the item text.
 *  Returns the parsed date and a "label" with the annotation stripped, so
 *  the rendered list/timeline doesn't double-print the date. */
function extractDate(text: string): { date: Date | null; label: string } {
  const m = text.match(/@(\d{4})-(\d{2})-(\d{2})\b/)
  if (!m) return { date: null, label: text }
  const [whole, y, mo, d] = m
  const date = new Date(Number(y), Number(mo) - 1, Number(d))
  if (Number.isNaN(date.getTime())) return { date: null, label: text }
  const label = text.replace(whole, '').replace(/\s{2,}/g, ' ').trim()
  return { date, label }
}

function parsePlan(content: string): PlanLineItem[] {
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
      out.push({ kind: 'heading', level: heading[1].length, text: cleanInlineMarkdown(heading[2].trim()), line: lineNo })
      return
    }
    const checkbox = raw.match(/^\s*[-*]\s+\[([ xX])\]\s+(.+)$/)
    if (checkbox) {
      const { date, label } = extractDate(checkbox[2].trim())
      out.push({ kind: 'list-item', checked: checkbox[1].toLowerCase() === 'x', text: cleanInlineMarkdown(label), date, line: lineNo })
      return
    }
    const listItem = raw.match(/^\s*[-*]\s+(.+)$/)
    if (listItem) {
      const { date, label } = extractDate(listItem[1].trim())
      out.push({ kind: 'list-item', text: cleanInlineMarkdown(label), date, line: lineNo })
      return
    }
    out.push({ kind: 'paragraph', text: raw.trim(), line: lineNo })
  })
  return out
}

/**
 * Convert parsed PlanLineItems → TimelineCanvas items + groups.
 *
 * Groups are derived from `## ` (h2) headings: items appearing after an h2
 * and before the next h2 belong to that section. The TimelineCanvas
 * renders each section as a collapsible horizontal bar above the axis.
 * `#` (h1) headings are treated as the document title and ignored for
 * grouping; h3+ headings don't create groups either (the user can nest
 * but it doesn't drive the timeline strip — keeps the strip readable).
 */
function planItemsToTimeline(items: PlanLineItem[]): {
  items: TimelineItem[]
  groups: TimelineGroup[]
} {
  const today = new Date()
  today.setHours(0, 0, 0, 0)

  const timelineItems: TimelineItem[] = []
  const groups: TimelineGroup[] = []
  let currentGroup: TimelineGroup | null = null

  for (const it of items) {
    if (it.kind === 'heading' && it.level === 2) {
      // Close previous group (kept even if empty — the bar just won't show
      // since groupBars filters to groups with at least one dated item).
      currentGroup = {
        id: `group-line-${it.line}`,
        label: it.text,
        itemIds: [],
      }
      groups.push(currentGroup)
      continue
    }
    if (it.kind !== 'list-item') continue

    let status: TimelineStatus
    if (it.checked) {
      status = 'done'
    } else if (!it.date) {
      status = 'future'
    } else {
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

  return { items: timelineItems, groups }
}

function MarkdownPlan({ items, sourceFile }: { items: PlanLineItem[]; sourceFile: string }) {
  return (
    <div className="space-y-1.5 text-sm leading-relaxed">
      {items.map((item, idx) => {
        if (item.kind === 'blank') return <div key={idx} className="h-2" />
        if (item.kind === 'heading') {
          const size = item.level === 1 ? 'text-base font-semibold' : item.level === 2 ? 'text-sm font-semibold' : 'text-xs font-semibold uppercase tracking-wider'
          return (
            <h3 key={idx} className={`${size} text-[rgb(var(--fg))] mt-3 mb-1`}>
              {item.text}
            </h3>
          )
        }
        if (item.kind === 'list-item') {
          return <PlanItemRow key={idx} item={item} sourceFile={sourceFile} />
        }
        if (item.kind === 'fence') {
          // We render code-fence lines as monospace muted text. No syntax
          // highlighting — keep it simple, the plan isn't a code editor.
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

function PlanItemRow({ item, sourceFile }: { item: PlanLineItem; sourceFile: string }) {
  const isChecklist = item.checked !== undefined
  return (
    <div
      draggable
      onDragStart={(e) => {
        // Two payload types so different drop targets can pick what they
        // understand. JSON for our own panels, plain text for terminals.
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
        <span
          className={`flex-shrink-0 w-3 h-3 mt-1 rounded-sm border ${
            item.checked
              ? 'bg-[rgb(var(--ok))]/30 border-[rgb(var(--ok))]'
              : 'border-[rgb(var(--fg-faint))]'
          }`}
          aria-hidden
        />
      ) : (
        <span className="flex-shrink-0 w-3 h-3 mt-1.5 flex items-center justify-center text-[rgb(var(--fg-faint))]" aria-hidden>
          ·
        </span>
      )}
      <span
        className={`flex-1 text-xs leading-snug ${
          item.checked ? 'text-[rgb(var(--fg-faint))] line-through' : 'text-[rgb(var(--fg-muted))] group-hover:text-[rgb(var(--fg))]'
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
