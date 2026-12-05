/**
 * Path-click classification for terminal links. Two disjoint sets:
 *
 *   VIEWER_OPEN_EXTS  — images, docs, plain text/data. Safe to hand to
 *                       LaunchServices via `shell.openPath` because the
 *                       system default app for these is always a viewer
 *                       (Preview, Quick Look, etc.), never an interpreter.
 *
 *   SOURCE_EDIT_EXTS  — source-code extensions. Bare-path clicks of these
 *                       go straight to the in-app editor IPC (no line
 *                       jump, line=1). Never handed to LaunchServices —
 *                       a user with a non-default LaunchServices binding
 *                       could otherwise have e.g. `.py` configured to run
 *                       via a Python interpreter, turning a click on
 *                       attacker-controlled terminal output into arbitrary
 *                       code execution.
 *
 * Conspicuously absent (deliberately): `.command .sh .bash .zsh .fish .pl`
 * (shell scripts that run with no extra UI), `.app .scpt .workflow .desktop`
 * (bundles), `.bat .cmd .ps1 .vbs .exe` (Windows). For any unknown extension
 * we return no link at all — the user can right-click → "Reveal in Finder"
 * if they really need to act on it.
 *
 * Caller MUST also realpath + reject the executable bit before opening; a
 * `cute.png → /tmp/x.command` symlink would otherwise smuggle execution.
 */

export const VIEWER_OPEN_EXTS: ReadonlySet<string> = new Set([
  // Images — open in Preview / default viewer.
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tiff', '.tif', '.heic', '.svg', '.ico',
  // Documents — Preview / PDF reader.
  '.pdf', '.epub', '.rtf',
  // Plain text / config / data — TextEdit / default text app.
  '.txt', '.md', '.markdown', '.log', '.json', '.jsonl', '.yaml', '.yml', '.toml',
  '.ini', '.conf', '.cfg', '.env', '.csv', '.tsv', '.tex',
  // Web / structured (always rendered as text by default).
  '.html', '.htm', '.xml', '.sql',
  // Media (default player).
  '.mp3', '.wav', '.aiff', '.flac', '.ogg', '.m4a',
  '.mp4', '.mov', '.m4v', '.mkv', '.webm',
])

export const SOURCE_EDIT_EXTS: ReadonlySet<string> = new Set([
  // Web / JS family.
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.css', '.scss', '.sass', '.less', '.vue', '.svelte',
  // Compiled languages. NB: .swift / .kt / .scala / .dart could in
  // principle bind to a REPL — we route to the editor anyway, so
  // LaunchServices never sees them.
  '.c', '.cc', '.cpp', '.h', '.hpp', '.cs', '.m', '.mm',
  '.go', '.rs', '.java', '.kt', '.scala', '.swift', '.dart', '.zig',
  // Interpreted languages — REMOVED from the LaunchServices path because
  // a user-configured default handler could execute them. Editor only.
  '.py', '.rb', '.lua', '.r', '.php', '.clj', '.cljs', '.elm', '.ex', '.exs',
  '.erl', '.hs', '.ml', '.fs',
])

/** True if this extension is recognised — either set. Used by the terminal
 *  link-detection regex to skip unknown / dangerous extensions entirely. */
export function isRecognizedExt(ext: string): boolean {
  return VIEWER_OPEN_EXTS.has(ext) || SOURCE_EDIT_EXTS.has(ext)
}
