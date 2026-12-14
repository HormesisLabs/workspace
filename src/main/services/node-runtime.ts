import { isAbsolute } from 'path'

/**
 * 411: is there a Node.js that Workspace's hooks and tools can run with?
 *
 * The hook commands, the MCP entry, the statusLine and Codex's notify all run a script with Node. Claude Code's own
 * installer ships one binary and no Node, so a new user may have none. Until 411 the installers then wrote a bare
 * `node` and reported success: every hook exited 127, the tools never started, and nothing said so.
 *
 * Now an installer that finds no Node writes nothing. Each installer records here, for the user's own setup, how its
 * last run ended: without Node (its entries are absent or no longer run), or with some other failure. The consent
 * panel and Health read the two records together, so one CLI's working entries never hide the other's.
 */
export type SetupProvider = 'claude' | 'codex' | 'antigravity'
interface Outcome { nodeMissing: boolean; problem: string | null }

const outcomes: Record<SetupProvider, Outcome> = {
  claude: { nodeMissing: false, problem: null },
  codex: { nodeMissing: false, problem: null },
  antigravity: { nodeMissing: false, problem: null },
}
let missingSince: number | null = null

/** A resolved Node command is usable only when it is an absolute path (the resolver's last resort is a bare `node`). */
export function isUsableNode(command: string): boolean {
  return isAbsolute(command)
}

/**
 * How an install into the user's own Claude, Codex or Antigravity setup ended. `nodeMissing`: its entries could not be written, or
 * the ones there no longer run, for want of Node. `problem`: any other failure, in the installer's own words.
 */
export function noteSetupOutcome(provider: SetupProvider, outcome: { nodeMissing: boolean; problem?: string | null }, now = Date.now()): void {
  outcomes[provider] = { nodeMissing: outcome.nodeMissing, problem: outcome.problem ?? null }
  if (!outcomes.claude.nodeMissing && !outcomes.codex.nodeMissing && !outcomes.antigravity.nodeMissing) missingSince = null
  else missingSince ??= now
}

/** Since when any CLI's setup has been blocked on a missing Node, or null when none is. */
export function nodeMissingSince(): number | null {
  return missingSince
}

/** The other failures of the last installs, one line per CLI, for the panel and Health. */
export function setupProblems(): string[] {
  const out: string[] = []
  if (outcomes.claude.problem) out.push(`Claude: ${outcomes.claude.problem}`)
  if (outcomes.codex.problem) out.push(`Codex: ${outcomes.codex.problem}`)
  if (outcomes.antigravity.problem) out.push(`Antigravity: ${outcomes.antigravity.problem}`)
  return out
}

/** Test seam; also run by Remove (nothing of Workspace is left to be blocked). */
export function _resetNodeRuntimeForTests(): void {
  outcomes.claude = { nodeMissing: false, problem: null }
  outcomes.codex = { nodeMissing: false, problem: null }
  outcomes.antigravity = { nodeMissing: false, problem: null }
  missingSince = null
}
export const clearSetupOutcomes = _resetNodeRuntimeForTests
