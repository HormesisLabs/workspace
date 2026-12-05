import type { AgentDialog } from './agent-dialogs'

/**
 * 415: a pane on one of its CLI's setup screens that only the human can clear (Claude's "trust this folder", a sign-in),
 * as a state its SPAWNER can branch on. The human already has a Needs-you item for it (agent-dialog-notice); the lead
 * that spawned the pane read only `blocked` in its listing, and a parked reply that promised a hook delivery which
 * cannot happen on such a screen. Workspace never answers the screen and never writes Claude's trust registry.
 * Pure.
 */

export type SetupNeed = 'trust-folder' | 'sign-in' | 'accept-terms' | 'codex-update'

export interface SetupNeedFields {
  needs: SetupNeed
  /** trust-folder: the folder Claude asks about (the pane's cwd). */
  folder?: string
  /** Plain words: what is on the screen, who can clear it, and that they already know. */
  needsDetail: string
}

const cliName = (kind: string | null | undefined): string => (kind === 'codex' ? 'Codex' : 'Claude')
const HUMAN_HAS_IT = 'Only the human can clear it, and it is already on their Needs-you list. Nothing is typed into that screen; messages for this pane are held until it is gone.'

/** The setup screen this dialog is, in the spawner's terms; null for no dialog and for the screens this does not name. */
export function setupNeedOf(dialog: Pick<AgentDialog, 'kind'> | null | undefined, pane: { cwd?: string | null; kind?: string | null }): SetupNeedFields | null {
  if (dialog?.kind === 'codex-update') {
    return { needs: 'codex-update', needsDetail: `Codex is waiting on its update menu. ${HUMAN_HAS_IT}` }
  }
  if (dialog?.kind === 'trust') {
    return { needs: 'trust-folder', ...(pane.cwd ? { folder: pane.cwd } : {}), needsDetail: `${cliName(pane.kind)} is asking whether to trust ${pane.cwd ?? 'this folder'}. ${HUMAN_HAS_IT}` }
  }
  if (dialog?.kind === 'login') {
    return { needs: 'sign-in', needsDetail: `${cliName(pane.kind)} is asking the human to sign in. ${HUMAN_HAS_IT}` }
  }
  // 509: a pane started (or resumed) in a new account dir sits on Claude's consumer-terms screen.
  if (dialog?.kind === 'terms') {
    return { needs: 'accept-terms', needsDetail: `${cliName(pane.kind)} is asking the human to accept or decline its new terms. ${HUMAN_HAS_IT}` }
  }
  return null
}

function screenWords(need: SetupNeedFields): string {
  switch (need.needs) {
    case 'trust-folder': return `the "trust this folder" screen${need.folder ? ` for ${need.folder}` : ''}`
    case 'accept-terms': return 'the new-terms screen'
    case 'codex-update': return 'the Codex update menu'
    case 'sign-in': return 'a sign-in screen'
  }
}

/**
 * The note a spawner gets about its pane's setup screen. A statement, never a question: it must not be filed as an ask
 * with anyone.
 *  - 'opened': the pane landed on `need`'s screen.
 *  - 'changed' (r2): `opts.from`'s screen was replaced by `need`'s in one step (trust answered with a sign-in still
 *    pending): ONE note, and the brief is still held.
 *  - 'cleared': `need`'s screen is gone. "Its held messages are being delivered" is said only when nothing else holds
 *    the pane; with `opts.stillHeld` another screen is up and the messages stay held.
 */
export function spawnerNote(event: 'opened' | 'cleared' | 'changed', need: SetupNeedFields, pane: { name: string; paneId: string }, opts: { from?: SetupNeedFields; stillHeld?: boolean } = {}): string {
  const who = `${pane.name} (pane ${pane.paneId})`
  const what = screenWords(need)
  if (event === 'cleared') {
    return opts.stillHeld
      ? `${who} is past ${what}, but another setup screen is up in that pane, so its messages are still held. Nothing needs resending.`
      : `${who} is past ${what}. Its held messages are being delivered; nothing needs resending.`
  }
  if (event === 'changed' && opts.from) {
    return `${who}, which you started, is past ${screenWords(opts.from)} and is now waiting on ${what} (needs: ${need.needs}). ${HUMAN_HAS_IT} Its brief is still held: do not resend it and do not route around it; you are told when it clears.`
  }
  return `${who}, which you started, is waiting on ${what} (needs: ${need.needs}). ${HUMAN_HAS_IT} Do not resend its brief and do not route around it; you are told when it clears.`
}
