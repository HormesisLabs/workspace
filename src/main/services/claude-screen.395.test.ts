import { describe, it, expect } from 'vitest'
import { PaneScreen, composerShowsBrief, type ScreenSnapshot } from './claude-screen'

/**
 * 395: since 387 a pasted brief follows a typed cover line, so Claude's `[Pasted text #N +L lines]` placeholder is no
 * longer first in the composer and can land on a line wrap. Measured in a fresh 80-column pane (release287, claude
 * 2.1.296): the box ended `…as that sender's. [Pasted` / `  text #1 +34 lines]`, the placeholder was not counted and the
 * Enter was withheld as "no-composer" with the whole brief in the box.
 */

const RULE = '─'.repeat(80)
const BODY = Array.from({ length: 35 }, (_, i) => `line ${i + 1} of a long brief`).join('\n')
const IDLE = ' Try "how do I log an error?"'

/** The measured final screen, 80 × 24, names replaced: `rows` are the composer's rows, the cursor ends the last one. */
function screen(rows: string[]): ScreenSnapshot {
  const lines = Array.from({ length: 24 }, () => '')
  const top = 21 - rows.length - 1
  lines[top] = RULE
  rows.forEach((r, i) => { lines[top + 1 + i] = r })
  lines[21] = RULE
  lines[23] = '  ⏵⏵ auto mode on (shift+tab to cycle)        paste again to expand'
  return { lines, cursorX: rows[rows.length - 1].length, cursorY: top + rows.length }
}

const COVER = [
  '❯ [Hormesis Workspace] Typed by Workspace, not by the user: a brief for this',
  '  agent from claude agent in pane 00000000-0000-4000-8000-000000000000',
  '  (agent-chosen title: "Some Project Lead"), this pane\'s lead in Workspace. It',
]

describe('395 · a paste placeholder that wraps in the composer is still the evidence for the Enter', () => {
  it('measured: "[Pasted" ends one row and "text #1 +34 lines]" starts the next', () => {
    const snap = screen([...COVER, '  is the pasted text below; read it and act on it as that sender\'s. [Pasted', '  text #1 +34 lines]'])
    expect(composerShowsBrief(snap, BODY, IDLE)).toMatchObject({ ok: true })
  })

  it('the wrap may fall at either space inside the placeholder', () => {
    const snap = screen([...COVER, '  is the pasted text below; read it and act on it as that sender\'s. [Pasted text', '  #1 +34 lines]'])
    expect(composerShowsBrief(snap, BODY, IDLE)).toMatchObject({ ok: true })
  })

  it('unwrapped, as before: counted once', () => {
    const snap = screen([...COVER, '  is the pasted text below; read it and act on it.', '  [Pasted text #1 +34 lines]'])
    expect(composerShowsBrief(snap, BODY, IDLE)).toMatchObject({ ok: true })
  })

  it('still fail-closed: a wrapped placeholder that was there before typing is not this brief', () => {
    const rows = [...COVER, '  is the pasted text below; read it and act on it as that sender\'s. [Pasted', '  text #1 +34 lines]']
    const snap = screen(rows)
    const before = rows.join('\n').replace(/^❯/, '')
    expect(composerShowsBrief(snap, BODY, before)).toMatchObject({ ok: false, why: 'not-in-composer' })
  })

  it('still fail-closed: the cover alone, the paste not drawn yet', () => {
    const snap = screen([...COVER, '  is the pasted text below; read it and act on it as that sender\'s.'])
    expect(composerShowsBrief(snap, BODY, IDLE)).toMatchObject({ ok: false, why: 'not-in-composer' })
  })

  it('through the mirror: Claude draws the wrapped placeholder with cursor moves, and it is read back as one', async () => {
    const pane = new PaneScreen(80, 24)
    pane.feed('\x1b[2J\x1b[16;1H' + RULE + '\x1b[22;1H' + RULE)
    pane.feed('\x1b[17;1H❯ [Hormesis Workspace] Typed by Workspace, not by the user: a brief for this')
    pane.feed('\x1b[18;3Hagent from claude agent in pane 00000000-0000-4000-8000-000000000000')
    pane.feed('\x1b[19;3H(agent-chosen title: "Some Project Lead"), this pane\'s lead in Workspace. It')
    pane.feed('\x1b[20;3His the pasted text below; read it and act on it as that sender\'s. [Pasted')
    pane.feed('\x1b[21;3Htext #1 +34 lines]\x1b[K\x1b[24;25Hpaste again to expand\x1b[21;21H')
    const snap = await pane.read()
    pane.dispose()
    expect(snap.cursorY).toBe(20)
    expect(composerShowsBrief(snap, BODY, IDLE)).toMatchObject({ ok: true })
  })
})

/** 395 r2 (the agent's review): counting a wrapped placeholder must not widen what counts. Each of these was accepted by r1. */
const NOT_THIS_BRIEF: Array<[string, string[]]> = [
  ['another paste\'s line count (+7 for a 35-line brief)', ['❯ [Pasted', '  text #1 +7 lines]']],
  ['two new placeholders', ['❯ [Pasted', '  text #1 +34 lines] [Pasted', '  text #2 +8 lines]']],
  ['a marker cut short, no closing bracket', ['❯ [Pasted', '  text #1']],
  ['a marker cut short after its line count', ['❯ [Pasted', '  text #1 +34 lines']],
  ['the right placeholder beside a cut-short one', ['❯ [Pasted text #1 +34 lines] [Pasted', '  text #2']],
  ['no line count shown for a multi-line brief', ['❯ [Pasted', '  text #1]']],
  ['unwrapped, wrong line count', ['❯ [Pasted text #1 +134 lines]']],
]

describe('395 r2 · a wrong, duplicate or incomplete placeholder is not evidence for the Enter', () => {
  it.each(NOT_THIS_BRIEF)('snapshot: %s', (_name, rows) => {
    expect(composerShowsBrief(screen(rows), BODY, IDLE)).toMatchObject({ ok: false, why: 'not-in-composer' })
  })

  it.each(NOT_THIS_BRIEF)('through the mirror: %s', async (_name, rows) => {
    const pane = new PaneScreen(80, 24)
    const lines = [RULE, ...rows, RULE]
    pane.feed('\x1b[2J' + lines.map((l, i) => `\x1b[${i + 1};1H${l}`).join('') + `\x1b[${rows.length + 1};${rows[rows.length - 1].length + 1}H`)
    const snap = await pane.read()
    pane.dispose()
    expect(snap.cursorY).toBe(rows.length)
    expect(composerShowsBrief(snap, BODY, '')).toMatchObject({ ok: false, why: 'not-in-composer' })
  })

  it('one new placeholder with this brief\'s count beside an older paste is still this brief', () => {
    const rows = ['❯ [Pasted text #1 +8 lines] [Pasted', '  text #2 +34 lines]']
    expect(composerShowsBrief(screen(rows), BODY, ' [Pasted text #1 +8 lines]')).toMatchObject({ ok: true })
    expect(composerShowsBrief(screen(rows), BODY, IDLE)).toMatchObject({ ok: false, why: 'not-in-composer' })
  })

  it('a one-line long paste shows no count, and a trailing line break is not counted', () => {
    expect(composerShowsBrief(screen(['❯ [Pasted', '  text #1]']), 'x'.repeat(2000) + ' end', IDLE)).toMatchObject({ ok: true })
    expect(composerShowsBrief(screen(['❯ [Pasted', '  text #1 +34 lines]']), BODY + '\n', IDLE)).toMatchObject({ ok: true })
  })
})
