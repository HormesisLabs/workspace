import { describe, it, expect, afterEach } from 'vitest'
import { writeFileSync, appendFileSync, rmSync, existsSync, truncateSync, renameSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { randomBytes } from 'crypto'
import { readConversation, cachedSessionCwd } from './conversation-tail'

/**
 * Incremental-read tests for the scrollback-friendly conversation
 * tail. Verifies that we only read the byte delta on follow-up polls,
 * detect truncation correctly, and don't choke on append-mid-read.
 */

const tmpFiles: string[] = []

function tmpFile(): string {
  const p = join(tmpdir(), `convtail-${randomBytes(4).toString('hex')}.jsonl`)
  tmpFiles.push(p)
  return p
}

afterEach(() => {
  for (const f of tmpFiles) {
    if (existsSync(f)) rmSync(f, { force: true })
  }
  tmpFiles.length = 0
})

describe('readConversation (incremental)', () => {
  it('returns null for a missing file', async () => {
    expect(await readConversation('/no/such/path.jsonl')).toBeNull()
  })

  it('reads the full file when sinceBytes is undefined or 0', async () => {
    const p = tmpFile()
    writeFileSync(p, '{"a":1}\n{"b":2}\n', 'utf8')
    const r = await readConversation(p)
    expect(r).not.toBeNull()
    expect(r!.lines).toEqual(['{"a":1}', '{"b":2}'])
    expect(r!.truncated).toBe(false)
    expect(r!.sizeBytes).toBe(16)
  })

  it('returns empty lines when sinceBytes equals file size (no growth)', async () => {
    const p = tmpFile()
    writeFileSync(p, '{"a":1}\n', 'utf8')
    const first = await readConversation(p)
    expect(first).not.toBeNull()
    const second = await readConversation(p, first!.sizeBytes)
    expect(second).not.toBeNull()
    expect(second!.lines).toEqual([])
    expect(second!.truncated).toBe(false)
    expect(second!.sizeBytes).toBe(first!.sizeBytes)
  })

  it('reads only appended bytes on incremental poll', async () => {
    const p = tmpFile()
    writeFileSync(p, '{"a":1}\n', 'utf8')
    const first = await readConversation(p)
    // Append a second line.
    appendFileSync(p, '{"b":2}\n', 'utf8')
    const second = await readConversation(p, first!.sizeBytes)
    expect(second!.lines).toEqual(['{"b":2}'])
    expect(second!.truncated).toBe(false)
  })

  it('flags truncated=true and re-reads everything when the file shrank', async () => {
    const p = tmpFile()
    writeFileSync(p, '{"a":1}\n{"b":2}\n{"c":3}\n', 'utf8')
    const first = await readConversation(p)
    // Simulate file rewrite — truncate then write something smaller.
    truncateSync(p, 0)
    writeFileSync(p, '{"new":true}\n', 'utf8')
    const second = await readConversation(p, first!.sizeBytes)
    expect(second!.truncated).toBe(true)
    expect(second!.lines).toEqual(['{"new":true}'])
  })

  it('flags truncated=true when the file was rewritten to a size >= the old size', async () => {
    const p = tmpFile()
    // 24 bytes across 3 lines.
    writeFileSync(p, '{"a":1}\n{"b":2}\n{"c":3}\n', 'utf8')
    const first = await readConversation(p)
    expect(first!.sizeBytes).toBe(24)
    // Compaction: a full rewrite whose new size is >= the old one, so the
    // size check alone wouldn't catch it. First line is longer than 24 bytes,
    // so the old offset (24) lands mid-line, not on a '\n'.
    const rewritten = '{"rewritten":"0123456789abcdef"}\n{"y":2}\n'
    writeFileSync(p, rewritten, 'utf8')
    expect(rewritten.length).toBeGreaterThanOrEqual(24)
    const second = await readConversation(p, first!.sizeBytes)
    expect(second!.truncated).toBe(true)
    expect(second!.lines).toEqual(['{"rewritten":"0123456789abcdef"}', '{"y":2}'])
  })

  it('filters empty lines from the result', async () => {
    const p = tmpFile()
    writeFileSync(p, '{"a":1}\n\n\n{"b":2}\n\n', 'utf8')
    const r = await readConversation(p)
    expect(r!.lines).toEqual(['{"a":1}', '{"b":2}'])
  })

  it('handles 0-byte sinceBytes the same as undefined', async () => {
    const p = tmpFile()
    writeFileSync(p, '{"a":1}\n', 'utf8')
    const r = await readConversation(p, 0)
    expect(r!.lines).toEqual(['{"a":1}'])
  })
})

it('bounds verifier context before reading and parsing a large transcript', async () => {
  const { readConversationTail } = await import('./conversation-tail')
  const path = tmpFile()
  const old = JSON.stringify({ text: 'old'.repeat(500_000) })
  const recent = JSON.stringify({ text: 'recent response' })
  writeFileSync(path, old + '\n' + recent + '\n')
  const tail = await readConversationTail(path, 1024)
  expect(tail.omitted).toBe(true)
  expect(tail.lines.filter(Boolean)).toEqual([recent])
})

describe('523 · cachedSessionCwd: a transcript\'s cwd is read again only when the file changed', () => {
  it('answers an unchanged file from its stamp, and reads it again after an append, a replace, or once it is gone', () => {
    const p = tmpFile()
    writeFileSync(p, '{"cwd":"/w/a"}\n', 'utf8')
    let reads = 0
    const read = (path: string) => { reads++; return existsSync(path) ? '/w/a' : null }
    for (let i = 0; i < 3; i++) expect(cachedSessionCwd(p, read)).toBe('/w/a')
    expect(reads).toBe(1)
    appendFileSync(p, '{"type":"assistant"}\n')
    cachedSessionCwd(p, read)
    expect(reads).toBe(2)
    const next = tmpFile()
    writeFileSync(next, '{"cwd":"/w/a"}\n{"type":"assistant"}\n', 'utf8')
    renameSync(next, p)
    cachedSessionCwd(p, read)
    expect(reads).toBe(3)
    cachedSessionCwd(p, read)
    expect(reads).toBe(3)
    rmSync(p)
    expect(cachedSessionCwd(p, read)).toBeNull()
    expect(reads).toBe(4)
  })
})
