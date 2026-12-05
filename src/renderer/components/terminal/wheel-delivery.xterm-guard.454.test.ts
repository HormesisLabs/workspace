import { afterEach, describe, expect, it } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { deliverWheel, sendWheelReports } from './wheel-delivery'

/**
 * Lane 454 guard: the pane sends an app that holds the mouse one wheel report
 * per line through xterm's OWN encoder, which is not public API. This runs the
 * real xterm and fails if an upgrade moves or renames what wheel-delivery uses
 * (the pane would then fall back to xterm's single report per event, the
 * Claude-pane feel lane 454 fixed). Fix wheel-delivery before relaxing it.
 */

const terms: Terminal[] = []
afterEach(() => {
  for (const t of terms.splice(0)) t.dispose()
  document.body.replaceChildren()
})

async function openTerminal(): Promise<{ term: Terminal; sent: string[] }> {
  const term = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
  terms.push(term)
  const host = document.createElement('div')
  document.body.appendChild(host)
  term.open(host)
  const sent: string[] = []
  term.onData((d) => sent.push(d))
  return { term, sent }
}

const write = (term: Terminal, data: string) => new Promise<void>((r) => term.write(data, r))

type Core = {
  screenElement?: HTMLElement
  _mouseService?: { getMouseReportCoords?: unknown }
  coreMouseService?: { triggerMouseEvent?: unknown }
}

describe('the xterm internals wheel-delivery relies on', () => {
  it('are where wheel-delivery looks for them', async () => {
    const { term } = await openTerminal()
    const core = (term as unknown as { _core?: Core })._core
    expect(core?.screenElement).toBeInstanceOf(HTMLElement)
    expect(typeof core?._mouseService?.getMouseReportCoords).toBe('function')
    expect(typeof core?.coreMouseService?.triggerMouseEvent).toBe('function')
    expect(typeof term.input).toBe('function')
  })

  it('xterm encodes a wheel report in the protocol the app asked for (SGR here), once per call', async () => {
    const { term, sent } = await openTerminal()
    await write(term, '\x1b[?1000h\x1b[?1006h')
    const reporter = (term as unknown as { _core: Required<Core> })._core.coreMouseService as {
      triggerMouseEvent(e: Record<string, unknown>): boolean
    }
    for (const action of [0, 0, 1]) {
      reporter.triggerMouseEvent({ col: 4, row: 2, x: 40, y: 30, button: 4, action, ctrl: false, alt: false, shift: false })
    }
    // Wheel up is button 64, down 65; cells are 1-based in the report.
    expect(sent).toEqual(['\x1b[<64;5;3M', '\x1b[<64;5;3M', '\x1b[<65;5;3M'])
  })

  it('term.input reaches the app as typed input (the arrow keys a bare alternate screen gets)', async () => {
    const { term, sent } = await openTerminal()
    term.input('\x1b[A\x1b[A', true)
    expect(sent.join('')).toBe('\x1b[A\x1b[A')
  })

  it('without a measurable cell (no layout here) nothing is sent and the pane falls back to one report', async () => {
    const { term, sent } = await openTerminal()
    await write(term, '\x1b[?1000h\x1b[?1006h')
    const e = new WheelEvent('wheel', { deltaY: 120, clientX: 10, clientY: 10 })
    // happy-dom lays nothing out, so xterm has no cell size: its own coordinate
    // helper returns nothing, exactly as xterm's own wheel path would.
    expect(sendWheelReports(term, e, 3)).toBe(false)
    expect(sent).toEqual([])
    expect(deliverWheel(term, e, 3)).toBe(true)
    expect(term.options.scrollSensitivity).toBeGreaterThan(1000)
  })
})
