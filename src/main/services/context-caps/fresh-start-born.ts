/**
 * 725 r8: is a conversation PROVABLY FRESH, born after `since`? Claude keeps its process across both `/clear` and
 * `/resume` (pane-claude-process.ts), so a changed live id alone can be an old thread the human went back to. A fresh
 * one has a transcript file created after `since` that holds no turn from before it. Transcripts only grow, so the head
 * has the oldest lines. Anything unreadable, archived, unstamped or older is not proven.
 */
import { closeSync, openSync, readSync, statSync } from 'fs'

const HEAD_BYTES = 256 * 1024

export function transcriptBornSince(path: string, since: number): boolean {
  if (path.endsWith('.gz')) return false
  try {
    const born = statSync(path).birthtimeMs
    if (born > 0 && born < since) return false
    const head = Buffer.alloc(HEAD_BYTES)
    const fd = openSync(path, 'r')
    let length: number
    try { length = readSync(fd, head, 0, HEAD_BYTES, 0) } finally { closeSync(fd) }
    let stamped = false
    for (const line of head.toString('utf8', 0, length).split('\n')) {
      let at: number
      try { at = Date.parse((JSON.parse(line) as { timestamp?: string }).timestamp ?? '') } catch { continue }
      if (!Number.isFinite(at)) continue
      if (at < since) return false
      stamped = true
    }
    return stamped
  } catch { return false }
}
