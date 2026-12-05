import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { join } from 'node:path'
import { PaneScreen, composerSubmission, composerShows } from './claude-screen'
import { unwrapPastedContent } from './human-prompts'

// Verified founder relay: what Claude's composer SHOWED at the human's Enter, read from REAL Claude Code 2.1.336 output
// (the 357 rig: throwaway HOME, local mock API, 160×50; each case's keys written to its PTY, then Enter). Each stream is
// replayed into a PaneScreen up to the byte where each Enter was written, and the reading is matched with the prompt
// Claude's UserPromptSubmit hook then reported. Rig and raw logs: tmp/next191/357/verified-relay/evidence/rig/.
// r3 fixture: 33 typed, edited, pasted cases. r4 fixture (`-wrap`): seven row-wrap cases.

interface Case { name: string; keys: string[]; prompt: string | null; enterAt: number }
const dir = join(__dirname, '__fixtures__')
const load = (name: string): { cols: number; rows: number; cases: Case[]; stream: Buffer } => ({
  ...JSON.parse(readFileSync(join(dir, `${name}.json`), 'utf8')),
  stream: gunzipSync(readFileSync(join(dir, `${name}.bin.gz`))),
})
const fixtures = [load('claude-2.1.336-relay'), load('claude-2.1.336-relay-wrap')]
const allCases = fixtures.flatMap((f) => f.cases)

/** The bodies a case pasted through the key funnel (bracketed paste), as pty-manager keeps them. */
const pastesOf = (c: Case): string[] => c.keys.flatMap((k) => [...k.matchAll(/\x1b\[200~([\s\S]*?)\x1b\[201~/g)].map((m) => m[1]))

const readings = new Map<string, ReturnType<typeof composerSubmission>>()

beforeAll(async () => {
  for (const f of fixtures) {
    const screen = new PaneScreen(f.cols, f.rows)
    const decoder = new TextDecoder('utf-8')
    let fed = 0
    for (const c of f.cases) {
      screen.feed(decoder.decode(f.stream.subarray(fed, c.enterAt), { stream: true }))
      fed = c.enterAt
      readings.set(c.name, composerSubmission(await screen.readFrozen(), pastesOf(c)))
    }
    screen.dispose()
  }
}, 60_000)

/** `known`: the screen proves the prompt; `differs`: the screen proves text other than the prompt (refused); else why
 *  the screen proves nothing. */
const verdictOf = (c: Case): string => {
  const r = readings.get(c.name)!
  if (!r.ok) return r.why
  return composerShows(r.shown, unwrapPastedContent(c.prompt as string)) ? 'known' : 'differs'
}

describe('357 · composerSubmission on real Claude 2.1.336 output', () => {
  it('which cases the screen proves, which it refuses, and why the rest are unknown', () => {
    expect(Object.fromEntries(allCases.map((c) => [c.name, verdictOf(c)]))).toEqual(EXPECTED)
  })

  it('a proved reading never matches the prompt with one word boundary added or removed', () => {
    for (const c of allCases) {
      const r = readings.get(c.name)!
      if (!r.ok || verdictOf(c) !== 'known') continue
      const prompt = unwrapPastedContent(c.prompt as string).trim()
      const space = prompt.search(/\S\s\S/)
      if (space >= 0) expect(composerShows(r.shown, prompt.slice(0, space + 1) + prompt.slice(space + 2)), `${c.name}: boundary removed`).toBe(false)
      const word = prompt.search(/[A-Za-z]{2}/)
      if (word >= 0) expect(composerShows(r.shown, `${prompt.slice(0, word + 1)} ${prompt.slice(word + 1)}`), `${c.name}: boundary added`).toBe(false)
    }
  })
})

/** Every typed, edited, multi-line and bracketed-paste case is proved; the rest are unknown or refused, never wrong. */
const EXPECTED: Record<string, string> = {
  ...Object.fromEntries([
    'plain-long', 'backspace', 'left-right-csi', 'left-right-ss3', 'home-end-csi', 'home-end-ss3',
    'ctrl-a-e', 'delete-key', 'ctrl-u-end', 'ctrl-u-mid', 'shift-enter-lf', 'option-enter',
    'backslash-enter', 'multiline-left', 'wrapped-home', 'wrapped-ctrl-a', 'wrapped-left', 'diacritics',
    'emoji', 'question-first', 'hash-first', 'one-chunk-short', 'long-2000', 'paste-multiline',
    'typed-paste-typed', 'paste-short', 'paste-long-line', 'two-pastes', 'paste-then-edit', 'fast-enter',
    'exact-fill', 'double-space', 'cjk-spaced',
  ].map((n) => [n, 'known'])),
  'one-chunk-long': 'placeholder', // a long write with no paste brackets: Claude shows a placeholder, no body was kept
  'up-history': 'no-composer', // Up recalls history: the top rule reads `─── History 66/66 ───`, so it is no composer box
  'long-6000': 'taller', // 6,000 characters: rows scroll out of the composer box
  'long-word': 'wrap', // a 200-character word: Claude splits it at the row's end, which looks like a wrapped space
  'long-path': 'wrap', // a 230-character path, split the same way
  'emoji-run': 'wrap', // 90 emoji with no space: one word wider than a row
  'space-at-edge': 'wrap', // a 155-character word alone on its row, one cell short of full: a split would look the same
}

describe('357 r4 · word boundaries and frozen ink (REVIEW-R3-KIP)', () => {
  const RULE = '─'.repeat(60)
  /** A 60×12 screen whose composer box holds `rows` (each drawn after its gutter); the cursor is left after the last. */
  async function screenWith(rows: string[], after = ''): Promise<PaneScreen> {
    const s = new PaneScreen(60, 12)
    s.feed(`\x1b[2J\x1b[1;1H⏺ an earlier reply\x1b[4;1H${RULE}\r\n${rows.map((r, i) => `${i ? '  ' : '❯ '}${r}`).join('\r\n')}${after}\x1b7\r\n${RULE}\r\n  ? for shortcuts\x1b8`)
    await s.read()
    return s
  }
  const read = async (rows: string[], pastes: string[] = [], after = ''): Promise<ReturnType<typeof composerSubmission>> =>
    composerSubmission(await (await screenWith(rows, after)).readFrozen(), pastes)
  const shows = async (rows: string[], prompt: string, pastes: string[] = []): Promise<boolean> => {
    const r = await read(rows, pastes)
    return r.ok && composerShows(r.shown, prompt)
  }

  it('Reviewer r3 #1: one row showing "Use folder A B." never matches "Use folder AB." (nor two spaces, nor a moved space)', async () => {
    expect(await shows(['Use folder A B.'], 'Use folder A B.')).toBe(true)
    expect(await shows(['Use folder A B.'], 'Use folder AB.')).toBe(false)
    expect(await shows(['Use folder A B.'], 'Use folder A  B.')).toBe(false)
    expect(await shows(['Use folder A B.'], 'Use folderA B.')).toBe(false)
    expect(await shows(['Use folder A  B.'], 'Use folder A  B.')).toBe(true)
  })

  it('a row break a short row proves is whitespace: any whitespace there, never none', async () => {
    expect(await shows(['Use folder A', 'B.'], 'Use folder A B.')).toBe(true)
    expect(await shows(['Use folder A', 'B.'], 'Use folder A\nB.')).toBe(true)
    expect(await shows(['Use folder A', 'B.'], 'Use folder AB.')).toBe(false)
  })

  it('a full row: two short words across the break are a wrapped space; a word as wide as the row is unknown', async () => {
    const full = `${'word '.repeat(10)}abcdtail` // 58 cells: the whole 60-cell row after its gutter
    expect(await shows([full, 'next end.'], `${full} next end.`)).toBe(true)
    expect(await shows([full, 'next end.'], `${full}next end.`)).toBe(false)
    expect(await read(['x'.repeat(56), 'xxxx end.'])).toEqual({ ok: false, why: 'wrap' })
    expect(await read([`Use /${'deep/'.repeat(10)}de`, 'ep/file now.'])).toEqual({ ok: false, why: 'wrap' })
  })

  it('a row of emoji the mirror draws one cell each (Claude counts two) is not taken for a short row', async () => {
    // 28 emoji: 28 mirror cells, under half the rule, yet a full 56-cell row to Claude, which split one long word there.
    expect(await read(['😀'.repeat(28), '😀😀 end.'])).toEqual({ ok: false, why: 'wrap' })
  })

  it('a pasted body keeps its own word boundaries', async () => {
    const body = 'Use folder A B.\nThen ship.'
    expect(await shows(['[Pasted text #1 +1 lines]'], 'Use folder A B.\nThen ship.', [body])).toBe(true)
    expect(await shows(['[Pasted text #1 +1 lines]'], 'Use folder AB.\nThen ship.', [body])).toBe(false)
    expect(await shows(['[Pasted text #1 +1 lines]'], 'Use folder A B.Then ship.', [body])).toBe(false)
  })

  it('Reviewer r3 #2: a redraw after the Enter snapshot cannot turn Claude\'s faint suggestion into the human\'s text', async () => {
    const s = await screenWith(['Draft'], '\x1b7\x1b[2m suggestion.\x1b[22m\x1b8')
    const frozen = s.readFrozen()
    const lazy = s.read()
    s.feed('\x1b[5;3HDraft suggestion.') // Claude redraws the row in full ink, parsed after the snapshot
    const [snap, plain] = await Promise.all([frozen, lazy])
    await s.read()
    const r = composerSubmission(snap, [])
    expect(r.ok && r.shown.text).toBe('Draft')
    expect(r.ok && composerShows(r.shown, 'Draft suggestion.')).toBe(false)
    expect(composerSubmission(plain, [])).toEqual({ ok: false, why: 'no-ink' }) // no frozen cells: unknown, never the live row
  })

  it('faint text before the human\'s ink, or a row with an unknown gutter, is unknown', async () => {
    expect(await read(['Deploy \x1b[2mto production\x1b[22m now.'])).toEqual({ ok: false, why: 'faint' })
    const s = new PaneScreen(60, 12)
    s.feed(`\x1b[2J\x1b[4;1H${RULE}\r\n❯ Deploy\r\nX more text\x1b7\r\n${RULE}\x1b8`)
    expect(composerSubmission(await s.readFrozen(), [])).toEqual({ ok: false, why: 'layout' })
  })
})
