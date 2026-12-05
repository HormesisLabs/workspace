import { describe, it, expect } from 'vitest'
import { scrubTerminalQueries } from './terminal-queries'

describe('scrubTerminalQueries', () => {
  it('strips DA1/DA2/DA3 queries (the fubared-pane culprit)', () => {
    expect(scrubTerminalQueries('a\x1b[cb')).toBe('ab')
    expect(scrubTerminalQueries('a\x1b[0cb')).toBe('ab')
    expect(scrubTerminalQueries('a\x1b[>cb')).toBe('ab')
    expect(scrubTerminalQueries('a\x1b[>0cb')).toBe('ab')
    expect(scrubTerminalQueries('a\x1b[=cb')).toBe('ab')
  })

  it('strips DSR / cursor-position queries', () => {
    expect(scrubTerminalQueries('x\x1b[5ny')).toBe('xy')
    expect(scrubTerminalQueries('x\x1b[6ny')).toBe('xy')
    expect(scrubTerminalQueries('x\x1b[?6ny')).toBe('xy')
  })

  it('strips window-op reports and DECRQM', () => {
    expect(scrubTerminalQueries('x\x1b[14ty')).toBe('xy')
    expect(scrubTerminalQueries('x\x1b[18ty')).toBe('xy')
    expect(scrubTerminalQueries('x\x1b[?2026$py')).toBe('xy')
  })

  it('strips XTVERSION and kitty keyboard query', () => {
    expect(scrubTerminalQueries('x\x1b[>qy')).toBe('xy')
    expect(scrubTerminalQueries('x\x1b[>0qy')).toBe('xy')
    expect(scrubTerminalQueries('x\x1b[?uy')).toBe('xy')
  })

  it('strips XTGETTCAP / DECRQSS DCS queries', () => {
    expect(scrubTerminalQueries('x\x1bP+q544e\x1b\\y')).toBe('xy')
    expect(scrubTerminalQueries('x\x1bP$qm\x1b\\y')).toBe('xy')
  })

  it("strips OSC color queries (claude's theme probe)", () => {
    expect(scrubTerminalQueries('x\x1b]10;?\x07y')).toBe('xy')
    expect(scrubTerminalQueries('x\x1b]11;?\x1b\\y')).toBe('xy')
  })

  it('preserves ordinary content: colors, cursor moves, OSC titles, text', () => {
    const content =
      '\x1b[31mred\x1b[0m \x1b[2;5H moved \x1b[K cleared ' +
      '\x1b]0;my title\x07 plain text with ; semicolons c and n letters'
    expect(scrubTerminalQueries(content)).toBe(content)
  })

  it('strips OSC 4 palette queries but preserves palette SETs', () => {
    expect(scrubTerminalQueries('x\x1b]4;5;?\x07y')).toBe('xy')
    expect(scrubTerminalQueries('x\x1b]4;1;?;2;?\x1b\\y')).toBe('xy')
    const set = '\x1b]4;5;#ff8800\x07'
    expect(scrubTerminalQueries(set)).toBe(set)
  })

  it('preserves color SET (non-query) OSC sequences', () => {
    const set = '\x1b]11;#1e1e2e\x07'
    expect(scrubTerminalQueries(set)).toBe(set)
  })

  it('regression: a journal with a replayed DA query loses ONLY the query', () => {
    // The real incident: claude's recorded DA query, replayed into xterm,
    // made xterm answer `ESC[?62;4;9;22c` into a bare shell whose line
    // buffer then read `62;4;9;22cCOLORFGBG=…` → zsh: command not found: 62.
    const journal = 'boot output\x1b[c\x1b[6nmore output'
    expect(scrubTerminalQueries(journal)).toBe('boot outputmore output')
  })
})

/**
 * Modes that make the TERMINAL write into the pty on its own. These are not
 * queries, so the original patterns never caught them — but they cause the same
 * failure by a slower route: a query is answered once, a mode stays armed and
 * injects bytes on every focus change or mouse move.
 *
 * Observed: a replay re-armed focus reporting, xterm wrote ESC[I into a bare
 * shell waiting for its deferred `claude --resume`, and the focus event ate the
 * command's first character — `zsh: command not found: laude`.
 */
describe('input-generating modes', () => {
  it('strips focus reporting, which ate a resume command in the wild', () => {
    const journal = 'boot\x1b[?1004hmore'
    expect(scrubTerminalQueries(journal)).toBe('bootmore')
  })

  it('strips every mouse-tracking mode and encoding', () => {
    for (const mode of ['9', '1000', '1002', '1003', '1005', '1006', '1015', '1016']) {
      expect(scrubTerminalQueries(`a\x1b[?${mode}hb`)).toBe('ab')
    }
  })

  it('KEEPS the reset forms — turning a mode off is always safe', () => {
    // If the old session ended by disabling these, replaying that is wanted:
    // it leaves the new pty in the quiet state.
    const off = '\x1b[?1004l\x1b[?1000l\x1b[?1006l'
    expect(scrubTerminalQueries(`a${off}b`)).toBe(`a${off}b`)
  })

  it('leaves unrelated private modes alone', () => {
    // Bracketed paste and alt-screen switching are rendering/behaviour modes
    // the replay legitimately carries; only unsolicited-input modes are ours
    // to remove.
    const keep = '\x1b[?2004h\x1b[?1049h\x1b[?25l'
    expect(scrubTerminalQueries(`a${keep}b`)).toBe(`a${keep}b`)
  })
})
