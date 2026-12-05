import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { PaneScreen, claudeComposerReading, claudeComposerSignature } from './claude-screen'
import { codexComposerReading, codexComposerSignature, codexScreenWorking } from './codex-delivery-evidence'

/**
 * 672b: the provider readers the composer state machine trusts, on REAL frames. Codex 0.172.0 (120 × 40), replayed chunk
 * by chunk from __fixtures__/codex-0172-midturn.jsonl into the same mirror pty-manager uses, read at each recorded
 * snapshot. Faint text (the placeholder) is empty; ink is text; the footer, the status row and the working line are
 * never the composer.
 */
type Ev = { t: number; out?: string; key?: string; snap?: string }
const FIXTURE: Ev[] = readFileSync(join(__dirname, '__fixtures__/codex-0172-midturn.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Ev)

async function framesAtSnaps(): Promise<Map<string, ReturnType<PaneScreen['readNow']>>> {
  const screen = new PaneScreen(120, 40)
  const frames = new Map<string, ReturnType<PaneScreen['readNow']>>()
  for (const e of FIXTURE) {
    if (e.out !== undefined) screen.feed(e.out)
    if (e.snap) { await screen.read(); frames.set(e.snap, screen.readNow()) }
  }
  return frames
}

describe('672b · Codex 0.172 composer reader on the recorded frames', () => {
  it.each([
    ['idle-start', 'empty'],
    ['idle-typed-prompt', 'text'],
    ['working-empty', 'empty'],
    ['working-empty-later', 'empty'],
    ['working-typed', 'text'],
    ['working-typed-then-cleared', 'empty'],
    ['working-backspace-on-empty', 'empty'],
    ['working-enter-queues', 'empty'],
    ['working-up-after-queue', 'text'],
    ['working-down', 'empty'],
    ['after-first-turn', 'empty'],
  ])('%s → %s', async (snap, reading) => {
    const frames = await framesAtSnaps()
    expect(codexComposerReading(frames.get(snap)!)).toBe(reading)
  })

  it('the working timer, the status row and the footer never change the composer\'s signature', async () => {
    const frames = await framesAtSnaps()
    // Same empty composer at 6 s and 10 s into the turn: different working line, different footer hint, same signature.
    expect(codexComposerSignature(frames.get('working-empty')!)).toBe(codexComposerSignature(frames.get('working-empty-later')!))
    expect(codexComposerSignature(frames.get('working-empty')!)).not.toBe(codexComposerSignature(frames.get('working-typed')!))
  })

  it('without an ink reader (a hand-built snapshot) the placeholder counts as text: never empty', () => {
    const snap = { lines: ['› Ask Codex to do anything', '', '  gpt-6 high · ~/x'], cursorX: 2, cursorY: 0 }
    expect(codexComposerReading(snap)).toBe('text')
  })

  it('a numbered select under the marker (an approval, the update menu) is no composer', () => {
    const snap = { lines: ['  Update available · 0.166.0 → 0.171.0', '', '› 1. Update now (runs `brew upgrade --cask codex`)', '  2. Skip'], cursorX: 1, cursorY: 2, ink: (y: number) => ['  Update available · 0.166.0 → 0.171.0', '', '› 1. Update now (runs `brew upgrade --cask codex`)', '  2. Skip'][y] }
    expect([codexComposerReading(snap), codexComposerSignature(snap)]).toEqual([null, null])
  })

  it.each([
    ['idle-start', false], ['idle-typed-prompt', false], ['working-empty', true], ['working-empty-later', true],
    ['working-typed', true], ['working-up-after-queue', true], ['working-down', true], ['after-first-turn', false],
  ])('r2 (review #3): the screen shows a running turn: %s → %s', async (snap, working) => {
    const frames = await framesAtSnaps()
    expect(codexScreenWorking(frames.get(snap)!)).toBe(working)
  })

  it('r2: the founder\'s 0.166 working line (21m 45s) counts; prose quoting "esc to interrupt" does not', () => {
    const lines = ['• Working (21m 45s • esc to interrupt)', '', '⚠ weekly limit: 18% left', '', '› Ask Codex to do anything', '', '  GPT-6.2-Astra ultra']
    expect(codexScreenWorking({ lines, cursorX: 2, cursorY: 4 })).toBe(true)
    const prose = ['The docs say: press esc to interrupt (it stops the turn).', '', '', '› Ask Codex to do anything']
    expect(codexScreenWorking({ lines: prose, cursorX: 2, cursorY: 3 })).toBe(false)
  })

  it('r2 (review #1): the same composer drawn one row higher has the same signature (a layout move is no edit)', async () => {
    const frames = await framesAtSnaps()
    const at = frames.get('working-empty')!
    const up = { ...at, lines: [...at.lines.slice(1), ''], cursorY: at.cursorY - 1 }
    expect(codexComposerSignature(up)).toBe(codexComposerSignature(at))
  })

  it('a transcript prompt above a blank row is never the composer', () => {
    const lines = ['› an old prompt in the transcript', '', '• Working (3s • esc to interrupt)', '', 'status row']
    const snap = { lines, cursorX: 0, cursorY: 4, ink: (y: number) => lines[y] }
    expect(codexComposerReading(snap)).toBeNull()
  })
})

describe('672b · Claude composer reader: its own faint text is empty', () => {
  const RULE = '─'.repeat(60)
  async function claudeFrame(composer: string, cursorX: number): Promise<ReturnType<PaneScreen['readNow']>> {
    const screen = new PaneScreen(80, 12)
    screen.feed(`\x1b[2J\x1b[H⏺ an earlier reply\x1b[8;1H${RULE}\x1b[9;1H${composer}\x1b[10;1H${RULE}\x1b[11;1H  ? for shortcuts\x1b[9;${cursorX + 1}H`)
    await screen.read()
    return screen.readNow()
  }

  it.each([
    ['the Try placeholder', '❯ \x1b[2mTry "refactor the inbox"\x1b[22m'],
    ['the queued hint', '❯ \x1b[2mPress up to edit queued messages\x1b[22m'],
    ['the suggestion line', '❯ \x1b[2mNothing obvious to suggest yet.\x1b[22m'],
  ])('%s, cursor at the first column → empty', async (_n, composer) => {
    expect(claudeComposerReading(await claudeFrame(composer, 2))).toBe('empty')
  })

  it('typed text → text', async () => {
    expect(claudeComposerReading(await claudeFrame('❯ fix the build', 15))).toBe('text')
  })

  it('r2 (review #2): typed spaces (cursor moved on from column 2) → text, never empty', async () => {
    expect(claudeComposerReading(await claudeFrame('❯     ', 6))).toBe('text')
  })

  it('r3: a BLANK box (no faint text) is no proof either way, even with the cursor at column 2 (typed spaces + Ctrl-A look the same)', async () => {
    expect(claudeComposerReading(await claudeFrame('❯ ', 2))).toBeNull()
    expect(claudeComposerReading(await claudeFrame('❯     ', 2))).toBeNull()
  })

  it('r2 (review #1): the same box one row lower has the same signature', async () => {
    const screen = new PaneScreen(80, 12)
    screen.feed(`\x1b[2J\x1b[9;1H${RULE}\x1b[10;1H❯ abc\x1b[11;1H${RULE}\x1b[10;6H`)
    await screen.read()
    expect(claudeComposerSignature(screen.readNow())).toBe(claudeComposerSignature(await claudeFrame('❯ abc', 5)))
  })

  it('faint text with the cursor elsewhere (not where an empty composer keeps it) → no evidence', async () => {
    expect(claudeComposerReading(await claudeFrame('❯ \x1b[2mTry "x"\x1b[22m', 9))).toBeNull()
  })

  it('the signature changes with the composer and the cursor, not with the transcript', async () => {
    const a = claudeComposerSignature(await claudeFrame('❯ abc', 5))
    const b = claudeComposerSignature(await claudeFrame('❯ abc', 5))
    const c = claudeComposerSignature(await claudeFrame('❯ abcd', 6))
    expect([a === b, a === c]).toEqual([true, false])
  })
})
