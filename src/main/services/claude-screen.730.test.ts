import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { PaneScreen, claudeComposerReading, composerShownEmpty } from './claude-screen'

/**
 * 730: Claude 2.1.333's sign-in stop, replayed byte for byte into the mirror pty-manager uses (160 × 50; see
 * login-stop-move.730.test.ts for how it was captured). Its composer shows its own faint "Once fixed, resend your message"
 * with the cursor drawn as an inverse first letter: that is an empty composer. A letter a human typed is never faint, so
 * the same row with ink after the cursor, or the cursor after typed text, stays text.
 */
const STOP_SCREEN = readFileSync(join(__dirname, '__fixtures__/claude-2.1.333-login-stop.bin')).toString('utf8')

async function read(extra = ''): Promise<ReturnType<PaneScreen['readNow']>> {
  const screen = new PaneScreen(160, 50)
  screen.feed(STOP_SCREEN + extra)
  return screen.read()
}

describe('730 · the composer of Claude 2.1.333\'s sign-in stop', () => {
  it('its own faint text under its inverse cursor is empty', async () => {
    const snap = await read()
    expect(snap.lines[47]).toBe('❯\xa0Once fixed, resend your message')
    expect({ x: snap.cursorX, y: snap.cursorY }).toEqual({ x: 2, y: 47 })
    expect(claudeComposerReading(snap)).toBe('empty')
    expect(composerShownEmpty(snap)).toBe(true)
  })

  it('a letter typed there is text (the cursor moved on after it)', async () => {
    const snap = await read('\x1b[48;1H❯\xa0x\x1b[7m \x1b[27m\x1b[K\x1b[48;4H')
    expect(snap.lines[47].trimEnd()).toBe('❯\xa0x')
    expect(claudeComposerReading(snap)).toBe('text')
  })

  it('typed text with the cursor taken home onto its first letter is text (ink follows the inverse cell)', async () => {
    const snap = await read('\x1b[48;1H❯\xa0\x1b[7mO\x1b[27mnce\x1b[K\x1b[48;3H')
    expect(snap.lines[47]).toBe('❯\xa0Once')
    expect(snap.cursorX).toBe(2)
    expect(claudeComposerReading(snap)).toBe('text')
  })

  it('one typed letter under the cursor with nothing after it is text', async () => {
    const snap = await read('\x1b[48;1H❯\xa0\x1b[7mO\x1b[27m\x1b[K\x1b[48;3H')
    expect(claudeComposerReading(snap)).toBe('text')
  })
})
