/**
 * Platform detection and shortcut-label translation.
 *
 * Mac shortcuts use symbols (⌘⇧⌥⌃), Windows uses words (Ctrl+Shift+Alt).
 * Call `kbd('⌘⇧D')` to get the right label for the current OS.
 */

import { formatShortcut } from '../../shared/shortcuts'

// Prefer the modern UA-Client-Hints platform ("macOS"/"Windows"/"Linux") and
// fall back to the deprecated navigator.platform ("MacIntel"/"Win32"/…) where
// it's unavailable. Both forms match the regex for Apple platforms.
const platformString =
  typeof navigator !== 'undefined'
    ? ((navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
        ?.platform ?? navigator.platform)
    : ''

export const isMac = /Mac|iPhone|iPad|iPod/i.test(platformString)

/**
 * Translate a Mac-style shortcut string to the current platform's convention.
 *
 *   kbd('⌘W')      → 'Ctrl+W'   (Windows/Linux)
 *   kbd('⌘⇧D')     → 'Ctrl+Shift+D'
 *   kbd('⌘⌥D')     → 'Ctrl+Alt+D'
 *   kbd('⌘1–⌘9')   → 'Ctrl+1–Ctrl+9'
 *
 * On Mac it returns the input unchanged.
 */
export function kbd(mac: string): string {
  return formatShortcut(mac, isMac)
}

/** Platform-aware label: "Finder" on Mac, "Explorer" on Windows. */
export const fileManager = isMac ? 'Finder' : 'Explorer'
