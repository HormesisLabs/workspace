import { describe, it, expect } from 'vitest'
import { composerKeyOf } from './human-input-keys'

/** 672b: what a key press can do to the composer (composer-state.ts reads only this class). If in doubt: text. */
describe('672b · composerKeyOf', () => {
  it.each([
    ['Backspace', '\x7f'], ['Ctrl-H', '\x08'], ['Delete', '\x1b[3~'], ['Esc', '\x1b'], ['Esc Esc', '\x1b\x1b'],
    ['Left', '\x1b[D'], ['Left (application mode)', '\x1bOD'], ['Shift-Left', '\x1b[1;2D'], ['Home', '\x1b[H'], ['Home (~)', '\x1b[1~'],
    ['PgUp', '\x1b[5~'], ['PgDn', '\x1b[6~'], ['F1', '\x1bOP'], ['F5', '\x1b[15~'], ['F12', '\x1b[24~'], ['Shift-Tab', '\x1b[Z'],
    ['Ctrl-A', '\x01'], ['Ctrl-E', '\x05'], ['Ctrl-U', '\x15'], ['Ctrl-K', '\x0b'], ['Ctrl-W', '\x17'], ['Ctrl-C', '\x03'],
    ['an empty paste', '\x1b[200~\x1b[201~'], ['Alt-Backspace', '\x1b\x7f'], ['three Backspaces', '\x7f\x7f\x7f'],
  ])('%s → noInsert', (_n, data) => expect(composerKeyOf(data)).toBe('noInsert'))

  it.each([
    ['Up', '\x1b[A'], ['Down', '\x1b[B'], ['Up (application mode)', '\x1bOA'], ['Shift-Up', '\x1b[1;2A'], ['Tab', '\t'],
    ['Right (accepts a suggestion)', '\x1b[C'], ['End', '\x1b[F'], ['End (~)', '\x1b[4~'], ['Backspace then Up', '\x7f\x1b[A'],
  ])('%s → recall', (_n, data) => expect(composerKeyOf(data)).toBe('recall'))

  it.each([['Enter', '\r'], ['CR LF', '\r\n']])('%s → submit', (_n, data) => expect(composerKeyOf(data)).toBe('submit'))

  it.each([
    ['a letter', 'x'], ['a word', 'hello'], ['a paste', '\x1b[200~two\nlines\x1b[201~'], ['Shift-Enter (kitty)', '\x1b[13;2u'],
    ['Alt-Enter', '\x1b\r'], ['a newline', '\n'], ['Ctrl-L', '\x0c'], ['text and Enter in one chunk', 'go\r'],
    ['an unknown sequence', '\x1b[99;5~'], ['Alt-b (a word move, or text)', '\x1bb'],
  ])('%s → insert', (_n, data) => expect(composerKeyOf(data)).toBe('insert'))

  it.each([['focus in', '\x1b[I'], ['an SGR mouse move', '\x1b[<35;10;4M'], ['a colour reply', '\x1b]11;rgb:1e1e/1e1e/2e2e\x07'], ['DA1 reply', '\x1b[?1;2c']])(
    '%s → null (a terminal report, no key)', (_n, data) => expect(composerKeyOf(data)).toBeNull())
})
