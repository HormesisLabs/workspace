import { describe, it, expect } from 'vitest'
import { formatShortcut } from './shortcuts'

describe('formatShortcut', () => {
  it('returns the Mac string unchanged on macOS', () => {
    expect(formatShortcut('⌘⇧↑', true)).toBe('⌘⇧↑')
    expect(formatShortcut('⌘W', true)).toBe('⌘W')
    expect(formatShortcut('⌘1–⌘9', true)).toBe('⌘1–⌘9')
  })

  it('translates modifiers to words on Windows/Linux', () => {
    expect(formatShortcut('⌘W', false)).toBe('Ctrl+W')
    expect(formatShortcut('⌘⇧D', false)).toBe('Ctrl+Shift+D')
    expect(formatShortcut('⌘⌥D', false)).toBe('Ctrl+Alt+D')
    expect(formatShortcut('⌃C', false)).toBe('Ctrl+C')
  })

  it('translates the renderer-crash history shortcut (regression: the main-process toast used to hardcode ⌘⇧↑)', () => {
    expect(formatShortcut('⌘⇧↑', false)).toBe('Ctrl+Shift+↑')
  })

  it('expands range patterns', () => {
    expect(formatShortcut('⌘1–⌘9', false)).toBe('Ctrl+1–Ctrl+9')
  })

  it('replaces non-modifier symbols and bare modifiers', () => {
    expect(formatShortcut('↵', false)).toBe('Enter')
    expect(formatShortcut('⌘↵', false)).toBe('Ctrl+Enter')
    expect(formatShortcut('⇧↵', false)).toBe('Shift+Enter')
  })
})
