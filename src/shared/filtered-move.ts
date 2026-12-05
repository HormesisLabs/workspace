/** One selection contract for Accounts and MCP. Empty fields mean all; model accepts a family or * glob. */
export interface MoveFilter { model?: string; provider?: 'claude' | 'codex'; project?: string; group?: string; role?: string; state?: string; account?: string }
export interface MoveCandidate {
  paneId: string; name: string; provider: 'claude' | 'codex'; model: string | null
  project: string; projectName: string; group: string; role: string; state: string
  account: string; accountAliases?: string[]; accountLabel: string; reason?: string
}
export interface MoveTarget { id: string; label: string; weekLeft: number | null; fiveHourLeft: number | null; stale: boolean; reason?: string }
export type MoveStatus = 'pending' | 'moving' | 'waiting' | 'moved' | 'failed' | 'cancelled' | 'undone' | 'skipped' | 'undo-waiting'
export interface MoveOutcome { paneId: string; name: string; from: string; to: string; status: MoveStatus; detail?: string }
export interface FilteredMoveBatch { id: string; target: string; rows: MoveOutcome[]; undoing: boolean; busy: boolean }
export type FilteredMoveResult = { ok: true; batch: FilteredMoveBatch } | { ok: false; error: string }
export interface FilteredMovePreview { panes: MoveCandidate[]; targets: MoveTarget[] }
export const FILTERED_MOVE_IPC = { preview: 'accounts:filtered-preview', start: 'accounts:filtered-start', status: 'accounts:filtered-status', undo: 'accounts:filtered-undo' } as const

export function parseMoveFilter(value: unknown): MoveFilter {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('filter must be an object')
  const keys = ['model','provider','project','group','role','state','account']
  for (const [key, v] of Object.entries(value)) {
    if (!keys.includes(key) || typeof v !== 'string' || v.length > 128) throw new Error(`Invalid filter field: ${key}`)
    if (key === 'provider' && !['', 'claude','codex'].includes(v)) throw new Error('provider must be claude or codex')
  }
  return value as MoveFilter
}
export function matchesMoveFilter(p: MoveCandidate, f: MoveFilter): boolean {
  const eq = (a: string, b?: string) => !b?.trim() || a.toLowerCase() === b.trim().toLowerCase()
  if (f.model?.trim()) {
    const model = p.model?.toLowerCase(); if (!model) return false
    const pattern = f.model.trim().toLowerCase()
    if (pattern.includes('*')) {
      const re = new RegExp('^' + pattern.split('*').map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$')
      if (!re.test(model)) return false
    } else if (model !== pattern && !model.split(/[-_:/]/).includes(pattern)) return false
  }
  return eq(p.provider, f.provider) && (eq(p.project, f.project) || eq(p.projectName, f.project)) && eq(p.group, f.group) && eq(p.role, f.role) && eq(p.state, f.state) && (eq(p.account, f.account) || eq(p.accountLabel, f.account) || !!p.accountAliases?.some(a => eq(a, f.account)))
}
