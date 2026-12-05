import { join } from 'node:path'

/**
 * Salvage a preview path that doesn't exist by re-rooting its tail across the
 * known project roots.
 *
 * Agents mis-root paths across sibling projects — e.g. asking for
 * `…/HormesisWorkspace/demo-kit/CUE-CARD.txt` when the file lives in
 * `…/HomeroomMarketing/demo-kit/CUE-CARD.txt`. The requested path names a
 * real file, just under the wrong root, so instead of a dead "File not found"
 * preview we drop leading segments one at a time and try the remainder under
 * every project root, longest tail first (most specific match wins). Also
 * covers agents passing a project-relative path outright (i = 0).
 *
 * Existence-arbitrated like the wrapped-link fix: we only ever open a path
 * that actually exists; if nothing matches, the original is returned and the
 * preview shows its normal not-found state.
 *
 * 528: a path whose drive is gone (`unavailable` names why: work-volume `externalPathIssue`) is never salvaged. Its
 * tail under another project would be ANOTHER project's file, shown as if it were this one.
 */
export function salvageMissingPath(
  requested: string,
  projectRoots: string[],
  exists: (p: string) => boolean,
  unavailable: (p: string) => string | null = () => null,
): string {
  if (exists(requested) || unavailable(requested)) return requested
  const segs = requested.replace(/\\/g, '/').split('/').filter(Boolean)
  for (let i = 0; i < segs.length; i++) {
    const tail = segs.slice(i)
    for (const root of projectRoots) {
      const cand = join(root, ...tail)
      if (cand !== requested && exists(cand)) return cand
    }
  }
  return requested
}
