import { act, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useFullScreenAttribute } from './window-chrome'

/** 376: <html data-fullscreen> mirrors the window's native full screen; index.css gives the traffic lights' inset back. */
function Probe() { useFullScreenAttribute(); return null }
const html = () => document.documentElement
function chrome(initial: boolean) {
  let cb: ((on: boolean) => void) | undefined, resolve!: (v: boolean) => void
  const api = { isFullScreen: () => new Promise<boolean>(r => { resolve = r }), onFullScreen: (f: (on: boolean) => void) => { cb = f; return () => { cb = undefined } } }
  ;(window as unknown as { workspace: unknown }).workspace = { windowChrome: api }
  return { emit: (on: boolean) => cb?.(on), answer: () => resolve(initial), subscribed: () => !!cb }
}
afterEach(() => { delete html().dataset.fullscreen; delete (window as unknown as { workspace?: unknown }).workspace })

describe('376 useFullScreenAttribute', () => {
  it('reads the state at mount (a window restored into full screen)', async () => {
    const c = chrome(true)
    render(<Probe />)
    await act(async () => { c.answer() })
    expect(html().hasAttribute('data-fullscreen')).toBe(true)
  })
  it('follows enter and leave', async () => {
    const c = chrome(false)
    render(<Probe />)
    await act(async () => { c.answer() })
    expect(html().hasAttribute('data-fullscreen')).toBe(false)
    act(() => c.emit(true)); expect(html().hasAttribute('data-fullscreen')).toBe(true)
    act(() => c.emit(false)); expect(html().hasAttribute('data-fullscreen')).toBe(false)
  })
  it('an event that lands while the mount read is in flight wins over the read\'s older answer', async () => {
    const c = chrome(false)
    render(<Probe />)
    act(() => c.emit(true))
    await act(async () => { c.answer() })
    expect(html().hasAttribute('data-fullscreen')).toBe(true)
  })
  it('unmount unsubscribes and clears the attribute', async () => {
    const c = chrome(true)
    const r = render(<Probe />)
    await act(async () => { c.answer() })
    r.unmount()
    expect(c.subscribed()).toBe(false)
    expect(html().hasAttribute('data-fullscreen')).toBe(false)
  })
  it('without a preload (tests, harnesses) nothing is set and nothing throws', () => {
    render(<Probe />)
    expect(html().hasAttribute('data-fullscreen')).toBe(false)
  })
})
