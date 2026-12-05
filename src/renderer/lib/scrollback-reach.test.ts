import { Terminal } from '@xterm/headless'
import { describe, expect, it } from 'vitest'
import {
  JOURNAL_HINT_PX,
  historyLivesInJournalOnly,
  reachableLiveLines,
  shouldOfferJournal,
} from './scrollback-reach'

/**
 * The scrollback boundary, pinned against the REAL terminal engine.
 *
 * "I can't scroll back far" has now been reported three times (#95), and twice
 * the answer was a bigger constant: the journal cap went 2 MB → 8 MB → a
 * 2-128 MB setting, and the founder still could not scroll back. So this file
 * does not assert anything about MB. It drives xterm 5.5.0 — the same engine
 * and the same options the pane constructs — and asserts where the history
 * actually stops.
 *
 * The finding these tests exist to hold in place: an agent pane's live buffer
 * is not capped LATE, it is empty. Claude paints on the alternate screen, the
 * alternate screen has no scrollback, and no scrollback/retention number
 * changes that. Anyone tempted to raise a constant for this symptom should
 * make `alt-screen output leaves nothing to scroll back to` fail first — it
 * won't, because the constant was never the boundary.
 */

const COLS = 120
const ROWS = 40
/** Exactly what TerminalPane passes to `new Terminal` for this concern. */
const PANE_OPTS = { cols: COLS, rows: ROWS, scrollback: 100_000, allowProposedApi: true }

function feed(term: Terminal, data: string): Promise<void> {
  return new Promise((resolve) => term.write(data, resolve))
}

/** A claude-shaped frame: absolute cursor addressing, no newlines, ending with
 *  a bare CR. Measured on real journals — 16.4 MB of this contained 46 newlines
 *  and 165,682 bare carriage returns. */
function altScreenFrame(n: number): string {
  let out = '\x1b[H'
  for (let row = 1; row <= ROWS; row++) {
    out += `\x1b[${row};1H\x1b[K frame ${n} row ${row} `
  }
  return `${out}\r`
}

// 30s for the whole block: every test here drives a REAL headless xterm through
// thousands of writes, which is the point — these numbers are measured, not
// quoted from documentation. They run in a few seconds idle, i.e. close enough
// to vitest's 5s default that they failed whenever the machine was busy. On
// this workspace the machine is always busy, and a suite that passes only on an
// idle laptop cannot gate a commit.
describe('scrollback boundary — measured against xterm 5.5.0', { timeout: 30_000 }, () => {
  it('alt-screen output leaves nothing to scroll back to, however much of it there is', async () => {
    const term = new Terminal(PANE_OPTS)
    // A shell prompt, then claude takes the screen — the real opening sequence.
    await feed(term, 'alexis@mac ~ % claude\r\n')
    await feed(term, '\x1b[?1049h\x1b[2J\x1b[H\x1b[?1000h\x1b[?1002h\x1b[?1003h')
    for (let i = 0; i < 2_000; i++) await feed(term, altScreenFrame(i))

    expect(term.buffer.active.type).toBe('alternate')
    // THE BOUNDARY. Not "small" — zero. The alt buffer is one viewport and
    // xterm's `scrollback` option does not apply to it.
    expect(term.buffer.active.length).toBe(ROWS)
    expect(
      reachableLiveLines({
        bufferKind: term.buffer.active.type,
        bufferLength: term.buffer.active.length,
        rows: term.rows,
      }),
    ).toBe(0)
    term.dispose()
  })

  it('raising the scrollback cap does not move that boundary by a single line', async () => {
    const reach = async (scrollback: number) => {
      const term = new Terminal({ ...PANE_OPTS, scrollback })
      await feed(term, '\x1b[?1049h\x1b[2J\x1b[H')
      for (let i = 0; i < 500; i++) await feed(term, altScreenFrame(i))
      const lines = reachableLiveLines({
        bufferKind: term.buffer.active.type,
        bufferLength: term.buffer.active.length,
        rows: term.rows,
      })
      term.dispose()
      return lines
    }
    // 10x the pane's cap, and 10x again. This is the assertion that makes
    // "just raise the number" visibly useless for an agent pane.
    expect(await reach(100_000)).toBe(0)
    expect(await reach(1_000_000)).toBe(0)
  })

  it('the 100k line cap is real, but it binds NORMAL-buffer panes (shells) only', async () => {
    const term = new Terminal({ ...PANE_OPTS, scrollback: 1_000 })
    for (let i = 0; i < 3_000; i++) await feed(term, `line ${i}\r\n`)
    expect(term.buffer.active.type).toBe('normal')
    // cap + viewport — where a shell pane's history genuinely stops.
    expect(term.buffer.active.length).toBe(1_000 + ROWS)
    expect(
      reachableLiveLines({
        bufferKind: 'normal',
        bufferLength: term.buffer.active.length,
        rows: term.rows,
      }),
    ).toBe(1_000)
    term.dispose()
  })

  it('leaving the alt screen restores the normal buffer, and the reach with it', async () => {
    const term = new Terminal(PANE_OPTS)
    for (let i = 0; i < 200; i++) await feed(term, `shell line ${i}\r\n`)
    await feed(term, '\x1b[?1049h\x1b[2J\x1b[H')
    for (let i = 0; i < 200; i++) await feed(term, altScreenFrame(i))
    expect(reachableLiveLines({
      bufferKind: term.buffer.active.type,
      bufferLength: term.buffer.active.length,
      rows: term.rows,
    })).toBe(0)

    await feed(term, '\x1b[?1049l')
    expect(term.buffer.active.type).toBe('normal')
    // The pre-alt history was never lost — it was only unreachable while the
    // agent held the screen. Which is exactly why the journal overlay is the
    // answer for a LIVE agent pane rather than a bigger buffer.
    // 201 = the 200 written lines + the cursor's own line; xterm stops padding
    // the viewport once there is scrollback behind it.
    expect(term.buffer.active.length).toBe(201)
    expect(
      reachableLiveLines({
        bufferKind: term.buffer.active.type,
        bufferLength: term.buffer.active.length,
        rows: term.rows,
      }),
    ).toBe(161)
    term.dispose()
  })
})

describe('offering the journal', () => {
  const alt = { bufferKind: 'alternate' as const, bufferLength: 40, rows: 40 }
  const scrollableShell = { bufferKind: 'normal' as const, bufferLength: 900, rows: 40 }
  const freshShell = { bufferKind: 'normal' as const, bufferLength: 12, rows: 40 }

  it('knows which panes have history only in the journal', () => {
    expect(historyLivesInJournalOnly(alt)).toBe(true)
    expect(historyLivesInJournalOnly(freshShell)).toBe(true)
    expect(historyLivesInJournalOnly(scrollableShell)).toBe(false)
  })

  it('offers after a deliberate pull, never on a flick', () => {
    const base = { state: alt, hasJournal: true, alreadyOffered: false }
    expect(shouldOfferJournal({ ...base, gestureUpPx: JOURNAL_HINT_PX - 1 })).toBe(false)
    expect(shouldOfferJournal({ ...base, gestureUpPx: JOURNAL_HINT_PX })).toBe(true)
  })

  it('stays quiet where it would be noise or a lie', () => {
    const pull = { gestureUpPx: JOURNAL_HINT_PX * 3, hasJournal: true, alreadyOffered: false }
    // The pane can still scroll itself — let it.
    expect(shouldOfferJournal({ ...pull, state: scrollableShell })).toBe(false)
    // Ad-hoc pane: no paneId, no journal, nothing to open.
    expect(shouldOfferJournal({ ...pull, state: alt, hasJournal: false })).toBe(false)
    // Already showing — don't re-fire on every wheel tick.
    expect(shouldOfferJournal({ ...pull, state: alt, alreadyOffered: true })).toBe(false)
  })
})
