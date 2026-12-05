/** 233 → 283: the dock's Esc routing table (pure). See dock-esc.283.test.tsx for the keyboard path against a real xterm. */
import { describe, expect, it } from 'vitest'
import { dockEscHint, dockEscRoute, isAlwaysBackChord } from './dock-esc'

const root = document.createElement('div'); root.setAttribute('data-home-dock', 'true')
const xterm = document.createElement('div'); xterm.className = 'xterm'; const helper = document.createElement('textarea'); xterm.appendChild(helper)
const button = document.createElement('button'); const field = document.createElement('input'); root.append(xterm, button, field)
document.body.appendChild(root)
const ev = (target: Element, mods: Partial<KeyboardEvent> = {}) => ({ key: 'Escape', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, target, ...mods })

describe('dockEscRoute', () => {
  it('Mac: ⌘Esc always returns (terminal, button, field); Ctrl+Esc is not ours', () => {
    for (const t of [helper, button, field]) expect(dockEscRoute(ev(t, { metaKey: true }), true)).toBe('map')
    expect(dockEscRoute(ev(helper, { ctrlKey: true }), true)).toBeNull()
  })
  it('Windows/Linux: Ctrl+Esc always returns; ⌘/Win+Esc is not ours', () => {
    expect(dockEscRoute(ev(helper, { ctrlKey: true }), false)).toBe('map')
    expect(dockEscRoute(ev(helper, { metaKey: true }), false)).toBeNull()
  })
  it('283: plain Esc in the terminal is always the agent\'s; nowhere in the dock does plain Esc return to the map', () => {
    expect(dockEscRoute(ev(helper), true)).toBe('agent')
    expect(dockEscRoute(ev(button), true)).toBeNull()
    expect(dockEscRoute(ev(field), true)).toBeNull()
    expect(dockEscRoute(ev(document.body), true)).toBeNull()
    expect(dockEscRoute({ ...ev(helper), key: 'Enter' }, true)).toBeNull()
    expect(dockEscRoute(ev(helper, { altKey: true }), true)).toBeNull()
  })
  it('⇧⌘Esc / ⌥⌘Esc are not the chord', () => {
    expect(isAlwaysBackChord(ev(helper, { metaKey: true, shiftKey: true }), true)).toBe(false)
    expect(isAlwaysBackChord(ev(helper, { metaKey: true, altKey: true }), true)).toBe(false)
  })
  it('the hint names the platform\'s chord', () => {
    expect(dockEscHint(true)).toBe('Esc goes to the agent · ⌘Esc: back to map')
    expect(dockEscHint(false)).toBe('Esc goes to the agent · Ctrl+Esc: back to map')
  })
})
