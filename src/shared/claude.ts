/**
 * Claude CLI helpers shared between main (restore-spawn / theme-at-trigger)
 * and the renderer (every other callsite that spawns a Claude pane). One
 * source of truth for the `--settings` JSON shape — the prior duplication
 * across TerminalGrid / KanbanView / TasksPanel / WorkPanel / WorkspaceLayout
 * / ActiveAgentsPill drifted: only some callers actually appended the theme
 * flag, so opening a Claude pane via "split" / "▶ Assign Claude" / etc.
 * silently used Claude's stored global theme instead of the app's.
 */

export type ColorScheme = 'light' | 'dark'

/** Shell family the spawn command will be typed into. They quote differently,
 *  so the theme-injection fragments must be built per-family or they break in
 *  the wrong shell: cmd.exe chokes on a `VAR=value cmd` inline prefix and on
 *  single-quoted JSON. 'win' = Windows cmd.exe (the default COMSPEC);
 *  'posix' = bash / zsh / sh. */
export type ShellKind = 'win' | 'posix'

/** Best-effort detection of the shell family the spawned PTY uses. Works in
 *  both main (Node's `process.platform`) and the renderer (no `process` under
 *  contextIsolation, so sniff the Chromium UA). */
export function currentShellKind(): ShellKind {
  if (typeof process !== 'undefined' && process.platform) {
    return process.platform === 'win32' ? 'win' : 'posix'
  }
  if (typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent)) return 'win'
  return 'posix'
}

/**
 * Quote an arbitrary (possibly UNTRUSTED) string as a SINGLE argument on the
 * spawn line typed into the user's interactive shell. Shell-aware because the
 * autoCommand can target cmd.exe on Windows, where POSIX single-quoting does
 * nothing (the quotes are literal) — leaving e.g. a GitHub issue title like
 * `x & calc &` free to inject. Use this wherever a prompt built from untrusted
 * content (issue body/title, task text) becomes a CLI arg.
 */
export function shellQuote(s: string, shell: ShellKind = currentShellKind()): string {
  if (shell === 'win') {
    // cmd.exe has no robust general-purpose argument quoting. Wrap in double
    // quotes, escape embedded double quotes (""), and NEUTRALISE the chars that
    // break out of / expand inside a double-quoted token on the interactive
    // command line: % and ! (variable / delayed expansion) plus ASCII control
    // chars (incl. newlines). Trades a few rare literal chars for the guarantee
    // that untrusted text can't break out of the argument.
    const safe = s
      .replace(/[\x00-\x1f]/g, ' ')
      .replace(/[%!]/g, ' ')
      // 549 (#73): a backslash run before an embedded quote is doubled too, or the CRT reads `\"` as a literal
      // quote, eats the backslash and ends the quoting early (`a\" b` arrived as two arguments). The quote itself
      // stays `""`: cmd.exe still sees an even number of quotes, so nothing after it leaves cmd's quoting.
      .replace(/(\\*)"/g, '$1$1""')
      // Double a trailing run of backslashes so the closing quote we append
      // below isn't turned into a literal `\"` by the target's CRT argv parser
      // — a Windows path value ending in `\` otherwise eats the closing quote.
      .replace(/(\\+)$/, '$1$1')
    return `"${safe}"`
  }
  // POSIX: single-quote, escaping any embedded single quote. Lossless and safe.
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/**
 * `COLORFGBG` value for a scheme. The de-facto convention: "fg;bg" where the
 * bg index decides light vs dark — 15 (white) reads as light, 0 (black) reads
 * as dark. Vim, delta, bat, Claude Code's auto theme detection all read this.
 */
export function colorfgbgFor(scheme: ColorScheme): string {
  return scheme === 'light' ? '0;15' : '15;0'
}

/** A shell env-var prefix that forces COLORFGBG for just the next command on
 *  this line. Used to inject the *current* theme into a `claude` invocation
 *  even though the PTY's inherited shell env was baked at spawn time (before
 *  the renderer had reported the real theme). This is the path that survives
 *  `--resume`, which silently ignores `--settings`.
 *  Empty on Windows: cmd.exe has no `VAR=value cmd` inline-prefix syntax (it
 *  tries to run a program literally named `COLORFGBG="…"`), and COLORFGBG is a
 *  *nix terminal convention Windows doesn't set — theme there rides on --settings. */
export function claudeEnvPrefix(scheme: ColorScheme, shell: ShellKind = currentShellKind()): string {
  if (shell === 'win') return ''
  return `COLORFGBG="${colorfgbgFor(scheme)}"`
}

/**
 * A `--settings` flag that forces Claude's theme for THIS session only — it
 * doesn't touch the user's global ~/.claude/settings.json. Quoted so it
 * survives being typed into the user's interactive shell unchanged.
 * POSIX uses single-quoted JSON; cmd.exe needs double-quotes with escaped
 * inner quotes (verified: `"{\"theme\":\"dark\"}"` arrives as {"theme":"dark"},
 * whereas single-quoted JSON arrives as the literal '{theme:dark}').
 * NOTE: empirically silently DROPPED when paired with `--resume <id>` — for
 * resumed sessions Claude reads its theme from the recorded transcript and/or
 * COLORFGBG env. On POSIX, use this AND the env prefix together.
 */
export function claudeThemeFlag(scheme: ColorScheme, shell: ShellKind = currentShellKind()): string {
  if (shell === 'win') return `--settings "{\\"theme\\":\\"${scheme}\\"}"`
  return `--settings '{"theme":"${scheme}"}'`
}

/** Short HW-aware prompt appended to every claude session HW spawns.
 *  Always-on guidance (doesn't depend on the skill description matching
 *  the user's wording). Kept to ~80 tokens — anything heavier compounds
 *  on every turn. The skill carries the deep docs; this is the nudge.
 *  Typed into the shell inside double quotes: no ", $, backtick or ! (zsh history). */
export const CLAUDE_HW_SPAWN_PROMPT =
  "You're running inside Hormesis Workspace. When you produce or locate a file the user should see, call workspace.layout.openPreview instead of printing the path. Use workspace.toast only for an outcome the human must notice, never routine status. If you hit something only a human can do (a decision, a secret, a real-world action, sign-off), call workspace.tasks.escalate instead of just stopping. Delegate substantial work to visible Workspace panes (workspace.openClaudePane), never to your built-in subagent tool. How to work here: workspace.guide."

/** Shell-safe flag for the spawn line. Uses double-quoted single-line
 *  string — no embedded $, backtick, or quote chars in the prompt, so
 *  this stays trivially escapable. */
/**
 * MIGRATION-ONLY heuristic: does this persisted title look like the shell's
 * preexec echo of a launch command? Used once at boot to repair rows damaged
 * BEFORE the ownership gate existed — the live path never content-sniffs
 * (see tabStore.renameTab). Deliberately narrow: the binary name followed by
 * a FLAG or `resume`/end-of-string, so a real title that merely mentions the
 * word ("claude api integration") is untouchable even here.
 */
export function isLaunchCommandTitle(title: string): boolean {
  return /^\s*(claude|codex)(\s+resume\b|\s+--?[\w-]+|\s*$)/.test(title)
}

export function claudeSpawnPromptFlag(): string {
  return `--append-system-prompt ${JSON.stringify(CLAUDE_HW_SPAWN_PROMPT)}`
}

/**
 * The launch line main types for a Claude pane, built ONCE (first run polish):
 * several renderer paths already bake in the env prefix and the theme flag
 * (buildClaudeCommand, resume commands), and main used to add both again at
 * trigger time, so a stranger's first pane read `COLORFGBG=… COLORFGBG=…
 * claude … --settings … --settings …`. Whatever the command already carries of
 * ours is taken out, then each part is added exactly once.
 */
export interface ClaudeLaunchParts { prefix: string; theme: string; prompt: string }

/** The parts for `scheme` on this shell (claudeEnvPrefix, claudeThemeFlag, claudeSpawnPromptFlag). */
export function claudeLaunchParts(scheme: ColorScheme, shell: ShellKind = currentShellKind()): ClaudeLaunchParts {
  return { prefix: claudeEnvPrefix(scheme, shell), theme: claudeThemeFlag(scheme, shell), prompt: claudeSpawnPromptFlag() }
}

export function prepareClaudeLaunch(command: string, parts: ClaudeLaunchParts): string {
  let core = command
    .replace(/^(?:COLORFGBG="[^"]*"\s+)+/, '')
    .replace(/\s--settings (?:'\{"theme":"(?:light|dark)"\}'|"\{\\"theme\\":\\"(?:light|dark)\\"\}")/g, '')
  for (const prompt of new Set([claudeSpawnPromptFlag(), parts.prompt].filter(Boolean))) core = core.split(` ${prompt}`).join('')
  return [parts.prefix, core.trim(), parts.theme, parts.prompt].filter(Boolean).join(' ')
}

/** What a fresh agent start types first on macOS/Linux: home the cursor, clear
 *  the screen AND the scrollback, so the internal launch line the shell just
 *  echoed (env prefix, flags, the appended system prompt) is gone before the
 *  agent paints. The title filter (TerminalGrid) skips titles that start with it. */
export const CLEAN_START_PREFIX = "printf '\\033[H\\033[2J\\033[3J';"

/** `command` behind the clean-start prefix; unchanged on Windows (cmd.exe has no printf). */
export function withCleanStart(command: string, shell: ShellKind = currentShellKind()): string {
  return shell === 'win' ? command : `${CLEAN_START_PREFIX} ${command}`
}

/** Does this launch line resume/continue an existing conversation (whose screen is worth keeping)? */
export function isResumeLaunch(command: string): boolean {
  const unquoted = command.replace(/'[^']*'/g, ' ').replace(/"[^"]*"/g, ' ')
  return /(^|\s)(--resume|--continue|-c|resume|--from-pr)(\s|=|$)/.test(unquoted)
}

/** `claude` with the env prefix + theme flag together — the canonical "start
 *  Claude with app-matched theme" command. Env prefix is what makes it work
 *  on --resume; the --settings flag covers the fresh-spawn case where it's
 *  honored. Belt and suspenders. */
export function buildClaudeCommand(scheme: ColorScheme, shell: ShellKind = currentShellKind()): string {
  const prefix = claudeEnvPrefix(scheme, shell)
  return `${prefix ? `${prefix} ` : ''}claude ${claudeThemeFlag(scheme, shell)}`
}

/**
 * True when `cmd` starts a FRESH claude conversation — i.e. it invokes
 * `claude` but doesn't already resume/continue/assign a session. These are
 * the commands we want to stamp with `--session-id <uuid>` so HW owns the
 * id up-front instead of trying to detect it later (detection via lsof
 * broke when claude ≥2.1.x stopped holding the .jsonl open, which caused
 * restored split panes to fall back to `--continue` and collide).
 *
 * Matches the `claude` token at a word boundary so it doesn't fire on
 * paths like `/usr/bin/claude-wrapper` or substrings. SSH / codex / shell
 * commands return false.
 */
export function isFreshClaudeStart(cmd: string | undefined): boolean {
  if (!cmd) return false
  if (!/(^|\s|;)claude(\s|$)/.test(cmd)) return false
  // Strip quoted spans (the shell-quoted user/issue/task prompt) BEFORE looking
  // for resume/continue flags. Otherwise a prompt whose text merely contains
  // e.g. "-c" ("Fix gcc -c build") would suppress --session-id injection and
  // drop the pane onto the fragile lsof detection path. We then require each
  // exclusion flag to appear as a standalone argv token (start/space … space/
  // =/end), not a substring-anywhere.
  const unquoted = cmd.replace(/'[^']*'/g, ' ').replace(/"[^"]*"/g, ' ')
  if (/(^|\s)(--resume|--continue|-c|--session-id|--from-pr)(\s|=|$)/.test(unquoted)) return false
  return true
}

/**
 * Insert `--session-id <uuid>` immediately after the first `claude` token.
 * Caller is responsible for generating the uuid AND persisting it as the
 * leaf's claudeSessionId so the next restart can `--resume <uuid>`.
 * Idempotent-safe only via isFreshClaudeStart — don't call on a command
 * that already resumes/continues.
 */
export function injectClaudeSessionId(cmd: string, uuid: string): string {
  return cmd.replace(/(^|\s|;)(claude)(\s|$)/, `$1$2 --session-id ${uuid}$3`)
}
