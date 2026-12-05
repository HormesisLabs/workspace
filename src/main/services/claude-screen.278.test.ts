import { describe, it, expect } from 'vitest'
import { PaneScreen, composerShowsBrief, promptOnScreen, screenBlock, type ScreenSnapshot } from './claude-screen'
import { MEASURED, type MeasuredScreen } from './claude-screen.fixtures'

// 278 r3: the Enter after a brief needs POSITIVE evidence on Claude's screen. These run the rule against screens measured
// with real claude 2.1.286 and 2.1.285 (claude-screen.fixtures.ts), for every prompt type r2 got wrong or never saw.

const snap = (m: MeasuredScreen): ScreenSnapshot => ({
  lines: Array.from({ length: m.rows }, (_, y) => m.lines[y] ?? ''),
  cursorX: m.cursor[0],
  cursorY: m.cursor[1],
})
const screen = (key: string): ScreenSnapshot => {
  const m = MEASURED[key]
  if (!m) throw new Error(`no measured screen "${key}"`)
  return snap(m)
}
const BRIEF = 'Reply with the single word three. Do not use any tools.'
const PROMPTS = ['bash', 'write', 'edit', 'webfetch', 'mcp', 'ask', 'plan']

describe('278 r3 · composerShowsBrief on measured Claude screens', () => {
  for (const v of ['2.1.286', '2.1.285']) {
    it.each(PROMPTS)(`${v} %s prompt up: a prompt, never an Enter (and nothing may be typed)`, (kind) => {
      const s = screen(`${v} ${kind} prompt-up(true)`)
      expect(composerShowsBrief(s, BRIEF, '')).toMatchObject({ ok: false, why: 'prompt' })
      expect(screenBlock(s).block).toMatch(/a prompt is on screen/)
      expect(promptOnScreen(s)).not.toBeNull()
    })

    it.each(['bash', 'ask', 'plan'])(`${v} %s prompt with our brief pasted into it: still a prompt`, (kind) => {
      expect(composerShowsBrief(screen(`${v} ${kind} prompt+paste`), BRIEF, '')).toMatchObject({ ok: false, why: 'prompt' })
    })
  }

  it('2.1.286 / 2.1.285: the composer showing the short brief we pasted is the evidence', () => {
    for (const key of ['2.1.286 bash pasted-short', '2.1.285 edit pasted-short']) {
      expect(composerShowsBrief(screen(key), 'Reply with the single word ok. Do not use any tools.', '')).toMatchObject({ ok: true })
    }
  })

  it('a multi-line or long paste: one more "[Pasted text #N" than before typing is the evidence', () => {
    for (const key of ['2.1.286 bash pasted-multiline', '2.1.285 edit pasted-multiline']) {
      expect(composerShowsBrief(screen(key), 'line one of a long brief\nline two\nline three\nline four', ' ')).toMatchObject({ ok: true })
      // The same placeholder already there before typing proves nothing about this brief.
      expect(composerShowsBrief(screen(key), 'line one of a long brief\nline two\nline three\nline four', ' [Pasted text #1 +3 lines]')).toMatchObject({ ok: false, why: 'not-in-composer' })
    }
    const long = 'long '.repeat(400) + 'TAILEND'
    const before = ' xxxxxxxxxx lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit\n  amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet'
    expect(composerShowsBrief(screen('2.1.286 paste pasted-2000-single'), long, before)).toMatchObject({ ok: true })
  })

  it('a wrapped single-line paste: its tail before the cursor is the evidence', () => {
    const body = 'xxxxxxxxxx ' + 'lorem ipsum dolor sit amet '.repeat(12)
    expect(composerShowsBrief(screen('2.1.286 paste pasted-330-single'), body, '')).toMatchObject({ ok: true })
  })

  it('a busy Claude (its spinner up) with the brief in the composer may take the Enter: it queues the message', () => {
    expect(composerShowsBrief(screen('2.1.286 paste busy+paste'), 'Reply with the single word three.', '')).toMatchObject({ ok: true })
  })

  it('a composer that does not show the brief (not painted yet, or the paste went elsewhere) is doubt: no Enter', () => {
    // 2.1.285 at load 36: 600 ms after the paste the composer still showed its placeholder hint.
    expect(composerShowsBrief(screen('2.1.285 write pasted-short'), 'Reply with the single word ok. Do not use any tools.', '')).toMatchObject({ ok: false, why: 'not-in-composer' })
    for (const key of ['2.1.286 bash after-turn', '2.1.286 bash after-esc', '2.1.285 edit after-esc', '2.1.286 paste busy+paste+enter']) {
      expect(composerShowsBrief(screen(key), BRIEF, '')).toMatchObject({ ok: false, why: 'not-in-composer' })
    }
  })

  it('a composer box that does not hold the cursor, or no box at all, is not evidence', () => {
    const s = screen('2.1.286 bash pasted-short')
    expect(composerShowsBrief({ ...s, cursorY: 10 }, 'Reply with the single word ok. Do not use any tools.', '')).toMatchObject({ ok: false, why: 'no-composer' })
    expect(composerShowsBrief(null, BRIEF, '')).toMatchObject({ ok: false, why: 'no-composer' })
    expect(composerShowsBrief({ lines: Array(40).fill(''), cursorX: 0, cursorY: 0 }, BRIEF, '')).toMatchObject({ ok: false, why: 'no-composer' })
  })

  it('AskUserQuestion draws its own pair of rules around its select (cursor inside): never read as the composer', () => {
    const s = screen('2.1.286 ask prompt-up(true)')
    const withoutSelectCheck = { ...s, lines: s.lines.map((l) => l.replace(/^❯ 1\./, '❯ x.').replace(/^Enter to select/, '')) }
    expect(composerShowsBrief(withoutSelectCheck, 'Yes, create it', '')).toMatchObject({ ok: false, why: 'no-composer' })
  })

  it('the idle composer before typing is ready to type into; a prompt screen is not', () => {
    expect(screenBlock(screen('2.1.286 bash idle-start'))).toEqual({ block: null, composer: expect.stringContaining('Try "') })
    expect(screenBlock(screen('2.1.285 edit after-turn'))).toEqual({ block: null, composer: '' })
    expect(screenBlock(null).block).toBe('nothing drawn yet')
  })
})

describe('278 r3 · PaneScreen mirrors the bytes, so a redraw after the footer cannot hide a live prompt', () => {
  const RULE = '─'.repeat(60)
  const at = (row: number, text: string): string => `\x1b[${row + 1};1H\x1b[2K${text}`
  const composer = (text: string): string => at(20, RULE) + at(21, `❯ ${text}`) + at(22, RULE) + at(24, '  ⏸ manual mode on') + `\x1b[22;${3 + text.length}H`
  const bashPrompt = at(8, '⏺ Bash(touch /tmp/hw278/marker.txt)') + at(10, RULE) + at(11, ' Bash command') + at(13, ' touch /tmp/hw278/marker.txt')
    + at(15, ' Do you want to proceed?') + at(16, ' ❯ 1. Yes') + at(17, '   2. Yes, and always allow access') + at(18, '   3. No') + at(20, ' Esc to cancel · Tab to amend')
    + '\x1b[21;1H\x1b[0J\x1b[17;2H'

  it('a live Bash prompt whose ⏺ blinks (redrawn after its footer, r2 F1) is still a prompt', async () => {
    const pane = new PaneScreen(80, 26)
    pane.feed('\x1b[?1049h\x1b[2J' + composer('') + bashPrompt)
    for (let i = 0; i < 4; i++) pane.feed(`\x1b7\x1b[9;1H${i % 2 ? '⏺' : ' '}\x1b8`)
    const s = await pane.read()
    expect(composerShowsBrief(s, BRIEF, '')).toMatchObject({ ok: false, why: 'prompt' })
    pane.dispose()
  })

  it('the composer redrawn with our paste is read back with the cursor in it', async () => {
    const pane = new PaneScreen(80, 26)
    pane.feed('\x1b[?1049h\x1b[2J' + composer(''))
    const before = screenBlock(await pane.read())
    expect(before.block).toBeNull()
    pane.feed(composer(BRIEF))
    expect(composerShowsBrief(await pane.read(), BRIEF, before.composer)).toMatchObject({ ok: true })
    pane.resize(100, 30)
    pane.dispose()
  })
})

describe('278 r3b · a question sentence in prose is not a prompt while the composer holds the cursor (r3 F1)', () => {
  // The verifier's two screens (verifier-r3/claude-screen-liveness.verify.test.ts): an idle Claude whose TRANSCRIPT, or
  // our own brief in its composer, holds a "Do you want to …?" line. Both parked every brief for good in r3.
  const R = '─'.repeat(80)
  const at = (row: number, t: string): string => `\x1b[${row + 1};1H\x1b[2K${t}`

  it.each(['Do you want to keep the blue color?', 'Shall we continue? Would you like to proceed?'])(
    'idle composer, "%s" in the transcript above it: composer, not prompt', async (line) => {
      const p = new PaneScreen(80, 24)
      p.feed('\x1b[2J' + at(10, '⏺ The blue color is applied.') + at(12, `  ${line}`) + at(18, R) + at(19, '❯ ') + at(20, R) + '\x1b[20;3H')
      const s = await p.read()
      expect(promptOnScreen(s)).toBeNull()
      expect(screenBlock(s).block).toBeNull()
      p.dispose()
    })

  it('a brief with that line, pasted into the idle composer: the Enter has its evidence', async () => {
    const p = new PaneScreen(80, 24)
    p.feed('\x1b[2J' + at(16, R) + at(17, '❯ Please check this.') + at(18, '  Do you want to proceed with X?') + at(19, R) + '\x1b[19;33H')
    const s = await p.read()
    expect(promptOnScreen(s)).toBeNull()
    expect(composerShowsBrief(s, 'Please check this.\nDo you want to proceed with X?', '')).toMatchObject({ ok: true })
    p.dispose()
  })

  it('still fail-closed: the question with no composer holding the cursor, or below the composer, reads as a prompt', async () => {
    const p = new PaneScreen(80, 24)
    p.feed('\x1b[2J' + at(10, '⏺ Bash(touch x)') + at(12, ' Do you want to proceed?') + '\x1b[13;2H')
    expect(promptOnScreen(await p.read())).toBe('Do you want to proceed?')
    p.feed('\x1b[2J' + at(10, R) + at(11, '❯ ') + at(12, R) + at(14, ' Would you like to proceed?') + '\x1b[12;3H')
    const s = await p.read()
    expect(promptOnScreen(s)).toBe('Would you like to proceed?')
    expect(composerShowsBrief(s, 'x', '')).toMatchObject({ ok: false, why: 'prompt' })
    p.dispose()
  })

  it('a numbered select or a footer still reads as a prompt on any row, even inside or above the composer box', async () => {
    const p = new PaneScreen(80, 24)
    p.feed('\x1b[2J' + at(8, ' Esc to cancel · Tab to amend') + at(18, R) + at(19, '❯ ') + at(20, R) + '\x1b[20;3H')
    expect(promptOnScreen(await p.read())).toMatch(/^Esc to cancel/)
    p.feed('\x1b[2J' + at(16, R) + at(17, '❯ 1. Yes') + at(18, R) + '\x1b[18;9H')
    expect(promptOnScreen(await p.read())).toBe('❯ 1. Yes')
    p.dispose()
  })
})
