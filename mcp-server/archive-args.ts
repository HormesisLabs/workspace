/**
 * 527 (BirdBite, 29 Oct): `workspace.agents.archive({ paneId })` read only `paneIds`, so the named pane was dropped and
 * the call ran the global dry-run preview ("Nothing to archive"). `paneId` is now read as `[paneId]`, and every other
 * key the tool does not take refuses the call, naming it: a named target never falls back to the global plan.
 */

export type ArchiveBody = { dryRun: boolean; paneIds?: string[]; planId?: unknown; projectId?: unknown; overrideKeep?: unknown; reason?: unknown; keepUndelivered?: unknown }
export type ArchiveArgs = { ok: true; body: ArchiveBody } | { ok: false; error: string; code: 'unknown-argument' | 'bad-argument' }

const bad = (error: string): ArchiveArgs => ({ ok: false, code: 'bad-argument', error: `${error}: nothing was archived or previewed.` })

export function archiveArgs(args: Record<string, unknown>, accepted: readonly string[]): ArchiveArgs {
  const unknown = Object.keys(args).filter((k) => args[k] !== undefined && !accepted.includes(k)).sort()
  if (unknown.length) return { ok: false, code: 'unknown-argument', error: `agents.archive does not take ${unknown.join(', ')}: nothing was archived or previewed. It takes: ${[...accepted].sort().join(', ')}.` }
  const { paneId, paneIds, planId, projectId } = args
  if (paneId !== undefined && (typeof paneId !== 'string' || !paneId.trim())) return bad('paneId must be one pane id (a string)')
  if (paneIds !== undefined && !(Array.isArray(paneIds) && paneIds.length && paneIds.every((id) => typeof id === 'string'))) {
    return bad('paneIds must be a non-empty string[] (omit it for the archive-policy preview)')
  }
  const ids = [...new Set([...(typeof paneId === 'string' ? [paneId.trim()] : []), ...((paneIds as string[] | undefined) ?? [])])]
  return {
    ok: true,
    body: {
      dryRun: args.dryRun === false ? false : true,
      ...(ids.length ? { paneIds: ids } : {}),
      ...(planId !== undefined ? { planId } : {}),
      ...(projectId !== undefined ? { projectId } : {}),
      ...(args.keepUndelivered !== undefined ? { keepUndelivered: args.keepUndelivered } : {}),
      ...(args.overrideKeep !== undefined ? { overrideKeep: args.overrideKeep } : {}),
      ...(args.reason !== undefined ? { reason: args.reason } : {}),
    },
  }
}
