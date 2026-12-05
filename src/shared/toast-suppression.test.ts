import { describe, it, expect } from 'vitest'
import { isToastForVisibleTab } from './toast-suppression'

describe('isToastForVisibleTab', () => {
  it('suppresses a tab-sourced toast when focused on that exact tab', () => {
    expect(isToastForVisibleTab('tab-1', true, 'tab-1')).toBe(true)
  })

  it('does NOT suppress when the window is blurred (user is in another app)', () => {
    expect(isToastForVisibleTab('tab-1', false, 'tab-1')).toBe(false)
  })

  it('does NOT suppress when looking at a different tab', () => {
    expect(isToastForVisibleTab('tab-1', true, 'tab-2')).toBe(false)
  })

  it('never suppresses a toast with no source tab (global/local toasts)', () => {
    expect(isToastForVisibleTab(undefined, true, 'tab-1')).toBe(false)
    expect(isToastForVisibleTab(null, true, null)).toBe(false)
  })

  it('does NOT suppress when no tab is currently visible', () => {
    expect(isToastForVisibleTab('tab-1', true, null)).toBe(false)
    expect(isToastForVisibleTab('tab-1', true, undefined)).toBe(false)
  })
})
