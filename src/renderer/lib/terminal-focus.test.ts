import { afterEach, describe, expect, it } from 'vitest'
import { canRestoreTerminalFocus } from './terminal-focus'

let fixture: HTMLDivElement
function setup() {
  fixture = document.createElement('div')
  fixture.innerHTML = '<div id="terminal"><div class="xterm"><textarea></textarea></div></div><input id="editor"><button id="button">Navigate</button>'
  document.body.append(fixture)
  return fixture.querySelector<HTMLElement>('#terminal')!
}
afterEach(() => fixture?.remove())

describe('event-driven terminal focus ownership', () => {
  it.each(['display:none', 'visibility:hidden'])('ignores a %s menu and repairs body focus', (style) => {
    const terminal = setup()
    fixture.insertAdjacentHTML('beforeend', `<div style="${style}"><div role="menu"><button>Hidden</button></div></div>`)
    expect(canRestoreTerminalFocus(terminal, 'return')).toBe(true)
  })
  it.each(['dialog', 'listbox', 'menu'])('preserves visible %s on reveal and return', role => {
    const terminal = setup()
    fixture.insertAdjacentHTML('beforeend', `<div role="${role}"><button>Cancel</button></div>`)
    expect(canRestoreTerminalFocus(terminal, 'reveal')).toBe(false)
    expect(canRestoreTerminalFocus(terminal, 'return')).toBe(false)
  })
  it('recovers from an editor hidden after it took focus, without modifying its draft', () => {
    const terminal = setup()
    const editor = fixture.querySelector<HTMLInputElement>('#editor')!
    editor.value = 'unsubmitted draft'
    editor.focus()
    editor.style.visibility = 'hidden'
    expect(canRestoreTerminalFocus(terminal, 'return')).toBe(true)
    expect(editor.value).toBe('unsubmitted draft')
  })
  it('preserves a visible editor, navigation button and another visible terminal on window return', () => {
    const terminal = setup()
    for (const selector of ['#editor', '#button']) {
      fixture.querySelector<HTMLElement>(selector)!.focus()
      expect(canRestoreTerminalFocus(terminal, 'return')).toBe(false)
    }
    fixture.insertAdjacentHTML('beforeend', '<div class="xterm"><textarea id="other"></textarea></div>')
    fixture.querySelector<HTMLElement>('#other')!.focus()
    expect(canRestoreTerminalFocus(terminal, 'return')).toBe(false)
  })
  it('allows explicit navigation away from a button but not from an editor', () => {
    const terminal = setup()
    fixture.querySelector<HTMLElement>('#button')!.focus()
    expect(canRestoreTerminalFocus(terminal, 'reveal')).toBe(true)
    fixture.querySelector<HTMLElement>('#editor')!.focus()
    expect(canRestoreTerminalFocus(terminal, 'reveal')).toBe(false)
  })
  it.each(['hidden', 'inert', 'aria-hidden'])('never repairs into a %s terminal or detached container', attr => {
    const terminal = setup()
    terminal.setAttribute(attr, 'true')
    expect(canRestoreTerminalFocus(terminal, 'return')).toBe(false)
    terminal.removeAttribute(attr)
    terminal.remove()
    expect(canRestoreTerminalFocus(terminal, 'return')).toBe(false)
  })
})
