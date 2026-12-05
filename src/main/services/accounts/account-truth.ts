import { DEFAULT_CLAUDE_ACCOUNT_ID } from '../../../shared/accounts'

/**
 * Which account a Claude pane is REALLY on (founder.149 `account-truth`).
 *
 * On installed 147 every pane reported the default account after moves and
 * imports, while several of their sessions were writing under another
 * account's config dir: the pane record's pin (`leaf.accountProfileId`) is
 * what Workspace INTENDED, not evidence of what runs. The API, chips, ledger
 * and auto-switch all read that pin.
 *
 * The truth is derived from the running session and reconciled into the pane
 * record, so a pane is never labelled with an account it isn't on:
 *
 *   1. The process: the pane's own `claude` runs with a CLAUDE_CONFIG_DIR (or
 *      none = the default). That dir is the observed account — but only on
 *      EVIDENCE that it is the pane's own conversation (its transcript lives
 *      there): a nested claude started from the pane's Bash tool inherits the
 *      pane id with another config dir and must never re-pin it (R2).
 *   2. The transcript: with no readable process, the newest copy of the
 *      pane's transcript names the config dir it is being written under.
 *   3. Neither: the pin stands, marked `pinned`.
 *
 * `observed` always wins over the pin; a disagreement is reported so the host
 * can re-pin the record and warn. Pure: the host supplies the facts.
 */

export type AccountSource = 'pinned' | 'observed'

export interface TruthPane {
  paneId: string
  sessionId: string
  /** The record's pin (implicit default when unset). */
  pinned: string
  claudeSessionId: string | null
  accountMovedAt?: number
  cwd: string | null
}

export interface TruthProcess {
  paneId: string | null
  /** CLAUDE_CONFIG_DIR of the process, or null for the default. */
  configDir: string | null
}

export interface TruthDeps {
  /** The profile whose config dir is `dir` (null config dir = the default), or null when unknown. */
  profileForDir(dir: string | null): string | null
  /** Does `<configDir>/projects/…/<claudeSessionId>.jsonl` exist? `cwd` (the pane's) names the folder to try first. */
  hasConversation(configDir: string | null, claudeSessionId: string, cwd?: string | null): boolean
  /** The config dir holding the NEWEST copy of the transcript, or null. */
  transcriptDir(pane: TruthPane): string | null
}

export interface AccountTruth {
  paneId: string
  sessionId: string
  /** The effective account: observed when there is evidence, else the pin. */
  accountProfileId: string
  accountSource: AccountSource
  pinned: string
  observed: string | null
  /** What the evidence was. */
  evidence?: 'process' | 'transcript'
  /** The pin disagrees with the evidence: the record is wrong and gets re-pinned. */
  mismatch: boolean
}

export function reconcileAccounts(panes: TruthPane[], processes: TruthProcess[], deps: TruthDeps): AccountTruth[] {
  const byPane = new Map<string, TruthProcess[]>()
  for (const p of processes) {
    if (!p.paneId) continue
    const list = byPane.get(p.paneId) ?? []
    list.push(p)
    byPane.set(p.paneId, list)
  }
  return panes.map((pane) => {
    const pinned = pane.pinned || DEFAULT_CLAUDE_ACCOUNT_ID
    let observed: string | null = null
    let evidence: AccountTruth['evidence']
    if (pane.claudeSessionId) {
      // After an explicit move, both directories contain this history. Only a live
      // process can contradict the new binding; copy mtimes cannot.
      const newestDir = pane.accountMovedAt ? null : deps.transcriptDir(pane)
      const newest = newestDir ? deps.profileForDir(newestDir) : null
      // 1. Processes of this pane whose config dir holds the pane's own conversation.
      const candidates = new Set<string>()
      for (const proc of byPane.get(pane.paneId) ?? []) {
        if (!deps.hasConversation(proc.configDir, pane.claudeSessionId, pane.cwd)) continue
        const id = deps.profileForDir(proc.configDir)
        if (id) candidates.add(id)
      }
      if (candidates.size) {
        // Two dirs can both hold the conversation after a move (the source copy
        // is frozen): a nested claude on the old dir must not win over the
        // pane's own process — the copy being written (newest) breaks the tie,
        // then the pin.
        observed = candidates.size === 1 ? [...candidates][0]
          : newest && candidates.has(newest) ? newest
          : candidates.has(pinned) ? pinned
          : [...candidates][0]
        evidence = 'process'
      } else if (newest) {
        // 2. No readable process: the newest transcript copy's config dir.
        observed = newest
        evidence = 'transcript'
      }
    }
    const effective = observed ?? pinned
    return {
      paneId: pane.paneId, sessionId: pane.sessionId,
      accountProfileId: effective,
      accountSource: observed ? 'observed' : 'pinned',
      pinned, observed,
      ...(evidence ? { evidence } : {}),
      mismatch: observed !== null && observed !== pinned,
    }
  })
}
