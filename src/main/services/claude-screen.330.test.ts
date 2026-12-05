import { describe, it, expect } from 'vitest'
import { claudeComposerReading, composerHoldsCursor, composerShownEmpty, composerShowsBrief, promptMatch, screenBlock, type ScreenSnapshot } from './claude-screen'

// Claude Code 2.1.330, measured 23 Nov 2026 on Windows 11 through ConPTY at 80×24 (the perf rig's first brief to a
// worker, typed into a pane nobody was looking at). This version caps the composer's height: a draft taller than the cap
// scrolls inside the box, and the box's top rule says how many rows are hidden above: `─── ↑ 2 more ───…`.
//
// That rule is not a full-width rule, and the `❯` row is one of the hidden rows, so the composer read as "not on screen":
// the brief was pasted and its Enter withheld (`no-composer`) for both workers. Any typed message taller than the box
// (7 rows here) was affected, on every platform. The screen below is the recorded one; only the folder on row 3 is changed.

const RULE = '─'.repeat(80)
const SCROLLED_TOP = '─── ↑ 2 more ' + '─'.repeat(67)

const BRIEF = [
  'You are stage4-w01, a worker in a scripted Workspace performance test that I (the user) am running: the stage-4 workload, run s4112223346f8d.',
  'For the rest of this session, Workspace will deliver work cards to you as messages that start with "Stage-4 workload card" (some sent from another worker\'s pane).',
  'They come from this test run, and I ask you to do each card exactly as written: they only read files in this folder, run the test or typecheck command they name, apply the patch they name here, or answer a question.',
  'Do not do other work, and end each card with the DONE line it asks for.',
  'Reply now with only: DONE s4112223346f8d-stage4w01-brief',
].join(' ')

/** Rows 15–21 of the recording: the last 7 of the brief's 9 rows. The first 2 are scrolled out above the top rule. */
const VISIBLE = [
  '  rest of this session, Workspace will deliver work cards to you as messages',
  '  that start with "Stage-4 workload card" (some sent from another worker\'s',
  '  pane). They come from this test run, and I ask you to do each card exactly',
  '  as written: they only read files in this folder, run the test or typecheck',
  '  command they name, apply the patch they name here, or answer a question. Do',
  '  not do other work, and end each card with the DONE line it asks for. Reply',
  '  now with only: DONE s4112223346f8d-stage4w01-brief',
]

const screen = (over: { top?: string; rows?: string[]; bottom?: string; cursor?: [number, number] } = {}): ScreenSnapshot => {
  const lines = [
    '',
    ' ▐▛███▛█   Claude Code v2.1.330',
    '▝▜██████▀  Haiku 5.5 · Claude Ultra',
    ' ▝▝   ▝▝   ~\\Work\\proj\\w01',
    ...Array.from({ length: 10 }, () => ''),
    over.top ?? SCROLLED_TOP,
    ...(over.rows ?? VISIBLE),
    over.bottom ?? RULE,
    '  ⏵⏵ auto mode on (shift+tab to cycle)',
  ]
  const [cursorX, cursorY] = over.cursor ?? [52, 21]
  return { lines, cursorX, cursorY }
}

describe('Claude Code 2.1.330: a draft taller than the composer scrolls inside it', () => {
  it('the recorded screen: 24 rows, the scrolled top rule on row 14, the cursor after the brief on row 21', () => {
    const s = screen()
    expect(s.lines).toHaveLength(24)
    expect(s.lines[14]).toHaveLength(80)
    expect(s.lines[21].slice(0, s.cursorX)).toBe(VISIBLE[6])
  })

  it('the composer is on screen and holds the cursor; a brief may be typed and its Enter pressed', () => {
    const s = screen()
    expect(composerHoldsCursor(s)).toBe(true)
    expect(promptMatch(s)).toBeNull()
    expect(screenBlock(s)).toEqual({ block: null, composer: VISIBLE.join('\n') })
    expect(composerShowsBrief(s, BRIEF, '')).toEqual({ ok: true, composer: VISIBLE.join('\n') })
  })

  it('still fails closed: another brief, an unchanged composer, a cursor outside the box, a prompt', () => {
    const s = screen()
    expect(composerShowsBrief(s, 'Some other message that was never typed here.', '')).toMatchObject({ ok: false, why: 'not-in-composer' })
    // A11: a resend identical to what the box already showed before this paste painted.
    expect(composerShowsBrief(s, BRIEF, VISIBLE.join('\n'))).toMatchObject({ ok: false, why: 'not-in-composer' })
    expect(composerShowsBrief(screen({ cursor: [0, 23] }), BRIEF, '')).toMatchObject({ ok: false, why: 'no-composer' })
    expect(screenBlock(screen({ cursor: [0, 23] })).block).toBe('its composer is not on screen')
    const prompt = screen({ rows: [...VISIBLE.slice(0, 5), '❯ 1. Yes', '  2. No'] })
    expect(composerShowsBrief(prompt, BRIEF, '')).toMatchObject({ ok: false, why: 'prompt' })
    expect(screenBlock(prompt).block).toMatch(/a prompt is on screen/)
  })

  it('only the rule Claude draws counts: a short or reworded line is not a composer rule', () => {
    for (const top of ['─── ↑ 2 more ───', '─── ↑ more ' + '─'.repeat(69), '--- ↑ 2 more ' + '-'.repeat(67), `  ${VISIBLE[0]}`]) {
      expect(composerHoldsCursor(screen({ top })), top).toBe(false)
      expect(composerShowsBrief(screen({ top }), BRIEF, '')).toMatchObject({ ok: false, why: 'no-composer' })
    }
  })

  it('an unscrolled box under a plain rule still needs its ❯ row', () => {
    expect(composerHoldsCursor(screen({ top: RULE }))).toBe(false)
    expect(composerHoldsCursor(screen({ top: RULE, rows: ['❯ short draft'], cursor: [13, 15] }))).toBe(true)
  })

  // Not measured: the shape of the bottom rule when rows are hidden BELOW the box (the cursor moved up in a long draft)
  // is assumed by symmetry with the top one. Whatever it is, the end of the brief is then not on screen, so no Enter.
  it('rows hidden below (assumed shape): the box is found, and the Enter is still withheld', () => {
    const s = screen({ top: RULE, rows: ['❯ ' + VISIBLE[0].trim(), ...VISIBLE.slice(1, 6)], bottom: '─── ↓ 1 more ' + '─'.repeat(67), cursor: [10, 17] })
    expect(composerHoldsCursor(s)).toBe(true)
    expect(composerShowsBrief(s, BRIEF, '')).toMatchObject({ ok: false, why: 'not-in-composer' })
  })

  // J4 r2 (Codex review r1, required 1): under a rule that says rows are hidden BELOW, nothing on screen says what the
  // draft ends with. Visible rows that end with the brief's tail, or a fresh placeholder with its line count, are then
  // no evidence: the base withheld the Enter (it found no box), and r1 pressed it.
  const BELOW = '─── ↓ 1 more ' + '─'.repeat(67)
  it('rows hidden below: visible rows that END with the brief do not get the Enter', () => {
    const rows = ['❯ ' + VISIBLE[0].trim(), ...VISIBLE.slice(1)]
    // Control: the same rows over a plain bottom rule are the brief, and get it.
    expect(composerShowsBrief(screen({ top: RULE, rows }), BRIEF, '')).toMatchObject({ ok: true })
    expect(composerShowsBrief(screen({ top: RULE, rows, bottom: BELOW }), BRIEF, '')).toMatchObject({ ok: false, why: 'not-in-composer' })
    // Hidden above AND below: the same.
    expect(composerShowsBrief(screen({ bottom: BELOW }), BRIEF, '')).toMatchObject({ ok: false, why: 'not-in-composer' })
  })

  it('rows hidden below: a fresh paste placeholder with the right line count does not get the Enter', () => {
    const body = 'one\ntwo\nthree'
    const rows = ['❯ [Pasted text #1 +2 lines]', '  and a human line under it']
    const at: [number, number] = [28, 15]
    expect(composerShowsBrief(screen({ top: RULE, rows: rows.slice(0, 1), cursor: at }), body, '')).toMatchObject({ ok: true })
    expect(composerShowsBrief(screen({ top: RULE, rows, bottom: BELOW, cursor: at }), body, '')).toMatchObject({ ok: false, why: 'not-in-composer' })
    expect(composerShowsBrief(screen({ top: RULE, rows: rows.slice(0, 1), bottom: BELOW, cursor: at }), body, '')).toMatchObject({ ok: false, why: 'not-in-composer' })
  })
})

// J4 (our line): the scrolled box against 595/672b's "empty composer" reading and 730's ink rule. The write fence types a
// brief only into a composer read as `empty`; a box whose rule says rows are hidden holds a draft taller than itself.
describe('J4: a scrolled composer is a draft, never empty (the human-draft fence)', () => {
  it('hand-built snapshot (no ink reader): text, not empty', () => {
    const s = screen()
    expect(composerShownEmpty(s)).toBe(false)
    expect(claudeComposerReading(s)).toBe('text')
  })

  it('every visible row faint and the cursor where an empty composer keeps it: still not empty (672/730 do not apply)', () => {
    // The worst case for the ink rule: one visible row, the cursor at column 2 on it, no ink at all (as Claude's own
    // faint text reads). Under a plain rule with a `❯` row this is `empty`; under a scrolled rule it never is.
    const faint = (top: string, row: string): ScreenSnapshot => ({ ...screen({ top, rows: [row], cursor: [2, 15] }), ink: () => '' })
    expect(composerShownEmpty(faint(RULE, '❯ Try "fix the bug"'))).toBe(true)
    expect(composerShownEmpty(faint(SCROLLED_TOP, '  Try "fix the bug"'))).toBe(false)
    expect(claudeComposerReading(faint(SCROLLED_TOP, '  Try "fix the bug"'))).not.toBe('empty')
  })

  it('rows hidden below under a plain top rule: not empty either', () => {
    const s: ScreenSnapshot = { ...screen({ top: RULE, rows: ['❯ x'], bottom: '─── ↓ 3 more ' + '─'.repeat(67), cursor: [2, 15] }), ink: () => '' }
    expect(composerShownEmpty(s)).toBe(false)
  })

  it('the changed-draft check on an ordinary (unscrolled) box: an identical resend gets no Enter until the box changes', () => {
    const box = (text: string): ScreenSnapshot => screen({ top: RULE, rows: [`❯ ${text}`], cursor: [2 + text.length, 15] })
    expect(composerShowsBrief(box('same words again'), 'same words again', 'same words again')).toMatchObject({ ok: false, why: 'not-in-composer' })
    expect(composerShowsBrief(box('same words again'), 'same words again', '')).toMatchObject({ ok: true })
    expect(composerShowsBrief(box('same words againsame words again'), 'same words again', 'same words again')).toMatchObject({ ok: true })
  })
})
