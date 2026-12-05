import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AccountHistory } from './history'

const H = 3600_000, NOW = 1_800_000_000_000
const state = vi.hoisted(() => ({ enabled: true, read: vi.fn(), send: vi.fn(), ledger: vi.fn(), history: null as unknown as AccountHistory, quit: null as (() => void) | null }))
vi.mock('electron', () => ({ app: { getPath: () => '/fixture', once: (_event: string, fn: () => void) => { state.quit = fn } }, BrowserWindow: { getAllWindows: () => [{ webContents: { send: state.send } }] } }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const mkdir = vi.fn(async () => undefined)
  return { ...actual, mkdir, default: { ...actual, mkdir } }
})
vi.mock('../instance', () => ({ isSecondaryInstance: () => false }))
vi.mock('../settings', () => ({ getClaudePlanUsageSync: () => state.enabled }))
vi.mock('../agent-adapters', () => ({ getAvailability: async () => [{ name: 'claude', available: true, binaryPath: '/fixture/native/claude' }] }))
vi.mock('../logger', () => ({ getLogger: () => ({ warn: vi.fn() }) }))
vi.mock('../resources/ledger-live', () => ({ resourceLedger: () => ({ claudeMessagesByAccount: () => state.ledger() }) }))
vi.mock('./profiles', () => ({ accountStore: () => ({ snapshot: () => ({ profiles: [{ id: 'a', label: 'Idle', configDir: '/fixture/account-a', fingerprint: 'fp-a' }] }) }) }))
vi.mock('./identity-host', () => ({ claudeJsonFor: () => '/fixture/account-a', identityReader: () => ({ read: () => ({ state: 'signed-in', fp: 'fp-a' }) }) }))
vi.mock('./account-groups-host', () => ({ liveAccountGroups: () => ({ members: new Map([['a', ['a']]]) }) }))
vi.mock('./account-groups', () => ({ oneProfilePerAccount: (_groups: unknown, profiles: unknown[]) => profiles }))
vi.mock('./history-host', () => ({ accountHistory: () => state.history }))
vi.mock('./idle-usage-reader', () => ({ readIdleUsage: (...args: unknown[]) => state.read(...args) }))

import { startIdleUsage } from './idle-usage-host'
import { capacitySnapshot, invalidateCapacity } from './capacity-host'

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(NOW)
  state.enabled = true; state.history = new AccountHistory(); state.read.mockReset(); state.send.mockReset()
  state.ledger.mockReset(); state.ledger.mockResolvedValue(new Map())
  state.read.mockResolvedValue({ sevenDayUsed: 98, fiveHourUsed: 70, sevenDayResetsAt: NOW + 30_000, fiveHourResetsAt: NOW + H })
  invalidateCapacity()
})
afterEach(() => { state.quit?.(); state.quit = null; vi.useRealTimers() })

it('349: the real host refreshes an account with no agent, capacity invalidates on completion, and reset crosses the cache boundary', async () => {
  startIdleUsage()
  await vi.advanceTimersByTimeAsync(0)
  expect(state.read).toHaveBeenCalledWith({ id: 'a', fingerprint: 'fp-a', configDir: '/fixture/account-a' }, expect.any(AbortSignal), '/fixture/idle-usage', '/fixture/native/claude', expect.any(Function))
  expect(state.send).toHaveBeenCalledWith('accounts:changed')
  expect((await capacitySnapshot()).accounts[0].weekLeftPercent).toBe(2)
  await vi.advanceTimersByTimeAsync(30_000)
  expect((await capacitySnapshot()).accounts[0].weekLeftPercent).toBe(100)
  expect(state.read).toHaveBeenCalledTimes(1)
  state.read.mockRejectedValue(new Error('private provider error'))
  await vi.advanceTimersByTimeAsync(30 * 60_000 - 30_000)
  const failed = await capacitySnapshot()
  expect(failed.accounts[0].weekLeftPercent).toBe(100)
  expect(failed.accounts[0].fiveHourLeftPercent).toBe(30)
  expect(failed.line).toContain("couldn’t refresh")
  expect(failed.line).not.toContain('private')
})

it('349: opt-out does not launch the gauge process; on-demand capacity starts the first read after opt-in', async () => {
  state.enabled = false
  startIdleUsage()
  await vi.advanceTimersByTimeAsync(0)
  expect(state.read).not.toHaveBeenCalled()
  state.enabled = true
  await capacitySnapshot()
  await vi.advanceTimersByTimeAsync(0)
  expect(state.read).toHaveBeenCalledTimes(1)
  expect((await capacitySnapshot()).accounts[0].gauge?.observedAt).toBe(NOW)
})

it('349: a refresh completing during the transcript scan reaches the first open view snapshot', async () => {
  let finishScan!: (value: Map<string, unknown>) => void
  state.ledger.mockReturnValueOnce(new Promise((resolve) => { finishScan = resolve }))
  const opening = capacitySnapshot()
  startIdleUsage()
  await vi.advanceTimersByTimeAsync(0)
  expect(state.history.latest('a', 'fp-a')?.sevenDayUsed).toBe(98)
  finishScan(new Map())
  expect((await opening).accounts[0].weekLeftPercent).toBe(2)
})
