import { describe, it, expect } from 'vitest'
import { hasAgentFramePaint, PAINT_CARRY_CHARS, ALT_SCREEN_ENTER } from './agent-paint'

/**
 * These lock the marker set against a REAL boot stream, because every previous
 * regression here was "Claude restyled its UI and the glyph we keyed on stopped
 * arriving" — invisible until a pane sits behind its curtain for 20 s.
 *
 * Fixtures: Claude Code 2.1.222 spawned into a PTY (193x43) on 2026-08-05
 * (ported from an earlier fix).
 */

/** What 2.1.222 writes once its composer is up: plain U+2500 rules, no box. */
const CLAUDE_2_1_COMPOSER =
  '\x1b[2m' + '─'.repeat(180) + '\x1b[0m\r\n❯ Try "create a util logging.py that..."\r\n' + '─'.repeat(180)

/** The first-run welcome box — only drawn in a project with no CLAUDE.md. */
const CLAUDE_2_1_WELCOME_BOX =
  '╭───Claude Code v2.1.222───╮\r\n│ Tips for getting started │\r\n╰──────────────────────────╯'

describe('hasAgentFramePaint', () => {
  it('sees the alt-screen enter — the earliest and most durable signal', () => {
    expect(hasAgentFramePaint(ALT_SCREEN_ENTER)).toBe(true)
    expect(hasAgentFramePaint(`\x1b[?1004h${ALT_SCREEN_ENTER}\x1b[?1002h`)).toBe(true)
  })

  it('sees Claude 2.1.222 painting with no box and no corners', () => {
    expect(hasAgentFramePaint(CLAUDE_2_1_COMPOSER)).toBe(true)
  })

  it('still sees the older frames — corners and the U+2594 rule', () => {
    expect(hasAgentFramePaint(CLAUDE_2_1_WELCOME_BOX)).toBe(true)
    expect(hasAgentFramePaint(`\x1b[2m${'▔'.repeat(12)}\x1b[0m`)).toBe(true)
  })

  it('ignores the shell echo the curtain exists to hide', () => {
    expect(hasAgentFramePaint('$ claude --session-id 545c17d4-c614-4575-888f-101bd6d68008\r\n')).toBe(false)
    expect(hasAgentFramePaint('user@box MINGW64 ~/Work/Project (main)\r\n$ ')).toBe(false)
  })

  it('requires a RUN of rules — a lone one is prose, not a composer', () => {
    expect(hasAgentFramePaint('an em-dash — in a sentence')).toBe(false)
    expect(hasAgentFramePaint('─'.repeat(7))).toBe(false)
    expect(hasAgentFramePaint('─'.repeat(8))).toBe(true)
  })

  it('does not fire on the alt-screen LEAVE', () => {
    expect(hasAgentFramePaint('\x1b[?1049l')).toBe(false)
  })

  describe('chunk boundaries', () => {
    const scanSplit = (stream: string, at: number): boolean => {
      const first = stream.slice(0, at)
      if (hasAgentFramePaint(first)) return true
      return hasAgentFramePaint(first.slice(-PAINT_CARRY_CHARS) + stream.slice(at))
    }

    it('sees the alt-screen enter split at every offset', () => {
      const stream = `xx${ALT_SCREEN_ENTER}yy`
      for (let at = 1; at < stream.length; at++) expect(scanSplit(stream, at), `split at ${at}`).toBe(true)
    })

    it('sees a rule run split at every offset', () => {
      const stream = `xx${'─'.repeat(8)}yy`
      for (let at = 1; at < stream.length; at++) expect(scanSplit(stream, at), `split at ${at}`).toBe(true)
    })

    it('carries enough for the longest marker', () => {
      expect(PAINT_CARRY_CHARS).toBeGreaterThanOrEqual(ALT_SCREEN_ENTER.length - 1)
    })
  })
})
