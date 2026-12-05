/**
 * Cross-platform path display helpers. The app shows file/folder paths in many
 * places (split pane labels, tab titles, the sidebar, session lists). macOS and
 * Linux use `/`, Windows uses `\` — so any display logic that splits on `/`
 * only, or strips a hard-coded `/Users/<name>` prefix, breaks on Windows and
 * shows the full path instead of a tidy name. These helpers handle all three.
 */

/** Last path segment, regardless of separator. `D:\a\b` → `b`, `/a/b` → `b`. */
export function basename(p: string): string {
  return p.split(/[/\\]/).filter(Boolean).pop() ?? p
}

/**
 * Abbreviate the user's home directory to `~` for display, on macOS
 * (`/Users/<u>`), Linux (`/home/<u>`) and Windows (`C:\Users\<u>`). Leaves the
 * rest of the path untouched (separator included), so e.g.
 * `C:\Users\jordan\Proiect` → `~\Proiect`.
 *
 * Case-insensitive: Windows filesystems are case-insensitive, so a cwd stored
 * as `c:\users\sam\proj` (lowercase `users`) must abbreviate the same as the
 * canonical casing — without the `i` flag it fell through and showed the full
 * path.
 */
export function prettyPath(p: string): string {
  return p.replace(/^([A-Za-z]:)?[\\/](Users|home)[\\/][^\\/]+/i, '~')
}

/**
 * Normalize a path for EQUALITY comparison (not for display or fs access).
 * Unifies separators and strips a trailing slash; lowercases Windows drive
 * paths, which are case-insensitive. Lets `D:\a\b.ts`, `D:/a/b.ts` and
 * `d:\A\B.TS` compare equal so the same file doesn't open twice in the
 * preview panel. POSIX paths stay case-sensitive (no drive letter).
 */
function normPathForCompare(p: string): string {
  const unified = p.replace(/\\/g, '/').replace(/\/+$/, '')
  return /^[A-Za-z]:/.test(unified) ? unified.toLowerCase() : unified
}

/** True when two paths point at the same file, separator/case differences aside. */
export function samePath(a: string, b: string): boolean {
  return normPathForCompare(a) === normPathForCompare(b)
}
