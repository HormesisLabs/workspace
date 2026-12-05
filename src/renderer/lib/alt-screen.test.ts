import { describe, it, expect } from 'vitest'
import { findAltScreenSafeCutoff } from './alt-screen'

const SMCUP_1049 = '\x1b[?1049h'
const RMCUP_1049 = '\x1b[?1049l'
const SMCUP_1047 = '\x1b[?1047h'

describe('findAltScreenSafeCutoff', () => {
  it('returns full length when no alt-screen sequences are present', () => {
    const j = 'hello world\nshell prompt\n'
    expect(findAltScreenSafeCutoff(j)).toBe(j.length)
  })

  it('returns full length when alt-screen was entered AND exited', () => {
    const j = `pre${SMCUP_1049}tui body${RMCUP_1049}post`
    // depth ends at 0 → entire journal is safe (xterm is back in normal buf).
    expect(findAltScreenSafeCutoff(j)).toBe(j.length)
  })

  it('cuts off right before the smcup that opened the current alt-screen', () => {
    const pre = 'shell prompt + claude --resume <id>\nconversation lines\n'
    const j = `${pre}${SMCUP_1049}alt-screen TUI bytes (current)`
    // Live session inside alt-screen → keep only the pre-alt content.
    expect(findAltScreenSafeCutoff(j)).toBe(pre.length)
  })

  it('handles the older DECSET 1047 variant', () => {
    const pre = 'before tui'
    const j = `${pre}${SMCUP_1047}body`
    expect(findAltScreenSafeCutoff(j)).toBe(pre.length)
  })

  it('handles multiple enter/exit cycles, using the last open one', () => {
    const cycle = `${SMCUP_1049}body${RMCUP_1049}`
    const finalPre = 'final pre'
    const j = `first${cycle}second${cycle}${finalPre}${SMCUP_1049}live`
    expect(findAltScreenSafeCutoff(j)).toBe(`first${cycle}second${cycle}${finalPre}`.length)
  })

  it('returns 0 for empty input', () => {
    expect(findAltScreenSafeCutoff('')).toBe(0)
  })

  it('handles multi-mode DECSET batches (alt-screen + bracketed paste)', () => {
    // Some TUIs batch alt-screen with other modes in one sequence:
    // `\x1b[?1049;2004h`. The old single-mode regex missed these.
    const pre = 'shell prompt + claude --resume <id>\nconversation\n'
    const j = `${pre}\x1b[?1049;2004h\x1b[?25lalt body`
    expect(findAltScreenSafeCutoff(j)).toBe(pre.length)
  })

  it('ignores DECSET sequences that do not toggle alt-screen', () => {
    // `\x1b[?2004h` is bracketed-paste-on; it must NOT advance alt-screen depth.
    const j = `before\x1b[?2004hafter`
    expect(findAltScreenSafeCutoff(j)).toBe(j.length)
  })

  it('handles batched enter then separate exit', () => {
    const j = `pre${SMCUP_1049}body\x1b[?1049;2004lpost`
    expect(findAltScreenSafeCutoff(j)).toBe(j.length)
  })
})
