import { describe, it, expect } from 'vitest'
import { mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'fs'
import { trackTempDir } from '../../test-support/temp-dirs'
import { tmpdir } from 'os'
import { join } from 'path'
import { dirLedgerFileStore } from './ledger-file-store'
import type { StoredLedgerFile } from './ledger-host'

const entry = (offset: number): StoredLedgerFile => ({ kind: 'claude', file: '1:2', size: offset + 10, change: '3:4', offset, anchor: 'ab', state: { messages: [], turns: [], cwd: '/w' } })

describe('523 · dirLedgerFileStore: one JSON file per transcript, in userData', () => {
  it('gives back what was put, replaces it whole, and leaves no temp file behind', async () => {
    const dir = join(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-523-'))), 'resource-ledger')
    const store = dirLedgerFileStore(dir)
    expect(await store.get('/p/a.jsonl')).toBeUndefined()
    await store.put('/p/a.jsonl', entry(5))
    await store.put('/p/a.jsonl', entry(9))
    await store.put('/p/b.jsonl', entry(1))
    expect(await store.get('/p/a.jsonl')).toEqual(entry(9))
    expect(await store.get('/p/b.jsonl')).toEqual(entry(1))
    expect(readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([])
    expect(readdirSync(dir)).toHaveLength(2)
  })

  it('ignores an entry of another format, one written for another path, and one that is not JSON', async () => {
    const dir = join(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-523-'))), 'resource-ledger')
    const store = dirLedgerFileStore(dir)
    await store.put('/p/a.jsonl', entry(5))
    const [name] = readdirSync(dir)
    const saved = JSON.parse(readFileSync(join(dir, name), 'utf8'))
    writeFileSync(join(dir, name), JSON.stringify({ ...saved, format: 0 }))
    expect(await store.get('/p/a.jsonl')).toBeUndefined()
    writeFileSync(join(dir, name), JSON.stringify({ ...saved, path: '/p/other.jsonl' }))
    expect(await store.get('/p/a.jsonl')).toBeUndefined()
    writeFileSync(join(dir, name), '{ half')
    expect(await store.get('/p/a.jsonl')).toBeUndefined()
  })

  it('prunes entries not rewritten for 9 days, and keeps the rest', async () => {
    const dir = join(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-523-'))), 'resource-ledger')
    const now = Date.parse('2026-10-29T00:00:00Z')
    const store = dirLedgerFileStore(dir, () => now)
    await store.put('/p/old.jsonl', entry(1))
    await store.put('/p/new.jsonl', entry(2))
    // Entries age by their file's mtime: the old one was last written 10 days ago, the new one yesterday.
    for (const name of readdirSync(dir)) {
      const at = new Date(now - (JSON.parse(readFileSync(join(dir, name), 'utf8')).path === '/p/old.jsonl' ? 10 : 1) * 86_400_000)
      utimesSync(join(dir, name), at, at)
    }
    expect(await store.prune()).toBe(1)
    expect(await store.get('/p/old.jsonl')).toBeUndefined()
    expect(await store.get('/p/new.jsonl')).toEqual(entry(2))
  })
})
