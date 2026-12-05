import { readFile, mkdir, writeFile, rename } from 'fs/promises'
import { dirname } from 'path'
import type { LedgerPaneInput } from './ledger'

export interface UsagePaneStore {
  read(): Promise<LedgerPaneInput[]>
  write(panes: LedgerPaneInput[]): Promise<void>
}

/** Retain conversation attribution when a pane rotates or is removed. Only
 * the ledger's explicit identity fields are written; never a full pane. */
export function usagePaneStore(path: string): UsagePaneStore {
  return {
    async read() {
      try {
        const value: unknown = JSON.parse(await readFile(path, 'utf8'))
        if (!Array.isArray(value)) return []
        return value.filter((p): p is LedgerPaneInput => !!p && typeof p === 'object' &&
          typeof p.paneId === 'string' && typeof p.conversationId === 'string' &&
          (p.kind === 'claude' || p.kind === 'codex') &&
          (p.projectId === null || typeof p.projectId === 'string') &&
          (p.role === null || typeof p.role === 'string'))
      } catch { return [] }
    },
    async write(panes) {
      await mkdir(dirname(path), { recursive: true })
      const temp = `${path}.${process.pid}.tmp`
      await writeFile(temp, JSON.stringify(panes.map(p => ({
        paneId: p.paneId, conversationId: p.conversationId, kind: p.kind,
        projectId: p.projectId, role: p.role, accountProfileId: p.accountProfileId,
        sessionId: p.sessionId, group: p.group, displayName: p.displayName, state: 'archived',
      }))))
      await rename(temp, path)
    },
  }
}
