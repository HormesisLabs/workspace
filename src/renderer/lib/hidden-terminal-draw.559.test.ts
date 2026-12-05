/** 559: a hidden pane on the DOM renderer holds no drawn rows. A 120×40 terminal drawing TUI-like lines is ~490 elements
 *  (40 row divs, ~11 spans each) of a screen nobody sees; once its owner hides it, the row elements are emptied (~58
 *  elements stay) and the reveal redraws every row before its first paint (418's synchronous path). The REAL xterm in
 *  happy-dom, as in hidden-terminal-draw.418.test.ts. */
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { drawHiddenTerminalNow, pauseHiddenSelectionDraw, revealHiddenTerminal, setTerminalOwnerVisible } from './hidden-terminal-draw'

type IoCb = (entries: Array<{ isIntersecting: boolean; intersectionRatio: number }>) => void
const observers: IoCb[] = []
const terminals: Terminal[] = []

beforeEach(() => {
  observers.length = 0
  vi.stubGlobal('IntersectionObserver', class { constructor(cb: IoCb) { observers.push(cb) } observe() {} unobserve() {} disconnect() {} takeRecords() { return [] } })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0) as unknown as number)
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  if (!window.matchMedia) vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }))
  HTMLCanvasElement.prototype.getContext = (() => ({ measureText: () => ({ width: 8 }), font: '' })) as never
})
afterEach(() => { terminals.splice(0).forEach(t => t.dispose()); document.body.replaceChildren(); vi.unstubAllGlobals() })

function open(hiddenByOwner: () => boolean) {
  const host = document.createElement('div'); document.body.appendChild(host)
  const term = new Terminal({ cols: 120, rows: 40, scrollback: 1000, allowProposedApi: true })
  terminals.push(term)
  const before = observers.length
  term.open(host)
  const io = observers.slice(before)
  expect(pauseHiddenSelectionDraw(term, hiddenByOwner)).toBe(true)
  setTerminalOwnerVisible(term, true)
  io.forEach(cb => cb([{ isIntersecting: true, intersectionRatio: 1 }]))
  return { term, host }
}
const write = (term: Terminal, data: string) => new Promise<void>(resolve => term.write(data, resolve))
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 40))
const tui = (from: number, rows: number) => Array.from({ length: rows }, (_, k) => { const i = from + k
  return `\x1b[3${i % 7}m●\x1b[0m \x1b[1mStep ${i}\x1b[0m \x1b[2m/Users/x/Work/project/src/file-${i}.ts\x1b[0m \x1b[32m+${i * 3}\x1b[0m ${'word '.repeat(6)}\x1b[36mdone\x1b[0m` }).join('\r\n') + '\r\n'
const nodes = (host: HTMLElement) => host.getElementsByTagName('*').length
const rowSpans = (host: HTMLElement) => [...host.querySelectorAll('.xterm-rows > div')].reduce((a, r) => a + r.children.length, 0)
const screen = (host: HTMLElement) => [...host.querySelectorAll('.xterm-rows > div')].map(r => r.textContent ?? '')
const buffer = (term: Terminal) => Array.from({ length: term.buffer.active.length }, (_, i) => term.buffer.active.getLine(i)?.translateToString(true) ?? '')

describe('559 · a hidden DOM-renderer terminal keeps no drawn rows', () => {
  it('hide empties the rows; output while hidden draws nothing; reveal shows exactly the control\'s screen with scrollback, selection, viewport and cursor kept', async () => {
    let hidden = false
    const pane = open(() => hidden), control = open(() => false)
    for (const t of [pane, control]) { await write(t.term, tui(0, 120)); await settle() }
    const drawn = nodes(pane.host)
    expect(drawn, 'a drawing DOM renderer: hundreds of elements').toBeGreaterThan(300)
    // A selection and a scrolled-back viewport, as a person may have left them.
    for (const t of [pane, control]) { t.term.scrollLines(-10); t.term.select(2, 50, 12) }
    const viewport = pane.term.buffer.active.viewportY, selected = pane.term.getSelection()
    expect(selected.length).toBe(12)

    hidden = true
    setTerminalOwnerVisible(pane.term, false)
    expect(rowSpans(pane.host), 'row elements emptied').toBe(0)
    expect(nodes(pane.host)).toBeLessThan(80)
    expect(pane.host.querySelectorAll('.xterm-rows > div').length, 'the 40 row elements themselves stay').toBe(40)

    for (let k = 0; k < 4; k++) for (const t of [pane, control]) { await write(t.term, tui(200 + k * 10, 10)); await settle() }
    expect(rowSpans(pane.host), 'nothing drawn while hidden').toBe(0)
    expect(buffer(pane.term), 'parsing never stopped').toEqual(buffer(control.term))
    expect(pane.term.buffer.active.length).toBeGreaterThan(40)

    hidden = false
    revealHiddenTerminal(pane.term, () => {})
    expect(screen(pane.host), 'the reveal redraws every row synchronously').toEqual(screen(control.host))
    expect(pane.term.buffer.active.viewportY).toBe(control.term.buffer.active.viewportY)
    expect(pane.term.getSelection()).toBe(control.term.getSelection())
    expect(pane.term.buffer.active.cursorY).toBe(control.term.buffer.active.cursorY)
    expect(pane.term.buffer.active.cursorX).toBe(control.term.buffer.active.cursorX)
    expect(viewport, 'the viewport the person left is where the control is too').toBe(control.term.buffer.active.viewportY)
    expect(nodes(pane.host)).toBeGreaterThan(300)
    expect(drawHiddenTerminalNow(pane.term), 'nothing owed after the reveal').toBe(false)
    // And it keeps drawing live afterwards.
    for (const t of [pane, control]) { await write(t.term, tui(900, 3)); await settle() }
    expect(screen(pane.host)).toEqual(screen(control.host))
  })

  it('a terminal its owner shows (a visible split, focused or not) keeps its rows drawn', async () => {
    const pane = open(() => false)
    await write(pane.term, tui(0, 60)); await settle()
    const drawn = nodes(pane.host)
    setTerminalOwnerVisible(pane.term, true)
    await write(pane.term, tui(60, 5)); await settle()
    expect(nodes(pane.host)).toBeGreaterThanOrEqual(drawn - 60)
    expect(rowSpans(pane.host)).toBeGreaterThan(100)
  })
})
