import { describe, it, expect } from 'vitest'
import { stripAnsi } from './ansi-strip'

describe('stripAnsi', () => {
  it('passes plain text through unchanged', () => {
    expect(stripAnsi('hello world\nline two')).toBe('hello world\nline two')
  })

  it('strips CSI SGR (colors)', () => {
    expect(stripAnsi('\x1b[31mred\x1b[0m')).toBe('red')
    expect(stripAnsi('\x1b[1;38;5;160mbold red256\x1b[0m')).toBe('bold red256')
  })

  it('strips CSI cursor + line-clear sequences', () => {
    expect(stripAnsi('a\x1b[2Kb\x1b[3;5Hc')).toBe('abc')
  })

  it('strips DECSET / DECRST private modes (alt-screen, etc.)', () => {
    expect(stripAnsi('a\x1b[?1049hb\x1b[?1049lc')).toBe('abc')
    expect(stripAnsi('a\x1b[?1049;2004hb')).toBe('ab')
  })

  it('strips OSC sequences with BEL terminator (title, color, OSC 52)', () => {
    expect(stripAnsi('\x1b]0;window title\x07hi')).toBe('hi')
    expect(stripAnsi('a\x1b]52;c;aGVsbG8=\x07b')).toBe('ab')
  })

  it('strips OSC sequences with ST terminator', () => {
    expect(stripAnsi('a\x1b]11;rgb:0f0f/0f0f/0e0e\x1b\\b')).toBe('ab')
  })

  it('strips DCS payloads (Sixel image streams from @xterm/addon-image)', () => {
    expect(stripAnsi('before\x1bPq#0;2;0;0;0!50~\x1b\\after')).toBe('beforeafter')
  })

  it('strips APC / PM payloads', () => {
    expect(stripAnsi('a\x1b_kitty graphics\x1b\\b')).toBe('ab')
    expect(stripAnsi('a\x1b^private message\x1b\\b')).toBe('ab')
  })

  it('strips RIS (ESC c) and other standalone short escapes', () => {
    expect(stripAnsi('a\x1bcb')).toBe('ab')
    expect(stripAnsi('a\x1b7b\x1b8c')).toBe('abc')
  })

  it('strips charset designators', () => {
    expect(stripAnsi('a\x1b(Bb\x1b)0c')).toBe('abc')
  })

  it('does not eat printable text after partial-looking escapes', () => {
    // No actual ESC byte → nothing to strip.
    expect(stripAnsi('[31mreal-brackets')).toBe('[31mreal-brackets')
  })

  it('does not swallow visible text after an unterminated OSC (truncated journal)', () => {
    // The first OSC has no terminator. The old greedy `[\s\S]*?` ran forward to
    // the NEXT sequence's BEL and ate the text in between; the bounded payload
    // stops at the next ESC, so the visible text survives.
    const out = stripAnsi('\x1b]0;partial  VISIBLE TEXT  \x1b]0;real\x07 tail')
    expect(out).toContain('VISIBLE TEXT')
    expect(out).toContain('tail')
  })

  it('handles empty / undefined input safely', () => {
    expect(stripAnsi('')).toBe('')
  })
})
