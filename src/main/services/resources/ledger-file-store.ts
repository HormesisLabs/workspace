import { createHash } from 'crypto'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'fs/promises'
import { join } from 'path'
import type { LedgerFileStore, StoredLedgerFile } from './ledger-host'

/**
 * 523: the ledger's parses on disk, one JSON file per transcript, named by the SHA-1 of its path. Only files whose
 * parse moved on are written (atomically: a temp file, then a rename), and a start reads only the entries of the
 * transcripts it opens. A cache: deleting the folder costs one full parse.
 */

/** Bump when a parser's output or saved state changes shape: older entries are then parsed again. */
const FORMAT = 2
/** An entry not rewritten for this long belongs to a transcript older than every window the ledger reads. */
const STALE_MS = 9 * 24 * 3600_000

export interface DirLedgerFileStore extends LedgerFileStore {
  /** Delete entries older than STALE_MS; returns how many went. */
  prune(): Promise<number>
}

export function dirLedgerFileStore(dir: string, now: () => number = Date.now): DirLedgerFileStore {
  const nameOf = (path: string) => `${createHash('sha1').update(path).digest('hex')}.json`
  let made: Promise<unknown> | null = null
  return {
    async get(path) {
      let text: string
      try {
        text = await readFile(join(dir, nameOf(path)), 'utf8')
      } catch {
        return undefined
      }
      try {
        const saved = JSON.parse(text) as { format?: unknown; path?: unknown; entry?: StoredLedgerFile }
        return saved.format === FORMAT && saved.path === path && saved.entry ? saved.entry : undefined
      } catch {
        return undefined
      }
    },
    async put(path, entry) {
      made ??= mkdir(dir, { recursive: true })
      await made
      const name = nameOf(path)
      const temp = join(dir, `.${name}.${process.pid}.tmp`)
      await writeFile(temp, JSON.stringify({ format: FORMAT, path, entry }))
      await rename(temp, join(dir, name))
    },
    async prune() {
      let names: string[]
      try {
        names = await readdir(dir)
      } catch {
        return 0
      }
      let removed = 0
      for (const name of names) {
        const path = join(dir, name)
        try {
          if (now() - (await stat(path)).mtimeMs < STALE_MS) continue
          await rm(path, { force: true })
          removed++
        } catch {
          /* gone already */
        }
      }
      return removed
    },
  }
}
