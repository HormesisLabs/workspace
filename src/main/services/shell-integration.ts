import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'

/**
 * Shell integration for AGENT panes (first run r5, VERDICT-224-launchline F1/F2).
 *
 * Workspace starts an agent by typing its launch line into the pane's shell.
 * Two things went wrong for a stranger:
 *  F1  the line (flags, the appended system prompt) landed in their zsh/bash
 *      HISTORY, so ↑ and Ctrl-R filled with it;
 *  F2  it was typed before the shell had read its rc, so with a slow rc (nvm,
 *      conda, oh-my-zsh) the raw line sat on screen until the rc finished.
 *
 * The fix is a thin shim that loads the user's OWN startup files unchanged and
 * then adds two things, for this pane's shell only — nothing in the user's
 * config is written or changed:
 *  - a prompt-ready mark (OSC 133;A, the de-facto shell-integration sequence)
 *    before each prompt, so main types the launch only once the shell is ready;
 *  - history hygiene: zsh drops exactly our launch line (zshaddhistory hook);
 *    bash gets `ignorespace` added to HISTCONTROL, and main types the line with
 *    a leading space.
 *
 * zsh: ZDOTDIR points at the shim; each shim file sources the user's file of the
 * same name from their real ZDOTDIR (or HOME), and the last one hands ZDOTDIR —
 * and a HISTFILE that /etc/zshrc derived from the shim dir — back to the user's.
 * bash: `--rcfile shim -i` in place of `-l`; the shim does what a login shell
 * would (/etc/profile, then the first of ~/.bash_profile, ~/.bash_login, ~/.profile).
 * Other shells (fish, sh, …) get no shim and keep the old timing.
 */

/** OSC 133;A — "a prompt starts here". Emitted by the shims before every prompt. */
export const PROMPT_MARK = '\x1b]133;A\x07'

/** Every agent launch line main types starts with this (bash's ignorespace, and the zsh hook's pattern). */
export const LAUNCH_LEADING_SPACE = ' '

/** 439 s1 r5: …then the launch sentinel (shared/launch-sentinel), which the zsh hook below spells out literally: keep
 *  the two in step (shell-integration.test pins it). */
export { LAUNCH_SENTINEL } from '../../shared/launch-sentinel'

/** How long a launch waits for the prompt mark before it is typed anyway (an rc that never
 *  reaches a prompt, or one that replaces precmd/PROMPT_COMMAND). */
export const PROMPT_WAIT_MAX_MS = 60_000

const zshSource = (file: string) => `# Hormesis Workspace pane shim — loads your own ${file}; nothing of yours is changed.
_hw_shim_dir="$ZDOTDIR"
ZDOTDIR="\${HORMESIS_USER_ZDOTDIR:-$HOME}"
[[ -r "$ZDOTDIR/${file}" ]] && source "$ZDOTDIR/${file}"
HORMESIS_USER_ZDOTDIR="$ZDOTDIR"
`

const ZSHENV = `${zshSource('.zshenv')}ZDOTDIR="$_hw_shim_dir"
`
const ZPROFILE = `${zshSource('.zprofile')}ZDOTDIR="$_hw_shim_dir"
`
// /etc/zshrc runs before this file with ZDOTDIR = the shim, and derives
// HISTFILE=\${ZDOTDIR:-$HOME}/.zsh_history from it: put it back on the user's.
const ZSHRC = `[[ "$HISTFILE" == "$ZDOTDIR/.zsh_history" ]] && HISTFILE="\${HORMESIS_USER_ZDOTDIR:-$HOME}/.zsh_history"
${zshSource('.zshrc')}
# Hormesis Workspace: our agent launch lines never enter your history. Main types each one starting
# with " true hormesis-launch; ", whatever follows (a line you type yourself is kept).
_hw_skip_launch() { [[ "$1" != ' true hormesis-launch; '* ]] }
zshaddhistory_functions+=(_hw_skip_launch)
# …and it is typed only once this prompt is ready (OSC 133;A).
_hw_prompt_mark() { print -n '\\e]133;A\\a' }
precmd_functions+=(_hw_prompt_mark)
# The exit status of what just ran (OSC 133;D;status), first, before any other precmd changes $?: how Workspace
# knows the code an agent exited with.
_hw_exit_mark() { local s=$?; print -n "\\e]133;D;$s\\a"; return $s }
precmd_functions=(_hw_exit_mark $precmd_functions)
if [[ -o login ]]; then ZDOTDIR="$_hw_shim_dir"; else ZDOTDIR="$HORMESIS_USER_ZDOTDIR"; unset _hw_shim_dir; fi
`
const ZLOGIN = `${zshSource('.zlogin')}unset _hw_shim_dir
`

const BASHRC = `# Hormesis Workspace pane shim (bash --rcfile): what a login shell reads, then two additions.
# Nothing of yours is changed.
[ -r /etc/profile ] && . /etc/profile
if [ -r "$HOME/.bash_profile" ]; then . "$HOME/.bash_profile"
elif [ -r "$HOME/.bash_login" ]; then . "$HOME/.bash_login"
elif [ -r "$HOME/.profile" ]; then . "$HOME/.profile"
fi
# Our agent launch line is typed with a leading space: keep it out of history.
case ":$HISTCONTROL:" in *:ignorespace:*|*:ignoreboth:*) ;; *) HISTCONTROL="\${HISTCONTROL:+$HISTCONTROL:}ignorespace" ;; esac
# Prompt-ready mark (OSC 133;A), so the launch is typed only once this prompt is ready.
# Before it, the exit status of what just ran (OSC 133;D;status); $? is handed on unchanged.
__hw_prompt_mark() { local s=$?; printf '\\033]133;D;%s\\007\\033]133;A\\007' "$s"; return $s; }
PROMPT_COMMAND="__hw_prompt_mark\${PROMPT_COMMAND:+; $PROMPT_COMMAND}"
`

export const SHIM_FILES: Record<string, string> = {
  'zsh/.zshenv': ZSHENV,
  'zsh/.zprofile': ZPROFILE,
  'zsh/.zshrc': ZSHRC,
  'zsh/.zlogin': ZLOGIN,
  'bash/hormesis-bashrc': BASHRC,
}

/** Write the shims under `dir` (only when their content changed). Returns `dir`. */
export function ensureShellIntegration(dir: string): string {
  for (const [rel, body] of Object.entries(SHIM_FILES)) {
    const path = join(dir, rel)
    if (existsSync(path) && readFileSync(path, 'utf8') === body) continue
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, body, 'utf8')
  }
  return dir
}

export interface ShellIntegration {
  /** Replaces the spawn args (bash: `--rcfile …`); absent = keep them. */
  args?: string[]
  /** Added to the pane's env. */
  env: Record<string, string>
}

/**
 * The shim for `shell` (a path or name), or null when it has none. `env` is the
 * pane env it will be merged into (its ZDOTDIR, when set, is the user's own).
 */
export function shellIntegrationFor(shell: string, env: Record<string, string | undefined>, dir: string): ShellIntegration | null {
  const base = shell.replace(/\\/g, '/').split('/').pop()?.replace(/^-/, '') ?? ''
  if (base === 'zsh') {
    ensureShellIntegration(dir)
    return { env: { ZDOTDIR: join(dir, 'zsh'), HORMESIS_USER_ZDOTDIR: env.ZDOTDIR || env.HOME || '' } }
  }
  if (base === 'bash') {
    ensureShellIntegration(dir)
    return { args: ['--rcfile', join(dir, 'bash', 'hormesis-bashrc'), '-i'], env: {} }
  }
  return null
}
