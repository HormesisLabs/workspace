import { VIEWER_OPEN_EXTS, SOURCE_EDIT_EXTS } from '../../shared/safe-paths'

/**
 * Classify a file path into a Preview-renderer kind. Pure function so the
 * decision table is unit-testable without mounting React.
 *
 *   image   → <img>                       (PNG, JPG, SVG, GIF, WebP, …)
 *   pdf     → Chromium's built-in viewer  (.pdf, .epub)
 *   video   → <video controls>            (MP4, MOV, MKV, WebM, …)
 *   audio   → <audio controls>            (MP3, WAV, FLAC, OGG, …)
 *   table   → parsed grid                 (.csv comma / .tsv tab)
 *   markdown→ rendered markdown + raw     (.md / .markdown; raw toggle in UI)
 *   text    → IPC-fetched monospace block (everything in the
 *                                          VIEWER_OPEN_EXTS allowlist plus
 *                                          source-code extensions)
 *   unknown → "no preview" fallback       (no path / disallowed ext)
 *
 * NB: source-code extensions (`SOURCE_EDIT_EXTS`) render as read-only text
 * here — the previewed bytes are streamed via the read-text IPC and shown in
 * a <pre>, never executed. (A left-click on a source path opens this panel;
 * "Open in editor" stays on the terminal right-click menu.)
 */
export type PreviewKind = 'image' | 'pdf' | 'video' | 'audio' | 'table' | 'markdown' | 'text' | 'unknown'

// Exported so the "supported file types" hint (preview-filetypes) groups
// extensions the same way the classifier routes them — one source of truth.
export const IMAGE_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp',
  '.tiff', '.tif', '.heic', '.svg', '.ico',
])
export const PDF_EXTS = new Set(['.pdf', '.epub'])
export const VIDEO_EXTS = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm'])
export const AUDIO_EXTS = new Set(['.mp3', '.wav', '.flac', '.ogg', '.aiff', '.m4a'])
// Delimited data → rendered as a grid (still text on disk, still in the
// VIEWER_OPEN_EXTS allowlist; this just picks a nicer renderer than <pre>).
export const TABLE_EXTS = new Set(['.csv', '.tsv'])
// Markdown → rendered with renderMarkdown (with a raw/rendered toggle). Only the
// variants already in VIEWER_OPEN_EXTS are listed, so the text they route to is
// guaranteed readable by the read-text IPC (adding e.g. `.mdx`, which isn't in
// the allowlist, would classify-then-fail).
export const MARKDOWN_EXTS = new Set(['.md', '.markdown'])

export function extOf(path: string): string {
  const dot = path.lastIndexOf('.')
  return dot >= 0 ? path.slice(dot).toLowerCase() : ''
}

export function classifyPreview(path: string | undefined): PreviewKind {
  if (!path) return 'unknown'
  const ext = extOf(path)
  if (IMAGE_EXTS.has(ext)) return 'image'
  if (PDF_EXTS.has(ext)) return 'pdf'
  if (VIDEO_EXTS.has(ext)) return 'video'
  if (AUDIO_EXTS.has(ext)) return 'audio'
  if (TABLE_EXTS.has(ext)) return 'table'
  if (MARKDOWN_EXTS.has(ext)) return 'markdown'
  if (VIEWER_OPEN_EXTS.has(ext) || SOURCE_EDIT_EXTS.has(ext)) return 'text'
  return 'unknown'
}
