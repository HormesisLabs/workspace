import { afterEach, expect, it, vi } from 'vitest'
import type { TabChange } from './terminalStore'
import { createTabChangeQueue } from './tab-change-queue'
afterEach(() => vi.unstubAllGlobals())
it('coalesces notifications until the next frame and serializes slow fetches', async () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.push(fn); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  let finish!: () => void
  const reconcile = vi.fn((_changes: TabChange[]) => new Promise<void>(resolve => { finish = resolve }))
  const queue = createTabChangeQueue(reconcile)
  for (let i = 0; i < 1161; i++) queue.enqueue([{ id: String(i), kind: 'updated' }])
  expect(reconcile.mock.calls.length).toBe(0)
  expect(frames).toHaveLength(1)
  frames.shift()!(0)
  expect(reconcile).toHaveBeenCalledTimes(1)
  expect(reconcile.mock.calls[0][0]).toHaveLength(1161)
  queue.enqueue([{ id: 'a', kind: 'added' }]); queue.enqueue([{ id: 'a', kind: 'updated' }])
  expect(frames).toHaveLength(0)
  finish(); await Promise.resolve(); await Promise.resolve()
  expect(frames).toHaveLength(1)
  frames.shift()!(16)
  expect(reconcile.mock.lastCall?.[0]).toEqual([{ id: 'a', kind: 'added' }])
  finish(); queue.dispose()
})
