import { describe, it, expect } from 'vitest'
import { PROMPT_LINE_MAX, promptMatch, promptOnScreen, screenBlock, type ScreenSnapshot } from './claude-screen'
import { MEASURED, type MeasuredScreen } from './claude-screen.fixtures'

// 287: the BirdBite BigLead pane sat 10+ minutes behind "answer a prompt" with its turn ended and no prompt up. Its
// screen could not be captured, so the rules are NOT changed here; instead promptMatch names the rule and the one row
// that held a pane (shown in workspace.agents.inbox and on the chip). These pin that diagnostic on every measured 278
// prompt, and on the three candidate shapes of the false hold, so the one the next live hold names is a one-line change.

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
/** The measured idle screen after a finished turn (2.1.286), with `extra` rows written into its transcript area. */
const idleWith = (extra: Record<number, string>, cursor?: [number, number]): ScreenSnapshot => {
  const m = MEASURED['2.1.286 bash after-turn']
  return snap({ ...m, cursor: cursor ?? m.cursor, lines: { ...m.lines, ...extra } })
}
/** A finished long report like BigLead's: numbered and bold lists, quoted text, ending at "Tonight: …". */
const REPORT: Record<number, string> = {
  12: '⏺ #581 status, in order:',
  13: '  1. **Hotfix** committed on hotfix/581 (47a13138), not pushed.',
  14: '  2. **Prod dry run** matches the plan.',
  15: '  3. Suite queued — the machine is busy.',
  16: '  - **Risk:** the eBay issuer join changes for new fetches.',
  17: '  > "ship once 0 new failures"',
  18: '  Tonight: run the suite, then ask the founder for GO.',
}

describe('287 · promptMatch names the rule and the row (rules unchanged from 278 r3b)', () => {
  for (const v of ['2.1.286', '2.1.285']) {
    it.each(['bash', 'write', 'edit', 'webfetch', 'mcp', 'ask', 'plan'])(`${v} %s prompt: still a prompt, with its rule and row`, (kind) => {
      const s = screen(`${v} ${kind} prompt-up(true)`)
      const m = promptMatch(s)
      expect(m).not.toBeNull()
      expect(['select', 'footer', 'question-no-composer', 'question-below-composer']).toContain(m!.rule)
      expect(s.lines.map((l) => l.trim())).toContain(m!.line)
      expect(promptOnScreen(s)).toBe(m!.line)
    })
  }

  it('a measured Bash prompt is named by its first matching row: the question, with no composer box around the cursor', () => {
    expect(promptMatch(screen('2.1.286 bash prompt-up(true)'))).toEqual({ rule: 'question-no-composer', line: 'Do you want to proceed?' })
  })

  it('AskUserQuestion is named by its select row', () => {
    expect(promptMatch(screen('2.1.286 ask prompt-up(true)'))).toMatchObject({ rule: 'select', line: expect.stringMatching(/^❯ 1\. /) })
  })

  it('the idle composer after a turn is no prompt', () => {
    expect(promptMatch(screen('2.1.286 bash after-turn'))).toBeNull()
    expect(promptMatch(screen('2.1.285 edit after-turn'))).toBeNull()
  })

  it('the row is cut to PROMPT_LINE_MAX characters', () => {
    const long = `❯ 1. ${'x'.repeat(300)}`
    const m = promptMatch(idleWith({ 12: long }))
    expect(m).toMatchObject({ rule: 'select' })
    expect(m!.line).toHaveLength(PROMPT_LINE_MAX)
    expect(long.startsWith(m!.line)).toBe(true)
  })
})

describe('287 · a finished long report with numbered, bold and quoted lists is NOT a prompt', () => {
  it('numbered markdown lists render without ❯, so they never read as a select', () => {
    const s = idleWith(REPORT)
    expect(promptMatch(s)).toBeNull()
    expect(screenBlock(s).block).toBeNull()
  })
})

// The three candidate shapes from FINDINGS.md §1. Today each still holds (fail-closed), and the diagnostic names it.
// When a live hold reports one of these rules and rows, flip that one expectation and narrow that one rule.
describe('287 · candidate false-hold shapes: each is held today, and named', () => {
  it('A · select: a transcript line that starts "❯ 1." (the founder\'s own numbered message) on the idle screen', () => {
    const s = idleWith({ ...REPORT, 20: '❯ 1. ship the hotfix 2. then the suite' })
    expect(promptMatch(s)).toEqual({ rule: 'select', line: '❯ 1. ship the hotfix 2. then the suite' })
  })

  it('B · question-no-composer: no composer box holds the cursor, and the report has a "Do you want to …?" line', () => {
    // The cursor parked outside the box (here: on the report) — findComposer then finds no composer.
    const s = idleWith({ ...REPORT, 19: 'Do you want to ship it tonight?' }, [0, 19])
    expect(promptMatch(s)).toEqual({ rule: 'question-no-composer', line: 'Do you want to ship it tonight?' })
    // The same report with the cursor in the composer is no prompt (r3b F1).
    expect(promptMatch(idleWith({ ...REPORT, 19: 'Do you want to ship it tonight?' }))).toBeNull()
  })

  it('B′ · question-no-composer: the composer\'s top rule carries text, so no box is found', () => {
    const top = MEASURED['2.1.286 bash after-turn'].lines[35]
    const s = idleWith({ ...REPORT, 19: 'Would you like to proceed?', 35: `── label ${top.slice(10)}` })
    expect(promptMatch(s)).toEqual({ rule: 'question-no-composer', line: 'Would you like to proceed?' })
  })

  it('C · footer: a report line that starts "Esc to cancel"', () => {
    const s = idleWith({ ...REPORT, 19: 'Esc to cancel the run if it stalls past midnight.' })
    expect(promptMatch(s)).toEqual({ rule: 'footer', line: 'Esc to cancel the run if it stalls past midnight.' })
  })
})
