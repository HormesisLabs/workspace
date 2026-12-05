import { eq } from 'drizzle-orm'
import { BrowserWindow } from 'electron'
import { domains, getDb } from './database'
import { setRailwayToken } from './settings'
import { FEATURES } from '../../shared/feature-flags'
import { IPC } from '../../shared/ipc-channels'
import { RAILWAY_NOT_IN_BUILD } from './railway'

export interface RailwayIds {
  railwayProjectId: string | null
  railwayServiceId: string | null
  railwayEnvironmentId: string | null
}

/**
 * RC F3 (Codex #6): the two Railway writes that never reach the gated GraphQL client (`railway.ts` `gql`): a project's
 * stored Railway ids and the Railway token. A public build refuses both before anything is written. The founder build
 * does what the API route and the IPC handlers did themselves before (they now call these).
 */
export function linkRailwayProject(domainId: string, ids: RailwayIds): { ok: true } | { ok: false; error: string } {
  if (!FEATURES.founderTools) return { ok: false, error: RAILWAY_NOT_IN_BUILD }
  getDb().update(domains).set({
    railwayProjectId: ids.railwayProjectId,
    railwayServiceId: ids.railwayServiceId,
    railwayEnvironmentId: ids.railwayEnvironmentId,
  }).where(eq(domains.id, domainId)).run()
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.DOMAINS_UPDATED)
  return { ok: true }
}

export async function setRailwayTokenFounderOnly(token: string | null): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!FEATURES.founderTools) return { ok: false, error: RAILWAY_NOT_IN_BUILD }
  await setRailwayToken(token)
  return { ok: true }
}
