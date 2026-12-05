import { afterEach, expect, it, vi } from 'vitest'
import { createTerminalInputDiagnostics, rendererInputDiagnostics } from './terminal-input-diagnostics'
import { startPerfProbe } from './perf-probe'
const id = '00000000-0000-4000-8000-000000000001'
afterEach(() => { rendererInputDiagnostics.drain('renderer'); vi.restoreAllMocks() })

it('records metadata for key/pointer/focus and data, without bytes, and unbinds on disposal', () => {
  const container = document.createElement('div')
  container.innerHTML = '<textarea class="xterm-helper-textarea"></textarea>'
  document.body.append(container)
  const textarea = container.querySelector('textarea')!
  const secret = 'credential secret prompt'
  const probe = createTerminalInputDiagnostics(id, container, () => ({ visible: true, active: true }))
  textarea.value = secret
  textarea.dispatchEvent(new KeyboardEvent('keydown', { key: secret, bubbles: true }))
  textarea.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
  probe.event('data')
  probe.dispose()
  textarea.dispatchEvent(new KeyboardEvent('keydown', { key: secret, bubbles: true }))
  const lines = rendererInputDiagnostics.drain('renderer')
  const row = JSON.parse(lines[0].slice(lines[0].indexOf('{')))
  expect(row.c).toEqual({ attach: 1, key: 1, pointer: 1, data: 1, detach: 1 })
  expect(lines.join('\n')).not.toContain(secret)
  expect(textarea.value).toBe(secret)
  container.remove()
})

it('flushes input diagnostics even without echo, only on the existing minute timer, then starts a new generation on remount', () => {
  vi.useFakeTimers()
  const report = vi.fn()
  const stop = startPerfProbe(report)
  const container = document.createElement('div')
  document.body.append(container)
  const first = createTerminalInputDiagnostics(id, container, () => ({ visible: true, active: true }))
  for (let i = 0; i < 1000; i++) first.event('data')
  expect(report).not.toHaveBeenCalled()
  vi.advanceTimersByTime(59999)
  expect(report).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  const initial = report.mock.calls.map(([line]) => line).filter(line => line.startsWith('[input:'))
  expect(initial).toHaveLength(2)
  expect(initial.join('\n')).toContain('"data":1000')
  const generation = JSON.parse(initial[0].slice(initial[0].indexOf('{'))).g
  first.dispose()
  const second = createTerminalInputDiagnostics(id, container, () => ({ visible: true, active: true }))
  second.event('data')
  const next = rendererInputDiagnostics.drain('renderer').map(line => JSON.parse(line.slice(line.indexOf('{'))))
  expect(next.find(row => row.c?.data)?.g).not.toBe(generation)
  second.dispose()
  stop()
  container.remove()
})

it('flushes the renderer partial interval on orderly disposal without waiting for an echo', () => {
  vi.useFakeTimers()
  const report = vi.fn()
  const stop = startPerfProbe(report)
  const container = document.createElement('div')
  document.body.append(container)
  const probe = createTerminalInputDiagnostics(id, container, () => ({ visible: true, active: true }))
  probe.event('data')
  probe.dispose()
  expect(report).not.toHaveBeenCalled()
  stop()
  expect(report.mock.calls.some(([line]) => line.includes('"data":1'))).toBe(true)
  const calls = report.mock.calls.length
  stop()
  expect(report).toHaveBeenCalledTimes(calls)
  container.remove()
})
