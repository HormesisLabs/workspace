/**
 * Legacy sign-in panes (193).
 *
 * Before founder.141 a "Sign in" pane was spawned as a Claude AGENT pane:
 * `--session-id` pre-assigned, an automatic agent identity, the full agent
 * path. Since 141 it is a plain shell marked `signInFor`. Panes made by the old
 * path were never migrated: four of them ("Sign in · Claude MAX2") still sat in
 * the founder's workspace as agents, each with a conversation id that exists on
 * disk nowhere, and every account switch reported them as failures.
 *
 * At boot, a Claude pane in a `Sign in · <label>` tab whose conversation was
 * never written stops being an agent: closed when that account is signed in
 * (its sign-in is long done), otherwise turned into the sign-in shell it should
 * have been. A pane whose conversation DOES exist was used as an agent after
 * all and is left alone. Pure; the host supplies the reads.
 */
export type LegacySignInAction = { action: 'close'; profileId: string } | { action: 'convert'; signInFor?: string }

export const SIGN_IN_TITLE = /^Sign in · (.+)$/

export function legacySignInAction(
  tabTitle: string,
  leaf: { paneKind?: string; claudeSessionId?: string | null },
  deps: { profileIdByLabel(label: string): string | null; conversationOnDisk(id: string): boolean; signedIn(profileId: string): boolean },
): LegacySignInAction | null {
  if (leaf.paneKind !== 'claude') return null
  const m = SIGN_IN_TITLE.exec(tabTitle)
  if (!m) return null
  if (leaf.claudeSessionId && deps.conversationOnDisk(leaf.claudeSessionId)) return null
  const profileId = deps.profileIdByLabel(m[1])
  if (!profileId) return { action: 'convert' }
  return deps.signedIn(profileId) ? { action: 'close', profileId } : { action: 'convert', signInFor: profileId }
}
