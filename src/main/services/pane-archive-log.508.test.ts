import { afterAll, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const dir = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({ app: { getPath: () => dir.userData } }))
dir.userData = mkdtempSync(join(tmpdir(), 'hw-508-archive-log-'))
afterAll(() => rmSync(dir.userData, { recursive: true, force: true }))

it('appends a batch as JSON lines in order, owner-only, after what is already there', async () => {
  const { appendArchiveEvents } = await import('./pane-archive-log')
  appendArchiveEvents([{ event: 'archive', paneId: 'a' }])
  appendArchiveEvents(Array.from({ length: 3 }, (_, i) => ({ event: 'archive-tier', paneId: `p${i}` })))
  appendArchiveEvents([])
  const file = join(dir.userData, 'pane-archive', 'archive.jsonl')
  const lines = readFileSync(file, 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l))
  expect(lines.map((l) => l.paneId)).toEqual(['a', 'p0', 'p1', 'p2'])
  expect(lines.every((l) => typeof l.at === 'number')).toBe(true)
  expect(statSync(file).mode & 0o777).toBe(0o600)
})
