import { app, BrowserWindow } from 'electron'
import { join } from 'path'
import { eq } from 'drizzle-orm'
import { IPC } from '../../shared/ipc-channels'
import { domains, getDb } from './database'
import { getLogger } from './logger'
import { tabStore } from './tab-store'
import { pushToast } from './toast'
import { registerToastActionPrefix } from './toast-actions'
import { whenToastListener } from './toast-listener'
import {
  applyWorktreeMerge, liveRecord, loadMergeJournal, planWorktreeMerges, recoverWorktreeMerges, saveMergeJournal, undoWorktreeMerge,
  withKeptSeparate, withOffered, withRecord,
  type MergeDeps, type MergeJournal, type MergePlanItem, type MergeRecord, type ProjectRow,
} from './worktree-project'

/**
 * Lane 383, the wiring of worktree-project.ts to the database, the tab store and the journal file
 * (`<userData>/worktree-merges.json`).
 *
 * r2: NOTHING IS MERGED AUTOMATICALLY. An existing project carries no record of who made it, and "no record" is not
 * consent: a project the human made for a worktree on purpose looks exactly like one an agent made because Workspace
 * told it "no project matches". So a project whose folder is a worktree of another project's repository is OFFERED
 * the move (once, as a notice at start; always, in the project's menu) and moves only on the human's click.
 * What does run at start is recovery: a merge or an undo that a crash interrupted is finished from its record.
 */

const logger = getLogger('worktree-project')
export const WORKTREE_MERGE_ACTION = 'worktree-merge:move:'
export const WORKTREE_KEEP_ACTION = 'worktree-merge:keep:'
export const WORKTREE_UNDO_ACTION = 'worktree-merge:undo:'

const journalFile = (): string => join(app.getPath('userData'), 'worktree-merges.json')

function broadcastProjects(): void {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.DOMAINS_UPDATED)
}

const projectRows = (): ProjectRow[] => getDb().select().from(domains).all() as ProjectRow[]

function deps(journal: { current: MergeJournal }): MergeDeps {
  return {
    tabsOf: (projectId) => {
      const snap = tabStore.snapshot()
      return (snap.tabsByDomain[projectId] ?? []).map((id) => ({ id, group: snap.tabs[id]?.group ?? null }))
    },
    projectOfTab: (tabId) => tabStore.getTabDomainId(tabId),
    groupOfTab: (tabId) => {
      const tab = tabStore.snapshot().tabs[tabId]
      return tab ? tab.group ?? null : undefined
    },
    moveTab: (tabId, projectId) => { tabStore.moveTabToDomain(tabId, projectId) },
    setTabGroup: (tabId, group) => tabStore.setTabGroup(tabId, group),
    flushTabs: () => tabStore.flushConfirmed(),
    setProjectActive: (projectId, active) => {
      getDb().update(domains).set({ isActive: active, updatedAt: new Date().toISOString() }).where(eq(domains.id, projectId)).run()
    },
    record: (entry) => {
      const next = withRecord(journal.current, entry)
      saveMergeJournal(journalFile(), next)
      journal.current = next
    },
    now: () => new Date(),
  }
}

/** Moving a tab makes it its new project's active tab; a merge must not change what the human had open there. */
function keepingActiveTab<T>(projectId: string, fn: () => T): T {
  const before = tabStore.snapshot().activeTabByDomain[projectId] ?? null
  try {
    return fn()
  } finally {
    if (before && tabStore.getTabDomainId(before) === projectId) tabStore.setActiveTab(projectId, before, 'restore')
  }
}

/**
 * At start, after the tabs are hydrated and before any pane is restored: finish a merge or an undo that a crash
 * interrupted (its record says which). Nothing else moves. Never throws: an unreadable journal leaves everything as
 * it is, and a step that still cannot be written stays recorded for the next start.
 */
export function recoverWorktreeMergesAtStart(): MergeRecord[] {
  try {
    const journal = { current: loadMergeJournal(journalFile()) }
    const d = deps(journal)
    const finished = recoverWorktreeMerges(journal.current, {
      ...d,
      moveTab: (tabId, projectId) => keepingActiveTab(projectId, () => d.moveTab(tabId, projectId)),
    }, (entry, err) => logger.warn(`could not finish the ${entry.phase === 'undoing' ? 'un-merge' : 'merge'} of ${entry.childName}; it stays recorded: ${err}`))
    for (const m of finished) logger.info(`finished after a restart: ${m.childName} is ${m.phase} (${m.parentName})`)
    return finished
  } catch (err) {
    logger.warn(`worktree merge recovery skipped: ${err}`)
    return []
  }
}

/** The open projects that could move into their repository's project and were not kept separate. */
function eligible(journal: MergeJournal): MergePlanItem<ProjectRow>[] {
  return planWorktreeMerges(projectRows(), new Set(journal.keepSeparate))
}

/** For the project's menu: the project this one could move into, or the one it was moved into (to move it back). */
export function worktreeMergeInfo(projectId: string): { canMerge: { ownerId: string; ownerName: string; worktree: string } | null; merged: { ownerId: string; ownerName: string } | null } {
  try {
    const journal = loadMergeJournal(journalFile())
    const record = liveRecord(journal, projectId)
    // Kept-separate projects can still be moved from their own menu: the list only stops the notice.
    const item = planWorktreeMerges(projectRows(), new Set()).find((p) => p.child.id === projectId)
    return {
      canMerge: item ? { ownerId: item.parent.id, ownerName: item.parent.name, worktree: item.worktree.name } : null,
      merged: record && record.phase === 'merged' ? { ownerId: record.parentId, ownerName: record.parentName } : null,
    }
  } catch {
    return { canMerge: null, merged: null }
  }
}

/**
 * The notice at start, once per project (`offered` in the journal): "X is a git worktree of Y" with Move and Keep
 * separate. Sent only when a page is LISTENING for toasts (loaded is not subscribed: a notice sent in between is lost
 * without a trace), and recorded as offered only then, so a start whose window never listened offers again.
 * A timer, not sticky: a notice with no agent behind it and no timer is routine progress to the attention policy
 * (recorded on the board, never shown); with one it is the app's own message, shown at once in every mode.
 */
export const MERGE_NOTICE_MS = 120_000
export function mergeOfferNotice(m: { childId: string; childName: string; parentName: string; worktree: string }): Parameters<typeof pushToast>[0] {
  return {
    severity: 'info',
    title: `${m.childName} is a worktree of ${m.parentName}`,
    detail: `Its folder (${m.worktree}) is a second checkout of ${m.parentName}'s repository. Move its agents into ${m.parentName}?`,
    ttlMs: MERGE_NOTICE_MS,
    nativeFallback: false,
    source: { domainId: m.childId },
    actions: [
      { label: `Move into ${m.parentName}`, action: `${WORKTREE_MERGE_ACTION}${m.childId}`, accent: true },
      { label: 'Keep separate', action: `${WORKTREE_KEEP_ACTION}${m.childId}` },
    ],
  }
}
export function offerWorktreeMergesWhenListening(): void {
  let items: MergePlanItem<ProjectRow>[]
  try {
    const journal = loadMergeJournal(journalFile())
    const seen = new Set(journal.offered)
    items = eligible(journal).filter((p) => !seen.has(p.child.id))
  } catch (err) {
    logger.warn(`worktree merge offer skipped: ${err}`)
    return
  }
  if (items.length === 0) return
  whenToastListener(() => {
    for (const m of items) pushToast(mergeOfferNotice({ childId: m.child.id, childName: m.child.name, parentName: m.parent.name, worktree: m.worktree.name }))
    try {
      saveMergeJournal(journalFile(), withOffered(loadMergeJournal(journalFile()), items.map((m) => m.child.id)))
    } catch (err) {
      logger.warn(`could not record the merge offer as shown; it will be shown again: ${err}`)
    }
  })
}

export type MergeResult = { ok: true; projectId: string; parentId: string; parentName: string; tabs: number } | { ok: false; error: string }
const failure = (err: unknown): MergeResult => ({ ok: false, error: String(err instanceof Error ? err.message : err) })

/** The human's click: move this project into the project whose repository it is a worktree of. */
export function mergeProjectIntoOwner(childId: string): MergeResult {
  try {
    const loaded = loadMergeJournal(journalFile())
    const item = planWorktreeMerges(projectRows(), new Set()).find((p) => p.child.id === childId)
    if (!item) return { ok: false, error: 'this project is not a git worktree of another open project (or has projects under it)' }
    // Asking for the move ends "keep separate"; in the journal with the record's first write.
    const journal = { current: { ...loaded, keepSeparate: loaded.keepSeparate.filter((id) => id !== childId) } }
    const entry = keepingActiveTab(item.parent.id, () => applyWorktreeMerge(item, deps(journal)))
    broadcastProjects()
    logger.info(`merged project ${item.child.name} (${childId}), a worktree of ${item.parent.name}, into it: ${entry.tabs.length} tab(s)`)
    return { ok: true, projectId: childId, parentId: item.parent.id, parentName: item.parent.name, tabs: entry.tabs.length }
  } catch (err) {
    logger.warn(`merge of ${childId} failed: ${err}`)
    broadcastProjects()
    return failure(err)
  }
}

/** Put a merged project back and never offer the move again. */
export function undoProjectMerge(childId: string): MergeResult {
  try {
    const journal = { current: loadMergeJournal(journalFile()) }
    const entry = liveRecord(journal.current, childId)
    if (!entry || entry.phase !== 'merged') return { ok: false, error: 'this project was not merged into another project' }
    if (!getDb().select({ id: domains.id }).from(domains).where(eq(domains.id, childId)).get()) return { ok: false, error: 'the project no longer exists' }
    const { restored } = keepingActiveTab(entry.parentId, () => undoWorktreeMerge(entry, deps(journal)))
    broadcastProjects()
    logger.info(`un-merged project ${entry.childName} (${childId}) from ${entry.parentName}: ${restored} tab(s) back`)
    return { ok: true, projectId: childId, parentId: entry.parentId, parentName: entry.parentName, tabs: restored }
  } catch (err) {
    logger.warn(`un-merge of ${childId} failed: ${err}`)
    broadcastProjects()
    return failure(err)
  }
}

/**
 * Record that a project is separate ON PURPOSE. Returns whether that is on disk: a caller whose promise depends on it
 * (`separate: true` on the API) must not create the project when it is not.
 */
export function keepWorktreeProjectSeparate(projectId: string): boolean {
  try {
    const journal = loadMergeJournal(journalFile())
    if (!journal.keepSeparate.includes(projectId)) saveMergeJournal(journalFile(), withKeptSeparate(journal, projectId))
    return true
  } catch (err) {
    logger.warn(`could not record ${projectId} as kept separate: ${err}`)
    return false
  }
}

/** The human reopened a project from the archive. When it is one a merge archived, that is the undo: its tabs come
 *  back and it stays separate (reopened with its tabs still in the owner, it would be an empty project). */
export function noteHumanReopenedProject(projectId: string): void {
  try {
    if (liveRecord(loadMergeJournal(journalFile()), projectId)?.phase === 'merged') undoProjectMerge(projectId)
  } catch (err) {
    logger.warn(`could not check ${projectId} against the merge journal: ${err}`)
  }
}

let off: Array<() => void> = []
export function registerWorktreeMergeActions(): void {
  for (const fn of off) fn()
  const said = (r: MergeResult, what: string) => { if (!r.ok) pushToast({ severity: 'warn', title: what, detail: r.error, ttlMs: 8_000, nativeFallback: false }) }
  off = [
    registerToastActionPrefix(WORKTREE_MERGE_ACTION, (action) => {
      const r = mergeProjectIntoOwner(action.slice(WORKTREE_MERGE_ACTION.length))
      if (r.ok) pushToast({ severity: 'info', title: `Moved into ${r.parentName}`, detail: `${r.tabs} tab${r.tabs === 1 ? '' : 's'} moved. The project is in Archived projects; reopening it moves them back.`, ttlMs: 20_000, nativeFallback: false, source: { domainId: r.parentId }, actions: [{ label: 'Undo', action: `${WORKTREE_UNDO_ACTION}${r.projectId}` }] })
      else said(r, 'Could not move the project')
    }),
    registerToastActionPrefix(WORKTREE_KEEP_ACTION, (action) => {
      if (!keepWorktreeProjectSeparate(action.slice(WORKTREE_KEEP_ACTION.length))) pushToast({ severity: 'warn', title: 'Could not save "Keep separate"', detail: 'The choice could not be written, so the offer may come back. Nothing was moved.', ttlMs: 8_000, nativeFallback: false })
    }),
    registerToastActionPrefix(WORKTREE_UNDO_ACTION, (action) => said(undoProjectMerge(action.slice(WORKTREE_UNDO_ACTION.length)), 'Could not move the project back')),
  ]
}
