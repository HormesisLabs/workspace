import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent } from '@testing-library/react'
import { installStatusBarResize } from './statusbar-resize'

const key = 'workspace.statusbar.reservations.v1'
afterEach(() => { localStorage.clear(); document.body.innerHTML = ''; vi.restoreAllMocks() })
function setup() {
  document.body.innerHTML = '<footer><span class="statusbar-accounts" data-segment-min="94" data-segment-max="500"></span></footer>'
  const footer = document.querySelector('footer')!, segment = footer.firstElementChild as HTMLElement
  vi.spyOn(segment, 'getBoundingClientRect').mockImplementation(() => ({ width: Number(footer.dataset.reserveAccounts) || 200 } as DOMRect))
  const fit = vi.fn(() => 0), dispose = installStatusBarResize(footer, fit)
  const handle = segment.querySelector<HTMLElement>('[role="separator"]')!
  return { footer, handle, fit, dispose }
}
describe('status resize interaction persistence', () => {
  it('keyboard resize clamps, reset restores automatic, and undo/redo restores saved reservations', () => {
    const { footer, handle, dispose } = setup()
    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    expect(footer.dataset.reserveAccounts).toBe('216')
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ accounts: 216 })
    fireEvent.keyDown(handle, { key: 'z', ctrlKey: true })
    expect(footer.dataset.reserveAccounts).toBeUndefined()
    fireEvent.keyDown(handle, { key: 'z', ctrlKey: true, shiftKey: true })
    expect(footer.dataset.reserveAccounts).toBe('216')
    for (let i = 0; i < 50; i++) fireEvent.keyDown(handle, { key: 'ArrowLeft' })
    expect(footer.dataset.reserveAccounts).toBe('94')
    fireEvent.doubleClick(handle)
    expect(footer.dataset.reserveAccounts).toBeUndefined()
    dispose(); expect(footer.querySelector('[role="separator"]')).toBeNull()
  })
  it('loads only valid saved widths and survives malformed storage', () => {
    localStorage.setItem(key, JSON.stringify({ accounts: 320, notice: -5, health: '400', bogus: 300 }))
    const a = setup()
    expect(a.footer.dataset.reserveAccounts).toBe('320')
    expect(a.footer.dataset.reserveNotice).toBeUndefined()
    expect(a.footer.dataset.reserveHealth).toBeUndefined()
    a.dispose()
    localStorage.setItem(key, 'broken')
    const b = setup(); expect(b.footer.dataset.reserveAccounts).toBeUndefined(); b.dispose()
  })
})
