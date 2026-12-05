import { afterEach, describe, expect, it } from 'vitest'
import { Terminal } from '@xterm/headless'
import { isAtBottom, preserveViewport } from './terminal-viewport'

// Real xterm parser/buffer/reflow, no provider process or application window.
const terminals: Terminal[] = []
function terminal(scrollback = 100) {
  const term = new Terminal({ cols: 80, rows: 10, scrollback, allowProposedApi: true })
  terminals.push(term)
  return term
}
const write = (term: Terminal, data: string) => new Promise<void>(resolve => term.write(data, resolve))
const lines = (count: number, start = 0) => Array.from({ length: count }, (_, i) => `${start + i}: ${'x'.repeat(60)}`).join('\r\n')
const top = (term: Terminal) => term.buffer.active.getLine(term.buffer.active.viewportY)?.translateToString(true)
afterEach(() => terminals.splice(0).forEach(term => term.dispose()))

describe('real xterm viewport policy', () => {
  it('reproduces native reflow leaving a history reader at an older line', async () => {
    const term = terminal()
    await write(term, lines(35))
    term.scrollToLine(15)
    expect(top(term)).toMatch(/^15: /)
    term.resize(40, 10)
    expect(term.buffer.active.viewportY).toBe(15)
    expect(top(term)).not.toMatch(/^15: /)
  })

  it('anchors history through dock narrowing, widening and height changes', async () => {
    const term = terminal()
    await write(term, lines(35))
    term.scrollToLine(15)
    for (const [cols, rows] of [[40, 10], [80, 15], [32, 8], [80, 10]]) {
      preserveViewport(term, () => term.resize(cols, rows))
      expect(top(term)).toMatch(/^15: /)
      expect(isAtBottom(term)).toBe(false)
      expect(term.markers).toHaveLength(0)
    }
  })

  it('keeps a merged wrapped row at its logical line instead of jumping to oldest history', async () => {
    const term = terminal()
    await write(term, lines(35))
    preserveViewport(term, () => term.resize(40, 10))
    term.scrollToLine(31) // continuation of logical line 15
    expect(term.buffer.active.getLine(31)?.isWrapped).toBe(true)
    preserveViewport(term, () => term.resize(80, 10))
    expect(top(term)).toMatch(/^15: /)
    expect(term.markers).toHaveLength(0)
  })

  it('follows bursts at bottom, preserves history, and follows again after user returns', async () => {
    const term = terminal()
    await write(term, lines(35))
    await write(term, '\r\n' + lines(20, 35))
    expect(isAtBottom(term)).toBe(true)
    term.scrollToLine(15)
    const text = top(term)
    await write(term, '\r\n' + lines(20, 55))
    expect(top(term)).toBe(text)
    term.scrollToBottom()
    await write(term, '\r\n' + lines(20, 75))
    expect(isAtBottom(term)).toBe(true)
  })

  it('keeps exact bottom through repeated fits and subsequent output', async () => {
    const term = terminal()
    await write(term, lines(35))
    for (const [cols, rows] of [[40, 20], [80, 10], [30, 12]]) {
      preserveViewport(term, () => term.resize(cols, rows))
      expect(isAtBottom(term)).toBe(true)
      await write(term, '\r\nnext')
      expect(isAtBottom(term)).toBe(true)
    }
  })

  it('does not treat one row above bottom as following', async () => {
    const term = terminal()
    await write(term, lines(35))
    term.scrollLines(-1)
    expect(isAtBottom(term)).toBe(false)
    const text = top(term)
    preserveViewport(term, () => term.resize(40, 10))
    expect(top(term)).toBe(text?.slice(0, 40))
    expect(isAtBottom(term)).toBe(false)
  })

  it('accounts for bounded eviction during output and clamps an evicted resize anchor', async () => {
    const term = terminal(40)
    await write(term, lines(45))
    term.scrollToLine(15)
    const text = top(term)
    await write(term, '\r\n' + lines(10, 45))
    expect(top(term)).toBe(text)
    expect(term.buffer.active.viewportY).toBe(10)
    term.scrollToTop()
    preserveViewport(term, () => term.resize(20, 10))
    expect(term.buffer.active.viewportY).toBe(0)
    expect(term.buffer.active.length).toBeLessThanOrEqual(50)
    expect(term.markers).toHaveLength(0)
  })

  it('keeps history through replay chunks followed by a buffered hidden-output flush', async () => {
    const term = terminal()
    await write(term, lines(35))
    term.scrollToLine(15) // user starts reading before replay finishes
    await write(term, '\r\n' + lines(10, 35))
    await write(term, '\r\n' + lines(10, 45))
    preserveViewport(term, () => term.resize(40, 10)) // hidden → visible, new geometry
    expect(top(term)).toMatch(/^15: /)
    expect(isAtBottom(term)).toBe(false)
  })

  it('leaves provider cursor redraw and alternate-screen ownership to xterm', async () => {
    const term = terminal()
    await write(term, lines(35))
    term.scrollToLine(15)
    await write(term, '\x1b[H\x1b[2Kprovider redraw')
    expect(top(term)).toMatch(/^15: /)
    const historyY = term.buffer.active.viewportY
    await write(term, '\x1b[?1049h\x1b[H\x1b[2Jalternate UI')
    expect(term.buffer.active.type).toBe('alternate')
    preserveViewport(term, () => term.resize(40, 10))
    expect(term.buffer.active.baseY).toBe(0)
    expect(term.buffer.active.viewportY).toBe(0)
    expect(term.markers).toHaveLength(0)
    await write(term, '\x1b[?1049l')
    expect(term.buffer.active.type).toBe('normal')
    // xterm owns normal-buffer reflow while alternate is active; no promise
    // of pixel-identical history across a provider's full screen replacement.
    expect(historyY).toBe(15)
    await write(term, '\x1b[3J') // provider explicitly discards scrollback
    expect(term.buffer.active.baseY).toBe(0)
  })

  it('releases the temporary marker if fitting throws', async () => {
    const term = terminal()
    await write(term, lines(35))
    term.scrollToLine(15)
    expect(() => preserveViewport(term, () => { throw new Error('fit failed') })).toThrow('fit failed')
    expect(top(term)).toMatch(/^15: /)
    expect(term.markers).toHaveLength(0)
  })
})
