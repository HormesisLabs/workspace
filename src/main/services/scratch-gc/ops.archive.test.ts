import { expect, it } from 'vitest'
import { mkdtempSync, writeFileSync, existsSync, rmSync, realpathSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { remove, type OpsContext } from './ops'
it.each(['.jsonl', '.jsonl.gz', '.jsonl.gz.hw.json', '.jsonl.hw-lock', '.jsonl.hw-lock.reclaim'])('refuses transcript %s', async suffix => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hw-466-gc-')))
  const path = join(dir, `session${suffix}`)
  const ctx: OpsContext = { tmp: dir, scratchpadRoot: dir, trashRoot: dir, toolchainStoreRoot: dir, projectRoots: [], referencedStoreShas: [], installedVersion: null, protectedRoots: [] }
  try { writeFileSync(path, 'synthetic'); await expect(remove(path, ctx)).rejects.toThrow('transcript'); expect(existsSync(path)).toBe(true) }
  finally { rmSync(dir, { recursive: true, force: true }) }
})
