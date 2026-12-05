/**
 * Codex CLI helpers — the Codex counterpart of `shared/claude.ts`. Codex
 * reads its own theme from ~/.codex/config.toml (no `--settings` / COLORFGBG
 * machinery like Claude needs), so the spawn command is just the binary.
 * Kept as a function for symmetry with buildClaudeCommand and so future
 * flags (e.g. a `--resume` variant, model pinning) have a single home.
 */
export function buildCodexCommand(): string {
  return 'codex'
}

/** Resume an exact recorded session. NOTE: `resume` is a SUBCOMMAND in
 *  current Codex builds — the old `codex --resume <id>` flag no longer
 *  exists (verified on codex-cli 0.144.5). */
/** 445: Codex's own resume picker (no id): it lists the conversations of the folder it starts in (its default filter;
 *  `--all` lifts it). Enter resumes the one picked, Esc starts a new one. */
export const CODEX_PICKER_COMMAND = 'codex resume'

export function buildCodexResumeCommand(sessionId: string): string {
  return `codex resume ${sessionId}`
}

/** Pull the session uuid out of a `codex resume <uuid>` command line, so a
 *  pane spawned with an explicit resume (e.g. via the HTTP/MCP api) gets its
 *  leaf stamped immediately instead of waiting on post-spawn detection.
 *  UUID-anchored on purpose: `codex resume` with no id (the picker) and
 *  `codex resume --last` carry no per-session identity to extract. */
export function extractCodexResumeId(cmd: string | undefined): string | null {
  if (!cmd) return null
  const m = cmd.match(
    /(?:^|\s|;)codex\s+resume\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\s|$)/i,
  )
  return m ? m[1] : null
}

/** Apply workspace defaults only to plain generated launch commands. Explicit
 * user flags and compound shell commands retain their own approval policy. */
export function applyCodexAutoReview(command: string | undefined, enabled: boolean): string | undefined {
  if (!enabled || !command) return command
  return /^codex(?: resume [0-9a-f-]{36})?$/i.test(command.trim())
    ? `${command.trim()} --approve-for-me` : command
}

/** HW-managed starts must not put an update picker in front of the brief.
 * Verified in Codex rust-v0.159.2 tui/src/updates.rs: this disables both
 * background update lookup and the startup popup. Only a leading Codex executable is rewritten; custom wrappers retain
 * the dialog guard. Prompt bytes and following shell commands are preserved. */
const STARTUP_FLAG = '-c check_for_update_on_startup=false'

export function applyCodexStartupConfig(command: string): string {
  const flag = STARTUP_FLAG
  const plain = command.trim()
  const token = /^(?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s"';&|<>]+)(?=[\s;&|<>]|$)/.exec(plain)?.[0]
  if (!token) return command
  const executable = token.replace(/^(['"])(.*)\1$/, '$2')
  if (!/(?:^|[\\/])codex(?:\.(?:exe|cmd|bat))?$/i.test(executable)) return command
  const args = plain.slice(token.length)
  if (args === ` ${flag}` || args.startsWith(` ${flag} `)) return command
  const generated = /^(?: resume(?: [0-9a-f-]{36}| --last)?)?(?: --approve-for-me| --ask-for-approval never --sandbox workspace-write)?$/i
  if (args.endsWith(` ${flag}`) && generated.test(args.slice(0, -(flag.length + 1)))) return command
  if (generated.test(args)) return `${plain} ${flag}`
  // Insert an argv option before any prompt, option terminator, or shell
  // suffix. Never append inside a quoted prompt or to a following command.
  return `${token} ${flag}${args}`
}

const CONTROL_CHARACTER = /[\x00-\x1f\x7f]/
const WINDOWS_PLAIN_PATH = /^[\p{L}\p{N} _.:\\/-]+$/u

/**
 * 577 r2: `untrusted` for these folders, for this session only: nothing is saved. Measured on Codex 0.166.0:
 *  - Only the table form works. `-c 'projects."<folder>".trust_level=…'` is taken without a word and changes nothing.
 *  - It merges with config.toml, so a folder not named keeps its level, the trusted root's own settings included.
 *  - Each folder needs its own entry: naming the cwd leaves the folder above it loading, and the other way round.
 * A folder's name is an agent's choice, and this is typed into a shell, so a name that can't be typed safely gives null and
 * the caller doesn't start Codex. A control character edits the line as it is typed, inside any quotes. On Windows nothing
 * quotes everything for both of its shells, so only plain names pass; not run there.
 */
export function codexRestrictedFlag(folders: string[], platform: NodeJS.Platform): string | null {
  if (folders.some((f) => CONTROL_CHARACTER.test(f))) return null
  if (platform === 'win32') {
    if (!folders.every((f) => WINDOWS_PLAIN_PATH.test(f))) return null
    return `-c "projects={${folders.map((f) => `'${f}'={trust_level='untrusted'}`).join(',')}}"`
  }
  const table = folders.map((f) => `${JSON.stringify(f)}={trust_level="untrusted"}`).join(',')
  return `-c 'projects={${table.replace(/'/g, `'\\''`)}}'`
}

/** Beside the startup flag, so it lands where that one did: before any prompt. Only a line that flag went into is
 *  rewritten: a custom wrapper's line is its own. Works on the whole typed line, and a second look adds nothing. Null: these
 *  folders can't be named safely, so this Codex must not start. */
export function applyCodexRestrictedFolders(line: string, folders: string[], platform: NodeJS.Platform): string | null {
  if (!folders.length) return line
  const flag = codexRestrictedFlag(folders, platform)
  if (flag === null) return null
  return line.includes(flag) ? line : line.replace(STARTUP_FLAG, () => `${STARTUP_FLAG} ${flag}`)
}

/** 727: a Codex pane's extra writable roots (`--add-dir …`, built by `main/services/codex-worktree-roots.ts`), put right
 *  after the startup flag like the folder flags: before any prompt, never into a custom wrapper's line (no startup flag).
 *  `previous` is what an earlier start of this pane put in; it comes out first, so a relaunch never keeps a root its tree
 *  no longer earns (a switched branch) and a second look adds nothing. */
export function applyCodexAddDirs(line: string, flags: string | null, previous?: string | null): string {
  const out = previous && line.includes(previous) ? line.replace(previous, () => '') : line
  if (!flags || !out.includes(STARTUP_FLAG)) return out
  return out.replace(STARTUP_FLAG, () => `${STARTUP_FLAG}${flags}`)
}
