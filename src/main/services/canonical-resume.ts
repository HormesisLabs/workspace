/** Exact provider-root identity, never cwd/title/ancestry or shell inference. */
export type ResumeProvider = 'claude' | 'codex' | 'antigravity'
export interface ResumeIntent { provider: ResumeProvider; root: string }
export interface ResumeCandidate {
  paneId: string; tabId: string; sessionId: string
  explicitIdentity: boolean; claimedRole: boolean; occupied: boolean
}
export class ResumeConflict extends Error {
  readonly code = 'provider-root-conflict'
  constructor(message: string, readonly candidates: ResumeCandidate[] = []) { super(message) }
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const rootKey = (intent: ResumeIntent): string => `${intent.provider}:${intent.root.toLowerCase()}`

/** Compatibility for exactly the two previously documented simple invocations.
 * Compound commands, flags, quoting and fork commands are NOT parsed/re-written. */
export function simpleResumeIntent(command?: string): ResumeIntent | null {
  const m = command?.trim().match(/^(claude --resume|codex resume|agy --conversation) ([0-9a-f-]{36})$/i)
  return m && UUID.test(m[2]) ? { provider: m[1].toLowerCase().startsWith('claude') ? 'claude' : m[1].toLowerCase().startsWith('agy') ? 'antigravity' : 'codex', root: m[2].toLowerCase() } : null
}
export function requestedResume(kind: string, root: unknown, command?: string): ResumeIntent | null {
  if (root === undefined) {
    const intent = simpleResumeIntent(command)
    if (intent && kind !== intent.provider) throw new ResumeConflict('Resume provider differs from pane kind')
    return intent
  }
  if ((kind !== 'claude' && kind !== 'codex' && kind !== 'antigravity') || typeof root !== 'string' || !UUID.test(root)) throw new ResumeConflict('resumeSessionId requires a Claude or Codex pane and an exact provider session UUID')
  const intent: ResumeIntent = { provider: kind, root: root.toLowerCase() }
  if (command !== undefined && rootKey(simpleResumeIntent(command) ?? { provider: kind, root: '' }) !== rootKey(intent)) throw new ResumeConflict('Use resumeSessionId without a custom autoCommand; conflicting or compound resume commands are not interpreted')
  return intent
}
export function resumeCommand(intent: ResumeIntent): string {
  return intent.provider === 'claude' ? `claude --resume ${intent.root}` : intent.provider === 'antigravity' ? `agy --conversation ${intent.root}` : `codex resume ${intent.root}`
}
export function canonicalCandidate(candidates: ResumeCandidate[]): ResumeCandidate | null {
  if (!candidates.length) return null
  const preferred = candidates.filter(c => c.explicitIdentity || c.claimedRole)
  const pool = preferred.length ? preferred : candidates
  if (pool.length !== 1) throw new ResumeConflict('Ambiguous provider root; reconcile these pane records explicitly', candidates)
  const canonical = pool[0]
  if (candidates.some(c => c.paneId !== canonical.paneId && c.occupied)) throw new ResumeConflict('Another pane owns a live or deferred writer for this provider root; canonical identity was not transferred', candidates)
  return canonical
}

/** Reservations include deferred starts and survive kill requests until onExit.
 * This closes the pre-tab-binding gap and the asynchronous process-exit gap. */
export class ProviderRootWriters {
  private holders = new Map<string, string>()
  claim(intent: ResumeIntent, sessionId: string): void {
    const key = rootKey(intent), holder = this.holders.get(key)
    if (holder && holder !== sessionId) throw new ResumeConflict(`Provider root already has a writer reservation (${holder})`)
    this.holders.set(key, sessionId)
  }
  release(sessionId: string): void {
    for (const [key, holder] of this.holders) if (holder === sessionId) this.holders.delete(key)
  }
}
