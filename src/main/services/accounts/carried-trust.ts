/**
 * R2 round 2 (Codex 1): the folder trust provisioning carries from the default account into a Workspace account folder
 * (`provision.ts`: the first file's seed and `carryClaudeDefaults`, which every agent start on that account runs) is
 * folder trust like any other. It is written only under an Allow of the current list, read again at every try, and each
 * key added goes into the undo ledger, so Remove takes it back. The rest of a carry (MCP registry, first-run
 * acknowledgements) is unchanged.
 *
 * `folder-trust.ts` installs this with its sources. Unset, no trust is carried. A leaf module, because `folder-trust.ts`
 * imports `provision.ts`.
 */
export interface CarriedTrustGate {
  /** The current list is allowed (`hasFolderTrustConsent`). False or a throw: carry no trust. */
  allowed(): boolean
  /** Ledger rows for the keys just added to `file`. */
  record(file: string, folders: string[]): void
}

let gate: CarriedTrustGate | null = null

export function installCarriedTrustGate(g: CarriedTrustGate | null): void {
  gate = g
}

export function carriedTrustAllowed(): boolean {
  try { return gate?.allowed() === true } catch { return false }
}

/** Never throws: the key is already written, and a ledger that cannot take the row must not undo the write's caller. */
export function recordCarriedTrust(file: string, folders: string[], warn: (message: string) => void): void {
  if (!folders.length || !gate) return
  try { gate.record(file, folders) } catch (err) { warn(`carried trust in ${file} not recorded for undo: ${err instanceof Error ? err.message : String(err)}`) }
}
