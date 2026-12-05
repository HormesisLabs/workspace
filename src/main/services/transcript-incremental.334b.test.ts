import { afterEach, expect, it, vi } from 'vitest'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { transcriptHasSince } from './transcript-tail-token'

const counters = vi.hoisted(() => ({ bytes: 0, sync: 0 }))
vi.mock('fs', async original => {
  const fs = await original<typeof import('fs')>()
  const readSync = (...args: Parameters<typeof fs.readSync>) => {
    counters.sync++
    const read = fs.readSync(...args)
    counters.bytes += read
    return read
  }
  return { ...fs, readSync, default: { ...fs, readSync } }
})
vi.mock('fs/promises', async original => {
  const fs = await original<typeof import('fs/promises')>()
  const open = async (...args: Parameters<typeof fs.open>) => {
    const file = await fs.open(...args)
    const read = file.read.bind(file)
    file.read = (async (...args: Parameters<typeof read>) => {
      const result = await read(...args)
      counters.bytes += result.bytesRead
      return result
    }) as typeof file.read
    return file
  }
  return { ...fs, open, default: { ...fs, open } }
})

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const file = () => { const dir = mkdtempSync(join(tmpdir(), 'hw-334b-receipt-')); dirs.push(dir); return join(dir, 'transcript.jsonl') }

it('30 receipt polls consume unchanged transcript bytes once, asynchronously', async () => {
  const path = file()
  const body = Array.from({ length: 1024 }, () => JSON.stringify({ type: 'assistant', text: 'x'.repeat(1000) }) + '\n').join('')
  writeFileSync(path, body)
  counters.bytes = 0; counters.sync = 0
  for (let i = 0; i < 30; i++) expect(await transcriptHasSince(path, 'missing', 0)).toBe(false)
  expect(counters.bytes).toBeLessThanOrEqual(Buffer.byteLength(body) + 1)
  expect(counters.sync, 'no synchronous transcript reads on the receipt path').toBe(0)
  const receipt = JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'token-334b' } })
  appendFileSync(path, receipt.slice(0, 35))
  expect(await transcriptHasSince(path, 'token-334b', 0)).toBe(false)
  appendFileSync(path, receipt.slice(35) + '\n')
  expect(await transcriptHasSince(path, 'token-334b', 0)).toBe(true)
})

it('truncation invalidates prior receipts and restarts the file cursor', async () => {
  const path = file()
  writeFileSync(path, JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'old-token' } }) + '\n')
  expect(await transcriptHasSince(path, 'old-token', 0)).toBe(true)
  writeFileSync(path, '{}\n')
  expect(await transcriptHasSince(path, 'old-token', 0)).toBe(false)
  appendFileSync(path, JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'new-token' } }) + '\n')
  expect(await transcriptHasSince(path, 'new-token', 0)).toBe(true)
})
