import { SSD_ROOT } from '../work-volume/core'
import { safeWorkPath } from '../work-volume/disk'
import { getWorkVolumeSync, setWorkVolume } from '../settings'
import type { Express, RequestHandler } from 'express'
import { homedir } from 'os'
import { join } from 'path'
import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { getLogger } from '../logger'
import { tabStore } from '../tab-store'
import { leaves } from '../../../shared/splitTree'
import { IPC } from '../../../shared/ipc-channels'
import { gitRun } from './host'
import { setTreeRestorer } from './reclaimed'
import { restoreReclaimedTree } from './restore-tree'
import { cleanUpTree, previewCleanUp, sweepWorkerTrees, type CleanUpResult, type SweepInput } from './sweep'
import { listKeptIntegrationTrees } from '../lanes/branch'
import { historyIsScoped } from '../history-scope'
import { getWorkerTreesModeSync, getWorkerTreesNoticeShownSync, markWorkerTreesNoticeShown, setWorkerTreesMode } from '../settings'

/**
 * 435 S3, the live side. r3 (the agent: cleanup is SUGGEST-ONLY in 1.0.1): nothing runs on a timer and nothing removes a
 * tree on its own.
 *   - `GET /api/worker-trees` (agents and the app): each recorded tree, eligible or kept, with the reason; eligible ones
 *     with their size and the ignored files a removal would take. Read-only.
 *   - IPC from the app window's top frame only (the human): `worker-trees:list`, `worker-trees:preview` (one tree:
 *     what would go, and the single-use token to confirm it), `worker-trees:clean-up` ({ trees: [{ tree, token }] },
 *     one or all eligible), which MOVES each tree to the Trash (r4). Agents cannot trigger this Trash operation.
 *   - 611: the separate `/api/worker-trees/reclaim` and `worker-trees:reclaim` transaction is shared by agents and
 *     the human. It requires verified full rescue and independent restoration before exact-tree removal.
 *   - 435 S4 r4 (the agent, ruling 1): both lists also carry `integration`: each lane integration tree Workspace KEPT
 *     (a red gate's, or one a final proof could not clear), with its reason. Listed only; nothing removes them.
 */

const logger = getLogger('worker-trees')

/** Every pane's cwd, live and archived (an archived pane resumes in its cwd), and every tab's; null when unreadable. */
export function allPaneCwds(): string[] | null {
  const out = new Set<string>()
  try {
    for (const p of [...tabStore.listActiveAgentPanes(), ...(tabStore.listArchivedAgentPanes?.() ?? [])]) if (p.cwd) out.add(p.cwd)
    for (const tab of Object.values(tabStore.snapshot().tabs ?? {})) {
      if (tab?.cwd) out.add(tab.cwd)
      for (const leaf of tab?.tree ? leaves(tab.tree) : []) if (leaf.cwd) out.add(leaf.cwd)
    }
  } catch (err) {
    // r2 (Quill Z., F2): unknown panes are said as such (null), and then no tree is eligible.
    logger.warn(`pane cwds unreadable: ${err}`)
    return null
  }
  return [...out]
}

const input = (): SweepInput => ({ base: app.getPath('userData'), roots: [join(app.getPath('userData'), 'worker-trees'), ...(safeWorkPath(SSD_ROOT) ? [SSD_ROOT] : [])], git: gitRun, now: Date.now, paneCwds: allPaneCwds })

/** 717: un-archiving a pane whose tree was reclaimed restores it from the verified rescue first. */
function installTreeRestorer(): void {
  setTreeRestorer(async (tree) => {
    if (historyIsScoped()) return { ok: false, reason: 'Reclaimed worker trees are restored in the primary Workspace only.' }
    const { reclaimFreeBytes } = await import('./reclaim-live')
    const i = input()
    return restoreReclaimedTree({ base: i.base, roots: i.roots, git: i.git, tree, freeBytes: reclaimFreeBytes })
  })
}

export function installWorkerTreesApi(appX: Express, auth: RequestHandler): void {
  installTreeRestorer()
  appX.post('/api/worker-trees/reclaim', auth, async (req, res) => {
    try {
      res.json(await reclaimRequest(req.body))
    } catch (err) { res.status(400).json({ error: String(err) }) }
  })
  appX.get('/api/worker-trees', auth, async (_req, res) => {
    try {
      const r = await sweepWorkerTrees(input())
      res.json({ ok: true, trees: r.rows, unrecorded: r.unrecorded, integration: listKeptIntegrationTrees(input().base) })
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })
}

/** Both callers use the same policy; an agent never borrows the renderer's Trash confirmation. */
export async function reclaimRequest(p: { action?: unknown; tree?: unknown; token?: unknown } | null): Promise<unknown> {
  if (historyIsScoped()) throw new Error('Worker-tree reclamation is available in the primary Workspace only.')
  const { workerTreeReclaimer, openLaneParties } = await import('./reclaim-live')
  const service = workerTreeReclaimer(() => {
    try { return tabStore.reclaimPaneCwds(openLaneParties()) } catch (err) { logger.warn(`pane cwds unreadable: ${err}`); return null }
  })
  if (p?.action === 'list') return service.list()
  if (typeof p?.tree !== 'string' || !p.tree) throw new Error('Name one exact worker tree.')
  if (p.action === 'preview') return service.preview(p.tree)
  if (p.action === 'execute' && typeof p.token === 'string') return service.execute(p.tree, p.token)
  throw new Error('Preview first, then execute with its single-use token.')
}

function fromTopFrame(e: IpcMainInvokeEvent): boolean {
  try {
    return !!e.senderFrame && e.senderFrame === e.sender.mainFrame && BrowserWindow.fromWebContents(e.sender) !== null
  } catch { return false }
}

/** The human's confirmed removals, one tree at a time (each re-checked; a refusal never stops the others). */
export async function cleanUpConfirmed(trees: unknown): Promise<CleanUpResult[]> {
  const list = Array.isArray(trees) ? trees.filter((t): t is { tree: string; token: string } => !!t && typeof t.tree === 'string' && typeof t.token === 'string') : []
  const out: CleanUpResult[] = []
  // r4: the tree moves to the human's Trash (macOS `~/.Trash`; none there, or on another volume, keeps the tree).
  for (const t of list) out.push(await cleanUpTree({ ...input(), tree: t.tree, token: t.token, trash: join(homedir(), '.Trash'), log: logger }))
  return out
}

let ipcInstalled = false
export function installWorkerTreesIpc(): void {
  if (ipcInstalled) return
  ipcInstalled = true
  installTreeRestorer()
  ipcMain.handle(IPC.WORKER_TREES_RECLAIM, async (e, p) => {
    if (!fromTopFrame(e)) throw new Error('Only the app window can use this control.')
    return reclaimRequest(p)
  })
  ipcMain.handle(IPC.WORKER_TREES_LIST, async (e) => (fromTopFrame(e) ? { ...(await sweepWorkerTrees(input())), integration: listKeptIntegrationTrees(input().base) } : { rows: [], unrecorded: [], integration: [] }))
  ipcMain.handle(IPC.WORKER_TREES_PREVIEW, async (e, p: { tree?: unknown }) => (fromTopFrame(e) && typeof p?.tree === 'string' ? previewCleanUp({ ...input(), tree: p.tree }) : null))
  ipcMain.handle(IPC.WORKER_TREES_CLEAN_UP, async (e, p: { trees?: unknown }) => (fromTopFrame(e) ? cleanUpConfirmed(p?.trees) : []))
  // S8: the per-project switch (Project settings → Behavior). The human's only: the app window's top frame.
  ipcMain.handle(IPC.WORK_VOLUME_GET, (e, p: { projectId?: unknown }) => fromTopFrame(e) && typeof p?.projectId === 'string' ? getWorkVolumeSync(p.projectId) : null)
  ipcMain.handle(IPC.WORK_VOLUME_SET, async (e, p: { projectId?: unknown; volume?: unknown }) => {
    if (!fromTopFrame(e) || typeof p?.projectId !== 'string' || (p.volume !== 'ssd' && p.volume !== 'internal')) return null
    await setWorkVolume(p.projectId, p.volume)
    return getWorkVolumeSync(p.projectId)
  })
  ipcMain.handle(IPC.WORKER_TREES_GET_MODE, async (e, p: { projectId?: unknown }) => (fromTopFrame(e) && typeof p?.projectId === 'string' ? modeOf(p.projectId) : null))
  ipcMain.handle(IPC.WORKER_TREES_SET_MODE, async (e, p: { projectId?: unknown; mode?: unknown }) => {
    if (!fromTopFrame(e) || typeof p?.projectId !== 'string' || (p.mode !== 'worktree' && p.mode !== 'shared')) return null
    // S8 r4: a choice a later click replaced before it was written is not an error: the reply is the setting now, and
    // says it was superseded.
    const saved = await setWorkerTreesMode(p.projectId, p.mode)
    return saved?.superseded ? { ...modeOf(p.projectId), superseded: true as const, by: saved.by } : modeOf(p.projectId)
  })
}

const modeOf = (projectId: string): { mode: 'worktree' | 'shared'; byDefault: boolean } => {
  const m = getWorkerTreesModeSync(projectId)
  return { mode: m ?? 'worktree', byDefault: m === undefined }
}

/** S8 (the founder's pick, 435-defaults): worker trees are on at the upgrade, said ONCE. Called at startup; a cold
 *  settings cache reads as "already shown", so it never repeats. */
export async function workerTreesNoticeOnce(now = Date.now()): Promise<boolean> {
  if (getWorkerTreesNoticeShownSync()) return false
  const { pushToast } = await import('../toast')
  pushToast({
    severity: 'info',
    title: 'Workers now get their own git worktree',
    // r2 (Quill Z.): exactly who gets one, and that a worker can fall back to the shared checkout (it is told why).
    // (Short: the notice shows three lines.)
    detail: 'Agent-spawned workers in git projects get their own worktree or are told why not. Leads, your panes and non-git folders stay shared. Turn off in Project settings.',
    ttlMs: 0,
  })
  void markWorkerTreesNoticeShown(now).catch((err) => logger.warn(`worker-trees notice not recorded: ${err}`))
  return true
}
