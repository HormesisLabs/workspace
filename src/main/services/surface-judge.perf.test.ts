import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { trackTempDir } from '../test-support/temp-dirs'
import type { JudgeCard } from '../../shared/judge'
import { __setSurfaceStorePathsForTest, getSurface } from './surface-store'
import { syncJudgeSurface } from './surface-service'

const h = vi.hoisted(() => ({ dir: '', writes: 0, send: vi.fn() }))
vi.mock('fs', async original => {
  const fs = await original<typeof import('fs')>()
  const api = { ...fs, writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => { h.writes++; return fs.writeFileSync(...args) } }
  return { ...api, default: api }
})
vi.mock('electron', () => ({ app: { getPath: () => h.dir }, BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: { send: h.send } }] } }))
vi.mock('./database', () => ({ getDb: vi.fn(), domains: {} }))
vi.mock('./agent-provenance', () => ({ callerProvenance: vi.fn(), callerScope: vi.fn() }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))

beforeEach(() => {
  h.dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-503-surface-')))
  __setSurfaceStorePathsForTest(join(h.dir, 'surfaces.json'), join(h.dir, 'snapshots'))
  h.writes = 0; h.send.mockClear()
})
afterEach(() => __setSurfaceStorePathsForTest(null, null))

it('four retries of 200 unchanged judge surfaces cause zero writes and zero IPC sends', () => {
  const cards = Array.from({ length: 200 }, (_, i) => ({
    id: String(i), title: 'Review', question: 'Approve?', state: 'approved', supersededBy: null,
    createdAt: '2026-10-26T00:00:00Z', provenance: { paneId: 'p', projectId: 'hw' },
  } as JudgeCard))
  for (const card of cards) syncJudgeSurface(card)
  expect(h.writes).toBe(200)
  expect(h.send).toHaveBeenCalledTimes(200)
  const updatedAt = getSurface(() => h.dir, 'judge-0')!.updatedAt
  h.writes = 0; h.send.mockClear()
  for (let tick = 0; tick < 4; tick++) for (const card of cards) syncJudgeSurface(card)
  console.log('503 unchanged judge retries', { writes: h.writes, sends: h.send.mock.calls.length })
  expect(h.writes).toBe(0)
  expect(h.send).not.toHaveBeenCalled()
  expect(getSurface(() => h.dir, 'judge-0')!.updatedAt).toBe(updatedAt)
  syncJudgeSurface({ ...cards[0], state: 'superseded', supersededBy: 'next' })
  expect(h.writes).toBe(1)
  expect(h.send).toHaveBeenCalledTimes(1)
  expect(getSurface(() => h.dir, 'judge-0')!.supersededBy).toBe('judge-next')
})
