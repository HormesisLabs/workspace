import { existsSync, readdirSync } from 'fs'
import { join } from 'path'
import { encodeCwd } from '../conversation-tail'

/**
 * Where a pane's conversation lives in one config dir: `<dir>/projects/<folder>/<id>.jsonl`, the pane's own folder
 * first, then any (account-truth, founder.149).
 *
 * Perf round 5: account-truth asks this for every live Claude pane × every profile once a minute, plus once per pane
 * process. Uncached, a dir that does NOT hold the conversation cost one `existsSync` per project folder, every time:
 * the top fs caller of the stage-4 runs, ~930 calls/min and 1.8–4.3 s of main thread per hour at 16 agents
 * (docs/STATUS-WINDOWS-PERF-ROUND4-2026-10-16.md, "Tier C ranking"). Now:
 * - the pane's own folder is always checked first (one call), so a conversation that appears there is seen at once
 *   and outranks a remembered copy elsewhere (account-truth compares copies by mtime and re-pins on the result);
 * - a path found elsewhere is then re-checked with one `existsSync` (dropped if it is gone);
 * - the folder scan, on a miss, is not repeated for `SCAN_MISS_TTL_MS`. A copy that lands in another folder of a
 *   dir that had none is therefore seen up to 5 min late; a move clears everything (`forget`), so the moved copy is
 *   seen at once.
 */
export const SCAN_MISS_TTL_MS = 5 * 60_000

export interface LocatorFs {
  exists(path: string): boolean
  /** The entries of `dir`; throws when it cannot be read. */
  list(dir: string): string[]
}

const realFs: LocatorFs = { exists: existsSync, list: (dir) => readdirSync(dir) }

export class ConversationLocator {
  private found = new Map<string, string>()
  private missed = new Map<string, number>()

  constructor(private fs: LocatorFs = realFs, private now: () => number = Date.now) {}

  pathIn(dir: string, claudeSessionId: string | null, cwd: string | null): string | null {
    if (!claudeSessionId || !/^[0-9a-f-]{36}$/i.test(claudeSessionId)) return null
    const key = `${dir}\0${claudeSessionId}`
    const root = join(dir, 'projects')
    const file = `${claudeSessionId}.jsonl`
    if (cwd) {
      const direct = join(root, encodeCwd(cwd), file)
      if (this.fs.exists(direct)) return this.remember(key, direct)
    }
    // Only after the pane's own folder: a remembered copy elsewhere never outranks it.
    const known = this.found.get(key)
    if (known) {
      if (this.fs.exists(known)) return known
      this.found.delete(key)
    }
    const missedAt = this.missed.get(key)
    if (missedAt !== undefined && this.now() - missedAt < SCAN_MISS_TTL_MS) return null
    let folders: string[] = []
    try { folders = this.fs.list(root) } catch { /* no projects dir */ }
    for (const folder of folders) {
      const p = join(root, folder, file)
      if (this.fs.exists(p)) return this.remember(key, p)
    }
    this.missed.set(key, this.now())
    return null
  }

  /** Drops every entry whose conversation is not in `live` (the panes' current ids), so the maps stay bounded. */
  keepOnly(live: Set<string>): void {
    for (const map of [this.found, this.missed] as Map<string, unknown>[]) {
      for (const key of map.keys()) if (!live.has(key.slice(key.indexOf('\0') + 1))) map.delete(key)
    }
  }

  /** After a move: a copy may now be anywhere. */
  forget(): void {
    this.found.clear()
    this.missed.clear()
  }

  private remember(key: string, path: string): string {
    this.found.set(key, path)
    this.missed.delete(key)
    return path
  }
}
