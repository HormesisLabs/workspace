/**
 * Theme management. Three values:
 *   - 'dark'   — warm-dark (default)
 *   - 'light'  — warm-light ("linen + ink")
 *   - 'auto'   — follow the OS via prefers-color-scheme media query
 *
 * The applied value goes onto <html data-theme="..."> as 'dark' or 'light'
 * only (auto resolves at apply time). Preference persists in localStorage
 * so cold-start picks up the right palette before the first paint.
 *
 * Components that need the live value can `useTheme()` to subscribe to
 * changes; everything else can just style against the CSS vars.
 */

import { useEffect, useState } from 'react'
import { toast } from './toast'

export type ThemeMode = 'auto' | 'light' | 'dark'
export type AppliedTheme = 'light' | 'dark'

const STORAGE_KEY = 'workspace.theme'

function readPreference(): ThemeMode {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw === 'light' || raw === 'dark' || raw === 'auto') return raw
  } catch {
    /* private mode / quota */
  }
  return 'dark'
}

function osPrefersLight(): boolean {
  try {
    return window.matchMedia('(prefers-color-scheme: light)').matches
  } catch {
    return false
  }
}

export function resolveApplied(mode: ThemeMode): AppliedTheme {
  if (mode === 'auto') return osPrefersLight() ? 'light' : 'dark'
  return mode
}

/** Write data-theme on <html>. Idempotent; safe to call repeatedly. */
export function applyTheme(mode: ThemeMode): AppliedTheme {
  const applied = resolveApplied(mode)
  document.documentElement.setAttribute('data-theme', applied)
  // Hand the applied scheme to the main process so spawned shells (and the
  // p10k sync snippet) can follow the app theme. Fire-and-forget; harmless
  // if the bridge isn't present (e.g. during tests).
  try {
    window.workspace?.setTerminalColorScheme?.(applied)
  } catch {
    /* bridge unavailable */
  }
  return applied
}

/** Call once at app bootstrap — sets the attribute before React paints
 *  and wires up OS-preference tracking for `auto` mode. */
export function bootTheme(): void {
  const mode = readPreference()
  applyTheme(mode)
  const reapplyIfAuto = () => {
    if (readPreference() === 'auto') applyTheme('auto')
  }
  // Primary: main-driven nativeTheme 'updated' broadcast — reliable across
  // Electron versions where the renderer matchMedia listener silently
  // stopped firing (the "auto mode doesn't track the OS" bug).
  try {
    window.workspace?.onOsThemeUpdated?.(reapplyIfAuto)
  } catch {
    /* bridge unavailable (tests) */
  }
  // Belt-and-suspenders: keep the matchMedia listener too, harmless if the
  // IPC one also fires (applyTheme is idempotent).
  try {
    const mq = window.matchMedia('(prefers-color-scheme: light)')
    mq.addEventListener('change', reapplyIfAuto)
  } catch {
    /* matchMedia missing — skip */
  }
}

export function setThemeMode(mode: ThemeMode): AppliedTheme {
  // Capture the painted scheme before applyTheme overwrites it so we can
  // detect actual light↔dark flips (mode changes that resolve to the same
  // applied scheme — e.g. switching between 'dark' and 'auto' when the OS
  // is also dark — shouldn't prompt for a restart).
  const previousApplied = currentAppliedTheme()
  try {
    localStorage.setItem(STORAGE_KEY, mode)
  } catch {
    /* quota / private mode */
  }
  const applied = applyTheme(mode)
  window.dispatchEvent(new CustomEvent('workspace-theme-changed', { detail: { mode, applied } }))
  if (applied !== previousApplied) {
    // Claude reads its theme once at startup and can't be re-themed in place
    // (no signal/escape; /theme is picker-only). Offer a one-click re-theme
    // that restarts JUST the agent panes (each resumes its conversation via
    // --resume with the new COLORFGBG) — lighter than a full app relaunch.
    // Copy is explicit that it RESTARTS the panes: that interrupts any
    // in-flight agent response, so the user opts in with eyes open.
    toast({
      severity: 'info',
      title: 'Re-theme running Claude panes?',
      detail:
        'Open agents keep their old colors until restarted. This restarts every Claude/Codex pane (each resumes its conversation) — any in-progress response is interrupted.',
      ttlMs: 14_000,
      actions: [{ label: 'Re-theme panes', action: 'retheme-agent-panes', accent: true }],
    })
  }
  return applied
}

export function getThemeMode(): ThemeMode {
  return readPreference()
}

/** The light/dark value currently painted on <html> — what the user sees
 *  right now (auto already resolved). Reads the DOM so it's always current. */
export function currentAppliedTheme(): AppliedTheme {
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark'
}

/** React hook: returns [mode, applied, setMode]. Subscribes to changes. */
export function useTheme(): [ThemeMode, AppliedTheme, (mode: ThemeMode) => void] {
  const [mode, setMode] = useState<ThemeMode>(() => readPreference())
  const [applied, setApplied] = useState<AppliedTheme>(() => resolveApplied(readPreference()))

  useEffect(() => {
    const onChange = (e: Event) => {
      const detail = (e as CustomEvent<{ mode: ThemeMode; applied: AppliedTheme }>).detail
      setMode(detail.mode)
      setApplied(detail.applied)
    }
    window.addEventListener('workspace-theme-changed', onChange)
    // OS preference can change while we're mounted in 'auto' mode.
    let mq: MediaQueryList | null = null
    const mqHandler = () => {
      if (readPreference() === 'auto') setApplied(resolveApplied('auto'))
    }
    try {
      mq = window.matchMedia('(prefers-color-scheme: light)')
      mq.addEventListener('change', mqHandler)
    } catch {
      /* skip */
    }
    return () => {
      window.removeEventListener('workspace-theme-changed', onChange)
      mq?.removeEventListener('change', mqHandler)
    }
  }, [])

  return [mode, applied, (next: ThemeMode) => setThemeMode(next)]
}
