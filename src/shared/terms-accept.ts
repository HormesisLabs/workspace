/**
 * 519: the human's own answer to Claude's consumer-terms screen (main: services/terms-accept*.ts). The human chooses
 * "Help improve our AI models" each time (the founder, card v3, 28 Oct: "one should be able to choose training on or
 * off"): every button names its choice, side by side, none of them a default; the standing setting has a required
 * choice with nothing preselected.
 * The buttons are sender-checked toast actions (only the app window's own frame runs them) and the setting is an IPC of
 * the app window only: no API route and no MCP tool reaches any of it.
 */

/** "Help improve our AI models", as the screen names its two options. */
export type TermsTraining = 'ON' | 'OFF'
export const isTermsTraining = (v: unknown): v is TermsTraining => v === 'ON' || v === 'OFF'
const word = (t: TermsTraining): string => (t === 'ON' ? 'on' : 'off')

/** + choice + ':' + encodeURIComponent(PTY session id): accept that pane's terms with that choice. */
export const TERMS_ACCEPT_ACTION = 'terms:accept:'
/** + choice: every pane on the terms screen, one at a time, stopping at the first that is not as expected. */
export const TERMS_ACCEPT_ALL_ACTION = 'terms:accept-all:'
export const termsAcceptAction = (sessionId: string, t: TermsTraining): string => `${TERMS_ACCEPT_ACTION}${t}:${encodeURIComponent(sessionId)}`
export const termsAcceptAllAction = (t: TermsTraining): string => `${TERMS_ACCEPT_ALL_ACTION}${t}`
export const termsAcceptLabel = (t: TermsTraining): string => `Accept, training ${word(t)}`
export const termsAcceptAllLabel = (count: number, t: TermsTraining): string => `All ${count}, training ${word(t)}`
/** What a choice does, said where he decides (the button's tooltip, the setting's confirmation). */
export const termsAcceptHow = (t: TermsTraining): string => `Workspace picks "Help improve our AI models: ${t}", checks the screen shows ${t}, then accepts.`

/** The choice (and pane) an action names; null for anything else, so an action without a choice is never run. */
export function parseTermsAction(action: string): { all: boolean; training: TermsTraining; sessionId: string | null } | null {
  const all = action.startsWith(TERMS_ACCEPT_ALL_ACTION)
  const rest = all ? action.slice(TERMS_ACCEPT_ALL_ACTION.length) : action.startsWith(TERMS_ACCEPT_ACTION) ? action.slice(TERMS_ACCEPT_ACTION.length) : null
  if (rest === null) return null
  const [training, ...pane] = rest.split(':')
  if (!isTermsTraining(training)) return null
  if (all) return pane.length ? null : { all, training, sessionId: null }
  if (pane.length !== 1 || !pane[0]) return null
  try { return { all, training, sessionId: decodeURIComponent(pane[0]) } } catch { return null }
}

/** Settings → Accounts: founder-only, OFF by default; `training` is chosen by him (null until then), and the setting
 *  cannot be on without it. */
export interface TermsAutoSettings { enabled: boolean; training: TermsTraining | null; changedAt: number | null }
export const TERMS_AUTO_DEFAULTS: TermsAutoSettings = { enabled: false, training: null, changedAt: null }
export const TERMS_AUTO_IPC = { get: 'accounts:terms-auto:get', set: 'accounts:terms-auto:set' } as const
export const TERMS_AUTO_LABEL = 'Accept new Claude terms automatically'
