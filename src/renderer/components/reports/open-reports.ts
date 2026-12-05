/** Open (or focus) the Reports tab, optionally scoped to one project. WorkspaceLayout owns tab creation. */
export const OPEN_REPORTS_EVENT = 'workspace-open-reports'
/** An open Reports tab switches to this project scope. */
export const REPORTS_SCOPE_EVENT = 'workspace-reports-scope'

export function openReports(projectId: string | null = null): void {
  window.dispatchEvent(new CustomEvent(OPEN_REPORTS_EVENT, { detail: { projectId } }))
}
