import { act, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { StatusBar } from './StatusBar'
import { fitStatusBar } from './statusbar-fit'

vi.mock('./statusbar-fit', () => ({ fitStatusBar: vi.fn(() => 0) }))

afterEach(() => vi.unstubAllGlobals())

it('fits changed bar inputs once, ignoring twenty overlay countdown ticks and identical text replacements', async () => {
  const frames = new Map<number, FrameRequestCallback>()
  let next = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++next, fn); return next })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  // No real wait: the observer's records arrive in a microtask and React's work flushes inside act; then one frame.
  // Less real time means fewer GCs: happy-dom 20.10.6 keeps each observed target's callback only through a WeakRef to
  // a fresh closure (mutation-observer/MutationObserverListener.js:29), so a GC after observe() silences a live
  // MutationObserver without an error (the agent (2), release325 review). This test then fails, never passes falsely.
  const flush = async () => {
    await act(async () => {})
    act(() => { const pending = [...frames.values()]; frames.clear(); pending.forEach(fn => fn(0)) })
  }
  const { container } = render(<StatusBar />)
  const footer = container.querySelector('footer')!
  const segment = footer.querySelector('.statusbar-monitors')!
  const label = document.createElement('span')
  label.textContent = 'Monitors: 1 failing'
  segment.append(label)
  await flush()
  vi.mocked(fitStatusBar).mockClear()
  const overlay = document.createElement('div')
  overlay.className = 'rp-pop'
  segment.append(overlay)
  await flush()
  for (let i = 0; i < 20; i++) {
    overlay.textContent = `Delivery in ${20 - i}`
    label.textContent = 'Monitors: 1 failing'
    await flush()
  }
  console.log('502 irrelevant ticks: fit calls', vi.mocked(fitStatusBar).mock.calls.length)
  expect(fitStatusBar).not.toHaveBeenCalled()
  label.textContent = 'Monitors: 2 failing'
  await flush()
  expect(fitStatusBar).toHaveBeenCalledTimes(1)
  label.style.fontSize = '15px'
  await flush()
  expect(fitStatusBar).toHaveBeenCalledTimes(2)
})
