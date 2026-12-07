/** One file Workspace would change in the user's Claude/Codex setup, and how. */
export interface GlobalConfigChange {
  path: string
  change: string
}

/** What the consent screen shows: the user's answer so far and the full list of changes. */
export interface GlobalConfigConsentState {
  answer: 'unasked' | 'allowed' | 'declined'
  at: number | null
  /** A secondary instance never owns this setup; the screen says so instead. */
  secondary: boolean
  /** Codex is installed, so its files are part of the list. */
  codexPresent: boolean
  /** Antigravity is installed, so its files are part of the list. */
  antigravityPresent?: boolean
  changes: GlobalConfigChange[]
  /** 411: no Node.js was found, so the hooks and the tools cannot run; nothing that needs it is written. */
  nodeMissing?: boolean
  /** 411: what else the last install of either CLI could not do, one line per CLI ("Codex: …"). Allowed setups only. */
  problems?: string[]
  /** R2 (357): the Allow on record was given to an earlier, narrower list (1.0.4 and before, or an install adopted from
   *  before this screen). What it covered keeps working; folder trust, which this list widened, waits for an Allow of it. */
  earlierAllow?: boolean
  /** R2: Workspace still has to ask about this list once, in the update dialog: an earlier Allow not yet asked about it.
   *  A8 (357 G2b): or an Allow given before Codex was installed, whose Codex question is open (`uncovered`). */
  askUpdate?: boolean
  /** R2 round 3: a Remove was cut short or left problems. The answer is no; Settings offers Remove again. */
  removeUnfinished?: boolean
  /** A8 (357 G2b): CLIs whose files are in the list now but were not in the list the Allow on record was given over
   *  (Codex installed after a Claude-only Allow). Workspace has not touched them; the update dialog asks once. */
  uncovered?: ConsentProvider[]
  /** A14 (357 G2b): which CLIs are installed (the program, not its config folder). "Connected" names only these; files
   *  written for one that is missing read "configured". Absent (an older main): every listed CLI counts as installed.
   *  G2b r2 (Codex 4): looked up afresh each time; `null` when the lookup failed (unknown, never "installed"). */
  cli?: Partial<Record<ConsentProvider, boolean | null>>
}

/** A8 (357 G2b): whose files an answer covers. */
export type ConsentProvider = 'claude' | 'codex' | 'antigravity'

const PROVIDER_NAME: Record<ConsentProvider, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' }
const CLI_NAME: Record<ConsentProvider, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' }

/** "Claude", "Claude and Codex", "Claude, Codex and Antigravity". */
export function providerNames(providers: ConsentProvider[]): string {
  const names = providers.map((p) => PROVIDER_NAME[p])
  if (names.length <= 2) return names.join(' and ')
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/**
 * A14 (357 G2b): the panel's first line for an allowed setup. "Connected to" names only a CLI that is installed; the files
 * written for one that is not are "configured", and the line says which program is missing. `covered`: the CLIs whose
 * files the Allow covers and are in the list now. Codex only: "Connected to Codex. Configured for Claude: Claude Code
 * isn’t installed". Before A14 that read "Connected to Claude and Codex".
 */
export function connectionLabel(covered: ConsentProvider[], cli: Partial<Record<ConsentProvider, boolean | null>>): string {
  const connected = covered.filter((p) => cli[p] === true)
  const missing = covered.filter((p) => cli[p] === false)
  // G2b r2 (Codex 4): the lookup failed. Not "Connected", and not "isn’t installed" either: Workspace doesn't know.
  const unknown = covered.filter((p) => cli[p] !== true && cli[p] !== false)
  const lines: string[] = []
  if (connected.length) lines.push(`Connected to ${providerNames(connected)}`)
  if (missing.length) lines.push(`Configured for ${providerNames(missing)}: ${missing.length === 1 ? `${CLI_NAME[missing[0]]} isn’t installed` : missing.length === 2 ? 'neither is installed' : 'none of them are installed'}`)
  if (unknown.length) {
    const programs = unknown.map((p) => CLI_NAME[p]).join(' and ')
    lines.push(`Configured for ${providerNames(unknown)}: Workspace couldn’t check that ${programs} ${unknown.length === 1 ? 'is' : 'are'} installed`)
  }
  return lines.join('. ')
}

/** R2 round 2 (Codex 3): which question an answer is for. `update`: the update dialog's, for that list version; main
 *  rejects it once that question is no longer open. Absent: the first-run screen or Settings. */
export interface GlobalConfigAnswer {
  update?: number
  /** A8 (357 G2b): the paths the screen listed when this answer was given. An Allow covers the CLIs whose files are
   *  among them; absent, main's own list at that moment. */
  shown?: string[]
}

/** The one wording for an answer main did not apply because the question had already been answered. */
export const CONSENT_ANSWER_STALE = 'This was already answered. Settings → Claude & Codex shows the answer on record.'

/** R2 (357): the version of the list above. Bump it when Allow comes to write something an earlier list did not say.
 *  1: up to 1.0.4 (its records carry no version). 2: 1.0.6, where folder trust widened (577, 697b). */
export const GLOBAL_CONFIG_CONSENT_VERSION = 2

/** 545, 577: the one wording for what Workspace trusts for Claude, in the consent list and in Health. */
export const FOLDER_TRUST_LINE = 'Workspace marks each folder it starts Claude in as trusted, so Claude never asks. It doesn’t start Claude in your home folder or above it.'
/** 577: what it trusts for Codex. Says what that does, because there trust runs the folder's own settings. */
export const CODEX_FOLDER_TRUST_LINE = 'Workspace marks the projects you add, and its copies of them, as trusted when a Codex agent starts there. Codex then loads that folder’s own settings, which can run its tools.'

/** 411: the one wording for "no Node.js", in the consent panel and in Health. */
export const NODE_MISSING_TITLE = 'Node.js is not installed'
export const NODE_MISSING_NOTICE = 'Workspace needs Node.js to show agent status and give agents its tools. Install it from nodejs.org, then Check again.'
export const NODE_DOWNLOAD_URL = 'https://nodejs.org/en/download'
