import { rmSync } from 'node:fs'
import { isAbsolute, parse } from 'node:path'
import { afterAll } from 'vitest'

const owned = new Set<string>()

/** Register the root immediately after mkdtemp succeeds, even when nested in a
 * path expression. Suite lifetime also covers module fixtures and async teardown. */
export function trackTempDir(dir: string): string {
  if (!isAbsolute(dir) || dir === parse(dir).root) throw new Error(`Invalid test temp root: ${dir}`)
  owned.add(dir)
  return dir
}

afterAll(() => {
  for (const dir of owned) {
    rmSync(dir, { recursive: true, force: true })
    owned.delete(dir)
  }
})
