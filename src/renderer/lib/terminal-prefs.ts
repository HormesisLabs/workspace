/**
 * User-tunable terminal preferences: font family, font size, line height.
 *
 * Stored in localStorage and broadcast via a CustomEvent so live xterm
 * instances can react without a restart. The terminal reads these on
 * spawn and on the 'workspace-terminal-prefs-changed' event.
 */

import { useEffect, useState } from 'react'

export interface TerminalPrefs {
  fontFamily: string
  fontSize: number
  lineHeight: number
}

/** A curated list of monospace + Nerd Font stacks. First entry is the
 *  default we ship with (matches what was previously hardcoded).
 *
 *  Every stack ends `"Cascadia Mono", Consolas, monospace`. Those two are the
 *  Windows fallbacks: with only Nerd Fonts and `Menlo` ahead of the generic
 *  keyword, a Windows box without a Nerd Font installed fell through to
 *  Chromium's `monospace`, which is Courier New — wrong metrics, no box
 *  drawing, no powerline glyphs. They sit AFTER every mac-resident family, so
 *  nothing about macOS rendering changes: the stack is resolved left to right
 *  and Menlo always wins there. Pinned by src/main/windows-paths.guard.test.ts. */
export const FONT_PRESETS: { label: string; family: string }[] = [
  {
    label: 'MesloLGS Nerd Font (default)',
    family:
      '"MesloLGS NF", "JetBrainsMono Nerd Font", "Hack Nerd Font", "FiraCode Nerd Font", "JetBrains Mono", "SF Mono", Menlo, Monaco, "Cascadia Mono", Consolas, monospace',
  },
  {
    label: 'JetBrains Mono',
    family:
      '"JetBrainsMono Nerd Font", "JetBrainsMono NFM", "JetBrains Mono", "MesloLGS NF", Menlo, "Cascadia Mono", Consolas, monospace',
  },
  {
    label: 'Hack Nerd Font',
    family:
      '"Hack Nerd Font", "Hack NFM", "MesloLGS NF", "JetBrains Mono", Menlo, "Cascadia Mono", Consolas, monospace',
  },
  {
    label: 'FiraCode Nerd Font',
    family:
      '"FiraCode Nerd Font", "FiraCode NF", "Fira Code", "MesloLGS NF", "JetBrains Mono", Menlo, "Cascadia Mono", Consolas, monospace',
  },
  {
    label: 'Iosevka Nerd Font',
    family:
      '"Iosevka Nerd Font", "Iosevka NFM", "Iosevka", "MesloLGS NF", Menlo, "Cascadia Mono", Consolas, monospace',
  },
  {
    label: 'SF Mono (macOS native)',
    family: '"SF Mono", Menlo, Monaco, "Courier New", monospace',
  },
  {
    label: 'System default monospace',
    family: 'ui-monospace, Menlo, Monaco, "Courier New", monospace',
  },
]

const DEFAULTS: TerminalPrefs = {
  fontFamily: FONT_PRESETS[0].family,
  fontSize: 13,
  lineHeight: 1.2,
}

const STORAGE_KEY = 'workspace.terminalPrefs'

export function loadTerminalPrefs(): TerminalPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return DEFAULTS
    const parsed = JSON.parse(raw) as Partial<TerminalPrefs>
    return {
      fontFamily: typeof parsed.fontFamily === 'string' ? parsed.fontFamily : DEFAULTS.fontFamily,
      fontSize: clamp(parsed.fontSize, 9, 24, DEFAULTS.fontSize),
      lineHeight: clamp(parsed.lineHeight, 1.0, 2.0, DEFAULTS.lineHeight),
    }
  } catch {
    return DEFAULTS
  }
}

function clamp(n: unknown, min: number, max: number, fallback: number): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

export function setTerminalPrefs(next: Partial<TerminalPrefs>): TerminalPrefs {
  const current = loadTerminalPrefs()
  const merged: TerminalPrefs = { ...current, ...next }
  // Re-validate after merge so a bad input doesn't sneak through.
  const validated: TerminalPrefs = {
    fontFamily: merged.fontFamily,
    fontSize: clamp(merged.fontSize, 9, 24, DEFAULTS.fontSize),
    lineHeight: clamp(merged.lineHeight, 1.0, 2.0, DEFAULTS.lineHeight),
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(validated))
  } catch {
    /* quota / private mode */
  }
  window.dispatchEvent(
    new CustomEvent('workspace-terminal-prefs-changed', { detail: validated }),
  )
  return validated
}

export function useTerminalPrefs(): [TerminalPrefs, (next: Partial<TerminalPrefs>) => void] {
  const [prefs, setPrefs] = useState<TerminalPrefs>(() => loadTerminalPrefs())
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<TerminalPrefs>).detail
      setPrefs(detail)
    }
    window.addEventListener('workspace-terminal-prefs-changed', handler)
    return () => window.removeEventListener('workspace-terminal-prefs-changed', handler)
  }, [])
  return [prefs, (next: Partial<TerminalPrefs>) => setTerminalPrefs(next)]
}
