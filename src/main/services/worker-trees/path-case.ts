import { realpathSync } from 'fs'

/**
 * J4 (port of an earlier contributor’s 67b4e2527, plus the macOS branch he did not write): two spellings of one folder.
 *
 * NTFS and APFS (as macOS formats it) find a name in any case, and the JS `realpathSync` keeps the case it is GIVEN
 * (measured on both: `realpath(lower)` stays lower-case; `realpathSync.native` returns the name as the disk holds it).
 * So "is this pane's cwd in that tree?" answered no for a cwd that differed from the tree only by case: the tree read
 * as free and a removal could go ahead under a pane. Fail open.
 *
 * On win32 and darwin a path resolves with `realpathSync.native`, and comparisons fold case (and the Unicode form: APFS
 * also finds a name in either normal form). A case-SENSITIVE volume on those platforms then counts a sibling that
 * differs only by case as the same tree: that keeps a tree, never removes one (fail closed). Linux: exactly as before.
 */
export const foldsCase = (platform: NodeJS.Platform = process.platform): boolean => platform === 'win32' || platform === 'darwin'

/** The path as compared: folded where the platform's filesystems fold. Only for comparing, never for use as a path. */
export const foldPath = (p: string, platform: NodeJS.Platform = process.platform): string => (foldsCase(platform) ? p.normalize('NFC').toLowerCase() : p)

/** realpath of an existing path, in the disk's own spelling where names fold. Throws as realpathSync does. */
export const realPathOf = (p: string, platform: NodeJS.Platform = process.platform): string => (foldsCase(platform) ? realpathSync.native(p) : realpathSync(p))

/** `p` is `t` or below it, compared folded. */
export const pathInside = (p: string, t: string, sep: string, platform: NodeJS.Platform = process.platform): boolean => {
  const a = foldPath(p, platform), b = foldPath(t, platform)
  return a === b || a.startsWith(b + sep)
}
