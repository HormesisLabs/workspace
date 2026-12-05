import { mkdir, open, readFile, rename } from 'fs/promises'
import { dirname } from 'path'
import type { ClearedEntry, HealthClearStore } from './service'

/**
 * 651: where Clear all's rows are kept across restarts (`<userData>/health/cleared.json` in the app). Written temp →
 * flush → rename, all async: nothing in workspace-health blocks the event loop (live-source.test.ts). The service runs
 * saves one at a time, so one temp name per process is enough. A missing file is an empty list.
 */
export function fileClearStore(path: () => string): HealthClearStore {
  return {
    load: async () => {
      try { return JSON.parse(await readFile(path(), 'utf8')) as ClearedEntry[] }
      catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []; throw err }
    },
    save: async (entries) => {
      const file = path()
      await mkdir(dirname(file), { recursive: true })
      const tmp = `${file}.${process.pid}.tmp`
      const fh = await open(tmp, 'w', 0o600)
      try { await fh.writeFile(JSON.stringify(entries)); await fh.sync() } finally { await fh.close() }
      await rename(tmp, file)
    },
  }
}
