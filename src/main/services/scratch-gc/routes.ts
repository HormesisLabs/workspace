import { dirname } from 'path'
import type { Express, Request, RequestHandler } from 'express'
import type { ScratchRegistration, ScratchRegistry } from './registry'
import type { ScratchGcService } from './service'
import { isLaneCopyName } from './policy'
import { tmpRootFor } from '../lane-copy/plan'

/**
 * HTTP surface for scratch GC (docs/PLAN-SCRATCH-GC.md):
 *   POST /api/resources/register-scratch   { path, label?, lane? }   ← workspace.resources.registerScratch
 *   GET  /api/scratch-gc                    the current report (scan first when none)
 *   POST /api/scratch-gc/scan               re-scan now
 *
 * There is deliberately NO apply/delete route here. Every API-key holder is an
 * agent pane, and the confirm is the human's (SKILL §5b: never delete another
 * agent's directory): deletion happens only through the Health card's
 * `scratch-gc` action (main-process IPC, human-only) or the `scratchGc.auto`
 * setting. The owner of a registration is the CALLING pane's PTY session (the
 * `x-hormesis-source-pane` header the MCP server stamps); a call from outside
 * a workspace pane is refused, because an unknown owner can never be proven
 * dead.
 */

export interface ScratchApiHost {
  copyRoots?(): readonly string[]
  service(): ScratchGcService
  registry(): ScratchRegistry
  callerSessionId(req: Request): string | null
  /** 311: the calling pane (stable across restarts, unlike its PTY session) and the agent's name. Optional: absent = unknown. */
  callerPane?(req: Request): { paneId: string; name: string | null } | null
  /** 311-r2 (VERDICT-311 F1): is a registration's recorded owner still there (PTY session live, or its pane open)? */
  ownerActive?(reg: ScratchRegistration): boolean
  /** 311-r2: when the caller's PTY session started (ms); null = unknown. */
  callerStartedAt?(req: Request): number | null
  /** 311-r2: the directory's birth time (ms); null = unknown. */
  pathBornAt?(path: string): Promise<number | null>
}

/** 311: what a registration now means (the note every registerScratch answer carries). */
export const REGISTER_SCRATCH_NOTE =
  'Registered to your pane and lane. Workspace removes it by itself: when its lane is closed, or after your pane closes or archives with 24 h untouched — ' +
  'never while its owner runs or a process has a file open in it, never a release tree (hw-*-release). Every file git does not already hold is archived first ' +
  '(userData/scratch-gc/archive/<name>-<time>.tgz, listing verified; your copy\'s own unpushed git refs as a bundle) and only then is the copy deleted — ' +
  'unless anything in it changed or was opened while it was archived. Do not rm it yourself. Only the agent that created a dir may register it. Known old review-copy names are adopted for full rescue after 24 h; other unregistered directories are listed.'

export function installScratchGcApi(app: Express, auth: RequestHandler, host: ScratchApiHost): void {
  app.post('/api/resources/register-scratch', auth, async (req, res) => {
    const body = (req.body ?? {}) as { path?: unknown; label?: unknown; lane?: unknown }
    if (typeof body.path !== 'string') return void res.status(400).json({ error: `path required (the absolute dir you created, e.g. ${tmpRootFor()}/hw-<lane>-<HHMMSS>)` })
    let pane: { paneId: string; name: string | null } | null = null
    try { pane = host.callerPane?.(req) ?? null } catch { pane = null }
    let pathBornAt: number | null = null
    try { pathBornAt = (await host.pathBornAt?.(body.path)) ?? null } catch { pathBornAt = null }
    let callerStartedAt: number | null = null
    try { callerStartedAt = host.callerStartedAt?.(req) ?? null } catch { callerStartedAt = null }
    const r = host.registry().register({
      path: body.path, ownerSessionId: host.callerSessionId(req), label: typeof body.label === 'string' ? body.label : undefined, laneId: typeof body.lane === 'string' ? body.lane : undefined,
      ownerPaneId: pane?.paneId ?? null, ownerName: pane?.name ?? null,
      ownerActive: host.ownerActive ? (e) => host.ownerActive!(e) : undefined, pathBornAt, callerStartedAt,
    })
    if (!r.ok) return void res.status(400).json({ error: r.error })
    const supported = (host.copyRoots?.() ?? []).includes(dirname(r.entry.path)) && isLaneCopyName(r.entry.path.split(/[\\/]/).pop() ?? '')
    res.json({ ok: true, ...r.entry, replaced: r.replaced, cleanupSupported: supported,
      note: supported ? REGISTER_SCRATCH_NOTE : 'WARNING: this name is outside the lane/review patterns the janitor scans. Registration alone does not make it reclaimable. Make review copies directly in the system temporary folder with a name starting hw-, or with resources.laneCopy where your build lists it.' })
  })

  app.get('/api/scratch-gc', auth, async (_req, res) => {
    try {
      const report = host.service().report() ?? await host.service().scan()
      res.json(report)
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  app.post('/api/scratch-gc/scan', auth, async (_req, res) => {
    try {
      res.json(await host.service().scan())
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })
}
