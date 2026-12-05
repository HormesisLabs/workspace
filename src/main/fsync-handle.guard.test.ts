import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, resolve } from 'path'

/**
 * 549 (#125): on Windows, fsync works only through a handle opened for writing and never on a folder, so a save that
 * reopened its temp file read-only ('r') to flush it, or flushed its folder, failed there with EPERM on every call
 * (follow-up tracking never worked on Windows). Flushing goes through services/durable-fs.ts (fsyncFile, fsyncDir).
 * This catches the copied pattern: an fsyncSync whose descriptor was opened 'r' a few lines above, or a folder.
 */
const ROOT = resolve('src/main')
const ALLOWED = new Set(['services/durable-fs.ts'])
const READ_ONLY_OPEN = /openSync\([^)]*,\s*['"]r['"]\s*\)|openSync\(\s*dirname\(|openSync\([^)]*(?:Dir|dir)\(\)\s*,/

function sources(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry)
    if (statSync(p).isDirectory()) out.push(...sources(p))
    else if (/\.ts$/.test(entry) && !/\.test\.ts$|\.testutil\.ts$/.test(entry)) out.push(p)
  }
  return out
}

describe('549 #125: no fsync through a read-only handle or on a folder (use durable-fs)', () => {
  it('every fsyncSync outside durable-fs flushes a descriptor opened for writing', () => {
    const offenders: string[] = []
    for (const file of sources(ROOT)) {
      const rel = relative(ROOT, file)
      if (ALLOWED.has(rel)) continue
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, i) => {
        if (!line.includes('fsyncSync(')) return
        const window = lines.slice(Math.max(0, i - 3), i + 1).join('\n')
        if (READ_ONLY_OPEN.test(window)) offenders.push(`${rel}:${i + 1}: ${line.trim()}`)
      })
    }
    expect(offenders, 'flush with fsyncFile / fsyncDir from services/durable-fs.ts').toEqual([])
  })
})
