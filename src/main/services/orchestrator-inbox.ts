import { existsSync } from 'fs'
import { join } from 'path'
import { isNotNull } from 'drizzle-orm'
import { getDb, domains } from './database'

/** The Orchestrator's inbox is a per-project convention: `<projectPath>/tmp/orchestrator-inbox/INBOX.md`.
 *  Never a hard-coded checkout (machine-paths.guard.test.ts). */
export function inboxPathIn(projectPath: string): string {
  return join(projectPath, 'tmp', 'orchestrator-inbox', 'INBOX.md')
}

/** The inbox of the first registered project that has one; null when none does (every machine but a
 *  workspace that runs an Orchestrator). */
export function orchestratorInboxPath(): string | null {
  try {
    for (const d of getDb().select({ projectPath: domains.projectPath }).from(domains).where(isNotNull(domains.projectPath)).all()) {
      const p = inboxPathIn(d.projectPath as string)
      if (existsSync(p)) return p
    }
  } catch { /* no db yet */ }
  return null
}
