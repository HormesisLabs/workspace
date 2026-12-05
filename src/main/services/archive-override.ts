import { getLogger } from './logger'
import { isLeadPane } from './lead-ownership'
import type { KeepWaiver } from './pane-archive-host'
import { tabStore } from './tab-store'

/**
 * 571: `archive({ paneIds, overrideKeep: 'unstaged-work', reason })`, a lead's way past dirt on a checkout that is never
 * clean. Archiving moves no file, so the only thing this gives up is the pane's own view of a tree others share. It yields
 * that one keep, on panes idle past the limit: a draft in the composer and every other keep still hold.
 */
export const OVERRIDE_IDLE_MS = 6 * 3_600_000
const REASON_MAX = 300

const logger = getLogger('pane-archive')

export type ArchiveOverride = { ok: true; waive?: KeepWaiver; keepUndelivered?: boolean } | { ok: false; status: 400 | 403; error: string }

export function archiveOverride(
  body: { overrideKeep?: unknown; reason?: unknown; dryRun?: unknown; keepUndelivered?: unknown; paneIds?: unknown; planId?: unknown },
  callerSessionId: string | null | undefined,
  isLead: (sessionId: string) => boolean = callerIsLead,
): ArchiveOverride {
  if (body.keepUndelivered !== undefined && typeof body.keepUndelivered !== 'boolean') return { ok: false, status: 400, error: 'keepUndelivered must be boolean' }
  if (body.keepUndelivered === true) {
    if (!Array.isArray(body.paneIds) || !body.paneIds.length || body.planId !== undefined) return { ok: false, status: 400, error: 'keepUndelivered requires named paneIds and no planId' }
    if (body.overrideKeep !== undefined) return { ok: false, status: 400, error: 'keepUndelivered cannot combine with another override' }
    if (!callerSessionId || !isLead(callerSessionId)) return { ok: false, status: 403, error: 'keepUndelivered is for a lead pane' }
    return { ok: true, keepUndelivered: true, waive: k => k.code === 'pending-messages' }
  }
  if (body.overrideKeep === undefined) return { ok: true }
  if (body.overrideKeep !== 'unstaged-work') return { ok: false, status: 400, error: "overrideKeep takes only 'unstaged-work'" }
  const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
  if (!reason || reason.length > REASON_MAX) return { ok: false, status: 400, error: `overrideKeep needs a reason (1 to ${REASON_MAX} characters)` }
  if (!callerSessionId || !isLead(callerSessionId)) return { ok: false, status: 403, error: 'overrideKeep is for a lead pane' }
  if (body.dryRun === false) logger.info(`[archive] override unstaged-work by ${callerSessionId}: ${reason}`)
  return { ok: true, waive: (k, pane) => k.code === 'unstaged-work' && pane.idleMs >= OVERRIDE_IDLE_MS }
}

function callerIsLead(sessionId: string): boolean {
  const paneId = tabStore.findPaneBySessionId(sessionId)?.leaf.id
  return !!paneId && isLeadPane(paneId)
}
