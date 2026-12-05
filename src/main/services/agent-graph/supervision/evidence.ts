import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { fsyncFile } from '../../durable-fs'
import { join } from 'node:path'
/** Immutable outcome evidence, separate from bounded delivery summaries. */
export function saveOutcomeEvidence(directory: string, key: string, snapshot: unknown): string {
  const id = createHash('sha256').update(key).digest('hex')
  mkdirSync(directory, { recursive: true })
  const path = join(directory, `${id}.json`)
  if (!existsSync(path)) {
    writeFileSync(`${path}.tmp`, JSON.stringify(snapshot), { mode: 0o600 })
    fsyncFile(`${path}.tmp`) // durable-fs: a write handle on Windows (549, #125)
    renameSync(`${path}.tmp`, path)
  }
  return id
}
export function readOutcomeEvidence(directory: string, id: string): unknown {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid evidence identity')
  return JSON.parse(readFileSync(join(directory, `${id}.json`), 'utf8'))
}
