import { readFile, stat } from 'fs/promises'
import { join } from 'path'
import { eq, isNotNull } from 'drizzle-orm'
import { getDb, domains as domainsTable, tasks as tasksTable } from './database'
import { FEATURES } from '../../shared/feature-flags'
import { tabStore } from './tab-store'
import { getLogger } from './logger'

/**
 * Workspace-wide timeline aggregator. Pulls real timestamps from the tasks
 * table (past), and future-dated `@YYYY-MM-DD` items from every project's
 * PLAN.md (future). Returns a flat list shaped for `<TimelineCanvas>`.
 *
 * Everything runs in main so we can read the filesystem and DB without
 * exposing either to the renderer. Errors per project are caught and the
 * aggregator continues — one broken PLAN.md shouldn't blank the panel.
 */

const logger = getLogger('workspace-timeline')

export interface TimelineEvent {
  id: string
  label: string
  /** ISO date string. The renderer parses to Date. Null when undated. */
  date: string | null
  kind: 'task-completed' | 'task-created' | 'plan-edited' | 'plan-item'
  /** Status for visual treatment. */
  status: 'past' | 'today' | 'future' | 'done'
  projectId: string | null
  projectName: string
  projectColorId?: string
}

interface AggregateOpts {
  /** Past window in days. Default 14. */
  pastDays?: number
  /** Future window in days. Default 30. Items past this are kept but rendered
   *  at the edge of the visible range by the canvas. */
  futureDays?: number
}

function startOfDay(d: Date): Date {
  const x = new Date(d)
  x.setHours(0, 0, 0, 0)
  return x
}

function statusForDate(d: Date, today: Date): 'past' | 'today' | 'future' {
  const day = startOfDay(d).getTime()
  const todayMs = today.getTime()
  if (day < todayMs) return 'past'
  if (day === todayMs) return 'today'
  return 'future'
}

function parseDateAnnotations(content: string): Array<{ date: Date; label: string; line: number; checked: boolean }> {
  const out: Array<{ date: Date; label: string; line: number; checked: boolean }> = []
  content.split('\n').forEach((raw, i) => {
    // Reject code-fence lines defensively. We don't track fence state across
    // lines here because we only care about lines that match our shape, and
    // dated items inside a fence would be a weird thing for a user to write.
    if (raw.startsWith('```')) return
    const checkbox = raw.match(/^\s*[-*]\s+\[([ xX])\]\s+(.+)$/)
    const bullet = raw.match(/^\s*[-*]\s+(.+)$/)
    const body = checkbox?.[2] ?? bullet?.[1]
    if (!body) return
    const dateMatch = body.match(/@(\d{4})-(\d{2})-(\d{2})\b/)
    if (!dateMatch) return
    const date = new Date(Number(dateMatch[1]), Number(dateMatch[2]) - 1, Number(dateMatch[3]))
    if (Number.isNaN(date.getTime())) return
    const label = body.replace(dateMatch[0], '').replace(/\s{2,}/g, ' ').trim()
    out.push({
      date,
      label,
      line: i + 1,
      checked: !!checkbox && checkbox[1].toLowerCase() === 'x',
    })
  })
  return out
}

export async function aggregateWorkspaceTimeline(opts: AggregateOpts = {}): Promise<TimelineEvent[]> {
  const today = startOfDay(new Date())
  const out: TimelineEvent[] = []

  const db = getDb()

  // 1. Domains → color resolution. We map each domain to the colorId of its
  //    most recently-positioned tab (good enough heuristic; explicit
  //    domain.color would be cleaner but isn't in the schema yet).
  const domainRows = db
    .select({
      id: domainsTable.id,
      name: domainsTable.name,
      projectPath: domainsTable.projectPath,
    })
    .from(domainsTable)
    .where(eq(domainsTable.isActive, true))
    .all()

  const colorByDomain = new Map<string, string | undefined>()
  for (const d of domainRows) {
    const tabs = tabStore.list().filter((t) => t.domainId === d.id)
    const colorId = tabs.find((t) => !!t.colorId)?.colorId
    colorByDomain.set(d.id, colorId)
  }
  const domainById = new Map(domainRows.map((d) => [d.id, d]))

  // 2. Tasks → past events. We emit one event per task per timestamp:
  //    createdAt (always) + completedAt (when present and != createdAt).
  //
  // Gated by FEATURES.tasks: with the task system off, its rows are still in
  // the database but are not a story about the workspace any more — most of
  // them were PLAN.md echoes created by a file watcher, and a timeline lane
  // built from those would be narrating a feature the human cannot see.
  const taskRows = !FEATURES.tasks ? [] : db
    .select({
      id: tasksTable.id,
      domainId: tasksTable.domainId,
      title: tasksTable.title,
      createdAt: tasksTable.createdAt,
      completedAt: tasksTable.completedAt,
      status: tasksTable.status,
    })
    .from(tasksTable)
    .where(isNotNull(tasksTable.createdAt))
    .all()

  for (const t of taskRows) {
    const domain = t.domainId ? domainById.get(t.domainId) : null
    const projectName = domain?.name ?? '—'
    const colorId = t.domainId ? colorByDomain.get(t.domainId) : undefined

    // Created event
    const createdDate = t.createdAt ? new Date(t.createdAt) : null
    if (createdDate && !Number.isNaN(createdDate.getTime())) {
      out.push({
        id: `task-create-${t.id}`,
        label: t.title,
        date: createdDate.toISOString(),
        kind: 'task-created',
        status: statusForDate(createdDate, today),
        projectId: t.domainId,
        projectName,
        projectColorId: colorId,
      })
    }

    // Completed event (only if it's a distinct day)
    if (t.completedAt) {
      const completedDate = new Date(t.completedAt)
      if (!Number.isNaN(completedDate.getTime())) {
        out.push({
          id: `task-done-${t.id}`,
          label: t.title,
          date: completedDate.toISOString(),
          kind: 'task-completed',
          status: 'done',
          projectId: t.domainId,
          projectName,
          projectColorId: colorId,
        })
      }
    }
  }

  // 3. PLAN.md files → future events + plan-edited markers (mtime).
  for (const d of domainRows) {
    if (!d.projectPath) continue
    const planPath = join(d.projectPath, 'PLAN.md')
    try {
      const st = await stat(planPath)
      // Plan-edited event (uses mtime)
      out.push({
        id: `plan-edited-${d.id}`,
        label: `PLAN.md edited`,
        date: st.mtime.toISOString(),
        kind: 'plan-edited',
        status: statusForDate(st.mtime, today),
        projectId: d.id,
        projectName: d.name,
        projectColorId: colorByDomain.get(d.id),
      })

      const text = await readFile(planPath, 'utf8')
      const dated = parseDateAnnotations(text)
      for (const it of dated) {
        out.push({
          id: `plan-${d.id}-${it.line}`,
          label: it.label,
          date: it.date.toISOString(),
          kind: 'plan-item',
          status: it.checked ? 'done' : statusForDate(it.date, today),
          projectId: d.id,
          projectName: d.name,
          projectColorId: colorByDomain.get(d.id),
        })
      }
    } catch {
      // PLAN.md missing or unreadable — skip silently. Most projects don't have one.
    }
  }

  // Sort chronologically so the canvas can render in pass order without
  // sorting again. Use the day key only — within-day ordering doesn't matter.
  out.sort((a, b) => {
    if (!a.date) return 1
    if (!b.date) return -1
    return a.date.localeCompare(b.date)
  })

  // Window filtering: keep past N days and the configured future horizon,
  // but always keep the full backlog of dated items beyond the future window
  // — they're useful to see "what's coming further out". The canvas will
  // clamp visible positions but the labels remain accessible on hover.
  const pastCutoff = new Date(today.getTime() - (opts.pastDays ?? 14) * 24 * 60 * 60 * 1000)
  const filtered = out.filter((e) => {
    if (!e.date) return true
    const d = new Date(e.date)
    return d.getTime() >= pastCutoff.getTime()
  })

  logger.debug(`aggregated ${filtered.length} timeline events from ${domainRows.length} domains`)
  return filtered
}
