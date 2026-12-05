/**
 * Shortcut-label translation, shared by the main and renderer processes.
 *
 * Mac shortcuts use symbols (⌘⇧⌥⌃); Windows/Linux use words (Ctrl+Shift+Alt).
 * This is pure and platform-explicit (the caller passes `isMacPlatform`) so it
 * works in BOTH the main process (`process.platform === 'darwin'`) and the
 * renderer (navigator-derived `isMac`). The renderer's `kbd()` wrapper delegates
 * here; the main process calls it directly (it can't import the renderer module,
 * which is what let Mac glyphs leak into a native toast on Windows).
 *
 *   formatShortcut('⌘W', false)    → 'Ctrl+W'
 *   formatShortcut('⌘⇧D', false)   → 'Ctrl+Shift+D'
 *   formatShortcut('⌘⌥D', false)   → 'Ctrl+Alt+D'
 *   formatShortcut('⌘1–⌘9', false) → 'Ctrl+1–Ctrl+9'
 *   formatShortcut('⌘W', true)     → '⌘W'  (unchanged on Mac)
 */
export function formatShortcut(mac: string, isMacPlatform: boolean): string {
  if (isMacPlatform) return mac

  // Handle range patterns like '⌘1–⌘9'
  if (mac.includes('–')) {
    return mac.split('–').map((part) => formatShortcut(part.trim(), false)).join('–')
  }

  let result = mac
  const modifiers: string[] = []

  if (result.includes('⌘')) { modifiers.push('Ctrl'); result = result.replace(/⌘/g, '') }
  if (result.includes('⌃')) { modifiers.push('Ctrl'); result = result.replace(/⌃/g, '') }
  if (result.includes('⌥')) { modifiers.push('Alt'); result = result.replace(/⌥/g, '') }
  if (result.includes('⇧')) { modifiers.push('Shift'); result = result.replace(/⇧/g, '') }

  // Remaining symbol replacements for the key itself
  result = result.replace(/↵/g, 'Enter').replace(/␣/g, 'Space')

  const key = result.trim()
  if (modifiers.length === 0) return key || mac
  return key ? `${modifiers.join('+')}+${key}` : modifiers.join('+')
}
