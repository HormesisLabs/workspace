import { afterEach, expect, it, vi } from 'vitest'
const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn() }))
vi.mock('./logger', () => ({ getLogger: () => log }))
import { startPerfMonitor, stopPerfMonitor } from './perf-monitor'
import { mainInputDiagnostics, observeTerminalWrite } from './terminal-input-diagnostics'
afterEach(() => { stopPerfMonitor(); mainInputDiagnostics.drain('main'); vi.clearAllMocks() })

it('records missing sessions in the main heartbeat with no per-write logging or retry', () => {
  vi.useFakeTimers()
  startPerfMonitor()
  const writer = vi.fn()
  for (let i = 0; i < 1000; i++) observeTerminalWrite('00000000-0000-4000-8000-000000000001', null, writer)
  expect(writer).not.toHaveBeenCalled()
  expect(log.info).not.toHaveBeenCalled()
  expect(log.warn).not.toHaveBeenCalled()
  vi.advanceTimersByTime(59999)
  expect(log.info).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(log.info.mock.calls.filter(([line]) => line.startsWith('[input:main]'))).toHaveLength(1)
  expect(log.info.mock.calls.flat().join('\n')).toContain('"received":1000,"missing":1000')
})

it('flushes a partial diagnostic interval on orderly shutdown, without repeating it', () => {
  vi.useFakeTimers()
  startPerfMonitor()
  observeTerminalWrite('00000000-0000-4000-8000-000000000001', null, vi.fn())
  stopPerfMonitor()
  expect(log.info.mock.calls.filter(([line]) => line.startsWith('[input:main]'))).toHaveLength(1)
  stopPerfMonitor()
  expect(log.info.mock.calls.filter(([line]) => line.startsWith('[input:main]'))).toHaveLength(1)
})
