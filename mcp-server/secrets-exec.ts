import { randomUUID } from 'node:crypto'

type Api = (path: string, init?: RequestInit) => Promise<unknown>
/** Submission and transport status are not command exit status. Never retry a
 * side-effecting command automatically after losing its HTTP acknowledgement. */
export async function submitSecretExec(api: Api, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  const runId = args.runId ?? randomUUID()
  try {
    return await api('/api/secrets/exec', { method: 'POST', body: JSON.stringify({ ...args, runId }), signal })
  } catch (error) {
    // These responses are explicit validation/authorization refusals before
    // execution. A network error or 5xx can arrive after a command started.
    if (error instanceof Error && /^HTTP (400|401|403|404)\b/.test(error.message)) {
      return { runId, state: 'not-started', error: error.message }
    }
    if (error instanceof Error && /^HTTP 409\b/.test(error.message)) {
      return { runId, state: 'unknown', requestRejected: true, error: error.message,
        message: 'This request was refused. The runId may identify an earlier command; poll its status before retrying.' }
    }
    return { runId, state: 'unknown', statusUnavailable: true,
      message: 'Submission status unavailable. The command may be running or finished. Do not repeat it. Poll workspace.secrets.execStatus with this runId when Workspace is reachable.' }
  }
}

export async function secretExecStatus(api: Api, runId: string, signal?: AbortSignal): Promise<unknown> {
  try { return await api(`/api/secrets/exec/${encodeURIComponent(runId)}`, { signal }) }
  catch {
    return { runId, state: 'unknown', statusUnavailable: true,
      message: 'Run status unavailable. This does not mean the command failed. Do not repeat it; poll again when Workspace is reachable from the original pane and project.' }
  }
}
