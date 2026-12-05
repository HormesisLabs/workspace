/** 418: a hidden terminal must not draw, and the reveal must show exactly the screen an always-visible terminal shows.
 *  The REAL xterm (browser build, its DOM renderer: the one a hidden pane runs once its WebGL renderer is detached) in
 *  happy-dom. The test supplies its own IntersectionObserver and drives xterm's own pause through it. */
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { drawHiddenTerminalNow, pauseHiddenSelectionDraw, setTerminalOwnerVisible, revealHiddenTerminal } from './hidden-terminal-draw'

type IoCb = (entries: Array<{ isIntersecting: boolean; intersectionRatio: number }>) => void
const observers: IoCb[] = []
const terminals: Terminal[] = []

beforeEach(() => {
  observers.length = 0
  vi.stubGlobal('IntersectionObserver', class { constructor(cb: IoCb) { observers.push(cb) } observe() {} unobserve() {} disconnect() {} takeRecords() { return [] } })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0) as unknown as number)
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  if (!window.matchMedia) vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }))
  // The test DOM's canvas has no 2d context; xterm's DOM renderer only needs a text measure.
  HTMLCanvasElement.prototype.getContext = (() => ({ measureText: () => ({ width: 8 }), font: '' })) as never
})
afterEach(() => { terminals.splice(0).forEach(t => t.dispose()); document.body.replaceChildren(); vi.unstubAllGlobals() })

function open() {
  const host = document.createElement('div'); document.body.appendChild(host)
  const term = new Terminal({ cols: 60, rows: 8, scrollback: 200, allowProposedApi: true })
  terminals.push(term)
  const before = observers.length
  term.open(host)
  const io = observers.slice(before)
  const rs = (term as unknown as { _core: { _renderService: { _renderer: { value: { renderRows: (a: number, b: number) => void } }; _isPaused: boolean } } })._core._renderService
  const drawn = vi.spyOn(rs._renderer.value, 'renderRows')
  const show = (visible: boolean) => io.forEach(cb => cb([{ isIntersecting: visible, intersectionRatio: visible ? 1 : 0 }]))
  return { term, host, rs, drawn, show }
}
const write = (term: Terminal, data: string) => new Promise<void>(resolve => term.write(data, resolve))
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 30))
/** Output that scrolls: each line pushes one off the bottom (what a working agent does all the time). */
const scrolling = (from: number, count: number) => Array.from({ length: count }, (_, i) => `\x1b[3${(from + i) % 7}mline ${from + i}\x1b[0m ${'x'.repeat(20)}`).join('\r\n') + '\r\n'
const screen = (host: HTMLElement) => [...host.querySelectorAll('.xterm-rows > div')].map(r => r.textContent ?? '')
const buffer = (term: Terminal) => Array.from({ length: term.buffer.active.length }, (_, i) => term.buffer.active.getLine(i)?.translateToString(true) ?? '')

describe('418 · a hidden terminal does not draw (real xterm, DOM renderer)', () => {
  it('464: chooses the visible renderer before any reveal draw, preserving scrollback and selection', async () => {
    const hidden = open()
    let ownerHides = false
    pauseHiddenSelectionDraw(hidden.term, () => ownerHides)
    hidden.show(true)
    await write(hidden.term, scrolling(0, 60)); await settle()
    hidden.term.scrollLines(-12)
    hidden.term.select(0, 40, 6)
    await settle()
    const viewport = hidden.term.buffer.active.viewportY
    const selected = hidden.term.getSelection()
    ownerHides = true
    setTerminalOwnerVisible(hidden.term, false)
    await write(hidden.term, scrolling(60, 5)); await settle()
    const content = buffer(hidden.term)
    hidden.drawn.mockClear()
    let prepared = false
    const preparedAtDraw: boolean[] = []
    hidden.drawn.mockImplementation(() => { preparedAtDraw.push(prepared) })
    ownerHides = false
    revealHiddenTerminal(hidden.term, () => { prepared = true })
    expect(hidden.drawn).toHaveBeenCalled()
    expect(preparedAtDraw.every(Boolean), 'no throwaway draw on the old renderer').toBe(true)
    expect(buffer(hidden.term)).toEqual(content)
    expect(hidden.term.buffer.active.viewportY).toBe(viewport)
    expect(hidden.term.getSelection()).toBe(selected)
  })
  it('finds the render service of this xterm: the guard installs (an xterm upgrade that moves it fails HERE)', () => {
    const { term, rs } = open()
    expect(pauseHiddenSelectionDraw(term)).toBe(true)
    expect(pauseHiddenSelectionDraw(term), 'idempotent').toBe(true)
    expect(typeof rs._isPaused).toBe('boolean')
    expect(pauseHiddenSelectionDraw({}), 'an unknown object is left alone').toBe(false)
    expect(pauseHiddenSelectionDraw(null)).toBe(false)
  })

  it('every terminal pane installs it right after it opens its terminal (source guard)', async () => {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const src = readFileSync(join(process.cwd(), 'src/renderer/components/terminal/TerminalPane.tsx'), 'utf8')
    const opens = [...src.matchAll(/\bterm\.open\(/g)]
    expect(opens, 'one place opens the terminal').toHaveLength(1)
    const after = src.slice(opens[0].index!, opens[0].index! + 900)
    // Held back only while the pane itself is hidden (its `visible` flag), so every reveal goes through the effect below.
    expect(after).toMatch(/pauseHiddenSelectionDraw\(term, \(\) => !visibleRef\.current\)/)
    // The reveal draws the owed rows in a LAYOUT effect keyed on `visible` (before the first frame is painted).
    expect(src).toMatch(/useLayoutEffect\(\(\) => \{\s*visibleRef\.current = visible\s*if \(!termRef\.current\) return\s*if \(visible\) revealHiddenTerminal\(termRef\.current, \(\) => paneApiRef\.current\?\.attachWebgl\(\)\)\s*else setTerminalOwnerVisible\(termRef\.current, false\)\s*\}, \[visible\]\)/)
    // The hidden pane keeps PARSING (the buffer, search and scrollback stay current): the hidden write path is still there.
    expect(src).toMatch(/hiddenBuf\.push\(data\)/)
    expect(src).toMatch(/const HIDDEN_FLUSH_MS = 150\b/)
  })

  it('the unguarded xterm DOES draw every row of a hidden terminal on each scroll (the cost this lane measured)', async () => {
    const { term, drawn, show } = open()
    await write(term, scrolling(0, 12)); await settle()
    show(false)
    drawn.mockClear()
    for (let k = 0; k < 5; k++) { await write(term, scrolling(100 + k * 10, 10)); await settle() }
    expect(drawn.mock.calls.length, 'full-screen row draws while hidden, unguarded').toBeGreaterThanOrEqual(5)
    expect(drawn.mock.calls.every(([a, b]) => a === 0 && b === term.rows - 1)).toBe(true)
  })

  it('guarded: nothing is drawn while hidden, however much output scrolls', async () => {
    const { term, drawn, show } = open()
    expect(pauseHiddenSelectionDraw(term)).toBe(true)
    await write(term, scrolling(0, 12)); await settle()
    show(false)
    drawn.mockClear()
    for (let k = 0; k < 5; k++) { await write(term, scrolling(100 + k * 10, 10)); await settle() }
    expect(drawn.mock.calls, 'row draws while hidden').toEqual([])
  })

  it('guarded: a visible terminal draws as before (the guard only acts while xterm itself is paused)', async () => {
    const guarded = open(), plain = open()
    expect(pauseHiddenSelectionDraw(guarded.term)).toBe(true)
    for (const t of [guarded, plain]) { t.show(true); await write(t.term, scrolling(0, 30)); await settle() }
    expect(guarded.drawn.mock.calls.length).toBeGreaterThan(0)
    expect(guarded.drawn.mock.calls).toEqual(plain.drawn.mock.calls)
    expect(screen(guarded.host)).toEqual(screen(plain.host))
  })

  it('reveal shows exactly the screen of a terminal that was never hidden; buffer and scrollback are the same', async () => {
    const hidden = open(), control = open()
    expect(pauseHiddenSelectionDraw(hidden.term)).toBe(true)
    for (const t of [hidden, control]) { t.show(true); await write(t.term, scrolling(0, 12)); await settle() }
    hidden.show(false)
    for (let k = 0; k < 6; k++) for (const t of [hidden, control]) { await write(t.term, scrolling(100 + k * 10, 10) + `\x1b[2A\x1b[2Kpatched ${k}\x1b[2B`); await settle() }
    // Parsing never stopped: the hidden terminal's buffer (screen + scrollback) is the control's, before any reveal.
    expect(buffer(hidden.term)).toEqual(buffer(control.term))
    expect(hidden.term.buffer.active.length).toBeGreaterThan(hidden.term.rows)
    expect(screen(hidden.host), 'the hidden screen is stale until revealed').not.toEqual(screen(control.host))
    hidden.drawn.mockClear()
    hidden.show(true); await settle()
    expect(hidden.drawn.mock.calls.some(([a, b]) => a === 0 && b === hidden.term.rows - 1), 'one full refresh on reveal').toBe(true)
    expect(screen(hidden.host)).toEqual(screen(control.host))
    expect(screen(hidden.host).join('\n')).toContain('patched 5')
    // And it keeps drawing live afterwards.
    for (const t of [hidden, control]) { await write(t.term, scrolling(900, 3)); await settle() }
    expect(screen(hidden.host)).toEqual(screen(control.host))
  })

  // the agent's review (REJECT 1): the rows must be current at the FIRST frame of the reveal, not after a settle. "First
  // frame" here is stricter than hers: read synchronously after the call the pane makes on reveal, before any animation
  // frame, timer or observer callback has run (xterm still believes it is paused).
  const cases: Array<[string, (n: number) => string, string]> = [
    ['scrolling while hidden', n => scrolling(300 + n * 10, 10) + (n === 3 ? 'scroll needle' : ''), 'scroll needle'],
    ['entering the alternate screen while hidden', n => (n === 3 ? '\x1b[?1049h\x1b[HALT screen\r\nsecond alt row' : scrolling(300 + n * 10, 4)), 'ALT screen'],
    ['leaving the alternate screen while hidden', n => (n === 0 ? '\x1b[?1049h\x1b[HALT screen' : n === 3 ? '\x1b[?1049l\r\nback on main' : `\r\nalt ${n}`), 'back on main'],
    ['a large burst while hidden', n => (n === 3 ? scrolling(1000, 15000) + 'burst end' : scrolling(300 + n * 10, 2)), 'burst end'],
  ]
  for (const [name, chunk, needle] of cases) {
    it(`first frame of the reveal is current: ${name}`, async () => {
      const hidden = open(), control = open()
      expect(pauseHiddenSelectionDraw(hidden.term)).toBe(true)
      for (const t of [hidden, control]) { t.show(true); await write(t.term, scrolling(0, 12) + 'seed'); await settle() }
      hidden.show(false)
      hidden.drawn.mockClear()
      for (let n = 0; n < 4; n++) for (const t of [hidden, control]) { await write(t.term, chunk(n)); await settle() }
      expect(hidden.drawn.mock.calls, 'nothing drawn while hidden').toEqual([])
      expect(buffer(hidden.term)).toEqual(buffer(control.term))
      // The reveal, as TerminalPane does it: one synchronous call. No await before the read.
      expect(drawHiddenTerminalNow(hidden.term)).toBe(true)
      const first = screen(hidden.host)
      expect(first).toEqual(screen(control.host))
      expect(first.join('\n')).toContain(needle)
      // Then xterm's own un-pause arrives; the screen stays the control's, and a second reveal call owes nothing.
      hidden.show(true); await settle()
      expect(screen(hidden.host)).toEqual(screen(control.host))
      expect(drawHiddenTerminalNow(hidden.term), 'nothing owed once shown').toBe(false)
    })
  }

  it('a reveal that only xterm sees (an ancestor shown again) draws inside the observer callback, not a frame later', async () => {
    const hidden = open(), control = open()
    expect(pauseHiddenSelectionDraw(hidden.term)).toBe(true)
    for (const t of [hidden, control]) { t.show(true); await write(t.term, scrolling(0, 12)); await settle() }
    hidden.show(false)
    for (const t of [hidden, control]) { await write(t.term, scrolling(500, 30) + 'observer needle'); await settle() }
    hidden.show(true)
    // Synchronously after the observer callback: no animation frame has run.
    expect(screen(hidden.host)).toEqual(screen(control.host))
    expect(screen(hidden.host).join('\n')).toContain('observer needle')
  })

  // the agent's r2 finding: a resize right before the reveal left the old number of rows on the first frame.
  const sizes: Array<[number, number]> = [[30, 20], [43, 5], [100, 24]]
  for (const [cols, rows] of sizes) {
    it(`resize to ${cols} x ${rows} while hidden, then reveal at once: the first frame has the control's rows`, async () => {
      const hidden = open(), control = open()
      let ownerHides = false
      expect(pauseHiddenSelectionDraw(hidden.term, () => ownerHides)).toBe(true)
      for (const t of [hidden, control]) { t.show(true); await write(t.term, scrolling(0, 45)); await settle() }
      ownerHides = true; hidden.show(false)
      control.term.resize(cols, rows); await settle()
      // No await between the hidden terminal's resize and its reveal: xterm's parked resize has not run.
      hidden.term.resize(cols, rows)
      ownerHides = false
      expect(drawHiddenTerminalNow(hidden.term)).toBe(true)
      const first = screen(hidden.host)
      expect(first.length, 'row elements').toBe(rows)
      expect(first).toEqual(screen(control.host))
      hidden.show(true); await settle()
      expect(screen(hidden.host)).toEqual(screen(control.host))
    })

    it(`reveal, then the pane's refit to ${cols} x ${rows} while xterm is still paused: drawn in the same task`, async () => {
      const hidden = open(), control = open()
      let ownerHides = false
      expect(pauseHiddenSelectionDraw(hidden.term, () => ownerHides)).toBe(true)
      for (const t of [hidden, control]) { t.show(true); await write(t.term, scrolling(0, 45)); await settle() }
      ownerHides = true; hidden.show(false)
      for (const t of [hidden, control]) { await write(t.term, scrolling(200, 10) + 'refit needle'); await settle() }
      control.term.resize(cols, rows); await settle()
      ownerHides = false
      drawHiddenTerminalNow(hidden.term)
      hidden.term.resize(cols, rows)
      const first = screen(hidden.host)
      expect(first.length, 'row elements').toBe(rows)
      expect(first).toEqual(screen(control.host))
    })
  }

  it('a resize while hidden by its owner adds no drawing of ours (xterm itself draws once per resize, as before the cut)', async () => {
    const hidden = open(), plain = open()
    expect(pauseHiddenSelectionDraw(hidden.term)).toBe(true)
    for (const t of [hidden, plain]) { t.show(true); await write(t.term, scrolling(0, 20)); await settle(); t.show(false); t.drawn.mockClear() }
    for (const t of [hidden, plain]) { t.term.resize(40, 6); await settle() }
    expect(hidden.drawn.mock.calls.length, 'draws caused by the resize itself').toBeLessThanOrEqual(plain.drawn.mock.calls.length)
    expect(hidden.drawn.mock.calls.length).toBeLessThanOrEqual(1)
    hidden.drawn.mockClear()
    await write(hidden.term, scrolling(50, 10)); await settle()
    expect(hidden.drawn.mock.calls, 'output after the resize, still hidden').toEqual([])
  })

  it('off screen for xterm but NOT hidden by its owner: draws as the unguarded xterm does (no reveal call will come)', async () => {
    const guarded = open(), plain = open()
    let ownerHides = false
    expect(pauseHiddenSelectionDraw(guarded.term, () => ownerHides)).toBe(true)
    for (const t of [guarded, plain]) { t.show(true); await write(t.term, scrolling(0, 12)); await settle(); t.show(false); t.drawn.mockClear() }
    for (let k = 0; k < 3; k++) for (const t of [guarded, plain]) { await write(t.term, scrolling(100 + k * 10, 10)); await settle() }
    expect(guarded.drawn.mock.calls.length).toBeGreaterThan(0)
    expect(guarded.drawn.mock.calls).toEqual(plain.drawn.mock.calls)
    expect(screen(guarded.host)).toEqual(screen(plain.host))
    ownerHides = true
    guarded.drawn.mockClear()
    await write(guarded.term, scrolling(200, 10)); await settle()
    expect(guarded.drawn.mock.calls, 'held back once the owner hides it').toEqual([])
  })

  it('a terminal that was never hidden owes nothing: the reveal call does not draw', async () => {
    const { term, drawn, show } = open()
    expect(drawHiddenTerminalNow(term), 'not guarded yet').toBe(false)
    expect(pauseHiddenSelectionDraw(term)).toBe(true)
    show(true); await write(term, scrolling(0, 12)); await settle()
    drawn.mockClear()
    expect(drawHiddenTerminalNow(term)).toBe(false)
    expect(drawn.mock.calls).toEqual([])
  })

  it('a selection made before hiding is still selected and drawn after the reveal', async () => {
    const hidden = open(), control = open()
    expect(pauseHiddenSelectionDraw(hidden.term)).toBe(true)
    for (const t of [hidden, control]) { t.show(true); await write(t.term, scrolling(0, 6)); await settle(); t.term.select(0, 2, 12); await settle() }
    hidden.show(false)
    for (const t of [hidden, control]) { await write(t.term, scrolling(50, 4)); await settle() }
    hidden.show(true); await settle()
    expect(hidden.term.getSelection()).toBe(control.term.getSelection())
    expect(hidden.term.getSelection().length).toBeGreaterThan(0)
    expect(hidden.host.querySelector('.xterm-selection')?.innerHTML).toBe(control.host.querySelector('.xterm-selection')?.innerHTML)
  })
})

// 456: stacked panes retain their bounds, so IntersectionObserver still reports true under visibility:hidden.
it('456: stacked visibility:hidden pauses output/queued draws and reveals the current rows synchronously', async () => {
  const hidden = open(), control = open()
  let ownerHides = false
  pauseHiddenSelectionDraw(hidden.term, () => ownerHides)
  for (const t of [hidden, control]) { t.show(true); await write(t.term, scrolling(0, 12)); await settle() }
  // Also park a redraw scheduled before the React hide commit.
  hidden.term.refresh(0, hidden.term.rows - 1)
  ownerHides = true; hidden.host.style.visibility = 'hidden'
  setTerminalOwnerVisible(hidden.term, false)
  expect(hidden.rs._isPaused).toBe(true)
  hidden.show(true) // browser still sees an intersecting rectangle
  expect(hidden.rs._isPaused).toBe(true)
  hidden.drawn.mockClear()
  for (const t of [hidden, control]) { await write(t.term, scrolling(100, 30)); await settle(); t.term.resize(45, 10); await settle() }
  expect(hidden.drawn.mock.calls).toEqual([])
  expect(buffer(hidden.term)).toEqual(buffer(control.term))
  ownerHides = false; hidden.host.style.visibility = 'visible'
  setTerminalOwnerVisible(hidden.term, true)
  drawHiddenTerminalNow(hidden.term)
  expect(hidden.rs._isPaused).toBe(false)
  expect(screen(hidden.host)).toEqual(screen(control.host)) // no await/frame between reveal and assertion
  hidden.drawn.mockClear()
  await write(hidden.term, scrolling(200, 10)); await settle()
  expect(hidden.drawn.mock.calls.length).toBeGreaterThan(0)
  ownerHides = true; setTerminalOwnerVisible(hidden.term, false); hidden.drawn.mockClear()
  await write(hidden.term, scrolling(300, 10)); await settle()
  expect(hidden.drawn.mock.calls).toEqual([])
})
