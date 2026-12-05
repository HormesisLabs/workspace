import { render, screen, act, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { JOURNAL_HINT_PX } from '../../lib/scrollback-reach'
import model from '../../lib/__fixtures__/wheel-454'

/**
 * The pane says where its history is — driven through the REAL component.
 *
 * Issue #95, the third report of "I can't scroll back very far". The first two
 * fixes raised retention constants. The measurement (lib/scrollback-reach) says
 * constants were never the boundary: Claude paints on the alternate screen, the
 * alternate screen has no scrollback, so an agent pane can show NOTHING older
 * than its viewport no matter what any setting says. The history is real and
 * complete — it is in the on-disk journal — and the pane never mentioned it.
 *
 * So what has to hold is behavioural, and it is what these tests pin:
 * pulling up in a pane that cannot go back offers the journal, and pulling up
 * in a pane that CAN go back keeps quiet and just scrolls.
 */

// ── xterm stub. Only the buffer state and the wheel hook matter here. ──
const buffer = { viewportY: 0, baseY: 0, cursorY: 0, length: 40, type: 'alternate' }
let wheelHandler: ((e: WheelEvent) => boolean) | null = null
const scrollLinesCalls: number[] = []
// 423: the two options xterm reads right after the wheel hook (xterm's defaults), and the mode that says an app holds the mouse.
const termOptions = { scrollSensitivity: 1, fastScrollSensitivity: 5 }
const termModes = { mouseTrackingMode: 'none', applicationCursorKeysMode: false }
// 454: what the pane sends itself: wheel reports through xterm's encoder (its internals), and typed input (arrow keys).
const reportsSent: number[] = []
const inputsSent: string[] = []
const xtermCore = {
  screenElement: {} as HTMLElement,
  _mouseService: { getMouseReportCoords: () => ({ col: 10, row: 5, x: 100, y: 90 }) },
  coreMouseService: {
    triggerMouseEvent: (e: { action: number; button: number }) => {
      reportsSent.push(e.action === 0 ? -1 : 1)
      return true
    },
  },
}
let coreForTerm: typeof xtermCore | undefined = xtermCore
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 120
    rows = 40
    buffer = { active: buffer, onBufferChange: () => ({ dispose() {} }) }
    parser = {
      registerCsiHandler: () => ({ dispose() {} }),
      registerOscHandler: () => ({ dispose() {} }),
      registerDcsHandler: () => ({ dispose() {} }),
      registerEscHandler: () => ({ dispose() {} }),
    }
    modes = termModes
    element = undefined
    options = termOptions
    get _core() { return coreForTerm }
    input(data: string) { inputsSent.push(data) }
    open() {}
    write() {}
    reset() {}
    focus() {}
    dispose() {}
    refresh() {}
    scrollToBottom() {}
    clear() {}
    loadAddon() {}
    registerLinkProvider() { return { dispose() {} } }
    registerMarker() { return null }
    onData() { return { dispose() {} } }
    onTitleChange() { return { dispose() {} } }
    onWriteParsed() { return { dispose() {} } }
    onResize() { return { dispose() {} } }
    onScroll() { return { dispose() {} } }
    onLineFeed() { return { dispose() {} } }
    onKey() { return { dispose() {} } }
    onSelectionChange() { return { dispose() {} } }
    attachCustomKeyEventHandler() {}
    attachCustomWheelEventHandler(h: (e: WheelEvent) => boolean) { wheelHandler = h }
    scrollLines(n: number) { scrollLinesCalls.push(n) }
    select() {}
    getSelection() { return '' }
    hasSelection() { return false }
    scrollToLine() {}
  },
}))
const addonStub = class { activate() {} dispose() {} }
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { activate() {} dispose() {} fit() {} proposeDimensions() { return { cols: 120, rows: 40 } } } }))
vi.mock('@xterm/addon-search', () => ({ SearchAddon: addonStub }))
vi.mock('@xterm/addon-image', () => ({ ImageAddon: addonStub }))
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { activate() {} dispose() {} clearTextureAtlas() {} onContextLoss() { return { dispose() {} } } } }))
vi.mock('@xterm/xterm/css/xterm.css', () => ({}))

const { TerminalPane } = await import('./TerminalPane')

function mockWorkspace() {
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    onTerminalOutputForSession: vi.fn(() => () => {}),
    // Fresh launches exercise the gesture-triggered offer. Live remounts now
    // offer deferred history immediately (covered in the curtain suite).
    triggerTerminalAutoCommand: vi.fn(async () => ({ fired: true })),
    agentPaneState: vi.fn(async () => ({ alive: true, painted: true, agentProcessAlive: true })),
    writeTerminal: vi.fn(),
    resizeTerminal: vi.fn(),
    setTerminalVisible: vi.fn(),
    nudgeTerminalRepaint: vi.fn(),
    readScrollback: vi.fn(async () => ({ data: 'the whole conversation, from line one' })),
    onTerminalExit: vi.fn(() => () => {}),
    tabs: { get: vi.fn(async () => null) },
  }
}

beforeEach(() => {
  Element.prototype.getBoundingClientRect = () =>
    ({ width: 800, height: 600, top: 0, left: 0, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect
  wheelHandler = null
  scrollLinesCalls.length = 0
  reportsSent.length = 0
  inputsSent.length = 0
  coreForTerm = xtermCore
  resetXtermSide()
  termOptions.scrollSensitivity = 1
  termOptions.fastScrollSensitivity = 5
  termModes.mouseTrackingMode = 'none'
  termModes.applicationCursorKeysMode = false
  buffer.type = 'alternate'
  buffer.length = 40
  buffer.baseY = 0
  buffer.viewportY = 0
  mockWorkspace()
})

/**
 * What xterm 5.5 itself does with an event the hook lets through (returns
 * true), read from its source with the options the hook leaves: an app that
 * holds the mouse gets ONE report once the event's lines reach one, and the
 * rest of the whole lines are dropped (Viewport.getLinesScrolled, `%= 1`); a
 * bare alternate screen gets an arrow key per whole line; otherwise the
 * viewport's scrollTop moves by deltaY × factor and shows the nearest row
 * (Viewport.handleWheel / _handleScroll). Row height: the 18 px the pane
 * assumes in happy-dom. This is how release310's behaviour is measured here.
 */
const ROW_PX = 18
const xtermSide = { partial: 0, viewportPx: 0, reports: 0, arrows: 0 }
function resetXtermSide() {
  Object.assign(xtermSide, { partial: 0, viewportPx: 0, reports: 0, arrows: 0 })
}
function xtermAfterHook(e: WheelEvent, handled: boolean | undefined) {
  if (handled === false || e.deltaY === 0 || e.shiftKey) return
  const factor = termOptions.scrollSensitivity * (e.altKey ? termOptions.fastScrollSensitivity : 1)
  if (termModes.mouseTrackingMode !== 'none' || buffer.type === 'alternate') {
    xtermSide.partial += (e.deltaY * factor) / ROW_PX
    const whole = Math.floor(Math.abs(xtermSide.partial)) * Math.sign(xtermSide.partial)
    xtermSide.partial %= 1
    if (whole === 0) return
    if (termModes.mouseTrackingMode !== 'none') xtermSide.reports += Math.sign(whole)
    else xtermSide.arrows += whole
    return
  }
  xtermSide.viewportPx += e.deltaY * factor
}

/** Sends one wheel event through the pane's hook, then through xterm's own handling. */
function sendWheel(fields: Partial<WheelEvent> & { wheelDeltaY?: number }): boolean | undefined {
  const e = {
    deltaMode: 0,
    altKey: false,
    shiftKey: false,
    ctrlKey: false,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    ...fields,
  } as unknown as WheelEvent
  let handled: boolean | undefined
  act(() => {
    handled = wheelHandler?.(e)
  })
  xtermAfterHook(e, handled)
  return handled
}

/** Everything the wheel moved: scrollback lines (signed), reports (signed), arrow keys (signed). */
function delivered() {
  const arrows = inputsSent.join('').match(/\x1b[[O][AB]/g) ?? []
  return {
    lines: scrollLinesCalls.reduce((a, b) => a + b, 0) + Math.round(xtermSide.viewportPx / ROW_PX),
    reports: reportsSent.reduce((a, b) => a + b, 0) + xtermSide.reports,
    arrows: arrows.reduce((n, a) => n + (a.endsWith('A') ? -1 : 1), 0) + xtermSide.arrows,
  }
}

/** One continuous upward pull: ticks close enough together to stay a single
 *  gesture (the pane segments on a 250 ms pause). */
function pullUp(px: number, ticks = 10) {
  const per = px / ticks
  for (let i = 0; i < ticks; i++) sendWheel({ deltaY: -per, timeStamp: 1000 + i * 20 })
}

const offer = () => screen.queryByRole('button', { name: /full history from the on-disk journal/i })

async function renderPane(props: Partial<{ paneId: string; paneKind: 'claude' | 'codex' | 'shell' }> = {}) {
  render(
    <TerminalPane
      sessionId="s1"
      paneId={props.paneId ?? 'p1'}
      paneKind={props.paneKind ?? 'claude'}
      tabId="t1"
      visible
      active
    />,
  )
  await waitFor(() => expect(wheelHandler).not.toBeNull())
}

describe('a pane that cannot scroll back says where the history is', () => {
  it('offers the journal after a deliberate pull on the alt screen', async () => {
    await renderPane()
    expect(offer()).not.toBeInTheDocument()
    pullUp(JOURNAL_HINT_PX)
    await waitFor(() => expect(offer()).toBeInTheDocument())
  })

  it('never eats the wheel — the agent still gets every tick', async () => {
    // A bare alternate screen (Codex, less) gets the wheel as arrow keys, an
    // agent holding the mouse as wheel reports. An offer that stole the scroll
    // would be a worse bug than the one it fixes. (454: the pane sends them
    // itself, one per line, where xterm 5.5 sent at most one report an event.)
    await renderPane()
    expect(sendWheel({ deltaY: -50, timeStamp: 1 })).toBe(false)
    expect(delivered().arrows).toBe(-5)
    pullUp(JOURNAL_HINT_PX * 2)
    expect(delivered().arrows).toBe(-5 - (JOURNAL_HINT_PX * 2) / 10)
    expect(scrollLinesCalls).toHaveLength(0)
  })

  it('ignores a flick, and a pull broken by a pause', async () => {
    await renderPane()
    pullUp(JOURNAL_HINT_PX - 100)
    expect(offer()).not.toBeInTheDocument()
    // Same total travel, but the gesture ended in between — two separate
    // half-pulls are someone reading, not someone reaching for the start.
    sendWheel({ deltaY: -400, timeStamp: 99_000 })
    expect(offer()).not.toBeInTheDocument()
  })

  it('never takes the wheel from an agent, whatever the buffer says', async () => {
    // Claude enables mouse tracking specifically to own its own scroll, and it
    // is the only thing holding the conversation. The old rule handed the wheel
    // to OUR scroller as soon as the normal buffer grew past one screen — so a
    // long-lived agent pane would silently stop scrolling Claude's history and
    // start scrolling xterm's normal buffer, which for an agent is repaint
    // debris (measured: ~11,000 wrapped rows containing 15 line feeds). The
    // human sees scrolling that suddenly shows almost nothing.
    termModes.mouseTrackingMode = 'any'
    buffer.type = 'normal'
    buffer.length = 5_000
    buffer.viewportY = 2_000
    await renderPane({ paneKind: 'claude' })
    pullUp(JOURNAL_HINT_PX * 2)
    expect(offer()).not.toBeInTheDocument()
    expect(scrollLinesCalls).toHaveLength(0)
    expect(delivered().reports).toBe(-(JOURNAL_HINT_PX * 2) / 10)
  })

  it('a SHELL pane scrolls its real scrollback: no journal offer', async () => {
    // A shell's normal buffer is genuine line-oriented output, and the pane
    // scrolls it by the wheel rule (lib/wheel-scroll), carrying the remainder.
    buffer.type = 'normal'
    buffer.length = 5_000
    buffer.viewportY = 2_000
    await renderPane({ paneKind: 'shell' })
    expect(sendWheel({ deltaY: -50, timeStamp: 1 })).toBe(false)
    pullUp(JOURNAL_HINT_PX * 2)
    expect(offer()).not.toBeInTheDocument()
    expect(delivered().lines).toBe(-5 - (JOURNAL_HINT_PX * 2) / 10)
  })

  it('opens the journal at line one when taken up', async () => {
    await renderPane()
    pullUp(JOURNAL_HINT_PX)
    await waitFor(() => expect(offer()).toBeInTheDocument())
    act(() => offer()!.click())
    await waitFor(() =>
      expect(screen.getByText(/the whole conversation, from line one/)).toBeInTheDocument(),
    )
    // The offer retires once taken.
    expect(offer()).not.toBeInTheDocument()
  })
})


/**
 * Lanes 423 and 454: the wheel, through the REAL component. 454 (founder: "we
 * don't seem to be properly applying scaling of scroll on mouse vs touchpad
 * like general mac does"): every event is worth macOS's own lines (a trackpad
 * one per 10 points; a notch macOS's accelerated count, at least one), and
 * every pane kind gets that count: scrollback lines, wheel reports, or arrow
 * keys. Founder310 multiplied notches by 8 on top of macOS's acceleration and
 * left Claude one report per event. `delivered()` counts what the pane sent and
 * what xterm 5.5 would have sent after the hook (xtermAfterHook), so the same
 * test measures either build. Streams: the lane's model gestures in the shape
 * a Mac delivers them (lib/__fixtures__/wheel-454).
 */
describe('the wheel: one count for every device and every pane', () => {
  type Ev = { deltaY: number; deltaMode: number; wheelDeltaY?: number; timeStamp: number; altKey: boolean }
  const stream = (name: string) => (model.streams as Array<{ name: string; events: Ev[]; macLines?: number[] }>).find((s) => s.name === name)!
  const fastSpin = stream('wheel: fast spin down')
  const flick = stream('trackpad: flick down with momentum')
  const slowDrag = stream('trackpad: slow drag down 150 pt')
  const play = (events: Ev[], shift = 0) => events.forEach((e) => sendWheel({ ...e, timeStamp: e.timeStamp + shift }))
  const iterm = (macLines: number[]) => macLines.reduce((n, l) => n + Math.sign(l) * Math.max(1, Math.round(Math.abs(l))), 0)
  const notch = (lines: number, timeStamp: number, more: Partial<Ev> = {}): Ev => ({
    deltaY: (40 * Math.round(lines * 65536)) / 65536,
    deltaMode: 0,
    wheelDeltaY: -120 * Math.sign(lines),
    timeStamp,
    altKey: false,
    ...more,
  })
  const pad = (points: number, timeStamp: number): Ev => ({ deltaY: points, deltaMode: 0, wheelDeltaY: -3 * points, timeStamp, altKey: false })
  const shellWithHistory = async () => {
    buffer.type = 'normal'
    buffer.length = 5_000
    buffer.baseY = 4_960
    buffer.viewportY = 2_000
    await renderPane({ paneKind: 'shell' })
  }
  const claude = async () => {
    termModes.mouseTrackingMode = 'any'
    await renderPane({ paneKind: 'claude' })
  }

  it('a fast wheel spin in a shell pane scrolls within 1.5× of iTerm2 (release310: 12×)', async () => {
    await shellWithHistory()
    play(fastSpin.events)
    const want = iterm(fastSpin.macLines!)
    expect(want).toBe(10)
    expect(delivered().lines).toBeGreaterThanOrEqual(want / 1.5)
    expect(delivered().lines).toBeLessThanOrEqual(want * 1.5)
  })

  it.each([
    [0.1, 1],
    [3, 3],
    [4.4, 4],
  ])('Claude holding the mouse: a notch macOS made %s lines sends %s wheel reports', async (lines, reports) => {
    await claude()
    sendWheel(notch(lines, 1000))
    expect(delivered().reports).toBe(reports)
  })

  it('Claude: a fast spin sends iTerm2\'s count of reports, a flick its lines (no cap of one an event)', async () => {
    await claude()
    play(fastSpin.events)
    expect(delivered().reports).toBe(iterm(fastSpin.macLines!))
    reportsSent.length = 0
    resetXtermSide()
    play(flick.events, 10_000)
    const travel = flick.events.reduce((a, e) => a + e.deltaY, 0)
    expect(delivered().reports).toBe(Math.trunc(travel / 10))
  })

  it('a notch at window zoom 125 % is still a notch: one line, one report', async () => {
    ;(window as unknown as { workspace: Record<string, unknown> }).workspace.zoomFactor = () => 1.25
    await shellWithHistory()
    // Chromium divides both deltas by the zoom: 4.000244 px → 3.2002, 120 → 96.
    sendWheel({ deltaY: 4.000244140625 / 1.25, deltaMode: 0, wheelDeltaY: -96, timeStamp: 1000, altKey: false })
    expect(delivered().lines).toBe(1)
  })

  it('a notch at zoom 125 % in a Claude pane: one report', async () => {
    ;(window as unknown as { workspace: Record<string, unknown> }).workspace.zoomFactor = () => 1.25
    await claude()
    sendWheel({ deltaY: 4.000244140625 / 1.25, deltaMode: 0, wheelDeltaY: -96, timeStamp: 1000, altKey: false })
    expect(delivered().reports).toBe(1)
  })

  it('a trackpad event 100 ms after a notch scrolls at the trackpad rate (release310: the wheel\'s ×8)', async () => {
    await shellWithHistory()
    sendWheel(notch(0.1, 1000))
    const afterNotch = delivered().lines
    sendWheel(pad(10, 1100))
    expect(delivered().lines - afterNotch).toBe(1)
  })

  it('a trackpad drag in a shell pane: one line per 10 points, as since lane 423', async () => {
    await shellWithHistory()
    play(slowDrag.events)
    expect(delivered().lines).toBe(15)
  })

  it('Codex (a bare alternate screen): a fast spin is iTerm2\'s count of arrow keys, not 117', async () => {
    await renderPane({ paneKind: 'codex' })
    play(fastSpin.events)
    expect(delivered().arrows).toBe(iterm(fastSpin.macLines!))
    expect(inputsSent.join('')).toMatch(/^(\x1b\[B)+$/)
  })

  it('Codex in application cursor mode gets ESC O arrows', async () => {
    termModes.applicationCursorKeysMode = true
    await renderPane({ paneKind: 'codex' })
    sendWheel(notch(-0.1, 1000))
    expect(inputsSent).toEqual(['\x1bOA'])
  })

  it('Alt: five times as far, reports included', async () => {
    await claude()
    sendWheel(notch(0.1, 1000, { altKey: true }))
    expect(delivered().reports).toBe(5)
  })

  it('one event sends at most 32 reports (iTerm2\'s cap)', async () => {
    await claude()
    sendWheel(notch(100, 1000))
    expect(delivered().reports).toBe(32)
  })

  it('without xterm\'s internals the pane falls back to one report an event, never a flood or nothing', async () => {
    coreForTerm = undefined
    await claude()
    expect(sendWheel(notch(3, 1000))).toBe(true)
    expect(termOptions.scrollSensitivity).toBeGreaterThan(1000)
    expect(delivered().reports).toBe(1)
    // An event worth no line yet stays with the pane: xterm sends nothing for it.
    expect(sendWheel(pad(3, 5000))).toBe(false)
    expect(delivered().reports).toBe(1)
  })

  it('horizontal and Shift events are left to xterm, which ignores them', async () => {
    await shellWithHistory()
    expect(sendWheel({ deltaY: 0, deltaX: 12, timeStamp: 1000 } as Partial<WheelEvent>)).toBe(true)
    expect(sendWheel({ ...pad(10, 1100), shiftKey: true } as Partial<WheelEvent>)).toBe(true)
    expect(delivered()).toEqual({ lines: 0, reports: 0, arrows: 0 })
  })

  it('shell pane, a program in the normal buffer holds the mouse: the pane scrolls the scrollback, 100 px = ten rows', async () => {
    termModes.mouseTrackingMode = 'vt200'
    await shellWithHistory()
    let handled: boolean | undefined
    for (let i = 0; i < 100; i++) handled = sendWheel(pad(-1, 1000 + i * 8))
    // false = handled here: xterm must not send the wheel to the program.
    expect(handled).toBe(false)
    expect(scrollLinesCalls.reduce((a, b) => a + b, 0)).toBe(-10)
    expect(reportsSent).toHaveLength(0)
  })

  it('shell pane at the top: a pull that started there still opens the history, counted in finger pixels', async () => {
    buffer.type = 'normal'
    buffer.length = 5_000
    buffer.viewportY = 0
    await renderPane({ paneKind: 'shell' })
    for (let i = 0; i < 23; i++) expect(sendWheel(pad(-10, 1000 + i * 12))).toBe(false)
    expect(screen.queryByText(/the whole conversation, from line one/)).not.toBeInTheDocument()
    sendWheel(pad(-10, 1000 + 23 * 12))
    await waitFor(() => expect(screen.getByText(/the whole conversation, from line one/)).toBeInTheDocument())
  })

  it('the journal offer still counts finger pixels: 900 px of trackpad travel, not 900 scaled', async () => {
    await claude()
    for (let i = 0; i < 89; i++) sendWheel(pad(-10, 1000 + i * 12))
    expect(offer()).not.toBeInTheDocument()
    sendWheel(pad(-10, 1000 + 89 * 12))
    await waitFor(() => expect(offer()).toBeInTheDocument())
  })
})
