/**
 * The agent CLIs Workspace starts (Claude Code, Codex) are the user's own
 * installs: Workspace never installs them, it links to the vendor's page.
 *
 * `commandNotFound` recognises the shell's own answer when the CLI a pane
 * just typed isn't on PATH. It is the ground truth for "not installed": a
 * PATH lookup from main can't see a `claude` alias in ~/.zshrc (a supported
 * install method), but the pane's shell can, so we let it answer.
 *
 * Shared: main uses it on pane output; the renderer uses the names/links.
 */

export type AgentCli = 'claude' | 'codex' | 'antigravity'

export const AGENT_CLIS: Record<AgentCli, { name: string; installUrl: string }> = {
  claude: { name: 'Claude Code', installUrl: 'https://code.claude.com/docs/en/setup' },
  antigravity: { name: 'Antigravity', installUrl: 'https://antigravity.google/cli' },
  codex: { name: 'Codex CLI', installUrl: 'https://developers.openai.com/codex/cli' },
}

/** Output later than this after the agent command is not the shell's answer to it. */
export const CLI_MISSING_WINDOW_MS = 20_000

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g

/**
 * Did the shell say `binary` isn't a command? Covers the shells a Mac or
 * Linux user runs:
 *   zsh   `zsh: command not found: claude`
 *   bash  `bash: claude: command not found`
 *   sh    `sh: 1: claude: not found`
 *   fish  `fish: Unknown command: claude`
 */
export function commandNotFound(output: string, binary: AgentCli): boolean {
  const text = output.replace(ANSI, '')
  const b = (binary === 'antigravity' ? 'agy' : binary).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(
    `command not found: ${b}(?![\\w-])` +
      `|(?:^|[\\s:])${b}: (?:command )?not found` +
      `|Unknown command:? '?${b}'?(?![\\w-])`,
    'm',
  ).test(text)
}

/** The lines Workspace prints into a pane whose CLI isn't installed. */
export function cliMissingNotice(binary: AgentCli): string {
  const { name, installUrl } = AGENT_CLIS[binary]
  return (
    '\r\n\x1b[33m' +
    `Couldn't start ${name}. It isn't installed on this computer, or it isn't on your PATH.` +
    '\x1b[0m\r\n' +
    `Install it from ${installUrl} — Workspace doesn't install it for you.\r\n` +
    `Then close this pane and start the agent again.\r\n\r\n`
  )
}
