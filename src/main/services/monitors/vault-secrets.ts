import type { SecretStore, UseCheck } from '../secrets/store'

/**
 * 661 (a): a monitor's declared vault secrets, taken for ONE run.
 *
 * The same door as `workspace.secrets.exec`: `store.checkUse(project, names, 'exec', caller)`, so the project, the
 * grant's scope, a shared key's allow, the lock and the audit are all the store's own rules. A monitor has no pane:
 * its caller is `{ paneId: null, agent: 'monitor <name>' }`, so a secret scoped to one agent is refused. The values
 * exist only in the returned object and the child's environment; `done` writes the `use` audit line (never a value).
 * A refusal is already audited as `denied` by the store.
 *
 * Not taken: a FILE secret (587). Its private copy needs an owner that outlives Workspace (the exec watchdog), which a
 * monitor run does not have; it is refused by name.
 */
export type MonitorSecrets =
  | { ok: true; values: Record<string, string>; done(detail: string): Promise<void> }
  | { ok: false; error: string }

export type TakeMonitorSecrets = (names: string[]) => Promise<MonitorSecrets>

type Store = Pick<SecretStore, 'checkUse' | 'noteUse' | 'deny'>

/** What the human or an agent does next, by why the store refused. */
function fixFor(use: Extract<UseCheck, { ok: false }>): string {
  if (use.locked) return 'Fix: unlock the secret store (see the Secrets notice), then run the monitor again.'
  if (use.status === 404) return 'Fix: an agent in this project asks for it with workspace.secrets.request({ name, purpose }); you enter the value on its card, and the next run uses it.'
  if (use.status === 409 && /not set it yet|not allowed it|not yet allowed/.test(use.error)) return 'Fix: answer its card in Needs you (or have an agent ask with workspace.secrets.request); the next run uses it.'
  if (/scoped to the agent/.test(use.error)) return 'Fix: a monitor has no agent, so it needs a project-scoped secret: revoke this one and ask again with scope "project" (workspace.secrets.request).'
  // 661 r2: a stored secret that lacks the destination. The store's text names the exact call; it opens a click card.
  if (/was not granted for/.test(use.error)) return 'Fix: an agent in this project makes that call; you allow it on its card (no value is typed), and the next run uses it.'
  return 'Fix: see the reason above; the vault audit has the refusal.'
}

export function monitorSecretsFrom(store: Store, projectId: string, monitor: string): TakeMonitorSecrets {
  const caller = { paneId: null, agent: `monitor ${monitor}` }
  return async (names) => {
    let use: UseCheck
    try { use = await store.checkUse(projectId, names, 'exec', caller) } catch { return { ok: false, error: `vault secret not available (${names.join(', ')}): the secret store could not be read. Nothing was run.` } }
    if (!use.ok) return { ok: false, error: `vault secret not available: ${use.error}. ${fixFor(use)}` }
    const files = Object.keys(use.files)
    if (files.length) {
      const error = `${files.join(', ')} ${files.length === 1 ? 'is a file secret' : 'are file secrets'}; a monitor takes typed values only`
      await store.deny(projectId, names, caller, `monitor ${monitor} refused: ${error}`, use.auth).catch(() => undefined)
      return { ok: false, error: `vault secret not available: ${error}. Fix: declare the typed secrets it needs, or run the file's command with workspace.secrets.exec.` }
    }
    const auth = use.auth
    return { ok: true, values: use.values, done: (detail) => store.noteUse(projectId, names, caller, detail, auth) }
  }
}
