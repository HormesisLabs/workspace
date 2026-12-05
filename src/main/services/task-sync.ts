import { readFile, writeFile, stat as fsStat } from 'fs/promises'
import { watch, existsSync, type FSWatcher } from 'fs'
import { join, dirname } from 'path'
import { randomUUID } from 'crypto'
import { v4 as uuid } from 'uuid'
import { eq, and, isNotNull } from 'drizzle-orm'
import { BrowserWindow } from 'electron'
import { getDb, domains, tasks } from './database'
import { IPC } from '../../shared/ipc-channels'
import { cleanInlineMarkdown } from '../../shared/markdownText'
import { getLogger } from './logger'

/**
 * One-way PLAN.md → tasks reconciliation. For every domain with a
 * projectPath that has a `PLAN.md`, watch the file. On change:
 *   1. Parse list items (with optional `@YYYY-MM-DD` date annotation).
 *   2. For each item: locate the matching task by (source_file, source_line).
 *      - If absent: create a todo with status='todo'.
 *      - If checked `[x]` and the task isn't already done: move to done.
 *      - If unchecked and the task is done: leave it (don't undo user
 *        intent — checking is one-way for safety in v1).
 *   3. Items removed from the file have no auto-action; they orphan
 *      (task stays). v2 may add explicit cleanup.
 *
 * Bidirectional write-back (task done → write `[x]` to PLAN.md) is
 * deferred until we have edit-race protection.
 */

const logger = getLogger('task-sync')

// Debounce per-file so a rapid burst of saves (editors that fsync twice)
// triggers a single reconcile.
const DEBOUNCE_MS = 250
const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>()
const watchers = new Map<string, FSWatcher>()

interface ParsedItem {
  line: number              // 1-based
  text: string              // label with @date stripped
  checked: boolean
  date: Date | null
  section: string | null    // text of the most recent `##` heading above this item
}

function parsePlanForSync(content: string): ParsedItem[] {
  const out: ParsedItem[] = []
  let inFence = false
  let currentSection: string | null = null
  content.split('\n').forEach((raw, i) => {
    if (raw.startsWith('```')) { inFence = !inFence; return }
    if (inFence) return
    // Track `## ` (h2) headings as sections. Higher-level (`#`) and
    // deeper (`### +`) headings don't reset the section so phase names
    // stick across sub-bullets.
    const h2 = raw.match(/^##\s+(.+)$/)
    if (h2) {
      currentSection = h2[1].trim()
      return
    }
    const checkbox = raw.match(/^\s*[-*]\s+\[([ xX])\]\s+(.+)$/)
    if (!checkbox) return
    let text = checkbox[2].trim()
    const dateMatch = text.match(/@(\d{4})-(\d{2})-(\d{2})\b/)
    let date: Date | null = null
    if (dateMatch) {
      const d = new Date(Number(dateMatch[1]), Number(dateMatch[2]) - 1, Number(dateMatch[3]))
      if (!Number.isNaN(d.getTime())) date = d
      text = text.replace(dateMatch[0], '').replace(/\s{2,}/g, ' ').trim()
    }
    out.push({
      line: i + 1,
      text: cleanInlineMarkdown(text),
      checked: checkbox[1].toLowerCase() === 'x',
      date,
      section: currentSection ? cleanInlineMarkdown(currentSection) : null,
    })
  })
  return out
}

function dateToIso(d: Date): string {
  // Local-midnight → ISO date-only string. Avoids timezone drift that
  // would otherwise turn "@2026-05-20" into the wrong day for users
  // east of UTC.
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${dd}`
}

function broadcastTasksChanged(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send(IPC.DOMAINS_UPDATED)
  }
}

async function reconcilePlan(domainId: string, planPath: string): Promise<void> {
  let text: string
  try {
    text = await readFile(planPath, 'utf8')
  } catch (err) {
    logger.debug(`reconcilePlan: read failed ${planPath}: ${err}`)
    return
  }
  const items = parsePlanForSync(text)
  const db = getDb()

  // Pull every task already linked to this file so we can index them.
  const existing = db
    .select()
    .from(tasks)
    .where(
      and(eq(tasks.domainId, domainId), eq(tasks.sourceFile, planPath)),
    )
    .all()
  const byLine = new Map<number, (typeof existing)[number]>()
  for (const t of existing) {
    if (t.sourceLine != null) byLine.set(t.sourceLine, t)
  }

  const now = new Date().toISOString()
  let creates = 0
  let completes = 0

  for (const item of items) {
    const titleSlice = item.text.slice(0, 200)
    const dueIso = item.date ? dateToIso(item.date) : null
    const t = byLine.get(item.line)
    if (!t) {
      // Create.
      const status = item.checked ? 'done' : 'todo'
      db.insert(tasks).values({
        id: uuid(),
        domainId,
        title: titleSlice,
        description: null,
        status,
        column: status,
        columnPosition: 0,
        priority: 0,
        source: 'plan',
        sourceAgentId: null,
        sourceFile: planPath,
        sourceLine: item.line,
        claudePaneId: null,
        section: item.section,
        dueDate: dueIso,
        completedAt: item.checked ? now : null,
        createdAt: now,
      }).run()
      creates++
      continue
    }
    // Existing — reconcile drift across multiple fields. Each is a
    // separate set() so we only write when something actually changed.
    const patch: Record<string, unknown> = {}
    if (item.checked && t.status !== 'done') {
      patch.status = 'done'
      patch.column = 'done'
      patch.completedAt = now
      completes++
    }
    if (t.title !== titleSlice) patch.title = titleSlice
    if (t.section !== item.section) patch.section = item.section
    if ((t.dueDate ?? null) !== dueIso) patch.dueDate = dueIso
    if (Object.keys(patch).length > 0) {
      db.update(tasks).set(patch).where(eq(tasks.id, t.id)).run()
    }
  }

  if (creates + completes > 0) {
    logger.info(`reconciled ${planPath}: +${creates} todo, ${completes} done`)
    broadcastTasksChanged()
  }
}

function scheduleReconcile(domainId: string, planPath: string): void {
  const existing = debounceTimers.get(planPath)
  if (existing) clearTimeout(existing)
  const t = setTimeout(() => {
    debounceTimers.delete(planPath)
    void reconcilePlan(domainId, planPath)
  }, DEBOUNCE_MS)
  debounceTimers.set(planPath, t)
}

function watchPlanFile(domainId: string, planPath: string): void {
  const waitingKey = planPath + ':waiting'
  if (watchers.has(planPath) || watchers.has(waitingKey)) return
  if (!existsSync(planPath)) {
    // Watch the parent dir for the file to appear, then upgrade to a
    // dedicated watcher. Cheaper than retry-loops.
    // path.dirname handles both separators; the old lastIndexOf('/') returned
    // -1 on Windows paths (D:\proj\PLAN.md) and watched a garbage directory.
    const dir = dirname(planPath)
    try {
      const dirWatcher = watch(dir, { persistent: false }, (_event, filename) => {
        if (watchers.get(waitingKey) === dirWatcher && filename === 'PLAN.md' && existsSync(planPath)) {
          watchers.delete(waitingKey)
          dirWatcher.close()
          watchPlanFile(domainId, planPath)
          scheduleReconcile(domainId, planPath)
        }
      })
      watchers.set(waitingKey, dirWatcher)
    } catch (err) {
      logger.debug(`watch dir failed ${dir}: ${err}`)
    }
    return
  }
  try {
    const w = watch(planPath, { persistent: false }, () => {
      if (watchers.get(planPath) === w) scheduleReconcile(domainId, planPath)
    })
    watchers.set(planPath, w)
    // Reconcile once on attach so newly-watched files immediately sync.
    scheduleReconcile(domainId, planPath)
  } catch (err) {
    logger.debug(`watch failed ${planPath}: ${err}`)
  }
}

/**
 * Attach watchers for every active domain's PLAN.md. Idempotent —
 * skip-if-already-watched. Call at boot + when DOMAINS_UPDATED fires.
 */
export function startTaskSync(): void {
  const db = getDb()
  const rows = db
    .select({ id: domains.id, projectPath: domains.projectPath })
    .from(domains)
    .where(and(eq(domains.isActive, true), isNotNull(domains.projectPath)))
    .all()
  const wanted = new Set(rows.filter(d => d.projectPath).map(d => join(d.projectPath!, 'PLAN.md')))
  for (const [key, watcher] of watchers) {
    const planPath = key.endsWith(':waiting') ? key.slice(0, -':waiting'.length) : key
    if (wanted.has(planPath)) continue
    watchers.delete(key)
    try { watcher.close() } catch { /* already closed */ }
    const pending = debounceTimers.get(planPath)
    if (pending) clearTimeout(pending)
    debounceTimers.delete(planPath)
  }
  for (const d of rows) {
    if (!d.projectPath) continue
    const planPath = join(d.projectPath, 'PLAN.md')
    watchPlanFile(d.id, planPath)
  }
  logger.info(`task-sync watching ${watchers.size} PLAN.md files`)
}

export function stopTaskSync(): void {
  for (const w of watchers.values()) {
    try {
      w.close()
    } catch {
      // ignore
    }
  }
  watchers.clear()
  for (const t of debounceTimers.values()) clearTimeout(t)
  debounceTimers.clear()
}

// ── Write-back: kanban → PLAN.md ─────────────────────────────────────
//
// When a task transitions to done (or back from done), we flip its
// matching `- [ ]` / `- [x]` in PLAN.md so the markdown stays the
// source of truth. Concurrency protection:
//
//   1. We snapshot the file's mtime at read time.
//   2. We re-stat just before write — abort if mtime changed (user is
//      editing the file in another app and our cached content is stale).
//   3. We also verify that the target line still looks like the kind of
//      list item we expect (a `- [ ]` or `- [x]` checkbox) — if the
//      user has restructured the file, we silently skip rather than
//      mangle their edits.
//
// Our own write fires the file watcher → reconcile reads the new
// content → it matches the task state → no-op. No infinite loop.

const writeLocks = new Set<string>()

export async function writeTaskCheckedToPlan(params: {
  sourceFile: string
  sourceLine: number
  checked: boolean
  expectedTitlePrefix?: string
}): Promise<{ ok: boolean; reason?: string }> {
  const { sourceFile, sourceLine, checked, expectedTitlePrefix } = params
  if (writeLocks.has(sourceFile)) return { ok: false, reason: 'busy' }
  writeLocks.add(sourceFile)
  try {
    let beforeMtime: number
    try {
      const st = await fsStat(sourceFile)
      beforeMtime = st.mtimeMs
    } catch {
      return { ok: false, reason: 'missing' }
    }
    let content: string
    try {
      content = await readFile(sourceFile, 'utf8')
    } catch {
      return { ok: false, reason: 'unreadable' }
    }
    const lines = content.split('\n')
    const idx = sourceLine - 1
    if (idx < 0 || idx >= lines.length) return { ok: false, reason: 'line-out-of-range' }
    const raw = lines[idx]
    const matchCheckbox = raw.match(/^(\s*[-*]\s+)\[([ xX])\](\s+)(.*)$/)
    if (!matchCheckbox) return { ok: false, reason: 'not-a-checkbox' }
    // Optional sanity check: if the caller knows the title, verify it
    // before we mutate the file. Useful when line numbers have drifted.
    if (expectedTitlePrefix) {
      const lineText = matchCheckbox[4].trim()
      if (!lineText.startsWith(expectedTitlePrefix.slice(0, 40))) {
        return { ok: false, reason: 'line-content-drifted' }
      }
    }
    const newMark = checked ? 'x' : ' '
    if (matchCheckbox[2].toLowerCase() === newMark) {
      return { ok: true, reason: 'already' } // already in target state
    }
    lines[idx] = `${matchCheckbox[1]}[${newMark}]${matchCheckbox[3]}${matchCheckbox[4]}`
    // Re-stat to catch external edits between our read and our write.
    try {
      const st = await fsStat(sourceFile)
      if (st.mtimeMs !== beforeMtime) {
        return { ok: false, reason: 'mtime-changed' }
      }
    } catch {
      return { ok: false, reason: 'vanished' }
    }
    try {
      await writeFile(sourceFile, lines.join('\n'), 'utf8')
    } catch (err) {
      return { ok: false, reason: `write-failed: ${err instanceof Error ? err.message : String(err)}` }
    }
    return { ok: true }
  } finally {
    writeLocks.delete(sourceFile)
  }
}

/** Clear the `claude_pane_id` on every task referencing a given pane id.
 *  Called from the PTY exit handler so dead panes don't keep a live marker. */
export function clearClaudePaneRef(claudePaneId: string): void {
  const db = getDb()
  // Suppress the broadcast spam if no rows updated — Drizzle's SQLite layer
  // doesn't expose changes() in a chainable way, so we check first.
  const matched = db.select().from(tasks).where(eq(tasks.claudePaneId, claudePaneId)).all()
  if (matched.length === 0) return
  db.update(tasks).set({ claudePaneId: null }).where(eq(tasks.claudePaneId, claudePaneId)).run()
  broadcastTasksChanged()
}

// Silence unused-import warnings for randomUUID — keeping it imported in case
// future v2 logic wants UUIDs distinct from the uuid v4 lib.
void randomUUID
