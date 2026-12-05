import { homedir } from 'os'
import { join } from 'path'

/**
 * Single source of truth for WHERE Claude Code reads its config in the
 * panes this app spawns. Two modules depend on this agreeing:
 *
 *   - `claude-config.ts` WRITES the `hormesis-workspace` MCP entry into
 *     the `.claude.json` returned by `claudeMcpJsonPath()`.
 *   - `pty-manager.ts` SETS `CLAUDE_CONFIG_DIR` (to `claudeConfigDir()`)
 *     on every pane, which is what Claude Code READS that entry through.
 *
 * They MUST resolve to the same file. A past drift wrote the server into
 * `~/.claude.json` while Windows panes — pinned to `CLAUDE_CONFIG_DIR=
 * ~/.claude` — read `~/.claude/.claude.json`, so no `workspace.*` tools
 * ever loaded in a pane. Keeping both derivations here prevents a repeat.
 *
 * Why Windows pins the dir at all: the app is frequently launched from
 * Git Bash, which leaks a POSIX HOME. Claude Code resolves its config dir
 * from HOME when set, so a spawned `claude` looked in the wrong place and
 * sat at login even though the user was signed in. Pinning
 * CLAUDE_CONFIG_DIR to the real Windows profile's `~/.claude` (os.homedir
 * = USERPROFILE, ignores HOME) makes panes reuse the existing auth.
 */

/** The directory to pin `CLAUDE_CONFIG_DIR` to for spawned panes, or
 *  `null` to leave Claude Code's default (macOS/Linux, where HOME is
 *  trustworthy and the config lives at `~/.claude.json`). */
export function claudeConfigDir(): string | null {
  return process.platform === 'win32' ? join(homedir(), '.claude') : null
}

/** Absolute path to the `.claude.json` Claude Code actually reads its MCP
 *  server registry from, honoring the pinned `CLAUDE_CONFIG_DIR`. When a
 *  config dir is pinned the file is `<dir>/.claude.json`; otherwise it is
 *  Claude Code's default `~/.claude.json`. */
export function claudeMcpJsonPath(): string {
  const dir = claudeConfigDir()
  return dir ? join(dir, '.claude.json') : join(homedir(), '.claude.json')
}
