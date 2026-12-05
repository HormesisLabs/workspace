import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { startTaskSync, stopTaskSync } from './task-sync'
const h = vi.hoisted(() => ({ rows: [{ id: 'p', projectPath: '/project' }], exists: false,
  watchers: [] as Array<{ close: ReturnType<typeof vi.fn>; callback: (event: string, name: string) => void }> }))
vi.mock('fs', () => {
  const api = { existsSync: () => h.exists, watch: (_path: string, _opts: unknown, callback: (event: string, name: string) => void) => {
    const w = { close: vi.fn(), callback }; h.watchers.push(w); return w
  } }
  return { ...api, default: api }
})
vi.mock('./database', () => ({ domains: {}, tasks: {}, getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ all: () => h.rows }) }) }) }) }))
vi.mock('drizzle-orm', () => ({ eq: vi.fn(), and: vi.fn(), isNotNull: vi.fn() }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), debug: vi.fn() }) }))
beforeEach(() => { vi.useFakeTimers(); h.watchers = []; h.exists = false; h.rows = [{ id: 'p', projectPath: '/project' }] })
afterEach(() => { stopTaskSync(); vi.useRealTimers() })

it('100 project refreshes retain one missing-PLAN watcher and stop closes it', () => {
  for (let i = 0; i < 100; i++) startTaskSync()
  expect(h.watchers).toHaveLength(1)
  stopTaskSync()
  expect(h.watchers[0].close).toHaveBeenCalledTimes(1)
})
it('replaces the waiting watcher once when PLAN appears and ignores a late directory event', () => {
  startTaskSync()
  const waiting = h.watchers[0]
  h.exists = true
  waiting.callback('rename', 'PLAN.md')
  waiting.callback('rename', 'PLAN.md')
  startTaskSync()
  expect(h.watchers).toHaveLength(2)
  stopTaskSync()
  expect(waiting.close).toHaveBeenCalledTimes(1)
  expect(h.watchers[1].close).toHaveBeenCalledTimes(1)
})
it('closes watches and clears queued reconciliation when their project is removed', () => {
  h.exists = true
  startTaskSync()
  expect(vi.getTimerCount()).toBe(1)
  h.rows = []
  startTaskSync()
  expect(h.watchers[0].close).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
  h.watchers[0].callback('change', 'PLAN.md')
  expect(vi.getTimerCount()).toBe(0)
})
