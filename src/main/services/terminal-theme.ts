import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { dirname, join } from 'path'

/**
 * Bridges the renderer's light/dark theme to spawned shells so the prompt
 * (Powerlevel10k etc.) can follow it. Two channels:
 *
 *   1. Env vars injected at spawn — `HORMESIS_TERM_THEME` (light|dark) and
 *      `COLORFGBG` (the de-facto "is the terminal light or dark?" convention
 *      vim/less/delta read). New panes start in the right scheme.
 *
 *   2. A tiny on-disk flag at `~/.cache/hormesis-workspace/term-theme`, rewritten
 *      on every theme change. A zsh watcher (see resources/shell/hormesis-theme-sync.zsh)
 *      reacts to it to re-theme already-open shells live — no signal injection.
 *
 * Kept dependency-free of Electron so it's unit-testable; the file path can be
 * overridden for tests.
 */

// Single canonical definition lives in shared/claude so renderer + main agree.
export type { ColorScheme } from '../../shared/claude'
import type { ColorScheme } from '../../shared/claude'

/** The scheme the renderer reported in THIS run; null until it has. */
let scheme: ColorScheme | null = null
let filePathOverride: string | null = null
/** 665: what the flag file said, read once per path while the renderer has not reported. */
let saved: { path: string; scheme: ColorScheme } | null = null

function defaultThemeFilePath(): string {
  return join(homedir(), '.cache', 'hormesis-workspace', 'term-theme')
}

/** Where the live theme flag is written. Overridable for tests. */
export function themeFilePath(): string {
  return filePathOverride ?? defaultThemeFilePath()
}

/** Test seam — point the flag file at a temp dir. */
export function __setThemeFilePathForTest(path: string | null): void {
  filePathOverride = path
}

/**
 * The app's light/dark scheme. The renderer reports it once its window is up (`setColorScheme`); main restores the
 * focused pane BEFORE that window exists, so until then this answers with the scheme the app last applied, kept in the
 * flag file (665: a cold relaunch after a light session started the restored Claude with the dark theme, and its
 * environment said dark too). Dark only when there is no readable flag (a first launch).
 */
export function getColorScheme(): ColorScheme {
  if (scheme) return scheme
  const path = themeFilePath()
  if (saved?.path !== path) {
    let text = ''
    try { text = readFileSync(path, 'utf8').trim() } catch { /* no flag yet */ }
    saved = { path, scheme: text === 'light' ? 'light' : 'dark' }
  }
  return saved.scheme
}

/** Test seam: forget what the renderer reported and what was read, as a new process would. */
export function __resetColorSchemeForTest(): void {
  scheme = null
  saved = null
}

// Re-export so main callers (pty-manager's cleanChildEnv) and renderer share
// one definition; lives in shared/claude alongside the env-prefix helper.
export { colorfgbgFor } from '../../shared/claude'

// Re-export from `shared/claude` so main + renderer share one definition.
// Previously duplicated here; the renderer-side TerminalGrid hardcoded its
// own copy of the flag string and several other spawn sites had no flag at
// all. Now everyone imports the same function.
export { claudeThemeFlag } from '../../shared/claude'

/** Update the active scheme + rewrite the on-disk flag. Idempotent-friendly:
 *  callers may invoke on every theme apply (including no-op re-applies). */
export function setColorScheme(next: ColorScheme): void {
  scheme = next
  try {
    const path = themeFilePath()
    mkdirSync(dirname(path), { recursive: true })
    // Trailing newline so a `tail -F` watcher emits a line per change.
    writeFileSync(path, `${next}\n`, 'utf8')
  } catch {
    /* best-effort: shells fall back to the env var / their own default */
  }
}
