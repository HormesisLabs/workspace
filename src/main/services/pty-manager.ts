import { codexComposerReading, codexComposerSignature, codexEmptyComposer, codexScreenWorking } from './codex-delivery-evidence'
import { codexIdleProof } from './codex-human-pending'
import { codexStartScreenTrace } from './codex-start-screens'
import { limitNoticeLifecycleChanged } from './limit-notice-events'
import { calledFromTest, issueWriteAuthority, ptyWrite, type WritePass } from './pty-write'
import { FEATURES } from '../../shared/feature-flags'
import { antigravityComposer, antigravityGrowing, antigravityPromptReady, antigravityTranscriptPath, antigravityTrustFlag, removeAntigravityTempDir } from './antigravity'
import { HUNG_MS, ProgramStatusTracker, parseProgramStatus, reportIsHung, reportedPaneState, type HookFacts, type ProgramStatusFact } from './program-status'
import { transcriptWrittenAt } from './agent-transcript-at'
import { asleepMs } from './awake-clock'
import { reportBlockOf, type BudgetPriority, type ReportBlock } from '../../shared/agent-visible-status'
import { levelOfRank, slotAgeSteps, slotRank, SLOT_LEVEL_RANK, type SlotLevel, type SlotPriority } from '../../shared/slot-priority'
import { extractResumeSessionId } from '../../shared/splitTree'
import { checkSpawnAdmission } from './accounts/spawn-admission'
import { DEFAULT_CLAUDE_ACCOUNT_ID } from '../../shared/accounts'
import { assertWorkDriveConnected } from './work-volume/disk'
import type { SerialInboxPort, SerialInboxItem, SubmitHandle as SerialSubmitHandle, OwnBriefOutcome, ReplacementWords } from './draft-inbox'
import { ANSWER_A_PROMPT, CODEX_BLOCKED_HOLD, CODEX_PICKER_HOLD, CODEX_WORKING_HOLD, CODEX_WORKING_DRAFT_HOLD, COMPOSER_SETTLING_HOLD, RECALL_UNSEEN_HOLD, type DraftChoice } from './draft-inbox'
import { restoreSessionInRootSync } from './transcript-archive/core'
import { dropPaneToken, launchTokenPrefix, mintPaneToken, PANE_TOKEN_FILE_ENV, sessionForPaneToken } from './pane-token'
import { PtyOutputAudience } from './pty-output-audience'
import { nextStuckRun, type StalledPtyFacts, type StuckRun } from './stalled-reclaim'
import { autoReplies } from './agent-auto-reply'
import { ProviderRootWriters, simpleResumeIntent, type ResumeIntent } from './canonical-resume'
import { applyCodexAddDirs, applyCodexRestrictedFolders, applyCodexStartupConfig, extractCodexResumeId } from '../../shared/codex'
import { codexAddDirFlags, codexWorktreeRoots, trustedCodexBranch } from './codex-worktree-roots'
import { noteCodexWords, type CodexWords } from '../../shared/codex-human-wait'
import { watchCodexLaunchReceipt } from './codex-launch-receipt'
import { ownBriefVerdict, type OwnBriefTyped } from './codex-own-brief'
import type { RetainedInboxItem } from './retained-inbox-state'
import { exitedOnEvidence } from './agent-exit-evidence'
import { supervisorHumanInput } from './agent-graph/supervision/human-input'
import { apiPort } from './instance'
import { getApiKey, getApiKeyPath } from './api-auth'
import { applyAgentApproval } from '../../shared/agent-approval'
import { getAgentApprovalSync, getIdleRedeliverMsSync, getPerformancePrefsSync } from './settings'
import { agentAdmissionHoldNow, effectiveLiveAgentBudget } from './memory-budget'
import { spawn, IPty } from 'node-pty'
import { randomUUID } from 'crypto'
import { existsSync, mkdtempSync, realpathSync } from 'fs'
import { join, dirname } from 'path'
import { homedir, tmpdir } from 'os'
import { BrowserWindow, app } from 'electron'
import { IPC } from '../../shared/ipc-channels'
import { hasAgentFramePaint, PAINT_CARRY_CHARS } from '../../shared/agent-paint'
import { appendScrollback } from './scrollback-journal'
import { pushToast } from './toast'
import { LAUNCH_LEADING_SPACE, LAUNCH_SENTINEL, PROMPT_MARK, PROMPT_WAIT_MAX_MS, shellIntegrationFor } from './shell-integration'
import { registerToastActionPrefix } from './toast-actions'
import { AGENT_CLIS, CLI_MISSING_WINDOW_MS, cliMissingNotice, commandNotFound, type AgentCli } from '../../shared/agent-cli'
// Cycle-forming but function-level only (used inside create(), never at module
// eval) — see the comment at the use site for why this can't go back to
// require().
import { tabStore } from './tab-store'
import { OutputCoalescer } from './output-coalescer'
import { getColorScheme, colorfgbgFor } from './terminal-theme'
import { getLogger } from './logger'
import { hookHandover, hookNotice, stopReminder, UNIDENTIFIED_CALLER } from './hook-envelope'
import { arrivesAsPaste, coverLine, type BriefSender } from './brief-cover'
import { paneSenderFor } from './lead-ownership'
import { flat, HumanPrompts, quoteRefusalText, unwrapPastedContent, type PromptSource, type RelayRefusal, type VerifiedRelay } from './human-prompts'
import { noteLinkDelegation } from './link/provenance'
import { HookReceipts } from './hook-receipt'
import { reportHookReply } from './hook-inbox-routes'
import { HookWake, type HookCaller, type PollInfo, type WakeReply } from './hook-wake'
import { transcriptHasSince, transcriptSize } from './transcript-tail-token'
import { censusMismatch, ownerChain, paneClaudeVerdict, readProcessTable, sameIdentity, type ProcIdentity } from './pane-claude-process'
import { DraftInbox, INBOX, QUEUED_FOR_SLOT, RESUME_HOOK_WAIT_MS, WAKE_NUDGE, type DeliveryGuard, type DeliverNowOutcome, type HookRoute, type QuickHold, type SubmitHandle, type InboxSnapshotEntry, type InboxItem, type PaneQuiet, type InboxWithdrawer, type InboxWithdrawResult, type InboxReadItem } from './draft-inbox'
import { classifyHumanKeys, composerKeyOf, composerOpsOf, stripTerminalReports } from './human-input-keys'
import { COMPOSER_SETTLE_MS, ComposerTracker, type ComposerHold, type ComposerView } from './composer-state'
import { trackComposerLine } from './accounts/login-intercept'
import { claudeConfigDir, claudeMcpJsonPath } from './claude-paths'
import { findClaudeCodeBinDirWin } from './claude-bin-dir-win'
import { carryClaudeDefaults } from './accounts/provision'
import { antigravityTrustedFolder, claudeStartFolder, codexRestrictedFolders, prepareFolderTrust } from './accounts/folder-trust'
import {
  claudeThemeFlag,
  claudeEnvPrefix,
  claudeSpawnPromptFlag,
  prepareClaudeLaunch,
  withCleanStart,
  isResumeLaunch,
  isFreshClaudeStart,
  injectClaudeSessionId,
} from '../../shared/claude'
import {
  isAgentKind,
  isBusyAgentState,
  tallyAgentStates,
  classifyAgentPane,
  isBlockingNotification,
  isPromptReady,
  settleAgentState,
  STARTING_TIMEOUT_MS,
  RESUME_EVIDENCE_WINDOW_MS,
  type AgentStateCounts,
  type AgentPaneState,
  type MonitoringWait,
} from '../../shared/agent-busy'
import type { SuspensionRow } from './agent-suspension'
import { atEmptyPrompt, type NeverBriefedPtyFacts } from './never-briefed'
import { agentActivityAt, agentActivityAtLegacy, agentWorkClockAt, type ActivityFacts } from '../../shared/work-activity'
/** L1 r2: how old a conversation read may be and still prove a hookless Claude at rest (reads run every 5 s while panes are watched). */
const REST_READ_FRESH_MS = 60_000
import type { AccountPlacement } from '../../shared/accounts'
import { getCachedLoginEnv } from './login-env'
import { installDirsOffPath } from './agent-adapters/install-locations'
import { accountStore, accountSpawnSettings } from './accounts/profiles'
import { countOutputSend } from './perf-monitor'
import { DialogWatch, detectAgentDialog, isAnswerKey, permissionPromptGone, visibleText, type AgentDialog, type AgentDialogKind, type TrustScreen } from './agent-dialogs'
import { PaneScreen, composerSubmission, composerShows, claudeComposerReading, limitMenuOnScreen, claudeComposerSignature, composerHoldsCursor, composerShowsBrief, composerShowsOnlyPaste, promptMatch, screenBlock, type PromptMatch, type ScreenSnapshot, type ComposerShown } from './claude-screen'
import { codexStartScreen } from './codex-start-screen'
import { newCodexBoot, scanCodexBoot, type CodexBoot } from './codex-boot'
import { AgentMonitoringTracker, type MonitoringProbe } from './agent-monitoring'
import { redactSecrets } from './secrets/redactor'
import { DEFAULT_DRAIN, PtyExitTracker, type PtyDrainOptions, type PtyDrainReport } from './pty-shutdown'
import { assertTreeFree } from './worker-trees/lock'
import { assertTreeRestored } from './worker-trees/reclaimed'
import {
  OutOfTerminalsError,
  countPtmxFds,
  isPtyExhaustionError,
  ptyBudgetLevel,
  readPtyMax,
  spawnWouldExceed,
  type PtyUsage,
} from './pty-budget'

/**
 * Build a clean environment for a child shell. We strip variables inherited
 * from whatever process launched the workspace (iTerm shell integration,
 * Claude Code session metadata, Powerlevel10k context) so the PTY behaves
 * like a freshly opened terminal — not a continuation of the parent.
 *
 * Specifically removes:
 *   - ITERM_*, LC_TERMINAL*, TERM_SESSION_ID, TERM_PROGRAM*  (iTerm)
 *   - CLAUDECODE, CLAUDE_CODE_*, AI_AGENT                    (Claude Code)
 *   - P9K_*, _P9K_*                                          (Powerlevel10k state)
 *   - INIT_CWD, npm_*, NODE_ENV*                             (npm/electron-vite launch context)
 *   - ELECTRON_*                                             (Electron launch context)
 *
 * Without this, a child zsh sees CLAUDECODE=1 etc. and either changes its
 * prompt or prints diagnostics during init, which then triggers
 * Powerlevel10k's "console output during instant prompt" warning.
 */
/**
 * True for shell binaries we know accept `-l` as the "login shell" flag —
 * zsh, bash, sh. Excludes fish (uses `--login`), nushell, cmd, PowerShell.
 * Match by basename so absolute paths (/bin/zsh, /opt/homebrew/bin/bash)
 * and bare names (zsh, bash) both work.
 */
export function isLoginCapableShell(cmd: string): boolean {
  const base = cmd.replace(/\\/g, '/').split('/').pop() ?? ''
  return base === 'zsh' || base === 'bash' || base === 'sh' || base === '-zsh' || base === '-bash'
}

/**
 * The byte that submits a typed command line ("press Enter"). On Windows cmd via
 * ConPTY this MUST be a carriage return: a line feed (`\n`) fails to submit an
 * input that wrapped across rows (e.g. our long `--append-system-prompt`
 * restore command), leaving it sitting at the prompt unexecuted. `\r` is what a
 * real Enter sends; Unix PTYs translate it to `\n` via ICRNL, so it's correct
 * everywhere.
 */
const ENTER_KEY = process.platform === 'win32' ? '\r' : '\n'

/** Typed BEFORE every auto-command: ^U (kill-whole-line in zsh/bash emacs
 *  keymap) wipes anything already sitting in the shell's line buffer — e.g. a
 *  device-attributes response xterm emitted while parsing a replayed journal.
 *  Without it the junk concatenates with the command (`62;4;9;22cclaude …`)
 *  and the agent never starts. Harmless on an empty line. Not a cmd.exe key,
 *  so Windows skips it. */
const CLEAR_LINE_KEY = process.platform === 'win32' ? '' : '\x15'

/** Spawn size when a pane has no persisted geometry of its own. The classic
 *  terminal default: every TUI copes with it, and the renderer's first fit
 *  corrects it within a frame. */
export const SPAWN_DEFAULT_COLS = 80
export const SPAWN_DEFAULT_ROWS = 24

/** A geometry value we'd actually spawn at. Rejects undefined, NaN and the
 *  degenerate sizes a pane reports mid-layout-transition. */
export function validGeometry(n: number | undefined): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 2
}

/**
 * On Windows, the Claude Code CLI installed by the desktop app lives at
 * `%APPDATA%\Claude\claude-code\<version>\claude.exe` — a versioned dir that is
 * NOT on PATH. A spawned cmd/PowerShell therefore reports `'claude' is not
 * recognized`. Return the directory holding claude.exe so it can be prepended
 * to the child PATH, or null if no install is found. Returns null off Windows.
 * The layouts it knows, and their order, are in claude-bin-dir-win.ts (549: the
 * native installer's %USERPROFILE%\.local\bin first, then the versioned
 * desktop-app and MSIX roots, then PATH).
 */
let claudeBinDirCache: string | null | undefined
/** Memoized — the install location doesn't change within a session. */
export function claudeCodeBinDir(): string | null {
  if (claudeBinDirCache === undefined) claudeBinDirCache = detectClaudeCodeBinDir()
  return claudeBinDirCache
}

/** True if a `claude` executable/shim is already resolvable on the given PATH
 *  (a standalone CLI install). Used to avoid shadowing it with the bundled
 *  Store-app binary. Windows resolves `.exe`/`.cmd`/`.bat`; bare `claude` covers
 *  a POSIX-style shim. */
function claudeOnPath(pathVar: string | undefined): boolean {
  if (!pathVar) return false
  for (const dir of pathVar.split(';')) {
    if (!dir) continue
    if (
      existsSync(join(dir, 'claude.exe')) ||
      existsSync(join(dir, 'claude.cmd')) ||
      existsSync(join(dir, 'claude.bat')) ||
      existsSync(join(dir, 'claude'))
    ) {
      return true
    }
  }
  return false
}

/** True if a `codex` executable/shim is already resolvable on the given PATH.
 *  Windows resolves `.exe`/`.cmd`/`.bat`; bare `codex` covers a POSIX-style
 *  shim (the npm-global install drops both `codex` and `codex.cmd`). */
function codexOnPath(pathVar: string | undefined): boolean {
  if (!pathVar) return false
  for (const dir of pathVar.split(';')) {
    if (!dir) continue
    if (
      existsSync(join(dir, 'codex.exe')) ||
      existsSync(join(dir, 'codex.cmd')) ||
      existsSync(join(dir, 'codex.bat')) ||
      existsSync(join(dir, 'codex'))
    ) {
      return true
    }
  }
  return false
}

/**
 * Find a directory holding a `codex` executable/shim so it can be prepended to
 * a spawned shell's PATH — the Codex analog of detectClaudeCodeBinDir().
 *
 * Unlike Claude (a versioned Store-app dir that is never on PATH), Codex is
 * usually an npm-global install whose bin dir — `%APPDATA%\npm` — is already on
 * PATH, so this normally finds it there and the prepend in cleanChildEnv is a
 * no-op (codexOnPath short-circuits). It EARNS its keep in two cases: the app
 * inherited a PATH snapshot that predates the install (Electron caches the
 * launch-time PATH, so a `codex` installed after launch is invisible to every
 * pane until restart), and native/standalone installs under a well-known
 * Programs dir. Returns null off Windows or when no codex is found.
 */
let codexBinDirCache: string | null | undefined
/** Memoized — the install location doesn't change within a session. */
export function codexBinDir(): string | null {
  if (codexBinDirCache === undefined) codexBinDirCache = detectCodexBinDir()
  return codexBinDirCache
}

function detectCodexBinDir(): string | null {
  if (process.platform !== 'win32') return null
  const log = getLogger('pty')

  const hasCodex = (dir: string): boolean =>
    existsSync(join(dir, 'codex.exe')) ||
    existsSync(join(dir, 'codex.cmd')) ||
    existsSync(join(dir, 'codex.bat')) ||
    existsSync(join(dir, 'codex'))

  // De-duped candidate bin dirs, most-common first.
  const candidates: string[] = []
  const seen = new Set<string>()
  const add = (dir: string) => {
    const k = dir.toLowerCase()
    if (!seen.has(k)) {
      seen.add(k)
      candidates.push(dir)
    }
  }
  // npm-global bin — where `npm i -g @openai/codex` drops codex + codex.cmd.
  if (process.env.APPDATA) add(join(process.env.APPDATA, 'npm'))
  if (process.env.LOCALAPPDATA) {
    add(join(process.env.LOCALAPPDATA, 'npm'))
    // Native / standalone installer drop point.
    add(join(process.env.LOCALAPPDATA, 'Programs', 'codex'))
  }
  // A native install may expose its binary under Codex's own home.
  add(join(homedir(), '.codex', 'bin'))

  for (const dir of candidates) {
    if (existsSync(dir) && hasCodex(dir)) {
      log.info(`codexBinDir: using ${dir}`)
      return dir
    }
  }
  log.warn(`codexBinDir: no codex executable found (scanned ${candidates.length} dirs)`)
  return null
}

function detectClaudeCodeBinDir(): string | null {
  if (process.platform !== 'win32') return null
  const log = getLogger('pty')
  let appData: string | null = null
  try {
    appData = app.getPath('appData')
  } catch {
    /* app not ready */
  }
  const { dir, scanned } = findClaudeCodeBinDirWin({ env: process.env, appData })
  if (dir) log.info(`claudeCodeBinDir: using ${dir}`)
  else log.warn(`claudeCodeBinDir: no claude.exe found (scanned ${scanned} places)`)
  return dir
}

/**
 * Locate Git for Windows' `bash.exe` so we can hand it to Claude Code via
 * CLAUDE_CODE_GIT_BASH_PATH. Claude Code on Windows refuses to start its shell
 * tooling without it ("requires Git for Windows (for bash) or PowerShell"),
 * and a spawned cmd pane otherwise dies on the first session. Prefers the
 * top-level `<GitRoot>\bin\bash.exe` (the launcher Claude expects) over
 * `usr\bin\bash.exe`. Returns null off Windows or if none is found.
 */
let gitBashPathCache: string | null | undefined
/** Memoized — Git's location doesn't change within a session. */
export function gitBashPath(): string | null {
  if (gitBashPathCache === undefined) gitBashPathCache = detectGitBashPath()
  return gitBashPathCache
}

function detectGitBashPath(): string | null {
  if (process.platform !== 'win32') return null
  // Respect an explicit, valid override from the environment.
  const override = process.env.CLAUDE_CODE_GIT_BASH_PATH
  if (override && existsSync(override)) return override

  const candidates: string[] = []
  const pathVar = process.env.PATH ?? process.env.Path ?? ''
  for (const dir of pathVar.split(';')) {
    if (!dir) continue
    // git.exe usually sits at <GitRoot>\cmd, <GitRoot>\bin, or
    // <GitRoot>\mingw64\bin — derive the root and prefer <root>\bin\bash.exe.
    if (existsSync(join(dir, 'git.exe'))) {
      candidates.push(join(dirname(dir), 'bin', 'bash.exe'))
      candidates.push(join(dirname(dirname(dir)), 'bin', 'bash.exe'))
    }
    // A bash.exe already on PATH is a fallback (often usr\bin\bash.exe).
    if (existsSync(join(dir, 'bash.exe'))) candidates.push(join(dir, 'bash.exe'))
  }
  // Common install roots.
  const commonRoots = ['C:\\Program Files\\Git', 'C:\\Program Files (x86)\\Git']
  if (process.env.LOCALAPPDATA) commonRoots.push(join(process.env.LOCALAPPDATA, 'Programs', 'Git'))
  for (const root of commonRoots) candidates.push(join(root, 'bin', 'bash.exe'))

  for (const c of candidates) {
    if (existsSync(c)) {
      getLogger('pty').info(`gitBashPath: using ${c}`)
      return c
    }
  }
  getLogger('pty').warn('gitBashPath: no Git bash.exe found')
  return null
}

function cleanChildEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue
    if (
      // iTerm injects shell-integration metadata; we're not iTerm.
      key.startsWith('ITERM_') ||
      key.startsWith('TERM_PROGRAM') ||
      key === 'TERM_SESSION_ID' ||
      key === 'TERM_FEATURES' ||
      key.startsWith('LC_TERMINAL') ||
      // Parent Claude Code session leaks would alter .zshrc behavior.
      key === 'CLAUDECODE' ||
      key.startsWith('CLAUDE_CODE_') ||
      key.startsWith('CLAUDE_') ||
      key === 'AI_AGENT' ||
      // Powerlevel10k per-tty state — must be regenerated for the new shell.
      key.startsWith('P9K_') ||
      key.startsWith('_P9K_') ||
      // npm / electron-vite launch context.
      key === 'INIT_CWD' ||
      key.startsWith('npm_') ||
      key === 'NODE_ENV' ||
      key === 'NODE_ENV_ELECTRON_VITE' ||
      key.startsWith('ELECTRON_')
      // NOTE: we intentionally keep CONDA_*. Stripping them used to force
      // .zshrc to re-run conda's full shell hook (re-activating `base`),
      // which mismatched p10k's instant-prompt cache and produced visual
      // artifacts (red `>` continuation, "INT ✗" status badge) on every
      // fresh shell. Letting conda see its existing state makes init a
      // near-no-op and the prompt renders cleanly.
    ) {
      continue
    }
    out[key] = value
  }
  // Always set a clean terminal environment.
  out.TERM = 'xterm-256color'
  out.COLORTERM = 'truecolor'
  // Powerlevel10k instant-prompt: `quiet` skips showing the cached prompt
  // (which is what produced the `>` continuation glyph + "INT ✗" badge when
  // it disagreed with the live prompt) but lets p10k still write its cache
  // files normally. `off` did the same on the display side, but it bailed
  // out of the cache-write path mid-sequence and made `zcompile` print a
  // benign-but-noisy `can't open file: …p10k-instant-prompt-<user>.zsh`
  // warning on every fresh shell. `quiet` avoids both the artifact and the
  // warning.
  out.POWERLEVEL9K_INSTANT_PROMPT = 'quiet'
  // Theme hand-off: let the shell start in the app's current light/dark scheme.
  // HORMESIS_TERM_THEME drives our p10k sync snippet; COLORFGBG is the
  // convention vim/less/delta/bat read to pick light- vs dark-mode colors.
  const scheme = getColorScheme()
  out.HORMESIS_TERM_THEME = scheme
  out.COLORFGBG = colorfgbgFor(scheme)
  // 423: CLAUDE_CODE_SCROLL_SPEED is no longer forced to 5 here. The pane now
  // sends Claude wheel reports at the rate other terminals do (one per line of
  // trackpad travel, see renderer/lib/wheel-scroll), and Claude's own default
  // step and acceleration are tuned for exactly that; 5 on top made a trackpad
  // five times too fast. A value the user exported before launching still
  // applies (CLAUDE_* is stripped above, so it is put back here).
  if (process.env.CLAUDE_CODE_SCROLL_SPEED) out.CLAUDE_CODE_SCROLL_SPEED = process.env.CLAUDE_CODE_SCROLL_SPEED
  // 413: a CLI the availability check reports "Found" at its installer's location (~/.local/bin/claude) while no
  // directory of the login PATH has it: the wizard said Found and the pane's bare `claude` got "command not found".
  // That directory goes at the END of this shell's PATH, so anything the user's own PATH has still wins and a user
  // whose `claude` is on PATH gets no change at all. Judged by the login PATH when it was captured (what the check
  // itself reads), else by the PATH this shell starts from. In this process's child only: no profile is written.
  if (process.platform !== 'win32') {
    for (const dir of installDirsOffPath(getCachedLoginEnv()?.PATH ?? out.PATH)) {
      if (!(out.PATH ?? '').split(':').includes(dir)) out.PATH = out.PATH ? `${out.PATH}:${dir}` : dir
    }
  }
  // Windows: make the desktop-app's bundled Claude Code CLI resolvable in
  // spawned shells. Without this, `claude` panes fail with "'claude' is not
  // recognized" because the install dir isn't on PATH.
  //
  // FALLBACK ONLY: if a real `claude` is already on PATH (a standalone CLI
  // install), use that instead — the Store-app binary, run outside its package
  // sandbox, can't see its own auth/config and would shadow a working CLI with
  // an unauthenticated one that just sits at onboarding/login.
  const pathKey = Object.keys(out).find((k) => k.toLowerCase() === 'path') ?? 'Path'
  const claudeDir = claudeCodeBinDir()
  if (claudeDir && !claudeOnPath(out[pathKey])) {
    out[pathKey] = out[pathKey] ? `${claudeDir};${out[pathKey]}` : claudeDir
  }
  // Windows: same treatment for Codex. Its npm-global bin is normally on PATH
  // already (so this is a no-op), but if the app inherited a PATH snapshot that
  // predates the install, panes can't resolve `codex` and report it "not
  // found". Prepend a detected bin dir unless codex already resolves. No
  // sandbox/auth caveat like Claude's — codex has no Store-app shadowing issue.
  const codexDir = codexBinDir()
  if (codexDir && !codexOnPath(out[pathKey])) {
    out[pathKey] = out[pathKey] ? `${codexDir};${out[pathKey]}` : codexDir
  }
  // Windows: Claude Code needs Git for Windows' bash. cleanChildEnv strips all
  // CLAUDE_* vars above, so (re)set the path here from a detected bash.exe.
  const bash = gitBashPath()
  if (bash) out.CLAUDE_CODE_GIT_BASH_PATH = bash
  // Windows: this app is frequently launched from Git Bash, which leaks a
  // POSIX HOME (e.g. /c/Users/<u> or a custom /c/...) into our env. Claude Code
  // resolves its config dir (which holds the saved login) from HOME when set,
  // so a spawned `claude` looked in the wrong place and sat at onboarding/login
  // even though the user is signed in. Pin CLAUDE_CONFIG_DIR to the real Windows
  // profile so panes reuse the existing auth. claudeConfigDir() is the SHARED
  // source of truth — claude-config.ts writes the workspace MCP entry into the
  // matching `.claude.json`, so the env we set here reads the file it wrote.
  // Set after the CLAUDE_* strip above.
  const cfgDir = claudeConfigDir()
  if (cfgDir) out.CLAUDE_CONFIG_DIR = cfgDir
  return out
}

export { hasAgentFramePaint }

/** Prefix a Workspace-typed command with the pane's account config dir. */
/** 439 r4: the agent CLI, and only it (and its children), gets the pane-token file: a `VAR=value` prefix on the typed
 *  launch line, which starts with a space and matches the shims' history filter (shell-integration.ts), so it never
 *  lands in history. Typed with every launch of this pane's agent (a relaunch too); a CLI the human starts by hand in
 *  the shell has none, so its secrets calls are refused. */
function withPaneTokenFile(session: { paneTokenFile?: string }, command: string): string {
  const prefix = launchTokenPrefix(session.paneTokenFile)
  return prefix ? `${prefix} ${command}` : command
}

function withAccountPrefix(session: { accountCommandPrefix: string | null }, command: string): string {
  return session.accountCommandPrefix ? `${session.accountCommandPrefix} ${command}` : command
}

/** How long a process-liveness answer stays fresh. Short enough to track a
 *  spawn coming up, long enough that a polling curtain doesn't run `ps` per
 *  frame. */
const AGENT_PROCESS_CACHE_MS = 1000

/** Local alias for the shared definition — one list of agent kinds, so the
 *  guard, the dots and the tallies cannot cover different sets of panes. */
const isAgentSession = isAgentKind

interface PTYSession {
  pty: IPty
  id: string
  /** release348 run 5: when the caught-up display first read a latched Codex start screen as gone (no dialog, Codex's
   *  idle composer); cleared by any other reading. */
  codexStartScreenGoneAt?: number
  /** First run r5: this pane's shell runs the Workspace shim and marks each prompt (OSC 133;A). */
  shellIntegrated?: boolean
  /** A prompt mark has been seen: the shell has read its rc and is at a prompt. */
  shellPromptSeen?: boolean
  /** Tail of the previous chunk, so a mark split across chunks is still seen. */
  promptMarkCarry?: string
  /** A launch line waiting for the prompt mark, and its fallback timer. */
  launchPending?: { line: string; timer: ReturnType<typeof setTimeout> }
  /** 577: this Claude started here, not in the folder its caller asked for. */
  startMovedTo?: string
  /** 230: a Claude screen in front of the composer (folder trust, login…) that would take a brief's Enter as its answer. */
  dialog?: DialogWatch
  /** Current run's live output only, never the persisted scrollback replay. */
  resumedPromptOutput?: string
  /** End offset of the last output batch sent to renderer subscribers (UTF-16 units). */
  outputOffset?: number
  /** 278 r3 / 542: a headless mirror of an agent pane's screen (every output byte, the pane's size). The Enter after a brief
   *  needs positive evidence from it that Claude's composer holds the brief and no prompt is up (claude-screen.ts).
   *  null once the pane is torn down (output arriving after that is not mirrored). */
  screen?: PaneScreen | null
  /** 373b: Codex gets a separate sign-in mirror once a sign-in is pending, so "is a sign-in screen
   *  still drawn?" is read from the display. Until then the run's raw output is kept (bounded) to draw it from. */
  signInScreen?: PaneScreen | null
  signInTail?: string[]
  signInTailChars?: number
  /** QA-10: when the human pressed an answer key (Enter / Esc / a digit / Ctrl-C) while this pane was hook-blocked… */
  blockedAnswerAt?: number
  /** …and what Claude has drawn since (visible text, capped). r2: the prompt must be SHOWN gone, never assumed from the key. */
  blockedAfterKey?: string
  /** 230 (QA-3): the agent has owned the tty foreground at least once in this pane… */
  agentEverOwned?: boolean
  /** …and since when it has NOT (it quit to the shell); cleared when it owns it again. */
  agentFgLostAt?: number
  cwd: string
  kind: 'shell' | 'ssh' | 'claude' | 'codex' | 'antigravity'
  /** The shell answered the agent command with "command not found": this
   *  run's CLI isn't installed. Cleared when the agent starts again. */
  cliMissing?: AgentCli
  /** Tail of the previous chunk, so the shell's message split across chunks is still seen. */
  cliMissingCarry?: string
  domainId: string | null
  /** Stable key used by the scrollback journal. Typically the leaf
   *  paneId; null for ad-hoc sessions that don't need persistence. */
  journalKey: string | null
  /** Batches PTY output so a burst of small chunks becomes one journal
   *  append + one IPC send per window. See OutputCoalescer. */
  coalescer: OutputCoalescer
  /** A command queued to be typed into the shell when the renderer signals it
   *  has a live subscriber. Used by restore so `claude --resume` doesn't fire
   *  before any TerminalPane has mounted (otherwise its reprint of the whole
   *  conversation broadcasts into the void and is lost). Null once consumed. */
  pendingAutoCommand: string | null
  /** Non-deferred callers already prepared the theme/settings flags. */
  pendingAutoCommandIsPrepared?: boolean
  /** Local Claude admission is rechecked when a deferred launch commits to the shell. */
  checkAccountAtLaunch?: boolean
  accountAdmissionHeld?: string
  launchAdmissionCommand?: string
  /** Account profile this pane was spawned on (S4), or null when the spawn
   *  named none (ssh/codex/ad-hoc shells). Never changes for a live PTY: a
   *  switch respawns the pane. */
  accountProfileId: string | null
  /** 685: the config folder this PTY's Claude was launched in (its profile's `configDir` at spawn; null = the default
   *  folder). A re-sign that adopts a new folder leaves a running process in this one. Absent: no profile at spawn. */
  accountConfigDir?: string | null
  /** 511: how `accountProfileId` was chosen (resolveSpawnAccount), for tab-store to pin on the leaf. */
  accountPlacement?: AccountPlacement
  /** Inline `CLAUDE_CONFIG_DIR=…` prefix for commands Workspace types into
   *  this pane (POSIX), so a shell rc cannot override the account. */
  accountCommandPrefix: string | null
  /** For fresh claude panes: the UUID HW assigned via `claude --session-id`
   *  at spawn. tab-store reads this back to persist it on the leaf so the
   *  next restart can `--resume <uuid>`. Replaces the old lsof-based
   *  detection (which broke once claude stopped holding the .jsonl open).
   *  Null for non-claude / resumed / continued sessions. */
  assignedClaudeSessionId: string | null
  /** True once this agent's own TUI has painted — box-drawing frame chars seen
   *  anywhere in its byte stream. Tracked HERE, in main, because main sees every
   *  byte from spawn onward and its state survives a renderer reload; a pane
   *  that subscribes after the paint has nothing left to observe and used to sit
   *  behind "Starting Claude…" until a 20s failsafe. */
  /** Last size this PTY was resized to. The repaint nudge needs THIS pane's
   *  geometry; resizing an agent to another pane's size garbles its UI. */
  cols: number
  rows: number
  sawAgentPaint: boolean
  /** Wall-clock ms of the most recent frame-char sighting. Kept current (not
   *  just first-seen) so a caller can ask "has it painted SINCE this moment". */
  paintedAt: number
  /** Trailing bytes of the previous chunk, re-scanned with the next one so a
   *  frame char split across a chunk boundary is still detected. */
  paintCarry: string
  /** 579: this pane's side of OSC 7501. Made at its first output; absent or empty means the agent never reported. */
  programStatus?: ProgramStatusTracker
  /** 701c: root report numbers (`rootSeq`). Only a resting report numbered above the floor may end a stopped turn's question. */
  reportFloor?: number
  /** 701c: the root number at the latest Stop, wake or hand-back: a `working` above it was said by the turn that stops next. */
  reportWorkFloor?: number
  /** 701c: this run has had a Stop. */
  reportStopSeen?: boolean
  /** 671 D5: the tracker whose answered query was logged (once per run). */
  programStatusQueryTracker?: ProgramStatusTracker
  /** 671 D5: a query on this PTY while it was not an agent pane was logged. */
  programStatusShellQueryLogged?: boolean
  /** 579: when a human let the budget sweep have this hung pane (`releaseHung`). */
  hungReleasedAt?: number
  /** Rolling per-second output volume (#100), as 1-second buckets in a ring.
   *  `outBucketSec[i]` is the second each bucket counts, so a stale bucket is
   *  recognised instead of summed. Only NON-ECHO output is counted: a human
   *  typing into a pane is not the agent resuming work.
   *
   *  Why volume at all — recency already exists and cannot answer this: a pane
   *  parked at a permission prompt blinks a glyph every ~0.61s forever, so it
   *  is never quiet. Only how MUCH it emits separates parked from working.
   *  See RESUME_EVIDENCE_BYTES for the measurements. */
  outBucketBytes: number[]
  outBucketSec: number[]
  /** Memo for the agent-process check (see hasLiveAgentProcess). */
  agentProcessAlive?: boolean
  agentProcessCheckedAt?: number
  /** Budget proof is separate from the UI's fail-closed liveness boolean. */
  residentGeneration?: number
  residentObservedPresentAt?: number
  residentAbsentAt?: number
  /** Memo for the tty foreground-ownership check (agentOwnsPaneForeground) —
   *  the queue-input gate's authoritative signal. */
  agentFgOwned?: boolean
  agentFgCheckedAt?: number
  /** Wall-clock ms the agent was FIRST seen owning the tty's foreground —
   *  cleared whenever ownership is lost, so it always describes the current
   *  tenure, not a predecessor's. Readiness's maturity entrance: owning the
   *  foreground this long means raw mode is established and typed input lands
   *  in the agent's composer, whatever its output is doing (a working claude
   *  never goes quiet). */
  agentFgFirstOwnedAt?: number
  /** D30: when this agent's prompt was first PROVEN ready in its current run
   *  (see isPromptReady). Latched; reset when the agent is (re)started in this
   *  PTY. Until set, a quiet unpainted agent is 'starting' (then 'unknown'). */
  promptReadyAt?: number
  /** D30: a lifecycle hook (Stop / Notification / PostToolUse / codex) arrived
   *  from this run of the agent: it executed, so it had a prompt. */
  hookSeenAt?: number
  /** 330: when this pane's Claude was last launched as a RESUME (woken from sleep, restored after a relaunch); cleared
   *  by a fresh launch. Until its session's own hook arrives, messages wait for its SessionStart(resume) poll. */
  resumeLaunchAt?: number
  /** 330: its "resumed, but no wake hook started" episode is logged. */
  resumeNoHookLogged?: boolean
  /** 519: when this pane's own Claude last proved a SessionStart (its hook poll): the terms accept waits for one. */
  sessionStartAt?: number
  /** 519: how many writes reached this PTY by any path, terminal replies excepted (`writeToPty`). */
  inputRevision?: number
  /** The agent's own turn evidence (Claude Stop / PostToolUse, Codex
   *  UserPromptSubmit / PostToolUse / Stop) — never the idle nudge. A restart
   *  "continue" queued before this is stale (auto-continue, 154). */
  turnSeenAt?: number
  /** 335 r3 (verifier R2-F1): when this pane last did WORK, from work evidence only: a human keystroke (not a terminal
   *  report), a Claude turn start (UserPromptSubmit) or tool boundary (PostToolUse), a Codex rollout turn seen working.
   *  Never PTY output: a restore, resize or idle redraw is output at any age. Read as `lastWorkEvidenceAt` by the archive
   *  tier's main-lead pick (shared/work-activity), which persists it on the leaf. 618: the idle clocks read it through
   *  `activityClock` (with the turn hooks) once a Claude run has proven hooks. */
  lastWorkEvidenceAt?: number
  /** When the foreground answer in agentFgOwned was OBSERVED (the ps
   *  snapshot's launch time, not when we asked). Readiness only trusts an
   *  ownership answer observed after the terminal's last input-mode change. */
  agentFgObservedAt?: number
  /** Input-mode evidence (founder.139): the agent's TUI has turned bracketed
   *  paste ON (`CSI ?2004h`) and not turned it off since. Shells disable it
   *  before running a command, and the agent enables it only once its own
   *  input layer is live, so "foreground owned" + "paste mode on" is what
   *  proves typed bytes reach the composer rather than a cooked-mode tty. */
  agentPasteModeOn?: boolean
  /** Wall-clock ms of the last bracketed-paste mode transition. */
  agentPasteModeChangedAt?: number
  /** Trailing bytes of the previous chunk, so a mode sequence split across a
   *  chunk boundary is still seen. */
  inputModeCarry?: string
  // QA-33: current-run transcript evidence, refreshed off the synchronous state path.
  claudeTurnProbeAt?: number
  claudeTurnProbePending?: boolean
  claudeTurnEnd?: { at: number; checkedAt: number; conversationId: string; outputAt: number; agentOutputAt: number; generation: number | undefined }
  /** L1 r2: the last read of this pane's conversation file (`refreshClaudeTurnEvidence`): did its last turn END? Unlike
   *  `claudeTurnEnd` it is not voided by later output (a footer repaint is no turn); a later input voids it instead. */
  claudeRestRead?: { ended: boolean; open?: boolean; checkedAt: number; conversationId: string; startedAt?: number }
  claudeTurnInvalidatedAt?: number
  launchLine?: string
  /** 577 r2: a Codex on this machine: its folders are looked at before each start. */
  localCodex?: boolean
  /** 727: the `--add-dir …` this pane's last start put into its line (taken out again before the next start's). */
  codexAddDirs?: string | null
  /** 727: this run's own terminal title (OSC 0/2) as last seen in its stream (Codex says "Action Required" there), and
   *  whether it came after the run's last OSC 7501 report (r2). */
  codexWords?: CodexWords
  launchRetries?: number
  /** 437: this launch resumes a conversation (`claude --resume`, `codex resume`): an exit within RESUME_RETRY_MS
   *  relaunches it once with the same line. */
  launchIsResume?: boolean
  /** 595: this Codex launch is `codex resume` with no conversation id (Codex's own session picker, 445): until a
   *  conversation is bound to the pane, a brief typed there is lost, so the inbox holds it. */
  codexPickerLaunch?: boolean
  /** 711: the unbroken run of Starting/Unknown readings (`stalled-reclaim.nextStuckRun`). */
  stuckRun?: StuckRun
  /** 595: when the human's current likely draft began (its first text key while no draft was likely). */
  draftStartedAt?: number
  /** 595: when the inbox last logged this pane entering a draft hold (one line per hold, for counting the chip). */
  draftHoldLoggedAt?: number
  /** 595: the pending check that sends Workspace's own typed Claude brief once its composer provably still holds it. */
  ownLeftoverTimer?: ReturnType<typeof setTimeout>
  /** 437: the shell's exit status of the last command, from the shim's OSC 133;D (absent: an older shim, no shim). */
  lastExitCode?: number
  /** 437 r3: when that OSC 133;D arrived, i.e. when the agent's child exited. The retry window is judged from this, not
   *  from when the launch watch's census notices the exit. */
  lastExitAt?: number
  exitMarkCarry?: string
  launchReady?: boolean
  /** 544: the provisional agy empty composer has been observed since launch. */
  antigravitySeenPrompt?: boolean
  /** 445: Codex's start as its own screen tells it (codex-boot.ts); a new one at every launch of a Codex. */
  codexBoot?: CodexBoot
  codexWaitingTimer?: ReturnType<typeof setTimeout>
  codexWaitingToken?: object
  codexWaitingText?: string
  /** 445: when Codex last printed "Unsent draft:" here. Kept across relaunches: a typed brief's verdict reads it. */
  codexDraftLostAt?: number
  /** 445: when this pane's Codex last reported a submitted prompt (its UserPromptSubmit hook): a brief's "taken". */
  codexPromptHookAt?: number
  /** 540: monotonic evidence that this pane has had a hook or rollout turn; cache expiry cannot make it fresh again. */
  codexTurnObserved?: boolean
  /** 445: when this launch line was first queued (a relaunch keeps it): a human key after it ends the relaunches. */
  launchOriginAt?: number
  /** 445: a Codex relaunch is scheduled (its backoff runs until then); parked briefs wait for the relaunched Codex. */
  codexRelaunchAt?: number
  codexRelaunchToken?: object
  /** 445: this Codex launch is still watched for a dying start (it can still be relaunched). */
  codexStartWatching?: boolean
  launchFailure?: 'agent exited before ready'
  launchFailedAt?: number
  launchDeferred?: boolean
  /** 308: the budget it waits on, as of the last admission check (live of budget). Set only while held. 451: `memory`
   *  when a background wake waits because memory is red (the budget it reports is the memory-lowered one). */
  budgetHeld?: { live: number; budget: number; memory?: true; position?: number; priority?: BudgetPriority; admission?: string; level?: SlotLevel; raised?: number; waitedMs?: number; by?: string; why?: string }
  /** 640: Health read this run's agent stopped at a usage or model limit (its transcript's API error, `limitStop`, at
   *  `at`). With a sign-in prompt (`capacityStopOf`) it makes the pane hold no live slot until it works again. */
  capacityStop?: { kind: 'usage' | 'model'; at: number }
  /** C1 (357): this agent-spawned Claude run was found never briefed (`never-briefed.ts`, set by `releaseUnbriefed`):
   *  while `unbriefedReleased` still holds it counts against no live-agent budget. `run`: the run it was found on. */
  unbriefedRelease?: { at: number; run: number }
  /** 642: the human started this agent (a new agent pane in the UI): the memory admission gate never holds it. */
  humanStarted?: true
  /** 451: the heavy-slot ticket this pane's command waits on. While set, nothing types the command: not the 250 ms
   *  spawn timer, not the renderer's mount trigger, not a wake. `releaseHeavyHold` types it when the ticket starts. */
  heavyHeld?: string
  /** 451 r4 (PM ruling 2): this wake carries something (a message, a brief, a human's or an agent's explicit ask): the
   *  memory gate never holds it. Cleared when the agent launches; a later wake with nothing to deliver is gated again. */
  memoryExempt?: true
  /** 308: created by an explicit spawn (openClaudePane, a new pane in the UI): foreground demand for the
   *  live-agent budget until its first launch. A later wake of the same pane is background like any other. */
  explicitSpawn?: boolean
  /** Q2 (358): the levels asked for this pane's start, with who and why: its spawn's (`spawn`, openClaudePane `priority`)
   *  and one per waiting message (keyed by its inbox item, queueInput `priority`). r2 (review 4): a message's ask leaves
   *  with the message (delivered, withdrawn, refused), and the level is recomputed. All cleared when the agent launches.
   *  r2 (Sonnet P1): null = a waiting message that asked no level: the pane carries something, so it waits at least as
   *  a wake by message would (normal, unless its base is set). */
  slotAsks?: Map<string, SlotPriority | null>
  /** Q2b (358): an agent was already slept below the 5 min floor for this urgent waiter; any further slot it waits for
   *  comes at the floor. Cleared when it launches or its queued start is dropped. */
  urgentFloorSpent?: true
  /** Q2 (358): the level this pane waits at when nothing asked for one (permanent and monitor agents: background). */
  slotDefault?: SlotLevel
  /** 571: told once how this held pane's start ended: its agent is up, its launch failed, or the pane closed first. */
  startWatch?: (outcome: QueuedStartOutcome) => void
  briefFailure?: 'brief not taken'
  launchOutput?: string
  launchWrittenAt?: number
  launchPromptAt?: number
  launchObservedAlive?: boolean
  launchWatch?: ReturnType<typeof setTimeout>
  launchToken?: object
  /** 439 r3: this PTY's pane token (pane-token.ts), retired at kill/release so a released pane's archived leaf holds no
   *  secrets authority while the OS exit is still on its way. */
  paneToken?: string
  /** 439 r4: the 0600 file holding it. Its path goes ONLY on the agent CLI's launch line (withPaneTokenFile), never into
   *  the PTY env, so the long-lived shell holds no capability. */
  paneTokenFile?: string
  codexTurnProbeAt?: number
  codexTurnProbePending?: boolean
  codexOutputVersion?: number
  codexTurnInvalidatedAt?: number
  codexTurnEvidence?: { state: 'working' | 'idle'; startedAt: number | null; at: number; checkedAt: number; conversationId: string; outputAt: number; agentOutputAt: number; outputVersion: number; generation: number | undefined }
  claudeToolSeenAt?: number
  /** Wall-clock ms the most recent brief body was typed by deliverPaste — the
   *  identity a safe composer clear checks (nothing else typed since). */
  lastBriefTypedAt?: number
  /** Short-lived observers of this pane's output (brief delivery evidence). */
  outputTaps?: Set<(data: string) => void>
  /** Wall-clock ms of the most recent PTY output — ANY output, echo included.
   *  Feeds boot-settle gates, Recent's activity sort, and suspension idleness
   *  (typing keeps a pane resident), where "the pane is doing something"
   *  is the right question regardless of who caused it. */
  lastOutputAt: number
  /** Wall-clock ms of the most recent output NOT attributable to the human's
   *  own typing (see ECHO_GRACE_MS). THIS is what "working" means: the agent
   *  produced something. Raw lastOutputAt made a pane read as working the
   *  whole time the human typed into it — keystroke echo and composer
   *  repaints are output too, but they are not the agent doing work. */
  lastAgentOutputAt: number
  /** Wall-clock ms of the human's last keystroke into this PTY (renderer
   *  TERMINAL_WRITE only — agent-driven typeSubmit/autoCommand writes do NOT
   *  stamp this, so a queued brief's aftermath still counts as agent work). */
  lastHumanInputAt?: number
  /** 409: the last time the HUMAN did something in this terminal (a key, a paste, a click): `lastHumanInputAt` without
   *  the terminal's own reports (focus, cursor position, device and mode reports, colour replies), which xterm writes
   *  through the same funnel with nobody at the keyboard. Read by "the founder was just typing in that pane". */
  lastHumanActedAt?: number
  /** Latched once the pane's BOOT RENDER is over. Until then the pane
   *  classifies as 'starting', never 'working' — a fleet resuming 40
   *  transcripts made the working tally flap 40→15→40 as reprint bursts
   *  crossed the busy window. Latching usually also drops lastAgentOutputAt,
   *  so the reprint itself never counts as the agent doing work.
   *
   *  What it must NOT wait for is a quiet gap: a WORKING agent never gives one
   *  (Claude repaints its spinner several times a second for as long as the
   *  turn runs), so requiring one pinned every busy pane in 'starting' and the
   *  status bar read `0 working` while agents were visibly mid-turn (#94).
   *  See bootSettledNow for the entrances that replaced it. */
  bootSettled?: boolean
  /** Wall-clock ms this pane's AGENT command was typed into its shell — the
   *  anchor for the boot-reprint grace. Distinct from spawnedAt: a restored
   *  pane spawns as a bare shell and only resumes when the renderer subscribes
   *  (or, if suspended, when it is revealed), which can be minutes later.
   *  Unset for panes spawned without an auto-command. */
  antigravityLogPath?: string
  /** 544/329: the exact folder mkdtempSync made for that log; the only thing removed when the pane exits. */
  antigravityTempDir?: string
  agentStartedAt?: number
  /** Wall-clock ms this PTY was created. Immutable (unlike lastOutputAt) —
   *  the "since" anchor for post-spawn codex session detection, which pairs
   *  a pane to the rollout file that became active after it spawned. */
  spawnedAt: number
  /** Set once an agent (claude/codex) pane is confirmed ready to accept typed
   *  input (agent process alive + TUI painted + boot render settled).
   *  typeSubmit writes without parking once true — though it still re-verifies
   *  the agent process on each write and REVOKES this flag if the agent has
   *  exited (the pane is a bare shell again). Before/without it, input is
   *  parked in pendingInput so a queued brief is never typed into the shell
   *  where it could execute (#91). Shell/ssh panes never park — undefined is
   *  treated as ready for them. */
  inputReady?: boolean
  /** Briefs parked by typeSubmit before the pane was inputReady, flushed in
   *  order once it is (or rejected wholesale if it never becomes so). Only
   *  ever populated for agent panes. */
  pendingInput?: PendingSubmit[]
  /** Wall-clock ms of the human's last REAL key press into this PTY — reports
   *  xterm generates itself (focus, mouse, query replies) excluded (WS-027). */
  lastHumanKeyAt?: number
  /** 222: the human's last TEXT or Enter here (navigation and clears excluded): what answers an escalation. */
  lastHumanTypedAt?: number
  /** When this pane's composer was last known untouched: a relay typed and
   *  submitted with no key pressed since it started. Any key press after this
   *  means the composer is TOUCHED, and nothing is typed into it (r7). */
  composerCleanAt?: number
  /** 672b r4: when Workspace last wrote an Enter of its own into this pane (the click's answer says whether it did). */
  workspaceEnterAt?: number
  /** 672b: the composer state machine (composer-state.ts): every human key and every redraw of the composer after it.
   *  The one source of truth for "may Workspace type here / is the human's text in there". */
  composer?: ComposerTracker<ScreenSnapshot>
  /** r8 #1 → 672b: READ-ONLY VIEW of `composer` (an accessor, attachComposer): the composer holds the human's text (typed,
   *  or drawn after their key). Setting it is a test seam (true = text just typed, false = no human text). */
  draftLikely?: boolean
  /** Best-effort composer line from human keystrokes (login-intercept); null = unknown until a submit or clear. */
  composerLine?: string | null
  /** Verified founder relay r3: what may be in Claude's composer besides what the human sees there. `wsSeq`: Workspace's
   *  write count (`workspaceWriteSeq`) when the composer was last known empty; `pastes`: bodies the human pasted through
   *  their own key funnel since then (bracketed paste), oldest first; `over`: more than is kept, or a paste split across
   *  writes. Undefined = a new pane: nothing written, nothing pasted. */
  relayComposer?: { wsSeq: number; pastes: string[]; over?: true }
  /** Workspace's write count at the human's last Enter: what the composer is known empty of once that Enter is confirmed. */
  submitPendingWsSeq?: number
  /** 170 hotfix: human write chunks that grew the current known composer line (keystroke evidence for the login guard). */
  composerKeystrokes?: number
  /** r8 #1: the human pressed Enter at this moment; the agent's next turn
   *  boundary confirms it was a send and marks the composer clean. */
  submitPendingAt?: number
  /** Human Enter retained until a proved new turn, independent of Stop clearing the composer latch. */
  codexComposerClearedAt?: number
  codexHumanPendingAt?: number
  /** 715: the first of two idle readings of Codex's display after the start window (codex-human-pending.ts). */
  codexIdleSeenAt?: number
  /** 532 item 8: the Codex brief Workspace typed last without a confirmed submit (codex-own-brief.ts). */
  codexOwnBrief?: OwnBriefTyped
  /** 568: Claude text typed into an empty composer; collapsed pastes stay manual. Spent before any Enter. */
  /** 595 `cover`: the one-line cover typed before a long paste (387), part of Workspace's own text in the composer. */
  claudeOwnBrief?: OwnBriefTyped & { ready: boolean; cover?: string; wanted?: () => boolean }
  /** 532 item 8: when Codex's hook last reported its turn idle. */
  codexIdleHookAt?: number
  replyHumanSubmitAt?: number
  /** Verified founder relay: the human's Enter that sent TEXT (a draft was in the composer, or the keys carried some),
   *  with Workspace's write count and the pane's conversation binding at that moment. Read once, by the NEXT turn start
   *  (recordHumanPrompt): only that turn's prompt, in the same binding, within HUMAN_PROMPT_SUBMIT_WINDOW_MS and with no
   *  Workspace write in between, is recorded as the human's (human-prompts.ts). `twice`: another Enter came while this
   *  one was pending, so neither binds. Esc or Ctrl-C (an interrupt) drops it. `shown` (r3): what Claude's composer
   *  showed at this Enter, read from the pane's screen mirror with the human's pastes expanded (composerSubmission);
   *  undefined while the read is pending, null when unknown. The prompt is recorded only when the composer showed exactly
   *  it (`composerShows`, r4: every character and word boundary; layout only at a row break the screen proves). */
  humanPromptEnter?: { at: number; wsSeq: number; session?: string; generation?: number; twice?: true; shown?: ComposerShown | null }
  /** Verified founder relay: Workspace's own writes into this PTY, counted (every write but the human's keys and the
   *  terminal's replies; writeToPty). A human Enter followed by one binds no prompt. */
  workspaceWriteSeq?: number
  /** r8 #2: the human hovered this pane (the chip resets its countdown). */
  lastHoverAt?: number
  /** 287: the screen row last logged as holding this pane's inbox (logs once per row, not per sweep). */
  lastPromptHoldLine?: string
  /** Resolves when this PTY's onExit has DELIVERED — i.e. node-pty's waitpid
   *  thread has called back into JS. Owned by the PtyExitTracker (293), which
   *  quit drains: letting app teardown race in-flight ThreadSafeFunction
   *  callbacks is what aborts a quit under a large fleet
   *  (Napi::Error::ThrowAsJavaScriptException → std::terminate → SIGABRT). */
  exited: Promise<void>
  /** SUSPENDED TO ITS JOURNAL (the live-agent budget): this pane's fat agent
   *  process was killed and the pane respawned as a bare shell holding a
   *  DEFERRED `claude --resume`. While set, triggerDeferredAutoCommand
   *  refuses to fire (the renderer's mount trigger must not revive what the
   *  sweep just suspended) — the resume fires when the pane is REVEALED
   *  (setSessionVisible) or an agent queues input to it (typeSubmit). */
  suspendedUntilReveal?: boolean
  /** Whether this pane is currently on screen (reported by the renderer).
   *  Drives output-batching aggressiveness — see setSessionVisible. */
  visible: boolean
  /** A renderer has reported this session's visibility at least once. Until
   *  then `visible` is only the spawn-time assumption, not a human looking.
   *  647: every "on screen" read outside output batching goes through `onScreen`. */
  visibilityReported?: boolean
  /** Wall-clock ms this pane was last on screen. The LRU key for deciding
   *  which idle agent to suspend first when over the live-agent budget. */
  lastVisibleAt: number
}

/**
 * 647: on screen = a renderer SAID so. A session is born `visible: true` for output batching only, and a renderer that
 * never got its pane never says otherwise: a hidden or occluded window runs no animation frame, so it applies no tab
 * change (`renderer/stores/tab-change-queue.ts`), and a pane woken or spawned meanwhile mounts no terminal to report.
 * Read raw, that default kept such a pane "on screen" for every reaper (GC `visible`, suspension, slot holds, the
 * archive recheck) until the window came back; red memory could not park it. The human's own tab is still kept by
 * main's active tab (`focused-tab`), which needs no report.
 */
function onScreen(s: Pick<PTYSession, 'visible' | 'visibilityReported'>): boolean {
  return s.visible && s.visibilityReported === true
}

// PTY output coalescing. node-pty emits many small chunks during heavy output
// (builds, `cat` of a big file); sending one IPC message per chunk to every
// window floods the channel and the journal does an O(buf) trim per chunk.
// We batch each session's output and flush at most once per OUT_FLUSH_MS, or
// immediately once OUT_FLUSH_BYTES has accumulated. The window is sub-frame so
// interactive echo stays imperceptibly fast, but a burst of N chunks collapses
// into a single IPC send + a single journal append.
const OUT_FLUSH_MS = 8
const OUT_FLUSH_BYTES = 64 * 1024

// Background sessions get a MUCH coarser flush window. The 8ms above is sized
// for interactive echo on the pane you're looking at, but it's paid PER
// SESSION: with ~50 restored panes reprinting transcripts at once that's up to
// thousands of IPC messages/sec, each structured-cloned and dispatched on the
// renderer's single event loop — the same loop handling your keystrokes, hence
// "typing goes slow soon after opening". Hidden panes have no latency
// requirement (nobody is watching them), so batching them at 500ms cuts the
// message rate by ~60x with identical bytes and ordering. The pane flips back
// to OUT_FLUSH_MS the moment it's revealed, and setFlushMs reschedules any
// pending timer so revealing never waits out a slow window.
// 100ms, not 500ms. The batching win is roughly logarithmic — 100ms already
// collapses ~12 flushes into one — while the RISK scales with the interval:
// this depends on a renderer-reported visibility flag, and if that flag is
// ever wrong or lost (a renderer reload, a dropped IPC), the pane is stuck on
// this interval. At 500ms a stuck pane looks frozen; at 100ms the worst case
// is imperceptible. Bound the damage of being wrong, not just the cost of
// being right.
const OUT_FLUSH_MS_HIDDEN = 100

// Readiness gating for typeSubmit into an agent (claude/codex) pane. A brief
// queued the instant after spawn races the agent's boot: bytes typed before its
// readline is live land in the still-active SHELL — worst case they EXECUTE
// there (#91: a long brief hit zsh and blew up on a paren). So input targeting
// an agent pane is PARKED until the pane is provably ready, and if readiness
// never arrives within INPUT_READY_TIMEOUT_MS the input is NOT delivered —
// typing it anyway would put it in a bare shell — and the caller gets
// AgentNotReadyError to surface.
//
// The gate's core signal is the kernel's own answer to "where do typed bytes
// go": the FOREGROUND PROCESS GROUP of the pane's tty (ps tpgid, read from the
// shared snapshot — no extra process work). Input to a tty is delivered to the
// foreground group and nowhere else, so "the agent owns the foreground" is
// authoritative, not a heuristic: a bare shell, a claude that exited, a claude
// suspended with ctrl-Z, and a vim the human launched all read as NOT the
// agent, categorically. Earlier cuts approximated this with paint detection +
// output settle + process liveness, and each proxy had a starvation or
// false-positive mode the real signal doesn't.
//
// On top of ownership, delivery waits for ONE of two entrances — because
// ownership proves routing, not that the agent has finished entering raw mode
// (a TUI initializing its terminal can flush pending tty input, which is the
// old eaten-front-of-brief bug):
//  - Boot settle: no PTY output for INPUT_SETTLE_MS (and INPUT_MIN_BOOT_MS
//    since spawn) — the fast entrance for a freshly booted pane whose render
//    just went quiet.
//  - Ownership maturity: the agent has owned the foreground CONTINUOUSLY for
//    INPUT_FG_MATURITY_MS. Raw mode is established within the first moments
//    of ownership; a busy agent whose spinner never lets output settle is
//    admitted here.
//
// founder.139: neither entrance proves the agent's INPUT LAYER is live. A
// graph node's brief was typed after zsh exec'd `claude` (so claude owned the
// foreground) but before claude put the tty in raw mode: the boot went quiet
// for 400ms while claude loaded, settle passed, and the bracketed paste was
// echoed by the cooked line discipline and left a garbled fragment in the
// composer. Under PTY/CPU pressure the maturity entrance admits the same
// window (a boot can take longer than 2s). So both entrances now also require
// input-mode evidence: the agent has turned bracketed paste on (?2004h), that
// mode has held for INPUT_MODE_SETTLE_MS, and the foreground answer was
// observed AFTER the mode last changed. The shell turns the mode off before it
// executes a command, so a paste-mode-on read with the agent in the foreground
// can only come from the agent itself.
const INPUT_SETTLE_MS = 400
const INPUT_MIN_BOOT_MS = 600
const INPUT_FG_MATURITY_MS = 2_000
/** How long the agent's bracketed-paste mode must hold before input is typed.
 *  Claude toggles it off/on once during init; this outlasts that toggle. */
const INPUT_MODE_SETTLE_MS = 300
/** 278: how long the pre-Enter check may wait for that settle window to run
 *  out again after the paste (see deliverPaste), and how often it re-reads.
 *  It needs a ps snapshot STARTED after the re-assert (shared, 750 ms TTL,
 *  ~0.4 s per scan at load 40) plus the settle window; 5 s leaves room. */
const ENTER_RECHECK_MAX_MS = 5_000
const ENTER_RECHECK_POLL_MS = 50
/** 278 r3: the composer evidence must hold on two screen reads this far apart (longer than a TUI frame), the second
 *  read immediately before the Enter — a prompt Claude was about to draw has painted by then. */
const ENTER_CONFIRM_GAP_MS = 150
/** 278 r3: how long the Enter may wait for Claude to PAINT the brief into its composer. Under load the paint lags the
 *  paste by > 600 ms (measured, 2.1.285 at load 36); a prompt on screen withholds at once instead. */
const ENTER_COMPOSER_WAIT_MS = 3_000
/** Bytes kept across chunks so a split `CSI ?…2004h` is still recognised. */
const INPUT_MODE_CARRY_CHARS = 24
/** 373b: how much of a run's raw output is kept to draw the sign-in screen mirror from, for a pane that has none. */
const SIGN_IN_TAIL_CHARS = 256_000
/** 373b r2: the longest a click waits for the screen mirror to parse what the pane already printed. */
const SIGN_IN_MIRROR_WAIT_MS = 1_000
/** 577: how long Health's Trust waits for the screen to show the yes selected before it gives up without pressing Enter. */
const TRUST_SELECT_WAIT_MS = 1_500
const TRUST_SELECT_POLL_MS = 50
/** Private-mode set/reset sequences; the params may list several modes. */
const PRIVATE_MODE_RE = /\x1b\[\?([\d;]+)([hl])/g
/** Ctrl-U: Claude Code's composer deleteToLineStart. */
const COMPOSER_KILL_LINE = '\x15'
const INPUT_READY_TIMEOUT_MS = 60_000
/** 571: a launch typed this long ago, never seen alive, with the shell back on the terminal, did not come up. */
const LAUNCH_NEVER_UP_MS = 60_000
/** 437: a resume (Claude or Codex) that exits this soon after its launch line, ready or not, is relaunched once with
 *  the same line. 16 Oct: the agent's Codex resume painted and exited ~25 s after the restart, and nothing started it. */
export const RESUME_RETRY_MS = 60_000
/** 437 r8: the process proof behind `hookOwnPids` (see there). */
interface HookOwner { pid: number; chain: ProcIdentity[]; gen: number }
/** 437 r8: one arriving hook's single decision (see `hookArrivals`). */
interface HookArrival { paneId: string; gen: number; verdict?: 'own' | 'nested'; proof?: 'own'; settled: boolean; stale: boolean; failed?: boolean; done?: Promise<void> }
/** 437 r8: the hooks whose arrival carries an identity check (the ones that bind, end a turn or wait): never a tool. */
const IDENTITY_EVENTS: ReadonlySet<string> = new Set(['SessionStart', 'Stop', 'Notification'])
/** 437 r3: how long after an in-window exit mark the watch keeps going to confirm the exit with a fresh census. */
export const RESUME_EXIT_CONFIRM_MS = 15_000
/** 445 (PM ruling 1): a Codex launch, fresh or resume, that dies in its bootstrap or before its first turn is relaunched
 *  after each of these waits in turn (so up to two relaunches), only before any human key. 20 Oct: Codex 0.159.2 exited
 *  ~16 s into its start ("account/read failed during TUI bootstrap … workspace routing discovery timed out"). */
export const CODEX_RELAUNCH_BACKOFF_MS: readonly number[] = [3_000, 10_000]
/** 445: an exit this soon after a Codex launch, with no turn yet, counts as its start dying. */
/** Codex's idle composer on screen at start-up: 348's empty-composer reading, or 0.172's placeholder row over a footer that
 *  carries "? for shortcuts" (0.172 also wraps a long cwd beneath its composer, and may show "← for agents" and a
 *  right-hand "⚠ 1 warning · f2 to view" on that footer row, which codexEmptyComposer does not accept). */
export function codexStartupComposerShown(screen: ScreenSnapshot | null): boolean {
  return codexEmptyComposer(screen) || (screen?.lines[screen.cursorY]?.trim() === '› Ask Codex to do anything'
    && screen.lines.slice(screen.cursorY + 1).some(line => line.includes('? for shortcuts')))
}
/** release348 run 5: the start screens Codex draws before its first turn that its display alone can show to be gone. A
 *  sign-in and a terms screen are never among them: only the human ends those (373 r6). */
export const CODEX_START_SCREENS: ReadonlySet<AgentDialogKind> = new Set<AgentDialogKind>(['trust', 'codex-restricted', 'codex-hooks', 'codex-update'])
/** The gap between the two readings that retire a start screen on display evidence. */
export const CODEX_START_RETIRE_GAP_MS = 2_000
export const CODEX_START_WATCH_MS = 90_000
/** 532 item 7: how long a brief waits in the inbox for a Codex start before the readiness gate's own wait decides. */
export const CODEX_START_HOLD_MS = 5 * 60_000
/** 445: how long a typed brief's verdict waits for the launch watch to see Codex's exit (it polls every 500 ms). */
const CODEX_REDELIVERY_WAIT_MS = 3_000
/** OSC 133;D;<status> — the shim's "the last command finished with this status" (shell-integration.ts). */
const EXIT_MARK_RE = /\x1b\]133;D;(\d+)\x07/g
// Rollouts normally append immediately. Six seconds allows a loaded TUI to
// finish rendering, while one retry keeps a failed brief bounded to ~12 s.
const CODEX_SUBMIT_CONFIRM_MS = 6_000

/** 230: how long the agent must stay off the tty foreground before its pane reads Stopped (a transient probe miss is not an exit). */
const AGENT_EXIT_CONFIRM_MS = 5_000
/** 671 D5: how long after an answered OSC 7501 query a run that has sent no report is logged as a missed handshake. Claude
 *  reports `idle` about 0.5 s after its query (579 capture). */
const PROGRAM_STATUS_SILENT_MS = 10_000
/** 287 r2 (N1): the single keys that answer or move a Claude prompt's select (isAnswerKey's keys, plus ↑/↓). */
const PROMPT_ANSWER_KEY = /^(?:\r|\n|\r\n|\x1b|[0-9]|\x1b\[27u|\x1b\[13u|\x1b\[[AB]|\x1bO[AB])$/
/** 230: while a blocking dialog is up the brief waits for the human's answer (a Needs-you asks for it), up to this. */
const INPUT_DIALOG_WAIT_MS = 30 * 60_000
/** How often the parked-input waiter re-checks readiness. */
const INPUT_POLL_MS = 250

/** How long a pane's output is presumed to be BOOT RENDER — the agent booting
 *  and reprinting its restored transcript — rather than the agent working.
 *  Measured from the agent command, not the spawn, so a pane resumed minutes
 *  after spawn (deferred restore, or a suspended pane woken by a reveal) gets
 *  its own grace. Generous enough to cover a heavy transcript reprint; short
 *  enough that a working agent nobody briefed still shows up in the tally
 *  while its turn is young. Delivered input ends the grace immediately. */
const BOOT_REPRINT_GRACE_MS = 10_000

/** D30 readiness probes (kickStateProbes): one fleet-wide sweep instant per
 *  READINESS_PROBE_MS for panes that may still be starting, and one per
 *  READINESS_BACKOFF_MS for panes past STARTING_TIMEOUT_MS. */
export const READINESS_PROBE_MS = 1_000
export const READINESS_BACKOFF_MS = 15_000

/** Output arriving within this window of a human keystroke is attributed to
 *  the KEYSTROKE (echo, composer repaint), not to the agent working. Echo
 *  lands in single-digit ms; claude's per-keystroke redraw bursts trail by
 *  ~100-200ms; a streaming response keeps producing long past this window,
 *  so real work is detected within half a second of starting. */
const ECHO_GRACE_MS = 500

/** Buckets in the rolling output-volume ring: one per second of
 *  RESUME_EVIDENCE_WINDOW_MS, plus one so the in-progress second never evicts
 *  the oldest one still inside the window. Bucket granularity makes the window
 *  5–6s rather than exactly 5s, which the 10x threshold margin absorbs. */
const OUT_BUCKETS = Math.ceil(RESUME_EVIDENCE_WINDOW_MS / 1000) + 1

/** Add a chunk to the pane's rolling volume ring. String length, not
 *  Buffer.byteLength: these streams are ANSI escape sequences and ASCII, so
 *  the two agree within a few percent, and this runs on every chunk. */
function noteOutputVolume(session: PTYSession, chars: number, now: number): void {
  const sec = Math.floor(now / 1000)
  const slot = sec % OUT_BUCKETS
  if (session.outBucketSec[slot] !== sec) {
    session.outBucketSec[slot] = sec
    session.outBucketBytes[slot] = 0
  }
  session.outBucketBytes[slot] += chars
}

/** Non-echo output this pane emitted over the last RESUME_EVIDENCE_WINDOW_MS. */
function recentOutputBytes(session: PTYSession, now: number): number {
  const oldest = Math.floor((now - RESUME_EVIDENCE_WINDOW_MS) / 1000)
  let total = 0
  for (let i = 0; i < OUT_BUCKETS; i++) {
    if (session.outBucketSec[i] >= oldest) total += session.outBucketBytes[i]
  }
  return total
}
// Spacing between successive queued briefs when flushed together, so each
// discrete \r registers as its own submit rather than gluing onto the next.
const INPUT_FLUSH_SPACING_MS = 300

/** Thrown (as a rejection) by typeSubmit when an agent pane never became ready
 *  within the bounded wait. The input was NOT typed anywhere — delivering it to
 *  the bare shell is exactly the failure mode this guards against (#91). The
 *  API layer maps this to a distinct HTTP status so callers can retry. */
/** 241: thrown (as a rejection) when a pane's agent has EXITED — the liveness sweep's verdict — while input waits
 *  for it to become ready. Distinct from AgentNotReadyError: waiting longer will not help; the agent must be restarted. */
export class AgentExitedError extends Error {
  /** 532 item 7: proof for the inbox that not a byte of this delivery was typed (draft-inbox `neverTyped`). */
  readonly neverTyped = true
  constructor(message = 'agent has exited — nothing was typed') {
    super(message)
    this.name = 'AgentExitedError'
  }
}

/** 293: thrown by create() once quit has begun. A PTY spawned during the drain would outlive it, and its exit would land in
 *  the dying JS environment (SIGABRT): quit refuses new terminals rather than chase them. */
export class ShuttingDownError extends Error {
  constructor(message = 'Workspace is quitting: no new terminals') {
    super(message)
    this.name = 'ShuttingDownError'
  }
}

export class AgentNotReadyError extends Error {
  /** 532 item 7: thrown only by the readiness gate, before anything is typed (draft-inbox `neverTyped`). */
  readonly neverTyped = true
  constructor(message = 'agent never became ready — input not delivered') {
    super(message)
    this.name = 'AgentNotReadyError'
  }
}

/** 308: the wait for readiness ended while the live-agent budget still holds the pane. It is queued, not broken: it starts
 *  by itself when a slot frees. The API answers 503 `agent-queued`, never 504 "never became ready". */
/** 571: how a held pane's start ended, for whoever spawned it. */
export type QueuedStartOutcome = 'started' | 'failed' | 'closed'

export class AgentQueuedError extends AgentNotReadyError {
  constructor(message = 'agent is queued: live-agent budget full — input not delivered') {
    super(message)
    this.name = 'AgentQueuedError'
  }
}

/** 308: whose demand a budget waiter is (see PTYManager.budgetTier). A human's waiter is served first; Q2 (358): spawn
 *  and background decide reclaim demand and the memory gate, and the order between them is the level (`slotLevelOf`). */
export type BudgetTier = 'human' | 'spawn' | 'background'
/** What the retry pass asks the archive sweep to make room for. */
/** 548: `background` counts wakes the configured budget holds, never one only the memory gate holds. */
/** Q2 (T-NGNM32): `urgent`, the URGENT waiters (already counted in `spawn`), present only when there are some: they may
 *  sleep an agent idle under the 5 min floor (`agent-suspension.ts` URGENT_IDLE_FLOOR_MS). */
export interface BudgetDemand { human: number; spawn: number; background: number; urgent?: number }
/** Q2b (358): what one reclaim did for the urgent waiters: `underFloor` agents slept below the 5 min floor. */
export interface BudgetReclaimed { underFloor: number }
export interface BudgetHold { live: number; budget: number; tier: BudgetTier; position: number; priority: BudgetPriority; memory?: true; admission?: string
  /** Q2 (358): the level it ranks at now (its own level raised one per SLOT_AGE_STEP_MS waited), `raised` = the steps
   *  gained by waiting, `waitedMs`, and who set its own level and why (urgent always says both). */
  level: SlotLevel; raised: number; waitedMs: number; by?: string; why?: string }
/** Q2 (358): where a waiter's own level comes from. */
export interface SlotLevelOf { level: SlotLevel; by?: string; why?: string }

/** One parked typeSubmit awaiting an agent pane's readiness: the body to type
 *  plus the promise settlers of the caller waiting on delivery. */
interface PendingSubmit {
  body: string
  guard?: DeliveryGuard
  resolve: (result: TypeSubmitResult) => void
  reject: (err: Error) => void
}

/** What typeSubmit can honestly claim about one brief (WS-023). `typed`: the
 *  kernel accepted every byte of the body. `submitted`: the Enter after it was
 *  accepted too. Neither proves the agent RECEIVED the text intact — only its
 *  transcript can (see queue-input-confirm). `method` records how it was typed. */
/** 518: what a graph brief asks of the inbox: withdraw it when it is no longer wanted, and say at once when it parks. */
export interface BriefInboxOptions {
  stillWanted?: () => boolean
  onParked?: (reason: string) => void
}

export interface TypeSubmitResult {
  /** Nothing typed: the sender withdrew the message during readiness. */
  withdrawn?: boolean
  withdrawnBy?: InboxWithdrawer
  reason?: 'brief not taken' | 'unverifiable'
  queuedForAgent?: boolean
  confirmed?: boolean
  typed: boolean
  submitted: boolean
  method: 'bracketed-paste' | 'raw' | 'hook'
  /** Agent panes: when the body was typed — the handle clearUnsubmittedPaste
   *  takes to prove nothing else was typed into the composer since. */
  typedAt?: number
  /** Nothing typed: a human key press arrived first (the inbox re-parks it). */
  heldForHuman?: boolean
  /** 672b r4: nothing typed: right before the write, the composer on screen showed something other than the agent's own
   *  empty placeholder (`text`: visible text; `unreadable`: a composer we cannot prove empty). Re-parked, like heldForHuman. */
  heldByComposer?: 'text' | 'unreadable'
  /** 672b r4: typed, and Workspace DID write an Enter (whether the agent took it as a send is `submitted`). */
  enterWritten?: boolean
  /** 571: nothing typed: the live-agent budget holds the pane (the inbox re-parks it as queued for a slot). */
  heldForSlot?: boolean
  /** 595: nothing typed: the Codex turn was running at the last check before typing (the inbox re-parks it). */
  heldForTurn?: boolean
  /** Typed, but the human started typing before the Enter, so it was NOT
   *  submitted: their keys follow it in the composer, and sending would send
   *  their text too. Left for them. */
  interruptedByHuman?: boolean
  /** 278: typed, Enter withheld on a pane that is still open — why: a dialog
   *  opened; a prompt is up (r3: a numbered select or prompt footer on screen,
   *  or the hook says blocked — the Enter would answer it); Claude's screen did
   *  not positively show its composer holding the brief (r3, fail closed); the
   *  agent lost the foreground or its paste mode; or its input did not settle
   *  within ENTER_RECHECK_MAX_MS. Absent = the pane went away. */
  enterWithheld?: 'dialog' | 'prompt' | 'no-composer' | 'not-agent' | 'input-not-settled'
  /** Typed without an Enter on purpose: the human clicked to deliver while
   *  their composer may hold a draft, so they send it (WS-027). */
  leftInComposer?: boolean
}

// Agent briefs are typed as ONE bracketed paste (WS-023). A raw write longer
// than the pty's kernel buffer (~1KB on macOS) reaches the TUI as several
// reads; Claude Code treats a single read over 800 chars as a paste and
// inserts a "[Pasted text #N]" placeholder, but the tail read is handled as
// keystrokes against the composer value from BEFORE the placeholder landed —
// so it overwrote the placeholder and a 1,089-char brief arrived as its final
// 69 chars. Bracketed-paste markers make the TUI's parser assemble the whole
// body however the kernel splits it, and an Enter behind them always submits.
// Claude Code and Codex both enable the mode (?2004h) at boot.
const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'
/** Pause between a body landing and its Enter, so the Enter is a discrete key
 *  read after the paste is committed rather than part of the same burst. */
const SUBMIT_ENTER_DELAY_MS = 200
/** 387: pause between the typed cover line and the paste behind it, so they are two reads (measured with 400 ms;
 *  the drain wait before it already separates the writes). */
const COVER_SETTLE_MS = 150

/** 387: the pane a queued message is from. Its identity and standing are read from Workspace's pane list by session id;
 *  `relation` is a standing Workspace itself recorded elsewhere (the owner it routed a question to), used only when
 *  the pane list gives none and the pane was identified. Nothing here comes from the message text. */
export interface QueueInputFrom {
  sessionId: string | null | undefined; kind?: string; what?: string; relation?: string
  /** Verified founder relay: complete sentences the sender says the human typed in the SENDER's pane. Checked here
   *  against Workspace's own record (verifyFounderRelay); a quote that fails throws FounderQuoteRefused, nothing queued. */
  founderQuote?: string
  /** The caller's pane token (header `x-hormesis-pane-token`): the only proof of which pane is relaying. */
  founderToken?: unknown
}

/** Verified founder relay: the quote is not the human's own words in the sender's pane. Nothing was queued. */
export class FounderQuoteRefused extends Error {
  constructor(message: string, readonly code: string) { super(message); this.name = 'FounderQuoteRefused' }
}
/** Verified founder relay: a human Enter binds only a turn start this soon after it. Claude's prompt hook runs within a
 *  second of the Enter at an idle agent; a prompt it queued behind a running turn starts later and is never recorded. */
export const HUMAN_PROMPT_SUBMIT_WINDOW_MS = 10_000
/** How often the drain wait re-checks node-pty's write queue. */
const DRAIN_POLL_MS = 10
/** A TUI that reads nothing for this long (plus a per-KB allowance) is not
 *  taking input: the body is reported untyped and no Enter is sent. */
const DRAIN_TIMEOUT_BASE_MS = 10_000
const DRAIN_TIMEOUT_PER_KB_MS = 100
/** Without an inspectable write queue (e.g. Windows ConPTY), wait roughly as
 *  long as Claude took to read a large paste (~37ms/KB measured), capped. */
const DRAIN_FALLBACK_PER_KB_MS = 40
const DRAIN_FALLBACK_MAX_MS = 5_000

/** Per-pane delivery chain, so two briefs to the same agent never interleave
 *  (body A, body B, Enter, Enter would submit them glued as one). Keyed by the
 *  session object: a respawned pane starts a fresh chain. */
const submitChains = new WeakMap<object, Promise<unknown>>()

/** Remove bracketed-paste markers from the body: one inside it would end the
 *  paste early and let the remainder be read as keystrokes again. */
export function sanitizePasteBody(body: string): string {
  return body.split(PASTE_START).join('').split(PASTE_END).join('')
}

/** Bytes node-pty has queued but the kernel has not accepted yet, or null when
 *  this pty's write queue cannot be inspected. node-pty 1.x on Unix queues
 *  writes in `_writeStream._writeQueue` and retries on EAGAIN. */
function pendingPtyWriteBytes(pty: unknown): number | null {
  const queue = (pty as { _writeStream?: { _writeQueue?: unknown } } | null)?._writeStream?._writeQueue
  if (!Array.isArray(queue)) return null
  let pending = 0
  for (const task of queue as Array<{ buffer?: { byteLength?: number }; offset?: number }>) {
    pending += (task.buffer?.byteLength ?? 0) - (task.offset ?? 0)
  }
  return pending
}

/** 277: what a Claude hook prints for waiting messages (see hook-toast-script emitContext). */
export interface HookHandover {
  additionalContext?: string
  systemMessage?: string
  decision?: 'block'
  reason?: string
  /** 327: the handover these messages went out in. The route strips it and reports the reply's fate (hookReplySent);
   *  never printed to the hook. */
  handoverId?: string
}

/** 277: after this much silence mid-turn, Workspace looks at the screen for Claude's idle prompt (an Esc interrupt). */
const HOOK_IDLE_LOOK_MS = 8_000
/** 320: a turn's Stop arms its wake poll at once; a pane idle this long after it with no poll has none coming. */
const WAKE_POLL_GRACE_MS = 5_000

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}


/** 335 r3: the work clock only moves forward. */
function noteWork(s: { lastWorkEvidenceAt?: number }, at: number): void {
  if (at > (s.lastWorkEvidenceAt ?? 0)) s.lastWorkEvidenceAt = at
}
/** 335 r3: what the terminal itself sends back through the keystroke funnel, never a human's work: focus in/out, a cursor
 *  position or device-attributes reply, a mode report, an OSC colour reply. A write made only of these is not work. */
const TERMINAL_REPORT = /^(?:\x1b\[[IO]|\x1b\[\d+;\d+R|\x1b\[[?>=]?[\d;]*c|\x1b\[\?[\d;]*\$y|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\))+$/
export const isTerminalReport = (data: string): boolean => data.length > 0 && TERMINAL_REPORT.test(data)
/**
 * 409 r2: the matcher of `lastHumanActedAt` ONLY ("the founder was just typing in that pane"); `isTerminalReport` above
 * and its readers (335, 338) are untouched. Wider than that one: every reply the real xterm sends (measured), so it also
 * knows device status `ESC[0n`, the DEC cursor position `ESC[?r;cR`, an ANSI mode report `ESC[n;m$y` and a DECRQSS
 * setting report (DCS). Bytes cannot say who sent them: a real key or paste IDENTICAL to a reply (Shift/Ctrl/Alt+F3 is
 * `ESC[1;<mod>R`, a pasted `ESC[0n` with bracketed paste off) is read as a reply too, so it does not count as typing
 * here and the pane's next question is shown LOUD. This rule may err only that way (PM ruling, 11 Oct).
 */
const TERMINAL_REPLY = /^(?:\x1b\[[IO]|\x1b\[\??\d+;\d+R|\x1b\[0n|\x1b\[[?>=]?[\d;]*c|\x1b\[\??[\d;]*\$y|\x1bP[01]\$r[^\x1b\x07]*\x1b\\|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\))+$/
const isTerminalReply = (data: string): boolean => data.length > 0 && TERMINAL_REPLY.test(data)

/** 672b r6: the one way an await-then-write path writes (`PtyManager.writeFence`). */
interface WriteFence {
  /** Same session, no other write since the fence (or its own last write), no key since a guarded request. */
  clear(): boolean
  /** Workspace's own bytes, only while clear. */
  write(data: string): boolean
  /** Through the human-input funnel (the human's Enter, by proxy), only while clear. */
  asHuman(data: string): boolean
}

/** 519 (Kip G.'s review): EVERY write to a pane's PTY goes through here, by any path (the human funnel, Workspace's own
 *  typing, a relaunch line), so its input revision counts them all, terminal replies excepted: the terms accept tells
 *  its own keys from anyone else's by that count, which two keys in one millisecond still raise twice. */
/** 672b r10 (review R6, the agent item 3): the human-key exemption's ONE entry, the renderer's keystroke IPC. Not on the
 *  PtyManager surface (a public `humanKeys` could be called or `.bind`-aliased by any module to write any text): a
 *  closure, taken once, by `registerIpcHandlers`' TERMINAL_WRITE handler; a second take throws. */
let humanKeyInputTaken = false
export function takeHumanKeyInput(): (id: string, data: string) => void {
  if (humanKeyInputTaken) throw new Error('the human-key input was already taken: only the renderer\'s TERMINAL_WRITE handler holds it')
  humanKeyInputTaken = true
  return (id, data) => (ptyManager as unknown as { writeKeys(id: string, data: string, pass: WritePass): void }).writeKeys(id, data, WRITE.humanKeys)
}

/** 672b r9: the write authority, issued once, to this module only: per-write capabilities and the two exemptions. A
 *  capability is bound to its session object and that session's PTY instance (a respawn is a new run). */
const WRITE = issueWriteAuthority({ generation: (t) => (t as PTYSession).pty, isReply: isTerminalReply })

function writeToPty(session: PTYSession, data: string, pass: WritePass | undefined): boolean {
  // 672b r8: the runtime fence (pty-write.ts): a write without the live token or a named exemption throws under test and
  // is refused in production. The revision moves only when the bytes went.
  if (!ptyWrite(session, data, pass)) return false
  if (!isTerminalReply(data)) session.inputRevision = (session.inputRevision ?? 0) + 1
  // Verified founder relay: anything but the human's own keys is Workspace writing into the pane.
  if (pass !== WRITE.humanKeys && !isTerminalReply(data)) session.workspaceWriteSeq = (session.workspaceWriteSeq ?? 0) + 1
  return true
}

/** Verified relay r3: the human's own pastes since the composer was last empty, kept to expand Claude's placeholders. */
const RELAY_PASTES = { count: 20, chars: 32_000 } as const
function notePastes(session: PTYSession, data: string): void {
  const rc = session.relayComposer ?? (session.relayComposer = { wsSeq: 0, pastes: [] })
  let i = data.indexOf('\x1b[200~')
  while (i >= 0) {
    const end = data.indexOf('\x1b[201~', i + 6)
    if (end < 0) { rc.over = true; return } // a paste split across writes: not readable here
    rc.pastes.push(data.slice(i + 6, end))
    i = data.indexOf('\x1b[200~', end + 6)
  }
  if (rc.pastes.length > RELAY_PASTES.count || rc.pastes.reduce((n, b) => n + b.length, 0) > RELAY_PASTES.chars) rc.over = true
}
/** Verified relay r3: Claude's composer is known empty of everything Workspace wrote up to `wsSeq`, and of every paste. */
function relayComposerEmpty(session: PTYSession, wsSeq: number): void {
  session.relayComposer = { wsSeq, pastes: [] }
}

/** 532 item 8: why Workspace must never press Enter itself on a Codex brief it typed this way (codex-own-brief.ts). */
function ownBriefBlocked(r: TypeSubmitResult): string | undefined {
  if (r.interruptedByHuman) return 'a human key arrived while Workspace typed it'
  if (r.leftInComposer) return 'it was inserted beside a likely draft at the human\'s click'
  if (r.enterWithheld === 'not-agent') return 'Codex did not hold the terminal when it was typed'
  if (r.reason === 'brief not taken') return 'Codex did not take it on Enter'
  if (r.reason === 'unverifiable') return 'its receipt could not be identified, so Codex may have taken it already'
  return undefined
}

/** A local slash command / empty Enter can produce no task_started at all. */
export const CODEX_HUMAN_START_WINDOW_MS = 30_000
/** 672b r7: the Trust click found the pane's input changed while it read the prompt: nothing was pressed. */
export const TRUST_INPUT_CHANGED = 'the pane\'s input changed while Workspace read the prompt, so nothing was pressed: answer it in the pane'
/** 672b r6: "Send my draft first" found the draft edited while it checked the pane: nothing was sent. */
export const DRAFT_CHANGED = 'your draft changed while Workspace checked the pane, so nothing was sent: click again to send it as it is now'
/** 672b r5: input made only of keys a dialog or menu takes; anything else typed while one is latched is composer text. */
const DIALOG_KEYS = /^(?:\r\n?|\n|\x1b(?!\[200~)|\x1b\[(?:27|13)u|\x1b\[[ABCDZ]|\x1bO[ABCD]|\t|[0-9 yYnNjJkK])+$/

/** 595: why a Claude pane's messages wait while Workspace's own typed brief is still in its composer (it sends it itself). */
export const OWN_LEFTOVER_PENDING = 'Workspace typed the previous message into this composer and sends it itself once the agent is idle and the input still matches; the others follow (nothing for you to do)'
/** 532/568: the one `blocked` reason recorded at typing that the placeholder check (composerShowsBrief) still covers. */
export const OWN_PASTE_UNCHECKED = 'the full pasted text cannot be checked on screen'
/** 595: how often, and for how long, Workspace looks to send its own typed Claude brief itself (then the click remains). */
export const OWN_LEFTOVER_CHECK_MS = 3_000
export const OWN_LEFTOVER_MAX_MS = 30 * 60_000
/** 595: how long Claude's composer must stay empty on screen before a likely draft is dropped (never one half-drawn frame). */
export const COMPOSER_EMPTY_SETTLE_MS = COMPOSER_SETTLE_MS
/** 672b: what a pane with no screen mirror reads: no composer on screen (never evidence). */
const NO_SCREEN: ScreenSnapshot = { lines: [], cursorX: 0, cursorY: 0 }

/** 595: the screen shows Workspace's own typed brief as the composer's whole content: the text itself (whitespace-blind:
 *  the box wraps long lines), or for a long or multi-line paste exactly one fresh `[Pasted text #N +L lines]` with this
 *  body's line count after its cover line (composerShowsBrief). The revision check (ownLeftoverIsOurs) proves nothing else
 *  was typed since; the composer was empty when Workspace typed (claudeOwnBrief is only recorded then). */
function ownLeftoverShown(snap: ScreenSnapshot | null, own: { text: string; blocked?: string; cover?: string }): boolean {
  const shown = screenBlock(snap)
  if (shown.block !== null) return false
  if (own.blocked === OWN_PASTE_UNCHECKED) return composerShowsOnlyPaste(snap, own.text, own.cover ?? '')
  return shown.composer.replace(/\s+/g, '') === own.text.replace(/\s+/g, '')
}

export class PTYManager {
  /** Every agent-originated submit waits here while a human is at the pane
   *  (WS-027). See draft-inbox.ts. */
  private serialInboxPersistence?: Omit<SerialInboxPort, 'enabled'>
  setSerialInboxPersistence(port: Omit<SerialInboxPort, 'enabled'> | undefined): void { this.serialInboxPersistence = port }
  /** 532 item 4: where a parked message with a receipt is kept across a quit (retained-inbox-host.ts). */
  private inboxRetention?: (sessionId: string, item: RetainedInboxItem) => Promise<boolean>
  setInboxRetention(retain: ((sessionId: string, item: RetainedInboxItem) => Promise<boolean>) | undefined): void { this.inboxRetention = retain }
  restoreCodexBrief(id: string, item: SerialInboxItem, meta: Parameters<DraftInbox['submit']>[2]): SerialSubmitHandle | undefined {
    return this.draftInbox.restoreSerial(id, item, meta)
  }
  private readonly draftInbox = new DraftInbox({
    serial: {
      enabled: id => this.sessions.get(id)?.kind === 'codex' && !!this.serialInboxPersistence,
      composerClearedAfter: (id, at) => (this.sessions.get(id)?.codexComposerClearedAt ?? -Infinity) > at,
      // 715: asked on every pump and sweep, so the display proof is read exactly when it matters.
      humanPending: id => { const s = this.sessions.get(id); if (s) this.endCodexHumanPendingOnScreen(Date.now(), s); return s?.codexHumanPendingAt != null },
      submitOwn: (id, claim) => this.submitOwnCodexBrief(id, claim),
      ownSent: (id, claim) => this.serialInboxPersistence?.ownSent?.(id, claim) ?? Promise.resolve(),
      notice: (id, item, reason, close) => this.serialInboxPersistence?.notice?.(id, item, reason, close) ?? Promise.resolve(),
      ready: id => this.serialInboxPersistence?.ready?.(id) ?? Promise.resolve(),
      save: (id, item) => this.serialInboxPersistence!.save(id, item),
      remove: id => this.serialInboxPersistence!.remove(id),
    },
    exists: (id) => this.sessions.has(id),
    quickHold: (id) => this.inboxQuickHold(id),
    founderHold: id => {
      const s = this.sessions.get(id)
      if (s?.kind !== 'codex') return undefined
      const state = this.codexStateOf(s, Date.now())
      return state === 'idle' || state === 'awaiting' ? undefined : state === 'working' ? 'Codex is busy'
        : state === 'blocked' ? 'Codex is waiting for you to answer a prompt in its pane' : 'Waiting for Codex to be ready'
    },
    deliver: (id, text, guard) => this.deliverFromInbox(id, text, guard),
    onUndelivered: (id, itemId, err) => getLogger('pty').warn(`[inbox] message ${itemId || '(rejected)'} for ${id} not delivered: ${err.message}`),
    // 287: Deliver now and the prompt hold's re-check read the screen with every printed byte parsed.
    freshen: async (id) => { await this.sessions.get(id)?.screen?.read() },
    quiet: (id) => this.inboxQuiet(id),
    idleRedeliverMs: () => getIdleRedeliverMsSync(),
    hookRoute: (id) => this.inboxHookRoute(id),
    // 582: Codex has no 277 hand-over, so hook-only is typed there (draft-safe); a shell pane never is (typing runs it).
    typesHookOnly: (id) => this.sessions.get(id)?.kind === 'codex',
    wake: (id) => { this.hookWake.kick(id) },
    forceWake: (id) => this.hookWake.forceWake(id),
    clickMayType: (id) => this.clickMayType(id),
    noHookAlert: (id, alert) => this.noHookAlertListener?.(id, alert) === true,
    sendDraft: (id) => this.sendDraftForHuman(id),
    retain: (id, item) => this.inboxRetention?.(id, item) ?? Promise.resolve(false),
  })
  /** 277: wakes an idle Claude agent through its asyncRewake poll hook instead of typing (hook-wake.ts). */
  private readonly hookWake = new HookWake({
    observedWake: (id, at) => {
      const found = tabStore.findPaneBySessionId(id)
      if (!found) return
      const paneId = found.leaf.id
      const projectId = tabStore.getTabDomainId(found.tabId)
      void import('./resources/wake-usage').then(m => m.recordWake({ paneId, projectId: projectId ?? null, at })).catch(() => {})
    },
    now: () => Date.now(),
    setTimer: (fn, ms) => { const t = setTimeout(fn, ms); (t as { unref?: () => void }).unref?.(); return t },
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    // K1 r2: the poll's session id, when it is the session this pane is bound to: a message bound to one conversation
    // (`conversation`, login-stop-host's moved carry-on) is never handed to another. K1 r3 (review r1 item 4): and only
    // a poll with its own process's proof, current (`hookProved`), speaks for its session: never a PID-less one. Such a
    // message is never in a wake's answer (an answer cannot be taken back if a /clear or resume changes the conversation
    // before Claude reads it): the wake carries WAKE_NUDGE, and the woken turn's own hook takes the message.
    take: (id, info) => {
      const own = info?.sessionId !== undefined && info.sessionId === this.hookWake.session(id) && info.claudePid !== undefined && this.hookProved(id, info) ? info.sessionId : undefined
      const items = this.draftInbox.takeForWake(id, { session: own })
      if (!items.length) {
        if (own === undefined || !this.draftInbox.nudgeForWake(id, { session: own })) return null
        const woken = this.sessions.get(id)
        if (woken) woken.reportFloor = woken.reportWorkFloor = woken.programStatus?.rootSeq ?? 0
        return hookHandover('wake', [{ text: WAKE_NUDGE, source: 'Workspace' }])
      }
      this.wakeNotices.set(id, { text: hookNotice(items), shown: false })
      // 701c: a wake starts a turn with no prompt hook: nothing reported so far, `working` included, is that turn's.
      const woken = this.sessions.get(id)
      if (woken) woken.reportFloor = woken.reportWorkFloor = woken.programStatus?.rootSeq ?? 0
      return hookHandover('wake', items)
    },
    // 437 r11: a wake release is a handover too: a poll that came with a Claude pid is released only on its own arrival's
    // proof, still current (`hookProved`: proof own, the pane's generation unchanged since). A poll with no CLAUDE_PID
    // (an older Claude) keeps the session-bound path: wake-only delivery, the accepted r10 gap.
    mayRelease: (id, info) => info.claudePid === undefined || this.hookProved(id, info),
    // 437 r16: and a HELD poll's proof may be old: with messages waiting, its caller's full live chain is read again
    // (the owner re-read of r8/r13) before the take. Nothing waiting, or no CLAUDE_PID: no read.
    verifyRelease: (id, info) => {
      if (info.claudePid === undefined || !this.draftInbox.hasForWake(id)) return undefined
      const ptyPid = this.sessions.get(id)?.pty.pid
      const owner = this.currentOwner(id, info.claudePid)
      if (!ptyPid || !owner) return Promise.resolve(false)
      const gen = this.hookGenOf(id)
      const live = () => gen === this.hookGenOf(id) && this.sessions.get(id)?.pty.pid === ptyPid
      return this.rereadOwner(id, info.claudePid, ptyPid, owner, live).then(r => r === 'own')
    },
    settle: (id, delivered) => {
      // F4: the human's ✉ line belongs to the turn that got the message: the woken turn's UserPromptSubmit shows it
      // (noteTurnStart); a release Claude handed over mid-turn shows it at that turn's next hook.
      const notice = this.wakeNotices.get(id)
      this.wakeNotices.delete(id)
      if (delivered && notice && !notice.shown) this.noticeDue.set(id, notice.text)
      this.draftInbox.settleWake(id, delivered)
    },
    receipt: (path, token, from) => transcriptHasSince(path, token, from),
    mark: (path) => transcriptSize(path),
    log: (msg) => getLogger('pty').info(msg),
    logPolls: process.env.HW_SOAK_LOG_WAKE_POLLS === '1',
  })
  /** 327: a hook handover is delivered only on its receipt; until then its messages stay the inbox's (hook-receipt.ts). */
  private readonly hookReceipts = new HookReceipts({
    setTimer: (fn, ms) => { const t = setTimeout(fn, ms); (t as { unref?: () => void }).unref?.(); return t },
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    mark: (path) => transcriptSize(path),
    receipt: (path, token, from) => transcriptHasSince(path, token, from),
    settle: (id, handoverId, delivered) => this.draftInbox.settleHook(id, handoverId, delivered),
    log: (msg) => getLogger('pty').info(msg),
  })
  /** 277: the human-readable line for the wake in flight, and whether the woken turn already showed it. */
  private readonly wakeNotices = new Map<string, { text: string; shown: boolean }>()
  /** 277 r2 F4: a wake's line confirmed delivered but not shown yet: the pane's next hook shows it. */
  private readonly noticeDue = new Map<string, string>()
  /** 437 r8: per pane, THE Claude process proven to be the pane's own (one entry: pid → its proof). It is a process
   *  identity, not a pid: the parent chain and start times of the read that proved it, and the lifecycle generation it
   *  was proved in. A privilege of the pane's own Claude holds for a hook only when an identity read for THAT hook
   *  shows the same chain (or, on a tool hook, while the generation has not moved). */
  private readonly hookOwnPids = new Map<string, Map<number, HookOwner>>()
  /** 437 r8: per pane, its Claude lifecycle generation: +1 on the shim's exit mark, a launch, a new owner (rebind) and
   *  a changed identity. A decision that started in an older generation is discarded: no owner kept, no poll kept. */
  private readonly hookGen = new Map<string, number>()
  /** 437 r8: ONE decision per arriving hook. The route's caller object (an inbox poll's info, the /api/toast Stop
   *  route's caller) carries it: hookIsForeign, takeInboxForHook and the poll's registration read it, never decide
   *  again. A later hook brings a new object, so it gets its own. */
  private readonly hookArrivals = new WeakMap<object, HookArrival>()
  /** 320: panes whose "no wake hook listening" episode is logged (cleared by the next poll). */
  private readonly noHookLogged = new Set<string>()
  /** 277: senders of messages handed over at PostToolUse during the current turn, for the Stop reminder. */
  private readonly midTurnHanded = new Map<string, Array<string | { founder: true }>>()
  private shutdownSessions = new Set<string>()
  private sessions = new Map<string, PTYSession>()
  /** 222: told when an AGENT pane's terminal exits on its own (not kill(), not shutdown). */
  private unexpectedExitListener: ((exit: { id: string; kind: string; exitCode: number; lastHumanTypedAt?: number }) => void) | null = null
  setUnexpectedExitListener(listener: ((exit: { id: string; kind: string; exitCode: number; lastHumanTypedAt?: number }) => void) | null): void {
    this.unexpectedExitListener = listener
  }
  /** 509: told ONCE per resume when a resumed Claude's own hook never came within RESUME_HOOK_WAIT_MS and no screen of
   *  Claude's explains it (resume-hook-check.ts checks its account dir's hooks and tells its lead). */
  private resumeNoHookListener: ((e: { id: string; accountProfileId: string | null; resumedForMs: number }) => void) | null = null
  setResumeNoHookListener(listener: ((e: { id: string; accountProfileId: string | null; resumedForMs: number }) => void) | null): void {
    this.resumeNoHookListener = listener
  }
  /** 689: the inbox's "mail waits and no wake hook listens" report (raise) / "over" (null), per PTY session;
   *  wake-hook-notice.ts turns it into ONE Needs-you item. r2: returns true only when the item was really raised. */
  private noHookAlertListener: ((id: string, alert: { waiting: number; since: number } | null) => boolean) | null = null
  setNoHookAlertListener(listener: ((id: string, alert: { waiting: number; since: number } | null) => boolean) | null): void {
    this.noHookAlertListener = listener
  }
  /** 509: RESUME_HOOK_WAIT_MS after a resume (or after the screen in front of it was answered), with no hook and no
   *  dialog up, the pane is reported deaf without waiting for a message to find it. One timer per wait. */
  private watchResumeHook(s: PTYSession): void {
    const at = s.resumeLaunchAt
    if (at === undefined) return
    const t = setTimeout(() => {
      if (this.sessions.get(s.id) !== s || s.resumeLaunchAt !== at) return
      // 325.1 (soak J, 28 Oct): a hook since this wait began means its hooks run; it is not deaf.
      if (s.hookSeenAt !== undefined && s.hookSeenAt >= at) return
      this.resumeRoute(s.id, s)
    }, RESUME_HOOK_WAIT_MS + 1_000)
    ;(t as { unref?: () => void }).unref?.()
  }
  /** 230: told when an agent pane shows a blocking dialog, and when it is gone. */
  private dialogListener: ((e: { id: string; opened?: AgentDialog; closed?: AgentDialog }) => void) | null = null
  setDialogListener(listener: ((e: { id: string; opened?: AgentDialog; closed?: AgentDialog }) => void) | null): void {
    this.dialogListener = listener
    // QA-22: restored panes spawn at once and can draw their dialog BEFORE this listener is wired (afterStartup, ~5 s
    // later). Replay every dialog already up, so the founder's Needs-you (Work, the bell) matches the pane's blocked state.
    if (!listener) return
    for (const s of this.sessions.values()) {
      const open = s.dialog?.current
      if (open) this.noteDialog(s, { opened: open })
    }
  }
  /** 230 (QA-3): the liveness sweep's answer "this pane's agent exited to its shell" (agent-liveness-wiring). */
  //  241 r2: it answers the verdict's observedAt (or `true` when unknown), so newer evidence can outrank it.
  private exitedProbe: ((id: string) => number | boolean | null) | null = null
  setAgentExitedProbe(probe: ((id: string) => number | boolean | null) | null): void {
    this.exitedProbe = probe
  }
  /** 241 r2: has this pane's agent exited, on PRESENT evidence (agent-exit-evidence)? The sweep's cached verdict alone
   *  never decides: an agent restarted in the same PTY keeps it until the next sweep. Any doubt is `false`. */
  async agentExitedNow(id: string): Promise<boolean> {
    const s = this.sessions.get(id)
    if (!s || !isAgentSession(s.kind)) return false
    if (s.launchFailure) {
      // An explicit retry/manual relaunch must outrank a cached failure before
      // API preflight rejects the delivery. Foreground evidence clears it.
      s.agentFgCheckedAt = undefined
      await this.agentOwnsPaneForeground(s)
      if (s.launchFailure) return true
    }
    let verdict: number | boolean | null | undefined
    try { verdict = this.exitedProbe?.(id) } catch { return false }
    return exitedOnEvidence(
      { verdict, lastAgentOutputAt: s.lastAgentOutputAt, agentFgFirstOwnedAt: s.agentFgFirstOwnedAt, agentFgOwned: s.agentFgOwned },
      async () => {
        // A FRESH walk, not the few-second memo: the verdict may be 60 s old.
        const { findAgentDescendantPid } = await import('./claude-discovery')
        return (await findAgentDescendantPid(s.pty.pid, s.kind === 'antigravity' ? 'antigravity' : s.kind === 'codex' ? 'codex' : 'claude')) != null
      },
    )
  }
  /** 237: the pane's agent is gone: forget any dialog it showed (returns it, if one was up). No listener call — the caller retires the items. */
  forgetAgentDialog(id: string): AgentDialog | null {
    return this.sessions.get(id)?.dialog?.reset() ?? null
  }
  /** 230: the blocking dialog this pane's agent shows now, if any. */
  agentDialog(id: string): AgentDialog | null {
    return this.sessions.get(id)?.dialog?.current ?? null
  }
  /** Give a newly opened local Codex time to draw its first screen before replying to its spawner.
   * A queued or closed pane has no screen to wait for. Late draws still reach the regular dialog watch. */
  async waitForCodexStartupScreen(id: string): Promise<'settled' | 'pending'> {
    const until = Date.now() + 20_000
    while (Date.now() < until) {
      const s = this.sessions.get(id)
      if (!s || s.kind !== 'codex' || s.launchFailure || s.dialog?.current || s.codexPromptHookAt) return 'settled'
      if (s.budgetHeld || s.suspendedUntilReveal) return 'pending'
      const screen = s.screen?.readNow() ?? null
      const composer = codexStartupComposerShown(screen)
      // A transient composer frame can precede the actual setup dialog.
      if (composer && Date.now() - s.lastOutputAt >= INPUT_SETTLE_MS
        && Date.now() - (s.agentStartedAt ?? s.spawnedAt) >= INPUT_MIN_BOOT_MS) return 'settled'
      await delay(INPUT_POLL_MS)
    }
    return 'pending'
  }
  /** 519: the panes a dialog of this kind holds now, longest-waiting first. */
  sessionsOnDialog(kind: AgentDialog['kind']): string[] {
    return [...this.sessions.values()].filter((s) => s.dialog?.current?.kind === kind)
      .sort((a, b) => a.dialog!.current!.since - b.dialog!.current!.since).map((s) => s.id)
  }
  /** 519: a Claude pane's screen as its headless mirror shows it once every byte printed so far is parsed; null when
   *  there is no such pane or mirror. */
  async readScreen(id: string): Promise<ScreenSnapshot | null> {
    const s = this.sessions.get(id)
    return s?.kind === 'claude' && s.screen ? s.screen.read() : null
  }
  /** Snapshot and stream share a UTF-16 offset, so in-flight batches replay only their newer suffix. */
  async terminalSnapshot(id: string) {
    const s = this.sessions.get(id)
    if (!s?.screen) return null
    s.coalescer.flush()
    const offset = s.outputOffset ?? 0
    const frame = await s.screen.frame()
    if (this.sessions.get(id) !== s || !frame) return null
    return { ...frame, offset }
  }
  /** 519: how many writes have reached this pane's PTY by any path, terminal replies excluded; undefined when the pane
   *  is gone. */
  inputRevision(id: string): number | undefined {
    const s = this.sessions.get(id)
    return s ? s.inputRevision ?? 0 : undefined
  }
  /** 577: the folder this Claude really started in, when that is not what its caller asked for. A pane's record must follow
   *  it: its conversation is kept under the folder it ran in, and every resume looks there. */
  claudeMovedTo(id: string): string | undefined {
    return this.sessions.get(id)?.startMovedTo
  }
  /** 577: a folder-trust prompt is up in this pane; `answerable`: Trust can work: the screen is identified, for this pane's
   *  provider and folder, and its yes is selected or (Claude's) one Down away. */
  trustPrompt(id: string): { answerable: boolean } | null {
    const s = this.sessions.get(id)
    if (s?.dialog?.current?.kind !== 'trust') return null
    const screen = this.trustScreenOf(s)
    return { answerable: !!screen && (screen.yesSelected || screen.provider === 'claude') }
  }
  private trustScreenOf(s: PTYSession): TrustScreen | null {
    const screen = s.dialog?.trustScreen ?? null
    if (!screen || screen.provider !== s.kind) return null
    if (screen.folder === null) return screen
    let real = s.cwd
    try { real = realpathSync(s.cwd) } catch { /* the path as given */ }
    return screen.folder === visibleText(s.cwd) || screen.folder === visibleText(real) ? screen : null
  }
  /** 577: the human's Trust in Health: the keys they would press, each only once the screen shows it is the right one.
   *  Claude's default is "No, exit", so Enter goes only after the mirror shows the yes selected. */
  async answerFolderTrust(id: string): Promise<{ ok: true } | { ok: false; why: string }> {
    const unidentified = { ok: false as const, why: 'Workspace can’t identify the prompt in this pane. Answer it there.' }
    const gone = { ok: false as const, why: 'No folder-trust prompt is up in this pane any more.' }
    // 672b r7 (review R6 / 715 R3): the fence before the first await. The human answering the prompt in the pane (and
    // typing on) during the reads below means nothing is pressed for them: their keys already went there.
    const s0 = this.sessions.get(id)
    if (!s0) return gone
    const fence = this.writeFence(id, s0)
    await this.signInScreenRead(id)
    const s = this.sessions.get(id)
    if (s !== s0 || s.dialog?.current?.kind !== 'trust') return gone
    let screen = this.trustScreenOf(s)
    if (!screen) return unidentified
    if (!screen.yesSelected) {
      if (screen.provider !== 'claude') return unidentified
      if (!fence.asHuman('\x1b[B')) return { ok: false, why: TRUST_INPUT_CHANGED }
      for (let waited = 0; waited < TRUST_SELECT_WAIT_MS && !screen?.yesSelected; waited += TRUST_SELECT_POLL_MS) {
        await new Promise((resolve) => setTimeout(resolve, TRUST_SELECT_POLL_MS))
        await this.signInScreenRead(id)
        screen = this.trustScreenOf(s)
      }
      if (!screen?.yesSelected) return unidentified
    }
    if (!fence.asHuman('\r')) return { ok: false, why: TRUST_INPUT_CHANGED }
    return { ok: true }
  }

  /** 519: when this pane's own Claude last proved a SessionStart (hook poll). */
  sessionStartAt(id: string): number | undefined {
    return this.sessions.get(id)?.sessionStartAt
  }
  /** 519: the pane's width in columns (its PTY's), undefined when the pane is gone. */
  paneCols(id: string): number | undefined {
    return this.sessions.get(id)?.cols
  }
  /**
   * 373 r6 (PM ruling): a pane that showed a sign-in screen is "sign-in pending", and ONLY THE HUMAN ends that: "I've
   * signed in" on the Needs-you item, or Deliver now on the inbox chip. No screen, no timer, no keystroke, no status
   * command and no transcript evidence does (the automatic release is follow-up lane 382).
   * It outlives the CLI and the PTY: the panes still pending are remembered by their journal key (the pane's id), so
   * a CLI restarted in the pane, or the pane restarted, is held again from its start until the human has acted.
   * In memory only: after an app restart a pane is pending again when its CLI shows a sign-in screen.
   */
  private signInPendingPanes = new Set<string>()
  /** After output: note a sign-in that just became pending under the pane's key. */
  private rememberSignIn(s: PTYSession): void {
    if (s.dialog?.signInPending && s.journalKey) this.signInPendingPanes.add(s.journalKey)
  }
  /** The pane's CLI is being started (again, or in a new PTY for the same pane): a sign-in still pending holds it from
   *  the start. Its launch line was typed before this; only what Workspace would send to the CLI is held. */
  private resumeSignIn(s: PTYSession): void {
    if (!isAgentSession(s.kind)) return
    const watch = this.dialogWatch(s)
    if (!watch.signInPending && s.journalKey && this.signInPendingPanes.has(s.journalKey)) watch.signInPending = true
    this.noteDialog(s, watch.resumeSignIn(Date.now()))
  }
  private releaseSignIn(s: PTYSession, why: string): void {
    if (!s.dialog?.signInPending) return
    getLogger('pty').info(`[dialog] ${s.id} sign-in over: ${why}`)
    if (s.journalKey) this.signInPendingPanes.delete(s.journalKey)
    this.noteDialog(s, s.dialog.releaseSignIn())
    s.signInScreen?.dispose()
    s.signInScreen = undefined
  }
  /** release348 RC: does this Codex pane's caught-up screen mirror show a dialog now? False when it shows none, has no
   *  mirror or has not parsed everything printed: only a positive reading lets a key count as the dialog's answer. */
  private codexDialogOnScreen(s: PTYSession): boolean {
    const screen = s.screen
    if (!screen || screen.behind) return false
    return detectAgentDialog(visibleText(screen.readNow().lines.join('\n'))) != null
  }
  /** release348 run 5 (pane C, tmp/next191/release348/evidence/run5-codex-check): an Enter 0.9 s after Codex drew its
   *  "Open restricted" screen was followed by Codex drawing that screen a SECOND time, then its idle composer. The second
   *  draw sits in the watch's after-key text, so its close test kept matching and the screen stayed latched: every brief
   *  parked "click" and the pane read "blocked" for good. Retire such a start screen on CURRENT-display evidence only: the
   *  caught-up mirror shows no dialog, not one piece of any Codex start screen (codexStartScreenTrace: a partial redraw
   *  of a live modal reads as no dialog to detectAgentDialog, review the agent), AND Codex's idle composer with no working
   *  line, at two readings
   *  CODEX_START_RETIRE_GAP_MS apart. A mirror that is behind, or missing, is unknown: no retirement. A sign-in (also one
   *  pending behind the screen) and a terms screen are never retired here. This types nothing. */
  private retireCodexStartScreenOnDisplay(s: PTYSession, now: number): void {
    const up = s.dialog?.current
    const screen = s.screen
    if (!up || !CODEX_START_SCREENS.has(up.kind) || s.dialog!.signInPending || !screen || screen.behind) { s.codexStartScreenGoneAt = undefined; return }
    const snap = screen.readNow()
    const gone = detectAgentDialog(visibleText(snap.lines.join('\n'))) == null && codexStartScreenTrace(snap.lines) === null
      && codexStartupComposerShown(snap)
      && !snap.lines.some(line => /esc to interrupt|enter to select|waiting for startup/i.test(line))
    if (!gone) { s.codexStartScreenGoneAt = undefined; return }
    if (s.codexStartScreenGoneAt === undefined || s.codexStartScreenGoneAt < up.since) { s.codexStartScreenGoneAt = now; return }
    if (now - s.codexStartScreenGoneAt < CODEX_START_RETIRE_GAP_MS) return
    s.codexStartScreenGoneAt = undefined
    const closed = s.dialog!.reset()
    if (!closed) return
    getLogger('pty').info(`[dialog] ${s.id} "${closed.label}" closed: Codex's display shows its idle composer and no dialog (read twice)`)
    this.noteDialog(s, { closed })
  }
  /** The pane's DialogWatch, reading the display through the pane's screen mirror (373b). */
  private dialogWatch(s: PTYSession): DialogWatch {
    if (s.dialog) return s.dialog
    const watch = (s.dialog = new DialogWatch())
    watch.shown = () => {
      const screen = s.kind === 'claude' || s.kind === 'antigravity' ? s.screen : s.signInScreen
      // r2: `behind` says the mirror has unparsed output: the watch then withholds whatever these rows show.
      return screen ? { text: visibleText(screen.readNow().lines.join('\n')), behind: screen.behind } : null
    }
    return watch
  }
  /** 373b r2: resolves once the pane's screen mirror has parsed everything printed so far (at once when there is none or
   *  it is up to date; after SIGN_IN_MIRROR_WAIT_MS at the latest: a mirror still behind then only withholds). The click
   *  handlers wait for this, so a click is answered about the screen as it is, not refused because output just arrived. */
  async signInScreenRead(id: string): Promise<void> {
    const s = this.sessions.get(id)
    const screen = s ? (s.kind === 'claude' ? s.screen : s.signInScreen) : null
    if (!screen?.behind) return
    await Promise.race([screen.read(), new Promise<void>((resolve) => setTimeout(resolve, SIGN_IN_MIRROR_WAIT_MS))])
  }
  /** 373b: keep what a pane without a Claude screen mirror printed, or feed the mirror it has. Before the dialog feed. */
  private mirrorForSignIn(s: PTYSession, data: string): void {
    if (s.kind === 'claude' || s.signInScreen === null) return
    if (s.signInScreen) { s.signInScreen.feed(data); return }
    const tail = (s.signInTail ??= [])
    tail.push(data)
    s.signInTailChars = (s.signInTailChars ?? 0) + data.length
    while (tail.length > 1 && s.signInTailChars > SIGN_IN_TAIL_CHARS) s.signInTailChars -= tail.shift()!.length
  }
  /** 373b: a sign-in is pending and the pane has no mirror yet: draw one from the kept output. After the dialog feed. */
  private startSignInMirror(s: PTYSession): void {
    // 577: a Codex trust prompt needs the same mirror: Health's Trust reads the screen before it presses anything.
    const wanted = s.dialog?.signInPending || (s.kind === 'codex' && s.dialog?.current?.kind === 'trust')
    if (s.kind === 'claude' || s.signInScreen !== undefined || !wanted) return
    s.signInScreen = new PaneScreen(s.cols, s.rows)
    for (const chunk of s.signInTail ?? []) s.signInScreen.feed(chunk)
    s.signInTail = undefined
    s.signInTailChars = undefined
  }
  /** 373 r4 (ruling 2b): the human clicked Deliver now. That ends a pending sign-in, unless a sign-in screen (or another
   *  dialog) is what the pane shows since his last answer key: there the message would be typed into that screen. */
  private humanReleasesSignIn(id: string): void {
    const s = this.sessions.get(id)
    if (!s?.dialog?.signInPending || s.dialog.signInScreenUp) return
    this.releaseSignIn(s, 'the human clicked Deliver now')
  }
  /** 373 r5 (PM ruling C): the human clicked "I've signed in" on the Needs-you item. A click is positive evidence; it is
   *  still refused while a sign-in screen or another dialog is what the pane shows (a queued message would be typed there). */
  humanSaysSignedIn(id: string): { ok: true } | { ok: false; why: 'not-pending' | 'screen-up' } {
    const s = this.sessions.get(id)
    if (!s?.dialog?.signInPending) return { ok: false, why: 'not-pending' }
    if (s.dialog.signInScreenUp) return { ok: false, why: 'screen-up' }
    this.releaseSignIn(s, 'the human clicked "I\'ve signed in"')
    return { ok: true }
  }
  /** The pane's sign-in is pending (373 r4), for the notice's refusal text and tests. */
  signInPending(id: string): boolean {
    return this.sessions.get(id)?.dialog?.signInPending === true
  }
  private noteDialog(s: PTYSession, e: { opened?: AgentDialog; closed?: AgentDialog }): void {
    if (!e.opened && !e.closed) return
    if (e.closed?.kind === 'trust' && s.kind === 'codex' && !s.dialog?.signInPending) {
      s.signInScreen?.dispose()
      s.signInScreen = undefined
    }
    if (e.opened?.kind === 'codex-update') {
      s.inputReady = undefined
      const wasReady = s.launchReady
      s.launchReady = false
      if (wasReady && s.launchWrittenAt !== undefined) this.watchAgentLaunch(s, s.launchWrittenAt)
    }
    // 445: a Codex dialog (sign-in, update…) replaced its start banner: that screen's own hold (373, 230) applies from
    // here, not the start's (Codex draws "loading" before its sign-in screen and sets no title on it).
    if (e.opened && s.kind === 'codex' && s.codexBoot?.phase === 'starting') s.codexBoot = { ...s.codexBoot, phase: 'up' }
    if (e.opened) getLogger('pty').info(`[dialog] ${s.id} shows "${e.opened.label}": input held until the human answers it`)
    // 509: a resumed Claude sends its SessionStart only once the screen in front of it is answered (the terms screen of a
    // new account dir). Its hook wait starts again from the answer, once per screen, so a long wait on the screen is
    // not read as a pane that has no hook.
    if (e.closed && !e.opened && s.kind === 'claude' && s.resumeLaunchAt !== undefined && !this.hookWake.live(s.id)) {
      s.resumeLaunchAt = Date.now()
      s.resumeNoHookLogged = undefined
      this.watchResumeHook(s)
    }
    try { this.dialogListener?.({ id: s.id, ...e }) } catch (err) { console.warn(`[pty] dialog listener failed for ${s.id}:`, err) }
  }
  /** 715: this PTY's Codex sits on a start screen now (one of CODEX_START_SCREENS is latched): it has begun no
   *  conversation yet (tab-store's sibling deferral). */
  codexOnStartScreen(id: string): boolean {
    return this.codexStartScreenOf(id) !== undefined
  }
  /** 715: the start screen this PTY's Codex sits on now, for the slot list. */
  codexStartScreenOf(id: string): { label: string; since: number } | undefined {
    const s = this.sessions.get(id)
    const up = s?.kind === 'codex' ? s.dialog?.current : undefined
    return up && CODEX_START_SCREENS.has(up.kind) ? { label: up.label, since: up.since } : undefined
  }
  private providerRootWriters = new ProviderRootWriters()
  /** 293: every PTY this process spawned, until its exit has delivered — including ones kill() already dropped
   *  from `sessions`. Quit drains it (shutdownAll); its guard silences callbacks once quit has begun. */
  private exitTracker = new PtyExitTracker()

  /** Bind discovered roots too; a reservation outlives a kill until exit. */
  claimProviderRoot(sessionId: string, intent: ResumeIntent): void {
    if (this.sessions.has(sessionId)) this.providerRootWriters.claim(intent, sessionId)
  }
  /** D30 "monitoring" evidence (agent-monitoring.ts). */
  private monitoring = new AgentMonitoringTracker()
  /** D30 fleet-level readiness sweep instants (see kickStateProbes). */
  private lastYoungSweepAt = -Infinity
  private lastBackoffSweepAt = -Infinity
  /** kern.tty.ptmx_max, read once on first use. undefined = not read yet. */
  private ptyMax: number | null | undefined
  /** Called after a spawn leaves usage at or above the high-water mark. */
  private ptyPressureListener: ((usage: PtyUsage, exhausted: boolean) => void) | null = null
  /** Resolves a dead session id that belongs to an ARCHIVED pane into a live
   *  one by unarchiving it (tab-store installs this). Null when the id is not
   *  an archived pane's. */
  private archivedWaker: ((sessionId: string) => string | null) | null = null
  /** Tier 3's explanation for a refused spawn: what holds the terminals. */
  private ptyHoldingSummary: (() => string) | null = null
  // Session ids a Claude Notification hook flagged as working-but-blocked (e.g.
  // paused at a permission / plan-approval prompt) — set on 'notification',
  // cleared on 'stop'. Authoritative busy signal, immune to output silence.
  private hookBusySessions = new Set<string>()
  // When each of those latches was set (#100). The latch alone can't say how
  // long a pane has been parked, and the resume-evidence fallback needs that:
  // the dialog's own paint must not count as "the human answered".
  private hookBlockedAt = new Map<string, number>()
  /** PTYs spawned by this process, ever. With the live count this says how
   *  many ended — each of which node-pty 1.1.0 leaks one /dev/ptmx fd for
   *  (D29); Workspace Health's terminal budget reads it. */
  private ptysSpawned = 0
  // Session ids whose LAST TURN ENDED ON A QUESTION (#93) — set when a Stop
  // hook's final assistant message is interrogative, cleared the instant input
  // reaches the pane (the question is answered) or a new turn's state lands.
  // Kept apart from hookBusySessions on purpose: `blocked` must keep meaning
  // "paused at a prompt", and nothing here may widen it.
  private hookAwaitingSessions = new Set<string>()
  /** 701b: of those, the Stops that ended on a permission refusal: they outlast a `done` report. */
  private hookStandingAsks = new Set<string>()
  private codexLifecycle = new Map<string, 'working' | 'blocked' | 'awaiting' | 'idle'>()
  private codexCompletedCalls = new Map<string, Set<string>>()

  /** Exact pending native call identities; not inferred from output or pane title. */
  getCodexPendingRequests(id: string): string[] { return [...(this.codexWaitingTools.get(id)?.keys() ?? [])] }

  private codexWaitingTools = new Map<string, Map<string, 'blocked' | 'awaiting'>>()

  setCodexLifecycle(
    id: string,
    state: 'working' | 'blocked' | 'awaiting' | 'idle',
    hook?: { event?: string; toolKey?: string; toolUseId?: string },
  ): boolean {
    const session = this.sessions.get(id)
    if (!session || session.kind !== 'codex') return false
    if (hook?.event) {
      session.briefFailure = undefined
      // Actual lifecycle hooks prove a turn, even when its prompt hook was missed.
      // noteBriefDelivered's synthetic working state has no hook and is not such proof.
      session.codexTurnObserved = true
    }
    // 701b: new work (a prompt, a tool, a typed brief) makes whatever Codex had reported an earlier turn's word.
    if (state === 'working' || hook?.event === 'UserPromptSubmit' || hook?.event === 'PostToolUse') session.reportFloor = session.programStatus?.rootSeq ?? 0
    const waiting = this.codexWaitingTools.get(id) ?? new Map<string, 'blocked' | 'awaiting'>()
    const toolKey = hook?.toolKey ? `tool:${hook.toolKey}` : undefined
    const callKey = hook?.toolUseId ? `call:${hook.toolUseId}` : undefined
    const turnBoundary = hook?.event === 'Interrupt' || hook?.event === 'UserPromptSubmit' || hook?.event === 'Stop' || (!hook && state === 'idle')
    if (hook?.event === 'UserPromptSubmit' || hook?.event === 'PostToolUse' || hook?.event === 'Stop') session.turnSeenAt = Date.now()
    // 445: Codex's own word that it took a prompt: a typed brief counts as taken on this as on its rollout.
    if (state === 'idle' && session.codexPromptHookAt != null) {
      const started = session.codexPromptHookAt, ended = Date.now()
      // release325: behind a typeof guard like the other autoReplies calls; status-visibility-replay runs this method as a slice.
      void ((typeof autoReplies === 'function' ? autoReplies()?.settled() : undefined) ?? Promise.resolve()).then(() => this.draftInbox.completeSerialTurn(id, started, ended)).catch(() => {})
    }
    if (hook?.event === 'UserPromptSubmit') {
      session.codexPromptHookAt = Date.now()
      session.codexHumanPendingAt = undefined
      if (session.replyHumanSubmitAt != null) this.noteHumanReplyTurn(session)
    }
    if (turnBoundary) {
      this.confirmSubmit(session)
      const completed = this.codexCompletedCalls.get(id) ?? new Set<string>()
      for (const key of waiting.keys()) if (key.startsWith('call:')) completed.add(key)
      while (completed.size > 512) completed.delete(completed.values().next().value!)
      this.codexCompletedCalls.set(id, completed)
      waiting.clear()
    } else if ((state === 'blocked' || state === 'awaiting') && hook) {
      // Independent hook processes can deliver completion before permission.
      // A matching completed native call cannot resurrect an old blocker.
      if (callKey && this.codexCompletedCalls.get(id)?.has(callKey)) return true
      // Legacy ID-less identical requests cannot be distinguished from duplicate
      // deliveries. Keep an ambiguity blocker rather than lose a concurrent prompt.
      if (!callKey && toolKey && waiting.has(toolKey)) waiting.set(`ambiguous:${toolKey}`, state)
      waiting.set(callKey ?? toolKey ?? 'prompt', state)
    } else if (hook?.event === 'PostToolUse' || hook?.event === 'PermissionResolved') {
      if (callKey) {
        waiting.delete(callKey)
        const completed = this.codexCompletedCalls.get(id) ?? new Set<string>()
        completed.add(callKey)
        if (completed.size > 512) completed.delete(completed.values().next().value!)
        this.codexCompletedCalls.set(id, completed)
      }
      // A provider call ID for another tool cannot settle an ID-less legacy
      // request merely because their command fingerprints happen to agree.
      if (toolKey && !callKey) waiting.delete(toolKey)
      // A different parallel tool finishing cannot answer a pending prompt.
      if (waiting.size) state = [...waiting.values()].includes('blocked') ? 'blocked' : 'awaiting'
    } else if (waiting.size) {
      // Generic work cannot settle a different obligation; explicit turn boundaries above can.
      state = [...waiting.values()].includes('blocked') ? 'blocked' : 'awaiting'
    }
    // Aggregate after every event, including a second concurrent request.
    // A question must not downgrade a still-unresolved permission.
    if (waiting.size) state = [...waiting.values()].includes('blocked') ? 'blocked' : 'awaiting'
    if (waiting.size) this.codexWaitingTools.set(id, waiting)
    else this.codexWaitingTools.delete(id)
    this.codexLifecycle.set(id, state)
    // 532 item 8: when Codex's own hook last said its turn ended (for a pane whose rollout evidence is not current).
    if (state === 'idle') session.codexIdleHookAt = Date.now()
    this.noteHookSeen(id)
    return true
  }

  create(opts: {
    cwd: string
    shell?: string
    ssh?: string[]
    domainId?: string
    /** Initial command to type into the shell after spawn. Used to start claude/codex
     *  or re-attach to a Claude session via `claude --continue`. */
    autoCommand?: string
    /** Logical kind label, surfaces in the renderer. Defaults inferred from opts. */
    kind?: 'shell' | 'ssh' | 'claude' | 'codex' | 'antigravity'
    /** Stable identifier (typically the leaf paneId) used to key the
     *  on-disk scrollback journal. If omitted, output is not persisted. */
    journalKey?: string
    /** When true, don't run `autoCommand` on the usual 250 ms post-spawn
     *  timer. Instead store it and wait for `triggerDeferredAutoCommand`.
     *  Used by restore: the PTY is created at boot before any TerminalPane
     *  has mounted, so an immediate `claude --resume` reprint would broadcast
     *  to no subscriber and be lost. The renderer triggers it on pane mount. */
    deferAutoCommand?: boolean
    /** 665: false = `autoCommand` is a bare command (no theme setting, no Workspace prompt) and the launch adds them,
     *  even when it is typed at once. Restore passes it: its focused pane starts eagerly with a bare `claude`, and
     *  without the theme setting a never-signed-in Claude asks for a text style again. Default: an immediate command
     *  is taken as already prepared by its caller, a deferred one is not. */
    autoCommandPrepared?: boolean
    /** This pane's own last-known geometry, from its persisted leaf. Spawning
     *  at the RIGHT size means `claude --resume` paints the transcript once, at
     *  the width it will keep. Omitted for a pane that has never been fitted. */
    cols?: number
    rows?: number
    /** BACKGROUND-FLEET shells: spawn `zsh -f` (no rc, ~0ms init) carrying
     *  the CAPTURED login environment instead of a full `zsh -l -i`
     *  (~750ms of rc sourcing apiece — 45 at once was the boot CPU storm).
     *  The agent sees a byte-identical environment; what the pane's shell
     *  loses is aliases/prompt, visible only after the agent exits. Falls
     *  back to the login shell when no capture exists yet (first boot). */
    fastShell?: boolean
    /** Account profile to run this pane's agent on (S4). Omitted = the
     *  implicit default (config dir left unset). An id that no longer exists
     *  refuses the spawn — resuming on a different account is never a
     *  fallback. Applies to claude and plain shell panes, not ssh/codex. */
    accountProfileId?: string
    /** 511: how that account was chosen (explicit, resume, lineage, default, spread), pinned on the leaf. */
    accountPlacement?: AccountPlacement
    /** 308: 'spawn' = an explicit spawn (openClaudePane, a new pane in the UI). At a full live-agent budget it is
     *  foreground demand: it reclaims like a human waiter and queues after them, ahead of background wakes. */
    demand?: 'spawn'
    /** Q2 (358): the level this spawn waits at for a live slot (openClaudePane `priority`), with who and why. */
    priority?: SlotPriority
    /** Q2 (358): the level this pane waits at when no spawn or message asks (permanent and monitor agents: background). */
    slotDefault?: SlotLevel
    /** 642: 'human' = the human opened this agent pane (the UI's TERMINAL_CREATE): never held by the memory admission gate. */
    startedBy?: 'human'
    /** 451: the heavy-slot ticket this pane's `autoCommand` waits on (the spawn was answered 202). The pane and its
     *  shell exist at once; the command is typed by `releaseHeavyHold` when the ticket starts. */
    heavyHold?: string
    /** 577: `cwd` is the folder the human chose instead of the one the pane was opened for. */
    pickedFolder?: boolean
  }): string {
    if (this.exitTracker.shuttingDown) throw new ShuttingDownError()
    // 717: before any relocation or $HOME fallback: no local PTY starts where a worker tree was reclaimed.
    if (!opts.ssh?.length) assertTreeRestored(opts.cwd)
    // 577: Claude never starts where its trust dialog could not be answered for good; every spawn path passes here. The
    // caller still believes in the folder it asked for, so the session says where it went (`claudeMovedTo`).
    let startMovedTo = opts.pickedFolder ? opts.cwd : undefined
    if (opts.kind === 'claude' && !opts.ssh?.length) {
      const start = claudeStartFolder({ cwd: opts.cwd, domainId: opts.domainId, fresh: isFreshClaudeStart(opts.autoCommand) })
      if (start !== opts.cwd) {
        startMovedTo = start
        opts = { ...opts, cwd: start }
      }
    }
    // 435 S3 r3 (Quill Z., F2): the central spawn path: no PTY starts in a worker tree being removed, whoever asks.
    assertWorkDriveConnected(opts.cwd)
    assertTreeFree(opts.cwd)
    const id = randomUUID()
    const resume = simpleResumeIntent(opts.autoCommand)
    // 536: one final guard for API, graph and permanent-agent spawns, before any PTY or resume claim.
    if (opts.kind === 'antigravity' && !FEATURES.antigravity) throw new Error('Antigravity is disabled in this build')
    if (opts.kind === 'claude' && !opts.ssh?.length && !extractResumeSessionId(opts.autoCommand)) {
      const blocked = checkSpawnAdmission(opts.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID)
      if (blocked) throw new Error(blocked.reason)
    }
    if (resume) {
      tabStore.assertProviderRootSpawn?.(resume, opts.journalKey)
      this.providerRootWriters.claim(resume, id)
    }
    let rootSpawned = false
    let spawnedPty: IPty | undefined
    let rootExitHookInstalled = false
    let mintedPaneToken: string | undefined
    try {
    const isAccountKind = !opts.ssh?.length && opts.kind !== 'codex' && opts.kind !== 'antigravity' && opts.kind !== 'ssh'
    const accountProfile = isAccountKind && opts.accountProfileId !== undefined
      ? accountStore().get(opts.accountProfileId)
      : null
    if (isAccountKind && opts.accountProfileId !== undefined) {
      // Same refusal as restore (claudeSpawnTarget): no profile, or its folder
      // is gone — a fresh signed-out session is never the fallback.
      const target = accountStore().claudeSpawnTarget(opts.accountProfileId)
      if (!target.ok) throw new Error(target.error)
      // An AGENT about to start on a Workspace account: make sure no one-time
      // Claude prompt (browser tools, release notes, folder trust…) is waiting
      // to take its brief (D46). Acknowledgements are carried only for a
      // signed-in account; sign-in panes are shells and skip this.
      if (opts.kind === 'claude' && target.profile.configDir && target.profile.origin !== 'imported') {
        try {
          carryClaudeDefaults(target.profile.configDir, claudeMcpJsonPath())
        } catch (err) {
          getLogger('pty').warn(`first-run defaults for ${target.profile.id} not carried: ${err}`)
        }
      }
    }
    // 545, 577: every agent spawn passes here, before its PTY exists, so a pane never opens behind the dialog.
    if (!opts.ssh?.length && opts.kind === 'claude') {
      const configDir = accountProfile?.configDir
      prepareFolderTrust({ kind: 'claude', cwd: opts.cwd, claudeConfigFile: configDir ? join(configDir, '.claude.json') : claudeMcpJsonPath() })
    } else if (!opts.ssh?.length && opts.kind === 'codex') {
      prepareFolderTrust({ kind: 'codex', cwd: opts.cwd, sessionId: id })
    }
    // Also covers direct UI/API creates that do not pass through tab-store's
    // restore path. Do this before opening a PTY; a bad archive must fail closed.
    const transcriptResume = isAccountKind && opts.autoCommand?.match(/^claude\s+(?:--resume|-r)(?:=|\s+)([a-zA-Z0-9_-]+)(?=\s|$)/)
    if (transcriptResume) {
      const projectsDir = accountStore().projectsDirFor(opts.accountProfileId)
      if (projectsDir) restoreSessionInRootSync(projectsDir, transcriptResume[1])
    }
    const account = accountSpawnSettings(accountProfile)
    const isSSH = opts.ssh && opts.ssh.length > 0
    // Default shell: Unix uses $SHELL or /bin/zsh; Windows uses $COMSPEC
    // (typically cmd.exe) or PowerShell. The caller can always override
    // via opts.shell. node-pty handles ConPTY on Windows 10 1809+.
    const defaultShell = process.platform === 'win32'
      ? (process.env.COMSPEC ?? 'powershell.exe')
      : (process.env.SHELL ?? '/bin/zsh')
    const cmd = isSSH ? 'ssh' : (opts.shell ?? defaultShell)
    // Login + interactive (`-l`) for zsh/bash/sh: sources /etc/zprofile +
    // ~/.zprofile, which on macOS Apple Silicon is where Homebrew's
    // `brew shellenv` lives. Without this, `/opt/homebrew/bin` never makes
    // it into PATH for any HW pane — railway, gh, ripgrep, etc. all
    // "not found." iTerm and Terminal.app default to login shells for the
    // same reason. Skipped for Windows (cmd/PowerShell have no login
    // concept) and for callers passing a custom non-shell command.
    // Fast-shell path (background fleet): skip the login init entirely and
    // carry the captured login environment instead. Only when a capture
    // exists and the shell is one whose no-rc flags we know — otherwise the
    // ordinary login spawn below is the fallback.
    let capturedEnv: NodeJS.ProcessEnv | null = null
    if (opts.fastShell && !isSSH && isLoginCapableShell(cmd)) {
      capturedEnv = getCachedLoginEnv()
    }
    let args = isSSH
      ? opts.ssh!
      : capturedEnv
        ? /zsh/.test(cmd)
          ? ['-f']
          : ['--noprofile', '--norc']
        : isLoginCapableShell(cmd)
          ? ['-l']
          : []

    // Fall back to $HOME if the requested cwd doesn't exist. node-pty will
    // happily spawn a shell pointed at a missing directory, but the shell
    // immediately exits with code 1 — that bug used to trigger an infinite
    // auto-spawn loop in the renderer.
    let cwd = opts.cwd
    if (cwd && !existsSync(cwd)) {
      console.warn(`[pty] cwd "${cwd}" does not exist; spawning in ${homedir()} instead`)
      // Surface it — otherwise the user runs commands thinking they're in the
      // project dir when the pane silently relocated to home. (At boot-time
      // restore there's no window yet, so this is a no-op then; it fires for
      // the common runtime case of opening a tab for a moved/renamed repo.)
      // Name the tab this pane belongs to so the toast reads "Project · Tab".
      // The leaf's sessionId === `id`; resolve it back to its tab/domain.
      // Static import (see the `tabStore` import at the top) — this used to be
      // `require('./tab-store')` to dodge the pty-manager ↔ tab-store cycle,
      // but a relative require can't resolve inside the bundled
      // `dist/main/index.js`, so it always threw into the catch and the toast
      // shipped with no project/tab label. The cycle is function-level only.
      let source: { tabId: string; domainId?: string } | undefined
      try {
        const found = tabStore.findPaneBySessionId(id)
        if (found) {
          const domainId = tabStore.getTabDomainId(found.tabId)
          source = { tabId: found.tabId, ...(domainId ? { domainId } : {}) }
        }
      } catch { /* tab-store not ready — fall back to an unlabeled toast */ }
      pushToast({
        severity: 'warn',
        title: 'Pane opened in home directory',
        detail: `"${cwd}" no longer exists — this terminal is in ${homedir()} instead.`,
        ttlMs: 8000,
        source,
      })
      cwd = homedir()
    }

    // Stamp this pane's PTY session id into the child env. It flows
    // PTY → shell → claude → the claude-spawned MCP server, which forwards it
    // as `x-hormesis-source-pane` so agent-driven view opens (openPreview,
    // openIssues, renderComponent) land in the AGENT'S OWN tab — not whatever
    // tab the user happens to be looking at. `id` === the leaf's sessionId, so
    // the API maps it straight back to the pane's tab.
    const childEnv = cleanChildEnv(capturedEnv ?? process.env) as Record<string, string>
    childEnv.HORMESIS_PANE_ID = id
    // 439 s1 r2–r4: the pane's proof of identity for secrets (pane-token.ts), for AGENT panes only (no Windows: its
    // shells take no `VAR=value` prefix, so secrets fail closed there). Nothing of it goes into this env: the shell holds
    // no capability, before, during or after the agent; only the agent CLI's launch line names the file
    // (withPaneTokenFile). One inherited from whatever launched this app never survives into a pane. Retired at the
    // PTY's logical kill/release (kill() below) or its exit, whichever comes first.
    delete childEnv[PANE_TOKEN_FILE_ENV]
    const paneToken = !isSSH && process.platform !== 'win32' && (opts.kind === 'claude' || opts.kind === 'codex') ? mintPaneToken(id) : null
    mintedPaneToken = paneToken?.token
    // The pane route (pane-route.ts): hooks and MCP report to THIS instance.
    // The port is always stamped: it alone keeps a secondary's pane on its own
    // instance (the MCP route fails closed on it). The key file is created
    // lazily, so make sure it exists before a pane points at it; without a
    // userData (unit tests) the pane simply carries no key path.
    // A route inherited from whatever launched this instance (a pane of
    // another instance) must never survive into our panes (verifier F).
    delete childEnv.HORMESIS_WORKSPACE_API
    delete childEnv.HORMESIS_API_KEY_PATH
    childEnv.HORMESIS_API_PORT = String(apiPort())
    try {
      getApiKey()
      childEnv.HORMESIS_API_KEY_PATH = getApiKeyPath()
    } catch {
      /* no userData: the port alone routes the pane */
    }
    // After cleanChildEnv's CLAUDE_* strip: only a non-default profile sets it.
    Object.assign(childEnv, account.env)
    // Set COLORFGBG in the child env so Claude's auto-theme detection works
    // cross-platform (the inline `COLORFGBG="…" claude` prefix is bash-only
    // and breaks on Windows cmd.exe).
    childEnv.COLORFGBG = colorfgbgFor(getColorScheme())
    // First run r5: an agent pane's shell gets the prompt-ready mark and keeps our
    // launch line out of the user's history (shell-integration.ts). Login shells only:
    // a fast shell (-f / --norc) reads no rc, so it is ready at once — and bash then
    // gets ignorespace straight from the env, since no rc can override it.
    let shellIntegrated = false
    if (!isSSH && process.platform !== 'win32' && opts.kind && isAgentSession(opts.kind)) {
      if (capturedEnv) {
        if (/bash$/.test(cmd)) childEnv.HISTCONTROL = 'ignorespace'
      } else {
        try {
          const integration = shellIntegrationFor(cmd, childEnv, join(app.getPath('userData'), 'shell-integration'))
          if (integration) {
            Object.assign(childEnv, integration.env)
            if (integration.args) args = integration.args
            shellIntegrated = true
          }
        } catch (err) {
          getLogger('pty').warn(`[pty] shell integration unavailable, launching on the old timing: ${err}`)
        }
      }
    }

    // Spawn at THIS pane's own size when we know it. `claude --resume` renders
    // the whole transcript at whatever size the PTY has, so spawning small and
    // resizing afterwards makes it reflow and repaint the entire conversation a
    // second time — expensive on the 20MB+ transcripts here.
    //
    // Per-pane geometry, or the classic 80x24. This was briefly `lastKnownSize`
    // — the geometry of whichever pane resized most recently — to avoid a big
    // transcript reflow. With splits that is simply wrong: a narrow pane's size
    // became the spawn size for a full-width one, `claude --resume` painted the
    // whole transcript at that width, and the real fit then reflowed it, which
    // corrupted scrollback alignment. Correct-and-slower beats fast-and-wrong;
    // a pane with persisted geometry gets the fast path legitimately.
    const cols = validGeometry(opts.cols) ? opts.cols : SPAWN_DEFAULT_COLS
    const rows = validGeometry(opts.rows) ? opts.rows : SPAWN_DEFAULT_ROWS
    // PTY BUDGET (D27): refuse a spawn the kernel cannot serve with a clear
    // error, instead of a pane that sits `starting` forever.
    const max = this.getPtyMax()
    const usedBefore = this.ptyUsed()
    if (spawnWouldExceed(usedBefore, max)) {
      this.notePtyPressure(true)
      throw new OutOfTerminalsError(usedBefore, max, this.holdingSummary())
    }
    let pty: IPty
    try {
      pty = spawn(cmd, args, {
        name: 'xterm-256color',
        cols,
        rows,
        cwd,
        env: childEnv,
        ...(process.platform === 'win32' && { useConptyDll: true }),
      })
      spawnedPty = pty
    } catch (err) {
      // `posix_spawnp failed` is also what a missing shell binary says, so only
      // call it exhaustion when the shell exists or usage is already high.
      const shellExists = isSSH || !cmd.startsWith('/') || existsSync(cmd)
      if (isPtyExhaustionError(err) && (shellExists || ptyBudgetLevel(usedBefore, max) !== 'ok')) {
        // The kernel is out even if our count says otherwise (other apps hold
        // ptys too): run the pressure pass now, then refuse clearly.
        this.notePtyPressure(true)
        throw new OutOfTerminalsError(usedBefore, max, this.holdingSummary())
      }
      throw err
    }

    // Assign a session id up-front for FRESH claude panes. `claude
    // --session-id <uuid>` makes claude create its .jsonl at a UUID we
    // chose, so we can persist it on the leaf immediately and `--resume`
    // it on the next restart. This replaces lsof-based detection, which
    // stopped working once claude ≥2.1.x quit holding the .jsonl open
    // (restored split panes were silently falling back to `--continue`
    // and colliding). Resume/continue commands are left untouched.
    const sessionKind = opts.kind ?? (isSSH ? 'ssh' : 'shell')
    let effectiveAutoCommand = ['claude', 'codex'].includes(sessionKind) ? applyAgentApproval(opts.autoCommand, sessionKind, getAgentApprovalSync(sessionKind as 'claude' | 'codex')) : opts.autoCommand
    // A private, per-PTY log gives agy 1.4.12 an unambiguous conversation receipt.
    const antigravityTempDir = sessionKind === 'antigravity' && effectiveAutoCommand ? mkdtempSync(join(tmpdir(), 'hw-agy-')) : undefined
    const antigravityLogPath = antigravityTempDir ? join(antigravityTempDir, 'pane.log') : undefined
    if (antigravityLogPath) effectiveAutoCommand += ` --log-file '${antigravityLogPath.replace(/'/g, "'\\''")}'`
    // 593: at the top of a project the human added, agy starts trusted for this session only; nothing is saved.
    if (antigravityLogPath && !isSSH && process.platform !== 'win32') {
      const trusted = antigravityTrustedFolder(opts.cwd)
      const flag = trusted ? antigravityTrustFlag(trusted) : null
      if (flag) effectiveAutoCommand += flag
    }
    let assignedClaudeSessionId: string | null = null
    if (sessionKind === 'claude' && isFreshClaudeStart(opts.autoCommand)) {
      assignedClaudeSessionId = randomUUID()
      effectiveAutoCommand = injectClaudeSessionId(effectiveAutoCommand!, assignedClaudeSessionId)
    }

    const journalKey = opts.journalKey ?? null
    let outputOffset = 0
    const coalescer = new OutputCoalescer({
      flushMs: OUT_FLUSH_MS,
      flushBytes: OUT_FLUSH_BYTES,
      onFlush: (data) => {
        outputOffset += data.length
        const liveSession = this.sessions.get(id)
        if (liveSession) liveSession.outputOffset = outputOffset
        // Read the journal key off the live session, not the spawn-time const:
        // the create/split path spawns the PTY before its persistent paneId
        // exists, then calls attachJournal() once the tab store has minted it.
        // Reading dynamically lets that late attach start journaling this
        // session (the restore path still sets journalKey up-front at spawn).
        const jk = this.sessions.get(id)?.journalKey
        if (jk) appendScrollback(jk, data)
        countOutputSend() // perf heartbeat's IPC-volume counter
        for (const win of BrowserWindow.getAllWindows()) {
          if (this.outputAudience.contains(win.webContents.id, id)) win.webContents.send(IPC.TERMINAL_OUTPUT, { id, data, offset: outputOffset })
        }
      },
    })

    // Exit-delivery latch, owned by the tracker — see the PTYSession.exited doc
    // for why quit must be able to await this. The tracker holds this PTY's one
    // exit subscription and runs handleExit (below) until quit begins.
    const onCallbackError = (err: unknown) => getLogger('pty').error(`[pty] ${id} callback threw: ${err instanceof Error ? err.stack ?? err.message : String(err)}`)
    const { exited } = this.exitTracker.track(pty, { label: id, onExit: (e) => handleExit(e), onError: onCallbackError })

    const session: PTYSession = {
      pty,
      id,
      shellIntegrated,
      exited,
      // The RESOLVED cwd (falls back to homedir() above when opts.cwd is
      // missing) — not opts.cwd, which would report the dead path in
      // listSessions after a fallback.
      cwd,
      kind: sessionKind,
      domainId: opts.domainId ?? null,
      journalKey,
      coalescer,
      ...(paneToken ? { paneToken: paneToken.token, paneTokenFile: paneToken.file } : {}),
      pendingAutoCommand: effectiveAutoCommand ?? null,
      pendingAutoCommandIsPrepared: opts.autoCommandPrepared ?? !opts.deferAutoCommand,
      checkAccountAtLaunch: sessionKind === 'claude' && !isSSH,
      localCodex: sessionKind === 'codex' && !isSSH,
      ...(opts.demand === 'spawn' && (sessionKind === 'claude' || sessionKind === 'codex') ? { explicitSpawn: true } : {}),
      ...(opts.priority ? { slotAsks: new Map([['spawn', opts.priority]]) } : {}),
      ...(opts.slotDefault ? { slotDefault: opts.slotDefault } : {}),
      ...(opts.startedBy === 'human' ? { humanStarted: true as const } : {}),
      ...(opts.heavyHold && effectiveAutoCommand ? { heavyHeld: opts.heavyHold } : {}),
      accountProfileId: accountProfile?.id ?? null,
      ...(accountProfile ? { accountConfigDir: accountProfile.configDir } : {}),
      ...(accountProfile && opts.accountPlacement ? { accountPlacement: opts.accountPlacement } : {}),
      ...(startMovedTo ? { startMovedTo } : {}),
      accountCommandPrefix: account.commandPrefix,
      assignedClaudeSessionId,
      lastOutputAt: Date.now(),
      lastAgentOutputAt: 0,
      spawnedAt: Date.now(),
      antigravityLogPath,
      antigravityTempDir,
      // Assume visible until the renderer reports otherwise: a pane created by
      // an explicit user action usually IS the one being looked at, and the
      // mount effect corrects restored background panes within a frame.
      visible: true,
      lastVisibleAt: Date.now(),
      cols,
      rows,
      sawAgentPaint: false,
      paintedAt: 0,
      paintCarry: '',
      // -1 marks "never used": second 0 is a legitimate bucket value.
      outBucketBytes: new Array(OUT_BUCKETS).fill(0),
      outBucketSec: new Array(OUT_BUCKETS).fill(-1),
    }
    this.attachComposer(session)

    this.sessions.set(id, session)
    this.ptysSpawned++
    this.notePtyPressure()

    // 293: guarded (a no-op once quit begins, never throws into node-pty) and adopted, so quit disposes it.
    this.exitTracker.adopt(pty, pty.onData(this.exitTracker.guard(`data ${id}`, (data: string) => {
      // Output may be a wake-up/task-notification, not a repaint. Never let an
      // older completed turn mask it, including output in the same millisecond.
      session.codexOutputVersion = (session.codexOutputVersion ?? 0) + 1
      if (session.codexTurnEvidence?.state === 'idle') {
        session.codexTurnInvalidatedAt = Math.max(session.codexTurnInvalidatedAt ?? -Infinity, session.codexTurnEvidence.at)
        session.codexTurnEvidence = undefined
      }
      if (session.claudeTurnEnd) {
        session.claudeTurnInvalidatedAt = Math.max(session.claudeTurnInvalidatedAt ?? -Infinity, session.claudeTurnEnd.at)
        session.claudeTurnEnd = undefined
      }
      session.lastOutputAt = Date.now()
      if (session.residentAbsentAt !== undefined) session.residentObservedPresentAt = undefined
      session.residentAbsentAt = undefined
      session.residentGeneration = (session.residentGeneration ?? 0) + 1
      // Echo attribution: output on the heels of a human keystroke is the
      // keystroke's echo/repaint, not the agent working. Only output clear of
      // that window advances the "agent is doing something" stamp.
      if (session.lastOutputAt - (session.lastHumanInputAt ?? 0) > ECHO_GRACE_MS) {
        session.lastAgentOutputAt = session.lastOutputAt
        noteOutputVolume(session, data.length, session.lastOutputAt)
      }
      // 671 D5: an agent that asks while its pane is still a shell (before a promotion) is never answered, so it never reports
      // for that run. Said once per PTY, so a missed handshake is countable. Never answered here: shell panes get no reply.
      if (FEATURES.programStatus && !isAgentSession(session.kind) && !session.programStatusShellQueryLogged && data.includes('\x1b]7501;?')) {
        session.programStatusShellQueryLogged = true
        getLogger('pty').info(`[7501] ${id}: an OSC 7501 query reached a ${session.kind} pane and went unanswered; whatever asked will not report this run`)
      }
      if (isAgentSession(session.kind)) {
        if (FEATURES.programStatus) {
          // 579: answered here, in the same tick, so the reply beats the DA1 the renderer answers next: Claude reads a DA1 that
          // arrives first as "unsupported" and then never reports.
          for (const reply of (session.programStatus ??= new ProgramStatusTracker()).observe(data, session.lastOutputAt)) {
            try { writeToPty(session, reply, WRITE.terminalReply) } catch { /* PTY may have exited */ }
            // 671 D5: once per run (it returns at once for a tracker it has seen).
            this.noteProgramStatusQuery(session, session.programStatus!)
          }
        }
        // 727: Codex's own title ("[ ! ] Action Required | …"), read here so every build sees it (OSC 7501 is founder-only).
        if (session.kind === 'codex' && (data.includes('\x1b') || session.codexWords?.pending)) session.codexWords = noteCodexWords(data, session.codexWords, (body) => parseProgramStatus(body) !== null)
        this.observeAgentOutput(session, data)
        // QA-10 r2: a key is never proof (Verifier G: an ignored "7" on a 4-option prompt only redraws it). The latch clears
        // when Claude DRAWS the prompt gone: its interrupt/rejection line, with no new prompt after it. A "Yes" is cleared by
        // its PostToolUse hook as before; a new prompt raises its own Notification hook and blocks again.
        if (session.blockedAnswerAt !== undefined && this.hookBusySessions.has(id)) {
          session.blockedAfterKey = ((session.blockedAfterKey ?? '') + visibleText(data)).slice(-4000)
          if (permissionPromptGone(session.blockedAfterKey)) {
            this.hookBusySessions.delete(id)
            this.hookBlockedAt.delete(id)
            session.blockedAnswerAt = undefined
            session.blockedAfterKey = undefined
            getLogger('pty').info(`[blocked] ${id} cleared: its prompt was answered in the terminal and is gone`)
          }
        }
        // Scan with the previous chunk's tail prepended: node-pty hands us
        // decoded strings, but a frame char can still land across a chunk
        // boundary as a replacement char if the split hits mid-codepoint.
        if (hasAgentFramePaint(session.paintCarry + data)) {
          session.sawAgentPaint = true
          session.paintedAt = session.lastOutputAt
          session.paintCarry = ''
          // 373b (review r6, P2): an agent UI took the screen, by the carried detection above (a marker split across
          // chunks counts). Whatever started it (our launch, the human typing `codex` again, a pane recreated for the
          // same pane key), a sign-in still pending holds the pane again. This only ever ADDS a hold.
          this.resumeSignIn(session)
        } else {
          // 373b r2 (review, P2): the tail of everything not yet recognised, not of this chunk alone, so a marker
          // spread over any number of chunks (byte by byte too) is still seen whole.
          session.paintCarry = (session.paintCarry + data).slice(-PAINT_CARRY_CHARS)
        }
      }
      session.coalescer.push(data)
      if (session.shellIntegrated && !session.shellPromptSeen) this.watchForPromptMark(session, data)
      // Any shell integration that reports OSC 133;D (ours, or the user's own) gives the exit status.
      if (isAgentSession(session.kind)) this.watchForExitMark(session, data)
      // After the chunk, so the notice lands below the shell's own "command not found" line.
      if (isAgentSession(session.kind)) this.watchForMissingCli(session, data)
    }, onCallbackError)))

    const handleExit = ({ exitCode }: { exitCode: number }) => {
      this.providerRootWriters.release(id)
      if (paneToken) dropPaneToken(id, paneToken.token)
      this.clearCodexWaiting(session)
      console.log(`[pty] Session ${id} exited (code ${exitCode})`)
      // kill() unregisters the session before its exit arrives, and shutdown marks
      // it: a session still registered here and not shutting down died on its own.
      if (this.sessions.get(id) === session && !this.shutdownSessions.has(id) && isAgentSession(session.kind)) {
        try { this.unexpectedExitListener?.({ id, kind: session.kind, exitCode, lastHumanTypedAt: session.lastHumanTypedAt }) } catch (err) { console.warn(`[pty] exit listener failed for ${id}:`, err) }
      }
      if (!this.shutdownSessions.has(id)) {
        this.forgetHookWake(id)
        void this.draftInbox.dropPane(id, "the pane's terminal exited before delivery; resend it if still needed")
      }
      // Flush any buffered tail so the final output isn't lost on a fast exit. (439 r4: a retired pane token stays masked
      // for the rest of the process, so whatever this flush leaves held in the journal is masked when released.)
      session.coalescer.flush()
      void removeAntigravityTempDir(session.antigravityTempDir)
      session.screen?.dispose()
      session.screen = null
      session.signInScreen?.dispose()
      session.signInScreen = null
      this.sessions.delete(id)
      this.humanPrompts.forgetPty(id)
      this.outputAudience.forgetSession(id)
      this.hookBusySessions.delete(id)
      this.hookBlockedAt.delete(id)
      this.hookAwaitingSessions.delete(id)
      this.hookStandingAsks.delete(id)
      this.codexLifecycle.delete(id)
      this.codexWaitingTools.delete(id)
      this.codexCompletedCalls.delete(id)
      this.monitoring.forget(id)
      // Shutdown kills processes to restart them later. Broadcasting an ordinary
      // exit here makes TerminalGrid delete their persisted panes during quit.
      const windows = this.shutdownSessions.has(id) ? [] : BrowserWindow.getAllWindows()
      this.shutdownSessions.delete(id)
      for (const win of windows) {
        win.webContents.send(IPC.TERMINAL_EXIT, { id, exitCode })
      }
    }
    rootExitHookInstalled = true

    console.log(`[pty] Spawned ${session.kind} session ${id} (pid ${pty.pid}) in ${opts.cwd}`)

    // If an auto-command was requested (e.g. `claude --continue`), type it into
    // the shell shortly after spawn so the prompt has a chance to appear first.
    // When deferAutoCommand is set, skip this — the renderer will trigger via
    // triggerDeferredAutoCommand() once a TerminalPane has subscribed, so the
    // command's output isn't broadcast into the void at boot.
    if (effectiveAutoCommand && !opts.deferAutoCommand) {
      this.triggerDeferredAutoCommand(id)
    }

    rootSpawned = true
    return id
    } finally {
      if (!rootSpawned) {
        // If setup/first write fails after spawn, do not leak the shell or
        // release its root while a partially started provider can still run.
        if (spawnedPty) {
          if (this.sessions.has(id)) this.kill(id)
          else this.exitTracker.hangUp(spawnedPty)
        }
        // Before onExit registration no auto-command has been fired.
        if (!spawnedPty || !rootExitHookInstalled) this.providerRootWriters.release(id)
        // 439 r3: a spawn that failed leaves no live pane token (nor its file).
        if (mintedPaneToken) dropPaneToken(id, mintedPaneToken)
      }
    }
  }

  /** The UUID HW assigned to a fresh claude pane via `claude --session-id`,
   *  or null if this session isn't a freshly-spawned claude. tab-store reads
   *  this when creating the leaf so it can persist claudeSessionId without
   *  the old lsof detection. */
  getAssignedClaudeSessionId(id: string): string | null {
    return this.sessions.get(id)?.assignedClaudeSessionId ?? null
  }

  /** The account profile a live session was spawned on (S4), for tab-store
   *  to pin on the leaf at creation. Null when the spawn named none. */
  getAccountProfileId(id: string): string | null {
    return this.sessions.get(id)?.accountProfileId ?? null
  }

  /** 685: the config folder a live session's Claude was launched in, or undefined when unknown (no profile at spawn). */
  getAccountConfigDir(id: string): string | null | undefined {
    return this.sessions.get(id)?.accountConfigDir
  }

  /** 511: how that account was chosen at spawn, for tab-store to pin with it. */
  getAccountPlacement(id: string): AccountPlacement | null {
    return this.sessions.get(id)?.accountPlacement ?? null
  }

  /** Bind the scrollback journal to a live session created before its
   *  persistent paneId was known. The create/split path spawns the PTY via
   *  create() (no journalKey), then the tab store mints the leaf paneId and
   *  calls this so the pane's output starts persisting immediately — without
   *  it, a freshly-created pane journals nothing until the next app restart
   *  (when restoreLeafSessions respawns with journalKey set up-front), so a
   *  sleep/wake or crash-reload in between would lose its whole scrollback.
   *  Idempotent; won't clobber a key already set at spawn. */
  attachJournal(id: string, journalKey: string): void {
    const session = this.sessions.get(id)
    if (!session || session.journalKey) return
    session.journalKey = journalKey
  }

  /** Flush every session's coalesced output into the journal now. Call before
   *  a sync scrollback flush at quit so the last un-batched bytes aren't lost. */
  flushAllOutput(): void {
    for (const session of this.sessions.values()) session.coalescer.flush()
  }

  /**
   * Track whether a pane is on screen, and retune its output batching to match.
   * The foreground pane keeps the sub-frame OUT_FLUSH_MS window so echo stays
   * snappy; hidden panes drop to OUT_FLUSH_MS_HIDDEN so dozens of background
   * sessions can't flood the renderer's event loop and stall typing.
   *
   * Revealing a pane also flushes immediately, so whatever was batched under
   * the slow window lands at once rather than trickling in.
   */
  private readonly outputAudience = new PtyOutputAudience()

  forgetOutputWindow(windowId: number): void {
    const affected = this.outputAudience.forgetWindow(windowId)
    for (const id of affected) this.setSessionVisible(id, this.outputAudience.visible(id))
  }

  setSessionVisible(id: string, visible: boolean, windowId?: number): void {
    if (windowId !== undefined) visible = this.outputAudience.report(windowId, id, visible)
    const session = this.sessions.get(id)
    if (!session) return
    if (visible && session.suspendedUntilReveal) {
      // Revealing a suspended pane IS the wake gesture — fire its deferred
      // resume so the agent is booting by the time the human focuses it. A
      // reveal is the human asking: it outranks every background wake.
      // Q2 r2 (review 3): unless an AGENT put its tab on screen (workspace.layout.activateTab): that wakes it as
      // background, at its own level, never as the human's request.
      this.wakeSuspended(id, this.shownByAgent(id) ? 'background' : 'human')
    }
    session.visibilityReported = true
    if (session.visible === visible) return
    session.visible = visible
    session.coalescer.setFlushMs(visible ? OUT_FLUSH_MS : OUT_FLUSH_MS_HIDDEN)
    if (visible) {
      session.lastVisibleAt = Date.now()
      session.coalescer.flush()
    }
  }

  /** Type the deferred auto-command (e.g. `claude --resume <id>`) into the
   *  shell. Returns true iff a command was actually fired (i.e. this is a
   *  fresh spawn). Returns false when the session has no pending command,
   *  which means it was fired previously and we're being called by a renderer
   *  remount of a still-live session — TerminalPane uses that signal to
   *  replay the on-disk journal instead. The same 250 ms post-trigger delay
   *  used at non-deferred spawn applies, so the prompt has time to settle. */
  /** Mark a freshly-respawned pane as suspended-to-journal. Set by the
   *  suspension sweep immediately after the replacement PTY spawns, before
   *  any renderer IPC can arrive. */
  markSuspended(id: string): void {
    const s = this.sessions.get(id)
    if (!s) return
    s.suspendedUntilReveal = true
    // The pane will boot and reprint all over again when it wakes, so drop the
    // latch — wakeSuspended re-stamps agentStartedAt and the grace re-arms.
    s.bootSettled = false
    s.promptReadyAt = undefined
    s.hookSeenAt = undefined
  }

  /** 201: a shell PTY whose tty foreground now runs an agent becomes an agent session (state, input gate, budget), and
   *  back to a shell when the agent is gone. The agent is already running: its run starts now (boot grace, readiness).
   *  False when nothing changed (no session, ssh, same kind). */
  setSessionKind(id: string, kind: 'shell' | 'claude' | 'codex' | 'antigravity'): boolean {
    const s = this.sessions.get(id)
    if (!s || s.kind === 'ssh' || s.kind === kind) return false
    s.kind = kind
    if (s.launchWatch) clearTimeout(s.launchWatch)
    s.launchToken = undefined
    s.launchWrittenAt = undefined
    s.launchLine = undefined
    s.launchRetries = undefined
    s.launchFailure = undefined
    s.launchFailedAt = undefined
    s.briefFailure = undefined
    if (isAgentSession(kind)) { this.noteAgentStarted(s); s.bootSettled = false; s.sawAgentPaint = false; s.paintCarry = ''; return true }
    // Demoted: forget every agent-run fact, exactly what an exit forgets.
    this.retireProgramStatus(s)
    s.agentStartedAt = undefined
    s.promptReadyAt = undefined
    s.hookSeenAt = undefined
    s.residentObservedPresentAt = undefined
    s.residentAbsentAt = undefined
    this.hookBusySessions.delete(id)
    this.hookBlockedAt.delete(id)
    this.hookAwaitingSessions.delete(id)
    this.codexLifecycle.delete(id)
    this.codexWaitingTools.delete(id)
    this.codexCompletedCalls.delete(id)
    this.monitoring.forget(id)
    return true
  }

  /** A new run of the agent begins in this PTY: its boot grace and its
   *  readiness proof start over (D30). */
  private noteAgentStarted(s: PTYSession): void {
    this.bumpHookGen(s.id) // 437 r8: a new launch is a new Claude process: a new lifecycle generation
    this.retireProgramStatus(s)
    s.residentGeneration = (s.residentGeneration ?? 0) + 1
    s.residentObservedPresentAt = undefined
    s.residentAbsentAt = undefined
    s.resumedPromptOutput = ''
    s.launchReady = false
    s.launchFailure = undefined
    s.launchFailedAt = undefined
    s.briefFailure = undefined
    s.launchOutput = ''
    s.launchObservedAlive = false
    s.launchPromptAt = undefined
    s.inputReady = undefined
    s.agentFgCheckedAt = undefined
    s.agentFgFirstOwnedAt = undefined
    s.agentEverOwned = false
    s.agentFgLostAt = undefined
    s.codexTurnEvidence = undefined
    s.codexTurnInvalidatedAt = undefined
    s.codexTurnProbeAt = undefined
    s.claudeTurnEnd = undefined
    s.claudeTurnInvalidatedAt = undefined
    s.claudeTurnProbeAt = undefined
    s.claudeToolSeenAt = undefined
    s.lastExitCode = undefined
    s.lastExitAt = undefined
    s.agentStartedAt = Date.now()
    // 445: every Codex launch is read afresh for its start (banner, title, error line).
    s.antigravitySeenPrompt = false
    s.codexBoot = s.kind === 'codex' ? newCodexBoot(s.agentStartedAt) : undefined
    this.clearCodexWaiting(s)
    if (s.kind === 'codex') this.watchCodexWaiting(s)
    this.resumeSignIn(s)
    s.promptReadyAt = undefined
    s.hookSeenAt = undefined
    s.cliMissing = undefined
    s.cliMissingCarry = undefined
    this.monitoring.forget(s.id)
  }

  /**
   * First-run dead end D1: a pane typed `claude` (or `codex`) into a shell that
   * doesn't have it. The shell says so and returns to its prompt, and the pane
   * used to read "starting" forever with nothing telling a new user why. Now
   * the pane prints what happened and where to install the CLI, a toast offers
   * the install page, and the pane's state is the fact — no agent is running.
   * Only the shell's answer to the command counts: the first
   * CLI_MISSING_WINDOW_MS of a run that has not proved itself up.
   */
  private watchForMissingCli(s: PTYSession, data: string): void {
    if (s.cliMissing || s.agentStartedAt === undefined || s.hookSeenAt !== undefined || s.sawAgentPaint) return
    if (s.kind !== 'claude' && s.kind !== 'codex' && s.kind !== 'antigravity') return
    if (Date.now() - s.agentStartedAt > CLI_MISSING_WINDOW_MS) return
    const scan = (s.cliMissingCarry ?? '') + data
    s.cliMissingCarry = scan.slice(-120)
    if (!commandNotFound(scan, s.kind)) return
    const cli = s.kind
    s.cliMissing = cli
    s.cliMissingCarry = undefined
    getLogger('pty').warn(`[pty] ${cli} not found in session ${s.id}; showed the install notice`)
    const notice = cliMissingNotice(cli)
    if (s.screen !== null) this.screenOf(s).feed(notice)
    s.coalescer.push(notice)
    ensureCliInstallAction()
    let source: { tabId: string; domainId?: string } | undefined
    try {
      const found = tabStore.findPaneBySessionId(s.id)
      if (found) {
        const domainId = tabStore.getTabDomainId(found.tabId)
        source = { tabId: found.tabId, ...(domainId ? { domainId } : {}) }
      }
    } catch { /* tab-store not ready: an unlabeled toast */ }
    pushToast({
      severity: 'warn',
      title: `Couldn't start ${AGENT_CLIS[cli].name}. It isn't installed on this computer.`,
      detail: `Workspace runs your own ${AGENT_CLIS[cli].name}. Install it, then start the agent again.`,
      ttlMs: 0,
      actions: [{ label: `Install ${AGENT_CLIS[cli].name}`, action: `agent-cli:install:${cli}`, accent: true }],
      source,
    })
  }

  /** A hook from this pane's agent: it ran, so its prompt exists (D30). */
  private noteHookSeen(id: string): void {
    const s = this.sessions.get(id)
    if (s) s.hookSeenAt = Date.now()
  }

  /** Wake a suspended pane: clear the flag and fire its deferred resume.
   *  Returns true iff a resume was actually fired. 451 r4: `delivery` = the wake carries input (a message or a brief
   *  typed or queued to it), so the memory gate never holds it. */
  wakeSuspended(id: string, origin: 'human' | 'background' = 'background', opts: { delivery?: boolean } = {}): boolean {
    const s = this.sessions.get(id)
    if (!s?.suspendedUntilReveal) return false
    if (opts.delivery) s.memoryExempt = true
    return this.triggerDeferredAutoCommand(id, true, origin)
  }

  /**
   * 451 r4 (PM ruling 2, after release309's soak scenario D): this pane's wake carries something — a message, a lane
   * brief, an answer, a human's click or an agent's explicit unarchive — so the memory gate never holds it; only
   * background wakes with nothing to deliver (restore, reconciliation, an agent activating a tab) may wait at memory
   * red. A wake already held by the memory gate is re-tried at once. The configured live-agent budget still applies.
   */
  exemptFromMemoryGate(id: string): void {
    const s = this.sessions.get(id)
    if (!s || !isAgentSession(s.kind)) return
    s.memoryExempt = true
    if (this.budgetWaiters.has(id) && s.budgetHeld?.memory) this.triggerDeferredAutoCommand(id, true)
  }

  /** 308: the human looked at this pane somewhere other than its terminal (its Home map card selected or opened).
   *  A pane held by the live-agent budget, or suspended until shown, is asked for as a HUMAN waiter (origin=human):
   *  'started' = its agent launched now, 'queued' = it holds a human's reserved place, 'none' = it was not held. */
  humanReveal(id: string): 'started' | 'queued' | 'none' {
    const s = this.sessions.get(id)
    if (!s?.suspendedUntilReveal || !s.pendingAutoCommand) return 'none'
    return this.triggerDeferredAutoCommand(id, true, 'human') ? 'started' : 'queued'
  }

  private residentRefresh: Promise<void> | null = null

  /** A bounded shared process census before reclaim/admission retries. Unknown
   * and never-observed starts keep their reservation. We release a provider
   * slot, not the PTY or its work, only after this launch was seen alive and a
   * later complete snapshot proves it gone and the shell owns the foreground. */
  async refreshAgentResidents(): Promise<void> {
    if (this.residentRefresh) return this.residentRefresh
    const refresh = async () => {
      const { agentResidencyObservation } = await import('./claude-discovery')
      await Promise.all([...this.sessions.values()].filter(s => isAgentSession(s.kind) && !s.suspendedUntilReveal && !s.pendingAutoCommand).map(async s => {
        const generation = s.residentGeneration ?? 0
        let observation: import('./claude-discovery').AgentResidencyObservation
        try { observation = await agentResidencyObservation(s.pty.pid, s.kind === 'antigravity' ? 'antigravity' : s.kind === 'codex' ? 'codex' : 'claude') }
        catch { observation = { state: 'unknown', takenAt: Date.now(), shellForeground: false } }
        if (this.sessions.get(s.id) !== s || (s.residentGeneration ?? 0) !== generation) return
        if (!observation) observation = { state: 'unknown', takenAt: Date.now(), shellForeground: false }
        s.residentAbsentAt = undefined
        if (observation.takenAt <= (s.agentStartedAt ?? s.spawnedAt) || observation.takenAt <= Math.max(s.lastHumanInputAt ?? 0, s.lastOutputAt)) return
        if (observation.state === 'present') s.residentObservedPresentAt = Math.max(s.residentObservedPresentAt ?? 0, observation.takenAt)
        else if (observation.state === 'absent' && observation.shellForeground && (s.residentObservedPresentAt !== undefined ? observation.takenAt > s.residentObservedPresentAt
          // 716: or this run's foreground probe saw it own the tty before this census (a promoted shell has no launch line).
          : (s.agentEverOwned === true && observation.takenAt > (s.agentFgObservedAt ?? Infinity)) || this.launchNeverCameUp(s, observation.takenAt))) {
          s.residentAbsentAt = observation.takenAt
        }
      }))
    }
    const pending = refresh()
    this.residentRefresh = pending
    try { await pending } finally { this.residentRefresh = null }
  }

  /** 571: its launch line ran long ago, nothing was ever seen alive, and the shell has the terminal: the agent died before
   *  a census could see it (the folder is gone: "current directory no longer exists"). Such a pane held a slot for good. */
  private launchNeverCameUp(s: PTYSession, at: number): boolean {
    return s.launchWrittenAt !== undefined && at - s.launchWrittenAt >= LAUNCH_NEVER_UP_MS
  }

  /** 571: the last census proved no agent here, and nothing has happened in the pane since. Read by the numbers shown and
   *  (716) by the slot snapshot; admission (`getSuspensionCounts`) keeps `providerConfirmedAbsent`'s short proof. */
  private agentProvenGone(s: PTYSession): boolean {
    return s.residentAbsentAt !== undefined && s.residentAbsentAt > Math.max(s.lastHumanInputAt ?? 0, s.lastOutputAt, s.agentStartedAt ?? 0)
  }

  private providerConfirmedAbsent(s: PTYSession, now = Date.now()): boolean {
    // A stale absence cannot authorize an unbounded number of later starts.
    return s.residentAbsentAt !== undefined && now - s.residentAbsentAt < 2000
  }

  /** Live vs suspended tallies for the perf heartbeat. 640: `stoppedAgents` are up but stopped at a usage limit or a sign-in
   *  prompt (`capacityStopOf`): they do nothing until moved, signed in or the limit resets, so they hold no live slot. */
  getSuspensionCounts(now: number = Date.now()): { liveAgents: number; suspendedAgents: number; stoppedAgents: number; unbriefedAgents: number } {
    let liveAgents = 0
    let suspendedAgents = 0
    let stoppedAgents = 0
    let unbriefedAgents = 0
    for (const s of this.sessions.values()) {
      if (!isAgentSession(s.kind)) continue
      if (s.suspendedUntilReveal || s.pendingAutoCommand) suspendedAgents++
      else if (this.providerConfirmedAbsent(s, now)) continue
      else if (this.capacityStopped(s, now)) stoppedAgents++
      // C1 (357): up, never briefed: no productive slot (its PTY and memory are still counted by their own gates).
      else if (this.unbriefedReleased(s, now)) unbriefedAgents++
      else liveAgents++
    }
    return { liveAgents, suspendedAgents, stoppedAgents, unbriefedAgents }
  }

  /** C1 (357): nothing in this PTY's whole life says a brief or a person reached it: no resume launch, agent turn or tool,
   *  typed brief, human key or human submit. Each of these, once set, stays set. */
  private neverTouched(s: PTYSession): boolean {
    return !s.launchIsResume && s.resumeLaunchAt === undefined && s.turnSeenAt === undefined && s.claudeToolSeenAt === undefined
      && s.lastBriefTypedAt === undefined && s.lastHumanKeyAt === undefined && s.lastHumanTypedAt === undefined && s.replyHumanSubmitAt === undefined
  }

  /** C1 (357): released by `releaseUnbriefed` and still never briefed, re-read on every count: a brief, a turn, a human
   *  key, a message waiting, a CLI screen, a relaunch, sleep or work count it again at once, before any host pass. */
  private unbriefedReleased(s: PTYSession, now: number): boolean {
    const r = s.unbriefedRelease
    if (!r || s.kind !== 'claude' || s.suspendedUntilReveal || s.pendingAutoCommand || s.launchFailure) return false
    if ((s.agentStartedAt ?? s.spawnedAt) !== r.run || !this.neverTouched(s)) return false
    if (s.dialog?.current || this.inboxPending(s.id) > 0) return false
    return atEmptyPrompt(this.agentStateOf(s, now))
  }

  /** C1 (357): what only the PTY knows about a pane that may never have been briefed (`never-briefed.neverBriefedProof`). */
  neverBriefedFacts(id: string, now: number = Date.now()): NeverBriefedPtyFacts | null {
    const s = this.sessions.get(id)
    if (!s || !isAgentSession(s.kind)) return null
    return {
      kind: s.kind as NeverBriefedPtyFacts['kind'],
      state: this.agentStateOf(s, now),
      suspended: s.suspendedUntilReveal === true || !!s.pendingAutoCommand,
      composerDraft: this.composerDraft(id),
      dialog: s.dialog?.current?.kind,
      run: s.agentStartedAt ?? s.spawnedAt,
      untouched: this.neverTouched(s),
      inboxPending: this.inboxPending(id),
    }
  }

  /**
   * C1 (357): the never-briefed host proved (`neverBriefedProof`) that this run never got its brief: it stops counting
   * against the live-agent budget, and a waiter is retried at once. `run` must still be the pane's run, and its own
   * facts must still hold now. True only when this call released it (false: already released, or no longer provable).
   * Nothing is closed, slept or typed.
   */
  releaseUnbriefed(id: string, run: number, now: number = Date.now()): boolean {
    const s = this.sessions.get(id)
    if (!s || s.kind !== 'claude' || (s.agentStartedAt ?? s.spawnedAt) !== run) return false
    if (this.unbriefedReleased(s, now)) return false
    s.unbriefedRelease = { at: now, run }
    if (!this.unbriefedReleased(s, now)) { s.unbriefedRelease = undefined; return false }
    getLogger('pty').info(`[budget] never briefed session=${id}: up ${Math.round((now - run) / 60_000)} min with no brief, turn, key or conversation; holds no live slot until it gets one`)
    this.scheduleBudgetRetry(0)
    return true
  }

  /** C1 (357 r2, review r1): the release holds only while each liveness sweep freshly reads no transcript for this run.
   *  A sweep that finds one, or cannot read, takes it back: the pane counts again. True when there was a release. */
  revokeUnbriefed(id: string, why: string): boolean {
    const s = this.sessions.get(id)
    if (!s?.unbriefedRelease) return false
    s.unbriefedRelease = undefined
    getLogger('pty').info(`[budget] never-briefed release revoked session=${id}: ${why}; counts as live again`)
    return true
  }

  /** C1 (357): this pane holds no live slot because it was never briefed (see `releaseUnbriefed`): since when, or null. */
  unbriefedSince(id: string, now: number = Date.now()): number | null {
    const s = this.sessions.get(id)
    return s && this.unbriefedReleased(s, now) ? s.unbriefedRelease!.at : null
  }

  /**
   * 640: a pane waiting for a live slot whose only reason to start is gone: a graph node whose run gave up waiting (its
   * brief withdrawn, "no agent slot for 30 min"). It leaves the queue and stays asleep: its launch, pane and conversation
   * id stay, and a reveal or a message wakes it (and queues it again). Before, it started whenever a slot freed, with
   * nothing to do and no conversation (`not-resumable`, so nothing could put it back to sleep), and held that slot for
   * good. False when it is not waiting on the budget or something still waits in its inbox.
   */
  dropQueuedStart(id: string): boolean {
    const s = this.sessions.get(id)
    if (!s || !this.budgetHold(id) || this.inboxPending(id) > 0) return false
    this.budgetQueuedAt.delete(id)
    this.budgetWaiters.delete(id)
    this.humanBudgetWaiters.delete(id)
    s.budgetHeld = undefined
    s.explicitSpawn = undefined
    s.memoryExempt = undefined
    // Q2 r2 (PM ruling b): its asked levels go with the start, so a later, unrelated wake inherits none.
    s.slotAsks = undefined
    s.urgentFloorSpent = undefined
    s.suspendedUntilReveal = true
    getLogger('pty').info(`[budget] queued start dropped session=${id}: nothing left for it to do; asleep until revealed or sent a message`)
    return true
  }

  /** 571: the number to show: live agents minus panes the last census proved empty. Admission keeps the stricter count.
   *  640: a capacity-stopped pane is not shown live either. C1 (357): nor a never-briefed one. */
  liveAgentsShown(now: number = Date.now()): number {
    let shown = 0
    for (const s of this.sessions.values()) {
      if (isAgentSession(s.kind) && !s.suspendedUntilReveal && !s.pendingAutoCommand && !this.agentProvenGone(s) && !this.capacityStopped(s, now) && !this.unbriefedReleased(s, now)) shown++
    }
    return shown
  }

  /**
   * 640 (founder, 14 Nov: "What are 30 agents filled with since they're doing nothing"): an agent that is up but stopped at
   * a usage or model limit, or at a sign-in prompt, does nothing until it is moved, signed in or its limit resets. Measured:
   * 8 of 34 live panes, hours to a day each, every one holding a slot. It holds none now. Evidence, newest run only:
   *  - `limit`: Health's transcript read (`setCapacityStop`, from limit-stop-host) of a stop newer than this run's start;
   *  - `login`: the agent's own OSC 7501 report `blocked` kind `auth` (Claude's "Please run /login"), or Claude's sign-in
   *    screen (the `login` dialog).
   * Its PTY, inbox and conversation stay: waiting messages go when it resumes (a move carries them, `holdInboxForReplacement`).
   * A pane that works again (`working`), or whose agent relaunched (a move, a restart), counts again at once.
   */
  private capacityStopped(s: PTYSession, now: number): { kind: 'usage' | 'model' | 'login'; at: number } | null {
    if (!isAgentSession(s.kind) || s.suspendedUntilReveal || s.pendingAutoCommand || s.launchFailure) return null
    const startedAt = s.agentStartedAt ?? s.spawnedAt
    const fact = s.programStatus?.current()
    const stop = s.dialog?.current?.kind === 'login' ? { kind: 'login' as const, at: s.dialog.current.since }
      : fact?.state === 'blocked' && fact.kind === 'auth' ? { kind: 'login' as const, at: fact.at }
        : s.capacityStop && s.capacityStop.at >= startedAt ? s.capacityStop : null
    if (!stop) return null
    return this.agentStateOf(s, now) === 'working' ? null : stop
  }

  /** 640: why this pane's agent holds no live slot although it is up, or null (see `capacityStopped`). */
  capacityStopOf(id: string, now: number = Date.now()): { kind: 'usage' | 'model' | 'login'; at: number } | null {
    const s = this.sessions.get(id)
    return s ? this.capacityStopped(s, now) : null
  }

  /** 640: Health's read of this pane's transcript: stopped at a usage or model limit at `at`, or not (null). A stop older
   *  than this run's start is the conversation's past (the pane was moved or relaunched since), never this run's. */
  setCapacityStop(id: string, stop: { kind: 'usage' | 'model'; at: number } | null): void {
    const s = this.sessions.get(id)
    if (!s || !isAgentSession(s.kind)) return
    const before = !!this.capacityStopped(s, Date.now())
    s.capacityStop = stop && Number.isFinite(stop.at) && stop.at >= (s.agentStartedAt ?? s.spawnedAt) ? { kind: stop.kind, at: stop.at } : undefined
    // A slot just freed: a waiter need not sit out the slow retry.
    if (!before && this.capacityStopped(s, Date.now())) this.scheduleBudgetRetry(0)
  }

  /**
   * 571: tell `fn` once how this held pane's start ends: 'started' when its agent is ready for input, 'failed' when its
   * launch dies first, 'closed' when the pane goes first. False when the pane is not waiting for a slot.
   */
  watchQueuedStart(id: string, fn: (outcome: QueuedStartOutcome) => void): boolean {
    const s = this.sessions.get(id)
    if (!s || !this.budgetHold(id)) return false
    s.startWatch = fn
    return true
  }

  private endStartWatch(s: PTYSession, outcome: QueuedStartOutcome): void {
    const fn = s.startWatch
    s.startWatch = undefined
    try { fn?.(outcome) } catch (err) { getLogger('pty').warn(`[budget] start watch of ${s.id} failed: ${err}`) }
  }

  /** Everything the suspension sweep's pure picker needs, one in-memory pass.
   *  `resumable` is filled by the caller (it needs the leaf, which lives in
   *  tab-store). */
  getSuspensionSnapshot(now: number = Date.now()): Array<Omit<SuspensionRow, 'resumable'>> {
    // L1 r2: keep the conversation reads behind `restProven` fresh for the sweep too (throttled per pane, async).
    // ALIGN r3 (REVIEW-ALIGN-MERGE-CODEX r2 2): only a clock that reads it asks: v2 deciding, or the founder's shadow.
    if (FEATURES.idleClockV2 || FEATURES.founderTools) this.refreshClaudeTurnEvidence(now)
    const out: Array<Omit<SuspensionRow, 'resumable'>> = []
    for (const s of this.sessions.values()) {
      if (!isAgentSession(s.kind)) continue
      const suspended = s.suspendedUntilReveal === true || !!s.pendingAutoCommand
      // 716: an agent that exited to its shell stays listed and holds no slot until anything happens in that terminal.
      // The base dropped it for the 2 s proof only, so every later reader counted it again (the agent, gone 1568 min).
      const gone = !suspended && (this.agentProvenGone(s) || this.providerConfirmedAbsent(s, now))
      out.push({
        sessionId: s.id,
        kind: s.kind as 'claude' | 'codex' | 'antigravity',
        visible: onScreen(s),
        lastVisibleAt: s.lastVisibleAt,
        // 618: the agent's activity clock, not raw output: Claude's footer repaints at rest every ~30 min (`agentActivityAt`).
        lastOutputAt: this.activityClock(s),
        // L1 H: both idle clocks, whatever `idleClockV2` says, for the sweep's shadow line and Health's idle-not-sleeping.
        idleClocks: this.idleClocks(s),
        lastHumanInputAt: s.lastHumanInputAt ?? 0,
        // 516 A: the human's own keys (409), for the suspension picker's human clock.
        lastHumanActedAt: s.lastHumanActedAt ?? 0,
        // Same definition of busy as the quit guard and the dots — a pane the
        // UI calls idle must never be the reason suspension is skipped. 579: a hung pane keeps its slot until a human has
        // pressed Restart or Dismiss on it in Health, however full the budget is.
        busy: this.heldFromSweep(s, this.agentStateOf(s, now)),
        suspended,
        ...(gone ? { gone: true as const, uncounted: true as const } : this.capacityStopped(s, now) ? { uncounted: true as const }
          // C1 (357): never briefed: no slot, and never offered (it cannot resume anything).
          : this.unbriefedReleased(s, now) ? { unbriefed: true as const, uncounted: true as const } : {}),
      })
    }
    return out
  }

  private budgetWaiters = new Set<string>()
  private budgetQueuedAt = new Map<string, number>()
  private budgetPrioritySource: (id: string) => BudgetPriority = () => 'fifo'
  /** Q2 (358): the level a pane waits at when no spawn or message asks: the one a lead set on the pane
   *  (`agents.priority`, r2), else its open lane's (`lanes.create` / `repoint`), else its kind's default (permanent and
   *  monitor agents: background). Read from `budget-priority-host.ts`. */
  private laneSlotSource: (id: string) => SlotPriority | null = () => null
  /** Q2 r2 (review 3): the pane is on screen because an AGENT activated its tab (workspace.layout.activateTab), not
   *  because the human chose it: that is no human admission. Read from the tab store (`tab-store.ts` shownByAgent). */
  private shownByAgent: (id: string) => boolean = () => false

  setShownByAgent(fn: ((id: string) => boolean) | null): void {
    this.shownByAgent = fn ?? (() => false)
  }
  private refreshBudgetPrioritiesSync: (() => void) | null = null
  private refreshBudgetPriorities: (() => Promise<void>) | null = null

  setBudgetPrioritySource(source: ((id: string) => BudgetPriority) | null, refresh?: () => Promise<void>, refreshSync?: () => void, laneSource?: ((id: string) => SlotPriority | null) | null): void {
    this.budgetPrioritySource = source ?? (() => 'fifo')
    this.laneSlotSource = laneSource ?? (() => null)
    this.refreshBudgetPriorities = refresh ?? null
    this.refreshBudgetPrioritiesSync = refreshSync ?? null
  }

  /** 538's reason word for a waiter (the order itself is `orderedBudgetWaiters`). Q2: a human's click says so however
   *  long it has waited; `aged` = raised at least one level by waiting. */
  private priorityOf(id: string, now = Date.now()): BudgetPriority {
    if (this.humanBudgetWaiters.has(id)) return 'human'
    const queuedAt = this.budgetQueuedAt.get(id)
    if (queuedAt !== undefined && slotAgeSteps(now - queuedAt) > 0) return 'aged'
    return this.budgetPrioritySource(id)
  }

  /**
   * Q2 (358): the level this pane waits at, before ageing. Its BASE: the level a lead set on the pane, else its open
   * lane's, else its kind's default (`laneSlotSource`), else `normal` for an explicit spawn or a wake that carries
   * something (a message, a lane's FAIL or review brief, an answer: `memoryExempt`) and `background` for a wake with
   * nothing to deliver (restore, reconciliation). Then the highest of that and what its spawn and its waiting messages
   * asked (`slotAsks`; on a tie the ask, the newest of equal asks, names who and why). A set base can lower a pane below
   * its lane; no base lowers what a waiting message asked (withdraw the message), and no message lowers its base (PM
   * ruling, r2: an ordinary message never undoes an emergency). r2 (Sonnet P1): a message to a pane ALREADY waiting (a
   * restore or reconciliation wake) carries something too, so it re-ranks it. Before Q2 every wake ranked after every
   * spawn (the tier), so the privacy fix's FAIL wake waited 25 min behind newer spawns (4 Dec).
   */
  slotLevelOf(id: string, session = this.sessions.get(id)): SlotLevelOf {
    const carries = session?.explicitSpawn || session?.memoryExempt || (session?.slotAsks?.size ?? 0) > 0
    let best: SlotLevelOf = this.laneSlotSource(id) ?? (session?.slotDefault ? { level: session.slotDefault } : { level: carries ? 'normal' : 'background' })
    for (const ask of session?.slotAsks?.values() ?? []) if (ask && SLOT_LEVEL_RANK[ask.level] >= SLOT_LEVEL_RANK[best.level]) best = ask
    return best
  }

  /**
   * Q2 r2 (review 4): one ACCEPTED message (its inbox item) asks the pane it wakes to wait at `priority`. Only a pane
   * that has not launched takes it (a running agent waits for nothing). The ask leaves with its message: delivered,
   * withdrawn (by its sender or the human) or found undeliverable, and the pane's level is recomputed then. A pane
   * already waiting is re-tried at once: its place may now admit it. null: the message asked no level (`slotAsks`).
   */
  private bindSlotAsk(id: string, handle: SubmitHandle, priority: SlotPriority | null): void {
    const s = this.sessions.get(id)
    if (!s || !isAgentSession(s.kind) || !s.pendingAutoCommand) return
    const asks = s.slotAsks ?? (s.slotAsks = new Map())
    asks.set(handle.itemId, priority)
    getLogger('pty').info(priority
      ? `[budget] slot priority session=${id} item=${handle.itemId} level=${priority.level}${priority.by ? ` by=${JSON.stringify(priority.by)}` : ''}${priority.why ? ` why=${JSON.stringify(priority.why)}` : ''}`
      : `[budget] message waiting session=${id} item=${handle.itemId}: carries something (no level asked)`)
    if (this.budgetWaiters.has(id)) this.triggerDeferredAutoCommand(id, true)
    const drop = () => {
      const now = this.sessions.get(id)
      if (!now?.slotAsks?.delete(handle.itemId)) return
      getLogger('pty').info(`[budget] slot priority session=${id} item=${handle.itemId} left with its message`)
      if (this.budgetWaiters.has(id)) this.nudgeBudgetWaiters()
    }
    void handle.delivery.then(drop, drop)
  }

  /**
   * One stable order for retry, slot reservation and the displayed position (Q2, 358): the human's clicks first; then
   * the rank (`slotRank`: level, plus one per ten minutes waited, uncapped, so nothing starves); then 538's reviewer and
   * founder-ask tie-break; then oldest first (the Set's insertion order). The 308 tiers still decide reclaim demand and
   * the memory gate, never the order between a spawn and a wake: a wake ranks exactly like a spawn of its level.
   */
  private orderedBudgetWaiters(extra?: string, tier?: BudgetTier): string[] {
    this.refreshBudgetPrioritiesSync?.()
    const ids = [...this.budgetWaiters].filter(id => this.sessions.has(id))
    if (extra && !ids.includes(extra)) ids.push(extra)
    const now = Date.now()
    const tie: Record<BudgetPriority, number> = { aged: 0, human: 0, reviewer: 2, 'founder-ask': 1, fifo: 0 }
    // r2 (review 2): the human's requests keep the order he made them in (`humanBudgetWaiters` is a Set in first-request
    // order), whatever their levels or how long they waited before; an on-screen pane he never asked for comes after.
    const asked = new Map([...this.humanBudgetWaiters].map((w, i) => [w, i]))
    const key = new Map(ids.map(id => {
      const human = (id === extra && tier ? tier : this.tierOf(id)) === 'human' ? 1 : 0
      if (human) return [id, { human, asked: asked.get(id) ?? Number.MAX_SAFE_INTEGER, rank: 0, tie: 0 }]
      const queuedAt = this.budgetQueuedAt.get(id) ?? now
      return [id, { human, asked: 0, rank: slotRank(this.slotLevelOf(id).level, now - queuedAt), tie: tie[this.budgetPrioritySource(id)] }]
    }))
    return ids.sort((a, b) => {
      const ka = key.get(a)!, kb = key.get(b)!
      return kb.human - ka.human || ka.asked - kb.asked || kb.rank - ka.rank || kb.tie - ka.tie
    })
  }
  /** The waiters a HUMAN asked for (revealed, or on screen when triggered).
   *  Each holds a reserved slot: a background wake may not take the last
   *  free slots while a human waits for them. Before this, closing six tabs
   *  freed six slots and queued-input wakes refilled them before the 15 s
   *  retry reached the founder's PM (191). */
  private humanBudgetWaiters = new Set<string>()
  private budgetRetryTimer: ReturnType<typeof setTimeout> | null = null
  private budgetRetryDelay = 0
  private budgetRetryRunning = false
  private budgetReclaim: ((waiting: BudgetDemand) => Promise<void | BudgetReclaimed>) | null = null

  /** The existing archive sweep supplies capacity; admission stays synchronous
   * so simultaneous renderer, API and supervisor wakes cannot share a slot. */
  setAgentBudgetReclaimer(fn: ((waiting: BudgetDemand) => Promise<void | BudgetReclaimed>) | null): void {
    this.budgetReclaim = fn
  }

  /**
   * 308: who is asking for a slot. `human`: a pane the human revealed or has on screen. `spawn`: a pane just created
   * by an explicit spawn (openClaudePane, a new pane in the UI), until its first launch. `background`: every other
   * wake (queued input to an asleep pane, restore, reconciliation). Before 308 an agent-spawned pane was background:
   * the retry pass reclaimed with human:0, so at 60 of 60 it waited for hours.
   */
  private budgetTier(id: string, session: PTYSession, origin: 'human' | 'background' = 'background'): BudgetTier {
    // On screen when it asks = the human is looking at it (a reveal, or a pane spawned into the tab they are in).
    // Only the RENDERER's word counts: a session is born `visible` until told otherwise, and main's own restore and
    // queued-input triggers fire before any renderer has looked. Once a human waiter, always one.
    if (origin === 'human' || (onScreen(session) && !this.shownByAgent(id)) || this.humanBudgetWaiters.has(id)) return 'human'
    return session.explicitSpawn ? 'spawn' : 'background'
  }

  private tierOf(id: string): BudgetTier {
    const s = this.sessions.get(id)
    return s ? this.budgetTier(id, s) : 'background'
  }

  /**
   * 538: the waiters served before `id`: every higher tier, then priority and aging within the tier,
   * with the Set's insertion order breaking ties. Each holds a slot `id` may not take: before this a slot freed by a closing pane went to whichever
   * wake asked first after it, usually a queued-input wake, so a spawn waiting since the morning lost to one that
   * arrived a second ago. Human requests reserve against lower tiers and respect their own tier
   * ordering, so a late human trigger cannot steal another human waiter's slot.
   * 451 r5 (review r4, Hani F.): a wake measured against the CONFIGURED budget (`memoryGated` false) is not held back
   * by a waiter only the memory gate holds: that waiter cannot take the slot while memory is red, so reserving it for
   * it left a free configured slot idle in front of a message. Waiters the configured budget holds still reserve.
   */
  private waitersAhead(id: string, tier: BudgetTier, memoryGated = true): number {
    let n = 0
    for (const w of this.orderedBudgetWaiters(id, tier)) {
      if (w === id) break
      if (this.sessions.get(w)?.accountAdmissionHeld) continue
      if (!memoryGated && this.memoryGated(w)) continue
      n++
    }
    return n
  }

  /** 451: this pane's wake is measured against the memory-lowered budget (a background wake with nothing to deliver,
   *  while memory is red), not the configured one. */
  private memoryGated(id: string, session = this.sessions.get(id), tier = session && this.budgetTier(id, session)): boolean {
    if (!session || tier !== 'background' || session.memoryExempt) return false
    const configured = Math.max(0, Math.floor(getPerformancePrefsSync().liveAgentBudget))
    return effectiveLiveAgentBudget(configured) !== configured
  }

  private waitingIn(tier: BudgetTier): number {
    let n = 0
    for (const w of this.budgetWaiters) if (this.sessions.has(w) && !this.sessions.get(w)?.accountAdmissionHeld && !this.admissionHeld(w) && this.tierOf(w) === tier) n++
    return n
  }

  /** 642: held by the memory admission gate right now: no slot made for it could be used, so it asks for none. */
  private admissionHeld(id: string): boolean {
    const s = this.sessions.get(id)
    return !!s?.budgetHeld?.admission && agentAdmissionHoldNow() !== null
  }

  /**
   * 642 (PM ruling, 14 Nov): why this start waits on the memory admission gate, or null. Agent-requested starts (an
   * explicit spawn by an agent or a service) and background wakes with nothing to deliver wait while the gate holds
   * (critical pressure, or the recovery window after critical or a Jetsam event); plain warn lets them through. A
   * human's start (tier human, or a pane the human opened) never waits here, and neither does a background wake that
   * carries a message, a brief or an answer (`memoryExempt`, 451 r4). An agent's own spawn waits even with its brief.
   */
  private admissionHold(session: PTYSession, tier: BudgetTier): string | null {
    if (!isAgentSession(session.kind) || tier === 'human' || session.humanStarted) return null
    if (tier === 'background' && session.memoryExempt) return null
    return agentAdmissionHoldNow()
  }

  /** 548: background wakes a free configured slot would admit. */
  /**
   * Q2 r2 (the founder, 4 Dec: "if they're outta agents for an emergency issue"): a waiter whose own level is urgent
   * (asked, not reached by ageing) is foreground reclaim demand, exactly like a spawn: the sweep runs for it at once and
   * every 5 s, and counts it among the slots to free (`spawn` demand). With no tier: every urgent waiter that is not the
   * human's (spawns AND wakes, each once: review R2 item 1, an urgent spawn had no urgent allowance), the `urgent` the
   * sweep may sleep an agent under the 5 min floor for. With `background`: the wakes only, the ones `spawn` does not
   * count already.
   */
  private urgentWaiting(tier?: Exclude<BudgetTier, 'human'>): number {
    let n = 0
    for (const w of this.budgetWaiters) {
      const s = this.sessions.get(w)
      if (!s || s.accountAdmissionHeld || this.admissionHeld(w)) continue
      const t = this.tierOf(w)
      if (t !== 'human' && (!tier || t === tier) && this.slotLevelOf(w).level === 'urgent') n++
    }
    return n
  }

  /** Q2b (358): the urgent waiters still owed their sleep below the floor that could take a slot now (not the human's,
   *  not held by the memory gate or an account), in start order: the reclaim's `urgent`. */
  private urgentOwed(): string[] {
    return this.orderedBudgetWaiters().filter((w) => {
      const s = this.sessions.get(w)
      return !!s && !s.accountAdmissionHeld && !this.admissionHeld(w) && !s.urgentFloorSpent && this.tierOf(w) !== 'human' && this.slotLevelOf(w, s).level === 'urgent'
    })
  }

  /** Q2b (358, review R3): `n` agents were slept below the floor for urgent waiters: the first `n` of the ones that reclaim
   *  counted (`owed`, start order) have had theirs. Over budget, the next slot is the floor's to free, so the overflow
   *  never raises it. r5 (review R4): only those: a memory-held urgent spawn ahead of them asked for nothing, so it is
   *  never charged, and the waiter that asked cannot ask again on the retry. */
  private spendUrgentFloor(owed: readonly string[], n: number): void {
    for (const w of owed) {
      if (n <= 0) return
      const s = this.sessions.get(w)
      if (!s || s.urgentFloorSpent) continue
      s.urgentFloorSpent = true
      getLogger('pty').info(`[budget] urgent waiter session=${w}: an agent was slept below the floor for it; further slots come at the floor`)
      n--
    }
  }

  private waitingOnBudget(): number {
    let n = 0
    for (const w of this.budgetWaiters) if (this.sessions.has(w) && !this.sessions.get(w)?.accountAdmissionHeld && !this.admissionHeld(w) && this.tierOf(w) === 'background' && !this.memoryGated(w)) n++
    return n
  }

  /** 548: everything waiting for a slot, for Health. */
  budgetQueueLength(): number {
    let n = 0
    for (const w of this.budgetWaiters) if (this.sessions.has(w) && !this.sessions.get(w)?.accountAdmissionHeld) n++
    return n
  }

  /** 308: the pane is held by the live-agent budget: why (live of budget), whose demand, and its place in the queue
   *  (1 = next). Null when it is not waiting on the budget. openClaudePane and queueInput say this, never "starting". */
  budgetHold(id: string): BudgetHold | null {
    const s = this.sessions.get(id)
    if (!s || !s.launchDeferred || !s.pendingAutoCommand || !this.budgetWaiters.has(id)) return null
    const tier = this.tierOf(id)
    const budget = Math.max(0, Math.floor(getPerformancePrefsSync().liveAgentBudget))
    const position = this.waitersAhead(id, tier, this.memoryGated(id, s, tier)) + 1
    // Q2: the level it ranks at now, and who set its own level and why (the same reads the order above used).
    const now = Date.now()
    const waitedMs = Math.max(0, now - (this.budgetQueuedAt.get(id) ?? now))
    const own = this.slotLevelOf(id, s)
    const raised = slotAgeSteps(waitedMs)
    return { live: s.budgetHeld?.live ?? this.getSuspensionCounts().liveAgents, budget: s.budgetHeld?.budget ?? budget, tier, position, priority: this.priorityOf(id, now),
      level: levelOfRank(slotRank(own.level, waitedMs)), raised, waitedMs, ...(own.by ? { by: own.by } : {}), ...(own.why ? { why: own.why } : {}),
      ...(s.budgetHeld?.memory ? { memory: true as const } : {}), ...(s.budgetHeld?.admission ? { admission: s.budgetHeld.admission } : {}) }
  }

  /** 451: the heavy-slot ticket this pane's command waits on, or null. */
  heavyHold(id: string): string | null {
    return this.sessions.get(id)?.heavyHeld ?? null
  }

  /**
   * 451: the pane's heavy-slot ticket started: type the command it was created with. False when the pane is gone or
   * was not held (the broker then hands the slot back). An agent kind still passes the live-agent budget as a wake.
   */
  releaseHeavyHold(id: string): boolean {
    const session = this.sessions.get(id)
    if (!session?.heavyHeld) return false
    session.heavyHeld = undefined
    if (!session.pendingAutoCommand) return false
    this.triggerDeferredAutoCommand(id, true)
    return true
  }

  /** Something changed the arithmetic (a pane closed, the budget moved): let
   *  the waiters try now rather than on the next slow retry. */
  nudgeBudgetWaiters(): void {
    this.scheduleBudgetRetry(0)
  }

  private humanWaitersExcept(id: string): number {
    let n = 0
    for (const w of this.humanBudgetWaiters) if (w !== id && this.sessions.has(w) && !this.sessions.get(w)?.accountAdmissionHeld) n++
    return n
  }

  /** A sooner retry replaces a later pending one; a running retry reschedules itself. */
  private scheduleBudgetRetry(delay = 1000): void {
    if (this.budgetRetryRunning || !this.budgetWaiters.size) return
    if (this.budgetRetryTimer) {
      if (this.budgetRetryDelay <= delay) return
      clearTimeout(this.budgetRetryTimer)
    }
    this.budgetRetryDelay = delay
    this.budgetRetryTimer = setTimeout(async () => {
      this.budgetRetryTimer = null
      this.budgetRetryRunning = true
      let foreground = 0
      try {
        await this.refreshBudgetPriorities?.()
        await this.refreshAgentResidents()
        const humans = this.humanWaitersExcept('')
        // Q2b: only the urgent waiters still owed their sleep below the floor; every urgent waiter stays foreground demand.
        // r5 (review R4): the very waiters counted here are the ones charged after (never one held by memory or account).
        const owed = this.urgentOwed()
        const urgent = owed.length
        const spawns = this.waitingIn('spawn') + this.urgentWaiting('background')
        foreground = humans + spawns
        // 308: an explicit spawn reclaims as foreground demand, like a human (the tab-store reclaimer).
        const reclaimed = await this.budgetReclaim?.({ human: humans, spawn: spawns, background: this.waitingOnBudget(), ...(urgent ? { urgent } : {}) })
        if (reclaimed?.underFloor) this.spendUrgentFloor(owed, reclaimed.underFloor)
        // Archive policy can involve disk reads; renew absence after it so an
        // expired proof never makes a waiter depend on a lucky fast sweep.
        await this.refreshAgentResidents()
        // The same tier/priority/aging order used by synchronous admission and queue position.
        const ids = this.orderedBudgetWaiters()
        for (const id of ids) this.triggerDeferredAutoCommand(id, true)
      } catch (err) {
        getLogger('pty').warn(`[budget] reclamation failed: ${err}`)
      } finally {
        this.budgetRetryRunning = false
        // Foreground demand that arrived while this pass reclaimed for fewer gets a pass of its own at once; a human
        // still waiting is retried every second (the sweep's no-progress hold keeps that cheap), a spawn every 5 s
        // (it may wait as long as nothing is reclaimable); otherwise the slow retry.
        const humans = this.humanWaitersExcept('')
        const waiting = humans + this.waitingIn('spawn') + this.urgentWaiting('background')
        this.scheduleBudgetRetry(waiting > foreground ? 0 : humans ? 1000 : waiting ? 5000 : 15_000)
      }
    }, delay)
    this.budgetRetryTimer.unref?.()
  }

  /** 328 (536 × 538): a queued shell keeps its account, but fresh work must still be admissible at launch. */
  private holdWalledLaunch(session: PTYSession, command: string | undefined | null): boolean {
    const blocked = command && session.checkAccountAtLaunch && !extractResumeSessionId(command)
      ? checkSpawnAdmission(session.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID) : null
    if (!blocked) { session.accountAdmissionHeld = undefined; return false }
    if (session.accountAdmissionHeld !== blocked.reason) this.printNotice(session.id, `Waiting to start: ${blocked.reason}`)
    session.accountAdmissionHeld = blocked.reason
    if (session.launchPending) clearTimeout(session.launchPending.timer)
    session.launchPending = undefined
    session.launchAdmissionCommand = undefined
    session.launchLine = undefined
    session.agentStartedAt = undefined
    session.pendingAutoCommand = command!
    session.launchDeferred = true
    session.suspendedUntilReveal = true
    session.budgetHeld = undefined
    if (!this.budgetWaiters.has(session.id)) this.budgetQueuedAt.set(session.id, Date.now())
    this.budgetWaiters.add(session.id)
    this.scheduleBudgetRetry(15_000)
    return true
  }

  triggerDeferredAutoCommand(id: string, wake = false, origin: 'human' | 'background' = 'background'): boolean {
    const session = this.sessions.get(id)
    if (!session || !session.pendingAutoCommand) {
      this.budgetQueuedAt.delete(id)
      this.budgetWaiters.delete(id)
      return false
    }
    // A suspended pane's deferred resume fires on REVEAL or queued input, not
    // on the renderer's mount trigger — otherwise every pane the sweep just
    // suspended would revive the moment its (always-mounted) TerminalPane
    // re-subscribed, and the budget would hold for one render.
    if (session.suspendedUntilReveal && !wake) return false
    // 451: a command waiting on a heavy-slot ticket starts only through releaseHeavyHold.
    if (session.heavyHeld) return false
    if (this.holdWalledLaunch(session, session.pendingAutoCommand)) return false
    const configured = Math.max(0, Math.floor(getPerformancePrefsSync().liveAgentBudget))
    const tier = this.budgetTier(id, session, origin)
    const human = tier === 'human'
    if (human) this.humanBudgetWaiters.add(id)
    // 642: the memory admission gate holds agent-requested starts first: nothing is typed, the pane waits as a budget
    // waiter (reads "Queued · memory red"; openClaudePane and agents.list carry the reason), and the governor nudges
    // the waiters when the gate opens. Running agents are untouched.
    const admission = this.admissionHold(session, tier)
    if (admission) {
      const live = this.getSuspensionCounts().liveAgents
      if (session.budgetHeld?.admission !== admission && !this.budgetWaiters.has(id)) {
        getLogger('pty').info(`[budget] start held session=${id} origin=${tier} by memory admission: ${admission}`)
      }
      session.launchDeferred = true
      session.suspendedUntilReveal = true
      session.budgetHeld = { live, budget: configured, memory: true, admission }
      if (!this.budgetWaiters.has(id)) this.budgetQueuedAt.set(id, Date.now())
      this.budgetWaiters.add(id)
      this.scheduleBudgetRetry(15_000)
      return false
    }
    // 451 E: at memory red a BACKGROUND wake with nothing to deliver is measured against the memory-lowered budget (it
    // waits while idle agents sleep). r4: a wake that carries a message, a brief or an explicit ask (`memoryExempt`),
    // a human's reveal and an explicit spawn are measured against the configured one, as before 451.
    const budget = tier === 'background' && !session.memoryExempt ? effectiveLiveAgentBudget(configured) : configured
    const memoryHeld = budget !== configured
    // 308: every waiter served before this one holds a slot it may not take (human, then spawn, then background, each
    // FIFO within priority); a wake on the configured budget is not held by a waiter only memory holds.
    const reserved = this.waitersAhead(id, tier, memoryHeld)
    const live = this.getSuspensionCounts().liveAgents
    if (isAgentSession(session.kind) && budget > 0 && live >= budget - reserved) {
      if (!this.budgetWaiters.has(id) || (human && !this.humanBudgetWaiters.has(id))) {
        session.launchDeferred = true
        getLogger('pty').info(`[budget] wake deferred session=${id} origin=${tier} live=${live} budget=${budget} reserved=${reserved}`)
      }
      session.suspendedUntilReveal = true
      session.budgetHeld = memoryHeld ? { live, budget, memory: true } : { live, budget }
      if (!this.budgetWaiters.has(id)) this.budgetQueuedAt.set(id, Date.now())
      this.budgetWaiters.add(id)
      if (human) this.humanBudgetWaiters.add(id)
      // Foreground demand (Q2 r2: an urgent waiter too) does not wait out a timer: reclaim for it now.
      this.scheduleBudgetRetry(tier === 'background' && this.slotLevelOf(id, session).level !== 'urgent' ? 1000 : 0)
      return false
    }
    this.budgetQueuedAt.delete(id)
    this.budgetWaiters.delete(id)
    this.humanBudgetWaiters.delete(id)
    session.budgetHeld = undefined
    session.explicitSpawn = undefined
    session.memoryExempt = undefined
    session.slotAsks = undefined
    session.urgentFloorSpent = undefined
    session.suspendedUntilReveal = false
    let command = session.pendingAutoCommand
    session.launchAdmissionCommand = command
    session.pendingAutoCommand = null
    session.launchDeferred = false
    // Re-resolve theme at trigger time: at restore-spawn the renderer hadn't
    // reported yet and getColorScheme() returned the boot default. By trigger
    // time it's accurate. We do TWO things for Claude:
    //   1. On Unix, PREFIX `COLORFGBG=…` so Claude's auto-theme detection
    //      sees the current background (survives `--resume`). On Windows the
    //      env var is already set in childEnv at spawn time (inline prefix
    //      syntax doesn't exist on cmd.exe).
    //   2. APPEND `--settings '{"theme":…}'` — works on fresh `claude`,
    //      ignored on `--resume`, harmless either way.
    // Each part exactly once, whatever the caller already baked in (first run:
    // the env prefix and --settings used to appear twice).
    if (session.kind === 'claude' && !session.pendingAutoCommandIsPrepared) {
      const scheme = getColorScheme()
      command = prepareClaudeLaunch(command, { prefix: claudeEnvPrefix(scheme), theme: claudeThemeFlag(scheme), prompt: claudeSpawnPromptFlag() })
    }
    // A restored (or woken) pane's agent starts HERE, long after spawn: the
    // boot-reprint grace runs from the resume, so the transcript reprint it
    // provokes is never mistaken for the agent working.
    const resumeLaunch = isResumeLaunch(command)
    // 330: a resumed Claude takes its messages through its SessionStart(resume) poll, never typed (inboxHookRoute).
    session.resumeLaunchAt = session.kind === 'claude' && resumeLaunch ? Date.now() : undefined
    session.resumeNoHookLogged = undefined
    this.watchResumeHook(session)
    if (session.kind === 'codex') command = applyCodexStartupConfig(command)
    command = withPaneTokenFile(session, command)
    command = withAccountPrefix(session, command)
    // A FRESH start clears the screen before the agent runs, so the internal
    // launch line the shell echoed is never what a user reads first. A resume
    // keeps the screen: it holds the pane's earlier output.
    if (isAgentSession(session.kind) && !resumeLaunch) command = withCleanStart(command)
    this.typeLaunch(session, command)
    this.draftInbox.rearm(id)
    return true
  }

  /**
   * Type an agent's launch line (first run r5). With the shell shim, only once the
   * shell has marked its first prompt — typed earlier, a slow rc (nvm, conda,
   * oh-my-zsh) left the raw line on screen until it finished — with a fallback
   * after PROMPT_WAIT_MAX_MS. Without the shim, the old short beat. The leading
   * space keeps it out of history (bash ignorespace; the zsh shim's hook). A
   * launch that waited for the prompt restarts the agent's start clock when it is
   * finally typed, so the boot grace and the missing-CLI window run from then.
   */
  /** What is typed to start the agent. 577 r2: a Codex's folders are looked at here, on every start and as late as we can:
   *  a relaunch repeats a line built before a `.codex/` appeared. */
  private launchBytes(s: PTYSession): string {
    if (s.localCodex && s.launchLine) {
      const folders = codexRestrictedFolders(s.cwd)
      if (folders === null) {
        getLogger('pty').warn(`[launch] ${s.id}: Codex not started in ${s.cwd}: its folders couldn't be checked for .codex/`)
        return '' // the start watch reports it as a start that never came
      }
      const line = applyCodexRestrictedFolders(s.launchLine, folders, process.platform)
      if (line === null) {
        getLogger('pty').warn(`[launch] ${s.id}: Codex not started in ${s.cwd}: a folder holding .codex/ has a name that can't be typed safely`)
        return '' // the start watch reports it as a start that never came
      }
      s.launchLine = line
      // 727: in a linked worktree, the roots a commit needs and one scratch folder, read again at each start (a relaunch
      // after a branch switch, a resume after a restart). Only the branch Workspace recorded for this pane may get its ref
      // (r2: never what the tree's HEAD says later). No roots: the line is today's and Codex asks.
      let trusted: string | null = null
      try { trusted = trustedCodexBranch(tabStore.findPaneBySessionId?.(s.id)?.leaf, s.cwd) } catch { trusted = null }
      const roots = codexWorktreeRoots(s.cwd, { create: true, trustedBranch: trusted })
      const flags = roots.ok ? codexAddDirFlags(roots.value.roots, process.platform) : null
      if (!roots.ok && !/not a linked worktree|ENOENT/.test(roots.reason)) getLogger('pty').info(`[launch] ${s.id}: no extra Codex roots for ${s.cwd}: ${roots.reason}`)
      s.launchLine = applyCodexAddDirs(s.launchLine, flags, s.codexAddDirs)
      s.codexAddDirs = flags && s.launchLine.includes(flags) ? flags : null
      if (s.codexAddDirs && roots.ok) getLogger('pty').info(`[launch] ${s.id}: Codex may write its worktree's git metadata${roots.value.branch ? ` and ${roots.value.branch}` : ''}, scratch ${roots.value.scratch}`)
    }
    return s.launchLine ?? ''
  }

  private typeLaunch(session: PTYSession, command: string): void {
    // 439 s1 r5: the sentinel lets the zsh hook drop every launch form exactly (quoted account paths with spaces too).
    const line = `${process.platform === 'win32' || !isAgentSession(session.kind) ? '' : LAUNCH_LEADING_SPACE + LAUNCH_SENTINEL}${command}`
    session.launchLine = CLEAR_LINE_KEY + line + ENTER_KEY
    // 445: a new launch line: its relaunches count from zero, and a human key from now on ends them.
    session.launchRetries = 0
    session.launchOriginAt = Date.now()
    // Codex's `-c key=value` is config, not Claude's --continue: for Codex only its `resume` subcommand counts.
    session.launchIsResume = session.kind === 'codex'
      ? /(^|\s)resume(\s|$)/.test(command.replace(/'[^']*'/g, ' ').replace(/"[^"]*"/g, ' '))
      : session.kind === 'claude' && isResumeLaunch(command)
    // 595: `codex resume` with no conversation id and no --last opens Codex's picker (tab-store's unrecorded restore).
    session.codexPickerLaunch = session.kind === 'codex' && session.launchIsResume && !extractCodexResumeId(command) && !/(^|\s)--last(\s|$)/.test(command)
    this.noteAgentStarted(session)
    const fire = (waited: boolean) => {
      if (session.launchPending) clearTimeout(session.launchPending.timer)
      session.launchPending = undefined
      if (this.sessions.get(session.id) !== session) return
      if (this.holdWalledLaunch(session, session.launchAdmissionCommand)) return
      session.launchAdmissionCommand = undefined
      if (waited) this.noteAgentStarted(session)
      try {
        this.writeFence(session.id, session).write(this.launchBytes(session)) // r8: a launch line is a fenced write too
        this.watchAgentLaunch(session)
      } catch {
        /* PTY may have exited */
      }
    }
    if (session.shellIntegrated && !session.shellPromptSeen) {
      if (session.launchPending) clearTimeout(session.launchPending.timer)
      session.launchPending = {
        line,
        timer: setTimeout(() => {
          getLogger('pty').warn(`[pty] no prompt mark from ${session.id} after ${PROMPT_WAIT_MAX_MS / 1000}s; typing the launch anyway`)
          fire(true)
        }, PROMPT_WAIT_MAX_MS),
      }
      return
    }
    setTimeout(() => fire(false), 250)
  }

  /** Watch the agent child, not PTY onExit (the shell survives an updater).
   * A complete, fresh census must prove absence AND shell foreground. Missing
   * or failed process observations never authorize a shell write. */
  private watchAgentLaunch(s: PTYSession, started = Date.now()): void {
    if (!isAgentSession(s.kind)) return
    if (s.launchWatch) clearTimeout(s.launchWatch)
    const token = s.launchToken = {}
    s.launchWrittenAt = started
    let readyDeadline = Date.now() + INPUT_READY_TIMEOUT_MS
    // 437: a resume is watched past ready until RESUME_RETRY_MS: its first exit relaunches it once; the relaunch's own
    // exit in that time is a launch failure, shown as exited at once and raised on Needs-you with its exit code.
    // r3: "within RESUME_RETRY_MS" is judged at the exit's own time (its 133;D mark), so an exit at 59.8 s still counts
    // when the census that confirms it runs after 60 s; the watch waits up to RESUME_EXIT_CONFIRM_MS for that census.
    const exitAt = (): number | undefined => s.lastExitAt !== undefined && s.lastExitAt > started ? s.lastExitAt : undefined
    const resumeWatch = (): boolean => {
      if (!s.launchIsResume) return false
      const at = exitAt()
      return at === undefined ? Date.now() - started < RESUME_RETRY_MS : at - started < RESUME_RETRY_MS && Date.now() - at < RESUME_EXIT_CONFIRM_MS
    }
    // 445 (PM ruling 1): a Codex launch, fresh or resume, is watched past ready until its first turn (a turn hook), for
    // at most CODEX_START_WATCH_MS: an exit before then is its start dying (codexStartExited). Judged at the exit mark.
    const codexWatch = (): boolean => {
      if (s.kind !== 'codex' || !s.launchLine) return false
      if (s.turnSeenAt !== undefined && s.turnSeenAt >= started) return false
      const at = exitAt()
      return at === undefined ? Date.now() - started < CODEX_START_WATCH_MS : at - started < CODEX_START_WATCH_MS && Date.now() - at < RESUME_EXIT_CONFIRM_MS
    }
    s.codexStartWatching = codexWatch()
    const stop = (): void => { if (s.launchToken === token) s.codexStartWatching = false }
    const tick = async (): Promise<void> => {
      if (this.sessions.get(s.id) !== s || !isAgentSession(s.kind) || s.launchToken !== token) return
      if (s.launchReady && !resumeWatch() && !codexWatch()) return stop()
      try {
        const { agentResidencyObservation } = await import('./claude-discovery')
        const seen = await agentResidencyObservation(s.pty.pid, s.kind === 'antigravity' ? 'antigravity' : s.kind === 'codex' ? 'codex' : 'claude')
        if (this.sessions.get(s.id) !== s || s.launchToken !== token) return
        if (seen?.state === 'present') s.launchObservedAlive = true
        if (s.dialog?.current) readyDeadline = Date.now() + INPUT_READY_TIMEOUT_MS
        // Readiness once; after it the watch needs only the residency census above to see an exit. 445: a Codex start
        // watch runs past ready, and re-reading ownership here would keep the foreground memo warm for the brief
        // paths, whose checks rely on it expiring (pty-manager-launch.258 r3b).
        if (!s.launchReady) {
          const owned = await this.agentOwnsPaneForeground(s)
          if (owned && this.agentInputLive(s, Date.now()) && !s.dialog?.current) {
            s.launchReady = true
            this.endStartWatch(s, 'started')
            if (!resumeWatch() && !codexWatch()) return stop()
          }
        }
        const output = s.launchOutput ?? ''
        const update = s.kind === 'codex'
          ? /Update\s*ran\s*successfully/i.test(output)
          : /updat(?:ed|e)[^\n]{0,80}success/i.test(output) && /restart\s*(?:Claude|Claude\s*Code)/i.test(output)
        const exited = seen?.state === 'absent' && seen.shellForeground && seen.takenAt > Math.max(started, s.lastOutputAt)
          && (s.launchObservedAlive || update || (s.launchPromptAt ?? 0) > started)
        if (exited) {
          // 445: a Codex start that died (fresh or resume): relaunched with backoff, or reported once (not 437's row).
          if (s.kind === 'codex' && !update) return this.codexStartExited(s, codexWatch())
          // Only our original launch, once, before any human key. Never replay
          // a command reconstructed from output or type across a human draft.
          if ((update || resumeWatch()) && !s.launchRetries && s.launchLine && (s.lastHumanKeyAt ?? -Infinity) < started) {
            if (!update) getLogger('pty').info(`[launch] ${s.id}: ${s.kind} resume exited ${Math.round(((exitAt() ?? Date.now()) - started) / 1000)} s after launch (exit code ${s.lastExitCode ?? 'unknown'}); relaunching it once`)
            s.launchRetries = 1
            s.launchReady = false
            this.noteAgentStarted(s)
            // Shell ownership was just proved: replay synchronously so no
            // delayed callback can erase a human key arriving in between.
            this.writeFence(s.id, s).write(this.launchBytes(s)) // r8: fenced, in this same tick
            this.watchAgentLaunch(s)
            return
          }
          s.launchFailure = 'agent exited before ready'
          s.launchFailedAt = Date.now()
          s.inputReady = undefined
          this.endStartWatch(s, 'failed')
          if (resumeWatch() && s.launchRetries) {
            try { this.resumeExitListener?.({ sessionId: s.id, kind: s.kind, exitCode: s.lastExitCode ?? null }) } catch { /* a notice never breaks the watch */ }
          }
          return
        }
      } catch { /* unknown is not an exit */ }
      if ((Date.now() < readyDeadline || resumeWatch() || codexWatch()) && this.sessions.get(s.id) === s && s.launchToken === token) {
        s.launchWatch = setTimeout(() => void tick(), 500)
      } else stop()
    }
    s.launchWatch = setTimeout(() => void tick(), 500)
  }

  /** 437: a resume that exited again after its one relaunch (agent-liveness-wiring raises it on Needs-you). */
  private resumeExitListener: ((exit: { sessionId: string; kind: string; exitCode: number | null }) => void) | null = null
  setResumeExitListener(fn: ((exit: { sessionId: string; kind: string; exitCode: number | null }) => void) | null): void { this.resumeExitListener = fn }

  /** 445 (PM ruling 3): a Codex start that still died after its relaunches (codex-start-failed raises the row). */
  private codexStartFailedListener: ((f: { sessionId: string; errorLine: string | null; exitCode: number | null }) => void) | null = null
  setCodexStartFailedListener(fn: ((f: { sessionId: string; errorLine: string | null; exitCode: number | null }) => void) | null): void { this.codexStartFailedListener = fn }

  /**
   * 445 (PM ruling 1): this Codex launch's process is gone (a fresh census proved it, the shell holds the terminal).
   * Inside its start watch and before any human key since the launch line was queued, it is relaunched with the same
   * line after CODEX_RELAUNCH_BACKOFF_MS[n]; once those are used up, the launch has failed and the listener is told
   * once, with Codex's own error line. Briefs parked meanwhile wait for the relaunched Codex (parkUntilAgentReady).
   */
  private codexStartExited(s: PTYSession, watched: boolean): void {
    const humanKeyed = (s.lastHumanKeyAt ?? -Infinity) >= (s.launchOriginAt ?? s.launchWrittenAt ?? 0)
    const used = s.launchRetries ?? 0
    const wait = CODEX_RELAUNCH_BACKOFF_MS[used]
    const exitCode = s.lastExitCode ?? null
    const errorLine = s.codexBoot?.errorLine ?? null
    const said = `exit code ${exitCode ?? 'unknown'}${errorLine ? `: ${errorLine}` : ''}`
    if (watched && !humanKeyed && s.launchLine && wait !== undefined) {
      s.launchRetries = used + 1
      s.codexRelaunchAt = Date.now() + wait
      const relaunch = s.codexRelaunchToken = {}
      getLogger('pty').info(`[launch] ${s.id}: codex start failed (${said}); relaunching in ${wait / 1000} s (${used + 1} of ${CODEX_RELAUNCH_BACKOFF_MS.length})`)
      setTimeout(() => void this.codexRelaunch(s, relaunch), wait).unref?.()
      return
    }
    this.codexStartFailed(s, watched && !humanKeyed, said, { errorLine, exitCode })
  }

  private codexStartFailed(s: PTYSession, report: boolean, said: string, f: { errorLine: string | null; exitCode: number | null }): void {
    s.codexRelaunchAt = undefined
    s.codexRelaunchToken = undefined
    s.codexStartWatching = false
    s.launchFailure = 'agent exited before ready'
    s.launchFailedAt = Date.now()
    s.inputReady = undefined
    if (!report) return
    getLogger('pty').warn(`[launch] ${s.id}: codex could not start after ${s.launchRetries ?? 0} relaunch(es) (${said})`)
    try { this.codexStartFailedListener?.({ sessionId: s.id, ...f }) } catch { /* a notice never breaks the watch */ }
  }

  /** 445: the backoff ran out: relaunch only while the shell still holds the terminal and no human key came since. */
  private async codexRelaunch(s: PTYSession, relaunch: object): Promise<void> {
    if (this.sessions.get(s.id) !== s || s.codexRelaunchToken !== relaunch || !s.launchLine) return
    const humanKeyed = (): boolean => (s.lastHumanKeyAt ?? -Infinity) >= (s.launchOriginAt ?? 0)
    let seen: Awaited<ReturnType<typeof import('./claude-discovery')['agentResidencyObservation']>> | null = null
    if (!humanKeyed()) {
      try { seen = await (await import('./claude-discovery')).agentResidencyObservation(s.pty.pid, 'codex') } catch { seen = null }
    }
    if (this.sessions.get(s.id) !== s || s.codexRelaunchToken !== relaunch) return
    if (humanKeyed() || seen?.state !== 'absent' || !seen.shellForeground) {
      // The human is at the pane, or something else owns the terminal: no line is typed over it.
      return this.codexStartFailed(s, false, 'not relaunched: the terminal is not the shell\'s, or the human typed', { errorLine: null, exitCode: null })
    }
    s.codexRelaunchAt = undefined
    s.codexRelaunchToken = undefined
    // The Codex that died took its turn state with it: the relaunched one is not working on anything yet.
    this.codexLifecycle.delete(s.id)
    this.codexWaitingTools.delete(s.id)
    this.noteAgentStarted(s)
    try { if (!this.writeFence(s.id, s).write(this.launchBytes(s))) return } catch { return /* PTY exited */ }
    this.watchAgentLaunch(s)
  }

  /**
   * 445 (PM ruling 3): Relaunch on "Codex could not start" (and any agent pane whose launch failed): the pane's own
   * launch line again, with a new start watch, only while the shell holds the terminal (a fresh census).
   */
  async relaunchAgent(id: string): Promise<{ ok: true } | { ok: false; why: string }> {
    const s = this.sessions.get(id)
    if (!s || !isAgentSession(s.kind)) return { ok: false, why: 'the pane is gone' }
    if (!s.launchLine) return { ok: false, why: 'this pane has no launch to repeat' }
    if (s.codexRelaunchAt !== undefined) return { ok: false, why: 'a relaunch is already on its way' }
    const name = s.kind === 'codex' ? 'Codex' : 'Claude'
    // Review r1: the launch line starts with Ctrl-U. A key typed while the census below runs is the human's newer text
    // at the shell: it is never cleared by this line.
    const requestedAt = Date.now()
    const fence = this.writeFence(id, s) // 672b r7: the launch line only if nothing was written while the census ran
    let seen: Awaited<ReturnType<typeof import('./claude-discovery')['agentResidencyObservation']>> | null = null
    try { seen = await (await import('./claude-discovery')).agentResidencyObservation(s.pty.pid, s.kind === 'antigravity' ? 'antigravity' : s.kind === 'codex' ? 'codex' : 'claude') } catch { seen = null }
    if (this.sessions.get(id) !== s) return { ok: false, why: 'the pane is gone' }
    if ((s.lastHumanKeyAt ?? -Infinity) >= requestedAt) return { ok: false, why: `you typed in the pane meanwhile; your text was kept and ${name} was not relaunched` }
    if (seen?.state !== 'absent' || !seen.shellForeground) return { ok: false, why: `${name} is running in this pane` }
    s.launchRetries = 0
    s.launchOriginAt = Date.now()
    this.noteAgentStarted(s)
    try { if (!fence.write(this.launchBytes(s))) return { ok: false, why: `the pane's input changed meanwhile; nothing was typed and ${name} was not relaunched` } } catch { return { ok: false, why: 'the terminal is gone' } }
    this.watchAgentLaunch(s)
    return { ok: true }
  }

  /** 445 (PM ruling 2): Codex is still starting: its banner is up, and it has set no title since, opened no dialog and
   *  sent no hook. Nothing is typed into it meanwhile (it would be held as a draft, and lost if the start dies). Time
   *  alone never ends it (review r1): a brief held past its wait fails as not ready, with this reason. */
  private codexStarting(s: PTYSession): boolean {
    const b = s.codexBoot
    if (s.kind !== 'codex' || !b || b.phase !== 'starting') return false
    return !(s.hookSeenAt !== undefined && s.hookSeenAt >= b.since)
  }

  private codexStartWaitingListener: ((event: { sessionId: string; text: string | null }) => void) | null = null
  setCodexStartWaitingListener(fn: typeof this.codexStartWaitingListener): void { this.codexStartWaitingListener = fn }

  private clearCodexWaiting(s: PTYSession): void {
    clearTimeout(s.codexWaitingTimer)
    s.codexWaitingTimer = undefined
    s.codexWaitingToken = undefined
    if (s.codexWaitingText !== undefined) {
      s.codexWaitingText = undefined
      try { this.codexStartWaitingListener?.({ sessionId: s.id, text: null }) } catch { /* notice only */ }
    }
  }

  private watchCodexWaiting(s: PTYSession): void {
    const since = s.codexBoot?.since
    const token = s.codexWaitingToken = {}
    const check = async (): Promise<void> => {
      if (this.sessions.get(s.id) !== s || s.codexWaitingToken !== token) return
      if (!this.codexStarting(s) || s.codexBoot?.exited) return this.clearCodexWaiting(s)
      if (s.codexWaitingText === undefined) {
        const screen = await s.screen?.read().catch(() => undefined)
        if (this.sessions.get(s.id) !== s || s.codexWaitingToken !== token) return
        if (!this.codexStarting(s) || s.codexBoot?.exited) return this.clearCodexWaiting(s)
        s.codexWaitingText = codexStartScreen(screen?.lines ?? [])
        getLogger('pty').warn(`[codex-start-waiting] ${s.id}: ${s.codexWaitingText.replace(/\n/g, ' | ')}`)
        try { this.codexStartWaitingListener?.({ sessionId: s.id, text: s.codexWaitingText }) } catch { /* notice only */ }
      }
      s.codexWaitingTimer = setTimeout(() => void check(), 500)
    }
    s.codexWaitingTimer = setTimeout(() => void check(), Math.max(0, 90_000 - (Date.now() - (since ?? Date.now()))))
  }

  private codexStartingReason(s: PTYSession): string {
    return `Codex is still on its start screen: ${codexStartScreen(s.screen?.readNow().lines ?? []).split('\n')[0]} — input not delivered`
  }

  /**
   * 445 (PM ruling 2): Codex died holding this typed brief as a draft ("Unsent draft:" after it was typed) and its
   * launch is being relaunched: the brief is provably not delivered (the process that held it is gone), so it goes
   * ONCE to the relaunched Codex, through the same readiness gate. Null when that is not the case. The launch watch
   * gets a few seconds to see the exit and schedule the relaunch first.
   */
  private async codexRedelivery(id: string, session: PTYSession, body: string, guard: DeliveryGuard | undefined, typedAt: number): Promise<TypeSubmitResult | null> {
    if (session.kind !== 'codex' || guard?.redelivery) return null
    const relaunched = (): boolean => session.codexRelaunchAt !== undefined || (session.agentStartedAt ?? 0) > typedAt
    const until = Date.now() + CODEX_REDELIVERY_WAIT_MS
    while (!relaunched() && Date.now() < until) {
      if (this.sessions.get(id) !== session) return null
      await delay(INPUT_POLL_MS)
    }
    if ((session.codexDraftLostAt ?? -Infinity) < typedAt || !relaunched() || this.sessions.get(id) !== session) return null
    getLogger('pty').info(`typeSubmit ${id}: Codex exited with this brief as an unsent draft; delivering it once to the relaunched Codex`)
    // This delivery already holds the pane's submit chain (writeSubmit): wait here and type it in place. Parking it
    // through writeSubmit would queue it behind itself.
    const deadline = Date.now() + INPUT_READY_TIMEOUT_MS
    for (;;) {
      if (this.sessions.get(id) !== session) return null
      if (this.humanKeyedDuring(session, guard)) return { typed: true, submitted: false, method: 'bracketed-paste', typedAt, interruptedByHuman: true }
      if (session.launchFailure && !this.codexRelaunchMayCome(session)) return null
      if (Date.now() >= deadline) return null
      const owned = await this.agentOwnsPaneForeground(session).catch(() => false)
      const now = Date.now()
      const settled = now - session.lastOutputAt >= INPUT_SETTLE_MS && now - (session.agentStartedAt ?? session.spawnedAt) >= INPUT_MIN_BOOT_MS
      if (owned && settled && this.agentInputLive(session, now) && !session.dialog?.current && !this.codexStarting(session)) break
      await delay(INPUT_POLL_MS)
    }
    return this.deliverPaste(id, session, body, { requestedAt: guard?.requestedAt ?? typedAt, ...(guard ?? {}), redelivery: true })
  }

  /** 445: `confirmed` as soon as Codex's own hook says it took the prompt, `timeout` after `ms` (bounded poll). */
  private untilCodexHookTook(session: PTYSession, took: () => boolean, ms: number): Promise<{ status: 'confirmed' | 'timeout' }> {
    return new Promise((resolve) => {
      const end = Date.now() + ms
      const poll = (): void => {
        if (took()) return resolve({ status: 'confirmed' })
        if (Date.now() >= end || this.sessions.get(session.id) !== session) return resolve({ status: 'timeout' })
        setTimeout(poll, 100)
      }
      poll()
    })
  }

  /** 445: a parked brief keeps waiting while this Codex launch can still be relaunched (its backoff, or its watch). */
  private codexRelaunchMayCome(s: PTYSession): boolean {
    if (s.kind !== 'codex') return false
    if (s.codexRelaunchAt !== undefined) return true
    // A launch that has failed (its relaunches used, a human key, or the updater path) brings no relaunch.
    if (s.launchFailure) return false
    return !!s.codexStartWatching && (s.launchRetries ?? 0) < CODEX_RELAUNCH_BACKOFF_MS.length
      && (s.lastHumanKeyAt ?? -Infinity) < (s.launchOriginAt ?? 0)
  }

  /** 437: the shim's OSC 133;D;<status>: the exit status of what the shell just ran (the agent, after it exits). */
  private watchForExitMark(s: PTYSession, data: string): void {
    const scan = (s.exitMarkCarry ?? '') + data
    s.exitMarkCarry = scan.slice(-24)
    if (!scan.includes('133;D;')) return
    for (const m of scan.matchAll(EXIT_MARK_RE)) { s.lastExitCode = Number(m[1]); s.lastExitAt = Date.now() }
    // 437 r8: the shell is back at its prompt, so the pane's Claude has exited: a new lifecycle generation.
    this.bumpHookGen(s.id)
    this.retireProgramStatus(s)
    s.exitMarkCarry = scan.slice(scan.lastIndexOf('\x07') + 1).slice(-24)
  }

  /** The shim's OSC 133;A: the shell is at a prompt. Types a waiting launch at once. */
  private watchForPromptMark(s: PTYSession, data: string): void {
    const scan = (s.promptMarkCarry ?? '') + data
    s.promptMarkCarry = scan.slice(-(PROMPT_MARK.length - 1))
    if (!scan.includes(PROMPT_MARK)) return
    s.shellPromptSeen = true
    s.launchPromptAt = Date.now()
    s.promptMarkCarry = undefined
    const pending = s.launchPending
    if (!pending) return
    clearTimeout(pending.timer)
    s.launchPending = undefined
    if (this.holdWalledLaunch(s, s.launchAdmissionCommand)) return
    s.launchAdmissionCommand = undefined
    this.noteAgentStarted(s)
    try {
      this.writeFence(s.id, s).write(this.launchBytes(s)) // r8
      this.watchAgentLaunch(s)
    } catch {
      /* PTY may have exited */
    }
  }

  /** Has this session's agent TUI painted — i.e. does the AGENT own the
   *  screen? The title gate reads this: while a claude/codex pane is still
   *  shell-owned (booting, suspended, never woken), terminal titles are the
   *  SHELL talking — prompt paths, preexec command echoes — and must never
   *  replace the pane's existing name. Shell panes always pass. */
  hasAgentPainted(sessionId: string): boolean {
    const s = this.sessions.get(sessionId)
    if (!s) return false
    if (!isAgentSession(s.kind)) return true
    return s.sawAgentPaint
  }

  private humanSubmitGuard: ((sessionId: string, line: string, evidence: { keystrokes: number; bareEnter: boolean }) => boolean) | null = null
  /** Login isolation: decide, synchronously, whether a human's submitted line is held (true) instead of reaching the agent. */
  /** 170 hotfix: one harness line shown in the pane's terminal (the renderer stream only; nothing reaches the PTY or the agent). */
  printNotice(id: string, line: string): void {
    const session = this.sessions.get(id)
    if (!session) return
    const notice = `\r\n\x1b[33m${line}\x1b[0m\r\n`
    if (isAgentSession(session.kind) && session.screen !== null) this.screenOf(session).feed(notice)
    session.coalescer.push(notice)
  }

  /** 338: the latest human keystroke into ANY terminal (shells included), for "the founder is typing".
   *  A plain field, so the reports service reads it without a session scan. */
  private lastAnyHumanInputAt = 0
  lastHumanInputAnyAt(): number {
    return this.lastAnyHumanInputAt
  }

  setHumanSubmitGuard(guard: ((sessionId: string, line: string, evidence: { keystrokes: number; bareEnter: boolean }) => boolean) | null): void {
    this.humanSubmitGuard = guard
  }

  /** The human-keystroke funnel's public face. 672b r9: it writes only for a test playing the human (vitest only); the
   *  human's own keys come through the IPC handler's closure (`takeHumanKeyInput`), Workspace's proxies through a fence (`fence.asHuman`). Anything else is
   *  refused (it throws under test). */
  write(id: string, data: string): void {
    this.writeKeys(id, data, calledFromTest() ? WRITE.humanKeys : undefined)
  }

  /** The funnel itself, with an explicit pass (no ambient grant). */
  private writeKeys(id: string, data: string, pass: WritePass | undefined): void {
    const session = this.sessions.get(id)
    if (!session) return
    // 672b r8/r9: refused before any bookkeeping when the pass is missing or not this session's.
    if (!pass) { writeToPty(session, data, undefined); return }
    // This is the HUMAN-keystroke funnel (renderer TERMINAL_WRITE). Stamp it
    // so the echo/repaint this write provokes isn't read as the agent
    // working — typeSubmit and autoCommand deliberately bypass this method,
    // so agent-driven input still counts as work when the agent reacts.
    session.lastHumanInputAt = Date.now()
    if (!isTerminalReport(data)) noteWork(session, session.lastHumanInputAt)
    // 338: a terminal's own report (cursor position, focus) is not the founder typing.
    if (!isTerminalReport(data)) this.lastAnyHumanInputAt = session.lastHumanInputAt
    // 409: nor is it the founder typing in THIS pane. `lastHumanInputAt` keeps every write (its readers guard against the
    // echo and repaint a write provokes, reports included); the human's own acts get their own stamp (its own matcher).
    if (!isTerminalReply(data)) session.lastHumanActedAt = session.lastHumanInputAt
    // 230: an answer key (Enter / Esc / a digit) lets the next render show whether the dialog is gone. Keys sent
    // while a dialog is up went to the DIALOG, not the composer: they leave no draft to protect (below).
    // 672b r5 (review R4 #1): only keys a dialog takes (Enter, Esc, a digit, an arrow, Tab, space, y/n, j/k). A paste or
    // other text sent while a dialog is still latched (Esc, then a paste before Codex's next frame) reaches the composer
    // once the dialog goes: it is the human's draft, tracked as such. A sign-in screen keeps every key (a code is pasted).
    const answeringDialog = !!session.dialog?.current
      && (session.dialog.current.kind === 'login' || DIALOG_KEYS.test(stripTerminalReports(data)))
    // release348 RC (tmp/next191/release348/REVIEW-INTERACTIONS-codex-r2.md): on a Codex pane a latched dialog can outlive
    // its screen (Codex repainted its idle composer, no answer key). A key cleans the composer only when the DISPLAY shows
    // a dialog now; otherwise it went to the composer, and a digit there is the human's draft. Unknown (no mirror, or
    // behind) is not proof. Claude keeps 230 as it was.
    const dialogTookKey = answeringDialog && (session.kind !== 'codex' || this.codexDialogOnScreen(session))
    // These exact keys are consumed by the update menu, never the composer.
    // Keep lastHumanInputAt for activity; do not let a known menu answer
    // masquerade as a shell draft and disable the parked launch recovery.
    const updateMenuKey = session.dialog?.current?.kind === 'codex-update'
      && /^(?:\r|\n|\r\n|\x1b|[123jk]|\x1b\[[AB])$/.test(data)
    session.dialog?.humanKey(session.lastHumanInputAt, data)
    // QA-10: while a permission prompt holds the pane, its keys go to THAT prompt. An answer key — including Esc, which
    // cancels it ("Interrupted") and fires no hook at all — means it is leaving the screen; the agent's next output confirms it.
    if (this.hookBusySessions.has(id) && (isAnswerKey(data) || data === '\x03')) { session.blockedAnswerAt = session.lastHumanInputAt; session.blockedAfterKey = '' }
    // 287 r2 (N1, PM ruling): an answer key while a prompt holds the pane goes to THAT prompt, not the composer, so —
    // like a dialog's — it is no composer touch, and a message parked behind the prompt goes once the prompt is gone.
    // Stricter than the dialog rule: the key only does not COUNT; it never marks the composer clean, so a draft typed
    // before the prompt stays protected. A digit counts as an answer only when no composer holds the cursor (on a
    // misread screen a digit typed into the composer is text, and stays a touch).
    const answeringPrompt = this.answersPrompt(id, session, data)
    // Verified founder relay: Esc or Ctrl-C after an Enter interrupts it (Claude takes a queued prompt back into the
    // composer to edit), so that Enter binds no prompt.
    if (session.humanPromptEnter && (data === '\x1b' || data.includes('\x03'))) session.humanPromptEnter = undefined
    // Typing into an exited provider's shell can launch a new process. Reserve
    // synchronously before accepting those bytes; old absence cannot cover it.
    session.residentAbsentAt = undefined
    session.residentObservedPresentAt = undefined
    session.residentGeneration = (session.residentGeneration ?? 0) + 1
    // WS-027 r7: any real key press touches the composer; r8 #1 adds the one
    // safe reading of the bytes: a plain Enter or a clear leaves it EMPTY
    // (touched ⇒ draft, not history), text makes a draft likely, navigation and
    // newlines change nothing. A touched composer with no likely draft may be
    // released by idle redelivery (#2); a likely draft only by the human or
    // the agent's own hook (#4).
    const kind = classifyHumanKeys(data)
    // ALIGN r3 (REVIEW-ALIGN-MERGE-CODEX r2 1): the human's pastes are kept only for the verified relay (founder-only).
    if (FEATURES.founderTools && session.kind === 'claude' && pass === WRITE.humanKeys && data.includes('\x1b[200~')) notePastes(session, data)
    // Verified founder relay: did this Enter send text? A draft was already in the composer, or these keys carry some.
    // eslint-disable-next-line no-control-regex
    const sendsText = !!session.draftLikely || /[^\u0000-\u001f\u007f\s]/.test(stripTerminalReports(data))
    if (kind !== 'none' && !updateMenuKey && !answeringPrompt) {
      const at = session.lastHumanInputAt
      session.lastHumanKeyAt = at
      if (kind === 'text' || kind === 'submit') session.lastHumanTypedAt = at
      // 672b: every key that reaches the composer goes through its state machine, with the output chunk count it was
      // written after (only chunks received after it can show what it did). Keys answering a dialog went to the dialog;
      // 349 (release348's dialogTookKey): on a Codex pane only when the screen showed it, else they reached the composer.
      const composerKey = composerKeyOf(data)
      if (composerKey && !dialogTookKey) {
        const wasDraft = session.draftLikely
        // r3: the edits the bytes make, replayed to PROVE the composer empty (Ctrl-C clears only an idle agent's composer).
        const idle = data.includes('\x03') ? ['idle', 'awaiting'].includes(this.agentStateOf(session, at)) : false
        const ops = composerOpsOf(data, { idle })
        this.composerOf(session).key(composerKey, at, session.screen?.fed ?? 0, session.screen?.parsed ?? 0, () => session.screen?.readNow() ?? NO_SCREEN, ops)
        if (!wasDraft && session.draftLikely) session.draftStartedAt = at
      }
      if (kind === 'text') session.submitPendingAt = undefined
      else if (kind === 'submit') {
        // Enter usually sends the line — but in Claude's and Codex's composers it also accepts a completion
        // popup (the r7 probes), so on its own it proves nothing about the draft: the agent's next turn
        // boundary (Stop / UserPromptSubmit) confirms the send and clears the latch (confirmSubmit).
        session.submitPendingAt = at
        session.submitPendingWsSeq = session.workspaceWriteSeq ?? 0
        session.replyHumanSubmitAt = at
        // Only the renderer's own keystrokes (WRITE.humanKeys): Workspace's fenced keys (`asHuman`) come through here too.
        // ALIGN r2 (REVIEW-ALIGN-MERGE-CODEX 2): the verified founder relay's capture is founder-only; a public build never
        // snapshots the composer for it.
        if (FEATURES.founderTools && session.kind === 'claude' && pass === WRITE.humanKeys) {
          const now = at ?? Date.now()
          const pending = session.humanPromptEnter && now - session.humanPromptEnter.at <= HUMAN_PROMPT_SUBMIT_WINDOW_MS ? session.humanPromptEnter : undefined
          const b = this.hookWake.binding(id)
          if (sendsText && !dialogTookKey) {
            const enter: NonNullable<PTYSession['humanPromptEnter']> = { at: now, wsSeq: session.workspaceWriteSeq ?? 0, ...(b ? { session: b.session, generation: b.generation } : {}), ...(pending ? { twice: true as const } : {}) }
            session.humanPromptEnter = enter
            this.readHumanSubmission(session, enter)
          } else session.humanPromptEnter = pending ? { ...pending, twice: true as const } : undefined
        }
        // 701c: a human's submit starts a turn even if its prompt hook is missed: a wake's rule, so nothing said so far is that turn's.
        session.reportFloor = session.reportWorkFloor = session.programStatus?.rootSeq ?? 0
        if (session.kind === 'codex' && !dialogTookKey) { session.codexHumanPendingAt = at; session.codexIdleSeenAt = undefined }
      } else if (kind === 'clear') {
        // Ctrl-U empties the line in both composers. Ctrl-C does too — on an idle composer; while the
        // agent is working or blocked on a prompt it interrupts THAT and leaves the text alone.
        // 672b: what is left in the composer is the redraw's business (the state machine); here only the send latches.
        const state = this.agentStateOf(session, at)
        const empties = data.includes('\x15') || state === 'idle' || state === 'awaiting'
        if (empties) { session.codexComposerClearedAt = at; session.submitPendingAt = undefined; session.replyHumanSubmitAt = undefined; session.humanPromptEnter = undefined }
      }
      // 230: those keys answered a Claude dialog; the composer behind it is as it was (672b: its state machine never saw
      // them, and they are no stray touch either). release348: on a Codex pane only when the screen showed the dialog.
      if (dialogTookKey) { session.composerCleanAt = at; session.submitPendingAt = undefined; session.replyHumanSubmitAt = undefined; session.humanPromptEnter = undefined }
    }
    supervisorHumanInput(id)
    // Login isolation s2: a human `/login` that would re-sign agents sharing this pane's config dir is
    // held here (Enter swallowed, line cleared) and decided on a Needs-you card instead.
    // Security fix 1 (REVIEW-OUTSIDER-SECURITY-CODEX blocker 1): the typed line and its keystroke count are kept only for
    // that guard, which only a founder build installs (login-intercept-host.ts). Without it nothing typed is reconstructed.
    if (session.kind === 'claude' && this.humanSubmitGuard) {
      const prevLine = session.composerLine === undefined ? '' : session.composerLine
      const tracked = trackComposerLine(prevLine, data)
      session.composerLine = tracked.line
      // Keystroke evidence: one chunk that grew a known line = one keystroke (a paste or replay is one chunk for the whole line).
      if (tracked.line === null || tracked.line === '') { if (tracked.submitted === null) session.composerKeystrokes = 0 }
      else if (prevLine !== null && tracked.line.length > prevLine.length) session.composerKeystrokes = (session.composerKeystrokes ?? 0) + 1
      // An idle Ctrl-C empties the whole composer, so the tracker is known again (Ctrl-U alone clears one line).
      if (tracked.submitted === null && data.includes('\x03')) {
        const st = this.agentStateOf(session, Date.now())
        if (st === 'idle' || st === 'awaiting') { session.composerLine = ''; relayComposerEmpty(session, session.workspaceWriteSeq ?? 0) }
      }
      if (tracked.submitted !== null && this.humanSubmitGuard) {
        let hold = false
        const evidence = { keystrokes: session.composerKeystrokes ?? 0, bareEnter: data === '\r' || data === '\r\n' }
        session.composerKeystrokes = 0
        try { hold = this.humanSubmitGuard(id, tracked.submitted, evidence) } catch (err) { getLogger('pty').warn(`human submit guard failed: ${err instanceof Error ? err.message : String(err)}`) }
        if (hold) {
          writeToPty(session, '\x15', pass) // inside the human's own key event (or a fenced proxy's capability)
          this.composerOf(session).markClean()
          session.submitPendingAt = undefined
          session.replyHumanSubmitAt = undefined
          session.humanPromptEnter = undefined
          session.codexHumanPendingAt = undefined
          session.composerCleanAt = Date.now()
          session.composerLine = ''
          relayComposerEmpty(session, session.workspaceWriteSeq ?? 0)
          return
        }
      }
    }
    // Someone is typing into this pane, so whatever boot render it had is
    // over — end the grace now rather than tallying the turn they are about to
    // start as 'starting' (#94). Echo attribution above still keeps the
    // keystrokes themselves from reading as the agent working.
    this.markBootSettled(session, { discardOutput: true })
    // Typing IS the answer: drop the awaiting flag the moment a keystroke
    // lands, so the amber dot clears as you reply rather than lingering until
    // the next Stop hook fires (#93).
    this.hookAwaitingSessions.delete(id)
    const state = this.codexLifecycle.get(id)
    if (state === 'idle' || state === 'awaiting') this.codexLifecycle.delete(id)
    writeToPty(session, data, pass)
  }

  /** Type `text` into a pane and SUBMIT it as a discrete Enter keypress.
   *
   *  Why not `write(text + '\n')`: Claude Code (and other Ink/readline
   *  TUIs) detect pasted input by burst timing — bytes arriving in the
   *  same chunk as the text are treated as paste *content*, so a glued
   *  trailing newline becomes a literal newline in the composer instead
   *  of a submit. The agent-to-agent brief then just sits in the input
   *  box, never sent. A real Enter arrives as a lone `\r` in its own
   *  read after the paste window closes — so that's what we emulate:
   *  write the body, wait ~200 ms, write `\r` separately. Works for
   *  shell prompts too (zsh executes on `\r` the same as `\n`).
   *
   *  Agent panes get the body as ONE bracketed paste, and the Enter waits for
   *  the body to drain into the kernel first (WS-023, see PASTE_START): a raw
   *  body split across reads lost everything but its tail, and a fixed 200ms
   *  Enter queued behind a still-draining 4KB+ body never submitted. Briefs to
   *  one pane are delivered strictly one after another (submitChains).
   *
   *  Trailing newlines are stripped from the body — they'd otherwise
   *  render as blank composer lines above the submit.
   *
   *  Readiness gate (#91): input targeting an agent (claude/codex) pane whose
   *  agent doesn't provably OWN the terminal is PARKED, never typed — bytes
   *  hitting the still-active shell don't just truncate the FRONT of a brief,
   *  they can EXECUTE there. Ready = the agent holds the tty's foreground
   *  process group (the kernel's own input-routing answer) + boot settle or
   *  ownership maturity (see the INPUT_* constants). The returned promise
   *  resolves once the Enter has been sent (or the attempt ended — see
   *  TypeSubmitResult), or rejects with AgentNotReadyError after
   *  INPUT_READY_TIMEOUT_MS with the text undelivered. Shell/ssh panes and
   *  already-ready agent panes write immediately (typing into a shell is the
   *  point there — behavior unchanged). */
  typeSubmit(id: string, text: string, from?: { source?: string; sender?: BriefSender }): Promise<void> {
    return this.typeSubmitWithResult(id, text, from).then(() => undefined)
  }

  /** typeSubmit, reporting how far delivery got (typed / submitted) for
   *  callers that surface it — the queue-input API. Same gate, same throws. */
  typeSubmitWithResult(id: string, text: string, from?: { source?: string; sender?: BriefSender }, inbox?: BriefInboxOptions): Promise<TypeSubmitResult> {
    // 387: `from` says whose text this is: the sender label a hook hand-over shows, and the line typed before a paste.
    const handle = this.queueInput(id, text, {
      ...(from?.source ? { source: from.source } : {}), ...(from?.sender ? { sender: from.sender } : {}),
      ...(inbox?.stillWanted ? { stillWanted: inbox.stillWanted } : {}),
    })
    // 518: a parked message says so at once; `delivery` settles only when it is delivered or can never be.
    if (inbox?.onParked) void handle.decided.then((d) => { if (d.parked) inbox.onParked!(d.reason ?? 'waiting in the pane\'s inbox') }, () => {})
    const delivery = handle.delivery
    // 397: a message the USER sent this pane from a control in the Workspace window is him speaking there, as much as
    // keys in its terminal: stamped once it is submitted, so an ask the pane ended a turn on reads as answered.
    if (!from?.sender?.user) return delivery
    return delivery.then((result) => {
      const s = this.sessions.get(id)
      if (s && result.submitted) s.lastHumanTypedAt = Date.now()
      return result
    })
  }

  /** Submit agent-originated input through the pane's draft-safe inbox
   *  (WS-027): typed at once when no human is at the pane, otherwise it waits
   *  — visibly — until they send or clear their draft, or click to deliver.
   *  `decided` says whether it waited; `delivery` settles when it is typed. */
  queueInput(id: string, text: string, given: Parameters<DraftInbox['submit']>[2] & { from?: QueueInputFrom; slotPriority?: SlotPriority | null } = {}): SubmitHandle {
    // 387: `from` names the sending pane; who that is to the target (its lead, its opener) is read here, from
    // Workspace's own pane list, never from the caller.
    // 531: no caller of the agent path may promote its payload to founder authority.
    const { from, founder: _ignoredFounder, slotPriority, ...meta } = given
    // Verified founder relay: a relay is only ever written below, from Workspace's own record. One a caller put on its
    // sender is dropped, and a quote that does not verify stops here: nothing is queued, typed or handed over.
    if (meta.sender?.relay) { const { relay: _ignoredRelay, ...plainSender } = meta.sender; meta.sender = plainSender }
    let relay: VerifiedRelay | undefined
    let fromPane = from
    // ALIGN r3 (REVIEW-ALIGN-MERGE-CODEX r2 4): a public build keeps no record to verify against, so a quote is ignored and
    // the message goes as an ordinary, unverified one (the API route says so in its answer).
    if (from?.founderQuote !== undefined && FEATURES.founderTools) {
      const checked = this.verifyFounderRelay({ token: from.founderToken, claimed: from.sessionId }, id, from.founderQuote)
      if (!checked.ok) throw new FounderQuoteRefused(checked.error, checked.code)
      if (meta.sender) throw new FounderQuoteRefused(quoteRefusalText('not-a-pane'), 'founder-quote-not-a-pane')
      relay = checked.relay
      fromPane = { ...from, sessionId: checked.sender } // the pane its token proves, never a claimed one
    }
    // 529: a link-tainted sender taints its target BEFORE any path below can submit (provenance.ts; the delegation
    // path of the effect boundary). Throws when the request's traced origin cannot be recorded: nothing is typed.
    const target = id
    noteLinkDelegation(fromPane?.sessionId, id)
    if (fromPane && !meta.sender) {
      const sender = paneSenderFor(fromPane.sessionId, id, fromPane.kind)
      const identified = sender.who !== UNIDENTIFIED_CALLER
      meta.sender = { ...sender, ...(fromPane.what ? { what: fromPane.what } : {}), ...(identified && !sender.standing && fromPane.relation ? { standing: fromPane.relation } : {}), ...(relay && identified ? { relay } : {}) }
      // A verified relay reaches the agent only inside Workspace's hook envelope, where its "userTyped" field sits
      // outside the agent-written body. Typed text has no such place (a short message is typed with no cover line).
      if (relay && identified) meta.hookOnly = true
      // r2: a message queued under one of Workspace's own labels ("question") by a pane Workspace identified is shown
      // as that pane's wherever the sender is shown (the hook hand-over's "from", the notice line), not as the label.
      if (identified) meta.source = sender.who
    }
    // A human recovery owns this pane between release and relaunch. New input
    // joins its retained receipts; it must not wake the old provider here.
    if (this.draftInbox.holdsReplacement(id)) return this.draftInbox.submit(id, redactSecrets(text), meta)
    let session = this.sessions.get(id)
    // An ARCHIVED pane wakes on queued input: unarchiving spawns a fresh PTY
    // and fires its resume, then the input parks on the new session until the
    // resumed agent owns the terminal — the same gate as a suspended wake.
    if (!session && this.archivedWaker) {
      const woke = this.archivedWaker(id)
      if (woke) {
        id = woke
        session = this.sessions.get(woke)
        // 451 r4: the message is the wake: never held by the memory gate.
        this.exemptFromMemoryGate(woke)
      }
    }
    if (!session) throw new Error(`no PTY session ${id}`)
    // 529: an archived pane woke under a new PTY id: mark that one too (idempotent).
    if (id !== target) noteLinkDelegation(from?.sessionId, id)
    // 571: the message is the wake, and it asks for its slot BEFORE the inbox decides: a wake the budget defers leaves the
    // pane held, so the message parks as queued for a slot. Woken later, at delivery, it died at the 60 s readiness gate.
    if (session.suspendedUntilReveal && session.pendingAutoCommand && !this.budgetWaiters.has(id)) this.wakeSuspended(id, 'background', { delivery: true })
    // 306: agents never pass a stored secret value to each other (or into any pane HW types into).
    const handle = this.draftInbox.submit(id, redactSecrets(text), meta)
    // Q2 r2 (review 4): the level this message asked for is bound to it, once the inbox has accepted it. Sonnet P1: so is a
    // message that asked none, so a pane already waiting (a no-message wake) ranks as one carrying something.
    this.bindSlotAsk(id, handle, slotPriority ?? null)
    return handle
  }

  /** 531: called only by the trusted top-frame broadcast IPC. No HTTP/MCP route exposes this entry point. */
  queueFounderInput(id: string, text: string): SubmitHandle {
    const session = this.sessions.get(id)
    if (!session) throw new Error('This lead is not running. Open its pane, then send again.')
    if (session.kind !== 'claude' && session.kind !== 'codex') throw new Error('This pane is not an agent lead.')
    this.triggerDeferredAutoCommand(id, true, 'human')
    return this.draftInbox.submit(id, redactSecrets(text), { founder: true, source: 'The user',
      sender: { who: 'The user', user: true }, hookOnly: session.kind === 'claude' })
  }

  /** 531: retry the existing queue without overriding drafts, turns or prompts. RC353 (726): a Claude says whether its
   *  live poll released anything (false: no poll, or a release already out); released is still not delivered, the
   *  receipt decides. Other panes: the inbox pumps, true. */
  retryFounderInput(id: string): boolean {
    if (this.sessions.get(id)?.kind === 'claude') return this.hookWake.forceWake(id)
    this.draftInbox.retryWaiting(id)
    return true
  }

  /** The human clicked the pane's "message waiting" chip. */
  deliverInbox(id: string): number {
    this.humanReleasesSignIn(id)
    return this.draftInbox.deliverNow(id)
  }

  /** 287: the chip's click, answered: delivered, inserted, or held/failed and why (never silent). */
  async deliverInboxChecked(id: string, choice?: DraftChoice): Promise<DeliverNowOutcome> {
    // 373b r2: only a pane with a pending sign-in waits, and only for its mirror to parse what was already printed.
    if (this.signInPending(id)) await this.signInScreenRead(id)
    this.humanReleasesSignIn(id)
    const s = this.sessions.get(id)
    const own = s?.claudeOwnBrief
    if (s?.kind === 'claude' && own) {
      if (!own.ready) return { outcome: 'busy', reason: 'Workspace is still typing this message' }
      const fence = this.writeFence(id, s) // r6: the Enter goes only if nothing was written meanwhile
      await s.screen?.read()
      const owned = await this.agentOwnsPaneForeground(s).catch(() => false)
      // The final await is above: all evidence and Enter share one tick.
      if (this.sessions.get(id) !== s) return { outcome: 'failed', reason: 'the pane closed' }
      const screen = screenBlock(s.screen?.readNow() ?? null)
      const paused = this.turnPauseGate?.(id)
      if (paused) return { outcome: 'held', reason: paused }
      if (own.blocked && own.blocked !== OWN_PASTE_UNCHECKED) return { outcome: 'held', reason: `previous brief is still in the composer (${own.blocked}); check the input before pressing Enter` }
      if (s.claudeOwnBrief !== own || (s.inputRevision ?? 0) !== own.revision || (s.lastHumanActedAt ?? -Infinity) >= own.typedAt)
        return { outcome: 'held', reason: 'the input contains a draft changed since Workspace typed: send or clear it first' }
      if (s.dialog?.current) return { outcome: 'held', reason: 'a dialog is open', dialog: s.dialog.current.label }
      if (this.hookBusySessions.has(id) || !this.claudeLooksIdle(s)) return { outcome: 'held', reason: 'the agent is working' }
      // 595: the same evidence the automatic send uses (whitespace-blind text, or the paste's placeholder).
      if (!owned || !this.agentInputLive(s, Date.now()) || s.screen?.behind || screen.block || !ownLeftoverShown(s.screen?.readNow() ?? null, own))
        return { outcome: 'held', reason: 'the previous brief is still in the composer but its exact text cannot be checked; check the input before pressing Enter' }
      if (this.eraseRevokedCommand(s, own, fence)) return { outcome: 'held', reason: 'that command is no longer wanted: it was erased, not sent' }
      s.claudeOwnBrief = undefined
      try { if (!fence.write('\r')) return { outcome: 'held', reason: 'the input changed while Workspace checked it: check the pane before sending' } } catch { return { outcome: 'failed', reason: 'could not send Enter to the agent' } }
      return { outcome: 'busy', reason: 'Sent the earlier message’s Enter; waiting for the agent to take it. The other messages follow through its next turn.' }
    }
    return this.draftInbox.deliverNowChecked(id, choice)
  }

  /** Waiting messages per pane, for the chip. In-memory; safe to poll. */
  getInboxSnapshot(): Record<string, InboxSnapshotEntry> {
    const snapshot = this.draftInbox.snapshot()
    for (const [id, s] of this.sessions) {
      const own = s.claudeOwnBrief
      if (!own?.ready) continue
      const screen = screenBlock(s.screen?.readNow() ?? null)
      if ((s.inputRevision ?? 0) !== own.revision && !screen.block && !screen.composer.trim()) { s.claudeOwnBrief = undefined; continue }
      // 595: while it is provably Workspace's own text, nothing is asked of the human (Workspace sends it itself).
      const ours = this.ownLeftoverIsOurs(s, own)
      snapshot[id] = { ...snapshot[id], count: (snapshot[id]?.count ?? 0) + 1, oldestAt: own.typedAt,
        reason: ours ? OWN_LEFTOVER_PENDING : 'previous brief is still in the composer; Deliver now sends it only if the input still matches exactly', ...(ours ? { own: true } : {}) }
    }
    return snapshot
  }

  /** When the agent last showed its own turn (see PTYSession.turnSeenAt); undefined if never. */
  agentTurnSeenAt(id: string): number | undefined {
    return this.sessions.get(id)?.turnSeenAt
  }

  getInboxItems(id: string): InboxItem[] {
    return this.draftInbox.waiting(id)
  }

  /** Verified founder relay: the prompts Workspace bound to the human's own Enter (recordHumanPrompt), per pane. */
  private readonly humanPrompts = new HumanPrompts()

  /** Where a prompt submitted in this PTY now is recorded: its logical pane, the PTY, the conversation its hooks are
   *  bound to and that binding's number (hook-wake.ts). Null when any of them is unknown: nothing is recorded or found. */
  private promptSource(pty: string): PromptSource | null {
    const b = this.hookWake.binding(pty)
    let pane: string | undefined
    try { pane = tabStore.findPaneBySessionId?.(pty)?.leaf.id } catch { pane = undefined }
    return b && pane ? { pane, pty, conversation: b.session, generation: b.generation } : null
  }

  /**
   * Verified founder relay: did the human type `quote`, as one or more complete sentences, in the SENDER's own pane
   * during its current conversation? The sender is the pane its token proves (`auth.token`, the agent CLI's own
   * `x-hormesis-pane-token`), never the pane a header claims; a claim that differs is refused. Read from Workspace's own
   * record (human-prompts.ts): the logical pane, its PTY, its conversation and that binding's number must all match, so
   * words typed before a /clear or /resume, in another pane on the same conversation, or typed there by Workspace, all
   * fail. The target must be a Claude pane: only its hook envelope shows the verified words outside the agent's body.
   * A quote, or the human's sentences it matched, that holds a stored secret is refused: nothing is stored or passed on.
   */
  verifyFounderRelay(auth: { token: unknown; claimed?: string | null }, targetId: string, quote: unknown): { ok: true; relay: VerifiedRelay; sender: string } | { ok: false; code: string; error: string } {
    const refuse = (why: RelayRefusal) => ({ ok: false as const, code: `founder-quote-${why}`, error: quoteRefusalText(why) })
    if (!FEATURES.founderTools) return refuse('off') // ALIGN r2: no record is kept in a public build, so nothing can verify
    if (typeof quote !== 'string' || !flat(quote)) return refuse('empty')
    const senderId = sessionForPaneToken(auth.token)
    if (!senderId || (auth.claimed && auth.claimed !== senderId)) return refuse('unauthenticated')
    const who = paneSenderFor(senderId, targetId).who
    if (this.sessions.get(senderId)?.kind !== 'claude' || who === UNIDENTIFIED_CALLER) return refuse('not-a-pane')
    if (senderId === targetId) return refuse('self')
    if (this.sessions.get(targetId)?.kind !== 'claude') return refuse('target-not-claude')
    if (redactSecrets(quote) !== quote) return refuse('secret')
    const found = this.humanPrompts.find(this.promptSource(senderId), quote)
    if (!found.ok) return refuse(found.why)
    if (redactSecrets(found.quote) !== found.quote) return refuse('secret')
    const relay: VerifiedRelay = { quote: found.quote, at: found.at, pane: who, ref: found.ref, ...(found.excerpt ? { excerpt: true as const } : {}), ...(found.later ? { later: found.later } : {}) }
    return { ok: true, relay, sender: senderId }
  }

  /** 582: the pane's own agent read its inbox (workspace.agents.inbox; the route proved the caller by its pane token):
   *  the messages it is handed, out of the queue at once, and the read's verdict once its answer went out or failed. */
  readOwnInbox(id: string): { items: InboxReadItem[]; settle(received: boolean): Promise<void> } {
    const readId = `read-${randomUUID()}`
    const items = this.draftInbox.takeForRead(id, readId)
    return { items, settle: (received) => this.draftInbox.settleRead(id, readId, received) }
  }

  holdInboxForReplacement(id: string, retainedOnly = false, words?: ReplacementWords): ((target: string | null, contextFirst?: boolean) => void) | null {
    if (retainedOnly && !this.draftInbox.holdsReplacement(id)) return null
    return this.draftInbox.holdForReplacement(id, words)
  }

  /**
   * May Workspace type into this pane? (WS-027 r7 → 672b.) Only when the composer state machine knows it clean
   * (composer-state.ts). A key it never saw (one that reached `lastHumanKeyAt` some other way) still counts as a touch.
   */
  private composerTouched(s: PTYSession): boolean {
    if (this.composerOf(s).phase !== 'clean') return true
    return s.lastHumanKeyAt != null && s.lastHumanKeyAt > Math.max(s.composerCleanAt ?? -Infinity, this.composerOf(s).state.lastKeyAt ?? -Infinity)
  }

  /** 672b: the pane's composer state machine, reading the screen with its provider's reader (a pane with no mirror yet
   *  reads NO_SCREEN: no composer, no evidence). */
  private composerOf(s: PTYSession): ComposerTracker<ScreenSnapshot> {
    if (!s.composer) this.attachComposer(s)
    return s.composer!
  }

  /** 672b: give a session its composer state machine, and `draftLikely` as a view of it (a setter for tests). */
  private attachComposer(s: PTYSession): void {
    if (s.composer) return
    const legacy = s.draftLikely
    const view: ComposerView<ScreenSnapshot> = {
      signature: (snap) => s.kind === 'codex' ? codexComposerSignature(snap) : s.kind === 'claude' ? claudeComposerSignature(snap) : null,
      reading: (snap) => s.kind === 'codex' ? codexComposerReading(snap) : s.kind === 'claude' ? claudeComposerReading(snap) : null,
    }
    const tracker = new ComposerTracker<ScreenSnapshot>(view)
    s.composer = tracker
    Object.defineProperty(s, 'draftLikely', {
      configurable: true,
      enumerable: true,
      get: () => tracker.hold() === 'draft',
      set: (v: boolean) => { if (v) tracker.forceDraft(Date.now(), s.screen?.fed ?? 0); else tracker.dropDraft() },
    })
    if (legacy) s.draftLikely = true
  }

  /** 672b: the pane's screen mirror, created on first output, telling the composer state machine about every parsed
   *  chunk (a redraw after the human's last key is the only evidence of what their key did). */
  private screenOf(s: PTYSession): PaneScreen {
    if (s.screen) return s.screen
    const screen = new PaneScreen(s.cols, s.rows)
    screen.onParsed = (seq) => { if (s.screen === screen) this.composerOf(s).parsed(seq, Date.now(), () => screen.readNow()) }
    s.screen = screen
    return screen
  }

  /** 672b r2: Codex's own screen shows a running turn (its live status line over the composer), read from a mirror that
   *  has parsed every chunk. */
  private codexScreenShowsTurn(s: PTYSession): boolean {
    return s.kind === 'codex' && !!s.screen && !s.screen.behind && codexScreenWorking(s.screen.readNow())
  }

  /** 672b r4: the last-moment check before Workspace writes into a Claude or Codex composer. The screen is read once every
   *  byte received so far is parsed. `text`: the composer shows ink (a human draft, a recalled or completed line); a veto
   *  whatever the state machine believes (review R3: a draft painted after a stale "clean"). `unreadable`: a composer the
   *  human has touched is on screen but not as the agent's own empty placeholder (a blank Claude box, a Codex `› ` with
   *  nothing faint): no proof, no write. No composer found at all: no veto from here (the readiness, prompt and dialog checks decide). The
   *  caller writes in the same tick as this returns. */
  private async composerVetoesWrite(id: string, s: PTYSession): Promise<'text' | 'unreadable' | null> {
    if ((s.kind !== 'claude' && s.kind !== 'codex') || !s.screen) return null
    await s.screen.read()
    if (this.sessions.get(id) !== s || !s.screen) return null
    const snap = s.screen.readNow()
    const reading = s.kind === 'codex' ? codexComposerReading(snap) : claudeComposerReading(snap)
    const sign = s.kind === 'codex' ? codexComposerSignature(snap) : claudeComposerSignature(snap)
    // `unreadable` matters only once a human has touched it since it was last known empty (their keys are what could have
    // put text there unseen); an untouched composer drawn blank (an agent build without a placeholder) is no risk.
    const touched = this.composerOf(s).phase !== 'clean'
    const veto = reading === 'text' ? 'text' : touched && sign !== null && reading !== 'empty' ? 'unreadable' : null
    // The state machine learns what the screen showed: a visible draft is asked about; an unprovable composer waits for
    // a fresh empty frame. Either way the retry is not a blind loop on a stale "clean".
    if (veto) {
      this.composerOf(s).noteScreenVeto(veto, Date.now(), s.screen.fed)
      getLogger('pty').info(`[inbox] composer veto: pane ${id} kind=${s.kind} ${veto}`)
    }
    return veto
  }

  /** 672b: Workspace writes into the composer NOW (called right before the write, after every check that could still hold
   *  it untyped), so what the composer shows next is Workspace's own text, never a human draft: a touched composer
   *  released by the countdown or a click is watched, and its echo would read as one. A human draft (`pending`) is never
   *  typed into at all, so it is never reset here; a key during the typing is still the human's. */
  private ownWriteStarts(s: PTYSession): void {
    const t = this.composerOf(s)
    if (t.phase !== 'pending') t.markClean()
  }

  /** 672b: settle the composer state machine against the screen now (time passes; a delivery asks) and say how a message
   *  waits on it. A recall key no redraw answered is released only after the idle countdown, on an empty reading. */
  private composerHold(s: PTYSession, now: number): ComposerHold {
    const t = this.composerOf(s)
    const screen = s.screen && !this.hookBusySessions.has(s.id) ? { behind: s.screen.behind, snap: () => s.screen!.readNow() } : null
    const wait = getIdleRedeliverMsSync()
    t.settle(now, screen, wait > 0 ? wait : INBOX.idleRedeliverDefaultMs)
    return t.hold()
  }

  /** PLAN-CAPACITY-ALERTS `wall`: a reason to park every harness delivery to this pane (new turns paused), or null. */
  private turnPauseGate: ((sessionId: string) => string | null) | null = null
  setTurnPauseGate(gate: ((sessionId: string) => string | null) | null): void { this.turnPauseGate = gate }
  private inboxQuickHold(id: string): QuickHold {
    const s = this.sessions.get(id)
    if (!s) return { hold: false }
    const paused = this.turnPauseGate?.(id) ?? null
    if (paused) return { hold: true, reason: paused, paused: true }
    // 571: no agent to type into yet, and it starts by itself: the message waits here and goes when the slot comes. A
    // memory-only hold is lifted by the message itself (451 r4); the configured budget may still hold it after that.
    if (s.budgetHeld?.memory) this.exemptFromMemoryGate(id)
    if (this.budgetHold(id)) return { hold: true, reason: QUEUED_FOR_SLOT, paused: true }
    if (s.kind === 'antigravity' && antigravityComposer(s.screen?.readNow() ?? null) !== '') return { hold: true, reason: 'Waiting for the Antigravity composer', paused: true }
    // release348 run 5: a Codex start screen its display shows gone no longer holds the pane.
    if (s.kind === 'codex' && s.dialog?.current) this.retireCodexStartScreenOnDisplay(s, Date.now())
    // 230-r2 F4: one of Claude's own screens is up: every message waits for the human's answer, and says so.
    if (s.dialog?.current) {
      const label = s.dialog.current.label
      // 373 r6: a sign-in is not "answered" on its screen: only the human ends it ("I've signed in", Deliver now).
      if (s.dialog.current.kind === 'login') return { hold: true, reason: `${s.kind === 'codex' ? 'Codex' : 'Claude'} asked you to sign in in this pane; once you have, click "I've signed in" on its Needs-you item, or Deliver now`, paused: true, dialog: label }
      return { hold: true, reason: `${s.kind === 'codex' ? 'Codex' : 'Claude'} is showing its "${label}" screen in this pane, and typing would pick that screen's default; it is delivered once someone answers it there`, paused: true, dialog: label }
    }
    // 278 r3: a prompt is up (a permission, a question, plan approval): typing and the Enter would answer it. Held like a
    // dialog — a click cannot pass it either; the human answers it there, and a Claude hook boundary after that hands
    // the message over.
    const prompt = this.claudePromptMatch(id, s)
    if (prompt) {
      // 287: the rule and the screen row that hold it ride along, so a false hold names itself (inbox, chip).
      if (s.lastPromptHoldLine !== prompt.line) {
        s.lastPromptHoldLine = prompt.line
        getLogger('pty').info(`[inbox] ${id} held by a prompt: rule ${prompt.rule}, row ${JSON.stringify(prompt.line)}`)
      }
      return { hold: true, reason: 'Claude is showing a prompt in this pane (a permission, a question or a plan to approve), and typing would answer it; it is delivered once someone answers it there', paused: true, dialog: 'answer a prompt', prompt }
    }
    s.lastPromptHoldLine = undefined
    // 595 (founder, 7 Nov): Workspace's own typed leftover is never a human draft. While the composer provably holds only
    // it, Workspace sends it itself (ownLeftoverCheck) and nothing waits on the human; changed since, it is the human's.
    if (s.claudeOwnBrief?.ready) {
      if (this.ownLeftoverIsOurs(s, s.claudeOwnBrief)) return { hold: true, paused: true, own: true, reason: OWN_LEFTOVER_PENDING }
      return this.draftHold(s, { hold: true, draft: true, reason: 'previous brief is still in the composer and was changed since Workspace typed it; send or clear it' })
    }
    // 532 item 7 (LeadSeeker, ToneHill, 29 Oct): a brief for a Codex still starting (its startup banner up) failed after
    // the readiness gate's 60 s (504) on a loaded machine. It waits in the inbox instead (its sender hears "parked") and
    // goes once the start is done. Bounded: past CODEX_START_HOLD_MS the gate's own wait decides, and a failure there
    // releases the queue (draft-inbox `neverTyped`).
    if (this.codexStarting(s) && Date.now() - (s.codexBoot?.since ?? s.spawnedAt) < CODEX_START_HOLD_MS) return { hold: true, reason: this.codexStartingReason(s), paused: true }
    // 595: a Codex pane is typed into only at its idle prompt. Typed into a running turn, a brief sat in the composer
    // unsent ("Codex did not take it on Enter") and every later message parked behind it; typed into the session picker
    // (a pane with no recorded conversation, 445) it was lost. A running turn lifts by itself when it ends.
    if (s.kind === 'codex') {
      const state = this.codexStateOf(s, Date.now())
      if (state === 'blocked') return { hold: true, reason: CODEX_BLOCKED_HOLD, paused: true, dialog: ANSWER_A_PROMPT }
      if (s.codexPickerLaunch && !s.codexTurnObserved && s.codexPromptHookAt === undefined && !tabStore.findPaneBySessionId?.(id)?.leaf.codexSessionId) {
        return { hold: true, reason: CODEX_PICKER_HOLD, paused: true, dialog: 'Codex session picker' }
      }
      // Paused: no countdown. The human's own click still types it (Codex holds it until the turn ends; 532 sends it).
      // 672b (founder, 25 Nov: "9 messages waiting · your draft is in the composer" on a working Codex showing only its
      // placeholder): mid-turn nothing is ASKED, whatever the composer holds: a working Codex takes no typed message, so
      // they wait quietly for the turn end and the question, if any, comes then. A click still never types beside the
      // human's text or an unanswered recall (`draftQuiet`). r2 (review #3): a turn the SCREEN shows (Codex's live
      // `• Working (… • esc to interrupt)` line over the composer) is mid-turn too, when the hook or rollout is late.
      if (state === 'working' || this.codexScreenShowsTurn(s)) {
        const held = this.composerHold(s, Date.now())
        return held === 'draft' || held === 'blocked'
          ? { hold: true, reason: CODEX_WORKING_DRAFT_HOLD, paused: true, draftQuiet: true }
          : { hold: true, reason: CODEX_WORKING_HOLD, paused: true }
      }
    }
    // 672b: the composer state machine decides (composer-state.ts, docs/composer-state.md). Claude's and Codex's own
    // faint text (a placeholder, a queued hint, a suggestion) is an empty composer; a redraw after the human's last key is
    // the only evidence of what it did; text they typed is never released by time.
    const held = this.composerHold(s, Date.now())
    if (held === 'draft') return this.draftHold(s, { hold: true, reason: 'someone is writing in this pane (a draft is in its composer), so nothing is typed until they send or clear it', draft: true })
    if (held === 'blocked') return { hold: true, reason: RECALL_UNSEEN_HOLD, paused: true, draftQuiet: true }
    if (!this.composerTouched(s)) return { hold: false }
    // r3 (asymmetric safety): where Workspace can read the composer (Claude, Codex), no automatic write without seeing it
    // empty: the hold is paused (no idle countdown); the composer state machine releases it on two empty readings, and
    // the human's own click may send it (the keys prove no text of theirs is there). Other panes keep the countdown.
    if (held === 'quiet' && (s.kind === 'claude' || s.kind === 'codex')) return { hold: true, reason: COMPOSER_SETTLING_HOLD, paused: true }
    return { hold: true, reason: 'someone has used this pane since Workspace last delivered to it; it is delivered once the pane has been idle for a while' }
  }


  /** 595: a draft hold, logged once per hold with the pane kind and cause, so the chip can be counted per day
   *  (`grep '\[inbox\] draft hold'` in main.log). */
  private draftHold(s: PTYSession, hold: Extract<QuickHold, { hold: true }>): QuickHold {
    // One line per draft (its first text key) or per changed own brief: an Enter or arrow later is the same hold.
    const since = s.claudeOwnBrief?.ready ? s.claudeOwnBrief.typedAt : (s.draftStartedAt ?? s.lastHumanKeyAt ?? 0)
    if ((s.draftHoldLoggedAt ?? -Infinity) < since) {
      s.draftHoldLoggedAt = Date.now()
      getLogger('pty').info(`[inbox] draft hold: pane ${s.id} kind=${s.kind} cause=${s.claudeOwnBrief?.ready ? 'own-brief-changed' : 'human-keys'}`)
    }
    return hold
  }

  /** 595: Workspace's own typed Claude brief is still provably the only thing in the composer: its typing went right as
   *  far as the screen could show (the one recorded `blocked` reason is a long paste, which the placeholder check below
   *  covers), and no byte reached the pane since. */
  private ownLeftoverIsOurs(s: PTYSession, own: NonNullable<PTYSession['claudeOwnBrief']>): boolean {
    if (own.blocked && own.blocked !== OWN_PASTE_UNCHECKED) return false
    return (s.inputRevision ?? 0) === own.revision && (s.lastHumanActedAt ?? -Infinity) < own.typedAt
  }

  /**
   * 595 (founder, 7 Nov: "draft in composer … I keep having this problem"): Workspace typed a brief into a Claude pane and
   * its Enter was withheld (a prompt came up, the composer was not yet shown, input did not settle). That text is
   * Workspace's, not a draft: once the agent is idle at its composer, the composer still provably holds only that text
   * (no byte since, the screen shows it) and no prompt or screen is up, Workspace presses the Enter itself, as the
   * chip's click did (568). Checked every OWN_LEFTOVER_CHECK_MS for up to OWN_LEFTOVER_MAX_MS; a change by the human ends
   * it (the text is theirs then). Never a second paste; one Enter, written in the tick of the last check.
   */
  private scheduleOwnLeftover(id: string): void {
    const s = this.sessions.get(id)
    if (!s || s.kind !== 'claude' || s.ownLeftoverTimer || !s.claudeOwnBrief?.ready) return
    const t = setTimeout(() => { s.ownLeftoverTimer = undefined; void this.ownLeftoverCheck(id, s).catch(() => {}) }, OWN_LEFTOVER_CHECK_MS)
    ;(t as { unref?: () => void }).unref?.()
    s.ownLeftoverTimer = t
  }

  private async ownLeftoverCheck(id: string, s: PTYSession): Promise<void> {
    const own = s.claudeOwnBrief
    if (this.sessions.get(id) !== s || !own?.ready) return
    if (!this.ownLeftoverIsOurs(s, own)) return // the human's now: the draft rules apply
    if (Date.now() - own.typedAt > OWN_LEFTOVER_MAX_MS) return // the chip's click (568) still sends it
    const again = () => this.scheduleOwnLeftover(id)
    if (this.turnPauseGate?.(id) || s.dialog?.current || this.hookBusySessions.has(id)) return again()
    const fence = this.writeFence(id, s) // r6
    await s.screen?.read()
    const owned = await this.agentOwnsPaneForeground(s).catch(() => false)
    // The last await is above: the evidence and the Enter share one tick.
    if (this.sessions.get(id) !== s || s.claudeOwnBrief !== own) return
    if (!this.ownLeftoverIsOurs(s, own)) return
    if (this.turnPauseGate?.(id) || s.dialog?.current || this.hookBusySessions.has(id) || !this.claudeLooksIdle(s)) return again()
    if (!owned || !this.agentInputLive(s, Date.now()) || !s.screen || s.screen.behind) return again()
    if (!ownLeftoverShown(s.screen.readNow(), own)) return again()
    if (this.eraseRevokedCommand(s, own, fence)) { this.draftInbox.retryWaiting(id); return }
    s.claudeOwnBrief = undefined
    try { if (!fence.write('\r')) return } catch { return }
    getLogger('pty').info(`[inbox] own leftover sent: pane ${id} (Workspace's brief typed ${Math.round((Date.now() - own.typedAt) / 1000)} s ago, Enter withheld then)`)
    this.draftInbox.retryWaiting(id)
  }

  /** 725: the saved entry is a command no longer wanted (an automatic `/clear` switched off since its paste): Ctrl-U
   *  erases it instead of the Enter. Called in the tick of that Enter, after the entry is proved still on screen. */
  private eraseRevokedCommand(s: PTYSession, own: NonNullable<PTYSession['claudeOwnBrief']>, fence: { write(data: string): boolean }): boolean {
    let wanted = true
    try { wanted = own.wanted?.() !== false } catch { /* a broken check drops nothing */ }
    if (wanted) return false
    s.claudeOwnBrief = undefined
    try { fence.write('\x15') } catch { /* the pane is gone: nothing to erase */ }
    return true
  }

  /** 278 r3: a Claude pane is waiting on a prompt: its Notification hook said blocked, or its screen shows a numbered
   *  select or a prompt footer. The screen counts as well as the hook: the hook lags the paint by 6–10 s (measured).
   *  287: says which (`hook`, or promptMatch's rule) and the matched screen row. */
  private claudePromptMatch(id: string, s: PTYSession): PromptMatch | { rule: 'hook'; line: string } | null {
    if (s.kind !== 'claude') return null
    if (this.hookBusySessions.has(id)) return { rule: 'hook', line: "Claude's Notification hook reported a prompt (no screen row)" }
    return s.screen != null ? promptMatch(s.screen.readNow()) : null
  }

  /** 287 r2 (N1): this key answers a prompt holding this Claude pane (hook or screen), not the composer behind it. One
   *  key only — Enter, Esc, a digit, or ↑/↓ moving its select; a paste (even with a newline) is never an answer. */
  private answersPrompt(id: string, s: PTYSession, data: string): boolean {
    if (s.kind !== 'claude' || !PROMPT_ANSWER_KEY.test(data)) return false
    if (!this.claudePromptMatch(id, s)) return false
    // A digit or an arrow in a real composer is text or history recall: an answer only where no composer holds the cursor.
    if (/^[0-9]$|^\x1b[[O][AB]$/.test(data)) return s.screen != null && !composerHoldsCursor(s.screen.readNow())
    return true
  }

  /** 278 r3: why Claude's screen does not allow typing a brief now (a prompt, or no composer holding the cursor), or
   *  null with the composer's current text. Not a Claude pane: never blocks (null, ''). */
  private async claudeComposerBlock(id: string, s: PTYSession): Promise<{ block: string | null; composer: string }> {
    if (s.kind === 'antigravity') {
      const composer = antigravityComposer(s.screen ? await s.screen.read() : null)
      return { block: composer === '' ? null : 'Antigravity composer is not empty and ready', composer: composer ?? '' }
    }
    if (s.kind !== 'claude') return { block: null, composer: '' }
    if (this.hookBusySessions.has(id)) return { block: 'its hook reports it is waiting on a prompt', composer: '' }
    return screenBlock(s.screen ? await s.screen.read() : null)
  }

  /** 278 r3, FAIL CLOSED: the Enter after a brief is pressed only on positive evidence, read twice ENTER_CONFIRM_GAP_MS
   *  apart, that Claude's normal composer is the active input and shows the brief, with no prompt on screen and no
   *  blocked hook. A prompt withholds at once; a composer not (yet) showing the brief is re-read until
   *  ENTER_COMPOSER_WAIT_MS. Returns why the Enter is withheld, 'stopped' when the pane closed or a human keyed, or null
   *  — and then the caller writes the Enter without yielding. */
  private async claudeEnterWithheld(id: string, s: PTYSession, body: string, before: string, guard?: DeliveryGuard): Promise<'prompt' | 'no-composer' | 'stopped' | null> {
    const deadline = Date.now() + ENTER_COMPOSER_WAIT_MS
    let seen = false
    for (;;) {
      if (this.hookBusySessions.has(id)) return 'prompt'
      const verdict = composerShowsBrief(s.screen ? await s.screen.read() : null, body, before)
      if (this.sessions.get(id) !== s || this.humanKeyedDuring(s, guard)) return 'stopped'
      if (this.hookBusySessions.has(id)) return 'prompt'
      if (verdict.ok && seen) return null
      if (!verdict.ok && (verdict.why === 'prompt' || Date.now() >= deadline)) {
        getLogger('pty').info(`typeSubmit ${id}: Enter withheld, ${verdict.why}: ${verdict.detail}`)
        return verdict.why === 'prompt' ? 'prompt' : 'no-composer'
      }
      seen = verdict.ok
      await delay(seen ? ENTER_CONFIRM_GAP_MS : ENTER_RECHECK_POLL_MS)
    }
  }

  /** 222: when the human last typed text or pressed Enter in this pane. */
  humanKeyAt(id: string): number | undefined {
    return this.sessions.get(id)?.lastHumanTypedAt
  }

  /** r8 #2: the stamps behind the idle countdown. */
  private inboxQuiet(id: string): PaneQuiet | undefined {
    const s = this.sessions.get(id)
    if (!s) return undefined
    return { lastKeyAt: s.lastHumanKeyAt ?? 0, lastOutputAt: s.lastAgentOutputAt ?? 0, lastHoverAt: s.lastHoverAt ?? 0 }
  }

  /** Only a proved prompt start consumes human Enter evidence, never draft keys or an ordinary Stop. */
  private noteHumanReplyTurn(session: PTYSession): void {
    const at = session.replyHumanSubmitAt
    if (at == null) return
    if ((session.lastBriefTypedAt ?? -Infinity) >= at) { session.replyHumanSubmitAt = undefined; return } // an agent delivery started this turn
    if (session.kind === 'codex') { this.refreshCodexTurnEvidence(Date.now(), session.id); return }
    session.replyHumanSubmitAt = undefined
    const leaf = tabStore.findPaneBySessionId?.(session.id)?.leaf
    void autoReplies()?.humanStarted({ sessionId: session.id, paneId: leaf?.id })
  }

  /** r8 #1: a turn boundary (Stop, UserPromptSubmit, Interrupt) after the
   *  human's Enter: their line was sent, the composer is empty. */
  private confirmSubmit(session: PTYSession): void {
    const at = session.submitPendingAt
    if (at == null) return
    const now = Date.now()
    if (now - at < 300) return
    session.submitPendingAt = undefined
    // 672b: the composer is clean only if that Enter was still a send when the boundary came: no key after it, and no
    // redraw since showing text (an Enter that picked from a popup leaves text: it stays the human's).
    const sent = this.composerOf(session).confirmSend(now)
    if (sent) session.composerCleanAt = now
    // The login-intercept tracker is known again, unless the human already started the next line.
    if ((session.lastHumanKeyAt ?? -Infinity) <= at) {
      session.composerLine = ''
      // Verified relay r3: empty of what came before that Enter, and only when the composer's own reading confirms the
      // send (an Enter that picked from a popup leaves text). A Workspace write after the Enter keeps the fence up.
      if (sent) relayComposerEmpty(session, session.submitPendingWsSeq ?? 0)
    }
  }

  /** r8 #2: the human hovered the pane — the chip's countdown starts over. */
  touchInbox(id: string): void {
    const s = this.sessions.get(id)
    if (s) s.lastHoverAt = Date.now()
  }

  /** 480: is there an unsent human draft in this pane's composer? `true`: the human typed text since their last send or
   *  clear (`draftLikely`). `false` ONLY when the composer is untouched since it was last known clean (`composerTouched`:
   *  a real key press, never xterm's own focus or query replies). Anything else is `undefined`, unknown, and never an empty
   *  composer: an Up-arrow can recall history into it and Ctrl-U clears one line of a multiline draft (r2, review). Also
   *  undefined when there is no such PTY. */
  composerDraft(id: string): boolean | undefined {
    const s = this.sessions.get(id)
    if (!s) return undefined
    if (this.composerHold(s, Date.now()) === 'draft') return true
    return this.composerTouched(s) ? undefined : false
  }

  /** 327: messages for this pane not yet delivered (waiting, released to a wake, or handed to a hook unconfirmed). */
  inboxPending(id: string): number {
    return this.draftInbox.pending(id)
  }

  /** RC353 (726): this pane's messages not yet settled, by id and source (what `inboxPending` counts). */
  inboxPendingItems(id: string): Array<{ id: string; source?: string }> {
    return this.draftInbox.pendingItems(id)
  }

  /** RC353 r3 (726): of the messages `ids`, the first delivered for certain (submitted, or a hook/wake/read receipt) and
   *  the first left typed with no Enter, at or after `since`. */
  inboxOutcome(id: string, ids: Iterable<string>, since: number): { deliveredAt?: number; pastedAt?: number } {
    return this.draftInbox.outcomeOf(id, ids, since)
  }

  /** r8 #2: the human chose "Keep parked". */
  keepInboxParked(id: string): number {
    return this.draftInbox.keepParked(id)
  }

  /** 630: full queued bytes for the archive mutation's durable history. */
  inboxArchiveHistory(id: string): import('./draft-inbox').SerialInboxItem[] | null {
    return this.draftInbox.archiveHistory(id)
  }

  /** K1 r2: the Claude session this pane's hooks are bound to (HookWake's F1 binding), if any: the conversation a hook or
   *  wake of this pane hands its messages to now. */
  hookSessionOf(id: string): string | undefined {
    return this.hookWake.session(id)
  }

  /** K1 r3 (review r1 item 2): every PTY whose hooks are bound to this Claude session: more than one, and no message
   *  bound to that conversation can say which pane reads it. */
  hookSessionsBoundTo(session: string): string[] {
    return [...this.sessions.keys()].filter((id) => this.hookWake.session(id) === session)
  }

  /** K1 r3: the human's last text or Enter typed into this PTY (`lastHumanTypedAt`; navigation and terminal reports are
   *  not), if any. */
  humanTypedAt(id: string): number | undefined {
    return this.sessions.get(id)?.lastHumanTypedAt
  }

  /** 524: take a waiting message back before it reaches the agent (who may ask is the caller's check). */
  withdrawInboxItem(id: string, match: { itemId?: string; interactionId?: string }, by: InboxWithdrawer): InboxWithdrawResult {
    return this.draftInbox.withdraw(id, match, by)
  }

  /** The inbox's delivery, recording the composer as clean again when a relay
   *  went in and was submitted with no key pressed since it started. */
  private async deliverFromInbox(id: string, text: string, guard: DeliveryGuard): Promise<TypeSubmitResult> {
    let result = await this.typeSubmitGuarded(id, text, guard)
    const s = this.sessions.get(id)
    // 672b r4: an unconfirmed delivery says whether an Enter was actually written (review R3: "inserted, Enter not sent"
    // while the PTY had recorded one).
    if (s && result.typed && !result.submitted && result.typedAt !== undefined && (s.workspaceEnterAt ?? -Infinity) >= result.typedAt) result = { ...result, enterWritten: true }
    if (s && result.submitted && !result.leftInComposer && (s.lastHumanKeyAt ?? -Infinity) < guard.requestedAt) {
      s.composerCleanAt = Date.now()
      this.composerOf(s).markClean()
      s.composerLine = ''
      relayComposerEmpty(s, s.workspaceWriteSeq ?? 0)
    }
    if (s?.kind === 'claude' && s.claudeOwnBrief) {
      if (result.typed && !result.submitted && !result.leftInComposer) { s.claudeOwnBrief.ready = true; this.scheduleOwnLeftover(id) }
      else s.claudeOwnBrief = undefined
    }
    // 532 item 8: a Codex brief typed without a confirmed submit is Workspace's own text in the composer. Remember exactly
    // what, and the input revision right after our last write, so the inbox can send it itself once the turn ends.
    if (s?.kind === 'codex') {
      s.codexOwnBrief = result.typed && !result.submitted
        ? { text, typedAt: result.typedAt ?? guard.requestedAt, revision: s.inputRevision ?? 0, ...(ownBriefBlocked(result) ? { blocked: ownBriefBlocked(result) } : {}) }
        : undefined
    }
    return result
  }

  /** 532 item 8: Workspace's own typed Codex brief, sent by Workspace once its composer provably still holds exactly that
   *  text and Codex is at its first prompt or its turn has ended (ownBriefVerdict). Its Enter is confirmed like
   *  typeSubmit's: the rollout prompt or Codex's UserPromptSubmit hook. One Enter at most: the record is spent before the key is written. */
  private async submitOwnCodexBrief(id: string, claim: SerialInboxItem): Promise<OwnBriefOutcome> {
    const s = this.sessions.get(id)
    if (!s || s.kind !== 'codex') return { kind: 'wait', why: 'the pane is gone' }
    // The verdict from the pane as it is NOW, synchronously: no await between this read and what the caller does with it.
    const verdictNow = (owned: boolean): ReturnType<typeof ownBriefVerdict> => {
      // 538: the durable cancellation is checked after the final await, in the same tick as Enter.
      if (claim.interactionId && this.serialInboxPersistence?.isWithdrawn) {
        try {
          if (this.serialInboxPersistence.isWithdrawn(claim.interactionId)) return { act: 'wait', why: 'its receipt was withdrawn or is unavailable' }
        } catch { return { act: 'wait', why: 'its receipt could not be checked' } }
      }
      const now = Date.now()
      const state = this.codexStateOf(s, now)
      // The turn's end and start: the rollout's when its idle evidence is newer than the typing (codexStateOf's own
      // rule), else Codex's hooks (its last Stop, its last UserPromptSubmit).
      const e = s.codexTurnEvidence
      const rollout = e?.state === 'idle' && e.at > Math.max(s.lastHumanInputAt ?? 0, s.lastBriefTypedAt ?? 0) ? e : undefined
      // A synthetic working state from our own paste is not a turn. Require positive boot readiness,
      // a fresh (not resumed) launch and no actual turn evidence; re-read after every awaited probe.
      const firstPrompt = s.codexBoot?.phase === 'up' && !s.codexBoot.exited && !s.launchIsResume &&
        s.turnSeenAt === undefined && s.codexPromptHookAt === undefined && !s.codexTurnObserved && !s.codexTurnEvidence &&
        !this.codexWaitingTools.get(id)?.size && (s.codexOwnBrief?.typedAt ?? 0) >= (s.agentStartedAt ?? s.spawnedAt)
      return ownBriefVerdict(claim.text, {
        firstPrompt,
        typed: s.codexOwnBrief, revision: s.inputRevision ?? 0, lastHumanInputAt: s.lastHumanActedAt, composerClearedAt: s.codexComposerClearedAt,
        state, idleAt: state !== 'idle' ? undefined : rollout ? rollout.at : s.codexIdleHookAt,
        turnStartedAt: rollout ? rollout.startedAt : s.codexPromptHookAt, dialog: !!s.dialog?.current,
        inputLive: owned && this.agentInputLive(s, now),
      }, now)
    }
    // R2 (Kip's review, X2): the foreground lookup is the LAST await; the turn state, its evidence and the composer are read
    // after it, in the tick that acts. A cheap pre-read first, so a running turn costs no foreground lookup.
    const read = async (): Promise<ReturnType<typeof ownBriefVerdict>> => {
      const pre = verdictNow(true)
      if (pre.act !== 'send') return pre
      const owned = await this.agentOwnsPaneForeground(s).catch(() => false)
      return verdictNow(owned)
    }
    const first = await read()
    if (this.sessions.get(id) !== s) return { kind: 'wait', why: 'the pane is gone' }
    if (first.act !== 'send') return first.act === 'wait' ? { kind: 'wait', why: first.why } : { kind: 'edited', why: first.why }
    const leaf = tabStore.findPaneBySessionId?.(id)?.leaf
    const body = sanitizePasteBody(claim.text)
    const receipt = await watchCodexLaunchReceipt({
      paneId: id, cwd: leaf?.cwd ?? s.cwd, sinceMs: s.agentStartedAt ?? s.spawnedAt, text: body,
      target: leaf?.codexSessionId ? { codexSessionId: leaf.codexSessionId, rolloutPath: leaf.codexRolloutPath } : undefined,
      claimedElsewhere: conversationId => (tabStore.listActiveAgentPanes?.() ?? []).some(p => p.sessionId !== id && p.codexSessionId === conversationId),
    }).catch(() => null)
    if (!receipt) return { kind: 'wait', why: 'its receipt could not be set up' }
    try {
      // The receipt's setup awaited IO: the pane may have changed since. The foreground lookup is the last await; the
      // verdict is read after it, and the Enter is written in that same tick (R2).
      const pre = verdictNow(true)
      if (pre.act !== 'send') return pre.act === 'wait' ? { kind: 'wait', why: pre.why } : { kind: 'edited', why: pre.why }
      const fence = this.writeFence(id, s) // r6
      const owned = await this.agentOwnsPaneForeground(s).catch(() => false)
      if (this.sessions.get(id) !== s) return { kind: 'wait', why: 'the pane is gone' }
      const again = verdictNow(owned)
      if (again.act !== 'send') return again.act === 'wait' ? { kind: 'wait', why: again.why } : { kind: 'edited', why: again.why }
      const enterAt = Date.now()
      s.codexOwnBrief = undefined
      s.lastBriefTypedAt = enterAt
      receipt.setTypedAt(enterAt)
      try { if (!fence.write('\r')) return { kind: 'edited', why: 'the input changed while Workspace checked the pane' } } catch { return { kind: 'failed', why: 'its Enter could not be written to the pane' } }
      if (!(await this.waitForWriteDrain(id, s, 1))) return { kind: 'failed', why: 'Codex did not read the Enter Workspace pressed after the turn ended' }
      const hookTook = (): boolean => (s.codexPromptHookAt ?? -Infinity) >= enterAt
      const confirming = receipt.confirm(body, { timeoutMs: CODEX_SUBMIT_CONFIRM_MS })
      const raced = await Promise.race([confirming, this.untilCodexHookTook(s, hookTook, CODEX_SUBMIT_CONFIRM_MS)])
      const proof = raced?.status === 'timeout' ? await confirming : raced
      if (proof?.status === 'confirmed' || hookTook()) { s.briefFailure = undefined; return { kind: 'submitted' } }
      return { kind: 'failed', why: 'Workspace pressed Enter on it after the Codex turn ended, but Codex showed no sign of taking it' }
    } finally { receipt.dispose() }
  }

  /**
   * A Claude hook boundary in this pane (WS-027 r7): hand over every waiting
   * message as out-of-band context instead of typing it. The composer is never
   * touched. Main-thread hooks only (a subagent's context is not the pane's
   * agent). Returns what the hook prints, or null.
   *
   * 277: with it a one-line `systemMessage` the human sees in the pane (who wrote, marked as delivered to the agent);
   * at a Stop, a reminder (`decision: block`) when messages were handed over mid-turn and the turn ends without another
   * reminder having consumed that batch; and the wake state (a tool = mid-turn; a Stop = idle unless it continues).
   */
  takeInboxForHook(paneId: string, event: 'PostToolUse' | 'Stop', opts: { subagent?: boolean; stopHookActive?: boolean; caller?: HookCaller; transcriptPath?: unknown } = {}): HookHandover | null {
    const s = this.sessions.get(paneId)
    if (!s || s.kind !== 'claude') return null
    // r2 F1: a hook from another Claude session (a nested `claude -p` the agent runs in this pane inherits its pane id)
    // takes nothing and says nothing about this pane's turn.
    if (!this.hookFromPane(paneId, event, opts.caller)) return null
    if (event === 'PostToolUse') this.hookWake.turnActivity(paneId) // a subagent's tool too: the pane's turn is running
    if (opts.subagent) return null
    s.turnSeenAt = Date.now() // before the take: a stale restart "continue" is withdrawn, not handed over
    // 327: provisional until the transcript shows the envelope (or, with no transcript, the reply reached the hook).
    const handoverId = randomUUID()
    // 437 r10: handing the inbox over is a privilege, checked here, synchronously with the dequeue: only THIS hook's own
    // proof (a passed identity read or an own decision of its arrival), in the pane's current generation. Anything else
    // (no proof, a stale or older-lifecycle proof, an empty-inbox arrival that read nothing) takes nothing: the
    // messages stay for a verified hook. Filing the turn (above) needs no proof; the bound session id grants no handover.
    const proved = this.hookProved(paneId, opts.caller)
    // K1 r2: the hook's session id (the pane's bound session: hookFromPane checked it) says which conversation this hook
    // hands messages to; a message bound to another conversation is never taken here.
    const session = opts.caller?.sessionId !== undefined && opts.caller.sessionId === this.hookWake.session(paneId) ? opts.caller.sessionId : undefined
    const taken = proved ? this.draftInbox.takeForHook(paneId, event, handoverId, { session }) : []
    let out: HookHandover | null = null
    if (taken.length) {
      const { context, token } = hookHandover(event, taken)
      out = { additionalContext: context, systemMessage: hookNotice(taken), handoverId }
      // The payload's transcript_path (untrusted: only an absolute .jsonl is ever read), else the one the pane's poll named.
      const path = typeof opts.transcriptPath === 'string' && opts.transcriptPath.length <= 4096 ? opts.transcriptPath : undefined
      this.hookReceipts.begin(paneId, handoverId, token, path ?? this.hookWake.transcriptPath(paneId))
    }
    if (event === 'Stop') {
      const handed = this.midTurnHanded.get(paneId)
      this.midTurnHanded.delete(paneId)
      // Deleting this handed batch above is the loop guard: one reminder per batch. Claude's stop_hook_active
      // may already be true from the async agent wake, before this batch arrived. It must not suppress this reminder.
      // additionalContext is hook feedback, avoiding the hook-error presentation of decision:block.
      if (!out && proved && handed?.length) out = { additionalContext: stopReminder(handed.length, handed) }
      this.hookWake.turnEnded(paneId, out !== null)
      // 701c: messages handed back here continue Claude with no prompt hook: a wake's rule.
      if (out) s.reportFloor = s.reportWorkFloor = s.programStatus?.rootSeq ?? 0
    } else if (taken.length) {
      this.midTurnHanded.set(paneId, [...(this.midTurnHanded.get(paneId) ?? []), ...taken.map(t => t.founder ? { founder: true as const } : t.source ?? UNIDENTIFIED_CALLER)])
    }
    // F4: a wake Claude handed to the model mid-turn (no UserPromptSubmit of its own): its line, in this same turn.
    const due = this.noticeDue.get(paneId)
    if (due) {
      this.noticeDue.delete(paneId)
      out = { ...out, systemMessage: out?.systemMessage ? `${due}\n${out.systemMessage}` : due }
    }
    return out
  }

  /** 277: the agent's UserPromptSubmit hook — a turn starts (the human's Enter, a typed delivery, or a wake). No wake
   *  may be released into it on its own, and the human's line was sent (r8 #1: the composer is clean). r2 F4: a woken
   *  turn shows the human its ✉ line here, at its start. */
  noteTurnStart(paneId: string, caller?: HookCaller, prompt?: string): { systemMessage?: string } | null {
    const s = this.sessions.get(paneId)
    if (!s || s.kind !== 'claude' || !this.hookFromPane(paneId, 'UserPromptSubmit', caller)) return null
    this.noteHookSeen(paneId)
    this.recordHumanPrompt(paneId, s, prompt, caller)
    s.claudeOwnBrief = undefined
    s.turnSeenAt = Date.now()
    noteWork(s, s.turnSeenAt)
    s.reportFloor = s.programStatus?.rootSeq ?? 0
    this.confirmSubmit(s)
    const flight = this.wakeNotices.get(paneId)
    if (flight && !flight.shown) s.replyHumanSubmitAt = undefined // this new turn is the known inbox wake, not a pending Enter
    else if (s.replyHumanSubmitAt != null) this.noteHumanReplyTurn(s)
    this.hookWake.turnStarted(paneId)
    if (flight && !flight.shown) { flight.shown = true; return { systemMessage: flight.text } }
    const due = this.noticeDue.get(paneId)
    if (due) { this.noticeDue.delete(paneId); return { systemMessage: due } }
    return null
  }

  /**
   * Verified founder relay: is this turn's prompt the HUMAN's? Only when it is bound to the human's own Enter in this
   * pane (`humanPromptEnter`, read once: this turn start spends it) and nothing could have come between them:
   *  - it is the NEXT turn start after that Enter, within HUMAN_PROMPT_SUBMIT_WINDOW_MS (a prompt Claude queued behind a
   *    running turn starts later and is not recorded), and no second Enter came meanwhile (`twice`);
   *  - Workspace wrote nothing into the pane since the Enter (`workspaceWriteSeq`), no brief of its own sits in the
   *    composer (`claudeOwnBrief`) and this is no wake it released;
   *  - the pane's conversation binding is the one at the Enter, and the hook's own session is that conversation.
   * The text Workspace typed for other agents is refused again by content (human-prompts.ts). A turn after a human Enter
   * that fails any of this is kept with no text: it still counts as a later prompt for a relay of an earlier one.
   * Anything unsure records nothing, so a later quote is refused: a refused relay costs a fallback, a false one consent.
   */
  /** Verified relay r3: at the human's Enter, read what Claude's composer shows (every byte received so far parsed, none
   *  after the Enter), with the human's pastes expanded. Unknown when Workspace wrote into the pane since the composer was
   *  last known empty, when a paste could not be kept, or when the screen proves nothing (composerSubmission). */
  private readHumanSubmission(s: PTYSession, enter: NonNullable<PTYSession['humanPromptEnter']>): void {
    const rc = s.relayComposer
    if ((s.workspaceWriteSeq ?? 0) !== (rc?.wsSeq ?? 0) || rc?.over || s.screen === null) { enter.shown = null; return }
    const pastes = [...(rc?.pastes ?? [])]
    // r4: readFrozen captures every cell in the tick the Enter's bytes are parsed: a redraw parsed later (before this
    // continuation runs) cannot add Claude's faint text to what the human is said to have seen.
    this.screenOf(s).readFrozen().then(
      (snap) => { const r = composerSubmission(snap, pastes); enter.shown = r.ok ? r.shown : null },
      () => { enter.shown = null },
    )
  }

  private recordHumanPrompt(paneId: string, s: PTYSession, prompt: string | undefined, caller?: HookCaller): void {
    const enter = s.humanPromptEnter
    s.humanPromptEnter = undefined
    if (!FEATURES.founderTools) return // ALIGN r2: a public build keeps no prompt text (no verified relay)
    if (!enter) return
    const src = this.promptSource(paneId)
    if (!src) return
    const now = Date.now()
    const flight = this.wakeNotices.get(paneId)
    const bound = !enter.twice
      && now - enter.at <= HUMAN_PROMPT_SUBMIT_WINDOW_MS
      && (s.workspaceWriteSeq ?? 0) === enter.wsSeq
      && !(flight && !flight.shown) && !s.claudeOwnBrief
      && enter.session === src.conversation && enter.generation === src.generation
      && (!caller?.sessionId || caller.sessionId === src.conversation)
      && typeof prompt === 'string' && !!prompt.trim()
      && !!enter.shown && composerShows(enter.shown, unwrapPastedContent(prompt as string))
    if (!(bound && this.humanPrompts.record(src, unwrapPastedContent(prompt as string), now))) this.humanPrompts.noteUnattributed(src, now)
  }

  /** 277: a wake poll from this pane's `hook-toast.js poll` (POST /api/agent-inbox/poll). `reply` answers it once;
   *  the returned cancel runs when the request closes (Claude killed the hook, or the agent exited). r2 F1: a poll from
   *  another Claude session is answered "no" at once — it never replaces this pane's poll and never gets a release. */
  /** 482: told of each proven SessionStart poll (session id, its info) before the poll is held. One observer. */
  private sessionStartObserver: ((sessionId: string, info: PollInfo) => void) | null = null
  setSessionStartObserver(fn: ((sessionId: string, info: PollInfo) => void) | null): void { this.sessionStartObserver = fn }
  inboxPoll(paneId: string, info: PollInfo, reply: (r: WakeReply) => void): () => void {
    const s = this.sessions.get(paneId)
    if (!s || s.kind !== 'claude') { reply({ release: false }); return () => {} }
    let closed = false
    let cancel: (() => void) | undefined
    // 437 r8: this poll's one decision (its arrival); registration reads it, and a decision from an older lifecycle
    // generation (the Claude exited or was replaced meanwhile) keeps nothing.
    const arrival = this.hookArrival(paneId, info)
    const register = (): void => {
      if (closed) return
      const now = this.sessions.get(paneId)
      if (!now || now.kind !== 'claude' || arrival?.stale || !this.hookFromPane(paneId, info.event ?? '', info, true)) { reply({ release: false }); return }
      this.noteHookSeen(paneId)
      this.noHookLogged.delete(paneId)
      // 482: a proven SessionStart of this pane's own Claude (startup, resume, clear, compact): an observer may queue a
      // message first (a lead's "My lanes"), which this poll then hands over.
      if (info.event === 'SessionStart') now.sessionStartAt = Date.now()
      if (info.event === 'SessionStart' && this.sessionStartObserver) { try { this.sessionStartObserver(paneId, info) } catch (err) { getLogger('pty').warn(`[482] session-start observer failed: ${err}`) } }
      cancel = this.hookWake.poll(paneId, info, reply)
    }
    // Every poll from a Claude process is checked first: the owner by an identity read, anyone else by the process tree.
    if (arrival && info.sessionId && info.claudePid) void this.decideArrival(arrival, info).then(register, register)
    else register()
    return () => { closed = true; cancel?.() }
  }

  /**
   * 277 r3 G2: is this hook KNOWN to come from a Claude session that is not this pane's own (a nested `claude -p` the
   * agent runs inherits the pane id and runs every hook)? Its Stop, Notification and tool-done then move nothing of
   * this pane's: no busy/idle state, graph node, delegation, permission or question slot. Fails open — a hook with no
   * session id, a Codex pane, or a pane not yet bound to any session (verdict pending) is the pane's, as before 277.
   * r4 H1(a): never the pane's own Claude process — a hook with the bound Claude's pid is the pane's for these side
   * effects even from a session the pane is not bound to now (a forged /clear must not silence the real agent's
   * permission prompts and turn ends). A nested Claude always has a pid of its own, so it stays foreign.
   */
  hookIsForeign(paneId: string, event: string, caller: HookCaller | undefined): boolean | Promise<boolean> {
    const s = this.sessions.get(paneId)
    const sid = caller?.sessionId
    if (!s || s.kind !== 'claude' || !sid) return false
    const arrival = this.hookArrival(paneId, caller)
    const pid = caller?.claudePid
    // 437 r9/r10: a tool hook needs a proof only when it would hand the inbox over: then it gets this arrival's one
    // decision (the owner: its identity read) and is answered after it, so the take can find that proof. With nothing
    // waiting it reads nothing; a message that arrives meanwhile finds no proof at the take and waits (r10). r12: a
    // Stop that would hand over is answered after its decision too (not only the owner's): its take needs that proof.
    const handsOver = (event === 'PostToolUse' || event === 'Stop') && pid !== undefined && this.draftInbox.hasForHook(paneId)
    if (arrival && !arrival.settled && pid !== undefined && (IDENTITY_EVENTS.has(event) || handsOver)) {
      const done = this.decideArrival(arrival, caller!)
      // 437 r8: the pane's proven owner is answered only after its identity read for THIS hook. Anyone else is answered
      // now, as before (fail open while its first check runs: r3 G2); its check is this arrival's, read downstream.
      if (handsOver || this.currentOwner(paneId, pid)) return done.then(() => this.foreignNow(paneId, event, caller, arrival))
    }
    return this.foreignNow(paneId, event, caller, arrival)
  }

  /**
   * 441 r2: may a standing "Allow for this agent" rule answer this PermissionRequest hook? Only when the Claude that ran
   * it is this pane's own top-level Claude, PROVEN for this very hook: this arrival's identity read (decideArrival: the
   * proven owner re-read, or a census nomination confirmed by a live read of its chain) settled as 'own' in the current
   * generation, and the pane's session check (HookWake.own) takes it. FAIL CLOSED, unlike hookIsForeign: no pid or
   * session, a Codex or shell pane, a read that failed or went stale, a nested Claude (one the agent started under its
   * own) — every one is false, and the prompt is asked as before.
   */
  async hookIsPanesOwnClaude(paneId: string, caller: HookCaller | undefined): Promise<boolean> {
    return await this.hookProvesPanesClaude(paneId, caller) && this.hookFromPane(paneId, 'PermissionRequest', caller)
  }

  /** 725 r7: the completed identity verdict alone (the process is this pane's own top-level Claude, proven for this
   *  hook), whatever session it now names: a `/clear` hook names one the pane is not bound to yet. Fail closed. */
  async hookProvesPanesClaude(paneId: string, caller: HookCaller | undefined): Promise<boolean> {
    const s = this.sessions.get(paneId)
    if (!s || s.kind !== 'claude' || !caller?.sessionId || caller.claudePid === undefined) return false
    const arrival = this.hookArrival(paneId, caller)
    if (!arrival) return false
    try { await this.decideArrival(arrival, caller) } catch { return false }
    if (!arrival.settled || arrival.stale || arrival.failed || arrival.proof !== 'own' || arrival.verdict !== 'own') return false
    return this.hookProved(paneId, caller)
  }

  private foreignNow(paneId: string, event: string, caller: HookCaller | undefined, arrival: HookArrival | undefined): boolean {
    if (this.hookFromPane(paneId, event, caller)) return false
    const pid = caller?.claudePid
    const checked = arrival?.settled && !arrival.stale ? arrival : undefined
    // r4 H1(a): the pane's own Claude process is never foreign. 437 r8: own = its identity checked for this hook (on a
    // tool hook: the current owner), never a bare pid match.
    if (pid !== undefined && pid === this.hookWake.claudePid(paneId) && (checked ? checked.proof === 'own' : !!this.currentOwner(paneId, pid))) return false
    const foreign = this.hookWake.session(paneId) !== undefined || checked?.verdict === 'nested'
    if (foreign) getLogger('pty').info(`[wake] ${paneId}: ${event} from Claude session ${caller?.sessionId} (not this pane's) moves nothing here`)
    return foreign
  }

  /** r2 F1: is this hook from the pane's own Claude session (HookWake.own, with the process verdict when known)? 437 r8:
   *  it never decides. It reads this hook's arrival (its one check, settled) or, with none, the current owner only. */
  private hookFromPane(paneId: string, event: string, caller: (HookCaller & { source?: string }) | undefined, poll = false): boolean {
    const sid = caller?.sessionId
    const pid = caller?.claudePid
    const arrival = caller ? this.hookArrivals.get(caller) : undefined
    const checked = arrival && arrival.paneId === paneId && arrival.settled ? arrival : undefined
    let verdict: 'own' | 'nested' | undefined
    let identity: boolean
    // 437 r13: an arrival whose read threw is refused outright: it binds nothing, files nothing, keeps no poll.
    if (checked?.failed) return false
    if (checked) {
      verdict = checked.stale ? undefined : checked.verdict
      identity = !checked.stale && checked.proof === 'own' && !!this.currentOwner(paneId, pid)
    } else {
      const owner = this.currentOwner(paneId, pid)
      verdict = owner ? 'own' : undefined
      identity = !!owner
    }
    return this.hookWake.own(paneId, { sessionId: sid, claudePid: pid, event, source: caller?.source, verdict, poll, identity })
  }

  /** 437 r8: the arrival context of the hook this caller object came with (made at its route, once). */
  private hookArrival(paneId: string, caller: HookCaller | undefined): HookArrival | undefined {
    if (!caller || typeof caller !== 'object') return undefined
    const known = this.hookArrivals.get(caller)
    if (known && known.paneId === paneId) return known
    const arrival: HookArrival = { paneId, gen: this.hookGenOf(paneId), settled: false, stale: false }
    this.hookArrivals.set(caller, arrival)
    return arrival
  }

  private hookGenOf(paneId: string): number { return this.hookGen.get(paneId) ?? 0 }

  /** 437 r10: does this hook carry its own current proof (see takeInboxForHook)? Read now, never decided here. */
  private hookProved(paneId: string, caller: HookCaller | undefined): boolean {
    const arrival = caller ? this.hookArrivals.get(caller) : undefined
    return !!arrival && arrival.paneId === paneId && arrival.settled && !arrival.stale && arrival.proof === 'own'
      && arrival.gen === this.hookGenOf(paneId) && !!this.currentOwner(paneId, caller?.claudePid)
  }

  /** 437 r8: the pane's Claude lifecycle moved on: a new generation, and no proven owner until a new proof. */
  private bumpHookGen(paneId: string): void {
    this.hookGen.set(paneId, this.hookGenOf(paneId) + 1)
    this.hookOwnPids.delete(paneId)
  }

  /** 437 r8: the proven owner, if it is this pid and was proved in the current generation. */
  private currentOwner(paneId: string, pid: number | undefined): HookOwner | undefined {
    if (pid === undefined) return undefined
    const owner = this.hookOwnPids.get(paneId)?.get(pid)
    return owner && owner.gen === this.hookGenOf(paneId) ? owner : undefined
  }

  /** 437 r8/r16: the proven owner's live chain read, for an arriving hook (decideArrival) and for a held poll's release
   *  (HookWake `verifyRelease`). One `ps -p` per link of its chain. A read that throws rejects (the caller refuses). */
  private async rereadOwner(paneId: string, claudePid: number, ptyPid: number, owner: HookOwner, live: () => boolean): Promise<'own' | 'nested' | 'failed' | 'stale'> {
    const now = await readProcessTable({ pids: owner.chain.map(c => c.pid) })
    if (!live()) return 'stale'
    // r14: the caller absent from its own live read is a failed read: refused outright (no binding, no poll).
    if (!now.has(claudePid)) return 'failed'
    // r13: the same processes AND, on this live read, still top-level: an exec into a Claude/Codex anywhere above
    // the caller keeps every pid and start time but makes it nested. r14: two absolute live `lstart` reads of a
    // proven owner must be EQUAL. r15: on every link, the terminal included.
    if (sameIdentity(owner.chain, now) && paneClaudeVerdict(now, ptyPid, claudePid) === 'own') return 'own'
    // r10: a failed live identity read is FINAL. The pid was reused or re-parented, or an ancestor became an agent: a
    // new generation, and no older evidence (a shared census from before the read) may overrule it.
    this.bumpHookGen(paneId)
    getLogger('pty').info(`[wake] ${paneId}: Claude pid ${claudePid} failed its identity read (reused, re-parented or now nested): not this pane's`)
    return 'nested'
  }

  /**
   * 437 r8: the ONE decision of an arriving hook. The proven owner: an identity read of just its chain
   * (`readProcessTable({ pids })`, one small `ps -p`); the same chain = own, anything else = a new generation and
   * not the pane's, final for this arrival (r10: live evidence beats any cached census). Anyone else: the shared
   * process table (one fresh read when the pid is missing from it) only NOMINATES; a pid-specific live read of the
   * nominated chain grants (r12).
   * Started in one generation and finished in another (an exit mark, a launch, a rebind meanwhile) = stale: nothing kept.
   */
  private decideArrival(arrival: HookArrival, caller: HookCaller): Promise<void> {
    return arrival.done ??= (async () => {
      try {
        const { sessionId, claudePid } = caller
        const paneId = arrival.paneId
        const ptyPid = this.sessions.get(paneId)?.pty.pid
        if (!sessionId || !claudePid || !ptyPid) return
        const live = () => arrival.gen === this.hookGenOf(paneId) && this.sessions.get(paneId)?.pty.pid === ptyPid
        const owner = this.currentOwner(paneId, claudePid)
        if (owner) {
          const reread = await this.rereadOwner(paneId, claudePid, ptyPid, owner, live)
          if (reread === 'stale') { arrival.stale = true; return }
          if (reread === 'failed') { arrival.failed = true; return }
          if (reread === 'own') { arrival.verdict = 'own'; arrival.proof = 'own'; return }
          arrival.gen = this.hookGenOf(paneId)
          arrival.verdict = 'nested'
          return
        }
        // No owner: the shared census (one fresh read when the pid is missing from it) only NOMINATES. A read error refuses.
        let table = await readProcessTable()
        if (!table.has(claudePid)) table = await readProcessTable({ fresh: true })
        if (!live()) { arrival.stale = true; return }
        // r13: the census nominee stays LOCAL until the live read confirms it: nothing (verdict, owner, binding, poll)
        // is published from the census alone, so a read that throws leaves no trace of the nomination.
        const nominee = paneClaudeVerdict(table, ptyPid, claudePid)
        if (nominee === 'own') {
          // r12: a census never GRANTS. Writing the owner (a first binding, a rebinding after a generation bump) takes a
          // pid-specific live read of the nominated chain in THIS arrival, showing the same parents and start times; the
          // owner keeps that live chain. r13: and the LIVE chain decides the classification (no Claude/Codex between the
          // terminal and the caller on this read), not the census.
          const nominated = ownerChain(table, ptyPid, claudePid)
          const now = await readProcessTable({ pids: nominated.map(c => c.pid) })
          if (!live()) { arrival.stale = true; return }
          if (!now.has(claudePid)) { arrival.failed = true; return } // r14: the caller absent from the live read
          const chain = ownerChain(now, ptyPid, claudePid)
          // r15: every link, the terminal included, with a finite start. 578 r2: the census's `lstart` and the live one must
          // be equal, so a late census refuses nobody and a reused pid gets no window. The line names what failed.
          const mismatch = censusMismatch(nominated, now, ptyPid, claudePid)
          if (mismatch) {
            arrival.verdict = 'nested'
            getLogger('pty').info(`[wake] ${paneId}: Claude pid ${claudePid} is not what the process census showed (live read: ${mismatch}): not this pane's`)
            return
          }
          if (this.hookOwnPids.get(paneId)?.size) { this.bumpHookGen(paneId); arrival.gen = this.hookGenOf(paneId) } // a new owner
          this.hookOwnPids.set(paneId, new Map([[claudePid, { pid: claudePid, chain, gen: arrival.gen }]]))
          arrival.verdict = 'own'
          arrival.proof = 'own'
        } else {
          arrival.verdict = 'nested'
          getLogger('pty').info(`[wake] ${paneId}: hooks from Claude session ${sessionId} (pid ${claudePid}) run under another Claude: not this pane's (its next hook is checked again)`)
        }
      } catch { arrival.failed = true /* r13: a read that throws refuses this hook: no binding, no filing, no poll */ } finally { arrival.settled = true }
    })()
  }

  /**
   * 277: how a message for this pane is delivered when nobody types it. Only an agent proven to run the 277 hooks (a
   * poll or a turn start from its own session in this app run) is ever routed to a hook, so a pane whose Claude started
   * before the install keeps today's typed path (with every 278 gate), and so does a fresh session's first brief (no
   * turn yet: it is the task the pane was started for). r2 F2: once proven, a pane is NEVER routed back to typing — a
   * missed receipt or long turn keeps the message waiting. 641: slot-parked items may type with no poll and an empty composer.
   * r3 G1: a session change (/clear, /resume, or a false claim of one) keeps the pane live and counts as turn evidence
   * (HookWake.bind), so it routes by boundary until the new session shows idle — the only null for a live pane is a
   * fresh pane's first brief, before its first turn.
   */
  private inboxHookRoute(id: string): HookRoute | null {
    const s = this.sessions.get(id)
    if (!s || s.kind !== 'claude') return null
    if (!this.hookWake.live(id)) return this.resumeRoute(id, s)
    if (this.hookWake.inFlight(id)) return 'boundary'
    // Idle: a live poll wakes it (HookWake releases once the turn has settled). 320: without one the chip says which —
    // no poll at all (`nohook`: nothing can wake it, the human's click may type it), or one held back after missed
    // receipts (`backoff`). A Stop's own poll arrives within a second, so a just-ended turn reads `boundary` meanwhile.
    if (this.hookWake.isIdle(id)) return this.idleRoute(id)
    const turnAt = this.hookWake.turnAt(id)
    if (turnAt === undefined) return null
    // Mid-turn: its next tool or Stop takes it. A turn interrupted with Esc ends with NO hook at all (measured: no Stop,
    // no idle_prompt for minutes), so Workspace looks: silent for a while, its composer on screen holding the cursor,
    // no prompt, and no "esc to interrupt" (Claude shows it while a turn runs) — then it is idle, and the poll armed
    // before that turn wakes it.
    const quietFor = Date.now() - Math.max(turnAt, s.lastAgentOutputAt ?? 0)
    if (!this.hookBusySessions.has(id) && quietFor >= HOOK_IDLE_LOOK_MS && this.claudeLooksIdle(s)) {
      this.hookWake.idleObserved(id)
      return this.idleRoute(id)
    }
    return 'boundary'
  }

  /**
   * 330: a Claude pane whose session has sent no hook in this app run. A RESUMED one (woken from sleep by this very
   * message, or restored after a relaunch) runs the 277 hooks — the boot install wrote them before it started — so its
   * SessionStart(resume) poll arrives within seconds and wakes it with the message (HookWake treats that poll as idle
   * evidence). Typing it instead broke 263's rule (measured, 324 soak E: typed 2.3 s after the wake). It waits for that
   * poll; if none arms within RESUME_HOOK_WAIT_MS the chip says so. Only the human's Deliver now may type it
   * (clickMayType; 689 r3: 641's slot fallback is gone). A deferred resume not fired yet (suspended until reveal) is fired here: the message is the wake.
   * Anything else — a fresh pane's first brief, a Claude started by hand — keeps the typed path (null).
   */
  private resumeRoute(id: string, s: PTYSession): HookRoute | null {
    if (s.pendingAutoCommand && isResumeLaunch(s.pendingAutoCommand)) {
      if (s.suspendedUntilReveal && !this.budgetWaiters.has(id)) this.wakeSuspended(id, 'background', { delivery: true })
      else if (s.budgetHeld?.memory) this.exemptFromMemoryGate(id)
      // 571: no session is resuming yet; the slot is what it waits for, and the hold says so (inboxQuickHold).
      return this.budgetHold(id) ? null : 'resuming'
    }
    if (s.resumeLaunchAt === undefined) return null
    // 509: one of Claude's own screens is up (the terms screen a new account dir shows on resume): no hook can come until
    // the human answers it. The dialog hold parks the message and names the screen; a click cannot pass it; never typed.
    if (s.dialog?.current) return null
    if (Date.now() - s.resumeLaunchAt < RESUME_HOOK_WAIT_MS) return 'resuming'
    if (!s.resumeNoHookLogged) {
      s.resumeNoHookLogged = true
      const resumedForMs = Date.now() - s.resumeLaunchAt
      getLogger('pty').info(`[wake] ${id}: resumed ${Math.round(resumedForMs / 1000)} s ago and its session sent no hook (no SessionStart poll); messages wait for its next turn or the human's Deliver now, never typed`)
      try { this.resumeNoHookListener?.({ id, accountProfileId: s.accountProfileId ?? null, resumedForMs }) } catch (err) { console.warn(`[pty] resume-no-hook listener failed for ${id}:`, err) }
    }
    return 'resumeNoHook'
  }

  /** 320: an idle hook-routed pane: woken now, held back after missed receipts, or unreachable (its poll ended). */
  private idleRoute(id: string): HookRoute {
    if (this.hookWake.wakeable(id)) return 'wake'
    if (this.hookWake.hasPoll(id)) return 'backoff'
    const ended = this.hookWake.pollEnded(id)
    // A Stop's poll is on its way for a moment after the turn ends.
    if (!ended && Date.now() - (this.hookWake.idleAt(id) ?? 0) < WAKE_POLL_GRACE_MS) return 'boundary'
    if (!this.noHookLogged.has(id)) {
      this.noHookLogged.add(id)
      getLogger('pty').info(`[wake] ${id}: idle with no wake hook listening (${ended ? `its poll ${ended.how === 'released' ? 'was released to wake it' : 'ended unanswered'} at ${new Date(ended.at).toISOString()}` : 'no poll arrived after its turn'}); messages wait for its next turn or the human's Deliver now`)
    }
    return 'nohook'
  }

  /**
   * 320: the human clicked Deliver now on a hook-routed pane with no wake poll listening. Typing is the only way it
   * reaches the agent before its next turn, and the click is the consent — but only where typing cannot hurt: the
   * agent idle at its prompt, no prompt or Claude screen up, the composer on screen holding the cursor, and no likely
   * draft of the human's in it. The 278 gates still guard the typing and the Enter. Otherwise: why not, in the chip's words.
   */
  /**
   * 595 (founder, 7 Nov): "Send my draft first, then deliver". The click is the human's own send: Enter goes through the
   * human key funnel (`write`), so every latch reads it as theirs (submit pending, a Codex human prompt starting, the
   * turn boundary that clears the draft). Only where that Enter goes to the composer: never under a prompt, an approval
   * or one of the agent's screens (it would answer them). The waiting messages then follow by the pane's own rules.
   */
  private async sendDraftForHuman(id: string): Promise<{ ok: true } | { ok: false; why: string }> {
    const s = this.sessions.get(id)
    if (!s || (s.kind !== 'claude' && s.kind !== 'codex')) return { ok: false, why: 'this pane has no agent to send your draft to' }
    // r6 (review R5): the fence before the first await: an edit to the draft during the reads below sends nothing.
    const fence = this.writeFence(id, s)
    await s.screen?.read()
    const owned = await this.agentOwnsPaneForeground(s).catch(() => false)
    // The last await is above: the checks and the Enter share one tick.
    if (this.sessions.get(id) !== s) return { ok: false, why: 'the pane closed' }
    // 672b: only on the human's own text (the composer state machine), never on a placeholder or a stale frame: an Enter on
    // an empty composer can pick a popup's line or a Codex backtrack, so it is never pressed for nothing.
    if (this.composerHold(s, Date.now()) !== 'draft') return { ok: false, why: 'there is no draft of yours in this composer any more: the message goes by itself' }
    if (s.dialog?.current) return { ok: false, why: `${s.kind === 'codex' ? 'Codex' : 'Claude'} is showing its "${s.dialog.current.label}" screen: answer it first (Enter would answer it)` }
    if (s.kind === 'claude') {
      if (this.claudePromptMatch(id, s)) return { ok: false, why: 'a prompt is showing in this pane: answer it first (Enter would answer it)' }
      const shown = screenBlock(s.screen?.readNow() ?? null)
      if (shown.block) return { ok: false, why: `its composer cannot take your Enter now (${shown.block})` }
    } else {
      const state = this.codexStateOf(s, Date.now())
      if (state === 'blocked') return { ok: false, why: 'Codex is showing a prompt in this pane (an approval or a question): answer it first (Enter would answer it)' }
      // 672b: mid-turn the chip asks nothing; an Enter now would steer the running turn with the draft.
      if (state === 'working' || this.codexScreenShowsTurn(s)) return { ok: false, why: 'Codex is working: your draft stays yours, and the choice comes when this turn ends' }
    }
    if (!owned || !this.agentInputLive(s, Date.now())) return { ok: false, why: 'the agent is not reading input right now' }
    if (!fence.clear()) return { ok: false, why: DRAFT_CHANGED }
    getLogger('pty').info(`[inbox] send my draft first: pane ${id} kind=${s.kind}`)
    if (!fence.asHuman('\r')) return { ok: false, why: DRAFT_CHANGED }
    return { ok: true }
  }

  private clickMayType(id: string): { ok: true } | { ok: false; why: string; draft?: boolean } {
    const s = this.sessions.get(id)
    if (!s || s.kind !== 'claude') return { ok: false, why: 'this pane has no Claude agent to type to' }
    if (this.hookWake.listening(id)) return { ok: false, why: 'a wake is already on its way to the agent' }
    if (s.dialog?.current) return { ok: false, why: `Claude is showing its "${s.dialog.current.label}" screen: answer it first` }
    if (this.claudePromptMatch(id, s)) return { ok: false, why: 'a prompt is showing in this pane: answer it first' }
    const held = this.composerHold(s, Date.now())
    if (held === 'draft') return { ok: false, why: 'its composer has text in it (a draft): send it first, or keep it and the message follows it', draft: true }
    if (held === 'blocked') return { ok: false, why: RECALL_UNSEEN_HOLD }
    const idle = this.hookWake.isIdle(id) || (!this.hookBusySessions.has(id) && this.claudeLooksIdle(s))
    if (!idle) return { ok: false, why: 'the agent is working' }
    const screen = s.screen?.readNow() ?? null
    if (!screen || !composerHoldsCursor(screen)) return { ok: false, why: 'its composer is not on screen' }
    return { ok: true }
  }

  /** 320: the pane's wake hook, for Health and the chip: does a hook reach the agent now, and if not since when and why. */
  wakeHookStatus(id: string): { hooked: boolean; listening: boolean; idle: boolean; ended?: { at: number; how: 'released' | 'closed' }; resumeNoHookSince?: number } | null {
    const s = this.sessions.get(id)
    if (!s || s.kind !== 'claude') return null
    const hooked = this.hookWake.live(id)
    // 452: a resumed Claude whose wake hook never started (resumeRoute's `resumeNoHook`): Health lists it with the rest.
    const resumeNoHook = !hooked && s.resumeLaunchAt !== undefined && Date.now() - s.resumeLaunchAt >= RESUME_HOOK_WAIT_MS
    return { hooked, listening: this.hookWake.listening(id), idle: this.hookWake.isIdle(id), ...(hooked ? { ended: this.hookWake.pollEnded(id) } : {}), ...(resumeNoHook ? { resumeNoHookSince: s.resumeLaunchAt! + RESUME_HOOK_WAIT_MS } : {}) }
  }

  /** 277: Claude's screen shows its idle prompt: the composer holds the cursor, no prompt is up, and no running turn's
   *  "esc to interrupt" hint is drawn. */
  private claudeLooksIdle(s: PTYSession): boolean {
    if (s.kind !== 'claude' || !s.screen) return false
    const snap = s.screen.readNow()
    if (screenBlock(snap).block !== null) return false
    return !snap.lines.some((l) => /esc to interrupt/i.test(l))
  }

  /** 327: the route's word on a hook reply that carried a handover: fully written to the hook, or the connection closed
   *  first (the hook never got it: its messages go back for the next hook at once). */
  hookReplySent(handoverId: string, written: boolean): void {
    this.hookReceipts.sent(handoverId, written)
  }

  /** 327: the route's reply for a hook that carries a handover: report its fate when it finishes or closes. */
  watchHookReply(res: Parameters<typeof reportHookReply>[0], handoverId: string): void {
    reportHookReply(res, handoverId, (id, written) => this.hookReplySent(id, written))
  }

  private forgetHookWake(id: string): void {
    this.hookWake.drop(id)
    this.hookReceipts.drop(id)
    this.noHookLogged.delete(id)
    this.wakeNotices.delete(id)
    this.noticeDue.delete(id)
    this.midTurnHanded.delete(id)
    this.hookOwnPids.delete(id)
    this.hookGen.delete(id)
  }

  /** Did a human press a key after this delivery started? Then nothing more
   *  may be typed. */
  /** 672b r6 (reviews R4 #2, R5): every await-then-write path takes a fence BEFORE its first await and writes ONLY through
   *  it. The fence holds the pane's input revision (every PTY write raises it, two keys in one millisecond twice,
   *  `writeToPty`) and moves it on only by its own writes: any other write meanwhile (the human's keys, another
   *  delivery), a new session, or a key since a guarded request, and it writes nothing. Before r5 the cover waited on
   *  the screen read and wrote unchecked; before r6 "Send my draft first" pressed Enter on a draft the human was still
   *  editing during its foreground read. `asHuman` writes through the human-input funnel (the human's own Enter, by
   *  proxy); `write` is Workspace's own bytes. */
  /** 672b r10: Pulse's Interrupt click: ONE Esc, through a fence (no exemption; it cannot carry other text). */
  sendInterrupt(id: string): boolean {
    const s = this.sessions.get(id)
    return s ? this.writeFence(id, s).asHuman('\x1b') : false
  }

  /** 672b r8/r10: a fenced write through the human funnel for a port that checked the pane's input revision itself (the
   *  terms accept): it writes only if the revision is still `expectRevision`, the one the caller checked. */
  fencedKeys(id: string, data: string, expectRevision: number | undefined): boolean {
    const s = this.sessions.get(id)
    if (!s || expectRevision === undefined || (s.inputRevision ?? 0) !== expectRevision) return false
    return this.writeFence(id, s).asHuman(data)
  }

  private writeFence(id: string, session: PTYSession, guard?: DeliveryGuard): WriteFence {
    let expected = session.inputRevision ?? 0
    const clear = (): boolean => this.sessions.get(id) === session && (session.inputRevision ?? 0) === expected && !this.humanKeyedDuring(session, guard)
    return {
      clear,
      write: (data) => { if (!clear()) return false; const ok = WRITE.underFence(session, (cap) => writeToPty(session, data, cap)); expected = session.inputRevision ?? 0; return ok },
      asHuman: (data) => { if (!clear()) return false; WRITE.underFence(session, (cap) => this.writeKeys(id, data, cap)); expected = session.inputRevision ?? 0; return true },
    }
  }

  private humanKeyedDuring(session: PTYSession, guard: DeliveryGuard | undefined): boolean {
    const last = session.lastHumanKeyAt
    if (!guard || last == null) return false
    // Same millisecond counts: a key and a delivery cannot be ordered finer.
    return last >= guard.requestedAt
  }

  /** The inbox's delivery: the readiness gate, then the last-moment human
   *  guard in writeSubmitRaw / deliverPaste. */
  private typeSubmitGuarded(id: string, text: string, guard: DeliveryGuard): Promise<TypeSubmitResult> {
    const session = this.sessions.get(id)
    if (!session) return Promise.reject(new Error(`no PTY session ${id}`))
    const body = text.replace(/[\r\n]+$/, '')

    // Shells have a live line discipline from spawn (no boot race) — typing
    // into them is the point; write immediately.
    if (!isAgentSession(session.kind)) return this.writeSubmitRaw(id, body, guard)

    // A SUSPENDED pane wakes on queued input: fire its deferred resume, then
    // fall through to parking — the foreground gate below delivers the text
    // once the resumed agent actually owns the terminal.
    if (session.suspendedUntilReveal) this.wakeSuspended(id, 'background', { delivery: true })
    else if (session.budgetHeld?.memory) this.exemptFromMemoryGate(id)
    // 571: the budget refused that wake: nothing to wait for here; the inbox keeps it until the slot comes.
    if (this.budgetHold(id)) return Promise.resolve({ typed: false, submitted: false, method: 'raw', heldForSlot: true })

    // Ready is not forever: the agent can EXIT or be suspended mid-session,
    // dropping the pane's tty back to the shell while kind stays 'claude'. So
    // the steady-state fast path re-verifies the agent still owns the tty
    // FOREGROUND (~1s cache, so running agents stay effectively instant)
    // before typing — if it doesn't, readiness is revoked and the input parks
    // again, failing cleanly unless an agent takes the terminal back.
    // Fail closed: a check that errors parks the input (and retries) exactly
    // like a check that says "not owned" — it never types.
    if (session.inputReady) {
      const revoke = (): Promise<TypeSubmitResult> => {
        session.inputReady = undefined
        return this.parkUntilAgentReady(id, session, body, guard)
      }
      return this.agentOwnsPaneForeground(session).then(
        async (owned) => (owned && this.agentInputLive(session, Date.now()) && !session.dialog?.current && !this.codexStarting(session) ? this.writeSubmit(id, body, guard) : revoke()),
        revoke,
      )
    }

    return this.parkUntilAgentReady(id, session, body, guard)
  }

  /** Park `body` until the agent pane is provably ready (agent owns the tty
   *  foreground + boot settle or ownership maturity), then type it. Rejects
   *  with AgentNotReadyError after INPUT_READY_TIMEOUT_MS with the PTY
   *  untouched — see typeSubmit for the full rationale (#91). */
  private parkUntilAgentReady(id: string, session: PTYSession, body: string, guard?: DeliveryGuard): Promise<TypeSubmitResult> {
    return new Promise<TypeSubmitResult>((resolve, reject) => {
      ;(session.pendingInput ??= []).push({ body, guard, resolve, reject })
      if (session.pendingInput.length > 1) return // a waiter is already armed

      let startedAt = Date.now()
      let launchStartedAt = session.agentStartedAt
      // 230-r2 F1: the 60 s allowance restarts when a dialog the brief waited behind CLOSES. Measured from queueing,
      // a brief held > 60 s failed on the first tick after the human answered — before Claude had settled.
      let heldByDialog = false
      // Reject EVERYTHING parked on this pane — later briefs can't be any
      // readier than the first, and inputReady stays unset so a retry after
      // the agent finally boots parks afresh and succeeds.
      const fail = (err: Error): void => {
        const queued = session.pendingInput ?? []
        session.pendingInput = []
        queued.forEach((q) => q.reject(err))
      }
      const tick = async (): Promise<void> => {
        const s = this.sessions.get(id)
        if (!s) {
          fail(new Error('pane closed before its agent became ready — input not delivered'))
          return
        }
        s.pendingInput = (s.pendingInput ?? []).filter(q => {
          if (q.guard?.stillWanted?.() !== false) return true
          q.resolve({ typed: false, submitted: false, method: 'raw', withdrawn: true, withdrawnBy: 'workspace' })
          return false
        })
        if (!s.pendingInput.length) return
        if (s.agentStartedAt !== launchStartedAt) {
          launchStartedAt = s.agentStartedAt
          startedAt = Date.now() // the once-only relaunch gets its own boot allowance
        }
        // The kernel's routing answer first, then the agent's input-mode
        // evidence; then one of the two entrances (see the INPUT_* constants):
        // boot settle for a fresh pane, or ownership maturity for
        // restored/busy agents whose spinner keeps the output channel loud.
        // Any error in the check is "not ready": park and retry, never type.
        let ready = false
        try {
          const owned = await this.agentOwnsPaneForeground(s)
          const now = Date.now()
          const settled =
            now - s.lastOutputAt >= INPUT_SETTLE_MS && now - s.spawnedAt >= INPUT_MIN_BOOT_MS
          const mature =
            s.agentFgFirstOwnedAt != null && now - s.agentFgFirstOwnedAt >= INPUT_FG_MATURITY_MS
          // 230: never into a dialog in front of the composer — its default answer may quit Claude.
          // 445: and never into a Codex that is still starting (codexStarting).
          ready = owned && this.agentInputLive(s, now) && (settled || mature) && !s.dialog?.current && !this.codexStarting(s)
        } catch (err) {
          getLogger('pty').warn(`typeSubmit ${id}: readiness check failed, input stays parked: ${err}`)
          ready = false
        }
        if (this.sessions.get(id) !== s) {
          fail(new Error('pane closed before its agent became ready — input not delivered'))
          return
        }
        const dialogUp = !!s.dialog?.current
        if (heldByDialog && !dialogUp) startedAt = Date.now()
        heldByDialog = dialogUp
        if (ready) {
          s.inputReady = true
          s.launchReady = true
          s.launchFailure = undefined
          this.endStartWatch(s, 'started')
          const queued = s.pendingInput ?? []
          s.pendingInput = []
          // Submit each parked brief in order; the per-pane chain spaces them
          // so each Enter registers as its own submit.
          queued.forEach((q) => this.writeSubmit(id, q.body, q.guard).then(q.resolve, q.reject))
        } else if (this.codexRelaunchMayCome(s)) {
          // 445: its start died and a relaunch is coming (or can still come): the brief goes to the relaunched Codex.
          setTimeout(() => void tick(), INPUT_POLL_MS)
        } else if (s.launchFailure) {
          fail(new AgentExitedError(s.launchFailure))
        } else if (await this.agentExitedNow(id)) {
          // 241: its agent has exited (present evidence, r2) — waiting out the 60 s would only end in a misleading
          // "never became ready". A restarted-but-booting agent is not exited: it keeps waiting.
          fail(new AgentExitedError())
        } else if (!s.dialog?.current && this.budgetHold(id)) {
          // 571: held by the live-agent budget since it was parked here (put to sleep, or walled at launch): queued, not
          // broken, and the wait for a slot has no 60 s limit. Every waiting brief goes back to the inbox untyped.
          const queued = s.pendingInput ?? []
          s.pendingInput = []
          queued.forEach((q) => q.resolve({ typed: false, submitted: false, method: 'raw', heldForSlot: true }))
        } else if (Date.now() - startedAt >= (s.dialog?.current ? INPUT_DIALOG_WAIT_MS : INPUT_READY_TIMEOUT_MS)) {
          fail(s.dialog?.current ? new AgentNotReadyError(`the agent is waiting for the human to ${s.dialog.current.label} — input not delivered`) : this.codexStarting(s) ? new AgentNotReadyError(this.codexStartingReason(s)) : new AgentNotReadyError())
        } else {
          setTimeout(() => void tick(), INPUT_POLL_MS)
        }
      }
      setTimeout(() => void tick(), INPUT_POLL_MS)
    })
  }

  /** State every delivered brief shares, whatever the pane kind. */
  private noteBriefDelivered(id: string, session: PTYSession | undefined): void {
    // Getting here means the readiness gate proved the agent owns the tty's
    // foreground, so this pane's boot render is provably over: latch it, and
    // the turn this brief starts counts as working from its first byte (#94)
    // instead of waiting out the boot-reprint grace.
    if (session) {
      session.residentAbsentAt = undefined
      session.residentGeneration = (session.residentGeneration ?? 0) + 1
      // 701c: a typed brief starts a turn even if its prompt hook is missed. The floor only: that turn's `working` may be in already.
      session.reportFloor = session.programStatus?.rootSeq ?? 0
      this.markBootSettled(session, { discardOutput: true })
    }
    // Same reasoning as write(): a brief delivered by another agent (or the
    // MCP queueInput) answers the question just as a keystroke would.
    this.hookAwaitingSessions.delete(id)
    if (session?.kind === 'codex') this.setCodexLifecycle(id, 'working')
  }

  /** Shell/ssh panes: write a body then submit it with a discrete `\r` once
   *  the paste window closes — the burst-timing mechanism typeSubmit
   *  documents above. Resolves when the Enter has been written. */
  private writeSubmitRaw(id: string, body: string, guard?: DeliveryGuard): Promise<TypeSubmitResult> {
    if (guard?.stillWanted?.() === false) return Promise.resolve({ typed: false, submitted: false, method: 'raw', withdrawn: true, withdrawnBy: 'workspace' })
    const session = this.sessions.get(id)
    if (session && this.humanKeyedDuring(session, guard)) {
      return Promise.resolve({ typed: false, submitted: false, method: 'raw', heldForHuman: true })
    }
    this.noteBriefDelivered(id, session)
    const fence = session ? this.writeFence(id, session, guard) : undefined
    if (fence) fence.write(body)
    return new Promise((resolve) => {
      setTimeout(() => {
        try {
          const live = this.sessions.get(id)
          // A key press since the body went in follows it on the command line:
          // an Enter now would run their text too. r5: guarded or not, and only into the same session.
          if (live && (live !== session || !fence?.clear())) {
            resolve({ typed: true, submitted: false, method: 'raw', interruptedByHuman: true })
            return
          }
          if (live && guard?.submit === false) {
            resolve({ typed: true, submitted: false, method: 'raw', leftInComposer: true })
            return
          }
          const entered = live ? fence!.write('\r') : false
          resolve({ typed: true, submitted: entered, method: 'raw' })
        } catch {
          /* PTY exited between write and submit */
          resolve({ typed: true, submitted: false, method: 'raw' })
        }
      }, SUBMIT_ENTER_DELAY_MS)
    })
  }

  /** Agent panes: queue one brief on the pane's delivery chain. The returned
   *  promise settles when THIS brief's Enter is sent; the chain additionally
   *  holds INPUT_FLUSH_SPACING_MS before the next brief's body. */
  private writeSubmit(id: string, body: string, guard?: DeliveryGuard): Promise<TypeSubmitResult> {
    const session = this.sessions.get(id)
    if (!session) return Promise.reject(new Error('pane closed before input could be typed — input not delivered'))
    const previous = submitChains.get(session)
    const run = (): Promise<TypeSubmitResult> => this.deliverPaste(id, session, body, guard)
    const delivery = previous ? previous.then(run, run) : run()
    const settled = delivery.then(
      () => delay(INPUT_FLUSH_SPACING_MS),
      () => delay(INPUT_FLUSH_SPACING_MS),
    )
    submitChains.set(session, settled)
    void settled.then(() => {
      if (submitChains.get(session) === settled) submitChains.delete(session)
    })
    return delivery
  }

  /** Type `body` as one bracketed paste, wait for the kernel to take all of
   *  it, then send the Enter as its own write. Never throws for a pane that
   *  dies mid-delivery: the result says how far it got. */
  private async deliverPaste(id: string, session: PTYSession, body: string, guard?: DeliveryGuard): Promise<TypeSubmitResult> {
    const method = 'bracketed-paste' as const
    if (this.sessions.get(id) !== session) {
      throw new Error('pane closed before input could be typed — input not delivered')
    }
    // Re-verify right before the bytes go out: a brief queued behind another
    // on this pane's chain was admitted earlier, and the agent may have exited
    // (or the terminal changed mode) since. Wait and re-check — bounded like
    // the park — and never type on anything short of a verified answer.
    if (isAgentSession(session.kind)) {
      const deadline = Date.now() + INPUT_READY_TIMEOUT_MS
      for (;;) {
        let verified = false
        try {
          verified = (await this.agentOwnsPaneForeground(session)) && this.agentInputLive(session, Date.now()) && !session.dialog?.current
        } catch {
          verified = false
        }
        if (guard?.stillWanted?.() === false) return { typed: false, submitted: false, method, withdrawn: true, withdrawnBy: 'workspace' }
        if (this.sessions.get(id) !== session) {
          throw new Error('pane closed before input could be typed — input not delivered')
        }
        if (verified) break
        session.inputReady = undefined
        if (session.launchFailure) throw new AgentExitedError(session.launchFailure)
        if (Date.now() >= deadline) throw new AgentNotReadyError()
        await delay(INPUT_POLL_MS)
      }
    }
    // WS-027 last line: a human at the pane since this delivery started (it
    // may have waited on readiness, or behind another brief) — type nothing.
    if (this.humanKeyedDuring(session, guard)) return { typed: false, submitted: false, method, heldForHuman: true }
    let busyCodex = session.kind === 'codex' && this.codexStateOf(session, Date.now()) === 'working'
    const leaf = session.kind === 'codex' ? tabStore.findPaneBySessionId?.(id)?.leaf : undefined
    if (leaf?.codexSessionId) {
      // The five-second observer may not have seen a new turn yet, especially
      // without a start hook. Read its same rollout evidence before deciding
      // whether an extra Enter could interrupt work already in progress.
      try {
        const { readAgentLastMessage } = await import('./agent-last-message')
        const latest = await readAgentLastMessage({ paneKind: 'codex', codexSessionId: leaf.codexSessionId, codexRolloutPath: leaf.codexRolloutPath, cwd: leaf.cwd }, 1, { codexRuntime: () => this.codexRuntimeFacts(id) })
        if (latest.found && latest.conversationId === leaf.codexSessionId && latest.codexTurn) session.codexTurnObserved = true
        busyCodex ||= latest.found && latest.conversationId === leaf.codexSessionId && latest.codexTurn?.state === 'working'
      } catch { /* retain known lifecycle evidence */ }
    }
    // 595: Workspace never types into a running Codex turn on its own (the inbox's hold read the hook state; the rollout
    // read just now can be newer). Nothing typed: the inbox re-parks it until the turn ends. The human's click keeps the
    // old path (Codex queues it; 532 sends it if its Enter did not take), as does 445's one re-delivery.
    if (busyCodex && guard && !guard.humanRequested && !guard.redelivery) return { typed: false, submitted: false, method, heldForTurn: true }
    // An unbound first turn can identify a receipt, never a durable session.
    // Register before typing so overlapping identical briefs fail closed.
    const receipt = session.kind === 'codex' ? await watchCodexLaunchReceipt({
      paneId: id, cwd: leaf?.cwd ?? session.cwd, sinceMs: session.agentStartedAt ?? session.spawnedAt,
      text: sanitizePasteBody(body),
      target: leaf?.codexSessionId ? { codexSessionId: leaf.codexSessionId, rolloutPath: leaf.codexRolloutPath } : undefined,
      claimedElsewhere: conversationId => (tabStore.listActiveAgentPanes?.() ?? []).some(p => p.sessionId !== id && p.codexSessionId === conversationId),
    }) : null
    try {
      if (this.humanKeyedDuring(session, guard)) return { typed: false, submitted: false, method, heldForHuman: true }
      // A menu may paint during receipt IO. Wait inside this delivery's
      // chain; re-enqueuing it behind itself would deadlock the parked brief.
      let readyDeadline = Date.now() + INPUT_READY_TIMEOUT_MS
      // 278 r3: a Claude pane is typed into only while its screen shows the composer holding the cursor and no prompt.
      let composerBefore = ''
      let notReady: string | null = null
      for (;;) {
        if (this.sessions.get(id) !== session) throw new Error('pane closed before input could be typed — input not delivered')
        const owned = await this.agentOwnsPaneForeground(session)
        if (this.humanKeyedDuring(session, guard)) return { typed: false, submitted: false, method, heldForHuman: true }
        if (session.dialog?.current) readyDeadline = Date.now() + INPUT_READY_TIMEOUT_MS
        else if (owned && this.agentInputLive(session, Date.now()) && !this.codexStarting(session)) {
          const screen = await this.claudeComposerBlock(id, session)
          notReady = screen.block
          composerBefore = screen.composer
          if (!notReady) break
        }
        if (session.launchFailure) throw new AgentExitedError(session.launchFailure)
        if (Date.now() >= readyDeadline) throw new AgentNotReadyError(notReady ? `Claude's composer was not ready for input (${notReady}) — input not typed` : this.codexStarting(session) ? this.codexStartingReason(session) : undefined)
        await delay(INPUT_POLL_MS)
      }
      if (guard?.stillWanted?.() === false) return { typed: false, submitted: false, method, withdrawn: true, withdrawnBy: 'workspace' }
      // 387: Claude Code hands a long or multi-line body to the model as pasted content, to be followed only where the
      // turn's own message asks. Say who it is from in a line typed as keys first: it stays outside the paste. Its own
      // write, drained and settled before the paste, so the TUI reads it as typing and not as part of the paste.
      // Verified founder relay: its verified words exist only in the hook envelope. A pane that types (it became a Codex
      // pane while the message waited) would get the body with no mark at all, so it is not delivered there.
      if (guard?.sender?.relay) throw new Error('a verified relay is handed over only by a Claude hook, never typed — not delivered')
      const typedAt = Date.now()
      // r5/r6: the fence before the first screen read; every write below goes through it (`writeFence`).
      const fence = this.writeFence(id, session, guard)
      let typedCover = ''
      if (session.kind === 'claude' && arrivesAsPaste(sanitizePasteBody(body))) {
        const cover = coverLine(guard?.sender, guard?.source)
        typedCover = cover
        const veto = await this.composerVetoesWrite(id, session)
        if (veto) return { typed: false, submitted: false, method, heldForHuman: true, heldByComposer: veto }
        // r5 (review R4 #2): a key typed during that screen read, before its echo, left the placeholder on screen.
        if (!fence.clear()) return { typed: false, submitted: false, method, heldForHuman: true }
        this.ownWriteStarts(session)
        if (!fence.write(cover)) return { typed: false, submitted: false, method, heldForHuman: true }
        if (!(await this.waitForWriteDrain(id, session, Buffer.byteLength(cover)))) {
          getLogger('pty').warn(`typeSubmit ${id}: agent did not read the cover line — brief and Enter withheld`)
          return { typed: false, submitted: false, method, typedAt }
        }
        await delay(COVER_SETTLE_MS)
        if (this.sessions.get(id) !== session) return { typed: false, submitted: false, method, typedAt }
        // r2: the two waits above are time a human can type in. A key since this delivery began means the composer is
        // theirs now: the brief is NOT pasted into their draft and no Enter is sent. Nothing is cleared either (the
        // cover line stays where it was typed, ahead of their text); the brief waits like any held message.
        if (!fence.clear()) return { typed: false, submitted: false, method, heldForHuman: true }
      }
      // The cover drain/settle above can outlive a graph deadline or cancellation. No stale body bytes.
      if (guard?.stillWanted?.() === false) return { typed: false, submitted: false, method, withdrawn: true, withdrawnBy: 'workspace' }
      // 595 r2 (review): every await of this delivery is above (rollout read, receipt setup, the readiness and composer
      // waits). Codex's turn and prompt state are read again here, in the tick of the paste: a turn that started, an
      // approval that came up or a human prompt sent meanwhile re-parks the brief untyped (Workspace never types into a
      // running turn on its own; an approval is never typed into, not even on a click).
      if (session.kind === 'codex' && guard) {
        if (this.humanKeyedDuring(session, guard)) return { typed: false, submitted: false, method, heldForHuman: true }
        const turn = this.codexStateOf(session, Date.now())
        const own = !guard.humanRequested && !guard.redelivery
        if (turn === 'blocked' || (own && (turn === 'working' || session.codexHumanPendingAt != null))) return { typed: false, submitted: false, method, heldForTurn: true }
      }
      // 672b r4 (PM): ONE last-moment rule on every write path (automatic, the idle release, Deliver now; Claude and
      // Codex): the screen, fully parsed, read right before the paste. Anything but the agent's own empty placeholder
      // in its composer, and nothing is written. (With a cover line typed, the composer holds Workspace's own text.)
      if (!typedCover) {
        const veto = await this.composerVetoesWrite(id, session)
        if (veto) return { typed: false, submitted: false, method, heldForHuman: true, heldByComposer: veto }
        if (this.sessions.get(id) !== session) return { typed: false, submitted: false, method }
        if (!fence.clear()) return { typed: false, submitted: false, method, heldForHuman: true }
        if (session.kind === 'codex' && guard) {
          // The checks above, again after the screen read's await: the paste follows in this same tick.
          const turn = this.codexStateOf(session, Date.now())
          const own = !guard.humanRequested && !guard.redelivery
          if (turn === 'blocked' || (own && (turn === 'working' || session.codexHumanPendingAt != null))) return { typed: false, submitted: false, method, heldForTurn: true }
        }
      }
      this.noteBriefDelivered(id, session)
      const payload = PASTE_START + sanitizePasteBody(body) + PASTE_END
      session.lastBriefTypedAt = typedAt
      if (FEATURES.founderTools) this.humanPrompts.noteTyped(id, sanitizePasteBody(body)) // Workspace's text is never recorded as the human's (ALIGN r2: relay is founder-only)
      receipt?.setTypedAt(typedAt)
      this.ownWriteStarts(session)
      if (!fence.write(payload)) return { typed: false, submitted: false, method, heldForHuman: true }
      guard?.onTyped?.()
      if (session.kind === 'claude') session.claudeOwnBrief = guard && guard.submit !== false && !composerBefore.trim()
        ? { text: sanitizePasteBody(body).trim(), typedAt, revision: session.inputRevision ?? 0, ready: false,
          // 725: a command's permission travels with its saved entry: every later Enter asks it again.
          ...(guard.command && guard.stillWanted ? { wanted: guard.stillWanted } : {}),
          ...(arrivesAsPaste(sanitizePasteBody(body)) ? { blocked: OWN_PASTE_UNCHECKED, cover: typedCover } : {}) } : undefined
      const typed = await this.waitForWriteDrain(id, session, Buffer.byteLength(payload))
      if (!typed) {
        getLogger('pty').warn(`typeSubmit ${id}: agent did not read ${Buffer.byteLength(payload)} bytes of input — Enter withheld`)
        return { typed: false, submitted: false, method, typedAt }
      }
      await delay(SUBMIT_ENTER_DELAY_MS)
      if (this.sessions.get(id) !== session) return { typed: true, submitted: false, method, typedAt }
      // Keys pressed while the body drained are in the composer after it:
      // Enter now would submit the human's text with ours. Never.
      if (!fence.clear()) {
        return { typed: true, submitted: false, method, typedAt, interruptedByHuman: true }
      }
      if (guard?.submit === false) return { typed: true, submitted: false, method, typedAt, leftInComposer: true }
      // 278: once it has taken a turn, Claude re-asserts its terminal modes (`?2004h` with its mouse modes) the moment
      // it reads input, so our own paste restarts the settle clock and a one-shot read here called every brief after
      // the first "the pane went away". Same predicate, re-read until the window has run (bounded). Losing the
      // foreground, paste mode going off, a dialog or the pane closing still withhold the Enter at once, and the
      // result says which (enterWithheld) instead of a false "the pane went away".
      const enterDeadline = Date.now() + ENTER_RECHECK_MAX_MS
      for (;;) {
        if (this.sessions.get(id) !== session) return { typed: true, submitted: false, method, typedAt }
        const owned = await this.agentOwnsPaneForeground(session)
        if (session.dialog?.current) return { typed: true, submitted: false, method, typedAt, enterWithheld: 'dialog' }
        // 278 r3: a prompt's default is its option 1 (approve, pick, accept the plan): the hook saying blocked withholds now.
        if (session.kind === 'claude' && this.hookBusySessions.has(id)) return { typed: true, submitted: false, method, typedAt, enterWithheld: 'prompt' }
        if (!owned || session.agentPasteModeOn !== true) {
          // 445: a Codex whose start died with this brief in its composer drops it as an unsent draft.
          const again = await this.codexRedelivery(id, session, body, guard, typedAt)
          return again ?? { typed: true, submitted: false, method, typedAt, enterWithheld: 'not-agent' }
        }
        if (this.agentInputLive(session, Date.now()) || this.humanKeyedDuring(session, guard)) break
        if (Date.now() >= enterDeadline) return { typed: true, submitted: false, method, typedAt, enterWithheld: 'input-not-settled' }
        await delay(ENTER_RECHECK_POLL_MS)
      }
      if (!fence.clear()) return { typed: true, submitted: false, method, typedAt, interruptedByHuman: true }
      // 278 r3, FAIL CLOSED (r2 recognised prompt types one by one, and a blinking ⏺, AskUserQuestion and plan approval
      // slipped through): the Enter needs the screen to show Claude's composer holding this brief. Any doubt withholds it.
      if (session.kind === 'claude') {
        const withheld = await this.claudeEnterWithheld(id, session, sanitizePasteBody(body), composerBefore, guard)
        if (this.sessions.get(id) !== session) return { typed: true, submitted: false, method, typedAt }
        if (withheld === 'stopped' || !fence.clear()) return { typed: true, submitted: false, method, typedAt, interruptedByHuman: true }
        if (withheld) return { typed: true, submitted: false, method, typedAt, enterWithheld: withheld }
      }
      if (session.kind === 'antigravity') {
        const composer = antigravityComposer(session.screen ? await session.screen.read() : null)
        if (composer === null || composer.replace(/\s+/g, ' ').trim() !== sanitizePasteBody(body).replace(/\s+/g, ' ').trim()) return { typed: true, submitted: false, method, typedAt, enterWithheld: 'prompt' }
        if (!fence.clear()) return { typed: true, submitted: false, method, typedAt, interruptedByHuman: true }
      }
      try {
        session.claudeOwnBrief = undefined
        // 725: a command revoked after its paste is erased (Ctrl-U), never sent. The fence says no key came meanwhile.
        if (guard?.command && guard.stillWanted?.() === false) {
          fence.write('\x15')
          return { typed: false, submitted: false, method, withdrawn: true, withdrawnBy: 'workspace' }
        }
        if (!fence.write('\r')) return { typed: true, submitted: false, method, typedAt, interruptedByHuman: true }
        session.workspaceEnterAt = Date.now()
        if (guard?.sender?.user) session.replyHumanSubmitAt = Date.now()
      } catch {
        return { typed: true, submitted: false, method, typedAt } // PTY exited between body and Enter
      }
      const submitted = await this.waitForWriteDrain(id, session, 1)
      if (session.kind !== 'codex' || !submitted) return { typed: true, submitted, method, typedAt }
      // Busy Codex queues this in its composer. A second Enter can interrupt its
      // current turn, so retain today's single Enter and do not claim acceptance.
      if (busyCodex) return { typed: true, submitted: false, method, typedAt, queuedForAgent: true }
      // 445 (PM ruling 2): "taken" is Codex's own evidence: the prompt in its rollout (the receipt) or its UserPromptSubmit
      // hook, whichever comes first. Never the screen.
      const hookTook = (): boolean => (session.codexPromptHookAt ?? -Infinity) >= typedAt
      for (let attempt = 0; attempt < 2; attempt++) {
        const confirming = receipt?.confirm(sanitizePasteBody(body), { timeoutMs: CODEX_SUBMIT_CONFIRM_MS })
        const first = await Promise.race([confirming, this.untilCodexHookTook(session, hookTook, CODEX_SUBMIT_CONFIRM_MS)])
        // 517: both share one window. When the hook timer wins, the receipt's own answer (at most one poll later) still
        // decides; moving on without it sent an Enter Codex never needed while that read went on unheard.
        const proof = first?.status === 'timeout' && confirming ? await confirming : first
        if (proof?.status === 'confirmed' || hookTook()) {
          session.briefFailure = undefined
          return { typed: true, submitted: true, method, typedAt, confirmed: true }
        }
        // Mismatch means it DID accept something; another Enter is unsafe.
        if (attempt === 1 || proof?.status === 'mismatch' || !receipt?.retryAllowed) break
        if (this.sessions.get(id) !== session) break
        if (this.humanKeyedDuring(session, guard)) return { typed: true, submitted: false, method, typedAt, interruptedByHuman: true }
        if (!(await this.agentOwnsPaneForeground(session)) || !this.agentInputLive(session, Date.now()) || session.dialog?.current) break
        // A sibling can create its first rollout while the foreground probe
        // runs. Refresh the empty-search proof immediately before the retry.
        if (receipt.retryNeedsScan) {
          const late = await receipt.confirm(sanitizePasteBody(body), { timeoutMs: 0 })
          if (late.status === 'confirmed') {
            session.briefFailure = undefined
            return { typed: true, submitted: true, method, typedAt, confirmed: true }
          }
          if (!receipt.retryAllowed || late.status === 'mismatch') break
          if (!(await this.agentOwnsPaneForeground(session))) break
        }
        // Recheck after all asynchronous probes, including receipt IO.
        if (!fence.clear()
          || !this.agentInputLive(session, Date.now()) || session.dialog?.current || !receipt.retryAllowed) break
        try { if (!fence.write('\r')) break; session.workspaceEnterAt = Date.now() } catch { break }
        if (!await this.waitForWriteDrain(id, session, 1)) break
      }
      if (hookTook()) {
        session.briefFailure = undefined
        return { typed: true, submitted: true, method, typedAt, confirmed: true }
      }
      const again = await this.codexRedelivery(id, session, body, guard, typedAt)
      if (again) return again
      const reason = receipt?.failureReason ?? 'brief not taken'
      session.briefFailure = reason === 'brief not taken' ? reason : undefined
      if (reason === 'brief not taken') this.codexLifecycle.delete(id)
      return { typed: true, submitted: false, method, typedAt, reason }
    } finally { receipt?.dispose() }
  }

  /** Resolve true once node-pty has handed every queued byte to the kernel,
   *  false if the reader stalls past the bound or the pane goes away. A pty
   *  whose queue can't be inspected gets a size-scaled wait instead. */
  private async waitForWriteDrain(id: string, session: PTYSession, bytes: number): Promise<boolean> {
    const kb = Math.max(1, Math.ceil(bytes / 1024))
    if (pendingPtyWriteBytes(session.pty) === null) {
      await delay(Math.min(DRAIN_FALLBACK_MAX_MS, kb * DRAIN_FALLBACK_PER_KB_MS))
      return this.sessions.get(id) === session
    }
    const deadline = Date.now() + DRAIN_TIMEOUT_BASE_MS + kb * DRAIN_TIMEOUT_PER_KB_MS
    for (;;) {
      if (this.sessions.get(id) !== session) return false
      if (!pendingPtyWriteBytes(session.pty)) return true
      if (Date.now() >= deadline) return false
      await delay(DRAIN_POLL_MS)
    }
  }

  resize(id: string, cols: number, rows: number): void {
    // Guard against non-positive dimensions. node-pty's ConPTY backend
    // throws (and can destabilise the pseudoconsole) when asked to resize to
    // 0 cols/rows — which a layout transition can momentarily produce. A
    // resize to a degenerate size is never meaningful, so drop it.
    if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols < 1 || rows < 1) return
    try {
      const s = this.sessions.get(id)
      if (!s) return
      s.cols = Math.floor(cols)
      s.rows = Math.floor(rows)
      s.pty.resize(s.cols, s.rows)
      s.screen?.resize(s.cols, s.rows)
      s.signInScreen?.resize(s.cols, s.rows)
    } catch {
      // Session may have exited between the resize request and here
    }
  }

  kill(id: string): void {
    let teardownError: unknown = null
    this.budgetQueuedAt.delete(id)
    this.budgetWaiters.delete(id)
    this.humanBudgetWaiters.delete(id)
    if (!this.budgetWaiters.size && this.budgetRetryTimer) {
      clearTimeout(this.budgetRetryTimer)
      this.budgetRetryTimer = null
    }
    const session = this.sessions.get(id)
    if (session) {
      this.clearCodexWaiting(session)
      if (session.launchWatch) clearTimeout(session.launchWatch)
      session.launchToken = undefined
      // Flush (not dispose) so the buffered tail lands in the journal + reaches
      // the renderer before teardown — a restartLeaf/replaceTabTree kill during
      // heavy output would otherwise drop the pane's final batch (dispose drops
      // up to flushBytes, and the onExit flush is a no-op after dispose). The
      // session is still registered here, so onFlush finds its journalKey.
      session.coalescer.flush()
      // 439 r3 (Hana #3): the PTY is logically gone, so its pane token is too, now, not at the asynchronous OS exit
      // (a released pane keeps its leaf, which would otherwise still map the token to its project). Only this PTY's
      // own token: a respawn under the same session id keeps its newer one.
      if (session.paneToken) dropPaneToken(id, session.paneToken)
      // Through the tracker: a quit that follows waits for this exit but never hangs it up a second time (293).
      this.exitTracker.hangUp(session.pty)
      // 686b r3 (the agent's #2): from here the process is hung up. A teardown step that throws neither skips the rest nor hides
      // that: every step runs, and the first error is rethrown at the end marked `hungUp`, so an account move knows the
      // agent was stopped and brings it back.
      const step = (fn: () => void): void => { try { fn() } catch (err) { teardownError ??= err } }
      step(() => { void removeAntigravityTempDir(session.antigravityTempDir) })
      step(() => session.screen?.dispose())
      session.screen = null
      step(() => session.signInScreen?.dispose())
      session.signInScreen = null
      this.sessions.delete(id)
      this.humanPrompts.forgetPty(id)
      step(() => this.endStartWatch(session, 'closed'))
      // A closed agent frees a slot: the head of the queue gets it now, not on the next slow retry (308: any waiter;
      // the slot is reserved for it, so nobody else can take it meanwhile, and it must not sit idle for 15 s).
      this.budgetQueuedAt.delete(id)
      this.budgetWaiters.delete(id)
      this.humanBudgetWaiters.delete(id)
      if (isAgentSession(session.kind) && this.budgetWaiters.size) this.scheduleBudgetRetry(0)
    }
    // WS-027: what waited for this terminal can never reach it now (kill,
    // release for archive or account move, respawn).
    this.forgetHookWake(id)
    void this.draftInbox.dropPane(id, "the pane's terminal closed or was replaced before delivery; resend it if still needed")
    if (teardownError !== null) {
      const err = teardownError instanceof Error ? teardownError : new Error(String(teardownError))
      throw Object.assign(err, { hungUp: true as const })
    }
  }

  /** Kill a PTY WITHOUT broadcasting its exit. For archiving: the pane stays
   *  in the tree, and an exit event would make the renderer collapse it. */
  release(id: string): void {
    if (!this.sessions.has(id)) return
    this.shutdownSessions.add(id)
    this.kill(id)
  }

  /** Release a PTY (no exit broadcast) and resolve once its process has
   *  exited, or after `timeoutMs`. For an account move: the agent's final
   *  transcript writes must land before the conversation is copied. */
  async releaseAndWait(id: string, timeoutMs = 5000): Promise<void> {
    const session = this.sessions.get(id)
    if (!session) return
    const exited = session.exited
    // 686b r4 (the agent's r3 #2): a teardown step that throws after the hangup still waits (bounded) for the process to exit,
    // then reports the error, so whoever brings the agent back finds its conversation's writer released.
    let teardown: unknown = null
    try { this.release(id) } catch (err) {
      if ((err as { hungUp?: unknown } | null)?.hungUp !== true) throw err
      teardown = err
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([exited, new Promise<void>((r) => { timer = setTimeout(r, timeoutMs) })])
    if (timer) clearTimeout(timer)
    if (teardown !== null) throw teardown
  }

  /** Live facts an account move checks before releasing a pane (S4).
   *  `draft`: the composer is touched — any real key press since Workspace
   *  last delivered to it (WS-027 r7, the same rule as queueInput). Focus and
   *  mouse reports never count. */
  /** 263: what the agent has armed RIGHT NOW (a fresh D30 check of this pane: process table + its transcript,
   *  not the display's throttled cache), for the account move's re-arm line. [] = nothing armed;
   *  null = could not be read (the caller decides). */
  /** 571: the D30 check says something of this agent's is running or armed (Pulse: such a pane is not hung). */
  monitoringActive(id: string, now: number = Date.now()): boolean {
    return this.monitoring.get(id, now)?.active === true
  }

  /** 422: what a `monitoring` pane waits on, for its card (a fixed vocabulary; the evidence text stays here). */
  monitoringWaitOf(id: string, now: number = Date.now()): MonitoringWait | null {
    return this.monitoring.waitOf(id, now)
  }

  async freshMonitoringEvidence(id: string, now: number = Date.now()): Promise<string[] | null> {
    const s = this.sessions.get(id)
    if (!s || !isAgentSession(s.kind) || s.agentStartedAt === undefined) return null
    const r = await this.monitoring.checkNow(this.monitoringProbeOf(s), now)
    return r ? (r.active ? [...r.evidence] : []) : null
  }

  getMoveSnapshot(id: string, now: number = Date.now()): { state: AgentPaneState; draft: boolean; suspended: boolean; capacityStop?: { kind: 'usage' | 'model' | 'login'; at: number } } | null {
    const s = this.sessions.get(id)
    if (!s || !isAgentSession(s.kind)) return null
    // 640: an agent stopped at its usage limit or a sign-in prompt is done with its turn, and moving it is the remedy (its
    // limit menu reads `blocked`, and "the agent is blocked" refused every move, the founder's own included).
    // 720: the menu on screen is evidence too: a pane restarted onto it has only a stop older than its run.
    const stopped = this.capacityStopped(s, now) ?? this.limitMenuStop(s, now)
    this.composerHold(s, now) // 672b: settle first: a composer shown empty since is no longer touched
    const draft = stopped ? !this.stoppedComposerEmpty(s) : this.composerTouched(s)
    // 331 (571 × 578): a pane waiting for a free agent slot starts by itself, with its parked brief and its spawner's
    // start watch. A move would release it into an asleep pane that never starts, so the move, auto-switch, rebalance and
    // move-when-idle read it as `queued`, never `idle`. An account-walled launch is not this: moving it is the remedy.
    const queued = !s.accountAdmissionHeld && this.budgetHold(id) !== null
    return { state: queued ? 'queued' : stopped ? 'idle' : this.agentStateOf(s, now), draft, suspended: s.suspendedUntilReveal === true || !!s.pendingAutoCommand, ...(stopped ? { capacityStop: stopped } : {}) }
  }

  /** 720: Claude's limit menu is on this pane's screen (the whole received output parsed) and no turn is running. For
   *  moves only: the live-agent budget keeps 640's evidence. */
  private limitMenuStop(s: PTYSession, now: number): { kind: 'usage'; at: number } | null {
    if (s.kind !== 'claude' || s.suspendedUntilReveal || s.pendingAutoCommand || s.launchFailure) return null
    if (!s.screen || s.screen.behind || !limitMenuOnScreen(s.screen.readNow())) return null
    return this.agentStateOf(s, now) === 'working' ? null : { kind: 'usage', at: now }
  }

  /** 720: may a STOPPED agent be restarted without losing a human's draft? It can never draw an empty composer again (its
   *  menu is there), so the proof is 672b's key replay: every key since the composer was last known empty leaves it empty
   *  (keys that answered the menu never reach it). No key the machine did not see, and no text visible in the box. Never
   *  keystroke age. */
  private stoppedComposerEmpty(s: PTYSession): boolean {
    if (s.kind !== 'claude') return !this.composerTouched(s)
    const composer = this.composerOf(s)
    if (composer.phase === 'pending') return false
    const seen = Math.max(s.composerCleanAt ?? -Infinity, composer.state.lastKeyAt ?? -Infinity)
    if (s.lastHumanKeyAt != null && s.lastHumanKeyAt > seen) return false
    return !s.screen || claudeComposerReading(s.screen.readNow()) !== 'text'
  }

  /** The kernel's PTY cap, read once. Null = unknown (guard disabled). */
  private getPtyMax(): number | null {
    if (this.ptyMax === undefined) this.ptyMax = readPtyMax()
    return this.ptyMax
  }

  /** Test seam: pin the cap instead of asking the kernel. */
  setPtyMaxForTest(max: number | null): void {
    this.ptyMax = max
  }

  /** Counts this process's open kernel ptys; null = unknown. */
  private ptmxCounter: () => number | null = () => countPtmxFds()

  /** Test seam: replace the ptmx fd counter. */
  setPtmxCounterForTest(counter: (() => number | null) | null): void {
    this.ptmxCounter = counter ?? (() => countPtmxFds())
  }

  /** Kernel ptys held: the ptmx fd count, never less than the live sessions
   *  (each holds at least its master). */
  private ptyUsed(): number {
    let fds: number | null = null
    try {
      fds = this.ptmxCounter()
    } catch {
      fds = null
    }
    return Math.max(this.sessions.size, fds ?? 0)
  }

  /** Kernel ptys this app holds against the kernel cap. */
  getPtyUsage(): PtyUsage {
    const max = this.getPtyMax()
    const used = this.ptyUsed()
    return { used, max, level: ptyBudgetLevel(used, max) }
  }

  setPtyPressureListener(listener: ((usage: PtyUsage, exhausted: boolean) => void) | null): void {
    this.ptyPressureListener = listener
  }

  /** `force`: a spawn just failed or was refused — tell the listener even
   *  when the count reads ok. */
  private notePtyPressure(force = false): void {
    if (!this.ptyPressureListener) return
    const usage = this.getPtyUsage()
    if (usage.level === 'ok' && !force) return
    try {
      this.ptyPressureListener(usage, force)
    } catch {
      /* a failing listener must never fail the spawn that fed it */
    }
  }

  setArchivedWaker(waker: ((sessionId: string) => string | null) | null): void {
    this.archivedWaker = waker
  }

  setPtyHoldingSummary(provider: (() => string) | null): void {
    this.ptyHoldingSummary = provider
  }

  private holdingSummary(): string | undefined {
    try {
      return this.ptyHoldingSummary?.() || undefined
    } catch {
      return undefined
    }
  }

  /** 630: only the complete residency census can prove absence; a failed lookup cannot. */
  codexRuntimeFacts(id: string): import('./agent-last-message').CodexRuntimeFacts | undefined {
    const s = this.sessions.get(id)
    if (!s || s.kind !== 'codex') return undefined
    return { startedAt: s.agentStartedAt ?? s.spawnedAt, lastOutputAt: s.lastOutputAt,
      absent: this.agentProvenGone(s) && this.providerConfirmedAbsent(s), now: Date.now() }
  }

  /** The runtime facts the archive GC needs about one live session. */
  getSessionRuntime(id: string): {
    kind: string
    pid: number
    visible: boolean
    lastVisibleAt: number
    lastOutputAt: number
    lastAgentOutputAt: number
    lastHumanInputAt: number
    /** 335 r3: work evidence only (see the session field); 0 when none was seen. */
    lastWorkEvidenceAt: number
    /** 618: the idle clock (`agentActivityAt`): what the archive's idle floor and `agent-gc.idleSince` read. */
    activityAt: number
  } | null {
    const s = this.sessions.get(id)
    if (!s) return null
    return {
      kind: s.kind,
      pid: s.pty.pid,
      visible: onScreen(s),
      lastVisibleAt: s.lastVisibleAt,
      lastOutputAt: s.lastOutputAt,
      lastAgentOutputAt: s.lastAgentOutputAt,
      lastHumanInputAt: s.lastHumanInputAt ?? 0,
      lastWorkEvidenceAt: s.lastWorkEvidenceAt ?? 0,
      activityAt: this.activityClock(s),
    }
  }

  /** 618: when this agent last did something, for every idle clock: its hooks and the human's keys once its run has
   *  proven hooks, else its output (`shared/work-activity.agentActivityAt`). */
  private activityClock(s: PTYSession): number {
    return agentActivityAt(this.activityFacts(s))
  }

  private activityFacts(s: PTYSession, now = Date.now()): ActivityFacts {
    return {
      kind: s.kind, lastOutputAt: s.lastOutputAt, startedAt: s.agentStartedAt ?? s.spawnedAt,
      turnSeenAt: s.turnSeenAt, sessionStartAt: s.sessionStartAt, lastWorkEvidenceAt: s.lastWorkEvidenceAt,
      restProven: this.restProven(s, now), turnOpen: this.turnOpen(s), now,
    }
  }

  /** L1 r3 (review r2 item 1): the newest read of this pane's own conversation found its turn unfinished. Sticky until a
   *  newer read says otherwise: the sweep runs every few minutes and must not lose a long tool call between reads. */
  private turnOpen(s: PTYSession): boolean {
    const r = s.claudeRestRead
    if (s.kind !== 'claude' || !r?.open || r.startedAt !== s.agentStartedAt) return false
    return (tabStore.findPaneBySessionId?.(s.id)?.leaf.claudeSessionId ?? s.assignedClaudeSessionId) === r.conversationId
  }

  /** L1 r2 (review item 1): a hookless Claude run is at rest only on proof: a read of ITS conversation file, at most
   *  REST_READ_FRESH_MS old, taken after anything was last put into the pane (a key, a brief, a paste, a tool), says the
   *  last turn ended. No read, a stale one, another conversation or an input since: not proven. */
  private restProven(s: PTYSession, now: number): boolean {
    const r = s.claudeRestRead
    if (s.kind !== 'claude' || !r?.ended || now - r.checkedAt > REST_READ_FRESH_MS) return false
    const conversation = tabStore.findPaneBySessionId?.(s.id)?.leaf.claudeSessionId ?? s.assignedClaudeSessionId
    if (conversation !== r.conversationId) return false
    return r.checkedAt > Math.max(s.agentStartedAt ?? s.spawnedAt, s.lastHumanInputAt ?? 0, s.lastBriefTypedAt ?? 0, s.claudeToolSeenAt ?? 0, s.turnSeenAt ?? 0)
  }

  /** L1 H: the 618 clock and the work clock side by side (`idleClockV2` picks which one `activityClock` is). */
  private idleClocks(s: PTYSession): { legacy: number; work: number } {
    const f = this.activityFacts(s)
    return { legacy: agentActivityAtLegacy(f), work: agentWorkClockAt(f) }
  }

  /** 618: the idle clock of one live session (undefined when there is none). */
  activityAt(id: string): number | undefined {
    const s = this.sessions.get(id)
    return s ? this.activityClock(s) : undefined
  }

  getSession(id: string): PTYSession | undefined {
    const session = this.sessions.get(id)
    if (session?.budgetHeld) {
      const hold = this.budgetHold(id)
      // 328 integration: the visible status carries BudgetFull's fields only (538's position and priority), never the tier.
      // Q2: and the level it ranks at, who set it and why, and once raised by waiting the whole minutes waited (whole
      // minutes, so 655's per-poll delta does not resend a queued row every 2 s).
      if (hold) session.budgetHeld = { live: hold.live, budget: hold.budget, position: hold.position, priority: hold.priority, level: hold.level, ...(hold.raised ? { raised: hold.raised, waitedMs: Math.floor(hold.waitedMs / 60_000) * 60_000 } : {}), ...(hold.by ? { by: hold.by } : {}), ...(hold.why ? { why: hold.why } : {}), ...(hold.memory ? { memory: true as const } : {}), ...(hold.admission ? { admission: hold.admission } : {}) }
    }
    return session
  }

  /** PID of the running PTY process, or null if we don't have that session. */
  getPid(id: string): number | null {
    return this.sessions.get(id)?.pty.pid ?? null
  }

  /** Wall-clock ms the PTY was created, or null if the session is gone.
   *  Detection reads this at attempt time (not schedule time) so the 15s
   *  sweep uses the true spawn moment for long-lived panes. */
  getSpawnedAt(id: string): number | null {
    return this.sessions.get(id)?.spawnedAt ?? null
  }

  listSessions(): { id: string; cwd: string; kind: string; domainId: string | null; pid: number; lastOutputAt: number; lastAgentOutputAt?: number; lastHumanInputAt?: number; lastHumanActedAt?: number }[] {
    return Array.from(this.sessions.values()).map((s) => ({
      id: s.id,
      cwd: s.cwd,
      kind: s.kind,
      domainId: s.domainId,
      pid: s.pty.pid,
      lastOutputAt: s.lastOutputAt,
      lastAgentOutputAt: s.lastAgentOutputAt,
      lastHumanInputAt: s.lastHumanInputAt,
      lastHumanActedAt: s.lastHumanActedAt,
    }))
  }

  /**
   * The agent panes worth confirming about before teardown, WITH the state
   * that makes each one worth confirming about. Drives the quit dialog and the
   * tab/pane close confirm.
   *
   * Derived from agentStateOf — the same call the sidebar dot makes — so the
   * dialog can never name a pane the UI shows as idle, or call a blocked pane
   * "running" (#102). `only`, when given, restricts the check to those session
   * ids (used by the close guard, which only cares about the pane being
   * closed).
   *
   * No windowMs parameter: it used to be one, and two callers passing two
   * windows for the same question is a third way for the answer to drift. The
   * window is AGENT_BUSY_WINDOW_MS, everywhere.
   */
  getBusyAgents(only?: Iterable<string>): Array<{ sessionId: string; state: AgentPaneState; dialog?: AgentDialog['kind'] }> {
    const now = Date.now()
    const ids = only ? new Set(only) : null
    const out: Array<{ sessionId: string; state: AgentPaneState; dialog?: AgentDialog['kind'] }> = []
    for (const s of this.sessions.values()) {
      if (ids && !ids.has(s.id)) continue
      if (!isAgentSession(s.kind)) continue
      const state = this.agentStateOf(s, now)
      // 373: say which startup screen holds it (quit-guard does not warn about a sign-in screen).
      // 373 r6: a pending sign-in whose screens are gone (the human has not said "I've signed in" yet) is not named as a
      // sign-in screen here: the CLI may be working by now, and a quit must then ask (quit-guard skips setup screens).
      const dialog = s.dialog?.current && (s.dialog.current.kind !== 'login' || s.dialog.signInScreenUp) ? s.dialog.current.kind : undefined
      if (isBusyAgentState(state)) out.push({ sessionId: s.id, state, ...(dialog ? { dialog } : {}) })
    }
    return out
  }

  /** Ids only, for callers that just need the count or membership. */
  getBusyClaudeSessionIds(only?: Iterable<string>): string[] {
    return this.getBusyAgents(only).map((a) => a.sessionId)
  }

  /**
   * What the renderer needs to decide whether an agent pane is really still
   * starting. `painted` is the positive signal the spawn curtain lifts on:
   * main watched every byte since spawn, so it is true even when the pane
   * subscribed afterwards and has nothing left to observe.
   */
  async getAgentPaneState(id: string): Promise<{
    alive: boolean
    painted: boolean
    paintedAt: number
    hasOutput: boolean
    lastOutputAt: number
    /** GROUND TRUTH: a claude/codex process is running under this PTY right
     *  now. Frame-character detection turned out to be far too narrow — a pane
     *  actively running Claude can emit no box-drawing characters at all — so
     *  "is the agent up" is answered by looking for the process, not by
     *  guessing from bytes. */
    agentProcessAlive: boolean
    /** The agent's resume is still ahead of its first paint: the pane is
     *  suspended (the resume fires on reveal), or the resume was typed — by a
     *  wake, an eager boot or a fresh spawn — and has not drawn yet. Such a
     *  pane will reprint its own conversation, so the renderer must not replay
     *  the journal in front of it. The trigger reports `fired: false` for all
     *  of these, which is why the renderer asks here. */
    resumePending: boolean
  }> {
    const s = this.sessions.get(id)
    if (!s) {
      return {
        alive: false,
        painted: false,
        paintedAt: 0,
        hasOutput: false,
        lastOutputAt: 0,
        agentProcessAlive: false,
        resumePending: false,
      }
    }
    return {
      alive: true,
      painted: s.sawAgentPaint,
      paintedAt: s.paintedAt,
      hasOutput: s.lastOutputAt > 0,
      lastOutputAt: s.lastOutputAt,
      agentProcessAlive: isAgentSession(s.kind) ? await this.hasLiveAgentProcess(s) : false,
      resumePending:
        isAgentSession(s.kind) &&
        (s.suspendedUntilReveal === true || ((s.agentStartedAt ?? 0) > 0 && !s.sawAgentPaint)),
    }
  }

  /**
   * The PTY-side facts the liveness classifier needs (agent-liveness.ts).
   *
   * Kept here rather than re-derived by the sweeper because `deferred` — a
   * suspended pane, or a restored one whose resume has not fired — is the
   * difference between "asleep on purpose" and "its agent died", and only this
   * class knows it. A sweeper guessing at that would flag most of a fleet that
   * had just been put to sleep.
   */
  async agentLivenessFacts(id: string): Promise<{
    kind: string
    startedAt: number
    lastAgentOutputAt: number
    deferred: boolean
    agentProcessAlive: boolean | null
    cliMissing?: AgentCli
  } | null> {
    const s = this.sessions.get(id)
    if (!s || !isAgentSession(s.kind)) return null
    const deferred = s.suspendedUntilReveal === true || (s.pendingAutoCommand !== undefined && s.agentStartedAt === undefined)
    return {
      kind: s.kind,
      startedAt: s.agentStartedAt ?? s.spawnedAt,
      lastAgentOutputAt: s.lastAgentOutputAt,
      deferred,
      // A deferred pane is SUPPOSED to have no agent process; probing it would
      // cost a process walk to learn nothing.
      agentProcessAlive: deferred ? null : await this.hasLiveAgentProcess(s),
      ...(s.cliMissing && s.hookSeenAt === undefined && !s.sawAgentPaint ? { cliMissing: s.cliMissing } : {}),
    }
  }

  /** Is an agent process alive under this PTY? Cached briefly — the answer
   *  costs a process walk, and the curtain may ask repeatedly while waiting. */
  private async hasLiveAgentProcess(s: PTYSession): Promise<boolean> {
    const now = Date.now()
    if (s.agentProcessCheckedAt && now - s.agentProcessCheckedAt < AGENT_PROCESS_CACHE_MS) {
      return s.agentProcessAlive ?? false
    }
    let alive = false
    try {
      const { findAgentDescendantPid } = await import('./claude-discovery')
      alive = (await findAgentDescendantPid(s.pty.pid, s.kind === 'antigravity' ? 'antigravity' : s.kind === 'codex' ? 'codex' : 'claude')) != null
    } catch {
      // Discovery unavailable (platform quirk) — say "no" rather than
      // revealing the shell on a guess.
      alive = false
    }
    s.agentProcessAlive = alive
    s.agentProcessCheckedAt = Date.now()
    return alive
  }

  /** Does an agent own this pane tty's FOREGROUND process group right now?
   *  The queue-input gate's authoritative signal (see the INPUT_* constants);
   *  claude-discovery reads it off the shared ps snapshot. Cached briefly per
   *  session, same as the liveness memo; also maintains the first-owned stamp
   *  the maturity entrance reads (cleared on loss, so a restarted or resumed
   *  agent re-matures rather than inheriting a predecessor's tenure). */
  private async agentOwnsPaneForeground(s: PTYSession): Promise<boolean> {
    const now = Date.now()
    // The memo is only as good as the terminal it described: an input-mode
    // change after the observation (the agent exiting, a shell prompt coming
    // back) invalidates it.
    const memoCurrent = (s.agentFgObservedAt ?? -Infinity) > (s.agentPasteModeChangedAt ?? -Infinity)
    if (s.agentFgCheckedAt && now - s.agentFgCheckedAt < AGENT_PROCESS_CACHE_MS && memoCurrent) {
      return s.agentFgOwned ?? false
    }
    let owned = false
    let observedAt = 0
    try {
      const { agentForegroundObservation } = await import('./claude-discovery')
      const seen = await agentForegroundObservation(s.pty.pid, s.kind === 'antigravity' ? 'antigravity' : s.kind === 'codex' ? 'codex' : 'claude', !s.launchReady)
      owned = seen.owned === true
      observedAt = Number.isFinite(seen.takenAt) ? seen.takenAt : 0
    } catch {
      owned = false // no answer → never type on a guess
    }
    s.agentFgOwned = owned
    s.agentFgObservedAt = observedAt
    s.agentFgCheckedAt = Date.now()
    if (owned && observedAt > (s.launchFailedAt ?? Infinity) && this.agentInputLive(s, now)) {
      s.launchFailure = undefined
      s.launchFailedAt = undefined
    }
    if (owned) s.agentFgFirstOwnedAt ??= s.agentFgCheckedAt
    else s.agentFgFirstOwnedAt = undefined
    if (owned) { s.agentEverOwned = true; s.agentFgLostAt = undefined }
    else if (s.agentEverOwned) s.agentFgLostAt ??= s.agentFgCheckedAt
    // 579: gone for good, as agentStateOf reads it. A crash leaves no mark and sends no clear, and this may be all that shows it.
    if (s.agentFgLostAt !== undefined && s.agentFgCheckedAt - s.agentFgLostAt >= AGENT_EXIT_CONFIRM_MS) this.retireProgramStatus(s)
    return owned
  }

  /** Is the agent's INPUT LAYER provably live? Its TUI turned bracketed paste
   *  on, the mode has held for INPUT_MODE_SETTLE_MS, and the foreground answer
   *  was observed after that change (see the founder.139 note on the INPUT_*
   *  constants). Pure read of in-memory state; absent evidence is "no". */
  private agentInputLive(s: PTYSession, now: number): boolean {
    if (s.kind === 'antigravity' && (!s.antigravitySeenPrompt || antigravityComposer(s.screen?.readNow() ?? null) === null)) return false
    if (s.agentPasteModeOn !== true || s.agentPasteModeChangedAt == null) return false
    if (now - s.agentPasteModeChangedAt < INPUT_MODE_SETTLE_MS) return false
    return (s.agentFgObservedAt ?? -Infinity) > s.agentPasteModeChangedAt
  }

  /** Per-chunk bookkeeping for agent panes: the bracketed-paste mode the
   *  terminal is in, and any short-lived output taps. */
  private observeAgentOutput(s: PTYSession, data: string): void {
    if (!s.launchReady && s.launchWrittenAt !== undefined) s.launchOutput = ((s.launchOutput ?? '') + visibleText(data)).slice(-8000)
    // 445: a Codex launch's start, from its own screen, while it matters (until it is up and its start watch is over).
    if (s.kind === 'codex' && s.codexBoot && (s.codexBoot.phase !== 'up' || s.codexStartWatching)) {
      const { boot, draftLost } = scanCodexBoot(s.codexBoot, data)
      s.codexBoot = boot
      if (this.codexStarting(s) && !boot.exited && !s.codexWaitingTimer) this.watchCodexWaiting(s)
      if (draftLost) s.codexDraftLostAt = Date.now()
    }
    const scan = (s.inputModeCarry ?? '') + data
    if (scan.includes('\x1b[?')) {
      let on: boolean | undefined
      let sawOff = false
      PRIVATE_MODE_RE.lastIndex = 0
      for (let m = PRIVATE_MODE_RE.exec(scan); m; m = PRIVATE_MODE_RE.exec(scan)) {
        if (m[1].split(';').includes('2004')) { on = m[2] === 'h'; if (!on) sawOff = true }
      }
      if (on !== undefined) {
        // Every transition counts, even back to the same value: Claude's init
        // toggles it, and the settle window must run from the last one.
        s.agentPasteModeOn = on
        s.agentPasteModeChangedAt = Date.now()
        // 230: paste mode OFF = the TUI that drew any dialog is gone (it quit, or the shell started a program) —
        // even when the shell's prompt turns it back on in the same chunk.
        if (sawOff && s.dialog?.current) this.noteDialog(s, { closed: s.dialog.reset() ?? undefined })
      }
    }
    if (s.kind === 'antigravity' && /\x1b\[2J/.test(data)) s.resumedPromptOutput = ''
    s.resumedPromptOutput = ((s.resumedPromptOutput ?? '') + (s.kind === 'antigravity' ? data : visibleText(data))).slice(-4000)
    if (s.kind === 'antigravity' && antigravityPromptReady(s.resumedPromptOutput)) s.antigravitySeenPrompt = true
    if (isAgentSession(s.kind) && s.screen !== null) this.screenOf(s).feed(data)
    this.mirrorForSignIn(s, data)
    this.noteDialog(s, this.dialogWatch(s).feed(data, Date.now()))
    this.rememberSignIn(s)
    this.startSignInMirror(s)
    // Keep a tail that could hold the start of a split sequence — but never a
    // COMPLETE one, or it would be counted again with the next chunk.
    const esc = data.lastIndexOf('\x1b')
    const tail = esc >= 0 ? data.slice(esc) : ''
    s.inputModeCarry = tail.length < INPUT_MODE_CARRY_CHARS && !/[hl]$/.test(tail) && !/^\x1b\[\?[\d;]*[a-zA-Z]/.test(tail) ? tail : ''
    if (s.outputTaps) {
      for (const tap of s.outputTaps) {
        try {
          tap(data)
        } catch {
          /* an observer must never break the output path */
        }
      }
    }
  }

  /** QA-32: positive evidence from the resumed CLI, using the same blocked
   * latch and prompt-end detector as live approvals. Silence/asleep/booting
   * is never evidence that the human's pending permission disappeared. */
  restoredApprovalPromptGone(id: string): boolean {
    const s = this.sessions.get(id)
    if (!s || s.kind !== 'claude' || s.suspendedUntilReveal || s.pendingAutoCommand || !s.agentStartedAt) return false
    if (this.hookBusySessions.has(id) || s.dialog?.current) return false
    const visible = s.resumedPromptOutput ?? ''
    if (permissionPromptGone(visible)) return true
    // A positively ready, empty composer also proves absence. Never infer
    // this from an idle deferred shell, a partial boot or silence alone.
    return visible.endsWith('❯') && !visible.includes('doyouwantto') &&
      s.sawAgentPaint && this.promptReadyNow(s, Date.now()) && this.agentStateOf(s, Date.now()) === 'idle'
  }

  /** Observe an agent pane's raw output until the returned function is
   *  called. Used as delivery evidence (e.g. the composer rendering a paste);
   *  a missing pane returns a no-op. */
  tapAgentOutput(id: string, onData: (data: string) => void): () => void {
    const session = this.sessions.get(id)
    if (!session) return () => {}
    ;(session.outputTaps ??= new Set()).add(onData)
    return () => {
      session.outputTaps?.delete(onData)
    }
  }

  /** Clear an agent's composer that holds exactly one unsubmitted brief, typed
   *  at `typedAt`. The CALLER proves what the composer shows; this refuses
   *  unless nothing else can have been typed since (no later brief, no human
   *  keystroke) and the agent's input layer is verifiably live now — so the
   *  kill-line lands in the composer, never in a shell. Returns whether the
   *  Ctrl-U was written. */
  async clearUnsubmittedPaste(id: string, typedAt: number): Promise<boolean> {
    const session = this.sessions.get(id)
    if (!session || !isAgentSession(session.kind)) return false
    if (session.lastBriefTypedAt !== typedAt) return false
    if ((session.lastHumanInputAt ?? 0) >= typedAt) return false
    const fence = this.writeFence(id, session) // r6
    let owned = false
    try {
      owned = await this.agentOwnsPaneForeground(session)
    } catch {
      return false
    }
    if (this.sessions.get(id) !== session || !owned || !this.agentInputLive(session, Date.now())) return false
    if (session.lastBriefTypedAt !== typedAt || (session.lastHumanInputAt ?? 0) >= typedAt) return false
    try {
      return fence.write(COMPOSER_KILL_LINE)
    } catch {
      return false
    }
  }

  /**
   * Per-session display state for every live agent pane, keyed by session id.
   * One call feeds every status dot in the sidebar — polling this beats N
   * round-trips, and it is a pass over an in-memory map.
   *
   * Panes whose PTY is gone are simply absent; the renderer knows which
   * sessions it expects and renders anything missing as 'gone'.
   */
  /** When each agent session last produced output. Feeds the Recent list's
   *  "last activity" sort — the human's own interaction stamp lives on the tab
   *  in tab-store; this is the other half. */
  getAgentLastOutput(): Record<string, number> {
    const out: Record<string, number> = {}
    for (const s of this.sessions.values()) {
      if (s.kind !== 'claude' && s.kind !== 'codex' && s.kind !== 'antigravity') continue
      out[s.id] = s.lastOutputAt
    }
    return out
  }

  /** Has this pane's BOOT RENDER finished? Two entrances, either of which
   *  latches. Called from the classify paths, which the renderer polls every
   *  2s.
   *
   *  1. QUIET: the agent's UI painted and its output then stopped — the fast,
   *     precise entrance for a pane whose reprint has actually finished.
   *  2. GRACE: BOOT_REPRINT_GRACE_MS since the agent command started. This is
   *     the one #94 was missing. Entrance 1 alone is unreachable for a pane
   *     that is WORKING — a mid-turn Claude repaints its spinner in place many
   *     times a second and never leaves an INPUT_SETTLE_MS gap — so a pane
   *     briefed at spawn stayed 'starting' for its whole turn and the status
   *     bar tallied it as idle. It got worse still because entrance 1 also
   *     required frame characters Claude's current UI does not emit at all
   *     (see AGENT_RULE_RUN): before that was repaired, NO claude pane could
   *     ever settle, which is how a 50-agent fleet read `0 working · 49 idle`.
   *
   *  Delivered input latches directly (see markBootSettled) — bytes only reach
   *  an agent that is past its boot render, so a briefed agent is 'working'
   *  from its first output rather than after the grace. */
  private bootSettledNow(s: PTYSession, now: number): boolean {
    if (s.bootSettled) return true
    const startedAt = s.agentStartedAt ?? s.spawnedAt
    if (now - startedAt < INPUT_MIN_BOOT_MS) return false
    if (s.sawAgentPaint && now - s.lastOutputAt >= INPUT_SETTLE_MS) {
      // Quiet: the reprint finished, and everything before this moment was it.
      this.markBootSettled(s, { discardOutput: true })
      return true
    }
    if (now - startedAt >= BOOT_REPRINT_GRACE_MS) {
      // Still going after all that. A reprint is a burst, not a ten-second
      // unbroken stream — so KEEP the stamp: this pane is producing, and
      // discarding a live fact is what the whole bug was made of.
      this.markBootSettled(s)
      return true
    }
    return false
  }

  /** Latch the boot render as over. `discardOutput` also drops the
   *  agent-output stamp, for the entrances that prove nothing was in flight:
   *  what came before was the reprint, not work. */
  private markBootSettled(s: PTYSession, opts: { discardOutput?: boolean } = {}): void {
    if (s.bootSettled) return
    s.bootSettled = true
    if (opts.discardOutput) s.lastAgentOutputAt = 0
  }

  /**
   * THE state of one agent pane — the single answer every consumer uses: the
   * sidebar dots, the status-bar tallies, and the quit/close guard.
   *
   * Before this existed the guard re-derived the question from two scalars and
   * disagreed with the display (#102): it counted booting panes and suspended
   * panes as busy, so quit warned about agents the human could see were doing
   * nothing. The special cases below (suspended, still-booting) are exactly why
   * a second implementation could never keep up — they live here, once.
   */
  private agentStateOf(s: PTYSession, now: number): AgentPaneState {
    // A suspended pane is a bare shell holding a deferred resume — the
    // classifier would read it as forever-'starting' (alive, no paint, no
    // output). To the human it is an idle agent that wakes on click.
    if (s.launchFailure) return 'gone'
    if (s.briefFailure) return 'unknown'
    if (s.suspendedUntilReveal) return 'idle'
    // Same for a restored pane whose deferred resume has not fired yet (its
    // TerminalPane never mounted): no agent is running, nothing is starting.
    if (s.pendingAutoCommand && s.agentStartedAt === undefined) return 'idle'
    // The CLI isn't installed (watchForMissingCli): no agent is running in
    // this pane, and it will not start. Not 'starting' — that was the lie.
    if (s.cliMissing && s.hookSeenAt === undefined && !s.sawAgentPaint) return 'gone'
    // 230 (QA-3): its agent quit to the shell — "Agent exited", never Idle. Seen by our own foreground probes (off it for a
    // while after owning it), or by the liveness sweep once hooks have made those probes unnecessary.
    if (s.agentEverOwned && s.agentFgLostAt !== undefined && now - s.agentFgLostAt >= AGENT_EXIT_CONFIRM_MS
      && s.agentFgCheckedAt !== undefined && now - s.agentFgCheckedAt <= 15_000 && s.agentFgOwned === false) return 'gone'
    try { if (this.exitedProbe?.(s.id)) return 'gone' } catch { /* no verdict is no evidence */ }
    // 230 (QA-3): a Claude dialog in front of the composer (folder trust…) is a prompt only the human can answer.
    if (s.dialog?.current) return 'blocked'
    // 579: the agent's own report (OSC 7501). Its blocked outranks every phase below, as a hook's does; its other states wait
    // for a settled boot, because a resume reprint is no turn.
    const reported = s.programStatus?.current()
    if (reported?.state === 'blocked') return 'blocked'
    if (s.kind === 'antigravity') {
      if (!s.launchReady) return 'starting'
      if (reported) return this.stateFromReport(s, reported, now)
      const leaf = tabStore.findPaneBySessionId(s.id)?.leaf
      if (antigravityGrowing(leaf?.antigravityTranscriptPath ?? (leaf?.antigravitySessionId ? antigravityTranscriptPath(leaf.antigravitySessionId) ?? undefined : undefined), now)) return 'working'
      return antigravityComposer(s.screen?.readNow() ?? null) === '' ? 'idle' : 'working'
    }
    const startedAt = s.agentStartedAt ?? s.spawnedAt
    const monitoring = this.monitoring.get(s.id, now)?.active === true
    const codexState = this.codexStateOf(s, now)
    if (s.kind === 'codex' && codexState) {
      // Native obligations win (codexStateOf), so a Codex hook's blocked has no stamp to lose to; anything else is its report's call.
      // 701b: a question TOOL still pending is proven; `awaiting` read from the final message is not.
      const asking = [...(this.codexWaitingTools.get(s.id)?.values() ?? [])].includes('awaiting')
      const own = reported ? this.stateFromReport(s, reported, now, { blocked: codexState === 'blocked', awaiting: codexState === 'awaiting', standing: asking, unprovenReport: this.reportUnproven(s) }, codexState) : codexState
      return settleAgentState(own, { now, startedAt, monitoring })
    }
    // Still booting (resume reprint in flight): 'starting', never
    // 'working' — unless a hook already proved it blocked, which outranks.
    if (!this.bootSettledNow(s, now)) {
      if (this.hookBusySessions.has(s.id)) return 'blocked'
      if (this.hookAwaitingSessions.has(s.id)) return 'awaiting'
      return 'starting'
    }
    // Always classified, report or not: it also latches prompt readiness and retires stale turn evidence.
    const classified = this.classifySettled(s, now)
    const own = reported
      ? this.stateFromReport(s, reported, now, { blocked: this.hookBusySessions.has(s.id), blockedAt: this.hookBlockedAt.get(s.id), awaiting: this.hookAwaitingSessions.has(s.id), standing: this.hookStandingAsks.has(s.id), unprovenReport: this.reportUnproven(s) }, classified)
      : classified
    return settleAgentState(own, { now, startedAt, monitoring })
  }

  /**
   * 701c: may the root's resting report end the stopped turn's question? Only when its number shows it is that turn's: above the root
   * number seen at every turn start since, and, if it already stood at a Stop, said by a turn that had reported `working` first.
   * Anything else keeps the pane awaiting.
   */
  private reportUnproven(s: PTYSession): boolean {
    return !s.reportStopSeen || (s.programStatus?.rootSeq ?? 0) <= (s.reportFloor ?? 0)
  }

  /** 579: what the report makes this pane, `hung` included: a `working` report the pane's own evidence no longer backs. */
  private stateFromReport(s: PTYSession, fact: ProgramStatusFact, now: number, hook?: HookFacts, classified?: AgentPaneState): AgentPaneState {
    const state = reportedPaneState(fact, hook, classified && { state: classified, now })
    // Output first: it is free, and it rules out nearly every pane before the transcript's stat.
    if (state !== 'working' || now - s.lastOutputAt <= HUNG_MS) return state
    const leaf = tabStore.findPaneBySessionId?.(s.id)?.leaf
    const transcriptAt = leaf ? transcriptWrittenAt(leaf) : null
    return reportIsHung(fact, { lastOutputAt: s.lastOutputAt, transcriptAt, turnSeenAt: s.turnSeenAt, now, asleep: asleepMs }) ? 'hung' : state
  }

  /** 671: what the agent's own OSC 7501 records say about asking, for Needs-you routing on the founder path
   *  (agent-toast-routing.ts): a record blocked on a question or a permission at any depth first (r1: a root blocked on auth
   *  must not hide a child's question), else the pane's record. Undefined when this run has not reported (or the flag is
   *  off). It decides nothing about input or pane state. */
  programStatusOf(id: string): ProgramStatusFact | undefined {
    const tracker = this.sessions.get(id)?.programStatus
    return tracker?.asking() ?? tracker?.current()
  }

  /** 671 D5: one line when a run's query is answered, and one more if no report follows within PROGRAM_STATUS_SILENT_MS:
   *  that run falls back to Workspace's own reading (hooks, screen, transcript), and a soak can count how often. */
  private noteProgramStatusQuery(s: PTYSession, tracker: ProgramStatusTracker): void {
    if (s.programStatusQueryTracker === tracker) return
    s.programStatusQueryTracker = tracker
    const log = getLogger('pty')
    log.info(`[7501] ${s.id}: answered the agent's OSC 7501 query`)
    const timer = setTimeout(() => {
      if (this.sessions.get(s.id) !== s || s.programStatus !== tracker || tracker.reported) return
      log.warn(`[7501] ${s.id}: no report ${PROGRAM_STATUS_SILENT_MS / 1000} s after its answered query; this run falls back to Workspace's own reading`)
    }, PROGRAM_STATUS_SILENT_MS)
    timer.unref?.()
  }

  /** 701: limit or sign-in, from this run's own report (671 follow-up 3); the agentPanes row carries only this word. */
  reportBlockOf(id: string): ReportBlock | undefined {
    return reportBlockOf(this.programStatusOf(id))
  }

  /** 579 r2: a report is one run's word, and a human's release one hang's. The same PTY outlives its agent (relaunch, promotion),
   *  and a crash sends no clear, so every end and start of a run retires both here: the next run must earn its own. */
  private retireProgramStatus(s: PTYSession): void {
    s.programStatus = undefined
    s.reportStopSeen = undefined
    s.hungReleasedAt = undefined
    s.codexWords = undefined
  }

  /** 727: a Codex pane's own terminal title, this run's, or undefined. */
  codexTerminalTitle(id: string): string | undefined {
    return this.sessions.get(id)?.codexWords?.title
  }

  /** 727 r2: did this run's title come after its last OSC 7501 report? Undefined: no title seen. */
  codexTitleNewer(id: string): boolean | undefined {
    const w = this.sessions.get(id)?.codexWords
    return w?.title === undefined ? undefined : w.titleSeq > w.reportSeq
  }

  /** 579: not for the budget sweep. Busy panes, and a hung one until a human has released it. */
  private heldFromSweep(s: PTYSession, state: AgentPaneState): boolean {
    return isBusyAgentState(state) || (state === 'hung' && !this.hungReleased(s.id))
  }

  /** 579: a human pressed Dismiss on this pane's hung finding, so the sweep may take it. Any output since cancels that: it came
   *  back, and if it hangs again it is a new case for a human. */
  releaseHung(id: string): void {
    const s = this.sessions.get(id)
    if (s) s.hungReleasedAt = Date.now()
  }

  hungReleased(id: string): boolean {
    const s = this.sessions.get(id)
    return !!s && s.hungReleasedAt !== undefined && s.hungReleasedAt > s.lastOutputAt
  }

  /** 671: the flag, read through a member: status-visibility-replay.test.ts runs `programStatusFields` from its source text
   *  with hand-listed bindings, where `FEATURES` does not exist (and this getter reads as off). */
  private get programStatusOn(): boolean {
    return FEATURES.programStatus
  }

  /** 579: the protocol's own words for a row, only when they are what decided `state`: a hook's blocked or awaiting, a boot and
   *  an exited agent all say something else, and calling those osc7501 would be a lie. `hung` counts: only a report leads there. */
  private programStatusFields(s: PTYSession, state: AgentPaneState): Pick<AgentActivitySnapshot, 'statusSource' | 'programStatus'> {
    // Flag off (public builds): nothing changes from before 579, not even a key.
    if (!this.programStatusOn) return {}
    const fact = s.programStatus?.current()
    // 671 D3: every agent row says who decided its state. `inferred`: Workspace's own reading (hooks, screen, transcript, a
    // boot); the run's report, when there is one, still rides along so a reader sees the agent's word beside it.
    if (!fact) return { statusSource: 'inferred' }
    const plain = reportedPaneState(fact)
    return { statusSource: state === plain || state === 'hung' || (plain === 'idle' && state === 'monitoring') ? 'osc7501' : 'inferred', programStatus: fact }
  }

  /** Native obligations win. Otherwise fresh current-run rollout facts correct
   * missed hooks in either direction, including quiet reasoning-only turns. */
  private codexStateOf(s: PTYSession, now: number): AgentPaneState | undefined {
    const hook = this.codexLifecycle.get(s.id)
    if (s.kind !== 'codex') return hook
    if (hook === 'blocked' || this.codexWaitingTools.get(s.id)?.size) return hook
    const e = s.codexTurnEvidence
    if (!e) return hook
    if (e.state === 'idle' && (s.lastOutputAt > e.outputAt || s.lastAgentOutputAt > e.agentOutputAt || (s.codexOutputVersion ?? 0) !== e.outputVersion)) {
      s.codexTurnInvalidatedAt = Math.max(s.codexTurnInvalidatedAt ?? -Infinity, e.at)
    }
    const valid = (e.state !== 'idle' || e.generation === s.residentGeneration) && now >= e.checkedAt && now - e.checkedAt <= 15_000
      && e.at <= now && e.at >= Math.max(s.agentStartedAt ?? s.spawnedAt, s.hookSeenAt ?? 0)
      && e.at > Math.max(s.lastHumanInputAt ?? 0, s.lastBriefTypedAt ?? 0)
      && e.conversationId === tabStore.findPaneBySessionId?.(s.id)?.leaf.codexSessionId
      && (e.state !== 'idle' || e.at > (s.codexTurnInvalidatedAt ?? -Infinity))
    if (!valid) return hook
    // notify can precede the task_complete write. Preserve its final question;
    // only a start from a newer turn makes that old question historical.
    if (e.state === 'idle' && hook === 'awaiting' && (e.startedAt ?? -Infinity) <= (s.hookSeenAt ?? Infinity)) return 'awaiting'
    return e.state
  }

  /** D30: has this run of the agent proven its prompt ready? Latched. */
  private promptReadyNow(s: PTYSession, now: number): boolean {
    if (s.promptReadyAt !== undefined) return true
    const startedAt = s.agentStartedAt ?? s.spawnedAt
    // Foreground ownership is refreshed asynchronously (kickStateProbes); a
    // stale cached answer is not evidence.
    const fgFresh = s.agentFgCheckedAt !== undefined && now - s.agentFgCheckedAt <= 5_000
    const ready = isPromptReady({
      inputDelivered: s.inputReady === true,
      // Keystrokes typed into the shell before the agent started prove nothing.
      humanTyped: (s.lastHumanInputAt ?? 0) > startedAt,
      hookSeen: s.hookSeenAt !== undefined,
      paintedQuietMs: s.sawAgentPaint ? now - s.lastOutputAt : null,
      foregroundOwnedMs: fgFresh && s.agentFgOwned && s.agentFgFirstOwnedAt !== undefined ? now - s.agentFgFirstOwnedAt : null,
      quietMs: now - s.lastOutputAt,
    })
    if (ready) s.promptReadyAt = now
    return ready
  }

  private classifySettled(s: PTYSession, now: number): AgentPaneState {
    const end = s.claudeTurnEnd
    const outputUnchanged = end && end.generation === s.residentGeneration
      && s.lastOutputAt <= end.outputAt && s.lastAgentOutputAt <= end.agentOutputAt
    if (end && !outputUnchanged) s.claudeTurnInvalidatedAt = Math.max(s.claudeTurnInvalidatedAt ?? -Infinity, end.at)
    // A new input/tool invalidates the older turn immediately, before the next file poll.
    const ended = s.kind === 'claude' && end && outputUnchanged && now - end.checkedAt <= 15_000
      && end.at >= Math.max(s.agentStartedAt ?? s.spawnedAt, s.lastHumanInputAt ?? 0, s.lastBriefTypedAt ?? 0, s.claudeToolSeenAt ?? 0)
      && end.conversationId === (tabStore.findPaneBySessionId?.(s.id)?.leaf.claudeSessionId ?? s.assignedClaudeSessionId)
    return classifyAgentPane(
      {
        alive: true,
        painted: s.sawAgentPaint,
        // The AGENT-attributed stamp: echo/repaint from the human's own
        // typing must not read as the agent working. hasOutput stays raw —
        // "has this pane ever painted anything" is a different question.
        lastOutputAt: ended ? 0 : s.lastAgentOutputAt,
        hookBlocked: this.hookBusySessions.has(s.id),
        hookBlockedAt: this.hookBlockedAt.get(s.id),
        recentOutputBytes: ended ? 0 : recentOutputBytes(s, now),
        hookAwaiting: this.hookAwaitingSessions.has(s.id),
        hasOutput: s.lastOutputAt > 0,
        promptReady: this.promptReadyNow(s, now),
      },
      now,
    )
  }

  /** D30 evidence for display, gathered asynchronously so the synchronous
   *  classifier can read it: foreground ownership for agents not yet proven
   *  ready (the shared ps snapshot, ~1s cache each), and the monitoring
   *  tracker (process tree + transcript schedules, every 15s). */
  private kickStateProbes(now: number): void {
    this.refreshClaudeTurnEvidence(now)
    this.endCodexHumanPendingOnScreen(now)
    this.refreshCodexTurnEvidence(now)
    // release348 run 5: also for a pane with nothing queued (its state, the reviewer and sleep read the latch).
    for (const s of this.sessions.values()) if (s.kind === 'codex' && s.dialog?.current) this.retireCodexStartScreenOnDisplay(s, now)
    // Every probe instant costs a fleet-wide ps (typing lag is P0), so the
    // cadence is FLEET-level, shared by every caller: one sweep instant per
    // READINESS_PROBE_MS for panes that may still be starting, and one per
    // READINESS_BACKOFF_MS for panes past the starting timeout (unknown: an
    // exited agent, or ps failing). All due panes are asked at that one
    // instant and share the one process snapshot. Per-pane stamps would let
    // staggered panes and callers spread into a ps every couple of seconds.
    const youngDue = now - this.lastYoungSweepAt >= READINESS_PROBE_MS
    const backoffDue = now - this.lastBackoffSweepAt >= READINESS_BACKOFF_MS
    if (youngDue || backoffDue) {
      let probedYoung = false
      let probedBackoff = false
      for (const s of this.sessions.values()) {
        if (!isAgentSession(s.kind) || (s.promptReadyAt !== undefined && !s.launchFailure) || s.suspendedUntilReveal) continue
        if (s.agentStartedAt === undefined) continue
        // A codex lifecycle state, or any hook, already answers: no ps needed.
        if (!s.launchFailure && (this.codexLifecycle.has(s.id) || s.hookSeenAt !== undefined)) continue
        const pastTimeout = now - s.agentStartedAt >= STARTING_TIMEOUT_MS
        if (pastTimeout ? !backoffDue : !youngDue) continue
        if (pastTimeout) probedBackoff = true
        else probedYoung = true
        void this.agentOwnsPaneForeground(s).catch(() => undefined)
      }
      // Stamp only windows that actually probed, so a pane crossing the
      // timeout is not starved by an empty earlier sweep.
      if (probedYoung) this.lastYoungSweepAt = now
      if (probedBackoff) this.lastBackoffSweepAt = now
    }
    void this.monitoring.maybeRefresh(() => this.monitoringProbes(now), now)?.catch(() => undefined)
  }

  /** QA-33: reuse the bounded, cached transcript reader. No file IO/parsing on the
   * synchronous sidebar/card/tally path; at most one read per pane every 5s.
   * Missing evidence never means ended, and pre-relaunch history cannot settle a new run. */
  private refreshClaudeTurnEvidence(now: number): void {
    for (const s of this.sessions.values()) {
      if (s.kind !== 'claude' || s.suspendedUntilReveal || s.pendingAutoCommand || s.agentStartedAt === undefined
        || s.claudeTurnProbePending || now - (s.claudeTurnProbeAt ?? -Infinity) < 5000) continue
      const leaf = tabStore.findPaneBySessionId?.(s.id)?.leaf
      const conversationId = leaf?.claudeSessionId ?? s.assignedClaudeSessionId
      if (!conversationId) continue
      const generation = s.residentGeneration
      const outputAt = s.lastOutputAt, agentOutputAt = s.lastAgentOutputAt
      s.claudeTurnProbeAt = now
      s.claudeTurnProbePending = true
      void import('./agent-last-message').then(({ readAgentLastMessage }) => readAgentLastMessage({
        paneKind: 'claude', claudeSessionId: conversationId, cwd: leaf?.cwd ?? s.cwd,
      }, 1)).then(msg => {
        if (this.sessions.get(s.id) !== s || s.residentGeneration !== generation) return
        // A reread of the same old completion cannot re-arm a mask invalidated by output.
        // r3: `open` = the file was read and its current turn has no end yet (a missing file or no turn is neither).
        const startedAt = s.agentStartedAt
        const conclusive = msg.found === true && (msg.turnEnded === true || msg.turnEnded === false)
        // r4 (review r3): a read that proves nothing (file missing or unreadable, no turn in the window) never releases
        // an unfinished turn seen before in the SAME conversation and the same agent run; only a read that shows the
        // turn ended, or a change of conversation or run, does.
        const prev = s.claudeRestRead
        const keepOpen = !conclusive && prev?.open === true && prev.conversationId === conversationId && prev.startedAt === startedAt
        s.claudeRestRead = { ended: msg.found === true && msg.turnEnded === true && msg.fromCurrentTurn === true, open: keepOpen || (msg.found === true && msg.turnEnded === false), checkedAt: now, conversationId, startedAt }
        s.claudeTurnEnd = msg.found && msg.turnEnded === true && msg.timestamp !== null && msg.fromCurrentTurn === true
          && msg.timestamp > (s.claudeTurnInvalidatedAt ?? -Infinity)
          ? { at: msg.timestamp, checkedAt: now, conversationId, outputAt, agentOutputAt, generation } : undefined
      }).catch(() => { s.claudeTurnEnd = undefined }).finally(() => { s.claudeTurnProbePending = false })
    }
  }

  /** 715: end the "waiting for the submitted human prompt to start" latch on Codex's own idle display, read twice after
   *  the start window. Needs no conversation id (the rollout path below skips a pane without one) and no hook. */
  private endCodexHumanPendingOnScreen(now: number, only?: PTYSession): void {
    for (const s of only ? [only] : this.sessions.values()) {
      if (s.kind !== 'codex' || s.codexHumanPendingAt == null || s.suspendedUntilReveal || !s.screen) continue
      const pendingAt = s.codexHumanPendingAt
      const state = this.codexStateOf(s, now)
      const proof = codexIdleProof(s.codexIdleSeenAt, {
        now, pendingAt, windowMs: CODEX_HUMAN_START_WINDOW_MS, snap: s.screen.readNow(), behind: s.screen.behind,
        dialog: !!s.dialog?.current, turnLive: state === 'working' || state === 'blocked',
      })
      s.codexIdleSeenAt = proof.firstIdleAt
      if (!proof.clear) continue
      s.codexHumanPendingAt = undefined
      s.codexIdleSeenAt = undefined
      if (s.replyHumanSubmitAt === pendingAt) s.replyHumanSubmitAt = undefined
      getLogger('pty').info(`[inbox] codex ${s.id}: no turn started ${Math.round((now - pendingAt) / 1000)} s after the human's Enter (its idle composer, read twice): the wait ends`)
      if (!only) this.draftInbox.retryWaiting(s.id) // asked by the inbox itself: it goes on with this answer
    }
  }

  /** Shared reader bounds IO, cache size and parse concurrency. No IO on the
   * synchronous state path; missing/expired evidence falls back to existing facts. */
  private refreshCodexTurnEvidence(now: number, forceId?: string): void {
    for (const s of this.sessions.values()) {
      if (s.kind !== 'codex' || s.suspendedUntilReveal || s.pendingAutoCommand || s.agentStartedAt === undefined
        || (forceId && s.id !== forceId) || s.codexTurnProbePending || (!forceId && now - (s.codexTurnProbeAt ?? -Infinity) < 5000)) continue
      const leaf = tabStore.findPaneBySessionId?.(s.id)?.leaf
      const conversationId = leaf?.codexSessionId
      if (!conversationId) continue
      const generation = s.residentGeneration
      const outputAt = s.lastOutputAt, agentOutputAt = s.lastAgentOutputAt, outputVersion = s.codexOutputVersion ?? 0
      s.codexTurnProbeAt = now
      s.codexTurnProbePending = true
      const replyRead = import('./agent-last-message').then(({ readAgentLastMessage }) => readAgentLastMessage({
        paneKind: 'codex', codexSessionId: conversationId, codexRolloutPath: leaf?.codexRolloutPath,
      }, 100_000, { includeCompletedTurns: true, codexRuntime: () => this.codexRuntimeFacts(s.id) }))
      const replyStartedAt = s.agentStartedAt
      const humanAt = s.replyHumanSubmitAt != null && (s.lastBriefTypedAt ?? -Infinity) < s.replyHumanSubmitAt ? s.replyHumanSubmitAt : undefined
      if (typeof autoReplies === 'function') void autoReplies()?.codexObserved(replyRead,
        { sessionId: s.id, paneId: leaf?.id }, replyStartedAt ?? Infinity, humanAt,
        msg => msg.found && msg.conversationId === conversationId && this.sessions.get(s.id) === s && s.agentStartedAt === replyStartedAt
          && tabStore.findPaneBySessionId?.(s.id)?.leaf.codexSessionId === conversationId,
        () => { if (s.replyHumanSubmitAt === humanAt) s.replyHumanSubmitAt = undefined },
      ).catch(() => undefined)
      void replyRead.then(msg => {
        if (this.sessions.get(s.id) !== s) return
        if (msg.found && msg.conversationId === conversationId) {
          const pendingHumanAt = s.codexHumanPendingAt
          if (s.agentStartedAt === replyStartedAt && tabStore.findPaneBySessionId?.(s.id)?.leaf.codexSessionId === conversationId && pendingHumanAt != null) {
            const started = (msg.codexTurnStarts ?? []).some(at => at >= pendingHumanAt)
            const idleWithoutStart = msg.codexTurn?.state === 'idle' && !started && Date.now() - pendingHumanAt >= CODEX_HUMAN_START_WINDOW_MS
            if (started || idleWithoutStart) s.codexHumanPendingAt = undefined
            if (idleWithoutStart && s.replyHumanSubmitAt === pendingHumanAt) s.replyHumanSubmitAt = undefined
          }
          void (autoReplies()?.settled() ?? Promise.resolve()).then(async () => {
            if (this.sessions.get(s.id) !== s || s.agentStartedAt !== replyStartedAt || tabStore.findPaneBySessionId?.(s.id)?.leaf.codexSessionId !== conversationId) return
            for (const completed of msg.codexCompletedTurns ?? []) if (completed.at <= Date.now()) {
              await this.draftInbox.completeSerialTurn(s.id, completed.startedAt, completed.at, completed.receipts)
            }
          }).catch(() => {})
        }
        if (msg.found && msg.conversationId === conversationId && msg.codexTurnStale
          && s.agentStartedAt === replyStartedAt && s.residentGeneration === generation
          && tabStore.findPaneBySessionId?.(s.id)?.leaf.codexSessionId === conversationId
          && this.codexLifecycle.get(s.id) === 'working') this.codexLifecycle.delete(s.id)
        const turn = msg.found && msg.conversationId === conversationId ? msg.codexTurn : undefined
        if (turn && s.agentStartedAt === replyStartedAt && tabStore.findPaneBySessionId?.(s.id)?.leaf.codexSessionId === conversationId) s.codexTurnObserved = true
        if (turn?.state === 'idle' && (s.codexOutputVersion ?? 0) !== outputVersion) {
          s.codexTurnInvalidatedAt = Math.max(s.codexTurnInvalidatedAt ?? -Infinity, turn.at)
        }
        if (s.residentGeneration !== generation || tabStore.findPaneBySessionId?.(s.id)?.leaf.codexSessionId !== conversationId) return
        const startedAt = msg.found ? msg.turnStartedAt : null
        if (turn && startedAt != null && s.lastBriefTypedAt != null
          && startedAt >= Math.max(s.agentStartedAt ?? Infinity, s.lastBriefTypedAt)
          && turn.at >= startedAt && turn.at <= Date.now()) s.briefFailure = undefined
        // 641: a final repaint invalidates the old observation, not task_complete forever. A new, stable
        // rollout read plus a visibly empty idle composer can revalidate it. Output during IO, drafts, new
        // input/hooks, pending prompts and unknown screens still fail closed (codexStateOf checks dates too).
        if (turn?.state === 'idle' && s.agentStartedAt === replyStartedAt
          && (s.codexOutputVersion ?? 0) === outputVersion && now - s.lastOutputAt >= COMPOSER_EMPTY_SETTLE_MS
          && !s.draftLikely && s.codexHumanPendingAt == null && !s.dialog?.current && !s.screen?.behind
          && codexEmptyComposer(s.screen?.readNow() ?? null)) s.codexTurnInvalidatedAt = undefined
        s.codexTurnEvidence = turn && (turn.state !== 'idle' || turn.at > (s.codexTurnInvalidatedAt ?? -Infinity))
          ? { ...turn, startedAt: msg.found ? msg.turnStartedAt : null, checkedAt: now, conversationId, outputAt, agentOutputAt, outputVersion, generation } : undefined
        // 335 r3: a Codex turn the rollout records as working is work, from when that turn started (never later than now).
        if (s.codexTurnEvidence?.state === 'working') noteWork(s, Math.min(Date.now(), s.codexTurnEvidence.startedAt ?? s.codexTurnEvidence.at))
      }).catch(() => { if (s.residentGeneration === generation) s.codexTurnEvidence = undefined })
        .finally(() => { s.codexTurnProbePending = false })
    }
  }

  private monitoringProbes(now: number = Date.now()): MonitoringProbe[] {
    const probes: MonitoringProbe[] = []
    for (const s of this.sessions.values()) {
      if (!isAgentSession(s.kind) || s.suspendedUntilReveal || s.agentStartedAt === undefined) continue
      // Only an agent at its prompt can be "monitoring"; don't pay for the rest.
      const codexState = this.codexStateOf(s, now)
      const base = s.kind === 'codex' && codexState ? codexState : this.bootSettledNow(s, now) ? this.classifySettled(s, now) : 'starting'
      if (s.kind === 'antigravity') continue
      if (base !== 'idle' && !this.monitoring.get(s.id, now)?.active) continue
      probes.push(this.monitoringProbeOf(s))
    }
    return probes
  }

  private monitoringProbeOf(s: PTYSession): MonitoringProbe {
    const kind = s.kind as 'claude' | 'codex'
    return {
      sessionId: s.id,
      shellPid: s.pty.pid,
      kind,
      agentStartedAt: s.agentStartedAt!,
      transcriptPath: async () => {
        if (kind !== 'claude') return null
        const leaf = tabStore.findPaneBySessionId?.(s.id)?.leaf
        const conversation = leaf?.claudeSessionId ?? s.assignedClaudeSessionId
        if (!conversation) return null
        const { resolveConversationPath } = await import('./conversation-tail')
        return resolveConversationPath({ sessionId: conversation, cwd: leaf?.cwd ?? s.cwd })
      },
    }
  }

  /** Test seam: the D30 monitoring tracker. */
  get monitoringTracker(): AgentMonitoringTracker {
    return this.monitoring
  }

  /** Live PTYs (every kind) and PTYs spawned by this process so far. */
  getPtyCounts(): { live: number; spawned: number } {
    return { live: this.sessions.size, spawned: this.ptysSpawned }
  }

  private noteStuckRun(s: PTYSession, state: AgentPaneState, now: number): number | null {
    s.stuckRun = nextStuckRun(s.stuckRun, state, now)
    return s.stuckRun?.since ?? null
  }

  /** 711: one reading of every agent's state, so "6 h in Starting or Unknown" is measured, not inferred. */
  sampleStuckStates(now: number = Date.now()): void {
    for (const s of this.sessions.values()) if (isAgentSession(s.kind)) this.noteStuckRun(s, this.agentStateOf(s, now), now)
  }

  /** 711: what only the PTY knows about a possibly stuck agent (`stalled-reclaim.stalledProof`), read in one tick. */
  stalledFacts(id: string, now: number = Date.now()): StalledPtyFacts | null {
    const s = this.sessions.get(id)
    if (!s || !isAgentSession(s.kind)) return null
    const state = this.agentStateOf(s, now)
    return {
      kind: s.kind as StalledPtyFacts['kind'],
      state,
      visible: onScreen(s),
      suspended: s.suspendedUntilReveal === true || !!s.pendingAutoCommand,
      composerDraft: this.composerDraft(id),
      dialog: s.dialog?.current?.kind,
      blockedSince: state === 'blocked' ? this.hookBlockedAt.get(s.id) ?? this.programStatusFields(s, state).programStatus?.at ?? null : null,
      startedAt: s.agentStartedAt ?? s.spawnedAt,
      lastAgentOutputAt: s.lastAgentOutputAt,
      activityAt: this.activityClock(s),
      stuckSince: this.noteStuckRun(s, state, now),
      neverHadTurn: !s.launchIsResume && !s.codexTurnObserved && !s.codexTurnEvidence && s.codexPromptHookAt === undefined &&
        s.turnSeenAt === undefined && s.lastBriefTypedAt === undefined && s.lastHumanTypedAt === undefined,
    }
  }

  /** Workspace Health's view of every agent session: the state the dots show
   *  plus the timestamps that say how long it has been so. One in-memory pass,
   *  read-only; pid is the pane shell's, for the foreground-owner check. */
  getHealthRows(now: number = Date.now()): Array<{
    sessionId: string
    kind: 'claude' | 'codex' | 'antigravity'
    pid: number
    state: AgentPaneState
    suspended: boolean
    spawnedAt: number
    agentStartedAt: number | null
    lastAgentOutputAt: number
    lastHumanInputAt: number
    blockedSince: number | null
  }> {
    this.kickStateProbes(now)
    const out: ReturnType<PTYManager['getHealthRows']> = []
    for (const s of this.sessions.values()) {
      if (!isAgentSession(s.kind)) continue
      const state = this.agentStateOf(s, now)
      out.push({
        sessionId: s.id,
        kind: s.kind as 'claude' | 'codex' | 'antigravity',
        pid: s.pty.pid,
        state,
        suspended: s.suspendedUntilReveal === true || !!s.pendingAutoCommand,
        spawnedAt: s.spawnedAt,
        agentStartedAt: s.agentStartedAt ?? null,
        lastAgentOutputAt: s.lastAgentOutputAt,
        lastHumanInputAt: s.lastHumanInputAt ?? 0,
        blockedSince: state === 'blocked' ? this.hookBlockedAt.get(s.id) ?? this.programStatusFields(s, state).programStatus?.at ?? null : null,
      })
    }
    return out
  }

  getAgentStates(now: number = Date.now()): Record<string, AgentPaneState> {
    limitNoticeLifecycleChanged()
    this.kickStateProbes(now)
    const out: Record<string, AgentPaneState> = {}
    for (const s of this.sessions.values()) {
      if (!isAgentSession(s.kind)) continue
      out[s.id] = this.agentStateOf(s, now)
    }
    return out
  }

  /**
   * Ask a live agent to repaint by nudging the PTY size (SIGWINCH). Used when
   * the curtain lifts on main's paint signal rather than on observed output:
   * the pane may hold nothing but the shell's echo, and a TUI only redraws on
   * a size CHANGE — so we go one column narrow and straight back.
   */
  nudgeRepaint(id: string): void {
    const s = this.sessions.get(id)
    if (!s) return
    try {
      const { cols, rows } = s
      if (cols < 2 || rows < 1) return
      s.pty.resize(cols - 1, rows)
      setTimeout(() => {
        try {
          s.pty.resize(cols, rows)
        } catch {
          /* exited between the two resizes */
        }
      }, 30)
    } catch {
      /* PTY gone */
    }
  }

  /** Running / blocked / idle tallies across every live claude pane. Blocked
   *  = a Notification hook fired and no Stop cleared it (waiting on the human).
   *  Feeds the bottom status bar from cached facts; probes refresh asynchronously. */
  getAgentStateCounts(): AgentStateCounts {
    const now = Date.now()
    this.kickStateProbes(now)
    // Tally the SAME states the dots and the guard read. This used to build
    // fact objects shaped to steer the classifier toward a state it had already
    // decided on ("lastOutputAt: 1, painted: true" for a suspended pane), which
    // is how the bar came to disagree with itself: the booting shape set
    // hasOutput:false, and that short-circuits to 'starting' ABOVE the
    // hookBlocked check — so a blocked pane still booting was drawn blocked and
    // tallied idle.
    const states: AgentPaneState[] = []
    for (const s of this.sessions.values()) {
      if (!isAgentSession(s.kind)) continue
      states.push(this.agentStateOf(s, now))
    }
    return tallyAgentStates(states)
  }

  /** Update the authoritative busy state from a Claude hook. `notification`
   *  (agent needs input / blocked at a prompt) marks the pane busy; `stop`
   *  (turn finished) clears it. Keyed by pane id (= PTY session id, passed to
   *  the hook via HORMESIS_PANE_ID). No-op for unknown/dead sessions is fine —
   *  getBusyClaudeSessionIds only reports sessions still alive.
   *
   *  `askedQuestion` is the #93 signal: a Stop whose final assistant message
   *  ends on a question puts the pane in `awaiting` instead of plain `idle`.
   *  It is a SEPARATE flag, never folded into hookBusySessions — `blocked`
   *  must keep meaning "paused at a prompt", and the quit guard must keep
   *  ignoring an agent whose turn is genuinely over. */
  /**
   * 701: the proof that THIS app accepted a particular Claude Stop for one of its panes (the pane's state took it). Ids only: no message text,
   * and a value of another shape is not copied into the log. Scenario T (`scripts/delivery-soak-status.mjs`) reads exactly this line.
   * "Accepted" means not refused as another session's (`hookIsForeign`, which lets a Stop it cannot identify through).
   */
  logAcceptedStop(paneId: string, conversationId: unknown, claudePid: unknown): void {
    if (this.sessions.get(paneId)?.kind !== 'claude') return
    const conversation = typeof conversationId === 'string' && /^[A-Za-z0-9-]{1,100}$/.test(conversationId) ? conversationId : '-'
    const pid = typeof claudePid === 'number' && Number.isSafeInteger(claudePid) && claudePid > 0 ? claudePid : '-'
    getLogger('pty').info(`[hook] ${paneId}: Stop accepted conversation=${conversation} claudePid=${pid}`)
  }

  setAgentHookState(
    paneId: string,
    kind: 'notification' | 'stop',
    message?: string,
    askedQuestion = false,
    /** 701b: this Stop's ask is a permission refusal, not just its last words. */
    standingAsk = false,
  ): void {
    if (!paneId) return
    this.noteHookSeen(paneId)
    { const s = this.sessions.get(paneId); if (s && kind === 'stop') { s.turnSeenAt = Date.now(); this.confirmSubmit(s) } }
    // 701c: a turn's own report normally lands BEFORE its Stop. One already there counts only if the turn said `working` first;
    // otherwise the floor rises to it, and only a report arriving after this Stop (the stopped turn's, late) can count.
    {
      const s = this.sessions.get(paneId)
      if (s && kind === 'stop') {
        const seq = s.programStatus?.rootSeq ?? 0
        if ((s.programStatus?.rootWorkingSeq ?? 0) <= (s.reportWorkFloor ?? 0)) s.reportFloor = seq
        s.reportWorkFloor = seq
        s.reportStopSeen = true
      }
    }
    if (kind === 'notification') {
      // Only a notification that actually needs a human marks the pane blocked —
      // Claude's idle nudge uses the same event (see isBlockingNotification).
      if (isBlockingNotification(message)) {
        this.hookBusySessions.add(paneId)
        this.hookBlockedAt.set(paneId, Date.now())
        // QA-10: a key answered the PREVIOUS prompt; it must not clear this one.
        { const s = this.sessions.get(paneId); if (s) { s.blockedAnswerAt = undefined; s.blockedAfterKey = undefined } }
        // A real prompt supersedes an unanswered question: the pane is blocked
        // now, and `blocked` already outranks `awaiting` everywhere.
        this.hookAwaitingSessions.delete(paneId)
      } else {
        // The ~60s idle nudge, and ONLY that, lands here. It must not clear an
        // awaiting flag: the nudge arrives about a minute AFTER the question,
        // so treating it as news would make the amber dot vanish on its own
        // exactly when the human still owes an answer.
        this.hookBusySessions.delete(paneId)
        this.hookBlockedAt.delete(paneId)
      }
      return
    }
    // Stop: the turn ended. Whether it ended ON A QUESTION is decided by the
    // API server from the hook's own final assistant message (#93) — never
    // from terminal bytes, and never by relaxing isBlockingNotification.
    this.hookBusySessions.delete(paneId)
    this.hookBlockedAt.delete(paneId)
    if (askedQuestion) this.hookAwaitingSessions.add(paneId)
    else this.hookAwaitingSessions.delete(paneId)
    if (askedQuestion && standingAsk) this.hookStandingAsks.add(paneId)
    else this.hookStandingAsks.delete(paneId)
  }

  /**
   * A tool just RAN in this pane (Claude's PostToolUse hook) — so nothing is
   * waiting on a human here, and the blocked latch is stale. This is the fix
   * of record for #100.
   *
   * Why this event: Claude Code fires no hook when a permission prompt is
   * ANSWERED (verified against the 2.1.221 hook reference and by instrumenting
   * a live session — PreToolUse → PermissionRequest → Notification → [answer,
   * no event] → PostToolUse → Stop). PostToolUse is the nearest FACT: a tool
   * cannot execute while its own permission prompt is still up. Measured at
   * ~100ms after the answer keystroke, versus a latch that otherwise held for
   * the entire remaining turn.
   *
   * `awaiting` is deliberately untouched: it means "the last turn ended on a
   * question", which a running tool says nothing about, and it clears on human
   * input already.
   *
   * Known limitation: parallel subagents share the pane's HORMESIS_PANE_ID, so
   * one subagent's tool completing can clear a latch another put up. Clearing
   * unconditionally is still right — the far more common case is a human who
   * DENIED a prompt, after which the agent continues with different tools and
   * no matching tool_use_id ever arrives.
   */
  clearAgentBlockedOnToolUse(paneId: string): void {
    if (!paneId) return
    this.noteHookSeen(paneId)
    { const s = this.sessions.get(paneId); if (s) { s.turnSeenAt = Date.now(); s.claudeToolSeenAt = s.turnSeenAt; noteWork(s, s.turnSeenAt); s.reportFloor = s.programStatus?.rootSeq ?? 0 } }
    this.hookBusySessions.delete(paneId)
    this.hookBlockedAt.delete(paneId)
  }

  /**
   * Orderly teardown for QUIT: settle waiting messages, silence every PTY
   * callback, then kill every PTY this process spawned and WAIT (bounded) until
   * each exit has actually delivered.
   *
   * Why waiting is load-bearing: node-pty delivers exits from a watcher thread
   * via a napi ThreadSafeFunction. An exit that is still in flight when Electron
   * frees the JS environment is dispatched from CleanupHandles with JS stopped,
   * node-addon-api rethrows the failure as a C++ exception, and std::terminate
   * aborts the app (2026-08-01, and again 2026-10-01/02 on release259/260 — 293).
   * The 262 drain sent SIGHUP only, gave up after 3 s (`shutdownAll finished in
   * 3134ms` in the 07:46 log) and never waited for terminals kill() had just
   * dropped from `sessions`; the tracker covers all of them and SIGKILLs what
   * ignores the hangup. Measured with scripts/pty-quit-harness.mjs.
   */
  async shutdownAll(opts: PtyDrainOptions | number = {}): Promise<PtyDrainReport> {
    // A bare number is the old single grace (tests, callers): split it between the HUP and KILL phases.
    const drain = typeof opts === 'number' ? { hupGraceMs: opts, killGraceMs: opts } : opts
    // WS-027: settle waiting messages FIRST, while their senders' ledger writes
    // can still land — a restart must not leave them "parked" forever.
    await this.draftInbox.failAll('the app quit before this message could be delivered; resend it', drain.hupGraceMs ?? DEFAULT_DRAIN.hupGraceMs)
    for (const id of this.sessions.keys()) this.shutdownSessions.add(id)
    for (const session of this.sessions.values()) {
      try {
        session.coalescer.dispose()
      } catch {
        /* already disposed */
      }
    }
    const report = await this.exitTracker.drain(drain)
    const log = getLogger('pty')
    log.info(`[shutdown] ${report.total} terminal(s): ${report.exitedOnHup} exited on SIGHUP, ${report.exitedOnKill} needed SIGKILL, ${report.stragglers.length} never exited (${report.ms}ms)`)
    if (report.stragglers.length) log.warn(`[shutdown] no exit from pid(s) ${report.stragglers.join(', ')} — their late exit can still abort this quit`)
    this.sessions.clear()
    return report
  }

  /** The forced-exit backstop's last act: SIGKILL every live PTY now, synchronously. Returns how many. */
  killAllNow(): number {
    return this.exitTracker.killAllNow()
  }

  /**
   * Read-only activity snapshot for coordinators (/api/agents/active, D3):
   * the SAME agentStateOf answer the sidebar dots and status bar read, plus the
   * two attribution stamps — so "don't type into a pane the human is typing in"
   * is checkable over the API. One `now` for the whole fleet keeps the listing
   * a consistent snapshot. Agent sessions only; a never-stamped time is null.
   */
  getAgentActivity(now: number = Date.now()): Map<string, AgentActivitySnapshot> {
    this.kickStateProbes(now)
    const out = new Map<string, AgentActivitySnapshot>()
    for (const s of this.sessions.values()) {
      if (!isAgentSession(s.kind)) continue
      const state = this.agentStateOf(s, now)
      out.set(s.id, {
        state,
        lastHumanInputAt: s.lastHumanInputAt || null,
        lastAgentOutputAt: s.lastAgentOutputAt || null,
        ...this.programStatusFields(s, state),
      })
    }
    return out
  }
}

export interface AgentActivitySnapshot {
  state: AgentPaneState
  lastHumanInputAt: number | null
  lastAgentOutputAt: number | null
  /** 579/671: 'osc7501' when the agent's own OSC 7501 report decided `state`; 'inferred' when Workspace's own reading did. */
  statusSource?: 'osc7501' | 'inferred'
  /** The current run's report, whether or not it decided `state`; absent when this run has not reported. */
  programStatus?: ProgramStatusFact
}

export const ptyManager = new PTYManager()

let cliInstallActionRegistered = false
/** "Install Claude Code" / "Install Codex CLI" on the missing-CLI toast opens the vendor's page. */
function ensureCliInstallAction(): void {
  if (cliInstallActionRegistered) return
  cliInstallActionRegistered = true
  registerToastActionPrefix('agent-cli:install:', (action) => {
    const cli = action.slice('agent-cli:install:'.length) as AgentCli
    const target = AGENT_CLIS[cli]
    if (target) void import('electron').then(({ shell }) => shell.openExternal(target.installUrl))
  })
}
