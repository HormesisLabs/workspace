import { VIEWER_OPEN_EXTS, SOURCE_EDIT_EXTS } from '../../shared/safe-paths'
import { IMAGE_EXTS, PDF_EXTS, VIDEO_EXTS, AUDIO_EXTS, TABLE_EXTS } from './preview-classify'

/**
 * Human-facing grouping of every extension the preview panel can open. Derived
 * from the same allowlists the classifier uses (safe-paths + preview-classify),
 * so the hint shown in the UI never drifts from what actually renders.
 *
 * Buckets mirror the classifier's renderer kinds (image / pdf / video / audio /
 * table) plus two text buckets: "Text & data" (the remaining VIEWER_OPEN_EXTS)
 * and "Code" (SOURCE_EDIT_EXTS, rendered read-only).
 */
export interface FileTypeCategory {
  label: string
  exts: string[]
}

/** Sorted, de-duped extensions WITH the leading dot. */
function sortExts(set: Iterable<string>): string[] {
  return Array.from(new Set(set)).sort((a, b) => a.localeCompare(b))
}

// Media / table extensions are already routed by their own sets; everything
// else in the viewer allowlist is plain "text & data".
const SPECIAL = new Set<string>([...IMAGE_EXTS, ...PDF_EXTS, ...VIDEO_EXTS, ...AUDIO_EXTS, ...TABLE_EXTS])
const TEXT_DATA_EXTS = sortExts([...VIEWER_OPEN_EXTS].filter((e) => !SPECIAL.has(e)))

export const SUPPORTED_CATEGORIES: FileTypeCategory[] = [
  { label: 'Images', exts: sortExts(IMAGE_EXTS) },
  { label: 'Documents', exts: sortExts(PDF_EXTS) },
  { label: 'Video', exts: sortExts(VIDEO_EXTS) },
  { label: 'Audio', exts: sortExts(AUDIO_EXTS) },
  { label: 'Tables', exts: sortExts(TABLE_EXTS) },
  { label: 'Text & data', exts: TEXT_DATA_EXTS },
  { label: 'Code', exts: sortExts(SOURCE_EDIT_EXTS) },
]

/** Flat, de-duped list of every supported extension (with dot), for a compact
 *  one-line summary. */
export const ALL_SUPPORTED_EXTS: string[] = sortExts([
  ...VIEWER_OPEN_EXTS,
  ...SOURCE_EDIT_EXTS,
])
