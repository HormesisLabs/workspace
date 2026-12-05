import { render, screen, act, waitFor } from '@testing-library/react'
import { writeFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rendererInputDiagnostics } from '../../lib/terminal-input-diagnostics'
import { notificationCenter } from '../../stores/notificationCenter'

/**
 * The spawn curtain, driven through the REAL component.
 *
 * The bug this exists for: panes sat on "Starting Claude…" while their agent
 * was demonstrably alive (35 panes in the DB, 35 claude processes running). The
 * curtain lifts on Claude's own paint (box-drawing chars in the PTY stream), so
 * any path where the pane never SEES that paint leaves the curtain up — and the
 * pane is the only thing that was watching.
 *
 * Each test below is one lifecycle the workspace actually produces.
 */

// ── xterm stubs. We only care about lifecycle, not rendering. ──────────
const termWrites: string[] = []
/** When set, xterm's parse callbacks are held here instead of firing, so a test
 *  can keep a write "still parsing". */
const parse = { hold: false, held: [] as Array<() => void> }
const focusTerminal = vi.fn()
const openTerminal = vi.fn()
const disposeTerminal = vi.fn()
const fitTerminal = vi.fn()
const viewport = { viewportY: 0, baseY: 0, cursorY: 0, length: 0, type: 'normal', getLine: (): { translateToString: (trim?: boolean) => string } | undefined => undefined }
const bottomScroll = vi.fn(() => { viewport.viewportY = viewport.baseY })
const lineScroll = vi.fn((line: number) => { viewport.viewportY = line })
const registerViewportMarker = vi.fn()
let terminalInput: ((data: string) => void) | undefined
/** xterm's live mode state, mutated by tests to simulate a TUI enabling mouse
 *  reporting. The indicator reads this, never the byte stream. */
const termModes: { mouseTrackingMode: string } = { mouseTrackingMode: 'none' }
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    options = { fontFamily: 'monospace', fontSize: 13, lineHeight: 1 }
    cols = 120
    rows = 40
    buffer = {
      active: viewport,
      onBufferChange: () => ({ dispose() {} }),
    }
    parser = {
      registerCsiHandler: () => ({ dispose() {} }),
      registerOscHandler: () => ({ dispose() {} }),
      registerDcsHandler: () => ({ dispose() {} }),
      registerEscHandler: () => ({ dispose() {} }),
    }
    modes = termModes
    element = undefined
    open() { openTerminal() }
    write(d: string, parsed?: () => void) {
      termWrites.push(d)
      if (parsed) (parse.hold ? parse.held.push(parsed) : queueMicrotask(parsed))
    }
    reset() { termWrites.push('<reset>') }
    focus() { focusTerminal() }
    dispose() { disposeTerminal() }
    refresh() {}
    scrollToBottom() { bottomScroll() }
    clear() {}
    loadAddon() {}
    registerLinkProvider() { return { dispose() {} } }
    registerMarker(offset: number) { return registerViewportMarker(offset) ?? null }
    onData(cb: (data: string) => void) { terminalInput = cb; return { dispose() {} } }
    onTitleChange() { return { dispose() {} } }
    onWriteParsed() { return { dispose() {} } }
    onResize() { return { dispose() {} } }
    onScroll() { return { dispose() {} } }
    onLineFeed() { return { dispose() {} } }
    onKey() { return { dispose() {} } }
    onSelectionChange() { return { dispose() {} } }
    attachCustomKeyEventHandler() {}
    attachCustomWheelEventHandler() {}
    scrollLines() {}
    select() {}
    getSelection() { return '' }
    hasSelection() { return false }
    scrollToLine(line: number) { lineScroll(line) }
    write2() {}
  },
}))
const addonStub = class { activate() {} dispose() {} }
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { activate() {} dispose() {} fit() { fitTerminal() } proposeDimensions() { return { cols: 120, rows: 40 } } } }))
vi.mock('@xterm/addon-search', () => ({ SearchAddon: addonStub }))
vi.mock('@xterm/addon-image', () => ({ ImageAddon: addonStub }))
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { activate() {} dispose() {} clearTextureAtlas() {} onContextLoss() { return { dispose() {} } } } }))
vi.mock('@xterm/xterm/css/xterm.css', () => ({}))

const { TerminalPane } = await import('./TerminalPane')

// ── Fake main process ──────────────────────────────────────────────────
/** Ordered log of main-process calls, so tests can assert SEQUENCE. */
const calls: string[] = []
let emit: ((data: string, offset?: number) => void) | null = null
let triggerResult: { fired: boolean } | Promise<{ fired: boolean }> | undefined
let exitCb: ((id: string, code: number) => void) | null = null
/** Byte caps the pane asked main for, so a test can assert the replay is bounded. */
const readScrollbackCaps: Array<number | undefined> = []
let journalPayload = ''
let agentReady:
  | { alive: boolean; painted: boolean; agentProcessAlive: boolean; resumePending?: boolean }
  | undefined

function mockWorkspace() {
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    onTerminalOutputForSession: vi.fn((_id: string, cb: (d: string, offset?: number) => void) => {
      emit = cb
      return () => { emit = null }
    }),
    triggerTerminalAutoCommand: vi.fn(() => {
      calls.push('trigger')
      return triggerResult
    }),
    agentPaneState: vi.fn(async () => agentReady),
    writeTerminal: vi.fn(),
    resizeTerminal: vi.fn((_id: string, cols: number, rows: number) => {
      calls.push(`resize:${cols}x${rows}`)
    }),
    setTerminalVisible: vi.fn(),
    nudgeTerminalRepaint: vi.fn(),
    readScrollback: vi.fn(async (_id: string, maxBytes?: number) => {
      readScrollbackCaps.push(maxBytes)
      // HONOUR the cap, like main does. A stub that returned everything
      // regardless made the completeness test pass even while the caller was
      // asking for a truncated tail — the assertion would have been empty.
      const data =
        maxBytes && maxBytes > 0 && journalPayload.length > maxBytes
          ? journalPayload.slice(journalPayload.length - maxBytes)
          : journalPayload
      return { data }
    }),
    onTerminalExit: vi.fn((cb: (id: string, code: number) => void) => {
      exitCb = cb
      return () => { exitCb = null }
    }),
    tabs: { get: vi.fn(async () => null) },
  }
}

const curtain = () => screen.queryByTestId('terminal-view-loading')

beforeEach(() => {
  // happy-dom reports every element as 0x0, and open() refuses to attach xterm
  // to a zero-size container (a real guard — see the "compressed text" bug).
  // Give the pane a plausible size so the open/fit/resize path actually runs.
  Element.prototype.getBoundingClientRect = () =>
    ({ width: 800, height: 600, top: 0, left: 0, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect
  openTerminal.mockClear()
  disposeTerminal.mockClear()
  fitTerminal.mockReset()
  bottomScroll.mockClear()
  lineScroll.mockClear()
  registerViewportMarker.mockReset()
  Object.assign(viewport, { viewportY: 0, baseY: 0, cursorY: 0, length: 0, type: 'normal' })
  viewport.getLine = () => undefined
  terminalInput = undefined
  termWrites.length = 0
  parse.hold = false
  parse.held.length = 0
  termModes.mouseTrackingMode = 'none'
  calls.length = 0
  emit = null
  exitCb = null
  readScrollbackCaps.length = 0
  journalPayload = ''
  triggerResult = { fired: true }
  agentReady = { alive: true, painted: true, agentProcessAlive: true }
  mockWorkspace()
})

function renderPane(visible: boolean) {
  return render(
    <TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible={visible} />,
  )
}

describe('487 hidden curtain animation', () => {
  it('keeps hidden curtains still, resumes the visible pulse, and stops it on hide', () => {
    const { rerender } = renderPane(false)
    expect(curtain()).toBeInTheDocument()
    expect(curtain()!.querySelector('.animate-pulse')).toBeNull()
    rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible />)
    expect(curtain()!.querySelector('.animate-pulse')).not.toBeNull()
    rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible={false} />)
    expect(curtain()).toBeInTheDocument()
    expect(curtain()!.querySelector('.animate-pulse')).toBeNull()
  })
})

describe('spawn curtain', () => {
  // WS-025: a hidden pane that lifted its curtain had nothing left to cover the
  // flush, resizes and nudge its reveal replays — the human watched the history
  // scroll past. Paint while hidden only arms the lift; the reveal performs it.
  it('stays covered while hidden after Claude paints, and lifts once revealed and settled', async () => {
    const { rerender } = renderPane(false)
    await waitFor(() => expect(emit).not.toBeNull())
    expect(curtain()).toBeInTheDocument()

    act(() => emit!('[?1049h╭─ Claude ─╮'))
    // Well past the settle window and the old 1.5 s cap.
    await act(async () => { await new Promise((r) => setTimeout(r, 1700)) })
    expect(curtain()).toBeInTheDocument()

    rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible />)
    await waitFor(() => expect(curtain()).not.toBeInTheDocument(), { timeout: 3000 })
  })

  it('lifts on reveal of an already-running session (autocommand not re-fired), not while hidden', async () => {
    triggerResult = { fired: false }
    const { rerender } = renderPane(false)
    await act(async () => { await new Promise((r) => setTimeout(r, 800)) })
    expect(curtain()).toBeInTheDocument()
    rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible />)
    await waitFor(() => expect(curtain()).not.toBeInTheDocument(), { timeout: 3000 })
  })

  // THE BUG. The pane subscribed after Claude had already painted, so no
  // box-drawing char ever arrives — there is nothing left to trigger on. The
  // agent is alive and its UI is drawn; the pane just never saw it happen.
  it('lifts on reveal when the agent is up but painted before this pane subscribed', async () => {
    triggerResult = { fired: true } // main thinks it fired; output predates us
    const { rerender } = renderPane(false)
    await waitFor(() => expect(emit).not.toBeNull())
    expect(curtain()).toBeInTheDocument()

    // The human opens the tab. No further PTY output — the agent is idle at
    // its prompt, which is exactly when this is worst.
    rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible />)
    // It must ask main rather than wait for output that will never come.
    await waitFor(() => expect(window.workspace.agentPaneState).toHaveBeenCalledWith('s1'), {
      timeout: 2000,
    })
    // A painted live agent keeps its existing output while asked to redraw.
    await waitFor(() => expect(window.workspace.nudgeTerminalRepaint).toHaveBeenCalled())
    expect(termWrites).not.toContain('<reset>')
    expect(window.workspace.nudgeTerminalRepaint).toHaveBeenCalledWith('s1')
    // …and the curtain lifts only once the agent's repaint actually arrives.
    expect(curtain()).toBeInTheDocument()
    act(() => emit!('\x1b[2J\x1b[HClaude Code v2 — how can I help?'))
    await waitFor(() => expect(curtain()).not.toBeInTheDocument(), { timeout: 3000 })
  })

  it('stays up for a genuinely dead spawn until the quiet failsafe fires', async () => {
    agentReady = { alive: false, painted: false, agentProcessAlive: false }
    triggerResult = { fired: true }
    renderPane(true)
    await waitFor(() => expect(window.workspace.agentPaneState).toHaveBeenCalled())
    // Still covered: a shell that echoed the spawn line but hasn't painted is
    // exactly "alive with output", so revealing on that would show the echo.
    expect(curtain()).toBeInTheDocument()
    expect(window.workspace.nudgeTerminalRepaint).not.toHaveBeenCalled()
  })
})

/**
 * Scrollback corruption (TASK D). Both of these shipped as optimisations
 * without a test, and both damage what the human reads when scrolling back —
 * invisible unless you compare against the source transcript.
 */
describe('transcript integrity', () => {
  it('resizes the PTY to the real pane size BEFORE the resume command runs', async () => {
    // The whole bug: `claude --resume` lays the transcript out at whatever
    // width the PTY has when it RUNS. Resume first, resize second = the entire
    // conversation re-wraps, and the re-wrap is what garbles alignment.
    renderPane(true)
    await waitFor(() => expect(calls).toContain('trigger'), { timeout: 3000 })
    const firstResize = calls.findIndex((c) => c.startsWith('resize:'))
    const trigger = calls.indexOf('trigger')
    expect(firstResize).toBeGreaterThanOrEqual(0)
    expect(firstResize).toBeLessThan(trigger)
  })

  it('drops a truncated pre-open buffer instead of writing a mid-escape tail', async () => {
    const { rerender } = renderPane(false)
    await waitFor(() => expect(emit).not.toBeNull())

    // Overflow the 256KB cap so the oldest chunks are dropped. The retained
    // tail then starts partway through the stream — in real life, partway
    // through an escape sequence.
    const chunk = 'x'.repeat(64 * 1024)
    act(() => {
      for (let i = 0; i < 6; i++) emit!(chunk)
      emit!('\x1b[38;5;')            // a deliberately incomplete sequence
    })

    rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible />)
    await waitFor(() => expect(termWrites).toContain('<reset>'), { timeout: 3000 })

    // Nothing from the truncated buffer may reach the terminal: a stream that
    // begins at an unknown offset cannot be resynchronised, and reset() does
    // not help — the first partial sequence is still eaten as garbage.
    expect(termWrites.some((w) => w.includes('x'.repeat(1000)))).toBe(false)
    expect(termWrites).not.toContain('\x1b[38;5;')
    // The agent is asked to redraw instead; the bytes are already in the
    // on-disk journal, so nothing is lost.
    expect(window.workspace.nudgeTerminalRepaint).toHaveBeenCalledWith('s1')
  })

  it('writes an UNtruncated buffer verbatim (the cap must not cost normal panes)', async () => {
    // Agent not yet painted, so the curtain's reveal path (which also resets)
    // stays out of the way and this test observes the buffer alone.
    agentReady = { alive: true, painted: false, agentProcessAlive: false }
    const { rerender } = renderPane(false)
    await waitFor(() => expect(emit).not.toBeNull())
    act(() => emit!('\x1b[32mhello\x1b[0m'))
    rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible />)
    await waitFor(() => expect(termWrites).toContain('\x1b[32mhello\x1b[0m'), { timeout: 3000 })
    expect(termWrites).not.toContain('<reset>')
  })
})


/**
 * The invariant, pinned in BOTH directions. This pair has flip-flopped three
 * times — each fix for one direction broke the other:
 *   bf61f0c lift on any prior output   → exposed the shell echo
 *   e6341ec lift only on frame chars   → stuck on panes that painted unseen
 *   30ddedc lift on "main ever saw it" → echo visible again (the flag is sticky
 *                                        and survives Claude exiting)
 * So both directions get a test, and neither may be sacrificed for the other.
 */
describe('curtain invariant', () => {
  it('NEVER reveals while the pane is still at a shell (no agent process)', async () => {
    // The exact reported bug: the shell prompt and the echoed
    // `claude --resume … --append-system-prompt "…"` line must stay hidden.
    // painted:false is load-bearing — it means the agent has NEVER drawn, i.e.
    // it hasn't started. (painted:true with no process is the EXITED case,
    // which must lift; see "curtain lifts on terminal states too".)
    agentReady = { alive: true, painted: false, agentProcessAlive: false }
    renderPane(true)
    await waitFor(() => expect(window.workspace.agentPaneState).toHaveBeenCalled())

    // Shell noise arrives — a prompt redraw and the echo of our own command.
    act(() => {
      emit!('\x1b[0m alexmorgan@host ~/Work/HormesisWorkspace ❯ ')
      emit!('claude --resume abc --append-system-prompt "You\u2019re running inside Hormesis Workspace."')
    })
    await new Promise((r) => setTimeout(r, 400))

    expect(curtain()).toBeInTheDocument()
    expect(window.workspace.nudgeTerminalRepaint).not.toHaveBeenCalled()
  })

  it('NEVER reveals on the nudge alone — the agent has to actually redraw', async () => {
    agentReady = { alive: true, painted: true, agentProcessAlive: true }
    renderPane(true)
    await waitFor(() => expect(window.workspace.nudgeTerminalRepaint).toHaveBeenCalled(), {
      timeout: 2000,
    })
    // Nudged, but the agent produced nothing. Stay fully covered (WS-025: the
    // corner badge left the reveal's repaint bursts on show) with an honest label.
    await new Promise((r) => setTimeout(r, 400))
    expect(curtain()).toBeInTheDocument()
    expect(curtain()).toHaveClass('inset-0')
    expect(screen.queryByText(/Starting (Claude|Codex)/)).toBeNull()
    expect(screen.getByText('Restoring terminal view…')).toBeInTheDocument()
  })

  it('ALWAYS reveals once a confirmed-live agent redraws, even with no frame chars', async () => {
    // Verified against real journals: Claude\u2019s normal UI emits no
    // box-drawing characters at all, so the reveal must not depend on them.
    agentReady = { alive: true, painted: false, agentProcessAlive: true }
    renderPane(true)
    await waitFor(() => expect(window.workspace.nudgeTerminalRepaint).toHaveBeenCalled(), {
      timeout: 2000,
    })
    act(() => emit!('\x1b[2J\x1b[H  Welcome back \u2014 resuming session'))
    await waitFor(() => expect(curtain()).not.toBeInTheDocument(), { timeout: 3000 })
  })

  it('clears the screen before revealing, so pre-nudge bytes can never surface', async () => {
    agentReady = { alive: true, painted: false, agentProcessAlive: true }
    renderPane(true)
    await waitFor(() => expect(termWrites).toContain('<reset>'), { timeout: 2000 })
    const resetAt = termWrites.indexOf('<reset>')
    act(() => emit!('agent frame'))
    await waitFor(() => expect(termWrites).toContain('agent frame'), { timeout: 2000 })
    // The agent's frame is written AFTER the reset — anything before it is gone.
    expect(termWrites.indexOf('agent frame')).toBeGreaterThan(resetAt)
  })
})

/**
 * TASK K. A curtain that can only be dismissed by SUCCESS always has a stuck
 * case: a pane whose Claude the human closed sat on "Starting Claude…" for
 * thirty minutes, because the reveal wanted a live agent and there would never
 * be one again. Both directions of the invariant are pinned here.
 */
describe('curtain lifts on terminal states too', () => {
  it('lifts when Claude paints (success direction)', async () => {
    agentReady = { alive: true, painted: false, agentProcessAlive: true }
    renderPane(true)
    await waitFor(() => expect(window.workspace.nudgeTerminalRepaint).toHaveBeenCalled(), {
      timeout: 2000,
    })
    act(() => emit!('\x1b[2J\x1b[HClaude is ready'))
    await waitFor(() => expect(curtain()).not.toBeInTheDocument(), { timeout: 3000 })
  })

  it('lifts when the agent EXITED after having drawn — no frame is ever coming', async () => {
    // The human closed Claude. PTY alive (shell prompt), agent gone.
    agentReady = { alive: true, painted: true, agentProcessAlive: false }
    renderPane(true)
    await waitFor(() => expect(curtain()).not.toBeInTheDocument(), { timeout: 3000 })
  })

  it('lifts when the PTY itself is gone', async () => {
    agentReady = { alive: false, painted: false, agentProcessAlive: false }
    renderPane(true)
    await waitFor(() => expect(curtain()).not.toBeInTheDocument(), { timeout: 3000 })
  })

  it('lifts on the terminal-exit event, whatever the probe says', async () => {
    agentReady = { alive: true, painted: false, agentProcessAlive: false }
    renderPane(true)
    await waitFor(() => expect(exitCb).not.toBeNull())
    expect(curtain()).toBeInTheDocument()
    act(() => exitCb!('s1', 0))
    await waitFor(() => expect(curtain()).not.toBeInTheDocument(), { timeout: 2000 })
  })

  it('STILL stays covered for a pane that has not started yet', async () => {
    // The one case that must not regress: never started, never painted — the
    // screen holds the shell prompt and the echoed spawn line.
    agentReady = { alive: true, painted: false, agentProcessAlive: false }
    renderPane(true)
    await waitFor(() => expect(window.workspace.agentPaneState).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 400))
    expect(curtain()).toBeInTheDocument()
  })
})

/**
 * TASK AR. First-paint latency was real — clicking an unvisited pane took long
 * enough to read as "it never started" — but the cure came in two parts and
 * only one of them was the cure.
 *
 * CHUNKING the replay across frames is what makes it responsive: the first
 * screenful paints on the first frame and the rest streams in behind it.
 * TRUNCATING it to 256 KB was collateral damage — it threw away history that
 * was already on disk, which the human discovers much later, when they scroll
 * back for something and it is gone. Latency is annoying and recoverable;
 * missing history is not.
 *
 * These tests previously asserted the truncation ("NOT the 2MB journal cap"),
 * which locked the data loss in place. They now assert completeness.
 */
describe('first-open replay is COMPLETE and chunked', () => {
  beforeEach(() => { agentReady = undefined }) // No live repaint available: journal fallback remains complete.
  it.each(['codex', 'claude'] as const)('does not read or wait for a journal on a fresh %s resume', async (paneKind) => {
    // A blocked disk read must not hold live output behind irrelevant history.
    vi.mocked(window.workspace.readScrollback).mockImplementation(() => new Promise(() => {}))
    render(<TerminalPane sessionId="s1" paneId="p1" paneKind={paneKind} tabId="t1" visible />)
    await waitFor(() => expect(calls).toContain('trigger'))
    await act(async () => { await new Promise(r => setTimeout(r, 60)); emit?.('fresh resume output') })
    await waitFor(() => expect(termWrites.join('')).toContain('fresh resume output'))
    expect(window.workspace.readScrollback).not.toHaveBeenCalled()
  })

  it('asks main for the WHOLE journal, with no byte cap', async () => {
    triggerResult = { fired: false } // live remount → the replay path runs
    renderPane(true)
    await waitFor(() => expect(readScrollbackCaps.length).toBeGreaterThan(0), { timeout: 2000 })
    // undefined = "everything you have". Any number here is history discarded
    // before it ever reaches the terminal.
    expect(readScrollbackCaps[0]).toBeUndefined()
  })

  it('a journal far larger than the viewport arrives in FULL', async () => {
    // The property the human actually cares about: after first open, all of it
    // is there to scroll back through. 900 KB is ~14 chunks and far more than
    // any viewport — and well past the 256 KB cap that used to bin it.
    triggerResult = { fired: false }
    const BIG = 900 * 1024
    journalPayload = 'line one\n' + 'x'.repeat(BIG)
    renderPane(true)
    await waitFor(
      () => {
        const written = termWrites.filter((w) => w.startsWith('x')).join('').length
        expect(written).toBe(BIG)
      },
      { timeout: 5000 },
    )
  })

  it('writes it in chunks instead of one blocking call', async () => {
    // The responsiveness half. One 900 KB write would block the renderer for
    // the whole parse; frame-sized slices let the first screenful paint.
    triggerResult = { fired: false }
    journalPayload = 'line one\n' + 'x'.repeat(200 * 1024)
    renderPane(true)
    await waitFor(
      () => expect(termWrites.filter((w) => w.startsWith('x')).length).toBeGreaterThan(1),
      { timeout: 3000 },
    )
    const written = termWrites.filter((w) => w.startsWith('x')).join('').length
    expect(written).toBe(200 * 1024)
  })
})

describe('safeReplayStart', () => {
  it('starts at a line boundary so the parser never gets half a sequence', async () => {
    const { safeReplayStart } = await import('./TerminalPane')
    // A tail sliced by bytes can begin mid-escape-sequence; drop to the first
    // newline rather than feeding xterm a fragment (same defect that garbled
    // the truncated pre-open buffer).
    expect(safeReplayStart('38;5;213mhalf a sequence\nclean line\n')).toBe('clean line\n')
    expect(safeReplayStart('')).toBe('')
    // Nothing to trim: a payload with no newline is returned as-is rather than
    // being thrown away.
    expect(safeReplayStart('no newline here')).toBe('no newline here')
  })
})

/**
 * MOUSE INPUT LEAK. Claude enables mouse tracking (DECSET 1000/1002/1003 plus
 * an encoding mode); if it exits without disabling them, the shell receives
 * mouse movement as escape sequences and the command line fills with unicode.
 * The automatic reset can miss (an abnormally-terminated agent never emits a
 * clean alt-screen exit), so the state is also made VISIBLE and recoverable.
 */
describe('mouse reporting', () => {
  const MODE_RESET = /\x1b\[\?1000l/
  const badgeQuery = /Mouse reporting left on/

  it('shows no indicator while mouse reporting is off', async () => {
    renderPane(true)
    await waitFor(() => expect(emit).not.toBeNull())
    expect(screen.queryByLabelText(badgeQuery)).toBeNull()
  })

  // TASK Z. Mouse reporting is enabled BY THE PROGRAM, not by the user, so
  // "reporting is on" is not itself a problem — it is normal while a TUI runs.
  // Only reporting left behind by an EXITED program is a bug worth surfacing.
  it('stays hidden while the program using it is alive and healthy', async () => {
    agentReady = { alive: true, painted: true, agentProcessAlive: true }
    renderPane(true)
    await waitFor(() => expect(emit).not.toBeNull())
    termModes.mouseTrackingMode = 'any' // Claude legitimately asked for this
    await new Promise((r) => setTimeout(r, 1500))
    // Offering "turn it off" here would silently break Claude's own mouse
    // handling — a footgun, not an escape hatch. Option-drag still selects
    // text (macOptionClickForcesSelection), non-destructively.
    expect(screen.queryByLabelText(badgeQuery)).toBeNull()
  })

  it('appears when reporting is ORPHANED — modes set, program gone', async () => {
    agentReady = { alive: true, painted: true, agentProcessAlive: false }
    renderPane(true)
    await waitFor(() => expect(emit).not.toBeNull())
    termModes.mouseTrackingMode = 'any'
    await waitFor(() => expect(screen.getByLabelText(badgeQuery)).toBeTruthy(), {
      timeout: 4000,
    })
  })

  it('the indicator turns it off — the escape hatch a missed reset degrades to', async () => {
    agentReady = { alive: true, painted: true, agentProcessAlive: false }
    renderPane(true)
    await waitFor(() => expect(emit).not.toBeNull())
    termModes.mouseTrackingMode = 'drag'
    const badge = await screen.findByLabelText(badgeQuery, {}, { timeout: 4000 })
    termWrites.length = 0
    act(() => badge.click())
    // The disable sequences are written to the terminal…
    expect(termWrites.some((w) => MODE_RESET.test(w))).toBe(true)
    // …and the badge goes away.
    termModes.mouseTrackingMode = 'none'
    await waitFor(() => expect(screen.queryByLabelText(badgeQuery)).toBeNull())
  })

  it('resets the modes when the PTY exits, not only on a clean alt-screen exit', async () => {
    // An agent that crashes or is killed never emits the alt-screen exit the
    // automatic handler keys on — this is the belt-and-braces path.
    renderPane(true)
    await waitFor(() => expect(exitCb).not.toBeNull())
    termWrites.length = 0
    act(() => exitCb!('s1', 0))
    expect(termWrites.some((w) => MODE_RESET.test(w))).toBe(true)
  })
})

it('restores terminal focus on window return without stealing a text field', async () => {
  render(<TerminalPane sessionId="s1" paneId="p1" paneKind="codex" tabId="t1" visible active />)
  await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
  focusTerminal.mockClear()
  window.dispatchEvent(new Event('focus'))
  await waitFor(() => expect(focusTerminal).toHaveBeenCalled())
  const input = document.createElement('input')
  document.body.appendChild(input)
  try {
    input.focus(); focusTerminal.mockClear()
    window.dispatchEvent(new Event('focus'))
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
    expect(focusTerminal).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(input)
  } finally { input.remove() }
})

it('a deferred tab-reveal focus does not steal the keyboard from a rename field', async () => {
  const { rerender } = render(<TerminalPane sessionId="s1" paneId="p1" paneKind="codex" tabId="t1" visible={false} active />)
  const input = document.createElement('input')
  document.body.appendChild(input)
  try {
    input.focus()
    focusTerminal.mockClear()
    rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="codex" tabId="t1" visible active />)
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
    expect(focusTerminal).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(input)
    input.remove()
    rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="codex" tabId="t1" visible={false} active />)
    rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="codex" tabId="t1" visible active />)
    await waitFor(() => expect(focusTerminal).toHaveBeenCalled())
  } finally { input.remove() }
})

it("221 B: Home's Open puts the keyboard in THIS pane, never another, and never over a text field", async () => {
  const { requestTerminalFocus } = await import('../../lib/terminal-focus')
  const frames = () => act(async () => { for (let i = 0; i < 3; i++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
  const { rerender } = render(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible active />)
  await frames(); focusTerminal.mockClear()
  const button = document.createElement('button'); document.body.appendChild(button)
  try {
    button.focus() // the rail's "Open to answer"
    requestTerminalFocus('other-pane'); await frames()
    expect(focusTerminal).not.toHaveBeenCalled()
    requestTerminalFocus('p1'); await frames()
    expect(focusTerminal).toHaveBeenCalledTimes(1)
    const input = document.createElement('input'); document.body.appendChild(input); input.focus(); focusTerminal.mockClear()
    requestTerminalFocus('p1'); await frames()
    expect(focusTerminal).not.toHaveBeenCalled()
    input.remove()
    rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible={false} active />)
    focusTerminal.mockClear(); requestTerminalFocus('p1'); await frames()
    expect(focusTerminal).not.toHaveBeenCalled() // a hidden pane never takes it
  } finally { button.remove() }
})

it("221 r2 (B-R1): a request made BEFORE the dock's pane is there is honoured when it mounts, then is done", async () => {
  const { requestTerminalFocus } = await import('../../lib/terminal-focus')
  const wait = (ms: number) => act(async () => { await new Promise<void>(resolve => setTimeout(resolve, ms)) })
  focusTerminal.mockClear()
  requestTerminalFocus('p1') // the rail's Open: the dock has not rendered its pane yet
  await wait(250)
  // active={false}: the ordinary reveal never focuses a non-active pane, so only the pending request can.
  render(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible active={false} />)
  await wait(300)
  expect(focusTerminal).toHaveBeenCalledTimes(1)
  await wait(400)
  expect(focusTerminal).toHaveBeenCalledTimes(1) // taken: never re-offered
})

it('221 r2: an old request expires; a pane that turns up later is left alone', async () => {
  const { requestTerminalFocus, FOCUS_REQUEST_MS } = await import('../../lib/terminal-focus')
  const wait = (ms: number) => act(async () => { await new Promise<void>(resolve => setTimeout(resolve, ms)) })
  focusTerminal.mockClear()
  requestTerminalFocus('p1')
  await wait(FOCUS_REQUEST_MS + 250)
  render(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible active={false} />)
  await wait(300)
  expect(focusTerminal).not.toHaveBeenCalled()
})

it('cancels a deferred focus when the tab is hidden before the next frame', async () => {
  const { rerender } = render(<TerminalPane sessionId="s1" paneId="p1" paneKind="codex" tabId="t1" visible={false} active />)
  focusTerminal.mockClear()
  rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="codex" tabId="t1" visible active />)
  rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="codex" tabId="t1" visible={false} active />)
  await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
  expect(focusTerminal).not.toHaveBeenCalled()
})

it('shows an already-painted live Claude without waiting for journal replay', async () => {
  triggerResult = { fired: false }
  agentReady = { alive: true, painted: true, agentProcessAlive: true }
  vi.mocked(window.workspace.readScrollback).mockImplementation(() => new Promise(() => {}))
  render(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible />)
  await screen.findByRole('button', { name: "Open this pane's full history from the on-disk journal" })
  expect(window.workspace.readScrollback).not.toHaveBeenCalled()
  act(() => emit?.('live-progress'))
  await waitFor(() => expect(termWrites.join('')).toContain('live-progress'))
  await waitFor(() => expect(curtain()).not.toBeInTheDocument(), { timeout: 3000 })
})


it.each(['claude', 'codex'] as const)('running %s cold attachment and warm switching preserve output and input without a startup claim', async (paneKind) => {
  triggerResult = { fired: false }
  agentReady = { alive: true, painted: true, agentProcessAlive: true }
  // A stalled history read must have no bearing on a live agent's view.
  vi.mocked(window.workspace.readScrollback).mockImplementation(() => new Promise(() => {}))
  const pane = (visible: boolean) => <TerminalPane sessionId="s1" paneId="p1" paneKind={paneKind} tabId="t1" visible={visible} />
  const view = render(pane(false))
  expect(screen.queryByText(/Starting (Claude|Codex)/)).toBeNull()
  await waitFor(() => expect(terminalInput).toBeTypeOf('function'))
  expect(openTerminal).not.toHaveBeenCalled() // 100 hidden views don't attach 100 renderers.
  act(() => emit?.('existing agent output\r\n'))
  const coldStart = performance.now()
  view.rerender(pane(true))
  expect(screen.queryByText(/Starting (Claude|Codex)/)).toBeNull()
  await waitFor(() => expect(termWrites.join('')).toContain('existing agent output'))
  const coldOutputMs = performance.now() - coldStart
  await waitFor(() => expect(curtain()).toBeNull())
  act(() => terminalInput?.('unsubmitted human draft'))
  const callsBeforeSwitch = calls.length
  const writtenBeforeSwitch = termWrites.join('')
  const fitsBefore = fitTerminal.mock.calls.length
  view.rerender(pane(false))
  act(() => emit?.('background progress'))
  const warmStart = performance.now()
  view.rerender(pane(true))
  const warmCommitMs = performance.now() - warmStart
  // flushHidden runs in the visibility effect, with no journal or timer wait.
  expect(termWrites.join('')).toContain('background progress')
  expect(termWrites.join('')).toContain(writtenBeforeSwitch)
  expect(curtain()).toBeNull()
  expect(screen.queryByText(/Starting (Claude|Codex)/)).toBeNull()
  await act(async () => { await new Promise(r => setTimeout(r, 240)) })
  expect(openTerminal).toHaveBeenCalledTimes(1)
  expect(disposeTerminal).not.toHaveBeenCalled()
  expect(termWrites).not.toContain('<reset>')
  expect(window.workspace.readScrollback).not.toHaveBeenCalled()
  if (!process.env.FELIX_BASELINE) {
    expect(calls.length).toBe(callsBeforeSwitch) // no autocommand or PTY resize on warm switch
    expect(fitTerminal.mock.calls.length).toBe(fitsBefore)
  }
  expect(window.workspace.writeTerminal).toHaveBeenCalledExactlyOnceWith('s1', 'unsubmitted human draft')
  const metrics = { paneKind, harness: 'real TerminalPane, stub xterm and provider IPC; timings include test scheduling', coldOutputMs, warmCommitMs, warmFits: fitTerminal.mock.calls.length - fitsBefore, opens: openTerminal.mock.calls.length, disposals: disposeTerminal.mock.calls.length, journalReads: vi.mocked(window.workspace.readScrollback).mock.calls.length, inputWrites: vi.mocked(window.workspace.writeTerminal).mock.calls.length }
  if (process.env.FELIX_PANE_METRICS) writeFileSync(`${process.env.FELIX_PANE_METRICS}/${paneKind}-attachment.json`, JSON.stringify(metrics, null, 2) + '\n')
})


it('refits a changed dock geometry and font but skips an unchanged settled measurement', async () => {
  triggerResult = { fired: false }
  const { rerender } = renderPane(true)
  await waitFor(() => expect(curtain()).toBeNull())
  const fitted = fitTerminal.mock.calls.length
  rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" visible={false} />)
  Element.prototype.getBoundingClientRect = () => ({ width: 1000, height: 700 }) as DOMRect
  rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" visible />)
  await act(async () => { await new Promise(r => setTimeout(r, 240)) })
  expect(fitTerminal.mock.calls.length).toBe(fitted + 1)
  const prefs = () => window.dispatchEvent(new CustomEvent('workspace-terminal-prefs-changed', {
    detail: { fontFamily: 'monospace', fontSize: 16, lineHeight: 1.2 },
  }))
  act(prefs)
  expect(fitTerminal.mock.calls.length).toBe(fitted + 2)
  act(prefs)
  expect(fitTerminal.mock.calls.length).toBe(fitted + 2)
})


it('preserves the current history anchor when a hidden dock returns at a new size', async () => {
  triggerResult = { fired: false }
  const { rerender } = renderPane(true)
  await waitFor(() => expect(curtain()).toBeNull())
  Object.assign(viewport, { baseY: 100, viewportY: 99, cursorY: 39, length: 140 })
  const marker = { line: 99, isDisposed: false, dispose: vi.fn() }
  registerViewportMarker.mockReturnValue(marker)
  rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible={false} />)
  bottomScroll.mockClear()
  registerViewportMarker.mockClear()
  fitTerminal.mockImplementation(() => { marker.line = 198; viewport.baseY = 200 })
  Element.prototype.getBoundingClientRect = () => ({ width: 500, height: 600 }) as DOMRect
  rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible />)
  await waitFor(() => expect(lineScroll).toHaveBeenCalledWith(198))
  expect(registerViewportMarker).toHaveBeenCalledWith(-40)
  expect(viewport.viewportY).toBe(198)
  expect(bottomScroll).not.toHaveBeenCalled()
  expect(marker.dispose).toHaveBeenCalled()
})

it('does not use a stale blur-time bottom state to override subsequent history reading on focus', async () => {
  triggerResult = { fired: false }
  renderPane(true)
  await waitFor(() => expect(curtain()).toBeNull())
  Object.assign(viewport, { baseY: 100, viewportY: 100, cursorY: 39, length: 140 })
  act(() => window.dispatchEvent(new Event('blur')))
  viewport.viewportY = 50
  bottomScroll.mockClear()
  act(() => window.dispatchEvent(new Event('focus')))
  await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
  expect(viewport.viewportY).toBe(50)
  expect(bottomScroll).not.toHaveBeenCalled()
})

it('does not snap back to bottom when a delayed replay finishes after the user scrolls up', async () => {
  let finishRead!: (journal: { data: string }) => void
  vi.mocked(window.workspace.readScrollback).mockImplementation(() => new Promise(resolve => { finishRead = resolve }))
  render(<TerminalPane sessionId="s1" paneId="p1" paneKind="shell" tabId="t1" visible />)
  await waitFor(() => expect(finishRead).toBeTypeOf('function'))
  Object.assign(viewport, { baseY: 100, viewportY: 50, cursorY: 39, length: 140 })
  bottomScroll.mockClear()
  // Empty journal still exercises flushLive, the old unconditional snap site.
  await act(async () => finishRead({ data: '' }))
  await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
  expect(viewport.viewportY).toBe(50)
  expect(bottomScroll).not.toHaveBeenCalled()
})

it('recovers terminal keyboard focus on wake despite a menu retained in a hidden tab', async () => {
  triggerResult = { fired: false }
  renderPane(true)
  await waitFor(() => expect(curtain()).toBeNull())
  const hiddenTab = document.createElement('div')
  hiddenTab.setAttribute('aria-hidden', 'true')
  hiddenTab.style.visibility = 'hidden'
  hiddenTab.innerHTML = '<div role="menu"><button>Hidden menu item</button></div>'
  document.body.append(hiddenTab)
  try {
    ;(document.activeElement as HTMLElement)?.blur()
    focusTerminal.mockClear()
    act(() => window.dispatchEvent(new Event('focus')))
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
    expect(focusTerminal).toHaveBeenCalledTimes(1)
  } finally { hiddenTab.remove() }
})

it('does not steal modal keyboard focus during a deferred terminal reveal', async () => {
  triggerResult = { fired: false }
  const { rerender } = renderPane(false)
  await waitFor(() => expect(terminalInput).toBeTypeOf('function'))
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  dialog.innerHTML = '<button>Cancel</button>'
  document.body.append(dialog)
  try {
    dialog.querySelector('button')!.focus()
    focusTerminal.mockClear()
    rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible active />)
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
    expect(focusTerminal).not.toHaveBeenCalled()
  } finally { dialog.remove() }
})


it('counts the real Pane onData once across a warm dock switch without retaining the input', async () => {
  rendererInputDiagnostics.drain('renderer')
  triggerResult = { fired: false }
  const view = renderPane(true)
  await waitFor(() => expect(curtain()).toBeNull())
  const secret = 'private prompt credential'
  act(() => terminalInput?.(secret))
  view.rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible={false} />)
  view.rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible />)
  const lines = rendererInputDiagnostics.drain('renderer')
  const records = lines.map(line => JSON.parse(line.slice(line.indexOf('{'))))
  const counts = records.filter(row => row.c)
  expect(counts).toHaveLength(1)
  expect(counts[0].c.data).toBe(1)
  expect(counts[0].c.hide).toBe(1)
  expect(counts[0].c.show).toBe(1)
  expect(lines.join('\n')).not.toContain(secret)
  expect(window.workspace.writeTerminal).toHaveBeenCalledExactlyOnceWith('s1', secret)
})


/**
 * WS-025. Switching to a restored agent tab replayed its chat history on
 * screen: the curtain lifted between the bursts of a reveal (buffer flush, fit
 * resize, nudge, a second resize), and a suspended pane's wake replayed the
 * journal in front of the live `--resume` reprint.
 */
describe('restored agent reveal (WS-025)', () => {
  const pause = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })

  it('stays fully covered while the reprint keeps coming, and lifts at the tail once it settles', async () => {
    agentReady = { alive: true, painted: false, agentProcessAlive: true }
    renderPane(true)
    await waitFor(() => expect(window.workspace.nudgeTerminalRepaint).toHaveBeenCalled(), { timeout: 2000 })
    // A reprint arriving in bursts 200 ms apart — each gap shorter than the
    // settle window, the whole well past the old 180 ms debounce.
    for (let i = 0; i < 6; i++) {
      act(() => emit!(`\x1b[2J\x1b[Hconversation line ${i}\r\n`))
      await pause(200)
      expect(curtain()).toBeInTheDocument()
      expect(curtain()).toHaveClass('inset-0')
    }
    bottomScroll.mockClear()
    await waitFor(() => expect(curtain()).not.toBeInTheDocument(), { timeout: 3000 })
    // Uncovered at the live tail, not wherever the reprint left the viewport.
    expect(bottomScroll).toHaveBeenCalled()
  })

  it('does not lift while xterm is still parsing the last chunk', async () => {
    agentReady = { alive: true, painted: false, agentProcessAlive: true }
    renderPane(true)
    await waitFor(() => expect(window.workspace.nudgeTerminalRepaint).toHaveBeenCalled(), { timeout: 2000 })
    parse.hold = true
    act(() => emit!('\x1b[2J\x1b[H' + 'x'.repeat(200 * 1024)))
    // Quiet for far longer than the settle window, but the parse never finished.
    await pause(1000)
    expect(curtain()).toBeInTheDocument()
    expect(parse.held.length).toBeGreaterThan(0)
    act(() => {
      parse.hold = false
      for (const done of parse.held.splice(0)) done()
    })
    await waitFor(() => expect(curtain()).not.toBeInTheDocument(), { timeout: 3000 })
  })

  it('never lifts while hidden, however long the painted pane stays quiet', async () => {
    const { rerender } = renderPane(true)
    await waitFor(() => expect(emit).not.toBeNull())
    rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible={false} />)
    act(() => emit!('╭─ Claude ─╮'))
    await pause(1200)
    expect(curtain()).toBeInTheDocument()
    rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible />)
    await waitFor(() => expect(curtain()).not.toBeInTheDocument(), { timeout: 3000 })
  })

  it('treats Claude\u2019s composer rule as paint, like main does (shared detector)', async () => {
    agentReady = { alive: true, painted: false, agentProcessAlive: false }
    const { rerender } = renderPane(false)
    await waitFor(() => expect(emit).not.toBeNull())
    // Split across two chunks: the carry must still see the eight-block run.
    act(() => { emit!('prompt ▔▔▔▔'); emit!('▔▔▔▔ more') })
    rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible />)
    // No agent process and never painted per main — only the local paint
    // signal can lift this curtain.
    await waitFor(() => expect(curtain()).not.toBeInTheDocument(), { timeout: 3000 })
  })

  it('skips the journal replay on a suspended wake and shows only the live resume', async () => {
    // Main reports fired=false for a woken suspended pane; resumePending is what
    // tells it apart from a live remount.
    triggerResult = { fired: false }
    agentReady = { alive: true, painted: false, agentProcessAlive: false, resumePending: true }
    journalPayload = 'OLD CONVERSATION FROM THE JOURNAL\r\n'
    renderPane(true)
    await waitFor(() => expect(window.workspace.agentPaneState).toHaveBeenCalled())
    await pause(300)
    act(() => emit!('╭─ resumed ─╮ LIVE RESUME REPRINT'))
    await waitFor(() => expect(termWrites.join('')).toContain('LIVE RESUME REPRINT'), { timeout: 2000 })
    expect(window.workspace.readScrollback).not.toHaveBeenCalled()
    expect(termWrites.join('')).not.toContain('OLD CONVERSATION')
    expect(termWrites.join('')).not.toContain('restored from')
  })

  it('still replays the journal on a live remount with no pending resume', async () => {
    triggerResult = { fired: false }
    agentReady = { alive: true, painted: false, agentProcessAlive: false, resumePending: false }
    journalPayload = 'JOURNAL HISTORY\r\n'
    renderPane(true)
    await waitFor(() => expect(termWrites.join('')).toContain('JOURNAL HISTORY'), { timeout: 3000 })
  })

  it('re-arms the curtain when the pane is re-bound to a new session (suspend → wake)', async () => {
    triggerResult = { fired: false }
    agentReady = { alive: true, painted: true, agentProcessAlive: true }
    const pane = (sessionId: string) => (
      <TerminalPane sessionId={sessionId} paneId="p1" paneKind="claude" tabId="t1" visible />
    )
    const { rerender } = render(pane('s1'))
    await waitFor(() => expect(curtain()).not.toBeInTheDocument(), { timeout: 3000 })

    // Suspension respawned the leaf; the woken pane resumes under a new id.
    agentReady = { alive: true, painted: false, agentProcessAlive: false, resumePending: true }
    rerender(pane('s2'))
    await waitFor(() => expect(curtain()).toBeInTheDocument())
    await waitFor(() => expect(window.workspace.onTerminalOutputForSession).toHaveBeenLastCalledWith('s2', expect.any(Function)))
    // The shell echo of the resume command must stay hidden…
    act(() => emit!('claude --resume abc'))
    await pause(500)
    expect(curtain()).toBeInTheDocument()
    // …and the agent's own paint lifts it once settled.
    act(() => emit!('╭─ Claude ─╮'))
    await waitFor(() => expect(curtain()).not.toBeInTheDocument(), { timeout: 3000 })
  })
})


/**
 * WS-025 review F1. The settle clock must run from the resize and the
 * reset+nudge that open() provokes, not from the reveal two frames earlier —
 * otherwise a slow agent answer uncovers a blank, just-reset terminal and the
 * whole reprint scrolls in view. rAF is delayed ~2 frames, like a real open.
 *
 * Fake clock: these tests assert WHEN the cover lifts, a margin of tens of ms
 * (lift at resize + 350, asserted covered to + 330). Real-time pauses let a
 * loaded host overshoot the margin between two samples and fail on a cover
 * that lifted exactly on schedule (212). Time only moves when a test moves it.
 */
describe('restored agent reveal: clock starts at the provoked repaint (WS-025 F1)', () => {
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  /** Step the fake clock until `done` holds — the component's own signal —
   *  failing if it takes longer than `maxMs`. */
  async function advanceUntil(done: () => boolean, maxMs: number) {
    const deadline = Date.now() + maxMs
    while (!done()) {
      if (Date.now() >= deadline) throw new Error(`not reached within ${maxMs} ms`)
      await advance(10)
    }
  }
  const covered = () => curtain()?.style.opacity === '1'
  /** Covered at every 10 ms step up to and including `at`, so a lift that is
   *  still fading counts. */
  async function expectCoveredUntil(at: number) {
    while (Date.now() < at) {
      expect(covered()).toBe(true)
      await advance(Math.min(10, at - Date.now()))
    }
    expect(covered()).toBe(true)
  }
  let nudgedAt = 0
  let resizedAt = 0

  beforeEach(() => {
    nudgedAt = 0
    resizedAt = 0
    // Date too: the component measures quiet with Date.now().
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) =>
      setTimeout(() => cb(performance.now()), 30) as unknown as number)
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
    vi.mocked(window.workspace.nudgeTerminalRepaint).mockImplementation(() => { nudgedAt = Date.now() })
    vi.mocked(window.workspace.resizeTerminal).mockImplementation((_id: string, cols: number, rows: number) => {
      calls.push(`resize:${cols}x${rows}`)
      resizedAt = Date.now()
    })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  const hiddenTruncatedPane = async () => {
    const view = renderPane(false)
    await advanceUntil(() => emit !== null, 1000)
    act(() => {
      emit!('\x1b[?1049h╭─ Claude ─╮')
      for (let i = 0; i < 6; i++) emit!('x'.repeat(64 * 1024)) // past the 256 KB cap
    })
    view.rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible />)
    await advanceUntil(() => termWrites.includes('<reset>'), 3000)
    await advanceUntil(() => nudgedAt > 0, 1000)
  }

  it('keeps a reset terminal covered until the nudge is answered 250 ms later', async () => {
    await hiddenTruncatedPane()
    await expectCoveredUntil(nudgedAt + 250)
    act(() => emit!('\x1b[2J\x1b[Hthe agent repaints'))
    await expectCoveredUntil(Date.now() + 200)
    await advanceUntil(() => curtain() === null, 3000)
  })

  it('bounds the wait: an agent that never answers the nudge is uncovered after REPAINT_WAIT_MS', async () => {
    await hiddenTruncatedPane()
    await expectCoveredUntil(nudgedAt + 2000)
    await advanceUntil(() => !covered(), 2500)
  })

  it('measures quiet from the fit resize, not the reveal, when the agent answers it late', async () => {
    const view = renderPane(false)
    await advanceUntil(() => emit !== null, 1000)
    act(() => emit!('\x1b[?1049h╭─ Claude ─╮'))
    await advance(400) // the pre-reveal paint is long quiet
    view.rerender(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible />)
    await advanceUntil(() => resizedAt > 0, 1000)
    await expectCoveredUntil(resizedAt + 330)
    act(() => emit!('\x1b[2J\x1b[Hthe agent repaints'))
    await advanceUntil(() => curtain() === null, 3000)
  })
})


describe('542 idle live remount', () => {
  it('restores the current screen within one second even when the idle agent never repaints', async () => {
    triggerResult = { fired: false }
    agentReady = { alive: true, painted: true, agentProcessAlive: true }
    // The process painted before this renderer existed. No new PTY output,
    // even after SIGWINCH: exactly the founder's idle wake-poll case.
    const current = 'Would you like me to publish the launch page?'
    ;(window.workspace as unknown as Record<string, unknown>).terminalSnapshot = vi.fn(async () => ({
      data: '\x1b[2J\x1b[H' + current, cols: 120, rows: 40,
    }))
    vi.mocked(window.workspace.readScrollback).mockImplementation(() => new Promise(() => {}))
    render(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible />)
    await waitFor(() => expect(termWrites.join('')).toContain(current), { timeout: 1000 })
    expect(window.workspace.writeTerminal).not.toHaveBeenCalled()
    expect(window.workspace.readScrollback).not.toHaveBeenCalled()
  })
})


describe('542 blank pane explains its pending ask', () => {
  afterEach(() => notificationCenter.reset())
  it('shows the last message when a pending ask has no specific detail and the terminal is empty', async () => {
    triggerResult = { fired: false }
    agentReady = { alive: true, painted: true, agentProcessAlive: true }
    ;(window.workspace as unknown as Record<string, unknown>).terminalSnapshot = vi.fn(async () => null)
    ;(window.workspace as unknown as Record<string, unknown>).agentLastMessage = vi.fn(async () => ({
      found: true, text: 'Which launch date should I use: Monday or Friday?', turnEnded: true,
    }))
    notificationCenter.record({ id: 'ask-542', createdAt: Date.now(), severity: 'info', title: 'Agent needs you', pending: true,
      source: { paneId: 'p1', tabId: 't1' }, intendedResponder: { kind: 'human', reason: 'question' },
    } as never)
    render(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible />)
    await screen.findByText('Which launch date should I use: Monday or Friday?')
    expect(window.workspace.writeTerminal).not.toHaveBeenCalled()
    expect(notificationCenter.getState().pending.some(n => n.id === 'ask-542')).toBe(true)
  })
})


it('542 snapshot handoff discards old bytes and preserves the newer suffix of an overlapping batch', async () => {
  triggerResult = { fired: false }
  agentReady = { alive: true, painted: true, agentProcessAlive: true }
  let resolve!: (value: { data: string; cols: number; rows: number; offset: number }) => void
  const snapshot = vi.fn(() => new Promise(r => { resolve = r }))
  ;(window.workspace as unknown as Record<string, unknown>).terminalSnapshot = snapshot
  render(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible />)
  await waitFor(() => expect(snapshot).toHaveBeenCalled())
  act(() => { emit?.('OLD', 100); emit?.('OLDNEW', 103) })
  await act(async () => { resolve({ data: 'CURRENT SCREEN', cols: 120, rows: 40, offset: 100 }) })
  await waitFor(() => expect(termWrites.join('')).toContain('CURRENT SCREENNEW'))
  expect(termWrites.join('')).not.toContain('OLD')
  act(() => { emit?.('OLD', 100); emit?.('LATER', 108) })
  await waitFor(() => expect(termWrites.join('')).toContain('NEWLATER'))
  expect(termWrites.join('')).not.toContain('OLD')
})


it('542 shows the pending question again if subsequent output clears the screen', async () => {
  triggerResult = { fired: false }
  agentReady = { alive: true, painted: true, agentProcessAlive: true }
  ;(window.workspace as unknown as Record<string, unknown>).terminalSnapshot = vi.fn(async () => ({ data: 'ready', cols: 120, rows: 40, offset: 0 }))
  notificationCenter.record({ id: 'clear-542', createdAt: Date.now(), severity: 'info', title: 'Choose a launch date', detail: 'Monday or Friday?', pending: true,
    source: { paneId: 'p1' }, intendedResponder: { kind: 'human', reason: 'question' },
  } as never)
  try {
    viewport.getLine = () => ({ translateToString: () => 'ready' })
    render(<TerminalPane sessionId="s1" paneId="p1" paneKind="claude" tabId="t1" visible />)
    await waitFor(() => expect(termWrites).toContain('ready'))
    await waitFor(() => expect(screen.queryByText('Monday or Friday?')).toBeNull())
    viewport.getLine = () => undefined
    act(() => emit?.('\x1b[2J', 4))
    await screen.findByText('Monday or Friday?')
    expect(window.workspace.writeTerminal).not.toHaveBeenCalled()
  } finally { notificationCenter.reset() }
})

it.each([false, true])('542 S1 handles capped busy output only when snapshot covers dropped chunks (%s)', async coversDropped => {
  triggerResult = { fired: false }
  agentReady = { alive: true, painted: true, agentProcessAlive: true }
  let resolve!: (frame: { data: string; cols: number; rows: number; offset: number }) => void
  const snapshot = vi.fn(() => new Promise(r => { resolve = r }))
  ;(window.workspace as unknown as Record<string, unknown>).terminalSnapshot = snapshot
  renderPane(true)
  await waitFor(() => expect(snapshot).toHaveBeenCalled())
  let offset = 100
  act(() => {
    for (let i = 0; i < 6; i++) {
      const chunk = '31mBROKEN_TAIL' + 'x'.repeat(64 * 1024)
      offset += chunk.length
      emit?.(chunk, offset)
    }
  })
  await act(async () => resolve({ data: 'SAFE FRAME', cols: 120, rows: 40, offset: coversDropped ? offset : 100 }))
  if (coversDropped) {
    await waitFor(() => expect(termWrites).toContain('SAFE FRAME'))
    expect(termWrites).not.toContain('<reset>')
  } else {
    await waitFor(() => expect(termWrites).toContain('<reset>'))
    expect(window.workspace.nudgeTerminalRepaint).toHaveBeenCalledWith('s1')
    expect(termWrites).not.toContain('SAFE FRAME')
    expect(curtain()).not.toBeNull()
    act(() => emit?.('\x1b[2J\x1b[HCOMPLETE REPAINT', offset + 30))
    await waitFor(() => expect(termWrites.join('')).toContain('COMPLETE REPAINT'))
  }
  expect(termWrites.join('')).not.toContain('BROKEN_TAIL')
  expect(window.workspace.writeTerminal).not.toHaveBeenCalled()
})
