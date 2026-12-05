import { validSecretName, SECRET_ENTER_ACTION } from './secrets'

/**
 * 433 (founder, 15 Oct: the agent's `workspace.secrets.request` for the four HW_R2_* names reached him as an ordinary
 * "asks: …" item whose Open went to her terminal): a secret request is answered in the masked dialog
 * (SecretPrompt), never in a pane. Main raises it as a notice whose actions are `secrets:enter:<id>` and
 * `secrets:decline:<id>` (main/services/secrets/host.ts raiseSecretCard); this reads that card, and every surface that
 * lists it (the Work rail and panel, the map's and the sidebar's Needs-you badges, Pulse, the banner) sends the action
 * back to main through renderer/lib/secret-ask.ts, which opens the dialog. Pure, shared, so main's test pins the
 * contract on the real card. Only the request id and the toast travel here: a value never does.
 */
export interface SecretAsk { toastId: string; requestId: string; rotate: boolean }

/** The secret request a notice stands for, from its own "Enter secret…" action; else undefined. */
export function secretAskOf(notice: { id: string; title?: string; actions?: ReadonlyArray<{ action: string }> }): SecretAsk | undefined {
  const enter = notice.actions?.find(a => a.action.startsWith(SECRET_ENTER_ACTION))
  const requestId = enter?.action.slice(SECRET_ENTER_ACTION.length)
  if (!requestId) return undefined
  return { toastId: notice.id, requestId, rotate: /^New value for /.test(notice.title ?? '') }
}

/** "Secret for HW_R2_BUCKET · HormesisLabs" → { name: 'HW_R2_BUCKET', project: 'HormesisLabs' }: the row's task names the
 *  secret once, exactly (a markdown cleaner would eat its underscores). The name is checked against the store's rule. */
export function secretAskTask(title: string | undefined): { name: string; project?: string } | undefined {
  // 439: "Shared key for NAME · Project" is a shared key's allow card (the same contract, no value asked).
  // 661: "New use for NAME · Project" is a stored secret's grant card (one more destination; no value asked).
  const m = /^(?:Secret for|New value for|Shared key for|New use for) (\S+)(?: · (.+))?$/.exec(title ?? '')
  if (!m || !validSecretName(m[1])) return undefined
  return { name: m[1], ...(m[2] ? { project: m[2] } : {}) }
}
